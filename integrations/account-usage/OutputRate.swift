import Foundation
import CryptoKit
import SQLite3

struct Counter {
  let key: String
  let output: Int
  let duration: Double
  let lastUsed: Date
}

// Token Monitor's speed mode uses matched output and model time, adding parallel sessions.
struct OutputRate {
  private var baseline = [String: Counter]()
  private var active = [String: (Date, Double)]()
  private var previous: Date?
  private let lifetime: TimeInterval = 8
  var sessionRates: [String: Double] { active.mapValues { $0.1 } }

  mutating func sample(_ counters: [Counter], at now: Date) -> Int? {
    let gap = previous.map { now.timeIntervalSince($0) } ?? .infinity
    previous = now
    let reset = gap < 0 || gap > lifetime
    if reset {
      baseline.removeAll()
      active.removeAll()
    }
    active = active.filter { now.timeIntervalSince($0.value.0) < lifetime }
    for counter in counters {
      let before = baseline.updateValue(counter, forKey: counter.key)
      guard let before else { continue }
      let tokens = counter.output - before.output
      let elapsed = counter.duration - before.duration
      if elapsed < 0 || tokens < 0 {
        active[counter.key] = nil
        continue
      }
      let age = now.timeIntervalSince(counter.lastUsed)
      guard elapsed > 0, tokens > 0, age >= -1, age < lifetime else { continue }
      active[counter.key] = (counter.lastUsed, Double(tokens) * 1000 / elapsed)
    }
    if baseline.count > 1024 {
      baseline = baseline.filter { now.timeIntervalSince($0.value.lastUsed) < 3600 }
    }
    if reset { return nil }
    return Int(min(1e12, active.values.reduce(0.0) { $0 + $1.1 }).rounded())
  }
}

actor Archive {
  private var rate = OutputRate()
  private var revision: Int64 = 0
  private var fileNumber: UInt64?
  static let path = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent(
      "Library/Application Support/Token Monitor/session-usage-archive.sqlite"
    ).path

  private func reset() -> Int? {
    revision = 0
    rate = OutputRate()
    return nil
  }

  func sessionRates() -> [String: Double] { rate.sessionRates }

  func sample() -> Int? {
    guard
      let number = try? FileManager.default.attributesOfItem(atPath: Self.path)[.systemFileNumber]
        as? UInt64
    else { return reset() }
    if fileNumber != number {
      fileNumber = number
      _ = reset()
    }
    var db: OpaquePointer?
    defer { sqlite3_close(db) }
    guard sqlite3_open_v2(Self.path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
      return reset()
    }
    sqlite3_busy_timeout(db, 250)
    // Read the entire changed revision range before advancing its cursor; a revision can cover many rows.
    let query = """
      SELECT session_key, revision,
        json_extract(entry_json,'$.periods.allTime.timedOutputTokens'),
        json_extract(entry_json,'$.periods.allTime.timedDurationMs'),
        json_extract(entry_json,'$.periods.allTime.lastUsedAt')
      FROM sessions WHERE revision > ? ORDER BY revision ASC, session_key ASC
      """
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, query, -1, &statement, nil) == SQLITE_OK else { return reset() }
    defer { sqlite3_finalize(statement) }
    sqlite3_bind_int64(statement, 1, revision)
    var rows: [Counter] = []
    var nextRevision = revision
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions.insert(.withFractionalSeconds)
    let seconds = ISO8601DateFormatter()
    while true {
      let result = sqlite3_step(statement)
      if result == SQLITE_DONE { break }
      guard result == SQLITE_ROW else { return reset() }
      nextRevision = max(nextRevision, sqlite3_column_int64(statement, 1))
      guard sqlite3_column_type(statement, 2) == SQLITE_INTEGER,
        sqlite3_column_type(statement, 3) != SQLITE_NULL,
        let session = sqlite3_column_text(statement, 0),
        let stamp = sqlite3_column_text(statement, 4)
      else { continue }
      let text = String(cString: stamp)
      let output = Int(sqlite3_column_int64(statement, 2))
      let duration = sqlite3_column_double(statement, 3)
      guard output >= 0, duration.isFinite, duration >= 0,
        let instant = formatter.date(from: text) ?? seconds.date(from: text)
      else { continue }
      let identity = String(cString: session).split(separator: ":", maxSplits: 1)
      guard identity.count == 2 else { continue }
      let digest = SHA256.hash(data: Data(identity[1].utf8)).map { String(format: "%02x", $0) }.joined()
      rows.append(
        Counter(
          key: String(identity[0]) + ":" + digest, output: output, duration: duration,
          lastUsed: instant))
    }
    revision = nextRevision
    return rate.sample(rows, at: Date())
  }
}

struct RatePoint: Codable {
  let at: Double
  let rate: Double
  var session: String? = nil
}

func combinedOutput(_ local: Int?, at now: Date, directory: URL = folder, sessionRates: [String: Double]? = nil) -> Int? {
  var sum = Double(local ?? 0)
  // The archive also reads zero when Token Monitor stalls, so zero needs a current transcript reading.
  var available = (local ?? 0) > 0
  var seen = Set(sessionRates?.keys.map { $0 } ?? [])
  for source in ["transcripts", "codex", "claude", "grok-team", "grok-personal"] {
    if source.hasPrefix("grok-") && seen.contains(where: { $0.hasPrefix("grok:") }) { continue }
    let file = directory.appendingPathComponent(".rate-" + source)
    guard let data = try? Data(contentsOf: file), data.count < 65536 else { continue }
    let decoder = JSONDecoder()
    let points = (try? decoder.decode([RatePoint].self, from: data))
      ?? (try? decoder.decode(RatePoint.self, from: data)).map { [$0] } ?? []
    for point in points {
      let age = now.timeIntervalSince1970 - point.at
      // A transcript reading covers 30 s and stays useful when a busy Mac delays the next one.
      let lifetime = source == "transcripts" ? 30 : source.hasPrefix("grok") ? 2.5 : 8
      guard age >= -1, age < lifetime, point.rate.isFinite, point.rate < 1e6,
        point.rate > 0 || (source == "transcripts" && point.rate == 0) else { continue }
      if source == "transcripts" {
        if let key = point.session, sessionRates != nil {
          guard seen.insert(key).inserted else { continue }
        } else if (local ?? 0) > 0 {
          // Older or unidentified transcript samples cannot prove non-overlap.
          continue
        }
      }
      sum += point.rate
      available = true
    }
  }
  return available ? Int(sum.rounded()) : nil
}

// Visible text only. Never include these estimates in the measured total.
struct GrokEstimate: Codable, Equatable {
  let profile: String
  let recent: Bool
  let rate: Double
  let at: Double
  var waiting: Bool? = nil
  var label: String {
    if waiting == true { return (profile == "team" ? "Team" : "Personal") + " running" }
    let amount = rate < 0.1 ? "<0.1" : String(format: "%.1f", rate)
    return (profile == "team" ? "Team " : "Personal ") + (recent ? "last " : "") + "≈" + amount + " tok/s"
  }
}
func grokEstimates(at now: Date, directory: URL = folder) -> [GrokEstimate] {
  struct State: Decodable { let live, recent: RatePoint?; let checked: Double?; let active: Int? }
  var rows = [GrokEstimate]()
  for profile in ["personal", "team"] {
    let url = directory.appendingPathComponent(".grok-cloud-" + profile)
    guard let data = try? Data(contentsOf: url), data.count < 4096,
      let state = try? JSONDecoder().decode(State.self, from: data) else { continue }
    for (recent, raw) in [(false, state.live), (true, state.recent)] {
      if recent, let stamp = state.checked, (state.active ?? 0) > 0,
        (-2..<20).contains(now.timeIntervalSince1970 - stamp) {
        rows.append(GrokEstimate(profile: profile, recent: false, rate: 0, at: stamp, waiting: true))
        break
      }
      guard let point = raw, point.rate > 0, point.rate.isFinite, point.rate < 1e6 else { continue }
      let age = now.timeIntervalSince1970 - point.at
      guard age >= -2, age < (recent ? 22 : 10) else { continue }
      rows.append(GrokEstimate(profile: profile, recent: recent, rate: point.rate, at: point.at))
      break
    }
  }
  return rows
}

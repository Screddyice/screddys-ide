import Foundation
import SQLite3

// Match the three windows Token Monitor has already attributed on this Mac.
// Only the bounded display rows below are published to the authenticated usage reader.
struct MonitorSnapshot: Codable {
  struct Model: Codable {
    let name: String
    let tokens: Int
  }
  struct Session: Codable {
    let client: String
    let tokens: Int
    let lastUsed: String
  }
  struct Period: Codable {
    let tokens: Int
    let costUsd: Double
    let models: [Model]
    let sessions: [Session]
  }
  let day, month, total: Period
  let captured: String
  var grokCloud: [GrokEstimate]?
  var rate: Int?
  var sampled: String?
}

private struct Entry: Decodable {
  struct Window: Decodable { let day, month: String? }
  struct Usage: Decodable {
    let totalTokens: Int
    let costUsd: Double
    let lastUsedAt: String?
    let models: [String: Int]?
  }
  let client: String
  let periodWindows: [String: Window]
  let periods: [String: Usage]
}

struct MonitorRollup {
  private struct Bucket {
    var tokens = 0
    var cost = 0.0
    var models = [String: Int]()
    var sessions = [MonitorSnapshot.Session]()

    mutating func add(_ usage: Entry.Usage?, client: String) {
      guard let usage, usage.totalTokens > 0, usage.totalTokens <= 9_007_199_254_740_991 - tokens,
        usage.costUsd >= 0, (cost + usage.costUsd).isFinite
      else { return }
      tokens += usage.totalTokens
      cost += usage.costUsd
      for (name, count) in usage.models ?? [:] where count > 0 && count <= usage.totalTokens {
        guard
          name.range(of: #"^[A-Za-z0-9][A-Za-z0-9_.:/+ -]{0,79}$"#, options: .regularExpression)
            != nil
        else { continue }
        models[name, default: 0] += count
      }
      guard let last = usage.lastUsedAt, !last.isEmpty,
        sessions.count < 5 || last > (sessions.last?.lastUsed ?? "")
      else { return }
      let known = [
        "codex", "claude", "cursor", "grok", "devin", "hermes", "qwen", "opencode", "pi",
        "antigravity",
      ]
      sessions.append(
        .init(
          client: known.contains(client) ? client : "other", tokens: usage.totalTokens,
          lastUsed: last))
      sessions.sort { $0.lastUsed > $1.lastUsed }
      if sessions.count > 5 { sessions.removeLast() }
    }

    var period: MonitorSnapshot.Period {
      let ranked = models.sorted {
        $0.value == $1.value ? $0.key < $1.key : $0.value > $1.value
      }
      return .init(
        tokens: tokens, costUsd: cost,
        models: ranked.prefix(5).map {
          .init(name: $0.key, tokens: $0.value)
        }, sessions: sessions)
    }
  }

  let day: String
  private var today = Bucket()
  private var month = Bucket()
  private var total = Bucket()
  private let decoder = JSONDecoder()
  private(set) var entries = 0

  init(day: String) { self.day = day }

  mutating func add(_ data: Data) {
    guard let row = try? decoder.decode(Entry.self, from: data) else { return }
    entries += 1
    if row.periodWindows["today"]?.day == day {
      today.add(row.periods["today"], client: row.client)
    }
    if row.periodWindows["month"]?.month == String(day.prefix(7)) {
      month.add(row.periods["month"], client: row.client)
    }
    total.add(row.periods["allTime"], client: row.client)
  }

  func snapshot() -> MonitorSnapshot {
    MonitorSnapshot(
      day: today.period, month: month.period, total: total.period,
      captured: ISO8601DateFormatter().string(from: Date()))
  }
}

actor MonitorPublisher {
  private var lastRefresh = Date.distantPast
  private var lastWrite = Date.distantPast
  private var current: MonitorSnapshot?
  private let destination = folder.appendingPathComponent("token-monitor.json")

  func publish(_ rate: Int?, _ estimates: [GrokEstimate]) {
    let now = Date()
    if !(0..<30).contains(now.timeIntervalSince(lastRefresh)) {
      lastRefresh = now
      current = read(at: now)
      lastWrite = .distantPast
    }
    guard var snapshot = current else { return }
    let cloud = estimates.isEmpty ? nil : estimates
    if snapshot.rate == rate && snapshot.grokCloud == cloud && (0..<5).contains(now.timeIntervalSince(lastWrite)) { return }
    snapshot.grokCloud = cloud
    snapshot.rate = rate
    snapshot.sampled = ISO8601DateFormatter().string(from: now)
    do {
      let bytes = try JSONEncoder().encode(snapshot)
      try bytes.write(to: destination, options: .atomic)
      current = snapshot
      lastWrite = now
    } catch { return }
  }

  private func read(at now: Date) -> MonitorSnapshot? {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd"
    var rollup = MonitorRollup(day: formatter.string(from: now))
    var db: OpaquePointer?
    defer { sqlite3_close(db) }
    guard sqlite3_open_v2(Archive.path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
      return nil
    }
    sqlite3_busy_timeout(db, 250)
    sqlite3_exec(db, "PRAGMA trusted_schema=OFF", nil, nil, nil)
    var statement: OpaquePointer?
    guard
      sqlite3_prepare_v2(db, "SELECT entry_json FROM sessions", -1, &statement, nil) == SQLITE_OK
    else { return nil }
    defer { sqlite3_finalize(statement) }
    while true {
      let result = sqlite3_step(statement)
      if result == SQLITE_DONE { break }
      guard result == SQLITE_ROW, let bytes = sqlite3_column_blob(statement, 0) else { return nil }
      rollup.add(Data(bytes: bytes, count: Int(sqlite3_column_bytes(statement, 0))))
    }
    return rollup.entries == 0 ? nil : rollup.snapshot()
  }
}

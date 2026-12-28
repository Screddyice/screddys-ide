import Foundation

@main
struct ReadingsTests {
  static func main() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }
    let when = Date()
    let probe = folder.appendingPathComponent(".rate-codex")
    try JSONEncoder().encode([RatePoint(at: when.timeIntervalSince1970, rate: 20),
      RatePoint(at: when.timeIntervalSince1970 - 20, rate: 100)]).write(to: probe)
    precondition(combinedOutput(10, at: when, directory: folder) == 30)
    precondition(combinedOutput(nil, at: when.addingTimeInterval(9), directory: folder) == nil)
    let fallback = folder.appendingPathComponent(".rate-transcripts")
    try JSONEncoder().encode(RatePoint(at: when.timeIntervalSince1970,rate: 45)).write(to:fallback)
    precondition(combinedOutput(0, at: when, directory: folder) == 65)
    precondition(combinedOutput(10, at: when, directory: folder) == 30)
    // A reading covers 30 s, so a late sampler must not turn it into zero.
    precondition(combinedOutput(0, at: when.addingTimeInterval(16), directory: folder) == 45)
    // With no current reading the archive's zero is not evidence that agents are idle.
    precondition(combinedOutput(0, at: when.addingTimeInterval(31), directory: folder) == nil)
    let quiet = when.addingTimeInterval(40)
    try JSONEncoder().encode(RatePoint(at: quiet.timeIntervalSince1970, rate: 0)).write(to: fallback)
    precondition(combinedOutput(0, at: quiet, directory: folder) == 0)
    precondition(combinedOutput(nil, at: quiet, directory: folder) == 0)
    try JSONEncoder().encode(RatePoint(at: when.timeIntervalSince1970, rate: 45)).write(to: fallback)
    try JSONEncoder().encode([
      RatePoint(at: when.timeIntervalSince1970, rate: 20, session: "codex:one"),
      RatePoint(at: when.timeIntervalSince1970, rate: 45, session: "claude:two"),
    ]).write(to: fallback)
    precondition(combinedOutput(10, at: when, directory: folder, sessionRates: ["codex:one": 10]) == 75)
    try JSONEncoder().encode(RatePoint(at: when.timeIntervalSince1970, rate: 45)).write(to: fallback)
    let statusURL = folder.appendingPathComponent(".grok-cloud-personal")
    try JSONEncoder().encode(["active": 1.0, "checked": when.timeIntervalSince1970]).write(to: statusURL)
    precondition(grokEstimates(at: when, directory: folder).first?.label == "Personal running")
    precondition(grokEstimates(at: when.addingTimeInterval(22), directory: folder).isEmpty)
    try FileManager.default.removeItem(at: statusURL)
    let testPoint = RatePoint(at: when.timeIntervalSince1970, rate: 12.25)
    try JSONEncoder().encode(["recent":testPoint]).write(to: folder.appendingPathComponent(".grok-cloud-team"))
    precondition(grokEstimates(at: when, directory: folder).first?.rate == 12.25)
    precondition(grokEstimates(at: when.addingTimeInterval(23), directory: folder).isEmpty)
    precondition(combinedOutput(10, at: when, directory: folder) == 30)
    func write(
      _ account: String, _ unit: String, _ value: Int, _ period: String,
      _ stamp: String = "2026-12-14T10:00:00-08:00"
    ) throws {
      let data = try JSONSerialization.data(withJSONObject: [
        "account": account, "unit": unit, "value": value, "period": period, "observed": stamp,
      ])
      try data.write(to: folder.appendingPathComponent(account + "-" + unit + ".json"))
    }
    try write("codex-personal", "credits", 0, "balance")
    try write("codex-personal", "weekly_left_pct", 48, "weekly")
    try write("codex-team", "weekly_left_pct", 101, "weekly")
    try write("claude-personal", "weekly_used_pct", 4, "weekly")
    try write("claude-team", "weekly_used_pct", 4, "balance")
    try write("grok-personal", "tokens", 100, "2026-12-11/2026-12-14")
    try write("grok-team", "tokens", 80, "2026-12-01/2026-12-09", "2026-12-09T10:00:00.123Z")
    let rows = readings(in: folder)
    let all = Dashboard(rows, .all)
    precondition(rows.count == 5)
    precondition(all.tokens.map(\.value) == [100, 80])
    precondition(all.limits.map(\.amount) == ["48% left", "4% used"])
    let now = ISO8601DateFormatter().date(from: "2026-12-14T20:00:00Z")!
    let personal = Dashboard(rows, .personal)
    precondition(personal.credits.first?.value == 0)
    precondition(personal.tokens.first?.window == "Dec 11 – 14, 2026")
    precondition(!personal.tokens[0].stale(at: now))
    let team = Dashboard(rows, .team)
    precondition(team.credits.isEmpty && team.limits.isEmpty)
    precondition(team.tokens[0].stale(at: now))
    try write("grok-team", "tokens", 120, "2026-12-14/2026-12-11")
    precondition(Dashboard(readings(in: folder), .team).tokens.isEmpty)
    try write("codex-mac", "tokens", 987, "2026-12-01/2026-12-14")
    try write("claude-mac", "tokens", 111, "2026-12-01/2026-12-14")
    let withLocal = readings(in: folder)
    precondition(Dashboard(withLocal, .all).tokens.map(\.value) == [987, 111, 100])
    precondition(Dashboard(withLocal, .personal).tokens.map(\.value) == [100])
    try write("codex-personal", "tokens", 1_640_123_456, "2026-12-01/2026-12-12")
    let account = Dashboard(readings(in: folder), .personal)
    precondition(account.tokens.map(\.value) == [1_640_123_456, 100])
    precondition(account.tokens.first?.window == "Dec 1 – 12, 2026")
    precondition(account.awaitingClaude)
    try write("claude-personal", "tokens", 77, "2026-12-14/2026-12-14")
    let measured = Dashboard(readings(in: folder), .personal)
    precondition(
      !measured.awaitingClaude && measured.tokens.map(\.value) == [1_640_123_456, 77, 100])
    precondition(menuAction(secondary: false, installed: true, front: false) == .openMonitor)
    precondition(menuAction(secondary: false, installed: true, front: true) == .dismissMonitor)
    precondition(menuAction(secondary: true, installed: true, front: true) == .switchToAccounts)
    precondition(menuAction(secondary: false, installed: false, front: false) == .accounts)
    precondition(menuAction(secondary: true, installed: true, front: false) == .accounts)
    precondition(justClosed(overItem: true, elapsed: 0.08))
    precondition(!justClosed(overItem: false, elapsed: 0.08))
    precondition(!justClosed(overItem: true, elapsed: 1))
    precondition(!justClosed(overItem: true, elapsed: -1))
    print("Passed primary click, dismissal, secondary click and missing app fallback")
    var monitor = MonitorRollup(day: "2026-12-14")
    let raw = """
      {"client":"codex","sessionId":"PRIVATE","periodWindows":{"today":{"day":"2026-12-14"},"month":{"month":"2026-12"}},
       "periods":{"today":{"totalTokens":30,"costUsd":0.25,"models":{"gpt-6":30},"title":"PRIVATE","lastUsedAt":"2026-12-14T19:00:00Z"},
       "month":{"totalTokens":100,"costUsd":1.25},"allTime":{"totalTokens":500,"costUsd":6.25}}}
      """
    monitor.add(Data(raw.utf8))
    monitor.add(Data(raw.replacingOccurrences(of: "2026-12", with: "2026-11").utf8))
    monitor.add(Data("bad".utf8))
    let snapshot = monitor.snapshot()
    precondition(snapshot.day.tokens == 30 && snapshot.day.models.first?.name == "gpt-6")
    precondition(snapshot.month.tokens == 100 && snapshot.total.tokens == 1000)
    precondition(snapshot.total.costUsd == 12.5 && snapshot.day.sessions.first?.client == "codex")
    let encoded = try JSONEncoder().encode(snapshot)
    precondition(!String(decoding: encoded, as: UTF8.self).contains("PRIVATE"))
    for _ in 1...10 { monitor.add(Data(raw.utf8)) }
    precondition(monitor.snapshot().day.sessions.count == 5)
    print("Passed monitor day, month, total, bounded sessions and privacy checks")
    var rate = OutputRate()
    func tick(_ t: Double, _ a: Int, _ b: Int, age: Double = 0) -> Int? {
      let time = now.addingTimeInterval(t)
      let stamp = time.addingTimeInterval(-age)
      return rate.sample(
        [
          Counter(key: "one", output: a, duration: Double(a) * 50, lastUsed: stamp),
          Counter(key: "two", output: b, duration: Double(b) * 20, lastUsed: stamp),
        ], at: time)
    }
    precondition(tick(0, 1000, 10) == nil)
    precondition(tick(2, 1040, 110) == 70)
    precondition(tick(4, 1040, 110) == 70)
    precondition(tick(6, 1040, 210) == 70)
    precondition(tick(10, 1040, 210) == 50)
    precondition(tick(14, 1040, 210) == 0)
    precondition(tick(16, 4, 220, age: 30) == 0)
    precondition(tick(18, 44, 220) == 20)
    precondition(tick(130, 444, 220) == nil)
    precondition(tick(132, 444, 220) == 0)
    print("Passed parallel output rates, expiration, idle, regression and wake")
    print("Passed account filters, quotas, balance, calendar windows and freshness")
  }
}

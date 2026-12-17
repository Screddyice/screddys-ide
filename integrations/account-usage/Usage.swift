import Foundation

enum Profile: String, CaseIterable {
  case all = "All"
  case personal = "Personal"
  case team = "Team"
  case mac = "Mac"
}

struct Dashboard {
  let tokens, limits, credits: [Reading]
  var awaitingClaude: Bool {
    limits.contains { $0.account == "claude-personal" }
      && !tokens.contains { $0.account == "claude-personal" }
  }

  init(_ rows: [Reading], _ filter: Profile) {
    let visible = rows.filter { filter == .all || $0.profile == filter }
    tokens = visible.filter { $0.unit == "tokens" }
    limits = visible.filter { $0.unit.hasSuffix("_pct") }
    credits = visible.filter { $0.unit == "credits" }
  }
}

struct Reading: Decodable, Identifiable {
  let account, unit: String
  let value: Int
  let period, observed: String

  var id: String { account + "-" + unit }
  var provider: String { String(account.prefix(while: { $0 != "-" })) }
  var profile: Profile {
    account.hasSuffix("-mac") ? .mac : account.hasSuffix("-team") ? .team : .personal
  }
  var time: Date? {
    let formatter = ISO8601DateFormatter()
    if let date = formatter.date(from: observed) { return date }
    formatter.formatOptions.insert(.withFractionalSeconds)
    return formatter.date(from: observed)
  }
  func stale(at now: Date) -> Bool {
    guard let time else { return true }
    let age = now.timeIntervalSince(time)
    return age > 26 * 3600 || age < -60
  }
  var amount: String {
    switch unit {
    case "weekly_used_pct": return "\(value)% used"
    case "weekly_left_pct": return "\(value)% left"
    case "credits": return "\(value.formatted()) credits"
    default: return value.formatted()
    }
  }
  var window: String? {
    switch unit {
    case "credits": return period == "balance" ? "Balance" : nil
    case "weekly_used_pct", "weekly_left_pct":
      return period == "weekly" && value <= 100 ? "Weekly" : nil
    default:
      let parts = period.components(separatedBy: "/")
      let calendar = DateFormatter()
      calendar.locale = Locale(identifier: "en_US_POSIX")
      calendar.timeZone = TimeZone(secondsFromGMT: 0)
      calendar.dateFormat = "yyyy-MM-dd"
      guard parts.count == 2, let a = calendar.date(from: parts[0]),
        let b = calendar.date(from: parts[1]), a <= b,
        calendar.string(from: a) == parts[0], calendar.string(from: b) == parts[1]
      else { return nil }
      calendar.dateFormat = "MMM d, yyyy"
      if a == b { return calendar.string(from: a) }
      if parts[0].prefix(4) == parts[1].prefix(4) { calendar.dateFormat = "MMM d" }
      let start = calendar.string(from: a)
      calendar.dateFormat = parts[0].prefix(7) == parts[1].prefix(7) ? "d, yyyy" : "MMM d, yyyy"
      return start + " – " + calendar.string(from: b)
    }
  }
}

let folder = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
  ".local/state/account-usage")

func readings(in directory: URL = folder) -> [Reading] {
  var result = [Reading]()
  for profile in ["cloud", "mac", "personal", "team"] {
    for provider in ["codex", "claude", "grok"] {
      if profile == "cloud" && provider != "codex" { continue }
      if profile == "mac" && provider == "grok" { continue }
      let account = provider + "-" + profile
      let units =
        profile == "cloud" || profile == "mac" || provider == "grok"
        ? ["tokens"]
        : provider == "codex"
          ? ["weekly_left_pct", "credits", "tokens"] : ["weekly_used_pct", "tokens"]
      for unit in units {
        let path = directory.appendingPathComponent(account + "-" + unit + ".json")
        guard let bytes = try? Data(contentsOf: path), bytes.count <= 1024,
          let row = try? JSONDecoder().decode(Reading.self, from: bytes),
          row.account == account, row.unit == unit, row.value >= 0,
          row.time != nil, row.window != nil
        else { continue }
        result.append(row)
      }
    }
  }
  return result
}

enum MenuAction { case openMonitor, dismissMonitor, switchToAccounts, accounts }

func menuAction(secondary: Bool, installed: Bool, front: Bool) -> MenuAction {
  if !installed { return .accounts }
  if secondary { return front ? .switchToAccounts : .accounts }
  return front ? .dismissMonitor : .openMonitor
}

// The system can dismiss either popover on mouse-down before delivering the click.
func justClosed(overItem: Bool, elapsed: TimeInterval) -> Bool {
  overItem && (0..<0.45).contains(elapsed)
}

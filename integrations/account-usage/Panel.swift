import AppKit
import SwiftUI

@MainActor final class UsageModel: ObservableObject {
  @Published var profile = Profile.all
  @Published var rows = readings()
  @Published var now = Date()
  @Published var grok: [GrokEstimate] = []
  @Published var speed = "… tok/s"

  func refresh() {
    rows = readings()
    now = Date()
  }
}

@MainActor func mark(_ name: String = "sr-logo") -> NSImage {
  if let file = Bundle.main.url(
    forResource: name, withExtension: name == "sr-logo" ? "png" : "svg"),
    let image = NSImage(contentsOf: file)
  {
    image.isTemplate = name != "sr-logo"
    return image
  }
  return NSImage(systemSymbolName: "chart.bar.fill", accessibilityDescription: name)!
}

struct UsagePanel: View {
  @ObservedObject var model: UsageModel
  var close: () -> Void

  private func caption(_ row: Reading) -> some View {
    let stale = row.stale(at: model.now)
    let time = row.time?.formatted(.dateTime.month(.abbreviated).day().hour().minute()) ?? ""
    return HStack(spacing: 4) {
      Text((row.window ?? "") + (row.profile == .mac ? " · Cache included" : ""))
      Spacer(minLength: 0)
      Text((stale ? "Stale · " : "") + time)
        .foregroundStyle(stale ? Color.orange : .secondary)
    }
    .foregroundStyle(.secondary)
    .font(.system(size: 10.5, weight: .medium).monospacedDigit())
    .lineLimit(1).minimumScaleFactor(0.82)
  }

  private func token(_ row: Reading, first: Bool) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        Image(nsImage: mark(row.provider)).resizable().frame(width: 14, height: 14)
        Text(row.account == "codex-cloud" ? "CODEX CLOUD · OBSERVED" : row.account == "codex-personal" ? "CODEX ACCOUNT TOKENS" : row.provider == "claude" && row.profile != .mac ? "CLAUDE CODE CLOUD TOKENS" : row.provider.uppercased() + " TOKENS").foregroundStyle(.secondary)
        Spacer()
        Text(row.profile == .mac ? "Mac · All profiles" : row.profile.rawValue)
          .font(.system(size: 10, weight: .medium))
          .padding(.horizontal, 8).padding(.vertical, 3)
          .background(.primary.opacity(0.07), in: Capsule())
      }
      Text(row.amount)
        .font(.system(size: first ? 38 : 27, weight: .medium).monospacedDigit())
        .tracking(-1).lineLimit(1).minimumScaleFactor(0.5)
      caption(row)
    }.accessibilityElement(children: .combine)
  }

  private func metric(_ row: Reading) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 7) {
        Image(nsImage: mark(row.provider)).resizable().frame(width: 15, height: 15)
        Text(row.provider.capitalized)
        Text(row.profile.rawValue).foregroundStyle(.secondary).fontWeight(.regular)
        Spacer()
        Text(row.amount).monospacedDigit()
      }.font(.system(size: 13, weight: .medium))
      if row.unit != "credits" {
        GeometryReader { proxy in
          Capsule().fill(.primary.opacity(0.1))
            .overlay(alignment: .leading) {
              Capsule().fill(
                row.provider == "claude"
                  ? Color(red: 0.85, green: 0.47, blue: 0.33)
                  : Color(red: 0.26, green: 0.55, blue: 0.88)
              )
              .frame(width: proxy.size.width * CGFloat(row.value) / 100)
            }
        }.frame(height: 5)
      }
      caption(row)
    }.accessibilityElement(children: .combine)
  }

  private var filters: some View {
    HStack(spacing: 1) {
      ForEach([Profile.all, .personal, .team], id: \.self) { p in
        let selected = model.profile == p
        Button {
          model.profile = p
        } label: {
          Text(p.rawValue.uppercased())
            .font(.system(size: 10, weight: .semibold, design: .rounded))
            .foregroundStyle(selected ? .primary : .secondary)
            .padding(.horizontal, 12).frame(height: 24)
            .background(.primary.opacity(selected ? 0.12 : 0), in: Capsule())
            .contentShape(Capsule())
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }.padding(3).background(.primary.opacity(0.06), in: Capsule())
      .overlay(Capsule().strokeBorder(.primary.opacity(0.08)))
  }

  var body: some View {
    let view = Dashboard(model.rows, model.profile)
    VStack(spacing: 0) {
      HStack {
        Image(nsImage: mark()).resizable().frame(width: 26, height: 26).accessibilityLabel("SR")
        Spacer()
        filters
        Button(action: close) {
          Image(systemName: "xmark").frame(width: 26, height: 26).contentShape(Rectangle())
        }.help("Close account usage").keyboardShortcut(.cancelAction)
      }.padding(.horizontal, 15).padding(.vertical, 12)
      ScrollView {
        VStack(alignment: .leading, spacing: 15) {
          if view.tokens.isEmpty && view.limits.isEmpty && view.credits.isEmpty {
            Text("No readings for this profile.").foregroundStyle(.secondary)
          }
          ForEach(model.grok.filter { model.profile == .all || model.profile.rawValue.lowercased() == $0.profile }, id: \.profile) { row in
            VStack(alignment: .leading, spacing: 3) {
              Text("GROK CLOUD · ESTIMATED VISIBLE OUTPUT").font(.caption).foregroundStyle(.secondary)
              Text(row.label).font(.headline.monospacedDigit())
              Text(row.waiting == true ? "Waiting for visible output" : row.recent ? "Last completed step, including waits" : "Recent visible replies").font(.caption)
            }
          }
          ForEach(view.tokens) { row in token(row, first: row.id == view.tokens.first?.id) }
          if view.awaitingClaude {
            Text("Claude Code · Personal · Waiting for cloud data")
              .font(.caption).foregroundStyle(.secondary)
          }
          if !view.limits.isEmpty {
            Divider()
            Text("LIMITS")
            ForEach(view.limits) { row in metric(row) }
          }
          if !view.credits.isEmpty {
            Divider()
            Text("BALANCE")
            ForEach(view.credits) { row in metric(row) }
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 17).padding(.vertical, 8)
      }.id(model.profile)
      Divider().padding(.horizontal, 15)
      HStack(spacing: 12) {
        Button {
          close()
          NSWorkspace.shared.open(folder.appendingPathComponent("usage.md"))
        } label: {
          Label("Report", systemImage: "doc.text").padding(.horizontal, 11).frame(height: 28)
            .background(.primary.opacity(0.07), in: Capsule())
        }.help("Open usage report")
        Spacer()
        Label(model.speed, systemImage: "bolt.fill").monospacedDigit().help(
          "Recent local and cloud output")
        Spacer()
        Button {
          model.refresh()
        } label: {
          Image(systemName: "arrow.clockwise").frame(width: 24, height: 26).contentShape(
            Rectangle())
        }.help("Refresh saved readings")
        Menu {
          Button("Quit Account Usage") { NSApp.terminate(nil) }
        } label: {
          Image(systemName: "ellipsis.circle").frame(width: 22, height: 26)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("Options")
      }.padding(.horizontal, 15).padding(.vertical, 11)
    }
    .font(.system(size: 12, weight: .semibold, design: .rounded))
    .buttonStyle(.plain)
    .frame(width: 378)
    .background(.regularMaterial)
  }
}

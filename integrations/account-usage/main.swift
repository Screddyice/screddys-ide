import AppKit
import SwiftUI

@MainActor final class UsageMenu: NSObject, NSApplicationDelegate, NSPopoverDelegate {
  private lazy var status: NSStatusItem = {
    // Restore the user's position. The default keeps a new meter out of the overflow area.
    let name = "ScreddyLiveOutput"
    UserDefaults.standard.register(defaults: ["NSStatusItem Preferred Position " + name: 390.0])
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item.autosaveName = name
    return item
  }()
  let popover = NSPopover()
  let model = UsageModel()
  private let archive = Archive()
  private let publisher = MonitorPublisher()
  private let monitorID = "com.javis.tokenmonitor"
  private var openedMonitor: pid_t?
  private var monitorBlur = -Double.infinity
  private var accountsBlur = -Double.infinity
  private var opening = false
  private var updates: Task<Void, Never>?

  func applicationDidFinishLaunching(_ notification: Notification) {
    guard let button = status.button else { return }
    let logo = mark()
    logo.size = NSSize(width: 19, height: 19)
    button.image = logo
    button.imagePosition = .imageLeading
    button.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
    button.target = self
    button.sendAction(on: [.leftMouseUp, .rightMouseUp])
    button.action = #selector(press)
    showRate(nil)
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(appDeactivated),
      name: NSWorkspace.didDeactivateApplicationNotification, object: nil)
    popover.delegate = self
    popover.behavior = .transient
    popover.animates = false
    let content = NSHostingController(
      rootView: UsagePanel(model: model) { [weak self] in
        self?.popover.performClose(nil)
      })
    content.sizingOptions = []
    popover.contentViewController = content
    updates = Task {
      var tick = 0
      while !Task.isCancelled {
        let running = !NSRunningApplication.runningApplications(withBundleIdentifier: monitorID).isEmpty
        let local = running ? await archive.sample() : nil
        let sessions: [String: Double]? = running ? await archive.sessionRates() : nil
        let sample = combinedOutput(local, at: Date(), sessionRates: sessions)
        let estimates = grokEstimates(at: Date())
        showRate(sample, estimates)
        await publisher.publish(sample, estimates)
        tick += 1
        if tick % 30 == 0 && popover.isShown { model.refresh() }
        try? await Task.sleep(for: .seconds(2))
      }
    }
  }

  func showRate(_ rate: Int?, _ estimates: [GrokEstimate] = []) {
    let measured = (rate.map { $0.formatted() } ?? "—") + " tok/s"
    let cloud = estimates.map { row -> String in
      let short = row.profile == "team" ? "T" : "P"
      if row.waiting == true { return short + " running" }
      return short + (row.recent ? " last" : "") + " ≈" + (row.rate < 0.1 ? "<0.1" : String(format: "%.1f", row.rate)) + " tok/s"
    }
    let text = measured + (cloud.isEmpty ? "" : "  ·  Grok " + cloud.joined(separator: "  "))
    if model.grok != estimates { model.grok = estimates }
    if status.button?.title == " " + text { return }
    model.speed = measured
    status.button?.title = " " + text
    let hint = (rate == nil ? "Waiting for Token Monitor" : "Recent local and cloud output · " + measured) + (cloud.isEmpty ? "" : "\nGrok Cloud visible output estimate · " + estimates.map { $0.label }.joined(separator: ", "))
    status.button?.setAccessibilityLabel("SR account usage · " + hint)
    status.button?.toolTip = hint + "\nClick for Token Monitor · Right-click for accounts"
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    if !popover.isShown { openPanel(secondary: false) }
    return true
  }

  @objc func press() {
    let event = NSApp.currentEvent
    openPanel(
      secondary: event?.type == .rightMouseUp || event?.modifierFlags.contains(.control) == true)
  }

  private func openPanel(secondary: Bool) {
    let ws = NSWorkspace.shared
    let url = ws.urlForApplication(withBundleIdentifier: monitorID)
    let monitor = NSRunningApplication.runningApplications(withBundleIdentifier: monitorID).first
    let now = ProcessInfo.processInfo.systemUptime
    let visible =
      (monitor?.processIdentifier == openedMonitor && monitor?.isActive == true)
      || justClosed(overItem: overButton, elapsed: now - monitorBlur)
    monitorBlur = -Double.infinity
    if secondary && justClosed(overItem: overButton, elapsed: now - accountsBlur) {
      accountsBlur = -Double.infinity
      return
    }
    switch menuAction(
      secondary: secondary, installed: url != nil,
      front: visible)
    {
    case .accounts:
      toggleAccounts()
    case .dismissMonitor:
      dismissMonitor()
    case .switchToAccounts:
      dismissMonitor()
      toggleAccounts()
    case .openMonitor:
      guard let url, !opening else { return }
      if popover.isShown { popover.performClose(nil) }
      opening = true
      Task {
        defer { opening = false }
        do {
          var target = monitor
          if target == nil {
            // The popover flag is handled by the existing instance on relaunch.
            let startup = NSWorkspace.OpenConfiguration()
            startup.activates = false
            target = try await ws.openApplication(at: url, configuration: startup)
          }
          openedMonitor = target?.processIdentifier
          let config = NSWorkspace.OpenConfiguration()
          config.createsNewApplicationInstance = true
          config.arguments = ["--show-popover"]
          _ = try await ws.openApplication(at: url, configuration: config)
        } catch {
          openedMonitor = nil
          if !popover.isShown { toggleAccounts() }
        }
      }
    }
  }

  private var overButton: Bool {
    guard let button = status.button, let window = button.window else { return false }
    return window.convertToScreen(button.convert(button.bounds, to: nil)).contains(
      NSEvent.mouseLocation)
  }

  @objc private func appDeactivated(_ notification: Notification) {
    guard
      let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
      app.processIdentifier == openedMonitor
    else { return }
    if overButton { monitorBlur = ProcessInfo.processInfo.systemUptime }
    openedMonitor = nil
  }

  func popoverDidClose(_ notification: Notification) {
    if overButton { accountsBlur = ProcessInfo.processInfo.systemUptime }
  }

  private func dismissMonitor() {
    // Let the original UI handle blur and hide only its own popover.
    openedMonitor = nil
    NSApp.activate(ignoringOtherApps: true)
  }

  private func toggleAccounts() {
    guard let button = status.button else { return }
    if popover.isShown {
      popover.performClose(nil)
      return
    }
    model.refresh()
    model.profile = .all
    let height = min(740, (button.window?.screen?.visibleFrame.height ?? 760) - 36)
    popover.contentSize = NSSize(width: 378, height: height)
    NSApp.activate(ignoringOtherApps: true)
    popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
  }
  func applicationWillTerminate(_ notification: Notification) {
    NSWorkspace.shared.notificationCenter.removeObserver(self)
    updates?.cancel()
  }
}

MainActor.assumeIsolated {
  if CommandLine.arguments.contains("--check") {
    for r in grokEstimates(at: Date()) { print("Grok Cloud",r.label) }
    for r in readings() { print(r.account, r.amount) }
  } else {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let controller = UsageMenu()
    app.delegate = controller
    withExtendedLifetime(controller) { app.run() }
  }
}

import AppKit
import ApplicationServices
import CoreImage
import ScreenCaptureKit

// Only the dedicated, newly created Dia window is shareable. Never capture a
// display, infer a window from its title, or forward events to the system tap.
func status(_ value: String) {
    FileHandle.standardError.write(Data((value + "\n").utf8))
}

func attribute(_ el: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, key as CFString, &value) == .success else { return nil }
    return value
}

@discardableResult
func set(_ el: AXUIElement, _ key: String, _ value: CFTypeRef) -> Bool {
    AXUIElementSetAttributeValue(el, key as CFString, value) == .success
}

func frame(_ window: AXUIElement) -> CGRect? {
    guard let origin = attribute(window, kAXPositionAttribute),
          let size = attribute(window, kAXSizeAttribute),
          CFGetTypeID(origin) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
    else { return nil }
    var rect = CGRect.zero
    guard AXValueGetValue(origin as! AXValue, .cgPoint, &rect.origin),
          AXValueGetValue(size as! AXValue, .cgSize, &rect.size) else { return nil }
    return rect
}

func windowIDs(_ pid: pid_t) -> Set<CGWindowID> {
    let windows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements],
                                             kCGNullWindowID) as? [[String: Any]] ?? []
    return Set(windows.compactMap { item in
        guard item[kCGWindowOwnerPID as String] as? pid_t == pid,
              item[kCGWindowLayer as String] as? Int == 0 else { return nil }
        return item[kCGWindowNumber as String] as? CGWindowID
    })
}

struct Command: Decodable {
    let kind: String
    let x, y, width, height, dx, dy: Double?
    let button, clicks, modifiers: Int?
    let code, key: String?
    let `repeat`: Bool?
}

final class Frames: NSObject, SCStreamOutput, SCStreamDelegate {
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let space = CGColorSpace(name: CGColorSpace.sRGB)!
    let queue = DispatchQueue(label: "screddy.dia.frames", qos: .userInteractive)

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        status("closed")
        exit(1)
    }

    // A bounded stream queue drops missed frames if the viewer can't keep up.
    // stdout is a binary pipe, never a log or a recording.
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer,
                of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(
                sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let raw = attachments.first?[.status] as? Int,
              SCFrameStatus(rawValue: raw) == .complete,
              let buffer = sample.imageBuffer else { return }
        autoreleasepool {
            let quality = kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption
            let image = CIImage(cvPixelBuffer: buffer)
            // JPEG has no alpha. Extend the actual window colors underneath
            // the transparent macOS corners, including when Dia changes theme.
            let extent = image.extent
            // Use only the outer rim. A wider sample would pull the light
            // address bar or page content into the right-hand corners.
            let rim = extent.insetBy(dx: min(48, extent.width / 4), dy: min(3, extent.height / 4))
            let (bottom, top) = extent.divided(atDistance: floor(extent.height / 2), from: .minYEdge)
            func band(_ y: CGFloat, _ half: CGRect) -> CIImage {
                let strip = CGRect(x: rim.minX, y: y, width: rim.width, height: 1)
                return image.cropped(to: strip).clampedToExtent().cropped(to: half)
            }
            let backdrop = band(rim.minY, bottom).composited(over: band(rim.maxY - 1, top))
            let opaque = image.composited(over: backdrop)
            guard let data = context.jpegRepresentation(of: opaque, colorSpace: space,
                options: [quality: 0.84]), data.count < 16 * 1024 * 1024 else { return }
            var length = UInt32(data.count).bigEndian
            do {
                try FileHandle.standardOutput.write(contentsOf: Data(bytes: &length, count: 4))
                try FileHandle.standardOutput.write(contentsOf: data)
            } catch { exit(0) }
        }
    }
}

struct Target {
    let application: NSRunningApplication
    let ax: AXUIElement
    let id: CGWindowID
    let window: AXUIElement

    var valid: Bool {
        !application.isTerminated && attribute(window, kAXRoleAttribute) != nil
    }

    // AXMain can change when a user switches to another native Dia window.
    // Never guess which of their open tabs should receive a keyboard event.
    var isMain: Bool {
        guard let main = attribute(ax, kAXMainWindowAttribute) else { return false }
        return CFEqual(window, main)
    }
}

@MainActor
func createTarget() async throws -> Target? {
    let identifier = "company.thebrowser.dia"
    let path = "/Applications/Dia.app"
    let app: NSRunningApplication
    let coldStart: Bool
    if let running = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
        .first(where: { $0.bundleURL?.path == path }) {
        app = running
        coldStart = !running.isFinishedLaunching
    } else {
        coldStart = true
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        app = try await NSWorkspace.shared.openApplication(
            at: URL(fileURLWithPath: path), configuration: configuration)
    }
    guard app.bundleIdentifier == identifier, app.bundleURL?.path == path else { return nil }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(ax, 0.35)
    // Session restoration can create several same-sized windows after launch.
    // Snapshot their IDs only once Dia has finished launching and the set has settled.
    if coldStart {
        var previous = windowIDs(app.processIdentifier)
        var stable = 0
        for _ in 0..<45 {
            guard !app.isTerminated else { return nil }
            try await Task.sleep(nanoseconds: 100_000_000)
            let current = windowIDs(app.processIdentifier)
            stable = app.isFinishedLaunching && current == previous ? stable + 1 : 0
            previous = current
            if stable >= 10 { break }
        }
    }
    // Dia's scripting window UUID is also the suffix of its AX identifier.
    // Some Dia versions return an empty AXWindows even with a valid AXMainWindow.
    let priorIDs = windowIDs(app.processIdentifier)
    let task = Process()
    let result = Pipe()
    task.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
    task.arguments = ["-l", "JavaScript", "-e", """
        const d = Application('company.thebrowser.dia');
        const before = new Set(d.windows().map(w => w.id()));
        const pane = d.Window();
        d.windows.push(pane);
        const id = pane.id();
        d.activate();
        !before.has(id) && d.windows().some(w => w.id() === id) ? id : "";
        """]
    task.standardOutput = result
    task.standardError = FileHandle.nullDevice
    task.standardInput = FileHandle.nullDevice
    try task.run()
    for _ in 0..<60 {
        if !task.isRunning { break }
        try await Task.sleep(nanoseconds: 100_000_000)
    }
    if task.isRunning { task.terminate(); return nil }
    guard task.terminationStatus == 0,
          let uuid = UUID(uuidString: String(decoding: result.fileHandleForReading.readDataToEndOfFile(),
                                             as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
    else { return nil }

    for _ in 0..<45 {
        if let main = attribute(ax, kAXMainWindowAttribute), CFGetTypeID(main) == AXUIElementGetTypeID() {
            let win = main as! AXUIElement
            if attribute(win, kAXIdentifierAttribute) as? String == "bigBrowserWindow_" + uuid.uuidString,
               let bounds = frame(win) {
                let options = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                    kCGNullWindowID) as? [[String: Any]] ?? []
                let ids = options.compactMap { item -> CGWindowID? in
                    guard item[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier,
                          item[kCGWindowLayer as String] as? Int == 0,
                          let id = item[kCGWindowNumber as String] as? CGWindowID, !priorIDs.contains(id),
                          let rect = item[kCGWindowBounds as String] as? NSDictionary,
                          let candidate = CGRect(dictionaryRepresentation: rect),
                          candidate.integral == bounds.integral else { return nil }
                    return id
                }
                if ids.count == 1, let id = ids.first {
                    status("window:" + uuid.uuidString)
                    return Target(application: app, ax: ax, id: id, window: win)
                }
            }
        }
        try await Task.sleep(nanoseconds: 100_000_000)
    }
    return nil
}

// DOM physical codes to macOS virtual keycodes. A printable key also carries
// its Unicode text so a non-US keyboard layout survives the IPC boundary.
private let keyCodes: [String: CGKeyCode] = [
    "KeyA": 0, "KeyS": 1, "KeyD": 2, "KeyF": 3, "KeyH": 4, "KeyG": 5,
    "KeyZ": 6, "KeyX": 7, "KeyC": 8, "KeyV": 9, "KeyB": 11, "KeyQ": 12,
    "KeyW": 13, "KeyE": 14, "KeyR": 15, "KeyY": 16, "KeyT": 17,
    "Digit1": 18, "Digit2": 19, "Digit3": 20, "Digit4": 21, "Digit6": 22,
    "Digit5": 23, "Equal": 24, "Digit9": 25, "Digit7": 26, "Minus": 27,
    "Digit8": 28, "Digit0": 29, "BracketRight": 30, "KeyO": 31, "KeyU": 32,
    "BracketLeft": 33, "KeyI": 34, "KeyP": 35, "Enter": 36, "KeyL": 37,
    "KeyJ": 38, "Quote": 39, "KeyK": 40, "Semicolon": 41, "Backslash": 42,
    "Comma": 43, "Slash": 44, "KeyN": 45, "KeyM": 46, "Period": 47,
    "Tab": 48, "Space": 49, "Backquote": 50, "Backspace": 51, "Escape": 53,
    "NumpadEnter": 76, "Home": 115, "PageUp": 116, "Delete": 117, "End": 119,
    "PageDown": 121, "ArrowLeft": 123, "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126
]

extension Target {
    @MainActor
    func send(_ command: Command, bounds: CGRect) async throws {
        guard let bits = command.modifiers, isMain else { return }
        var flags: CGEventFlags = []
        if bits & 1 != 0 { flags.insert(.maskShift) }
        if bits & 2 != 0 { flags.insert(.maskControl) }
        if bits & 4 != 0 { flags.insert(.maskAlternate) }
        if bits & 8 != 0 { flags.insert(.maskCommand) }
        var event: CGEvent?
        if command.kind == "keyDown" || command.kind == "keyUp" {
            guard let code = command.code, let keyCode = keyCodes[code] else { return }
            if flags.contains(.maskCommand) && ["KeyQ", "KeyH", "KeyM", "Tab", "Backquote"].contains(code) {
                return
            }
            event = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: command.kind == "keyDown")
            if let text = command.key, text.count == 1, text.utf16.count <= 16,
               !flags.contains(.maskCommand), !flags.contains(.maskControl) {
                let units = Array(text.utf16)
                event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            }
            if command.repeat == true { event?.setIntegerValueField(.keyboardEventAutorepeat, value: 1) }
        } else {
            guard let x = command.x, let y = command.y, (0...1).contains(x), (0...1).contains(y) else { return }
            let local = CGPoint(x: min(x * bounds.width, bounds.width - 1),
                                y: min(y * bounds.height, bounds.height - 1))
            let right = command.button == 2
            let middle = command.button == 1
            let type: NSEvent.EventType
            switch command.kind {
            case "down": type = right ? .rightMouseDown : middle ? .otherMouseDown : .leftMouseDown
            case "up": type = right ? .rightMouseUp : middle ? .otherMouseUp : .leftMouseUp
            case "drag": type = right ? .rightMouseDragged : middle ? .otherMouseDragged : .leftMouseDragged
            case "move", "scroll": type = .mouseMoved
            default: return
            }
            // Explicitly target the window. The NSEvent bridge flips this
            // location into the top-left coordinates Dia consumes.
            let point = CGPoint(x: local.x, y: CGDisplayBounds(CGMainDisplayID()).height - local.y)
            let mouse = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: Int(id),
                context: nil, eventNumber: 0, clickCount: command.clicks ?? 1,
                pressure: command.kind == "down" || command.kind == "drag" ? 1 : 0)
            event = mouse?.cgEvent
            if middle { event?.setIntegerValueField(.mouseEventButtonNumber, value: 2) }
            if command.kind == "scroll" { event?.type = .scrollWheel }
            event?.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(id))
            event?.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(id))
            if command.kind == "scroll", let event {
                // A bare wheel event has window number zero. Preserve the window
                // from NSEvent, and apply the DOM delta only during movement.
                let delta: (Double?) -> Int32 = { Int32(clamping: Int(-min(32767, max(-32767, $0 ?? 0)).rounded())) }
                guard let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                    wheel1: delta(command.dy), wheel2: delta(command.dx), wheel3: 0) else { return }
                event.flags.formUnion(flags)
                event.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
                for phase in [CGScrollPhase.began, .changed, .ended] {
                    for field in [CGEventField.scrollWheelEventDeltaAxis1, .scrollWheelEventDeltaAxis2,
                                  .scrollWheelEventPointDeltaAxis1, .scrollWheelEventPointDeltaAxis2,
                                  .scrollWheelEventFixedPtDeltaAxis1, .scrollWheelEventFixedPtDeltaAxis2] {
                        event.setIntegerValueField(field, value: phase == .changed ? wheel.getIntegerValueField(field) : 0)
                    }
                    event.timestamp = DispatchTime.now().uptimeNanoseconds
                    event.setIntegerValueField(.scrollWheelEventScrollPhase, value: Int64(phase.rawValue))
                    event.postToPid(application.processIdentifier)
                    // Back-to-back phases can be coalesced away by AppKit.
                    if phase != .ended { try await Task.sleep(nanoseconds: 2_000_000) }
                }
                return
            }
        }
        event?.flags = flags
        event?.postToPid(application.processIdentifier)
    }
}

@MainActor
final class Viewer {
    let frames = Frames()
    var target: Target?
    var stream: SCStream?
    var bounds = CGRect.zero
    var hidden = false
    let owner = NSRunningApplication(processIdentifier: getppid())

    private var overviewTask: Task<Void, Never>?
    private var minimizedForOverview = false

    private func watchOverview() {
        guard overviewTask == nil, #available(macOS 27, *),
              let manager = NSRunningApplication.runningApplications(
                withBundleIdentifier: "com.apple.WindowManager").first else { return }
        let ax = AXUIElementCreateApplication(manager.processIdentifier)
        AXUIElementSetMessagingTimeout(ax, 0.08)
        overviewTask = Task { @MainActor [weak self] in
            var clearSamples = 0
            while !Task.isCancelled && !manager.isTerminated {
                try? await Task.sleep(nanoseconds: 150_000_000)
                guard !Task.isCancelled, let self, self.stream != nil,
                      let t = self.target,
                      let children = attribute(ax, kAXChildrenAttribute) as? [AXUIElement] else { continue }
                let overview = children.contains { attribute($0, kAXIdentifierAttribute) as? String == "mc.display" }
                if overview {
                    clearSamples = 0
                    guard !self.minimizedForOverview else { continue }
                    guard attribute(t.window, kAXMinimizedAttribute) as? Bool == false else { continue }
                    self.minimizedForOverview = set(t.window, kAXMinimizedAttribute, kCFBooleanTrue)
                } else if self.minimizedForOverview {
                    // WindowManager removes mc.display before the exit animation finishes.
                    clearSamples += 1
                    guard clearSamples >= 3, let owner = self.owner,
                          NSWorkspace.shared.frontmostApplication?.processIdentifier == owner.processIdentifier
                    else { continue }
                    if attribute(t.window, kAXMinimizedAttribute) as? Bool == true {
                        guard set(t.window, kAXMinimizedAttribute, kCFBooleanFalse) else { continue }
                        try? await Task.sleep(nanoseconds: 250_000_000)
                    }
                    guard !Task.isCancelled, self.stream != nil else { return }
                    guard attribute(t.window, kAXMinimizedAttribute) as? Bool == false,
                          let rect = frame(t.window), !rect.isEmpty else { continue }
                    self.minimizedForOverview = false
                    self.bounds = rect
                    set(t.window, kAXMainAttribute, kCFBooleanTrue)
                    self.restoreHost(t)
                }
            }
        }
    }

    // Unminimizing a native window can put it above its host. Return focus only
    // to the originating IDE window, never over another application or Space.
    func restoreHost(_ t: Target) {
        guard let owner, owner.isActive || t.application.isActive,
              let raw = CommandLine.arguments.dropFirst().first, let id = CGWindowID(raw), id != 0,
              let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, 0) as? [[String: Any]],
              let host = windows.first(where: {
                $0[kCGWindowNumber as String] as? CGWindowID == id &&
                $0[kCGWindowOwnerPID as String] as? pid_t == owner.processIdentifier
              }), let rect = host[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: rect) else { return }
        let app = AXUIElementCreateApplication(owner.processIdentifier)
        guard let main = attribute(app, kAXMainWindowAttribute),
              CFGetTypeID(main) == AXUIElementGetTypeID(),
              frame(main as! AXUIElement)?.integral == bounds.integral else { return }
        if t.application.isActive { _ = owner.activate(options: []) }
        AXUIElementPerformAction(main as! AXUIElement, kAXRaiseAction as CFString)
    }

    func hide() async {
        overviewTask?.cancel()
        overviewTask = nil
        if minimizedForOverview {
            hidden = true
            minimizedForOverview = false
        }
        if let stream {
            self.stream = nil
            try? await stream.stopCapture()
        }
        if let target, !hidden && target.valid {
            hidden = set(target.window, kAXMinimizedAttribute, kCFBooleanTrue)
        }
    }

    func show(_ command: Command) async throws -> Bool {
        guard let x = command.x, let y = command.y, let width = command.width, let height = command.height,
              width > 0, height > 0 else { return false }
        let previous = NSWorkspace.shared.frontmostApplication
        if target == nil { target = try await createTarget() }
        guard let t = target, t.valid else { return false }
        let starting = stream == nil
        if hidden {
            set(t.window, kAXMinimizedAttribute, kCFBooleanFalse)
            hidden = false
            try await Task.sleep(nanoseconds: 180_000_000)
        }
        if starting && !t.isMain {
            set(t.window, kAXMainAttribute, kCFBooleanTrue)
        }
        // Size the source for the workspace, including when the pane is narrower
        // than Dia's native minimum. The canvas always displays the entire frame.
        let factor = max(1, 650 / width, 390 / height)
        var point = CGPoint(x: x, y: y)
        var size = CGSize(width: min(width * factor, 5000), height: min(height * factor, 3500))
        // AppKit clamps a growing window against the right display edge at its
        // old origin. Move left before expanding, then realign after shrinking.
        let position = AXValueCreate(.cgPoint, &point)!
        set(t.window, kAXPositionAttribute, position)
        set(t.window, kAXSizeAttribute, AXValueCreate(.cgSize, &size)!)
        set(t.window, kAXPositionAttribute, position)
        if starting && previous?.processIdentifier == owner?.processIdentifier {
            restoreHost(t)
        }
        guard let measured = frame(t.window), !measured.isEmpty else { return false }
        let resize = bounds.size != measured.size
        bounds = measured
        if !starting && !resize { return true }

        let config = SCStreamConfiguration()
        let scale = min(2, 2880 / bounds.width, 1920 / bounds.height)
        config.width = max(2, Int(bounds.width * scale))
        config.height = max(2, Int(bounds.height * scale))
        config.minimumFrameInterval = CMTime(value: 1, timescale: 24)
        config.queueDepth = 3
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.showsCursor = false
        config.capturesAudio = false
        config.scalesToFit = true
        if #available(macOS 14, *) {
            config.ignoreShadowsSingleWindow = true
            config.ignoreGlobalClipSingleWindow = true
            config.preservesAspectRatio = false
            config.shouldBeOpaque = false
        }
        if let stream {
            try await stream.updateConfiguration(config)
        } else {
            let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
            guard let window = content.windows.first(where: {
                $0.windowID == t.id && $0.owningApplication?.processID == t.application.processIdentifier
            }) else { return false }
            let filter = SCContentFilter(desktopIndependentWindow: window)
            let next = SCStream(filter: filter, configuration: config, delegate: frames)
            try next.addStreamOutput(frames, type: .screen, sampleHandlerQueue: frames.queue)
            try await next.startCapture()
            stream = next
            watchOverview()
            if previous?.processIdentifier == owner?.processIdentifier {
                restoreHost(t)
            }
        }
        return true
    }

    func run() async {
        guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else { status("permission"); return }
        guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
            status("screen"); return
        }
        do {
            for try await line in FileHandle.standardInput.bytes.lines {
                guard line.utf8.count <= 2048,
                      let command = try? JSONDecoder().decode(Command.self, from: Data(line.utf8))
                else { continue }
                if command.kind == "hide" {
                    await hide()
                } else if command.kind == "show" {
                    guard try await show(command) else { status("unavailable"); break }
                    status("ready")
                } else if stream != nil, !minimizedForOverview, let target {
                    guard target.valid else { status("closed"); break }
                    if command.kind == "down" && !target.isMain && owner?.isActive == true {
                        set(target.window, kAXMainAttribute, kCFBooleanTrue)
                        restoreHost(target)
                    }
                    try await target.send(command, bounds: bounds)
                }
            }
        } catch { status("unavailable") }
        await hide()
    }
}

Task { @MainActor in
    let viewer = Viewer()
    await viewer.run()
    withExtendedLifetime(viewer) {}
    exit(0)
}
RunLoop.main.run()

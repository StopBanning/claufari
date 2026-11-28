// The container app. Safari only loads web extensions that ship inside an app, so this
// exists to carry the extension, show whether it is switched on, and jump to the right
// Safari settings pane.
//
//   --register-only     start, let the system notice the extension, quit (no window)
//   --show-settings     open Safari's Extensions settings on this extension, then quit
//   --state             print enabled / disabled / unknown and quit
//   --approve <site>    ask, in a small floating panel on the display in use, whether Claude
//                       may act on <site>; print once / always / keep / none and quit

import AppKit
import SafariServices

let extensionIdentifier = (Bundle.main.bundleIdentifier ?? "local.claufari") + ".Extension"
let arguments = Set(CommandLine.arguments.dropFirst())

func extensionState(_ done: @escaping (String) -> Void) {
    SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionIdentifier) { state, error in
        if let state = state { done(state.isEnabled ? "enabled" : "disabled") }
        else { done("unknown (\(error?.localizedDescription ?? "no detail"))") }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    let status = NSTextField(wrappingLabelWithString: "Checking…")
    var timer: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        if arguments.contains("--register-only") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { NSApp.terminate(nil) }
            return
        }
        if arguments.contains("--state") {
            extensionState { text in
                print(text)
                exit(0)
            }
            return
        }
        if arguments.contains("--show-settings") {
            SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionIdentifier) { error in
                if let error = error { FileHandle.standardError.write("\(error.localizedDescription)\n".data(using: .utf8)!) }
                DispatchQueue.main.async { NSApp.terminate(nil) }
            }
            return
        }
        buildWindow()
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in self?.refresh() }
        NSApp.activate(ignoringOtherApps: true)
    }

    func buildWindow() {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 250),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "Claufari"
        window.isReleasedWhenClosed = false

        let title = NSTextField(labelWithString: "Claufari")
        title.font = .systemFont(ofSize: 20, weight: .semibold)
        let blurb = NSTextField(wrappingLabelWithString:
            "An unofficial, local extension that lets Claude drive Safari tabs you hand to it. " +
            "Turn it on in Safari, then choose which websites it may use.")
        blurb.textColor = .secondaryLabelColor
        status.font = .systemFont(ofSize: 13, weight: .medium)
        let button = NSButton(title: "Open Safari Extension Settings…", target: self, action: #selector(openSettings))
        button.bezelStyle = .rounded
        button.keyEquivalent = "\r"

        let stack = NSStackView(views: [title, blurb, status, button])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 14
        stack.edgeInsets = NSEdgeInsets(top: 24, left: 24, bottom: 24, right: 24)
        stack.translatesAutoresizingMaskIntoConstraints = false
        let content = NSView()
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            stack.topAnchor.constraint(equalTo: content.topAnchor),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: content.bottomAnchor),
        ])
        window.contentView = content
        window.center()
        window.makeKeyAndOrderFront(nil)
    }

    func refresh() {
        extensionState { [weak self] text in
            DispatchQueue.main.async {
                switch text {
                case "enabled": self?.status.stringValue = "● The extension is on in Safari."
                case "disabled": self?.status.stringValue = "○ The extension is off. Turn it on in Safari → Settings → Extensions."
                default: self?.status.stringValue = "Safari has not reported the extension yet (\(text))."
                }
            }
        }
    }

    @objc func openSettings() {
        SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionIdentifier) { _ in }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

// MARK: the approval panel
//
// Shown by the bridge when Claude first wants to act on a site. It is a panel of this app, not
// a Safari window, so it appears on the display the pointer is on, above whatever the person
// is working in, and without taking the keyboard away from it. Web pages and Claude's tools
// have no way to reach it.

final class ApprovalPanel: NSObject, NSWindowDelegate {
    let panel: NSPanel
    var buttons: [NSButton] = []
    var answered = false

    init(site: String) {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 440, height: 168),
                        styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
        panel.title = "Claufari"
        panel.level = .floating
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.delegate = self

        let lead = NSTextField(labelWithString: "Claude wants to click and type on")
        lead.textColor = .secondaryLabelColor
        let name = NSTextField(labelWithString: String(site.prefix(80)))
        name.font = .systemFont(ofSize: 19, weight: .semibold)
        name.lineBreakMode = .byTruncatingMiddle
        let hint = NSTextField(labelWithString: "Until you allow it, Claude can only read this site.")
        hint.font = .systemFont(ofSize: 11)
        hint.textColor = .tertiaryLabelColor

        let keep = NSButton(title: "Keep read-only", target: self, action: #selector(choose(_:)))
        keep.identifier = NSUserInterfaceItemIdentifier("keep")
        let once = NSButton(title: "Once", target: self, action: #selector(choose(_:)))
        once.identifier = NSUserInterfaceItemIdentifier("once")
        let always = NSButton(title: "Always", target: self, action: #selector(choose(_:)))
        always.identifier = NSUserInterfaceItemIdentifier("always")
        always.bezelColor = .systemOrange
        buttons = [keep, once, always]
        for b in buttons { b.bezelStyle = .rounded; b.isEnabled = false }
        let row = NSStackView(views: buttons)
        row.distribution = .fillEqually
        row.spacing = 8

        let stack = NSStackView(views: [lead, name, hint, row])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 6
        stack.setCustomSpacing(14, after: hint)
        stack.edgeInsets = NSEdgeInsets(top: 16, left: 20, bottom: 16, right: 20)
        stack.translatesAutoresizingMaskIntoConstraints = false
        let content = NSView()
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            stack.topAnchor.constraint(equalTo: content.topAnchor),
            stack.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            row.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -40),
        ])
        panel.contentView = content
    }

    func show() {
        // The display the pointer is on is the one the person is using.
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
        if let area = screen?.visibleFrame {
            let size = panel.frame.size
            panel.setFrameOrigin(NSPoint(x: area.midX - size.width / 2, y: area.maxY - size.height - area.height * 0.18))
        }
        panel.orderFrontRegardless()
        // A short pause before the buttons work, so a click already on its way to something
        // else cannot grant anything.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { for b in self.buttons { b.isEnabled = true } }
    }

    func finish(_ choice: String) {
        if answered { return }
        answered = true
        print(choice)
        fflush(stdout)
        exit(0)
    }

    @objc func choose(_ sender: NSButton) { finish(sender.identifier?.rawValue ?? "none") }
    func windowWillClose(_ notification: Notification) { finish("none") }
}

let rawArguments = Array(CommandLine.arguments.dropFirst())
if let at = rawArguments.firstIndex(of: "--approve"), at + 1 < rawArguments.count {
    let approvalApp = NSApplication.shared
    approvalApp.setActivationPolicy(.accessory)
    let approval = ApprovalPanel(site: rawArguments[at + 1])
    approval.show()
    // If whoever asked has gone away, or nobody answers for a long time, the question is moot.
    let started = Date()
    let watch = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
        if getppid() == 1 || Date().timeIntervalSince(started) > 600 { approval.finish("none") }
    }
    RunLoop.main.add(watch, forMode: .common)
    approvalApp.run()
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
let quiet = arguments.contains("--register-only") || arguments.contains("--state") || arguments.contains("--show-settings")
app.setActivationPolicy(quiet ? .prohibited : .regular)
app.run()

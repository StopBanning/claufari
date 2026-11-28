// The container app. Safari only loads web extensions that ship inside an app, so this
// exists to carry the extension, show whether it is switched on, and jump to the right
// Safari settings pane.
//
//   --register-only     start, let the system notice the extension, quit (no window)
//   --show-settings     open Safari's Extensions settings on this extension, then quit
//   --state             print enabled / disabled / unknown and quit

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

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
let quiet = arguments.contains("--register-only") || arguments.contains("--state") || arguments.contains("--show-settings")
app.setActivationPolicy(quiet ? .prohibited : .regular)
app.run()

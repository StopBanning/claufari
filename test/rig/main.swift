// A minimal WebKit host for Safari Web Extensions, used only for testing.
//
// It loads an unpacked extension through WKWebExtensionController (the same
// WebKit layer Safari's extension support is built on), gives it windows and
// tabs, and takes commands as JSON lines on stdin. It never touches Safari.
//
//   rig --extension <dir> [--url <url>]... [--size 1200x800] [--onscreen]
//
// stdout: one JSON object per line ({"event": ...}).

import AppKit
import WebKit

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ obj: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(obj),
          let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
          let line = String(data: data, encoding: .utf8) else {
        print("{\"event\":\"emit-failed\"}")
        return
    }
    print(line)
}

func jsonSafe(_ value: Any?) -> Any {
    guard let value = value else { return NSNull() }
    if JSONSerialization.isValidJSONObject([value]) { return value }
    return String(describing: value)
}

final class KeyableWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

@MainActor
final class RigTab: NSObject, WKWebExtensionTab, WKNavigationDelegate, WKUIDelegate {
    private(set) var webView: WKWebView
    private(set) var isExtensionView = false
    weak var owner: RigWindow?
    unowned let rig: Rig
    private var observations: [NSKeyValueObservation] = []
    let serial: Int

    init(rig: Rig, configuration: WKWebViewConfiguration, size: NSSize, extensionView: Bool = false) {
        self.rig = rig
        self.serial = rig.nextSerial()
        self.webView = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: configuration)
        self.isExtensionView = extensionView
        super.init()
        wire()
    }

    private func wire() {
        observations.removeAll()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isInspectable = true
        webView.autoresizingMask = [.width, .height]
        observations.append(webView.observe(\.title) { [weak self] _, _ in
            Task { @MainActor in self?.changed(.title) }
        })
        observations.append(webView.observe(\.url) { [weak self] _, _ in
            Task { @MainActor in self?.changed(.URL) }
        })
        observations.append(webView.observe(\.isLoading) { [weak self] _, _ in
            Task { @MainActor in self?.changed(.loading) }
        })
    }

    // Load a URL, replacing the web view first when it is the wrong kind for that URL.
    func load(_ url: URL) {
        let base = rig.context?.baseURL
        let wantsExtensionView = base != nil && url.scheme == base!.scheme && url.host == base!.host
        if ProcessInfo.processInfo.environment["RIG_DEBUG"] != nil {
            emit(["event": "tab-load", "tab": serial, "url": url.absoluteString, "swap": wantsExtensionView != isExtensionView])
        }
        if wantsExtensionView != isExtensionView {
            let cfg = wantsExtensionView ? (rig.context.webViewConfiguration ?? rig.makeTabConfiguration()) : rig.makeTabConfiguration()
            let old = webView
            let fresh = WKWebView(frame: old.frame, configuration: cfg)
            let wasShown = old.superview
            old.navigationDelegate = nil
            old.uiDelegate = nil
            old.removeFromSuperview()
            webView = fresh
            isExtensionView = wantsExtensionView
            wire()
            if let parent = wasShown {
                fresh.frame = parent.bounds
                parent.addSubview(fresh)
                owner?.nsWindow.makeFirstResponder(fresh)
            }
        }
        webView.load(URLRequest(url: url))
    }

    func changed(_ properties: WKWebExtension.TabChangedProperties) {
        guard owner != nil else { return }
        rig.controller.didChangeTabProperties(properties, for: self)
    }

    // MARK: WKWebExtensionTab

    func window(for context: WKWebExtensionContext) -> (any WKWebExtensionWindow)? { owner }
    func indexInWindow(for context: WKWebExtensionContext) -> Int { owner?.tabs.firstIndex(of: self) ?? 0 }
    func webView(for context: WKWebExtensionContext) -> WKWebView? { webView }
    func title(for context: WKWebExtensionContext) -> String? { webView.title }
    func url(for context: WKWebExtensionContext) -> URL? { webView.url }
    func isLoadingComplete(for context: WKWebExtensionContext) -> Bool { !webView.isLoading }
    func size(for context: WKWebExtensionContext) -> CGSize { webView.frame.size }
    func isSelected(for context: WKWebExtensionContext) -> Bool { owner?.activeTab === self }

    func takeSnapshot(using configuration: WKSnapshotConfiguration, for context: WKWebExtensionContext,
                      completionHandler: @escaping (NSImage?, (any Error)?) -> Void) {
        let debug = ProcessInfo.processInfo.environment["RIG_DEBUG"] != nil
        let rect = configuration.rect
        let cfg = WKSnapshotConfiguration()
        cfg.afterScreenUpdates = configuration.afterScreenUpdates
        if !rect.isNull && !rect.isEmpty && !rect.isInfinite { cfg.rect = rect }
        if let w = configuration.snapshotWidth, w.doubleValue > 0 { cfg.snapshotWidth = w }
        webView.takeSnapshot(with: cfg) { image, error in
            if debug {
                emit(["event": "snapshot-hook", "width": Double(image?.size.width ?? -1), "height": Double(image?.size.height ?? -1),
                      "rect": "\(rect)", "snapshotWidth": configuration.snapshotWidth?.doubleValue ?? -1,
                      "afterScreenUpdates": configuration.afterScreenUpdates,
                      "error": error.map { String(describing: $0) } ?? NSNull()])
            }
            completionHandler(image, error)
        }
    }

    func loadURL(_ url: URL, for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
        load(url)
        completionHandler(nil)
    }

    func reload(fromOrigin: Bool, for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
        if fromOrigin { webView.reloadFromOrigin() } else { webView.reload() }
        completionHandler(nil)
    }

    func goBack(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
        if ProcessInfo.processInfo.environment["RIG_DEBUG"] != nil { emit(["event": "tab-goBack", "tab": serial, "canGoBack": webView.canGoBack]) }
        webView.goBack()
        completionHandler(nil)
    }

    func goForward(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
        webView.goForward()
        completionHandler(nil)
    }

    func activate(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
        owner?.activate(self)
        completionHandler(nil)
    }

    func close(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
        owner?.closeTab(self)
        completionHandler(nil)
    }

    // MARK: WKUIDelegate

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let owner = owner else { return nil }
        let tab = owner.addTab(configuration: configuration, activate: true)
        emit(["event": "popup-tab", "url": navigationAction.request.url?.absoluteString ?? ""])
        return tab.webView
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        emit(["event": "dialog", "type": "alert", "message": message])
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        emit(["event": "dialog", "type": "confirm", "message": message])
        completionHandler(true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        emit(["event": "dialog", "type": "prompt", "message": prompt])
        completionHandler(defaultText)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        emit(["event": "open-panel"])
        completionHandler(nil)
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        emit(["event": "did-finish", "tab": serial, "url": webView.url?.absoluteString ?? ""])
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        emit(["event": "did-fail", "tab": serial, "error": error.localizedDescription])
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        emit(["event": "did-fail-provisional", "tab": serial, "error": error.localizedDescription])
    }
}

@MainActor
final class RigWindow: NSObject, WKWebExtensionWindow, NSWindowDelegate {
    let nsWindow: KeyableWindow
    var tabs: [RigTab] = []
    var activeTab: RigTab?
    unowned let rig: Rig
    let serial: Int

    init(rig: Rig, frame: NSRect, onscreen: Bool) {
        self.rig = rig
        self.serial = rig.nextSerial()
        nsWindow = KeyableWindow(contentRect: frame, styleMask: onscreen ? [.titled, .resizable, .closable] : [.borderless],
                                 backing: .buffered, defer: false)
        super.init()
        nsWindow.isReleasedWhenClosed = false
        nsWindow.delegate = self
        nsWindow.title = "extension test rig"
        if onscreen {
            nsWindow.orderBack(nil)
        } else {
            // Borderless windows are not constrained to a screen: park it far off to the side.
            nsWindow.setFrameOrigin(NSPoint(x: -20000, y: -20000))
            nsWindow.orderBack(nil)
        }
    }

    var viewportSize: NSSize { nsWindow.contentView?.bounds.size ?? nsWindow.frame.size }

    @discardableResult
    func addTab(configuration: WKWebViewConfiguration? = nil, url: URL? = nil, activate: Bool, at index: Int? = nil) -> RigTab {
        let tab = RigTab(rig: rig, configuration: configuration ?? rig.makeTabConfiguration(), size: viewportSize)
        tab.owner = self
        if let index = index, index <= tabs.count { tabs.insert(tab, at: index) } else { tabs.append(tab) }
        rig.controller.didOpenTab(tab)
        if activate || activeTab == nil { self.activate(tab) }
        if let url = url { tab.load(url) }
        return tab
    }

    func activate(_ tab: RigTab) {
        guard tabs.contains(tab) else { return }
        let previous = activeTab
        if previous === tab && tab.webView.superview != nil { return }
        previous?.webView.removeFromSuperview()
        activeTab = tab
        if let content = nsWindow.contentView {
            tab.webView.frame = content.bounds
            content.addSubview(tab.webView)
            nsWindow.makeFirstResponder(tab.webView)
        }
        rig.controller.didActivateTab(tab, previousActiveTab: previous)
        rig.controller.didSelectTabs([tab])
        if let previous = previous, previous !== tab { rig.controller.didDeselectTabs([previous]) }
    }

    func closeTab(_ tab: RigTab) {
        guard let index = tabs.firstIndex(of: tab) else { return }
        tabs.remove(at: index)
        tab.webView.removeFromSuperview()
        tab.owner = nil
        rig.controller.didCloseTab(tab, windowIsClosing: false)
        if activeTab === tab {
            activeTab = nil
            if let next = tabs.indices.contains(index) ? tabs[index] : tabs.last { activate(next) }
        }
        emit(["event": "tab-closed", "tab": tab.serial])
    }

    // MARK: WKWebExtensionWindow

    func tabs(for context: WKWebExtensionContext) -> [any WKWebExtensionTab] { tabs }
    func activeTab(for context: WKWebExtensionContext) -> (any WKWebExtensionTab)? { activeTab }
    func windowType(for context: WKWebExtensionContext) -> WKWebExtension.WindowType { .normal }
    func windowState(for context: WKWebExtensionContext) -> WKWebExtension.WindowState { .normal }
    func isPrivate(for context: WKWebExtensionContext) -> Bool { false }
    func screenFrame(for context: WKWebExtensionContext) -> CGRect { nsWindow.screen?.frame ?? NSScreen.main?.frame ?? .zero }
    func frame(for context: WKWebExtensionContext) -> CGRect { nsWindow.frame }

    func setFrame(_ frame: CGRect, for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
        // Only the size matters here; keep the window where the rig parked it.
        var f = nsWindow.frame
        f.size = frame.size
        nsWindow.setFrame(f, display: true)
        completionHandler(nil)
    }

    func focus(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
        rig.focused = self
        rig.controller.didFocusWindow(self)
        completionHandler(nil)
    }

    func close(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
        rig.closeWindow(self)
        completionHandler(nil)
    }
}

@MainActor
final class Rig: NSObject, WKWebExtensionControllerDelegate {
    var controller: WKWebExtensionController!
    var context: WKWebExtensionContext!
    var windows: [RigWindow] = []
    var focused: RigWindow?
    var onscreen = false
    var size = NSSize(width: 1200, height: 800)
    let dataStore = WKWebsiteDataStore.nonPersistent()
    private var serialCounter = 0

    func nextSerial() -> Int { serialCounter += 1; return serialCounter }

    func makeTabConfiguration() -> WKWebViewConfiguration {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = dataStore
        cfg.webExtensionController = controller
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = true
        return cfg
    }

    @discardableResult
    func openWindow(urls: [URL], focus: Bool, size: NSSize? = nil) -> RigWindow {
        let s = size ?? self.size
        let frame = NSRect(x: 60, y: 60, width: s.width, height: s.height)
        let window = RigWindow(rig: self, frame: frame, onscreen: onscreen)
        windows.append(window)
        controller.didOpenWindow(window)
        if focus || focused == nil {
            focused = window
            controller.didFocusWindow(window)
        }
        if urls.isEmpty {
            window.addTab(activate: true)
        } else {
            for (i, url) in urls.enumerated() { window.addTab(url: url, activate: i == 0) }
        }
        return window
    }

    func closeWindow(_ window: RigWindow) {
        guard let index = windows.firstIndex(of: window) else { return }
        for tab in window.tabs {
            tab.webView.removeFromSuperview()
            tab.owner = nil
            controller.didCloseTab(tab, windowIsClosing: true)
        }
        window.tabs = []
        windows.remove(at: index)
        window.nsWindow.orderOut(nil)
        controller.didCloseWindow(window)
        if focused === window {
            focused = windows.last
            controller.didFocusWindow(focused)
        }
        emit(["event": "window-closed", "window": window.serial])
    }

    func allTabs() -> [RigTab] { windows.flatMap { $0.tabs } }

    func tab(_ serialOrIndex: Int?) -> RigTab? {
        let tabs = allTabs()
        guard let n = serialOrIndex else { return focused?.activeTab ?? tabs.first }
        if let bySerial = tabs.first(where: { $0.serial == n }) { return bySerial }
        return tabs.indices.contains(n) ? tabs[n] : nil
    }

    // MARK: WKWebExtensionControllerDelegate

    func webExtensionController(_ controller: WKWebExtensionController,
                                openWindowsFor extensionContext: WKWebExtensionContext) -> [any WKWebExtensionWindow] {
        // The focused window comes first, as the API expects.
        var ordered: [RigWindow] = []
        if let f = focused { ordered.append(f) }
        ordered.append(contentsOf: windows.filter { $0 !== focused })
        return ordered
    }

    func webExtensionController(_ controller: WKWebExtensionController,
                                focusedWindowFor extensionContext: WKWebExtensionContext) -> (any WKWebExtensionWindow)? {
        focused
    }

    func webExtensionController(_ controller: WKWebExtensionController,
                                openNewWindowUsing configuration: WKWebExtension.WindowConfiguration,
                                for extensionContext: WKWebExtensionContext,
                                completionHandler: @escaping ((any WKWebExtensionWindow)?, (any Error)?) -> Void) {
        var s: NSSize? = nil
        let f = configuration.frame
        if !f.width.isNaN && !f.height.isNaN && f.width > 50 && f.height > 50 { s = f.size }
        let window = openWindow(urls: configuration.tabURLs, focus: configuration.shouldBeFocused, size: s)
        emit(["event": "window-opened", "window": window.serial, "focused": configuration.shouldBeFocused])
        completionHandler(window, nil)
    }

    func webExtensionController(_ controller: WKWebExtensionController,
                                openNewTabUsing configuration: WKWebExtension.TabConfiguration,
                                for extensionContext: WKWebExtensionContext,
                                completionHandler: @escaping ((any WKWebExtensionTab)?, (any Error)?) -> Void) {
        let target = (configuration.window as? RigWindow) ?? focused ?? windows.first
        guard let window = target else {
            let w = openWindow(urls: configuration.url.map { [$0] } ?? [], focus: true)
            completionHandler(w.activeTab, nil)
            return
        }
        let tab = window.addTab(url: configuration.url, activate: configuration.shouldBeActive, at: configuration.index)
        emit(["event": "tab-opened", "tab": tab.serial, "active": configuration.shouldBeActive])
        completionHandler(tab, nil)
    }

    func webExtensionController(_ controller: WKWebExtensionController,
                                promptForPermissions permissions: Set<WKWebExtension.Permission>,
                                in tab: (any WKWebExtensionTab)?, for extensionContext: WKWebExtensionContext,
                                completionHandler: @escaping (Set<WKWebExtension.Permission>, Date?) -> Void) {
        emit(["event": "prompt-permissions", "permissions": permissions.map { $0.rawValue }])
        completionHandler(permissions, nil)
    }

    func webExtensionController(_ controller: WKWebExtensionController,
                                promptForPermissionToAccess urls: Set<URL>,
                                in tab: (any WKWebExtensionTab)?, for extensionContext: WKWebExtensionContext,
                                completionHandler: @escaping (Set<URL>, Date?) -> Void) {
        emit(["event": "prompt-urls", "count": urls.count])
        completionHandler(urls, nil)
    }

    func webExtensionController(_ controller: WKWebExtensionController,
                                promptForPermissionMatchPatterns matchPatterns: Set<WKWebExtension.MatchPattern>,
                                in tab: (any WKWebExtensionTab)?, for extensionContext: WKWebExtensionContext,
                                completionHandler: @escaping (Set<WKWebExtension.MatchPattern>, Date?) -> Void) {
        emit(["event": "prompt-patterns", "count": matchPatterns.count])
        completionHandler(matchPatterns, nil)
    }

    func webExtensionController(_ controller: WKWebExtensionController, sendMessage message: Any,
                                toApplicationWithIdentifier applicationIdentifier: String?,
                                for extensionContext: WKWebExtensionContext,
                                replyHandler: @escaping (Any?, (any Error)?) -> Void) {
        emit(["event": "native-message", "app": applicationIdentifier ?? "", "message": jsonSafe(message)])
        replyHandler(["ok": true], nil)
    }

    func webExtensionController(_ controller: WKWebExtensionController,
                                presentActionPopup action: WKWebExtension.Action,
                                for context: WKWebExtensionContext,
                                completionHandler: @escaping ((any Error)?) -> Void) {
        emit(["event": "present-popup"])
        completionHandler(nil)
    }

    // MARK: stdin commands

    func handle(_ cmd: [String: Any]) {
        let id = cmd["id"] ?? NSNull()
        let name = cmd["cmd"] as? String ?? ""
        switch name {
        case "quit":
            emit(["event": "bye"])
            exit(0)
        case "tabs":
            let list: [[String: Any]] = allTabs().map { t in
                ["tab": t.serial, "window": t.owner?.serial ?? 0, "active": t.owner?.activeTab === t,
                 "url": t.webView.url?.absoluteString ?? "", "title": t.webView.title ?? "", "loading": t.webView.isLoading]
            }
            emit(["event": "result", "id": id, "tabs": list, "windows": windows.count])
        case "open":
            let url = (cmd["url"] as? String).flatMap { URL(string: $0) }
            if (cmd["window"] as? String) == "new" {
                // A window of the person's own, opened behind the others: a tab in it is never Claude's.
                let window = openWindow(urls: url.map { [$0] } ?? [], focus: false)
                emit(["event": "result", "id": id, "tab": window.tabs.first?.serial ?? 0, "window": window.serial])
                return
            }
            let window = focused ?? openWindow(urls: [], focus: true)
            let tab = window.addTab(url: url, activate: (cmd["active"] as? Bool) ?? true)
            emit(["event": "result", "id": id, "tab": tab.serial])
        case "close":
            guard let tab = tab(cmd["tab"] as? Int), let window = tab.owner else {
                emit(["event": "result", "id": id, "error": "no tab"]); return
            }
            if window.tabs.count == 1 { closeWindow(window) } else { window.closeTab(tab) }
            emit(["event": "result", "id": id, "ok": true])
        case "eval":
            guard let tab = tab(cmd["tab"] as? Int), let js = cmd["js"] as? String else {
                emit(["event": "result", "id": id, "error": "no tab or js"]); return
            }
            tab.webView.evaluateJavaScript(js) { value, error in
                if let error = error {
                    emit(["event": "result", "id": id, "error": String(describing: error)])
                } else {
                    emit(["event": "result", "id": id, "value": jsonSafe(value)])
                }
            }
        case "call":
            guard let tab = tab(cmd["tab"] as? Int), let js = cmd["js"] as? String else {
                emit(["event": "result", "id": id, "error": "no tab or js"]); return
            }
            tab.webView.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .success(let value): emit(["event": "result", "id": id, "value": jsonSafe(value)])
                case .failure(let error): emit(["event": "result", "id": id, "error": String(describing: error)])
                }
            }
        case "history":
            guard let tab = tab(cmd["tab"] as? Int) else { emit(["event": "result", "id": id, "error": "no tab"]); return }
            let list = tab.webView.backForwardList
            emit(["event": "result", "id": id, "back": list.backList.map { $0.url.absoluteString }, "current": list.currentItem?.url.absoluteString ?? "",
                  "forward": list.forwardList.map { $0.url.absoluteString }, "canGoForward": tab.webView.canGoForward])
        case "front":
            emit(["event": "result", "id": id, "appActive": NSApp.isActive,
                  "frontmost": NSWorkspace.shared.frontmostApplication?.localizedName ?? "",
                  "frontmostIsRig": NSWorkspace.shared.frontmostApplication?.processIdentifier == ProcessInfo.processInfo.processIdentifier])
        case "click":
            guard let tab = tab(cmd["tab"] as? Int), let x = cmd["x"] as? Double, let y = cmd["y"] as? Double else {
                emit(["event": "result", "id": id, "error": "no tab or point"]); return
            }
            trustedClick(tab: tab, x: x, y: y)
            emit(["event": "result", "id": id, "ok": true])
        case "type":
            guard let tab = tab(cmd["tab"] as? Int), let text = cmd["text"] as? String else {
                emit(["event": "result", "id": id, "error": "no tab or text"]); return
            }
            trustedType(tab: tab, text: text)
            emit(["event": "result", "id": id, "ok": true])
        case "snapshot":
            guard let tab = tab(cmd["tab"] as? Int), let path = cmd["path"] as? String else {
                emit(["event": "result", "id": id, "error": "no tab or path"]); return
            }
            tab.webView.takeSnapshot(with: nil) { image, error in
                guard let image = image, let tiff = image.tiffRepresentation,
                      let rep = NSBitmapImageRep(data: tiff),
                      let png = rep.representation(using: .png, properties: [:]) else {
                    emit(["event": "result", "id": id, "error": String(describing: error)]); return
                }
                try? png.write(to: URL(fileURLWithPath: path))
                emit(["event": "result", "id": id, "path": path, "width": rep.pixelsWide, "height": rep.pixelsHigh])
            }
        case "action":
            context.performAction(for: tab(cmd["tab"] as? Int))
            emit(["event": "result", "id": id, "ok": true])
        case "reload-extension":
            // What Safari does on an extension update: the background page is thrown away and
            // started again, while windows and tabs stay as they are.
            do {
                try controller.unload(context)
                try controller.load(context)
                context.loadBackgroundContent { error in
                    emit(["event": "result", "id": id, "ok": error == nil, "error": error.map { String(describing: $0) } ?? NSNull()])
                }
            } catch {
                emit(["event": "result", "id": id, "error": String(describing: error)])
            }
        case "errors":
            emit(["event": "result", "id": id, "errors": context.errors.map { String(describing: $0) }])
        case "key-window":
            let window = (tab(cmd["tab"] as? Int)?.owner) ?? focused
            if wantsActivation { window?.nsWindow.makeKey() }
            emit(["event": "result", "id": id, "isKey": window?.nsWindow.isKeyWindow ?? false, "appActive": NSApp.isActive])
        default:
            emit(["event": "result", "id": id, "error": "unknown command \(name)"])
        }
    }

    // Real NSEvents delivered straight to the web view: WebKit treats these as user input (isTrusted).
    func trustedClick(tab: RigTab, x: Double, y: Double) {
        guard let window = tab.owner?.nsWindow else { return }
        let view = tab.webView
        let inView = NSPoint(x: x, y: view.isFlipped ? y : Double(view.bounds.height) - y)
        let inWindow = view.convert(inView, to: nil)
        let now = ProcessInfo.processInfo.systemUptime
        for (type, pressure) in [(NSEvent.EventType.leftMouseDown, Float(1)), (NSEvent.EventType.leftMouseUp, Float(0))] {
            if let event = NSEvent.mouseEvent(with: type, location: inWindow, modifierFlags: [], timestamp: now,
                                              windowNumber: window.windowNumber, context: nil, eventNumber: 0,
                                              clickCount: 1, pressure: pressure) {
                if type == .leftMouseDown { view.mouseDown(with: event) } else { view.mouseUp(with: event) }
            }
        }
    }

    func trustedType(tab: RigTab, text: String) {
        guard let window = tab.owner?.nsWindow else { return }
        let now = ProcessInfo.processInfo.systemUptime
        for ch in text {
            let s = String(ch)
            for type in [NSEvent.EventType.keyDown, NSEvent.EventType.keyUp] {
                if let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [], timestamp: now,
                                                windowNumber: window.windowNumber, context: nil, characters: s,
                                                charactersIgnoringModifiers: s, isARepeat: false, keyCode: 0) {
                    if type == .keyDown { tab.webView.keyDown(with: event) } else { tab.webView.keyUp(with: event) }
                }
            }
        }
    }
}

// MARK: - main

@MainActor
func start() async {
    var extensionPath: String?
    var urls: [URL] = []
    var earlyLoad = false
    var persistId: UUID?
    let rig = Rig()
    var args = Array(CommandLine.arguments.dropFirst())
    while !args.isEmpty {
        let a = args.removeFirst()
        switch a {
        case "--extension": extensionPath = args.isEmpty ? nil : args.removeFirst()
        case "--url": if !args.isEmpty, let u = URL(string: args.removeFirst()) { urls.append(u) }
        case "--size":
            if !args.isEmpty {
                let parts = args.removeFirst().split(separator: "x").compactMap { Double($0) }
                if parts.count == 2 { rig.size = NSSize(width: parts[0], height: parts[1]) }
            }
        case "--onscreen": rig.onscreen = true
        case "--activate": break
        case "--early-load": earlyLoad = true
        case "--persist": persistId = args.isEmpty ? nil : UUID(uuidString: args.removeFirst())
        default: emit(["event": "warning", "message": "unknown argument \(a)"])
        }
    }
    guard let path = extensionPath else {
        emit(["event": "fatal", "message": "usage: rig --extension <dir> [--url <url>]"])
        exit(2)
    }

    // With --persist <uuid> extension storage is kept on disk under that identifier, so it
    // survives the "reload-extension" command the way it survives a reload in Safari.
    let configuration = persistId.map { WKWebExtensionController.Configuration(identifier: $0) } ?? WKWebExtensionController.Configuration.nonPersistent()
    rig.controller = WKWebExtensionController(configuration: configuration)
    rig.controller.delegate = rig

    do {
        let ext = try await WKWebExtension(resourceBaseURL: URL(fileURLWithPath: path, isDirectory: true))
        let context = WKWebExtensionContext(for: ext)
        // WebKit keeps extension storage under the context's identifier, which is new on every
        // launch unless set. With --persist it is fixed, so a rig started again with the same
        // storage is the same profile's copy coming back, as when Safari is reopened.
        if let persistId { context.uniqueIdentifier = persistId.uuidString.lowercased() }
        context.isInspectable = true
        context.hasAccessToPrivateData = true
        rig.context = context
        for permission in ext.requestedPermissions { context.setPermissionStatus(.grantedExplicitly, for: permission) }
        for pattern in ext.allRequestedMatchPatterns { context.setPermissionStatus(.grantedExplicitly, for: pattern) }
        context.setPermissionStatus(.grantedExplicitly, for: WKWebExtension.MatchPattern.allURLs())
        context.setPermissionStatus(.grantedExplicitly, for: WKWebExtension.MatchPattern.allHostsAndSchemes())

        // Windows exist before the extension loads, as they would in a running browser.
        let first = rig.openWindow(urls: earlyLoad ? urls : [], focus: true)

        try rig.controller.load(context)
        emit([
            "event": "extension-loaded",
            "name": ext.displayName ?? "",
            "manifestVersion": ext.manifestVersion,
            "hasBackground": ext.hasBackgroundContent,
            "persistentBackground": ext.hasPersistentBackgroundContent,
            "hasInjectedContent": ext.hasInjectedContent,
            "baseURL": context.baseURL.absoluteString,
            "requestedPermissions": ext.requestedPermissions.map { $0.rawValue }.sorted(),
            "manifestErrors": ext.errors.map { $0.localizedDescription },
        ])
        context.loadBackgroundContent { error in
            emit(["event": "background-loaded", "error": error.map { String(describing: $0) } ?? NSNull(),
                  "contextErrors": context.errors.map { $0.localizedDescription }])
            if !earlyLoad {
                for (i, url) in urls.enumerated() {
                    if i == 0, let tab = first.activeTab { tab.load(url) }
                    else { first.addTab(url: url, activate: false) }
                }
            }
        }
    } catch {
        emit(["event": "fatal", "message": "could not load extension: \(error)"])
        exit(3)
    }

    NotificationCenter.default.addObserver(forName: WKWebExtensionContext.errorsDidUpdateNotification, object: nil, queue: .main) { _ in
        Task { @MainActor in
            emit(["event": "context-errors", "errors": rig.context.errors.map { $0.localizedDescription }])
        }
    }

    // stdin: JSON lines.
    let input = FileHandle.standardInput
    var pending = Data()
    input.readabilityHandler = { handle in
        let data = handle.availableData
        if data.isEmpty {
            // Parent went away: do not linger.
            exit(0)
        }
        DispatchQueue.main.async {
            pending.append(data)
            while let nl = pending.firstIndex(of: 0x0A) {
                let line = pending.subdata(in: pending.startIndex..<nl)
                pending.removeSubrange(pending.startIndex...nl)
                guard !line.isEmpty,
                      let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { continue }
                MainActor.assumeIsolated { rig.handle(obj) }
            }
        }
    }
    keepAlive = rig
}

nonisolated(unsafe) var keepAlive: AnyObject?

let app = NSApplication.shared
// Never take focus from whoever is using the Mac: the rig is a background process
// unless a test explicitly asks for an active, focused window.
let wantsActivation = CommandLine.arguments.contains("--activate")
app.setActivationPolicy(wantsActivation ? .accessory : .prohibited)
Task { @MainActor in await start() }
app.run()

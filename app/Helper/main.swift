// Claufari Helper: makes real clicks in Safari through macOS Accessibility.
//
// A click made by script inside a page is not "trusted", and some sites ignore it. A press
// made through Accessibility is a real one: the page receives genuine mousedown, mouseup and
// click, the pointer does not move and Safari stays where it is.
//
// Accessibility is a broad permission, so this program is deliberately narrow:
//   * it has three operations: press, focus, set value;
//   * each acts on one element: the one whose class list carries a random marker that
//     Claufari's own extension put there a moment ago;
//   * it only looks inside Safari's windows (a test may name another process when it starts
//     the helper, never afterwards);
//   * it takes requests only from the bridge, over a socket in the user's settings folder,
//     after both sides have proved they hold the bridge secret.
// It has no operation that takes screen coordinates, a key, a script or another app.

import AppKit
import ApplicationServices
import CryptoKit
import Foundation

// MARK: settings

let environment = ProcessInfo.processInfo.environment
let home = environment["CIS_HOME"] ?? (NSHomeDirectory() + "/Library/Application Support/Claufari")
let socketPath = home + "/ax.sock"
let testTarget: pid_t? = environment["CIS_AX_TARGET_PID"].flatMap { Int32($0) }

func readToken() -> String {
    guard let data = FileManager.default.contents(atPath: home + "/config.json"),
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let token = json["token"] as? String, token.count >= 32 else { return "" }
    return token
}

func hmac(_ token: String, _ message: String) -> String {
    let key = SymmetricKey(data: Data(token.utf8))
    return HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: key).map { String(format: "%02x", $0) }.joined()
}

func randomHex(_ bytes: Int) -> String {
    (0..<bytes).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
}

// MARK: accessibility

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    (attribute(element, kAXChildrenAttribute as String) as? [AXUIElement]) ?? []
}

func frame(of window: AXUIElement) -> CGRect? {
    guard let p = attribute(window, kAXPositionAttribute as String), let s = attribute(window, kAXSizeAttribute as String) else { return nil }
    var point = CGPoint.zero
    var size = CGSize.zero
    // swiftlint:disable:next force_cast
    guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
    return CGRect(origin: point, size: size)
}

/// The processes this helper may look into: Safari, or the one a test named at launch.
func targets() -> [pid_t] {
    if let pid = testTarget { return [pid] }
    return NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.Safari").map { $0.processIdentifier }
}

var flagged = Set<pid_t>()

/// WebKit builds its accessibility tree only when an assistive program is present. This says
/// one is, for as long as the helper runs; `clearFlags` takes it back.
func ensureTree(_ pid: pid_t) -> AXUIElement {
    let app = AXUIElementCreateApplication(pid)
    if !flagged.contains(pid) {
        AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        flagged.insert(pid)
    }
    return app
}

func clearFlags() {
    for pid in flagged {
        AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), "AXManualAccessibility" as CFString, kCFBooleanFalse)
    }
    flagged.removeAll()
}

/// Depth-first search for the element whose DOM class list contains the marker.
func findMarked(in root: AXUIElement, marker: String, budget: inout Int, depth: Int = 0) -> AXUIElement? {
    if budget <= 0 || depth > 80 { return nil }
    budget -= 1
    if let classes = attribute(root, "AXDOMClassList") as? [String], classes.contains(marker) { return root }
    for child in children(root) {
        if let hit = findMarked(in: child, marker: marker, budget: &budget, depth: depth + 1) { return hit }
    }
    return nil
}

func locate(marker: String, bounds: CGRect?) -> (element: AXUIElement?, why: String) {
    let pids = targets()
    if pids.isEmpty { return (nil, "safari-not-running") }
    // The tree is built lazily: the first look may come back without the page in it.
    for attempt in 0..<8 {
        for pid in pids {
            let app = ensureTree(pid)
            var windows = (attribute(app, kAXWindowsAttribute as String) as? [AXUIElement]) ?? []
            if let wanted = bounds {
                // The window the extension named is searched first; the marker is random, so
                // finding it anywhere in this app's windows still means "that element".
                func distance(_ window: AXUIElement) -> CGFloat {
                    guard let f = frame(of: window) else { return .greatestFiniteMagnitude }
                    let dx = abs(f.minX - wanted.minX)
                    let dy = abs(f.minY - wanted.minY)
                    let dw = abs(f.width - wanted.width)
                    let dh = abs(f.height - wanted.height)
                    return dx + dy + dw + dh
                }
                windows.sort { distance($0) < distance($1) }
            }
            for window in windows {
                var budget = 40000
                if let hit = findMarked(in: window, marker: marker, budget: &budget) { return (hit, "") }
            }
        }
        if attempt < 7 { usleep(150_000) }
    }
    return (nil, "element-not-found")
}

func perform(_ request: [String: Any]) -> [String: Any] {
    guard AXIsProcessTrusted() else { return ["ok": false, "reason": "not-allowed"] }
    guard let marker = request["marker"] as? String, marker.range(of: "^cfr-[0-9a-f]{16,64}$", options: .regularExpression) != nil else {
        return ["ok": false, "reason": "bad-marker"]
    }
    var bounds: CGRect?
    if let b = request["bounds"] as? [Double], b.count == 4 { bounds = CGRect(x: b[0], y: b[1], width: b[2], height: b[3]) }
    let found = locate(marker: marker, bounds: bounds)
    guard let element = found.element else { return ["ok": false, "reason": found.why] }
    let role = (attribute(element, kAXRoleAttribute as String) as? String) ?? ""
    switch request["action"] as? String ?? "" {
    case "press":
        if request["focus"] as? Bool == true {
            AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        }
        let result = AXUIElementPerformAction(element, kAXPressAction as CFString)
        return result == .success ? ["ok": true, "role": role] : ["ok": false, "reason": "press-refused", "code": Int(result.rawValue), "role": role]
    case "focus":
        let result = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        return result == .success ? ["ok": true, "role": role] : ["ok": false, "reason": "focus-refused", "code": Int(result.rawValue), "role": role]
    case "value":
        guard let text = request["value"] as? String else { return ["ok": false, "reason": "no-value"] }
        var settable: DarwinBoolean = false
        AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable)
        guard settable.boolValue else { return ["ok": false, "reason": "value-not-settable", "role": role] }
        // Focusing first is the default; a caller may ask for the value alone.
        if request["focus"] as? Bool != false {
            AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        }
        let result = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFString)
        return result == .success ? ["ok": true, "role": role] : ["ok": false, "reason": "value-refused", "code": Int(result.rawValue), "role": role]
    default:
        return ["ok": false, "reason": "unknown-action"]
    }
}

// MARK: the socket

func writeLine(_ fd: Int32, _ object: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
    data.append(0x0A)
    data.withUnsafeBytes { raw in
        var offset = 0
        while offset < raw.count {
            let n = write(fd, raw.baseAddress!.advanced(by: offset), raw.count - offset)
            if n <= 0 { break }
            offset += n
        }
    }
}

/// Reads one newline-terminated JSON object. Returns nil when the peer has gone.
func readLine(_ fd: Int32, _ buffer: inout Data) -> [String: Any]? {
    while true {
        if let nl = buffer.firstIndex(of: 0x0A) {
            let line = buffer.subdata(in: buffer.startIndex..<nl)
            buffer.removeSubrange(buffer.startIndex...nl)
            if line.isEmpty { continue }
            if let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] { return object }
            continue
        }
        if buffer.count > 1_000_000 { return nil }
        var chunk = [UInt8](repeating: 0, count: 8192)
        let n = read(fd, &chunk, chunk.count)
        if n <= 0 { return nil }
        buffer.append(contentsOf: chunk[0..<n])
    }
}

var lastClientLeft = Date()
var clientsNow = 0
let stateLock = NSLock()

func serve(_ fd: Int32) {
    defer {
        close(fd)
        stateLock.lock(); clientsNow -= 1; lastClientLeft = Date(); stateLock.unlock()
    }
    stateLock.lock(); clientsNow += 1; stateLock.unlock()
    let token = readToken()
    guard !token.isEmpty else { writeLine(fd, ["type": "refused", "reason": "no-settings"]); return }
    var buffer = Data()
    let nonce = randomHex(16)
    writeLine(fd, ["type": "challenge", "nonce": nonce])
    guard let hello = readLine(fd, &buffer), hello["type"] as? String == "hello",
          let proof = hello["proof"] as? String, proof == hmac(token, "axc|" + nonce),
          let theirs = hello["nonce"] as? String else {
        writeLine(fd, ["type": "refused", "reason": "bad-proof"])
        return
    }
    writeLine(fd, ["type": "welcome", "proof": hmac(token, "axh|" + theirs), "allowed": AXIsProcessTrusted(), "pid": Int(getpid())])
    while let request = readLine(fd, &buffer) {
        let id = request["id"] ?? NSNull()
        var reply: [String: Any]
        switch request["op"] as? String ?? "" {
        case "status":
            reply = ["ok": true, "allowed": AXIsProcessTrusted()]
        case "ask":
            // Shows macOS's own dialog that leads to System Settings. Only a person can flip the switch.
            let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            reply = ["ok": true, "allowed": AXIsProcessTrustedWithOptions(options)]
        case "act":
            reply = perform(request)
        default:
            reply = ["ok": false, "reason": "unknown-op"]
        }
        reply["type"] = "result"
        reply["id"] = id
        writeLine(fd, reply)
    }
}

func listen() -> Int32 {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(socketPath.utf8)
    guard pathBytes.count < MemoryLayout.size(ofValue: address.sun_path) else { FileHandle.standardError.write("socket path too long\n".data(using: .utf8)!); exit(2) }
    withUnsafeMutableBytes(of: &address.sun_path) { raw in for (i, b) in pathBytes.enumerated() { raw[i] = b } }
    let length = socklen_t(MemoryLayout<sockaddr_un>.size)

    // Another helper may already be serving: then this one has nothing to do.
    let probe = socket(AF_UNIX, SOCK_STREAM, 0)
    let alive = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(probe, $0, length) } } == 0
    close(probe)
    if alive { exit(0) }
    unlink(socketPath)

    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    let old = umask(0o177) // the socket file is for this user only
    let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, length) } }
    umask(old)
    guard bound == 0, Darwin.listen(fd, 8) == 0 else { FileHandle.standardError.write("cannot listen on \(socketPath)\n".data(using: .utf8)!); exit(2) }
    return fd
}

func shutdown() -> Never {
    clearFlags()
    unlink(socketPath)
    exit(0)
}

signal(SIGPIPE, SIG_IGN)
signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
termSource.setEventHandler { shutdown() }
termSource.resume()
let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
intSource.setEventHandler { shutdown() }
intSource.resume()

let server = listen()
Thread.detachNewThread {
    while true {
        let fd = accept(server, nil, nil)
        if fd < 0 { continue }
        Thread.detachNewThread { serve(fd) }
    }
}

// The helper lives as long as the bridge keeps a connection to it, plus a short grace.
let watchdog = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { _ in
    stateLock.lock()
    let idle = clientsNow == 0 && Date().timeIntervalSince(lastClientLeft) > 30
    stateLock.unlock()
    if idle { shutdown() }
}
RunLoop.main.add(watchdog, forMode: .common)
RunLoop.main.run()

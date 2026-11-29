// Olympus Helper: the macOS process that holds the Accessibility permission for Olympus Coder's app_* tools.
//
// It only has hands: read attributes, perform actions, post keys to one process, say who is in front. Every decision
// (which app, what to press, approvals) is made in Olympus (src/main/computerHelper.ts, computerTools.ts).
//
// Security: started by Olympus with a one-time session file (0600, deleted once read) that holds a secret and the
// socket's path. It serves exactly one connection that knows the secret, from the same user, and quits when that
// connection ends. It opens no network port and runs no commands.
import AppKit
import ApplicationServices
import ScreenCaptureKit
import UniformTypeIdentifiers

let PROTOCOL = 1

// ── Elements ──

struct Key: Hashable {
  let e: AXUIElement
  static func == (a: Key, b: Key) -> Bool { CFEqual(a.e, b.e) }
  func hash(into h: inout Hasher) { h.combine(CFHash(e)) }
}

/** Numbers for elements. The same element keeps its number, so what Olympus showed the agent stays valid. */
final class Table {
  private let lock = NSLock()
  private var next = 1
  private var byNumber: [Int: AXUIElement] = [:]
  private var byElement: [Key: Int] = [:]
  func number(_ e: AXUIElement) -> Int {
    lock.lock(); defer { lock.unlock() }
    let k = Key(e: e)
    if let n = byElement[k] { return n }
    if byNumber.count >= 60_000 { for n in byNumber.keys.sorted().prefix(20_000) { if let old = byNumber.removeValue(forKey: n) { byElement[Key(e: old)] = nil } } }
    let n = next
    next += 1
    byNumber[n] = e
    byElement[k] = n
    return n
  }
  /** Numbers of an earlier helper are never given out again: a ref the agent still holds must not mean something else. */
  func start(at n: Int) { lock.lock(); defer { lock.unlock() }; if byNumber.isEmpty { next = max(1, n) } }
  func element(_ n: Int) -> AXUIElement? { lock.lock(); defer { lock.unlock() }; return byNumber[n] }
  func forget(_ pid: pid_t) {
    lock.lock(); defer { lock.unlock() }
    for (n, e) in byNumber { var p: pid_t = 0; AXUIElementGetPid(e, &p); if p == pid { byNumber[n] = nil; byElement[Key(e: e)] = nil } }
  }
}
let table = Table()

// ── JSON <-> Accessibility values ──

func encode(_ v: CFTypeRef?, clip: Int, depth: Int = 0) -> Any {
  guard let v else { return NSNull() }
  let t = CFGetTypeID(v)
  if t == AXUIElementGetTypeID() { return ["h": table.number(v as! AXUIElement)] }
  if t == AXValueGetTypeID() {
    let a = v as! AXValue
    switch AXValueGetType(a) {
    case .cgPoint: var p = CGPoint.zero; AXValueGetValue(a, .cgPoint, &p); return ["point": [p.x, p.y]]
    case .cgSize: var s = CGSize.zero; AXValueGetValue(a, .cgSize, &s); return ["size": [s.width, s.height]]
    case .cgRect: var r = CGRect.zero; AXValueGetValue(a, .cgRect, &r); return ["rect": [r.minX, r.minY, r.width, r.height]]
    case .cfRange: var r = CFRange(); AXValueGetValue(a, .cfRange, &r); return ["range": [r.location, r.length]]
    default: return NSNull() // an attribute this element does not have
    }
  }
  if t == CFBooleanGetTypeID() { return (v as! NSNumber).boolValue }
  if let n = v as? NSNumber { let d = n.doubleValue; return d.isFinite ? n : NSNull() }
  var s = v as? String
  if s == nil, let a = v as? NSAttributedString { s = a.string }
  if s == nil, let u = v as? URL { s = u.absoluteString }
  if s == nil, let d = v as? Date { s = ISO8601DateFormatter().string(from: d) }
  s?.makeContiguousUTF8() // half an emoji cannot go into JSON: it becomes U+FFFD here
  if let s { return s.utf16.count > clip ? String(s.prefix(clip)) + "…" : s }
  if depth > 3 { return NSNull() }
  if let a = v as? [AnyObject] { return a.prefix(5000).map { encode($0, clip: clip, depth: depth + 1) } }
  if let d = v as? [String: AnyObject] { return d.mapValues { encode($0, clip: clip, depth: depth + 1) } }
  return NSNull()
}

func decode(_ v: Any?) -> CFTypeRef? {
  switch v {
  case let s as String: return s as CFString
  case let n as NSNumber: return n
  case let a as [Any]: return a.compactMap { decode($0) } as CFArray
  case let d as [String: Any]:
    func nums(_ k: String) -> [Double]? { (d[k] as? [NSNumber])?.map { $0.doubleValue } }
    if let h = d["h"] as? Int { return table.element(h) }
    if let p = nums("point"), p.count == 2 { var c = CGPoint(x: p[0], y: p[1]); return AXValueCreate(.cgPoint, &c) }
    if let p = nums("size"), p.count == 2 { var c = CGSize(width: p[0], height: p[1]); return AXValueCreate(.cgSize, &c) }
    if let p = nums("rect"), p.count == 4 { var c = CGRect(x: p[0], y: p[1], width: p[2], height: p[3]); return AXValueCreate(.cgRect, &c) }
    if let p = nums("range"), p.count == 2 { var c = CFRange(location: Int(p[0]), length: Int(p[1])); return AXValueCreate(.cfRange, &c) }
    return nil
  default: return nil
  }
}

func attribute(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}

func copyMany(_ e: AXUIElement, _ names: [String]) -> (AXError, [AnyObject]) {
  var out: CFArray?
  let r = AXUIElementCopyMultipleAttributeValues(e, names as CFArray, AXCopyMultipleAttributeOptions(), &out)
  return (r, r == .success ? (out as? [AnyObject] ?? []) : [])
}

// ── Operations on elements (one queue per app, so an app that hangs does not hold up the others) ──

/** The tree below `roots`: each node = [number, index of its parent or -1, depth, values in the order of `names`]. */
func walk(_ q: [String: Any]) -> [String: Any] {
  let names = q["names"] as? [String] ?? ["AXRole"]
  let via = q["children"] as? [String: String] ?? [:] // role → the attribute to take its children from
  let skip = Set(q["skip"] as? [String] ?? [])
  let maxNodes = q["max"] as? Int ?? 3000, maxDepth = q["depth"] as? Int ?? 60, perParent = q["perParent"] as? Int ?? 400, clip = q["clip"] as? Int ?? 400
  let started = CFAbsoluteTimeGetCurrent(), end = started + Double(q["ms"] as? Int ?? 4000) / 1000
  var nodes: [[Any]] = [], cut = "", seen = Set<Key>()
  let all = names + ["AXRole", "AXChildren"]
  func visit(_ e: AXUIElement, _ parent: Int, _ depth: Int) {
    if nodes.count >= maxNodes { cut = "nodes"; return }
    if CFAbsoluteTimeGetCurrent() > end { cut = "time"; return }
    if !seen.insert(Key(e: e)).inserted { return }
    let (r, vals) = copyMany(e, all)
    guard r == .success, vals.count == all.count else { return }
    let role = vals[names.count] as? String ?? ""
    if skip.contains(role) { return }
    let at = nodes.count
    nodes.append([table.number(e), parent, depth, (0..<names.count).map { encode(vals[$0], clip: clip) }])
    if depth >= maxDepth { cut = cut.isEmpty ? "depth" : cut; return }
    var kids = vals[names.count + 1] as? [AXUIElement] ?? []
    if let special = via[role], let v = attribute(e, special) as? [AXUIElement], !v.isEmpty { kids = v }
    if kids.count > perParent { cut = cut.isEmpty ? "children" : cut }
    for k in kids.prefix(perParent) { visit(k, at, depth + 1) }
  }
  for h in q["roots"] as? [Int] ?? [] { if let e = table.element(h) { visit(e, -1, 0) } }
  return ["nodes": nodes, "cut": cut, "ms": (CFAbsoluteTimeGetCurrent() - started) * 1000]
}

// Which window of the window server an element is: two windows can have the same place and size (tabs, full screen).
typealias WindowNumber = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
let windowNumber: WindowNumber? = {
  guard let lib = dlopen("/System/Library/Frameworks/ApplicationServices.framework/Frameworks/HIServices.framework/HIServices", RTLD_NOW),
        let f = dlsym(lib, "_AXUIElementGetWindow") else { return nil }
  return unsafeBitCast(f, to: WindowNumber.self)
}()

// Windows on another Space are missing from AXWindows. The app still has them: ask for its elements by number.
typealias RemoteToken = @convention(c) (CFData) -> Unmanaged<AXUIElement>?
let remoteToken: RemoteToken? = {
  guard let lib = dlopen("/System/Library/Frameworks/ApplicationServices.framework/Frameworks/HIServices.framework/HIServices", RTLD_NOW),
        let f = dlsym(lib, "_AXUIElementCreateWithRemoteToken") else { return nil }
  return unsafeBitCast(f, to: RemoteToken.self)
}()
func elementsByNumber(_ pid: pid_t, role: String, upTo: Int, ms: Int) -> [Int] {
  guard let remoteToken else { return [] }
  var out: [Int] = []
  let end = CFAbsoluteTimeGetCurrent() + Double(ms) / 1000
  var token = Data(count: 20)
  token.replaceSubrange(0..<4, with: withUnsafeBytes(of: pid) { Data($0) })
  token.replaceSubrange(8..<12, with: withUnsafeBytes(of: Int32(0x636f_636f)) { Data($0) })
  for id in UInt64(0)..<UInt64(max(0, upTo)) {
    if CFAbsoluteTimeGetCurrent() > end { break }
    token.replaceSubrange(12..<20, with: withUnsafeBytes(of: id) { Data($0) })
    if let e = remoteToken(token as CFData)?.takeRetainedValue(), attribute(e, "AXRole") as? String == role { out.append(table.number(e)) }
  }
  return out
}

/** Keys for one process only: they never reach the app in front. */
func postKeys(_ pid: pid_t, _ events: [[String: Any]], gapMs: Int) {
  let src = CGEventSource(stateID: .privateState)
  for ev in events {
    let code = CGKeyCode(ev["code"] as? Int ?? 0)
    for down in [true, false] {
      if let only = ev["down"] as? Bool, only != down { continue }
      guard let k = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down) else { continue }
      k.flags = CGEventFlags(rawValue: UInt64(ev["flags"] as? Int ?? 0))
      if let t = ev["text"] as? String { let u = Array(t.utf16); k.keyboardSetUnicodeString(stringLength: u.count, unicodeString: u) }
      k.postToPid(pid)
      if gapMs > 0 { usleep(useconds_t(gapMs * 1000)) }
    }
  }
}

// An event posted to one process does not know its window. Field 51 is the window's number, and this sets the place in it
// (from its top left, title bar included). Neither is public.
typealias SetWindowLocation = @convention(c) (CGEvent, CGPoint) -> Void
let setWindowLocation: SetWindowLocation? = {
  guard let f = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGEventSetWindowLocation") else { return nil }
  return unsafeBitCast(f, to: SetWindowLocation.self)
}()

/** Tells one app that it became active (or inactive), without changing which app is in front: its first click counts then. */
func tellActive(_ pid: pid_t, _ win: Int, _ on: Bool) {
  NSEvent.otherEvent(with: .appKitDefined, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: win, context: nil, subtype: on ? 1 : 2, data1: 0, data2: 0)?.cgEvent?.postToPid(pid)
}
func isFront(_ pid: pid_t) -> Bool { DispatchQueue.main.sync { NSWorkspace.shared.frontmostApplication?.processIdentifier == pid } }

/**
 * Mouse and wheel events for one window of one process; the pointer does not move. With `active` the app is told that it is
 * active, the window gets a click on `edge` (where nothing is) so that it is the app's front one, then come the events, and
 * the app is told that it is inactive again: here and not in Olympus, so that it happens whatever Olympus does meanwhile.
 * Not told to an app the user is in.
 */
func postMouse(_ pid: pid_t, _ q: [String: Any]) -> [String: Any] {
  guard let setWindowLocation else { return ["error": "this macOS does not let events be placed in a window"] }
  let win = q["win"] as? Int ?? 0, src = CGEventSource(stateID: .privateState)
  func num(_ v: Any?) -> Double { let d = (v as? NSNumber)?.doubleValue ?? 0; return d.isFinite ? max(-100_000, min(100_000, d)) : 0 }
  func post(_ ev: [String: Any]) {
    let at = CGPoint(x: num(ev["x"]), y: num(ev["y"]))
    let made: CGEvent?
    if ev["wheel"] as? Bool == true {
      made = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 2, wheel1: Int32(num(ev["dy"])), wheel2: Int32(num(ev["dx"])), wheel3: 0)
      made?.location = at
    } else {
      made = CGEvent(mouseEventSource: src, mouseType: CGEventType(rawValue: UInt32(max(0, num(ev["type"])))) ?? .mouseMoved, mouseCursorPosition: at, mouseButton: .left)
      made?.setIntegerValueField(.mouseEventClickState, value: Int64(max(1, num(ev["clicks"]))))
    }
    guard let made, let place = ev["in"] as? [NSNumber], place.count == 2 else { return }
    made.flags = CGEventFlags(rawValue: UInt64(clamping: ev["flags"] as? Int ?? 0))
    for n in [51, 91, 92] as [UInt32] { if let f = CGEventField(rawValue: n) { made.setIntegerValueField(f, value: Int64(win)) } }
    setWindowLocation(made, CGPoint(x: place[0].doubleValue, y: place[1].doubleValue))
    made.postToPid(pid)
  }
  let gap = useconds_t(max(0, min(100, q["gap"] as? Int ?? 12)) * 1000)
  let told = q["active"] as? Bool == true && !isFront(pid)
  if told {
    tellActive(pid, win, true)
    usleep(40_000)
    if let edge = q["edge"] as? [String: Any] {
      for type in [1, 2] { var e = edge; e["type"] = type; post(e); usleep(12_000) }
      usleep(60_000)
    }
  }
  for ev in q["events"] as? [[String: Any]] ?? [] { post(ev); if gap > 0 { usleep(gap) } }
  if told {
    usleep(70_000)
    if !isFront(pid) { tellActive(pid, win, false) }
  }
  return ["ok": true, "told": told]
}

func onElement(_ q: [String: Any]) -> [String: Any] {
  let pid = pid_t(q["pid"] as? Int ?? 0), clip = q["clip"] as? Int ?? 200_000
  func el(_ body: (AXUIElement) -> [String: Any]) -> [String: Any] {
    guard let n = q["h"] as? Int, let e = table.element(n) else { return ["error": "unknown element"] }
    return body(e)
  }
  switch q["op"] as? String ?? "" {
  case "app":
    let e = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(e, Float((q["timeout"] as? NSNumber)?.doubleValue ?? 3))
    return ["h": table.number(e)]
  case "get":
    return el { e in
      let names = q["names"] as? [String] ?? []
      let (r, vals) = copyMany(e, names)
      return ["r": Int(r.rawValue), "values": vals.map { encode($0, clip: clip) }]
    }
  case "names":
    return el { e in
      var a: CFArray?, b: CFArray?, c: CFArray?
      let r = AXUIElementCopyAttributeNames(e, &a)
      AXUIElementCopyActionNames(e, &b)
      AXUIElementCopyParameterizedAttributeNames(e, &c)
      return ["r": Int(r.rawValue), "attributes": a as? [String] ?? [], "actions": b as? [String] ?? [], "params": c as? [String] ?? []]
    }
  case "settable":
    return el { e in
      var ok: DarwinBoolean = false
      let r = AXUIElementIsAttributeSettable(e, (q["name"] as? String ?? "") as CFString, &ok)
      return ["r": Int(r.rawValue), "settable": ok.boolValue]
    }
  case "set":
    return el { e in
      guard let v = decode(q["value"]) else { return ["error": "bad value"] }
      return ["r": Int(AXUIElementSetAttributeValue(e, (q["name"] as? String ?? "") as CFString, v).rawValue)]
    }
  case "param":
    return el { e in
      guard let v = decode(q["value"]) else { return ["error": "bad value"] }
      var out: CFTypeRef?
      let r = AXUIElementCopyParameterizedAttributeValue(e, (q["name"] as? String ?? "") as CFString, v, &out)
      return ["r": Int(r.rawValue), "value": encode(out, clip: clip)]
    }
  case "do": return el { e in ["r": Int(AXUIElementPerformAction(e, (q["action"] as? String ?? "") as CFString).rawValue)] }
  case "windowOf":
    return el { e in
      var id: CGWindowID = 0
      let r = windowNumber?(e, &id) ?? .failure
      return ["r": Int(r.rawValue), "win": r == .success ? Int(id) : 0]
    }
  case "walk": return walk(q)
  case "byNumber": return ["hs": elementsByNumber(pid, role: q["role"] as? String ?? "AXWindow", upTo: q["upTo"] as? Int ?? 1000, ms: q["ms"] as? Int ?? 400)]
  case "keys": postKeys(pid, q["events"] as? [[String: Any]] ?? [], gapMs: q["gap"] as? Int ?? 0); return ["ok": true]
  case "forget": table.forget(pid); return ["ok": true]
  default: return ["error": "unknown op"]
  }
}

// ── A picture of one window (needs Screen Recording; also works for covered, hidden and minimised windows) ──

/** The last whole pictures, to see whether a place still looks the same before it is clicked. */
final class Pictures {
  private let lock = NSLock()
  private var kept: [(win: CGWindowID, shot: Int, img: CGImage)] = []
  func keep(_ win: CGWindowID, _ shot: Int, _ img: CGImage) { lock.lock(); defer { lock.unlock() }; kept.removeAll { $0.win == win }; kept.append((win, shot, img)); if kept.count > 6 { kept.removeFirst() } }
  func find(_ win: CGWindowID, _ shot: Int) -> CGImage? { lock.lock(); defer { lock.unlock() }; return kept.first { $0.win == win && $0.shot == shot }?.img }
}
let pictures = Pictures()

/** How different two places look, 0...1: both as 24 x 24 grey points, where a small step does not count. */
func difference(_ a: CGImage, _ b: CGImage, _ r: CGRect) -> Double {
  let n = 24, step = 40
  func grey(_ i: CGImage) -> [UInt8]? {
    guard let part = i.cropping(to: r) else { return nil }
    var px = [UInt8](repeating: 0, count: n * n)
    let ok = px.withUnsafeMutableBytes { p -> Bool in
      guard let c = CGContext(data: p.baseAddress, width: n, height: n, bitsPerComponent: 8, bytesPerRow: n, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
      c.interpolationQuality = .medium
      c.draw(part, in: CGRect(x: 0, y: 0, width: n, height: n))
      return true
    }
    return ok ? px : nil
  }
  guard a.width == b.width, a.height == b.height, let x = grey(a), let y = grey(b) else { return 1 }
  return Double(zip(x, y).filter { abs(Int($0) - Int($1)) > step }.count) / Double(n * n)
}

func picture(_ q: [String: Any], _ reply: @escaping ([String: Any]) -> Void) {
  guard #available(macOS 14.0, *) else { return reply(["error": "pictures of windows need macOS 14", "code": "old"]) }
  let id = CGWindowID(clamping: q["win"] as? Int ?? 0), pid = pid_t(clamping: q["pid"] as? Int ?? 0), side = max(64, min(4000, (q["max"] as? NSNumber)?.doubleValue ?? 1568))
  func rects(_ k: String) -> [CGRect] { (q[k] as? [[NSNumber]] ?? []).filter { $0.count == 4 }.map { CGRect(x: $0[0].doubleValue, y: $0[1].doubleValue, width: $0[2].doubleValue, height: $0[3].doubleValue) } }
  func failed(_ e: Error?, _ what: String) { let n = e as NSError?; reply(["error": e?.localizedDescription ?? what, "code": n.map { "\($0.domain) \($0.code)" } ?? "none"]) }
  SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { content, err in
    if content == nil { return failed(err, "no windows") }
    // Only a window of the process that was asked for: the approval is for that app.
    guard let w = content?.windows.first(where: { $0.windowID == id && $0.owningApplication?.processID == pid }) else { return failed(nil, "no such window") }
    let filter = SCContentFilter(desktopIndependentWindow: w), c = SCStreamConfiguration()
    var area = CGRect(origin: .zero, size: w.frame.size)
    if let k = rects("crop").first { area = area.intersection(k) }
    guard !area.isNull, area.width >= 1, area.height >= 1 else { return failed(nil, "nothing to show there") }
    let scale = min(Double(filter.pointPixelScale), side / max(area.width, area.height))
    if q["crop"] != nil { c.sourceRect = area }
    c.width = max(1, Int(area.width * scale)); c.height = max(1, Int(area.height * scale))
    c.showsCursor = false
    c.ignoreShadowsSingleWindow = true
    if #available(macOS 14.2, *) { c.includeChildWindows = false } // a sheet is a window of its own: x,y would be another one's
    SCScreenshotManager.captureImage(contentFilter: filter, configuration: c) { img, e in
      guard var img else { return failed(e, "no picture") }
      // Compared with an earlier one: no picture is sent, only how different the place is.
      if let shot = q["like"] as? Int, let r = rects("at").first {
        guard let old = pictures.find(id, shot) else { return reply(["unknown": true]) }
        return reply(["different": difference(old, img, CGRect(x: r.minX * scale, y: r.minY * scale, width: r.width * scale, height: r.height * scale)), "frame": [w.frame.minX, w.frame.minY, w.frame.width, w.frame.height]])
      }
      if let shot = q["keep"] as? Int { pictures.keep(id, shot, img) }
      let masks = rects("mask")
      if !masks.isEmpty, let g = CGContext(data: nil, width: img.width, height: img.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
        g.draw(img, in: CGRect(x: 0, y: 0, width: img.width, height: img.height))
        g.setFillColor(CGColor(gray: 0.5, alpha: 1))
        for m in masks { g.fill(CGRect(x: (m.minX - area.minX) * scale, y: Double(img.height) - (m.maxY - area.minY) * scale, width: m.width * scale, height: m.height * scale)) }
        if let done = g.makeImage() { img = done }
      }
      func data(_ t: UTType, _ o: [CFString: Any]) -> Data? {
        let d = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(d, t.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, img, o as CFDictionary)
        return CGImageDestinationFinalize(dest) ? d as Data : nil
      }
      var kind = "png", bytes = data(.png, [:])
      if (bytes?.count ?? 0) > 600_000 { kind = "jpg"; bytes = data(.jpeg, [kCGImageDestinationLossyCompressionQuality: 0.85]) }
      guard let bytes else { return failed(nil, "no picture") }
      reply(["kind": kind, "data": bytes.base64EncodedString(), "width": img.width, "height": img.height, "scale": scale, "frame": [w.frame.minX, w.frame.minY, w.frame.width, w.frame.height], "onscreen": w.isOnScreen])
    }
  }
}

// ── Operations on the workspace (main thread) ──

func describe(_ a: NSRunningApplication) -> [String: Any] {
  ["pid": Int(a.processIdentifier), "bundle": a.bundleIdentifier ?? "", "name": a.localizedName ?? "", "path": a.bundleURL?.path ?? a.executableURL?.path ?? "", "policy": a.activationPolicy.rawValue, "active": a.isActive, "hidden": a.isHidden, "ready": a.isFinishedLaunching]
}
/** Seconds since the user last touched anything / clicked / pressed a key / pressed a modifier. Hardware input only. */
func idle() -> [String: Double] {
  func s(_ t: UInt32) -> Double { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: t)!) }
  return ["any": s(~0), "click": min(s(1), s(3)), "key": s(10), "modifier": s(12), "gesture": CGEventType(rawValue: 29) == nil ? 1e9 : s(29), "wheel": s(22)]
}
/** While the screen is locked macOS hides every app's windows. */
func locked() -> Bool { (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false }
func front() -> [String: Any] {
  let a = NSWorkspace.shared.frontmostApplication
  return ["pid": Int(a?.processIdentifier ?? 0), "name": a?.localizedName ?? "", "bundle": a?.bundleIdentifier ?? "", "idle": idle(), "locked": locked()]
}
func onMain(_ q: [String: Any], _ reply: @escaping ([String: Any]) -> Void) {
  let pid = pid_t(q["pid"] as? Int ?? 0)
  switch q["op"] as? String ?? "" {
  case "trusted":
    let ask = q["prompt"] as? Bool ?? false
    reply(["trusted": ask ? AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) : AXIsProcessTrusted(), "locked": locked()])
  case "apps": reply(["apps": NSWorkspace.shared.runningApplications.map(describe)])
  case "front": reply(front())
  case "windows":
    let list = CGWindowListCopyWindowInfo([.excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    reply(["windows": list.filter { pid == 0 || ($0["kCGWindowOwnerPID"] as? Int) == Int(pid) }.map { w -> [String: Any] in
      let b = w["kCGWindowBounds"] as? [String: Any] ?? [:]
      return ["id": w["kCGWindowNumber"] ?? 0, "pid": w["kCGWindowOwnerPID"] ?? 0, "layer": w["kCGWindowLayer"] ?? 0, "onscreen": w["kCGWindowIsOnscreen"] ?? false, "bounds": ["X", "Y", "Width", "Height"].map { b[$0] ?? 0 }]
    }])
  case "launch":
    let c = NSWorkspace.OpenConfiguration()
    c.activates = false
    c.hides = q["hidden"] as? Bool ?? true
    c.addsToRecentItems = false
    c.promptsUserIfNeeded = true
    guard let path = q["path"] as? String else { return reply(["error": "no path"]) }
    let done: (NSRunningApplication?, Error?) -> Void = { a, e in reply(a.map { ["app": describe($0)] } ?? ["error": e?.localizedDescription ?? "could not open it"]) }
    let urls = (q["files"] as? [String] ?? []).map { URL(fileURLWithPath: $0) }
    if urls.isEmpty { NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: path), configuration: c, completionHandler: done) }
    else { NSWorkspace.shared.open(urls, withApplicationAt: URL(fileURLWithPath: path), configuration: c, completionHandler: done) }
  case "locate":
    let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: q["bundle"] as? String ?? "")
    reply(["path": url?.path ?? ""])
  case "screen":
    var possible = false
    if #available(macOS 14.0, *) { possible = true }
    reply(["possible": possible, "allowed": q["ask"] as? Bool == true ? CGRequestScreenCaptureAccess() : CGPreflightScreenCaptureAccess()])
  case "picture": picture(q, reply)
  case "bundleAt": reply(["bundle": Bundle(path: q["path"] as? String ?? "")?.bundleIdentifier ?? ""])
  case "quitApp": reply(["ok": NSRunningApplication(processIdentifier: pid)?.terminate() ?? false])
  case "hide": reply(["ok": NSRunningApplication(processIdentifier: pid)?.hide() ?? false])
  case "unhide": reply(["ok": NSRunningApplication(processIdentifier: pid)?.unhide() ?? false])
  case "watch":
    watched = Set((q["pids"] as? [Int] ?? []).map { pid_t($0) })
    // The 5 ms sampling runs only while an agent works in an app.
    if watched.isEmpty { sampler?.invalidate(); sampler = nil }
    else if sampler == nil { let t = Timer(timeInterval: 0.005, repeats: true) { _ in noteFront() }; RunLoop.main.add(t, forMode: .common); sampler = t }
    reply(["ok": true])
  default: reply(["error": "unknown op"])
  }
}

// ── The session: one private socket, one client, JSON lines ──

func die(_ why: String) -> Never { FileHandle.standardError.write(Data("olympus-helper: \(why)\n".utf8)); exit(1) }

let arguments = CommandLine.arguments
guard let at = arguments.firstIndex(of: "--session"), at + 1 < arguments.count else { die("started without a session (Olympus Coder starts it)") }
let sessionFile = arguments[at + 1]
guard let raw = FileManager.default.contents(atPath: sessionFile),
      let session = (try? JSONSerialization.jsonObject(with: raw)) as? [String: String],
      let socketPath = session["socket"], let secret = session["secret"], secret.count >= 32, socketPath.utf8.count < 104 else { die("bad session file") }
unlink(sessionFile)

var client: Int32 = -1
let clientLock = NSLock()
func send(_ o: [String: Any]) {
  var d: Data
  if JSONSerialization.isValidJSONObject(o), let ok = try? JSONSerialization.data(withJSONObject: o) { d = ok }
  else { d = Data("{\"id\":\(o["id"] as? Int ?? 0),\"error\":\"the answer could not be sent\"}".utf8) }
  d.append(10)
  clientLock.lock(); defer { clientLock.unlock() }
  guard client >= 0 else { return }
  d.withUnsafeBytes { p in
    var sent = 0
    while sent < d.count { let n = write(client, p.baseAddress! + sent, d.count - sent); if n <= 0 { return }; sent += n }
  }
}

let queues = NSLock()
var queueFor: [Int: DispatchQueue] = [:]
func queue(_ pid: Int) -> DispatchQueue {
  queues.lock(); defer { queues.unlock() }
  if let q = queueFor[pid] { return q }
  let q = DispatchQueue(label: "app \(pid)", qos: .userInitiated)
  queueFor[pid] = q
  return q
}
let mouseQueue = DispatchQueue(label: "mouse", qos: .userInitiated)
let mainOps: Set<String> = ["trusted", "apps", "front", "windows", "launch", "locate", "screen", "picture", "bundleAt", "quitApp", "hide", "unhide", "watch"]
func dispatch(_ q: [String: Any]) {
  let id = q["id"] as? Int ?? 0
  func reply(_ o: [String: Any]) { var r = o; r["id"] = id; send(r) }
  let op = q["op"] as? String ?? ""
  if op == "quit" { reply(["ok": true]); mouseQueue.async { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { exit(0) } }; return }
  if mainOps.contains(op) { DispatchQueue.main.async { onMain(q, reply) }; return }
  var pid = pid_t(q["pid"] as? Int ?? 0)
  if pid == 0, let n = q["h"] as? Int ?? (q["roots"] as? [Int])?.first, let e = table.element(n) { AXUIElementGetPid(e, &pid) }
  func late() -> Bool { (q["until"] as? NSNumber).map { Date().timeIntervalSince1970 * 1000 > $0.doubleValue } ?? false }
  // Behind nothing else: what Olympus checked just before is still true then.
  if op == "mouse" { mouseQueue.async { reply(late() ? ["error": "too late"] : postMouse(pid, q)) }; return }
  // `aside`: an action that answers only when something closes again (an open menu) must not hold up the app's queue.
  (q["aside"] as? Bool == true ? DispatchQueue.global(qos: .userInitiated) : queue(Int(pid))).async {
    // Olympus has given up waiting for it: doing it now would do it a second time.
    if late() { return reply(["error": "too late"]) }
    reply(onElement(q))
  }
}

signal(SIGPIPE, SIG_IGN)
unlink(socketPath)
let server = socket(AF_UNIX, SOCK_STREAM, 0)
var address = sockaddr_un()
address.sun_family = sa_family_t(AF_UNIX)
_ = withUnsafeMutablePointer(to: &address.sun_path) { p in socketPath.withCString { strncpy(UnsafeMutableRawPointer(p).assumingMemoryBound(to: CChar.self), $0, 103) } }
let mask = umask(0o077)
let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(server, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
umask(mask)
guard bound == 0, listen(server, 2) == 0 else { die("cannot open the socket") }

func serve() {
  while true {
    let c = accept(server, nil, nil)
    if c < 0 { continue }
    var uid: uid_t = 0, gid: gid_t = 0
    if getpeereid(c, &uid, &gid) != 0 || uid != getuid() { close(c); continue }
    var buffer = Data(), known = false
    var chunk = [UInt8](repeating: 0, count: 65536)
    reading: while true {
      let n = read(c, &chunk, chunk.count)
      if n <= 0 { break }
      buffer.append(contentsOf: chunk[0..<n])
      if buffer.count > 4_000_000 { break }
      while let i = buffer.firstIndex(of: 10) {
        let q = (try? JSONSerialization.jsonObject(with: buffer.subdata(in: buffer.startIndex..<i))) as? [String: Any] ?? [:]
        buffer = buffer.subdata(in: (i + 1)..<buffer.endIndex)
        if known { dispatch(q); continue }
        guard q["op"] as? String == "hello", q["secret"] as? String == secret else { break reading }
        known = true
        table.start(at: q["base"] as? Int ?? 1)
        unlink(socketPath) // nobody else can connect any more
        clientLock.lock(); client = c; clientLock.unlock()
        send(["id": q["id"] as? Int ?? 0, "protocol": PROTOCOL, "pid": Int(getpid()), "trusted": AXIsProcessTrusted()])
      }
    }
    close(c)
    if known { mouseQueue.sync {}; exit(0) } // a click under way is finished, and its app told that it is inactive
  }
}

var watched = Set<pid_t>()
var sampler: Timer?
var lastFront: pid_t = 0
/** Tells Olympus the moment another app comes to the front. Sampled too: the notification can be late. */
func noteFront() {
  let a = NSWorkspace.shared.frontmostApplication
  let p = a?.processIdentifier ?? 0
  if p == lastFront { return }
  let before = lastFront
  lastFront = p
  send(["ev": "front", "pid": Int(p), "before": Int(before), "name": a?.localizedName ?? "", "watched": watched.contains(p), "idle": idle()])
}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
lastFront = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { _ in noteFront() }
NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main) { n in
  if let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { let p = a.processIdentifier; queue(Int(p)).async { table.forget(p) } }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 20) { if client < 0 { exit(0) } }
Thread.detachNewThread { serve() }
app.run()

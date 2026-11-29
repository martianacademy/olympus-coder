// A test app for tests/computerUse.e2e.mjs, drawn by hand: nothing for Accessibility. Writes down the events it gets. Its
// window is beside every display but for one point and ignores the user's mouse, so nobody sees or touches it.
import AppKit
let out = CommandLine.arguments[1]
FileManager.default.createFile(atPath: out, contents: nil)
let log = FileHandle(forWritingAtPath: out)!
func note(_ o: [String: Any]) { var d = try! JSONSerialization.data(withJSONObject: o); d.append(10); log.write(d) }
final class Canvas: NSView {
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { false }
  override func isAccessibilityElement() -> Bool { false }
  override func draw(_ r: NSRect) {
    NSColor.white.setFill(); bounds.fill()
    let colors: [NSColor] = [.red, .green, .blue, .black]
    for (i, c) in colors.enumerated() { c.setFill(); NSRect(x: 40 + i * 110, y: 60, width: 80, height: 80).fill() }
    ("TICK \(tick)" as NSString).draw(at: NSPoint(x: 40, y: 200), withAttributes: [.font: NSFont.boldSystemFont(ofSize: 40), .foregroundColor: NSColor.black])
    // the tick as bits, easy to read from a picture
    for b in 0..<8 { (tick >> b & 1 == 1 ? NSColor.magenta : NSColor.cyan).setFill(); NSRect(x: 40 + b * 40, y: 270, width: 30, height: 30).fill() }
  }
  func say(_ k: String, _ e: NSEvent) { let p = convert(e.locationInWindow, from: nil); note(["k": k, "x": Double(p.x), "y": Double(p.y), "clicks": (e.type == .scrollWheel ? 0 : e.clickCount), "dx": e.type == .scrollWheel ? Double(e.scrollingDeltaX) : 0, "dy": e.type == .scrollWheel ? Double(e.scrollingDeltaY) : 0, "active": NSApp.isActive, "key": window?.isKeyWindow ?? false, "from": e.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) ?? -1, "mods": Int(e.modifierFlags.rawValue & 0xffff0000)]) }
  override func mouseDown(with e: NSEvent) { say("down", e) }
  override func mouseUp(with e: NSEvent) { say("up", e) }
  override func mouseDragged(with e: NSEvent) { say("drag", e) }
  override func rightMouseDown(with e: NSEvent) { say("rdown", e) }
  override func rightMouseUp(with e: NSEvent) { say("rup", e) }
  override func otherMouseDown(with e: NSEvent) { say("odown", e) }
  override func keyDown(with e: NSEvent) { note(["k": "keydown", "c": e.characters ?? "", "active": NSApp.isActive, "key": window?.isKeyWindow ?? false, "from": e.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) ?? -1]) }
  override func scrollWheel(with e: NSEvent) { say("wheel", e) }
}
var tick = 0
final class Free: NSWindow {
  override var canBecomeKey: Bool { true }
  override func constrainFrameRect(_ r: NSRect, to s: NSScreen?) -> NSRect { r } }
final class D: NSObject, NSApplicationDelegate {
  var w: NSWindow!
  func applicationDidFinishLaunching(_ n: Notification) {
    w = Free(contentRect: NSRect(x: 120, y: 160, width: 520, height: 360), styleMask: CommandLine.arguments.contains("--borderless") ? [.borderless] : CommandLine.arguments.contains("--plain") ? [.titled] : [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    w.title = "Canvas"; w.isReleasedWhenClosed = false
    w.collectionBehavior = [.canJoinAllSpaces, .ignoresCycle]
    w.setFrameOrigin(NSPoint(x: NSScreen.screens.map { $0.frame.maxX }.max()! - 1, y: 200)) // macOS gives no picture of a window that is on no screen at all
    w.ignoresMouseEvents = true // the user's own mouse must never land here
    w.contentView = Canvas(); w.makeFirstResponder(w.contentView); w.orderBack(nil)
    Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in tick = (tick + 1) % 256; self.w.contentView!.needsDisplay = true; note(["k": "tick", "n": tick, "at": Int(Date().timeIntervalSince1970 * 1000)]) }
    let f = w.frame, top = NSScreen.screens[0].frame.height
    note(["k": "ready", "win": w.windowNumber, "pid": Int(getpid()), "bounds": [f.minX, top - f.maxY, f.width, f.height]])
  }
  func applicationDidResignActive(_ n: Notification) { note(["k": "INACTIVE"]) }
  func applicationDidBecomeActive(_ n: Notification) { note(["k": "ACTIVE", "at": Int(Date().timeIntervalSince1970 * 1000)]) }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let d = D(); app.delegate = d; app.run()

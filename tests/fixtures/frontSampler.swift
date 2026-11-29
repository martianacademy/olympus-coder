// Prints every change of the front app (looked at every 5 ms), and windows of the apps under test that the user could see:
// menus above everything (layer > 0), and normal windows (layer 0) of apps that were opened hidden. Needs no permission.
// Arguments: pids and app names under test. A name is for an app that must stay hidden.
import AppKit
let args = CommandLine.arguments.dropFirst()
let pids = Set(args.compactMap { Int($0) }), names = Set(args.filter { Int($0) == nil })
var last: pid_t = -1
var n = 0
var seen = Set<Int>()
func say(_ o: [String: Any]) { print(String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!); fflush(stdout) }
let t = Timer(timeInterval: 0.005, repeats: true) { _ in
  n += 1
  let a = NSWorkspace.shared.frontmostApplication
  if let p = a?.processIdentifier, p != last { last = p; say(["at": Int(Date().timeIntervalSince1970 * 1000), "pid": Int(p), "name": a?.bundleIdentifier ?? ""]) }
  if n % 3 == 0 {
    for w in CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? [] {
      let p = w["kCGWindowOwnerPID"] as? Int ?? 0, owner = w["kCGWindowOwnerName"] as? String ?? "", layer = w["kCGWindowLayer"] as? Int ?? 0, id = w["kCGWindowNumber"] as? Int ?? 0
      let alpha = (w["kCGWindowAlpha"] as? NSNumber)?.doubleValue ?? 1
      guard pids.contains(p) || names.contains(owner), alpha > 0.05, layer > 0 || names.contains(owner), !seen.contains(id) else { continue }
      guard let b = w["kCGWindowBounds"] as? [String: Any], let r = CGRect(dictionaryRepresentation: b as CFDictionary) else { continue }
      // Out of every display: nobody can see it.
      guard NSScreen.screens.contains(where: { s in CGRect(x: s.frame.minX, y: NSScreen.screens[0].frame.height - s.frame.maxY, width: s.frame.width, height: s.frame.height).intersects(r) }) else { continue }
      seen.insert(id)
      say(["seen": owner, "pid": p, "layer": layer, "size": "\(Int(r.width))x\(Int(r.height))", "at": Int(Date().timeIntervalSince1970 * 1000)])
    }
  }
  if n % 200 == 0 { say(["samples": n]) }
}
RunLoop.main.add(t, forMode: .common)
NSApplication.shared.setActivationPolicy(.prohibited)
NSApplication.shared.run()

// A test app for tests/computerUse.e2e.mjs. Invisible (alpha 0), never in front unless "Jump" is pressed.
import AppKit
import SwiftUI

final class Model: ObservableObject {
  @Published var name = ""
  @Published var notes = "first line"
  @Published var count = 0
  @Published var loud = false
  @Published var size = 20.0
  @Published var steps = 3
  @Published var fruit = "Apple"
  @Published var picked: Int? = nil
  @Published var open = false
  @Published var asks = false
  @Published var answer = "none"
  @Published var saved = "never"
  @Published var tab = "One"
}
struct Screen: View {
  @ObservedObject var m: Model
  var body: some View {
    VStack(alignment: .leading) {
      Text("Count \(m.count)")
      HStack {
        Button("Add one") { m.count += 1 }
        Button("Jump") { NSApp.unhide(nil); NSApp.activate(ignoringOtherApps: true) }
        Button("Jump again soon") { for s in [0.1, 1.2] { DispatchQueue.main.asyncAfter(deadline: .now() + s) { NSApp.activate(ignoringOtherApps: true) } } }
        Button("Delete all") { m.asks = true }
        Button("Not now") {}.disabled(true)
      }
      TextField("Your name", text: $m.name)
      Text("Hello \(m.name)").contextMenu { Button("Clear name") { m.name = "" }; Button("Other") {} }
      Menu("Actions") { Button("Archive") { m.saved = "archived" }; Button("Share") {} }.frame(width: 120)
      TextEditor(text: $m.notes).frame(height: 60).accessibilityLabel("Notes")
      Text("Notes have \(m.notes.count) characters")
      SecureField("Secret", text: .constant("hunter2"))
      Toggle("Loud", isOn: $m.loud)
      HStack { Slider(value: $m.size, in: 0...100) { Text("Size") }; Text("Size \(Int(m.size))") }
      Stepper("Steps \(m.steps)", value: $m.steps, in: 0...10)
      Picker("Fruit", selection: $m.fruit) { ForEach(["Apple", "Banana", "Cherry"], id: \.self) { Text($0) } }
      Text("Fruit is \(m.fruit)")
      Picker("Tab", selection: $m.tab) { ForEach(["One", "Two"], id: \.self) { Text($0) } }.pickerStyle(.segmented)
      Text("Tab is \(m.tab)")
      DisclosureGroup("More", isExpanded: $m.open) { Text("Inside more") }
      Text("Answer \(m.answer), saved \(m.saved)")
      List(0..<200, id: \.self, selection: $m.picked) { Text("Row \($0)") }.frame(height: 120)
      Text("Picked \(m.picked.map(String.init) ?? "nothing")")
    }.padding().frame(width: 520)
      .alert("Delete everything?", isPresented: $m.asks) { Button("Delete", role: .destructive) { m.answer = "deleted" }; Button("Keep", role: .cancel) { m.answer = "kept" } }
  }
}
final class Delegate: NSObject, NSApplicationDelegate {
  let m = Model()
  var w: NSWindow!
  @objc func save() { m.saved = "by menu" }
  @objc func saveAs() { m.saved = "as" }
  func applicationDidFinishLaunching(_ n: Notification) {
    let bar = NSMenu()
    let appItem = NSMenuItem(); appItem.submenu = NSMenu(title: "App"); appItem.submenu!.addItem(withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let file = NSMenuItem(); file.submenu = NSMenu(title: "File")
    file.submenu!.addItem(withTitle: "Save", action: #selector(save), keyEquivalent: "s").target = self
    file.submenu!.addItem(withTitle: "Save As…", action: #selector(saveAs), keyEquivalent: "S").target = self
    bar.addItem(appItem); bar.addItem(file); NSApp.mainMenu = bar
    w = NSWindow(contentRect: NSRect(x: 40, y: 40, width: 520, height: 800), styleMask: [.titled, .closable], backing: .buffered, defer: false)
    w.title = "Olympus Target"; w.alphaValue = 0; w.ignoresMouseEvents = true; w.isReleasedWhenClosed = false; w.collectionBehavior = [.transient, .ignoresCycle]
    w.contentView = NSHostingView(rootView: Screen(m: m)); w.orderBack(nil)
  }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = Delegate()
app.delegate = delegate
app.run()

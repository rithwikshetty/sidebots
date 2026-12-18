import AppKit
import Carbon.HIToolbox
import Observation
import SwiftUI

/// Quick capture: ⌥Space brings up a small panel over any app, where the person
/// writes an agent a message, adds what they copied, and sends it. A message
/// stays in the panel until it is sent, so closing the panel loses nothing.
@MainActor @Observable final class QuickCapture {
  enum Stage: Equatable { case writing, sending, sent }

  /// Whether ⌥Space opens the panel. Another app may want the keys.
  private(set) var on: Bool
  /// Whether macOS gave the keys to the app.
  private(set) var taken = false
  var message = Outgoing() { didSet { if message != oldValue { problem = nil } } }
  private(set) var stage = Stage.writing
  private(set) var problem: String?
  private(set) var agents: [SidebotsAgent] = []
  private(set) var sheets: [String: AvatarSheet] = [:]
  private(set) var chosen: SidebotsAgent.ID?
  /// What the clipboard offers the message, until it is added.
  private(set) var clipboard: Clipboard?

  var agent: SidebotsAgent? { agents.first { $0.id == chosen } }

  @ObservationIgnored private let connect: () async throws -> SidebotsClient
  @ObservationIgnored private let board: NSPasteboard
  @ObservationIgnored private let defaults: UserDefaults
  @ObservationIgnored private let folder = FileManager.default.temporaryDirectory.appending(path: "sidebots-capture-\(UUID().uuidString)")
  @ObservationIgnored private var added: Int?
  @ObservationIgnored private var keys: HotKey?
  @ObservationIgnored private var loading: Task<SidebotsClient, Error>?
  /// Brings the panel back when a message it closed on wasn't sent.
  @ObservationIgnored fileprivate var reopen: () -> Void = {}
  @ObservationIgnored private(set) lazy var panel = CapturePanel(self)

  private static let onKey = "quickCapture"
  private static let agentKey = "quickCaptureAgent"

  /// `connect` gives the server as the person's device asks it.
  init(board: NSPasteboard = .general, defaults: UserDefaults = .standard, connect: @escaping () async throws -> SidebotsClient) {
    self.board = board
    self.defaults = defaults
    self.connect = connect
    on = defaults.object(forKey: Self.onKey) as? Bool ?? true
    chosen = defaults.string(forKey: Self.agentKey)
  }

  /// Takes ⌥Space, or gives it back, as the person has it set. `open` runs each time the keys are pressed.
  func listen(_ open: @escaping () -> Void) {
    keys = nil
    keys = on ? HotKey(UInt32(kVK_Space), UInt32(optionKey), open) : nil
    taken = on && keys == nil
  }

  func turn(on: Bool, _ open: @escaping () -> Void) {
    self.on = on
    defaults.set(on, forKey: Self.onKey)
    listen(open)
  }

  /// Gets ready as the panel opens: looks at what the clipboard holds, and reads the person's agents afresh.
  func prepare() {
    clipboard = added == board.changeCount ? nil : Clipboard(board)
    if stage == .sent { stage = .writing }
    if stage == .writing { load() }
  }

  /// Reads the person's agents, with the one last written to chosen while it is still there.
  @discardableResult func load() -> Task<SidebotsClient, Error> {
    let reading = Task {
      let client = try await connect()
      agents = try await client.agents().filter { !$0.hidden }
      if agent == nil { chosen = agents.first?.id }
      for id in Set(agents.map(\.avatarId)) where sheets[id] == nil {
        sheets[id] = (try? await client.sheet(id)).flatMap(AvatarSheet.init)
      }
      return client
    }
    loading = reading
    Task {
      if case .failure(let failure) = await reading.result, loading == reading, stage == .writing { problem = failure.localizedDescription }
    }
    return reading
  }

  func choose(_ id: SidebotsAgent.ID) {
    guard stage == .writing else { return }
    chosen = id
    problem = nil
    defaults.set(id, forKey: Self.agentKey)
  }

  /// Chooses the agent `step` places along, round from the last to the first.
  func chooseNext(_ step: Int) {
    guard let index = agents.firstIndex(where: { $0.id == chosen }) else { return }
    choose(agents[(index + step + agents.count) % agents.count].id)
  }

  /// Adds what the clipboard holds now to the message.
  func addClipboard() {
    guard stage == .writing, let held = Clipboard(board) else { return }
    do {
      var message = message
      try held.add(from: board, to: &message, folder: folder)
      self.message = message
      added = board.changeCount
      clipboard = nil
    } catch {
      problem = error.localizedDescription
    }
  }

  func send() async {
    guard stage == .writing, !message.isEmpty else { return }
    if let problem = message.problem { return self.problem = problem }
    problem = nil
    stage = .sending
    do {
      let client = try await (loading ?? load()).value
      guard let agent else { throw Failed(errorDescription: "You have no agents yet. Open Sidebots to make one.") }
      try await client.send(message, to: agent.id)
      defaults.set(agent.id, forKey: Self.agentKey)
      message = Outgoing()
      try? FileManager.default.removeItem(at: folder)
      stage = .sent
    } catch {
      loading = nil
      stage = .writing
      problem = error.localizedDescription
      reopen()
    }
  }
}

/// Keys that work in any app, as Carbon registers them, which needs no permission from the person.
@MainActor private final class HotKey {
  private var hotKey: EventHotKeyRef?
  private var handler: EventHandlerRef?
  private let pressed: () -> Void

  init?(_ code: UInt32, _ modifiers: UInt32, _ pressed: @escaping () -> Void) {
    self.pressed = pressed
    var kind = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, _, context in
      MainActor.assumeIsolated { Unmanaged<HotKey>.fromOpaque(context!).takeUnretainedValue().pressed() }
      return noErr
    }, 1, &kind, Unmanaged.passUnretained(self).toOpaque(), &handler)
    let id = EventHotKeyID(signature: OSType(0x5344_4254), id: 1)
    guard RegisterEventHotKey(code, modifiers, id, GetApplicationEventTarget(), 0, &hotKey) == noErr else { return nil }
  }

  isolated deinit {
    if let hotKey { UnregisterEventHotKey(hotKey) }
    if let handler { RemoveEventHandler(handler) }
  }
}

/// The panel quick capture shows in. It takes the keyboard and leaves the app
/// the person is in active, on whichever space they are on, and goes away when
/// they click elsewhere.
final class CapturePanel: NSPanel {
  private let capture: QuickCapture

  init(_ capture: QuickCapture) {
    self.capture = capture
    super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    level = .floating
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
    hidesOnDeactivate = false
    isReleasedWhenClosed = false
    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    animationBehavior = .none
    let controller = NSHostingController(rootView: CaptureView(capture: capture) { [weak self] in self?.orderOut(nil) })
    controller.sizingOptions = .preferredContentSize
    contentViewController = controller
    setContentSize(controller.view.fittingSize)
    capture.reopen = { [weak self] in if self?.isVisible == false { self?.toggle() } }
  }

  override var canBecomeKey: Bool { true }

  /// Opens the panel on the screen the pointer is on, its top a fifth of the way down, or closes it when it is open.
  func toggle() {
    if isVisible { return orderOut(nil) }
    capture.prepare()
    let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? .main
    if let area = screen?.visibleFrame { setFrameTopLeftPoint(NSPoint(x: area.midX - frame.width / 2, y: area.maxY - area.height * 0.2)) }
    makeKeyAndOrderFront(nil)
  }

  /// The panel grows downwards as the message does.
  override func setContentSize(_ size: NSSize) {
    let top = NSPoint(x: frame.minX, y: frame.maxY)
    super.setContentSize(size)
    setFrameTopLeftPoint(top)
  }

  override func resignKey() {
    super.resignKey()
    orderOut(nil)
  }

  override func sendEvent(_ event: NSEvent) {
    if event.type == .keyDown, handles(event) { return }
    super.sendEvent(event)
  }

  /// Runs what a key does in the panel, and returns whether it does anything there. A key that is part of composing a character is the composer's.
  private func handles(_ event: NSEvent) -> Bool {
    let field = firstResponder as? NSTextView
    if field?.hasMarkedText() == true { return false }
    let held = event.modifierFlags.intersection([.command, .option, .control, .shift])
    switch (Int(event.keyCode), held) {
    case (kVK_Escape, []): orderOut(nil)
    case (kVK_Return, []), (kVK_ANSI_KeypadEnter, _), (kVK_Return, .command): Task { await capture.send() }
    case (kVK_Return, .shift): field?.insertNewlineIgnoringFieldEditor(nil)
    case (kVK_Tab, []): capture.chooseNext(1)
    case (kVK_Tab, .shift): capture.chooseNext(-1)
    default: return command(event, held)
    }
    return true
  }

  private func command(_ event: NSEvent, _ held: NSEvent.ModifierFlags) -> Bool {
    guard let key = event.charactersIgnoringModifiers?.lowercased() else { return false }
    switch (key, held) {
    case ("v", [.command, .shift]): capture.addClipboard()
    case ("v", .command):
      // Text is pasted where the person is writing. Anything else goes along with the message.
      switch Clipboard(.general) {
      case .files, .image: capture.addClipboard()
      default: NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: self)
      }
    case ("c", .command): NSApp.sendAction(#selector(NSText.copy(_:)), to: nil, from: self)
    case ("x", .command): NSApp.sendAction(#selector(NSText.cut(_:)), to: nil, from: self)
    case ("a", .command): NSApp.sendAction(#selector(NSText.selectAll(_:)), to: nil, from: self)
    case (_, .command):
      guard let number = Int(key), (1...9).contains(number), capture.agents.indices.contains(number - 1) else { return false }
      capture.choose(capture.agents[number - 1].id)
    default: return false
    }
    return true
  }
}

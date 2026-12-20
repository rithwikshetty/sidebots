import SwiftUI

/// What the quick capture panel shows: the agent the message is for, standing on
/// the panel's edge, the message and what goes with it, and the agents to choose
/// from. The agent gets to work as the message is sent and hops when it has it.
struct CaptureView: View {
  @Bindable var capture: QuickCapture
  let close: () -> Void
  @FocusState private var writing: Bool
  @Namespace private var strip
  @Environment(\.accessibilityReduceMotion) private var still

  static let width: CGFloat = 600
  private static let avatar: CGFloat = 60

  private var tint: Color { Color(agent: capture.agent?.color) }
  private var spring: Animation? { still ? nil : .spring(duration: 0.32, bounce: 0.22) }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      standing
      panel
    }
    .padding(.horizontal, 32)
    .padding(.top, 12)
    .padding(.bottom, 40)
    .frame(width: Self.width + 64)
    .fixedSize(horizontal: false, vertical: true)
    .animation(spring, value: capture.chosen)
    .animation(spring, value: capture.stage)
    .animation(spring, value: capture.message.clips)
    .animation(spring, value: capture.message.files)
    .animation(spring, value: capture.problem)
    .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { if $0.object is CapturePanel { write() } }
    .onChange(of: capture.stage) { if capture.stage == .writing { write() } }
    .task(id: capture.stage) {
      guard capture.stage == .sent else { return }
      try? await Task.sleep(for: .milliseconds(1100))
      if !Task.isCancelled { close() }
    }
  }

  /// Puts the cursor after what is written. A field that takes focus selects all of it, which the next key would replace.
  private func write() {
    writing = true
    DispatchQueue.main.async { (capture.panel.firstResponder as? NSTextView)?.moveToEndOfDocument(nil) }
  }

  /// The chosen agent, its feet on the panel. The next one to be chosen drops in where it stood.
  private var standing: some View {
    ZStack(alignment: .bottomLeading) {
      Color.clear
      if let agent = capture.agent {
        PixelAvatar(sheet: capture.sheets[agent.avatarId], pose: pose, width: Self.avatar)
          .id(agent.id)
          .transition(still ? .opacity : .asymmetric(insertion: .offset(y: -18).combined(with: .opacity), removal: .opacity))
      }
    }
    .frame(height: Self.avatar * 153 / 144)
    .padding(.leading, 22)
    .padding(.bottom, -3)
    .zIndex(1)
  }

  private var pose: AvatarPose {
    if capture.problem != nil { return .failed }
    switch capture.stage {
    case .writing: return .resting
    case .sending: return .working
    case .sent: return .replied
    }
  }

  private var panel: some View {
    VStack(alignment: .leading, spacing: 14) {
      ZStack(alignment: .leading) {
        if capture.stage == .sent {
          Text("Sent to \(capture.agent?.name ?? "your agent")").font(.system(size: 21, weight: .medium)).transition(.opacity)
        } else {
          TextField("", text: $capture.message.note, prompt: Text(prompt), axis: .vertical)
            .textFieldStyle(.plain)
            .font(.system(size: 21))
            .lineLimit(1...8)
            .focused($writing)
            .disabled(capture.stage == .sending)
            .accessibilityLabel(prompt)
        }
      }
      if !capture.message.clips.isEmpty || !capture.message.files.isEmpty { carried }
      if capture.stage != .sent && !capture.message.isEmpty {
        HStack {
          Toggle("From WhatsApp", isOn: $capture.message.fromWhatsApp)
            .disabled(capture.stage != .writing)
          if capture.message.hasWhatsAppArchive {
            Text("Only the chat text is kept. Add photos and files separately.").font(.caption).foregroundStyle(.secondary)
          }
        }
      }
      if let problem = capture.problem {
        Label(problem, systemImage: "exclamationmark.triangle.fill").font(.callout).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
      }
      foot
    }
    .padding(.horizontal, 22)
    .padding(.top, 20)
    .padding(.bottom, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .glassEffect(.regular, in: .rect(cornerRadius: 26))
  }

  private var prompt: String { capture.agent.map { "Ask \($0.name) to…" } ?? "What needs doing?" }

  /// What goes with the message, each with a way to take it out again.
  private var carried: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(Array(capture.message.clips.enumerated()), id: \.offset) { index, clip in
          Carried(symbol: "text.quote", words: clip.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\n", with: " ")) { capture.message.clips.remove(at: index) }
        }
        ForEach(capture.message.files) { file in
          Carried(symbol: file.type.conforms(to: .image) ? "photo" : "doc", words: file.name) { capture.message.files.removeAll { $0 == file } }
        }
      }
    }
    .scrollIndicators(.never)
    .disabled(capture.stage != .writing)
  }

  private var foot: some View {
    HStack(spacing: 10) {
      ScrollView(.horizontal) {
        HStack(spacing: 2) {
          ForEach(Array(capture.agents.enumerated()), id: \.element.id) { index, agent in choice(agent, index) }
        }
      }
      .scrollIndicators(.never)
      if capture.stage == .writing, let clipboard = capture.clipboard {
        Button(action: capture.addClipboard) { Label(clipboard.words, systemImage: clipboard.symbol).font(.callout) }
          .buttonStyle(.plain)
          .padding(.horizontal, 12)
          .frame(height: 32)
          .background(Capsule().fill(.primary.opacity(0.08)))
          .help("Add what you copied (⇧⌘V)")
          .fixedSize()
      }
      Button { Task { await capture.send() } } label: {
        Image(systemName: capture.stage == .sent ? "checkmark" : "arrow.up")
          .font(.system(size: 14, weight: .bold))
          .contentTransition(.symbolEffect(.replace))
          .foregroundStyle(.white)
          .frame(width: 32, height: 32)
          .background(Circle().fill(tint))
      }
      .buttonStyle(.plain)
      .opacity(capture.message.isEmpty && capture.stage == .writing ? 0.35 : 1)
      .disabled(capture.message.isEmpty || capture.stage != .writing)
      .help("Send (Return)")
      .accessibilityLabel("Send to \(capture.agent?.name ?? "your agent")")
    }
    .frame(height: 38)
  }

  private func choice(_ agent: SidebotsAgent, _ index: Int) -> some View {
    let chosen = agent.id == capture.chosen
    return Button { capture.choose(agent.id) } label: {
      PixelAvatar(sheet: capture.sheets[agent.avatarId], width: 26, moving: false)
        .frame(width: 38, height: 38)
        .background {
          if chosen { RoundedRectangle(cornerRadius: 12).fill(Color(agent: agent.color).opacity(0.28)).matchedGeometryEffect(id: "chosen", in: strip) }
        }
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .help(index < 9 ? "\(agent.name) (⌘\(index + 1))" : agent.name)
    .accessibilityLabel(agent.name)
    .accessibilityAddTraits(chosen ? .isSelected : [])
  }
}

/// One thing that goes with the message.
private struct Carried: View {
  let symbol: String
  let words: String
  let remove: () -> Void

  var body: some View {
    HStack(spacing: 7) {
      Image(systemName: symbol).foregroundStyle(.secondary)
      Text(words).lineLimit(1).truncationMode(.middle).frame(maxWidth: 220)
      HoverButton(symbol: "xmark.circle.fill", label: "Remove \(words.prefix(60))", action: remove)
    }
    .font(.callout)
    .padding(.leading, 11)
    .padding(.trailing, 7)
    .frame(height: 32)
    .background(RoundedRectangle(cornerRadius: 10).fill(.primary.opacity(0.08)))
    .fixedSize()
  }
}

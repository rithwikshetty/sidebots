import QuickLookThumbnailing
import SwiftUI

/// The card in the share sheet: the agents, the chosen one standing on the note
/// the person writes it, what is shared, and Send. The agent gets to work as the
/// message goes and hops when it has it.
struct ShareView: View {
  @Bindable var share: Share
  let close: () -> Void
  @Namespace private var strip
  @Environment(\.accessibilityReduceMotion) private var still

  private var tint: Color { Color(agent: share.agent?.color) }
  private var spring: Animation? { still ? nil : .spring(duration: 0.34, bounce: 0.24) }
  private var writing: Bool { share.stage == .writing || share.stage == .reading }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          if share.agents.count > 1 { agents }
          standing
          note
          if let problem = share.problem { trouble(problem).padding(.top, 14) }
        }
        .padding(.horizontal, 20)
        .padding(.top, 4)
      }
      .scrollDismissesKeyboard(.interactively)
      .safeAreaInset(edge: .bottom) { send }
      .navigationTitle("Share with an agent")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: close).disabled(share.stage == .sent) } }
    }
    .tint(tint)
    .animation(spring, value: share.chosen)
    .animation(spring, value: share.stage)
    .animation(spring, value: share.problem)
    .animation(spring, value: share.message.files)
    .sensoryFeedback(.selection, trigger: share.chosen) { old, _ in old != nil }
    .sensoryFeedback(.success, trigger: share.stage) { _, stage in stage == .sent }
    .task(id: share.stage) {
      guard share.stage == .sent else { return }
      try? await Task.sleep(for: .milliseconds(1000))
      if !Task.isCancelled { close() }
    }
  }

  private var agents: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 6) {
        ForEach(share.agents) { agent in
          let chosen = agent.id == share.chosen
          Button { share.chosen = agent.id } label: {
            VStack(spacing: 5) {
              PixelAvatar(sheet: share.sheets[agent.avatarId], width: 34, moving: false)
              Text(agent.name).font(.caption.weight(chosen ? .semibold : .regular)).lineLimit(1)
            }
            .frame(width: 72)
            .padding(.vertical, 9)
            .background {
              if chosen { RoundedRectangle(cornerRadius: 18).fill(Color(agent: agent.color).opacity(0.2)).matchedGeometryEffect(id: "chosen", in: strip) }
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(chosen ? .isSelected : [])
        }
      }
    }
    .scrollIndicators(.never)
    .scrollClipDisabled()
    .disabled(!writing)
  }

  private var standing: some View {
    ZStack(alignment: .bottomLeading) {
      Color.clear
      if let agent = share.agent {
        PixelAvatar(sheet: share.sheets[agent.avatarId], pose: pose, width: 64)
          .id(agent.id)
          .transition(still ? .opacity : .asymmetric(insertion: .offset(y: -18).combined(with: .opacity), removal: .opacity))
      }
    }
    .frame(height: 68)
    .padding(.leading, 16)
    .padding(.top, 14)
    .padding(.bottom, -3)
    .zIndex(1)
  }

  private var pose: AvatarPose {
    if share.problem != nil { return .failed }
    switch share.stage {
    case .unreadable: return .failed
    case .reading, .writing: return .resting
    case .sending: return .working
    case .sent: return .replied
    }
  }

  private var note: some View {
    VStack(alignment: .leading, spacing: 12) {
      TextField(share.agent.map { "Ask \($0.name) to…" } ?? "What needs doing?", text: $share.message.note, axis: .vertical)
        .font(.title3)
        .lineLimit(2...8)
        .disabled(!writing)
      if share.stage == .reading {
        ProgressView()
      } else {
        Toggle("From WhatsApp", isOn: $share.message.fromWhatsApp)
          .font(.subheadline)
          .disabled(!writing)
        if share.message.hasWhatsAppArchive {
          Text("Your computer receives the ZIP and keeps only the chat text. Share photos and files separately.").font(.caption).foregroundStyle(.secondary)
        }
      }
      ForEach(Array(share.message.clips.enumerated()), id: \.offset) { _, clip in
        HStack(alignment: .top, spacing: 10) {
          Image(systemName: URL(string: clip)?.scheme?.hasPrefix("http") == true ? "link" : "text.quote").foregroundStyle(.secondary)
          Text(clip).lineLimit(3)
        }
        .font(.subheadline)
      }
      if !share.message.files.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: 10) { ForEach(share.message.files) { SharedTile(file: $0) } }
        }
        .scrollIndicators(.never)
      }
    }
    .padding(18)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(RoundedRectangle(cornerRadius: 24).fill(Color(uiColor: .secondarySystemBackground)))
  }

  private func trouble(_ words: String) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Label(words, systemImage: "exclamationmark.triangle.fill").font(.subheadline).foregroundStyle(.red)
      if share.agents.isEmpty, share.stage == .writing { Button("Try again") { Task { await share.loadAgents() } } }
    }
  }

  private var send: some View {
    Button { Task { await share.send() } } label: {
      Text(label).font(.headline).contentTransition(.opacity).foregroundStyle(.white).frame(maxWidth: .infinity).frame(height: 54).background(Capsule().fill(tint))
    }
    .buttonStyle(.plain)
    .opacity(share.canSend || share.stage == .sending || share.stage == .sent ? 1 : 0.4)
    .disabled(!share.canSend)
    .padding(.horizontal, 20)
    .padding(.vertical, 12)
  }

  private var label: String {
    let name = share.agent?.name ?? "an agent"
    switch share.stage {
    case .reading, .unreadable, .writing: return "Send to \(name)"
    case .sending: return "Sending…"
    case .sent: return "Sent to \(name)"
    }
  }
}

/// A file that is shared, as the phone previews it.
private struct SharedTile: View {
  let file: SharedFile
  @State private var preview: UIImage?
  @Environment(\.displayScale) private var scale

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      ZStack {
        if let preview { Image(uiImage: preview).resizable().scaledToFill() } else { Image(systemName: "doc").font(.title2).foregroundStyle(.secondary) }
      }
      .frame(width: 92, height: 92)
      .background(Color(uiColor: .tertiarySystemFill))
      .clipShape(RoundedRectangle(cornerRadius: 14))
      Text(file.name).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).frame(width: 92)
    }
    .accessibilityElement(children: .combine)
    .task {
      let request = QLThumbnailGenerator.Request(fileAt: file.url, size: CGSize(width: 92, height: 92), scale: scale, representationTypes: .thumbnail)
      preview = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).uiImage
    }
  }
}

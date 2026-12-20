import SwiftUI
import UIKit

/// Sidebots in the share sheet.
final class ShareViewController: UIViewController {
  private let share = Share()

  override func viewDidLoad() {
    super.viewDidLoad()
    let host = UIHostingController(rootView: ShareView(share: share) { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) })
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
    let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
    Task { await share.open(items) }
  }

  deinit { share.clean() }
}

/// What is being shared, and who with.
@MainActor @Observable final class Share {
  enum Stage: Equatable { case reading, unreadable, writing, sending, sent }

  var message = Outgoing() { didSet { if message != oldValue { problem = nil } } }
  private(set) var stage = Stage.reading
  private(set) var problem: String?
  private(set) var agents: [SidebotsAgent] = []
  private(set) var sheets: [String: AvatarSheet] = [:]
  var chosen: SidebotsAgent.ID?

  var agent: SidebotsAgent? { agents.first { $0.id == chosen } }
  var canSend: Bool { stage == .writing && agent != nil && !message.isEmpty }

  @ObservationIgnored private let client = SidebotsClient.paired
  @ObservationIgnored nonisolated private let folder = FileManager.default.temporaryDirectory.appending(path: "share-\(UUID().uuidString)")
  private static let agentKey = "agent"

  func open(_ items: [NSExtensionItem]) async {
    async let read = SharedItems.read(items, into: folder)
    await loadAgents()
    guard let (clips, files) = await read else {
      stage = .unreadable
      problem = "Sidebots couldn't read every shared item. Cancel and share again."
      return
    }
    let failed = problem
    message.clips = clips
    message.files = files
    stage = .writing
    problem = failed ?? (message.isEmpty ? "Sidebots can't read what was shared." : message.problem)
  }

  /// Reads the person's agents, with the one last shared with chosen.
  func loadAgents() async {
    problem = nil
    guard let client else { return problem = SidebotsClient.unpaired.words }
    do {
      agents = try await client.agents().filter { !$0.hidden }
      let last = UserDefaults.standard.string(forKey: Self.agentKey)
      chosen = agents.contains { $0.id == last } ? last : agents.first?.id
      if agents.isEmpty { problem = "Make an agent in Sidebots first." }
    } catch {
      problem = error.localizedDescription
    }
    guard !agents.isEmpty else { return }
    Task {
      for id in Set(agents.map(\.avatarId)) { sheets[id] = (try? await client.sheet(id)).flatMap(AvatarSheet.init) }
    }
  }

  func send() async {
    guard canSend, let client, let agent else { return }
    problem = nil
    stage = .sending
    do {
      try await client.send(message, to: agent.id)
      UserDefaults.standard.set(agent.id, forKey: Self.agentKey)
      stage = .sent
    } catch {
      stage = .writing
      problem = error.localizedDescription
    }
  }

  nonisolated func clean() { try? FileManager.default.removeItem(at: folder) }
}

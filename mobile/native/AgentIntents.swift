import AppIntents
import Foundation

/// One of the person's agents, as Siri and Shortcuts name it.
struct AgentEntity: AppEntity {
  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Agent")
  static let defaultQuery = AgentQuery()

  let id: String
  let name: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct AgentQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [AgentEntity] {
    try await suggestedEntities().filter { identifiers.contains($0.id) }
  }

  func entities(matching name: String) async throws -> [AgentEntity] {
    try await suggestedEntities().filter { $0.name.localizedCaseInsensitiveContains(name) }
  }

  func suggestedEntities() async throws -> [AgentEntity] {
    guard let client = SidebotsClient.paired else { return [] }
    return try await client.agents().filter { !$0.hidden }.map { AgentEntity(id: $0.id, name: $0.name) }
  }

  /// The agent of a person who has only one. With more, Siri asks which.
  func defaultResult() async -> AgentEntity? {
    let agents = try? await suggestedEntities()
    return agents?.count == 1 ? agents?.first : nil
  }
}

/// Sends an agent a task without opening the app. The phone has to be unlocked, since an agent acts on what it is sent.
struct SendTask: AppIntent {
  static let title: LocalizedStringResource = "Send a task"
  static let description = IntentDescription("Sends one of your agents a task.")
  static let authenticationPolicy = IntentAuthenticationPolicy.requiresAuthentication

  @Parameter(title: "Agent", requestValueDialog: "Which agent?") var agent: AgentEntity
  @Parameter(title: "Task", inputOptions: String.IntentInputOptions(multiline: true), requestValueDialog: "What should it do?") var task: String

  static var parameterSummary: some ParameterSummary { Summary("Ask \(\.$agent) to \(\.$task)") }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let client = SidebotsClient.paired else { throw IntentFailure(words: SidebotsClient.unpaired.words) }
    do {
      try await client.send(Outgoing(note: task), to: agent.id)
    } catch {
      throw IntentFailure(words: error.localizedDescription)
    }
    return .result(dialog: "Sent to \(agent.name).")
  }
}

/// Opens the app on an agent's chat, listening. The app takes the request once it is in front.
struct DictateTask: AppIntent {
  static let title: LocalizedStringResource = "Dictate a task"
  static let description = IntentDescription("Opens Sidebots and listens for a task.")
  static let openAppWhenRun = true

  @Parameter(title: "Agent", description: "The agent you last wrote to, unless you pick one.") var agent: AgentEntity?

  static var parameterSummary: some ParameterSummary { Summary("Dictate a task to \(\.$agent)") }

  @MainActor func perform() async throws -> some IntentResult {
    UserDefaults.standard.set(["agentId": agent?.id ?? "", "at": Date.now.timeIntervalSince1970], forKey: "dictate")
    NotificationCenter.default.post(name: Notification.Name("SidebotsDictate"), object: nil)
    return .result()
  }
}

/// Why a task wasn't sent, as Siri says it.
struct IntentFailure: Error, CustomLocalizedStringResourceConvertible {
  let words: String
  var localizedStringResource: LocalizedStringResource { "\(words)" }
}

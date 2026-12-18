import Foundation

/// What the Today widget shows: what needs the person, and the next brief. The
/// rules are those of `today` in client/today.ts.
struct Glance: Codable, Equatable {
  struct Item: Codable, Equatable, Identifiable {
    let id: String
    let agentId: String
    let agent: String
    let avatarId: String
    let color: String?
    let state: String
    let text: String
    let at: Date?
  }

  var needs: [Item]
  var next: Item?

  init(_ agents: [SidebotsAgent]) {
    var deciding: [Item] = []
    var failed: [Item] = []
    for agent in agents {
      func item(_ id: String, _ state: String, _ text: String, _ at: Double?) -> Item {
        Item(id: id, agentId: agent.id, agent: agent.name, avatarId: agent.avatarId, color: agent.color, state: state, text: text, at: at.map { Date(timeIntervalSince1970: $0 / 1000) })
      }
      if let attention = agent.attention {
        let text = attention.question?.what ?? attention.body
        if attention.ask == "waiting" {
          deciding.append(item(attention.id, Self.asks[attention.question?.kind ?? ""] ?? "Needs your OK", text, attention.createdAt))
        } else {
          failed.append(item(attention.id, "Didn't finish", text, attention.createdAt))
        }
      }
      if let job = agent.failedJob, job.id != agent.attention?.jobId { failed.append(item(job.id, "Job failed", job.title, job.lastRunAt)) }
    }
    deciding.sort { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }
    failed.sort { ($0.at ?? .distantPast) > ($1.at ?? .distantPast) }
    needs = deciding + failed

    let coming = agents.compactMap { agent in
      agent.nextJob.flatMap { job in
        job.nextAt.map { Item(id: job.id, agentId: agent.id, agent: agent.name, avatarId: agent.avatarId, color: agent.color, state: "Next run", text: job.title, at: Date(timeIntervalSince1970: $0 / 1000)) }
      }
    }.sorted { $0.at! < $1.at! }
    next = coming.first { $0.text.localizedCaseInsensitiveContains("brief") } ?? coming.first
  }

  private static let asks = ["choice": "Needs your answer", "secret": "Private request", "connection": "Needs you to sign in"]
}

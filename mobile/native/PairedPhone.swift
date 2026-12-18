import Foundation

extension SidebotsClient {
  static let unpaired = Refused(status: 0, words: "Open Sidebots and pair this phone with your computer first.")

  private struct Computer: Decodable {
    let host: String
    let key: String
  }

  /// The computer this phone has paired with. Nil when there is none.
  static var paired: SidebotsClient? { pairing?.client }

  static var pairing: (id: String, client: SidebotsClient)? {
    guard let id = SharedKeychain.read("active-computer"), !id.isEmpty,
          let saved = SharedKeychain.read("computer." + id),
          let computer = try? JSONDecoder().decode(Computer.self, from: Data(saved.utf8)),
          let origin = URL(string: "https://" + computer.host) else { return nil }
    return (id, SidebotsClient(origin: origin, key: computer.key))
  }
}

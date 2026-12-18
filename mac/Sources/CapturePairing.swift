import CryptoKit
import Foundation

/// Quick capture's own key to the server. It pairs as the desktop app does, with
/// a code the server's `pair` command makes, and keeps the key in a file only
/// this account can read, under the server it is for.
struct CapturePairing {
  let file: URL
  let port: String
  /// Runs one of the server's commands.
  let command: ([String]) async throws -> Data
  var session = URLSession.shared

  private var host: String { "127.0.0.1:\(port)" }
  private var origin: URL { URL(string: "http://\(host)")! }

  /// The server as `person`'s own device asks it. With no key, or one the server refuses, it pairs first, in that key's place.
  func client(for person: String) async throws -> SidebotsClient {
    let key = keys()[host]
    let (status, contract) = try await look(key)
    if let key, status != 401 { return SidebotsClient(origin: origin, key: key, session: session) }
    let pairing: Pairing = try Server.decode(await command(["pair", person, "--host", host, "--json"]))
    let code = URLComponents(string: pairing.link)?.queryItems?.first { $0.name == "code" }?.value ?? ""
    var request = URLRequest(url: origin.appending(path: "pair"))
    request.httpMethod = "POST"
    request.setValue("Pairing \(code)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(contract, forHTTPHeaderField: "Sidebots-Contract")
    var body = ["name": "\(Host.current().localizedName ?? "Mac") quick capture", "kind": "desktop"]
    body["replaces"] = key.map { SHA256.hash(data: Data($0.utf8)).map { String(format: "%02x", $0) }.joined() }
    request.httpBody = try JSONEncoder().encode(body)
    let (data, _) = try await session.data(for: request)
    let paired: Paired = try Server.decode(data)
    guard let fresh = paired.key else { throw Failed(errorDescription: paired.error ?? "Quick capture couldn't connect to Sidebots.") }
    try keep(fresh)
    return SidebotsClient(origin: origin, key: fresh, session: session)
  }

  private struct Paired: Decodable {
    let key: String?
    let error: String?
  }

  /// Whether the server knows a key, and the version of the contract it speaks, which is this app's own since the app carries the server.
  private func look(_ key: String?) async throws -> (status: Int, contract: String?) {
    var request = URLRequest(url: origin.appending(path: "status"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
    request.setValue("Bearer \(key ?? "status")", forHTTPHeaderField: "Authorization")
    guard let answer = try? await session.data(for: request).1 as? HTTPURLResponse else {
      throw Failed(errorDescription: "Sidebots is still starting. Try again in a moment.")
    }
    return (answer.statusCode, answer.value(forHTTPHeaderField: "Sidebots-Contract"))
  }

  private func keys() -> [String: String] {
    (try? JSONDecoder().decode([String: String].self, from: Data(contentsOf: file))) ?? [:]
  }

  private func keep(_ key: String) throws {
    let folder = file.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let fresh = folder.appending(path: ".\(UUID().uuidString)")
    let keys = try JSONEncoder().encode(keys().merging([host: key]) { _, new in new })
    guard FileManager.default.createFile(atPath: fresh.path, contents: keys, attributes: [.posixPermissions: 0o600]) else {
      throw Failed(errorDescription: "Quick capture couldn't save its key.")
    }
    _ = try FileManager.default.replaceItemAt(file, withItemAt: fresh)
  }
}

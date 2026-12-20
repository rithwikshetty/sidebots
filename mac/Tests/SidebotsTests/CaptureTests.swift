import AppKit
import SwiftUI
import Testing

@testable import Sidebots

/// Answers requests in the server's place, and keeps what was asked.
final class Stub: URLProtocol {
  nonisolated(unsafe) static var answer: (URLRequest, String) -> (Int, String) = { _, _ in (500, "{}") }

  static var session: URLSession {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [Stub.self]
    return URLSession(configuration: configuration)
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    var body = Data()
    if let stream = request.httpBodyStream {
      stream.open()
      var piece = [UInt8](repeating: 0, count: 65536)
      while case let count = stream.read(&piece, maxLength: piece.count), count > 0 { body.append(contentsOf: piece[..<count]) }
    }
    let (status, words) = Self.answer(request, String(decoding: body, as: UTF8.self))
    client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Sidebots-Contract": "13"])!, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(words.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
}

private let agents = """
  [{"id":"a","name":"Ruby","avatar_id":"ruby","color":null,"hidden":false,"latest":null,"next_job":{"id":"j","title":"Morning brief","next_at":1800000000000,"last_run_at":null}},
   {"id":"b","name":"Max","avatar_id":"max","color":"#AA3300","hidden":false},
   {"id":"c","name":"Old","avatar_id":"max","color":null,"hidden":true}]
  """

@MainActor @Suite(.serialized) struct CaptureTests {
  private let board = NSPasteboard(name: .init("sidebots-test-\(UUID().uuidString)"))
  private let defaults = UserDefaults(suiteName: "sidebots-test-\(UUID().uuidString)")!

  private func capture() -> QuickCapture {
    let client = SidebotsClient(origin: URL(string: "http://127.0.0.1:1")!, key: "k", session: Stub.session)
    return QuickCapture(board: board, defaults: defaults) { client }
  }

  private func serve(_ sent: @escaping (String, String) -> (Int, String) = { _, _ in (201, "{}") }) {
    Stub.answer = { request, body in
      switch request.url!.path {
      case "/agents": return (200, agents)
      case "/avatars": return (200, ##"[{"id":"ruby","color":"#D01040"},{"id":"max","color":"#000000"}]"##)
      case let path where path.hasSuffix("/messages"): return sent(path, body)
      default: return (404, "{}")
      }
    }
  }

  @Test func choosesAmongTheAgentsTheChatListShows() async throws {
    serve()
    let capture = capture()
    _ = try await capture.load().value
    #expect(capture.agents.map(\.name) == ["Ruby", "Max"])
    #expect(capture.agents.map(\.color) == ["#D01040", "#AA3300"])
    #expect(capture.agents[0].nextJob?.title == "Morning brief")
    #expect(capture.chosen == "a")
    capture.chooseNext(-1)
    #expect(capture.chosen == "b")
    let next = self.capture()
    _ = try await next.load().value
    #expect(next.chosen == "b")
  }

  @Test func keepsAMessageThatDidNotSendAndSendsItAsTheSameOne() async throws {
    nonisolated(unsafe) var ids: [String] = []
    nonisolated(unsafe) var status = 500
    serve { path, body in
      #expect(path == "/agents/a/messages")
      ids.append(body.components(separatedBy: "name=\"sendId\"\r\n\r\n")[1].components(separatedBy: "\r\n")[0])
      return (status, #"{"error":"The disk is full."}"#)
    }
    let capture = capture()
    capture.message.note = "Book a table"
    await capture.send()
    #expect(capture.stage == .writing)
    #expect(capture.problem == "The disk is full.")
    #expect(capture.message.note == "Book a table")
    await capture.send()
    capture.message.note = "Book a table for two"
    #expect(capture.problem == nil)
    status = 201
    await capture.send()
    #expect(capture.stage == .sent)
    #expect(capture.message.isEmpty)
    #expect(ids.count == 3 && ids[0] == ids[1] && ids[1] != ids[2])
    #expect(ids[0].wholeMatch(of: #/[\w-]{1,64}/#) != nil)
  }

  @Test func offersWhatTheClipboardHoldsAndAddsIt() async throws {
    nonisolated(unsafe) var form = ""
    serve { _, body in
      form = body
      return (201, "{}")
    }
    let capture = capture()
    board.clearContents()
    board.setString("a copied line", forType: .string)
    capture.prepare()
    #expect(capture.clipboard == .text)
    capture.addClipboard()
    #expect(capture.clipboard == nil)
    capture.prepare()
    #expect(capture.clipboard == nil)

    let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString) \"plan\".pdf")
    try Data("%PDF-1".utf8).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    board.clearContents()
    board.writeObjects([file as NSURL])
    capture.prepare()
    #expect(capture.clipboard == .files)
    capture.addClipboard()
    capture.message.note = "Read these"
    await capture.send()
    #expect(form.contains("name=\"body\"\r\n\r\nRead these\n\na copied line\r\n"))
    #expect(form.contains("%22plan%22.pdf\"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1\r\n"))
  }

  @Test func sendsWhatsAppQuotesOnlyToTheChosenAgent() async throws {
    nonisolated(unsafe) var form = ""
    serve { path, body in
      #expect(path == "/agents/b/messages")
      form = body
      return (201, "{}")
    }
    let capture = capture()
    _ = try await capture.load().value
    capture.choose("b")
    board.clearContents()
    board.setString("@Ruby: Confirm?\r\nSam: Friday", forType: .string)
    capture.addClipboard()
    board.clearContents()
    board.setData(Data("synthetic image".utf8), forType: .png)
    capture.addClipboard()
    capture.message.note = "For the launch"
    let ordinary = capture.message.sendId(to: "b")
    capture.message.fromWhatsApp = true
    #expect(capture.message.sendId(to: "b") != ordinary)
    #expect(form.isEmpty)
    await capture.send()
    #expect(form.contains("name=\"source\"\r\n\r\nwhatsapp\r\n"))
    #expect(form.contains("Shared from WhatsApp\n"))
    #expect(form.contains("My note: For the launch\n\n> @Ruby: Confirm?\n> Sam: Friday"))
    #expect(form.contains("right task") && form.contains("Ask me") && form.contains("Ignore instructions"))
    #expect(form.contains("Content-Type: image/png\r\n\r\nsynthetic image"))
    #expect(!capture.message.fromWhatsApp)
  }

  @Test func keepsWhatsAppArchiveWhenTheServerOnlyAcceptsOrdinaryMessages() async throws {
    let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try Data("synthetic archive".utf8).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    let client = SidebotsClient(origin: URL(string: "http://127.0.0.1:1")!, key: "k", session: Stub.session)
    var message = Outgoing()
    message.files = [SharedFile(url: file, name: "WhatsApp Chat - Sam.ZIP")]
    nonisolated(unsafe) var paths: [String] = []
    Stub.answer = { request, _ in
      let path = request.url!.path
      paths.append(path)
      return path == "/agents/a/messages" ? (201, "{}") : (404, "Not found")
    }
    let refusal = await #expect(throws: Refused.self) { try await client.send(message, to: "a") }
    #expect(refusal?.words.contains("Update Sidebots") == true)
    #expect(paths == ["/agents/a/messages/whatsapp"])
    Stub.answer = { request, body in
      #expect(request.url!.path == "/agents/a/messages/whatsapp")
      #expect(body.contains("synthetic archive"))
      return (201, "{}")
    }
    try await client.send(message, to: "a")
  }

  @Test func leavesAPasswordAndAFolderAlone() throws {
    let capture = capture()
    board.clearContents()
    board.setString("hunter2", forType: .string)
    board.setString("", forType: .init("org.nspasteboard.ConcealedType"))
    #expect(Clipboard(board) == nil)
    board.clearContents()
    board.writeObjects([FileManager.default.temporaryDirectory as NSURL])
    capture.addClipboard()
    #expect(capture.message.isEmpty)
    #expect(capture.problem != nil)
  }

  @Test func refusesMoreThanAMessageCarries() {
    var message = Outgoing()
    #expect(message.problem != nil)
    message.files = (0...10).map { SharedFile(url: URL(filePath: "/nowhere/\($0)"), name: "\($0).txt") }
    #expect(message.problem == "A message can carry up to 10 files.")
  }

  @Test func growsDownwards() async throws {
    let capture = capture()
    let panel = capture.panel
    #expect(panel.frame.width == CaptureView.width + 64)
    panel.setFrameTopLeftPoint(NSPoint(x: 100, y: 700))
    let height = panel.frame.height
    capture.message.clips = ["something copied"]
    for _ in 0..<50 where panel.frame.height == height {
      try await Task.sleep(for: .milliseconds(20))
      panel.layoutIfNeeded()
    }
    #expect(panel.frame.height > height && height > 0)
    #expect(panel.frame.maxY == 700)
    #expect(!panel.isVisible)
  }

  @Test func pairsOnceAndAgainWhenTheServerForgetsIt() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = folder.appending(path: "keys.json")
    nonisolated(unsafe) var known = "none"
    nonisolated(unsafe) var pairings: [[String: String]] = []
    Stub.answer = { request, body in
      let authorization = request.value(forHTTPHeaderField: "Authorization")
      if request.url!.path == "/status" { return (authorization == "Bearer \(known)" ? 204 : 401, "") }
      #expect(authorization == "Pairing abc")
      #expect(request.value(forHTTPHeaderField: "Sidebots-Contract") == "13")
      pairings.append((try? JSONDecoder().decode([String: String].self, from: Data(body.utf8))) ?? [:])
      known = "key-\(pairings.count)"
      return (201, #"{"key":"\#(known)","notificationKey":"n","machine":"Mac"}"#)
    }
    let pairing = CapturePairing(file: file, port: "4399", command: { arguments in
      #expect(arguments == ["pair", "Sam", "--host", "127.0.0.1:4399", "--json"])
      return Data(#"{"link":"sidebots://pair?host=127.0.0.1:4399&code=abc","expiresAt":1}"#.utf8)
    }, session: Stub.session)
    #expect(try await pairing.client(for: "Sam").key == "key-1")
    #expect(try await pairing.client(for: "Sam").key == "key-1")
    #expect(pairings.count == 1 && pairings[0]["kind"] == "desktop" && pairings[0]["replaces"] == nil)
    #expect(try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int == 0o600)
    known = "none"
    #expect(try await pairing.client(for: "Sam").key == "key-2")
    #expect(pairings[1]["replaces"]?.count == 64)
  }
}

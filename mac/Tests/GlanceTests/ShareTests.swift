import Foundation
import Testing
import UniformTypeIdentifiers

struct ShareTests {
  @Test func keepsCaptionsQuotesAndFiles() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    func provider(_ type: UTType, _ name: String) -> NSItemProvider {
      let provider = NSItemProvider()
      provider.suggestedName = name
      provider.registerDataRepresentation(for: type, visibility: .all) { done in
        done(Data(name.utf8), nil)
        return nil
      }
      return provider
    }
    let text = NSExtensionItem()
    text.attributedContentText = NSAttributedString(string: "Lee: Yes")
    text.attachments = [NSItemProvider(object: "Lee: Yes" as NSString)]
    let media = NSExtensionItem()
    media.attributedContentText = NSAttributedString(string: "Final quote")
    media.attachments = [provider(.png, "photo.png"), provider(.data, "bid.xlsx"), provider(.zip, "WhatsApp Chat - Lee.zip"), provider(.plainText, "_chat.txt")]
    let (clips, files) = try #require(await SharedItems.read([text, media], into: folder))
    #expect(clips == ["Lee: Yes", "Final quote"])
    #expect(files.map(\.name) == ["photo.png", "bid.xlsx", "WhatsApp Chat - Lee.zip", "_chat.txt"])
    for file in files { #expect(try Data(contentsOf: file.url) == Data(file.name.utf8)) }
  }

  @Test func prefersTheLinkOverItsPlainTextTitle() async throws {
    let link = "https://example.com/quote"
    let provider = NSItemProvider()
    provider.registerDataRepresentation(for: .plainText, visibility: .all) { done in
      done(Data("Quote".utf8), nil)
      return nil
    }
    provider.registerDataRepresentation(for: .url, visibility: .all) { done in
      done(Data(link.utf8), nil)
      return nil
    }
    let item = NSExtensionItem()
    item.attachments = [provider]
    let share = try #require(await SharedItems.read([item], into: FileManager.default.temporaryDirectory))
    #expect(share.clips == [link])
  }

  @Test func refusesPartialSharesWhenAFileFailsToLoad() async {
    let broken = NSItemProvider()
    broken.registerDataRepresentation(for: .zip, visibility: .all) { done in
      done(nil, CocoaError(.fileReadUnknown))
      return nil
    }
    let item = NSExtensionItem()
    item.attributedContentText = NSAttributedString(string: "Here is the export")
    item.attachments = [NSItemProvider(object: "Readable" as NSString), broken]
    let share = await SharedItems.read([item], into: FileManager.default.temporaryDirectory)
    #expect(share == nil)
  }

  @Test func copiesFileURLsInsteadOfSharingTheirPath() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appending(path: "WhatsApp Chat with Lee.txt")
    try Data("hello".utf8).write(to: url)
    let item = NSExtensionItem()
    let provider = NSItemProvider(object: URL(string: "https://example.com/quote")! as NSURL)
    provider.registerDataRepresentation(for: .fileURL, visibility: .all) { done in
      done(url.dataRepresentation, nil)
      return nil
    }
    item.attachments = [provider]
    let (clips, files) = try #require(await SharedItems.read([item], into: folder))
    #expect(clips.isEmpty)
    let file = try #require(files.first)
    #expect(file.name == url.lastPathComponent && file.url != url)
    #expect(try Data(contentsOf: file.url) == Data("hello".utf8))
  }

  @Test func recognisesOnlyExportNamesUnlessChosen() {
    var message = Outgoing()
    for name in ["_chat.txt", "WhatsApp Chat with Sam.txt", "WhatsApp Chat - Team.ZIP", "project.zip"] {
      message.files = [SharedFile(url: URL(filePath: "/tmp/\(name)"), name: name)]
      #expect(message.fromWhatsApp == (name != "project.zip"))
    }
    message.fromWhatsApp = true
    #expect(message.hasWhatsAppArchive)
    message.fromWhatsApp = false
    #expect(message.body.isEmpty)
    message.files = []
    message.fromWhatsApp = true
    #expect(message.isEmpty)
    message.note = "Copied text"
    #expect(message.body.hasSuffix("> Copied text"))
  }
}

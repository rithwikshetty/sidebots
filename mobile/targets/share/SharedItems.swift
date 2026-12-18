import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Reads what another app shared into a message. Files are copied to `folder`, since the ones the share sheet lends go once they are read.
enum SharedItems {
  /// The longest side a photo is sent at, which the extension can convert in the little memory it has.
  private static let longestSide = 4096

  static func read(_ items: [NSExtensionItem], into folder: URL) async -> (clips: [String], files: [SharedFile]) {
    var clips: [String] = []
    var files: [SharedFile] = []
    for provider in items.flatMap({ $0.attachments ?? [] }) {
      let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
      if let type = types.first(where: { $0.conforms(to: .pdf) }) ?? types.first(where: { $0.conforms(to: .image) }) {
        if let file = await file(provider, type, folder) { files.append(file) }
      } else if types.contains(.url) {
        if let url = await load(provider, .url) as? URL { clips.append(url.absoluteString) }
      } else if let type = types.first(where: { $0.conforms(to: .plainText) }) {
        switch await load(provider, type) {
        case let text as String: clips.append(text)
        case let url as URL where url.isFileURL: if let file = await file(provider, type, folder) { files.append(file) }
        case let data as Data: clips.append(String(decoding: data, as: UTF8.self))
        default: break
        }
      }
    }
    // Some apps share words beside no attachment they can be read from.
    if clips.isEmpty, files.isEmpty { clips = items.compactMap { $0.attributedContentText?.string }.filter { !$0.isEmpty } }
    return (clips, files)
  }

  private static func load(_ provider: NSItemProvider, _ type: UTType) async -> NSSecureCoding? {
    nonisolated(unsafe) let item = try? await provider.loadItem(forTypeIdentifier: type.identifier)
    return item
  }

  private static func file(_ provider: NSItemProvider, _ type: UTType, _ folder: URL) async -> SharedFile? {
    let suggested = provider.suggestedName
    return await withCheckedContinuation { done in
      _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { lent, _ in
        done.resume(returning: lent.flatMap { try? keep($0, named: suggested, type, folder) })
      }
    }
  }

  private static func keep(_ lent: URL, named suggested: String?, _ type: UTType, _ folder: URL) throws -> SharedFile {
    let place = folder.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    let base = suggested.map { ($0 as NSString).lastPathComponent } ?? lent.lastPathComponent
    let stem = UTType(filenameExtension: (base as NSString).pathExtension) == nil ? base : (base as NSString).deletingPathExtension
    if type.conforms(to: .heic) || type.conforms(to: .heif), let jpeg = jpeg(lent, at: place.appending(path: "\(stem).jpg")) { return jpeg }
    let kept = place.appending(path: "\(stem).\(type.preferredFilenameExtension ?? lent.pathExtension)")
    try FileManager.default.copyItem(at: lent, to: kept)
    return SharedFile(url: kept, name: kept.lastPathComponent)
  }

  /// A photo as a JPEG, which every provider's models read. iPhones take them as HEIC.
  private static func jpeg(_ photo: URL, at place: URL) -> SharedFile? {
    let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: longestSide] as CFDictionary
    guard
      let source = CGImageSourceCreateWithURL(photo as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options),
      let out = CGImageDestinationCreateWithURL(place as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
    return CGImageDestinationFinalize(out) ? SharedFile(url: place, name: place.lastPathComponent) : nil
  }
}

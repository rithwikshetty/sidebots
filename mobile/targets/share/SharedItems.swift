import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Reads what another app shared into a message. Files are copied to `folder`, since the ones the share sheet lends go once they are read.
enum SharedItems {
  case clip(String), file(SharedFile)

  /// The longest side a photo is sent at, which the extension can convert in the little memory it has.
  private static let longestSide = 4096

  static func read(_ items: [NSExtensionItem], into folder: URL) async -> (clips: [String], files: [SharedFile])? {
    var clips: [String] = []
    var files: [SharedFile] = []
    for item in items {
      let start = clips.count
      for provider in item.attachments ?? [] {
        switch await read(provider, into: folder) {
        case .clip(let text): clips.append(text)
        case .file(let file): files.append(file)
        case nil: return nil
        }
      }
      if let caption = item.attributedContentText?.string, !caption.isEmpty, !clips[start...].contains(caption) {
        clips.append(caption)
      }
    }
    return (clips, files)
  }

  private static func read(_ provider: NSItemProvider, into folder: URL) async -> SharedItems? {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    let suggested = provider.suggestedName
    let document = types.first { $0.conforms(to: .pdf) || $0.conforms(to: .image) || $0.conforms(to: .zip) }
    let link = types.first { $0 == .fileURL } ?? types.first { $0 == .url }
    let text = suggested?.lowercased().hasSuffix(".txt") == true ? nil : types.first { $0.conforms(to: .plainText) }
    if document == nil, let type = link ?? text {
      let item = await inline(provider, type, folder)
      if type == .url, let text, case .clip(let value) = item, let url = URL(string: value), url.host == nil, url.path.first?.isWhitespace == true {
        return await inline(provider, text, folder)
      }
      return item
    }
    guard let type = document ?? types.first(where: { $0.conforms(to: .data) }) else { return nil }
    return await withCheckedContinuation { done in
      _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { lent, error in
        guard error == nil else { return done.resume(returning: nil) }
        done.resume(returning: lent.flatMap { try? keep($0, named: suggested, type, folder) }.map(SharedItems.file))
      }
    }
  }

  private static func inline(_ provider: NSItemProvider, _ type: UTType, _ folder: URL) async -> SharedItems? {
    let suggested = provider.suggestedName
    return await withCheckedContinuation { done in
      provider.loadItem(forTypeIdentifier: type.identifier) { item, error in
        guard error == nil else { return done.resume(returning: nil) }
        let data = item as? Data ?? (item as? String).map { Data($0.utf8) }
        let linkURL = type.conforms(to: .url) ? data.flatMap { URL(dataRepresentation: $0, relativeTo: nil) } : nil
        if let url = item as? URL ?? linkURL {
          if url.isFileURL {
            done.resume(returning: (try? keep(url, named: suggested, .data, folder)).map(SharedItems.file))
          } else {
            done.resume(returning: .clip(url.absoluteString))
          }
        } else if let data, type.conforms(to: .plainText) {
          done.resume(returning: .clip(String(decoding: data, as: UTF8.self)))
        } else {
          done.resume(returning: nil)
        }
      }
    }
  }

  private static func keep(_ lent: URL, named suggested: String?, _ type: UTType, _ folder: URL) throws -> SharedFile {
    guard try lent.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { throw CocoaError(.fileReadUnsupportedScheme) }
    let place = folder.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    let base = suggested.map { ($0 as NSString).lastPathComponent } ?? lent.lastPathComponent
    let suffix = (base as NSString).pathExtension
    let stem = suffix.isEmpty ? base : (base as NSString).deletingPathExtension
    let ext = type.preferredFilenameExtension ?? (suffix.isEmpty ? lent.pathExtension : suffix)
    if type.conforms(to: .heic) || type.conforms(to: .heif), let jpeg = jpeg(lent, at: place.appending(path: "\(stem).jpg")) { return jpeg }
    let kept = place.appending(path: ext.isEmpty ? stem : "\(stem).\(ext)")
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

import ImageIO
import SwiftUI

/// What an agent's avatar acts out, by its row in the spritesheet, as `AVATAR_STATES` in server/src/contract.ts sets the rows out.
enum AvatarPose: Int, Sendable {
  case resting, working, replied, failed

  var frames: Int { self == .failed ? 8 : 6 }
  var frameSeconds: Double { [0.45, 0.15, 0.3, 0.3][rawValue] }
  /// The frame that stands for the pose where nothing moves.
  var still: Int { self == .working ? 2 : 0 }
}

/// An avatar's spritesheet, cut as `AVATAR_SHEET` in server/src/contract.ts sets it out: each frame is the drawing with one of its pixels of room above, for a hop.
struct AvatarSheet: Equatable, @unchecked Sendable {
  private let image: CGImage

  init?(_ png: Data) {
    guard let source = CGImageSourceCreateWithData(png as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
    self.image = image
  }

  func frame(_ pose: AvatarPose, _ index: Int) -> CGImage? {
    image.cropping(to: CGRect(x: (index % pose.frames) * 192 + 24, y: pose.rawValue * 208 + 39, width: 144, height: 153))
  }

  static func == (one: AvatarSheet, other: AvatarSheet) -> Bool { one.image === other.image }
}

/// An agent's avatar acting out a pose, its pixels square at any size. It holds still when `moving` is false, and for a person who has motion reduced. Until its sheet is here it keeps its room.
struct PixelAvatar: View {
  let sheet: AvatarSheet?
  var pose: AvatarPose = .resting
  let width: CGFloat
  var moving = true
  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    Group {
      if moving, !still {
        TimelineView(.periodic(from: .now, by: pose.frameSeconds)) { context in
          drawn(Int(context.date.timeIntervalSinceReferenceDate / pose.frameSeconds) % pose.frames)
        }
      } else {
        drawn(pose.still)
      }
    }
    .frame(width: width, height: width * 153 / 144)
    .accessibilityHidden(true)
  }

  @ViewBuilder private func drawn(_ index: Int) -> some View {
    if let frame = sheet?.frame(pose, index) {
      Image(decorative: frame, scale: 1).interpolation(.none).resizable()
    } else {
      Color.clear
    }
  }
}

extension Color {
  /// An agent's color, `#RRGGBB`, or the app's blue when it has none. White text reads on either.
  init(agent hex: String?) {
    let value = hex.flatMap { Int($0.dropFirst(), radix: 16) } ?? 0x1F5FD6
    self.init(.sRGB, red: Double(value >> 16 & 255) / 255, green: Double(value >> 8 & 255) / 255, blue: Double(value & 255) / 255)
  }
}

import AppIntents
import SwiftUI
import UIKit
import WidgetKit

/// Today on the Home Screen and the Lock Screen: what needs the person, then
/// the next brief. A tap opens the chat it is in.
struct TodayWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "today", provider: TodayProvider()) { entry in
      TodayView(entry: entry).containerBackground(.background, for: .widget)
    }
    .configurationDisplayName("Today")
    .description("What needs you, and your next brief.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
  }
}

/// Starts dictating a task, from Control Center, the Lock Screen or the Action Button.
struct DictateControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "dictate") {
      ControlWidgetButton(action: DictateTask()) { Label("Dictate a task", systemImage: "mic.fill") }
    }
    .displayName("Dictate a task")
    .description("Opens Sidebots and listens for a task.")
  }
}

struct TodayEntry: TimelineEntry {
  let date: Date
  /// Nil while the phone has no computer, or hasn't reached it yet.
  let glance: Glance?
  /// Each avatar shown, as a PNG with one pixel for each pixel of its drawing.
  var avatars: [String: Data] = [:]
  var paired = true
}

struct TodayProvider: TimelineProvider {
  /// What the widget last showed, which it shows again while the computer is out of reach.
  private struct Kept: Codable {
    let computer: String
    let glance: Glance
    let avatars: [String: Data]
  }

  private static let key = "today"

  func placeholder(in context: Context) -> TodayEntry { TodayEntry(date: .now, glance: nil) }

  func getSnapshot(in context: Context, completion: @escaping (TodayEntry) -> Void) {
    Task { completion(await entry()) }
  }

  /// The widget looks again every quarter of an hour, and as the next job is due. The app and each notification have it look sooner.
  func getTimeline(in context: Context, completion: @escaping (Timeline<TodayEntry>) -> Void) {
    Task {
      let entry = await entry()
      let later = Date.now.addingTimeInterval(15 * 60)
      let due = entry.glance?.next?.at.map { $0.addingTimeInterval(60) }
      completion(Timeline(entries: [entry], policy: .after(due.map { $0 > .now ? min($0, later) : later } ?? later)))
    }
  }

  private func entry() async -> TodayEntry {
    let store = UserDefaults.standard
    guard let (computer, client) = SidebotsClient.pairing else {
      store.removeObject(forKey: Self.key)
      return TodayEntry(date: .now, glance: nil, paired: false)
    }
    let saved = store.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Kept.self, from: $0) }
    let kept = saved?.computer == computer ? saved : nil
    let changed = TodayEntry(date: .now, glance: nil)
    do {
      let glance = Glance(try await client.agents())
      var avatars: [String: Data] = [:]
      for id in Set((glance.needs.prefix(3) + [glance.next].compactMap { $0 }).map(\.avatarId)) {
        if let drawn = kept?.avatars[id] { avatars[id] = drawn } else { avatars[id] = (try? await client.sheet(id)).flatMap(Self.drawing) }
      }
      guard SidebotsClient.pairing?.id == computer else { return changed }
      store.set(try? JSONEncoder().encode(Kept(computer: computer, glance: glance, avatars: avatars)), forKey: Self.key)
      return TodayEntry(date: .now, glance: glance, avatars: avatars)
    } catch let refused as Refused where refused.status == 401 {
      guard SidebotsClient.pairing?.id == computer else { return changed }
      store.removeObject(forKey: Self.key)
      return TodayEntry(date: .now, glance: nil, paired: false)
    } catch {
      guard SidebotsClient.pairing?.id == computer else { return changed }
      return TodayEntry(date: .now, glance: kept?.glance, avatars: kept?.avatars ?? [:])
    }
  }

  /// An avatar at rest, small enough for the widget to keep.
  private static func drawing(_ sheet: Data) -> Data? {
    guard let frame = AvatarSheet(sheet)?.frame(.resting, 0) else { return nil }
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let size = CGSize(width: 16, height: 17)
    return UIGraphicsImageRenderer(size: size, format: format).pngData { context in
      context.cgContext.interpolationQuality = .none
      UIImage(cgImage: frame).draw(in: CGRect(origin: .zero, size: size))
    }
  }
}

struct TodayView: View {
  let entry: TodayEntry
  @Environment(\.widgetFamily) private var family

  private var needs: [Glance.Item] { entry.glance?.needs ?? [] }
  private var first: Glance.Item? { needs.first ?? entry.glance?.next }

  var body: some View {
    switch family {
    case .accessoryInline: inline
    case .accessoryRectangular: rectangular.widgetURL(first.flatMap(chat))
    case .systemMedium: medium
    default: small.widgetURL(first.flatMap(chat))
    }
  }

  /// One thing: what has waited longest, or the next brief when nothing needs the person. Its agent stands at the foot.
  private var small: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let first {
        Text(needs.isEmpty ? "Nothing needs you" : first.state).font(.caption).foregroundStyle(.secondary)
        Text(first.text).font(.headline).lineLimit(3).minimumScaleFactor(0.85).privacySensitive()
        Spacer(minLength: 4)
        HStack(alignment: .bottom, spacing: 8) {
          avatar(first, width: 40)
          VStack(alignment: .leading, spacing: 0) {
            Text(first.agent).font(.subheadline.weight(.semibold)).lineLimit(1)
            if needs.count > 1 {
              Text("and \(needs.count - 1) more").font(.caption).foregroundStyle(.secondary)
            } else if needs.isEmpty, let at = first.at {
              Text(when(at)).font(.caption).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
            }
          }
        }
      } else {
        empty
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }

  /// The two that have waited longest, over the next brief.
  private var medium: some View {
    VStack(alignment: .leading, spacing: 0) {
      if needs.isEmpty, entry.glance?.next == nil {
        empty
      } else {
        if needs.isEmpty {
          Text("Nothing needs you").font(.headline)
          Spacer(minLength: 4)
        }
        ForEach(needs.prefix(2)) { item in
          row(item, title: item.text, detail: "\(item.agent), \(item.state.lowercasedFirst)")
          Spacer(minLength: 4)
        }
        if needs.count > 2 || entry.glance?.next != nil { Divider().padding(.bottom, 7) }
        HStack(spacing: 8) {
          if let next = entry.glance?.next, let at = next.at {
            Link(destination: chat(next) ?? fallback) {
              HStack(spacing: 8) {
                if needs.isEmpty { avatar(next, width: 34) }
                Text(next.text).fontWeight(.medium).privacySensitive()
                Text(when(at)).foregroundStyle(.secondary)
              }
              .lineLimit(1)
            }
          }
          Spacer(minLength: 0)
          if needs.count > 2 { Text("\(needs.count - 2) more").foregroundStyle(.secondary) }
        }
        .font(.footnote)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }

  private func row(_ item: Glance.Item, title: String, detail: String) -> some View {
    Link(destination: chat(item) ?? fallback) {
      HStack(spacing: 10) {
        avatar(item, width: 34)
        VStack(alignment: .leading, spacing: 1) {
          Text(title).font(.subheadline.weight(.semibold)).privacySensitive()
          Text(detail).font(.caption).foregroundStyle(.secondary)
        }
        .lineLimit(1)
      }
    }
  }

  private var rectangular: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let first {
        Text(needs.isEmpty ? first.agent : "\(first.agent): \(first.state.lowercasedFirst)").font(.headline).lineLimit(1).widgetAccentable()
        Text(first.text).lineLimit(needs.isEmpty ? 1 : 2).privacySensitive()
        if needs.isEmpty, let at = first.at { Text(when(at)).foregroundStyle(.secondary).lineLimit(1) }
      } else {
        Text("Sidebots").font(.headline).widgetAccentable()
        Text(emptyWords).lineLimit(2)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private var inline: some View {
    if !needs.isEmpty {
      Text("\(needs.count) \(needs.count == 1 ? "thing needs" : "things need") you")
    } else if let next = entry.glance?.next, let at = next.at {
      Text("\(next.text) \(at, format: .dateTime.hour().minute())").privacySensitive()
    } else {
      Text(entry.glance == nil ? "Sidebots" : "Nothing needs you")
    }
  }

  private var empty: some View {
    Text(emptyWords).font(.headline).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private var emptyWords: String {
    if !entry.paired { return "Open Sidebots to pair your computer" }
    return entry.glance == nil ? "Can't reach your computer" : "Nothing needs you"
  }

  @ViewBuilder private func avatar(_ item: Glance.Item, width: CGFloat) -> some View {
    if let image = entry.avatars[item.avatarId].flatMap(UIImage.init) {
      Image(uiImage: image).interpolation(.none).resizable().widgetAccentedRenderingMode(.fullColor)
        .frame(width: width, height: width * 17 / 16)
        .accessibilityHidden(true)
    }
  }

  /// The time of a job to come, with its day when that isn't today.
  private func when(_ at: Date) -> String {
    let time = at.formatted(date: .omitted, time: .shortened)
    if Calendar.current.isDateInToday(at) { return time }
    if Calendar.current.isDateInTomorrow(at) { return "Tomorrow, \(time)" }
    return at.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).hour().minute())
  }

  private func chat(_ item: Glance.Item) -> URL? { URL(string: "\(Self.scheme)://chat/\(item.agentId)") }
  private var fallback: URL { URL(string: "\(Self.scheme)://")! }

  /// The scheme app.config.ts gives the app, which a development build has apart. The widget's identifier is the app's with a part of its own at the end.
  private static let scheme = Bundle.main.bundleIdentifier?.hasSuffix(".dev.activity") == true ? "sidebots-dev" : "sidebots"
}

private extension String {
  var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() }
}

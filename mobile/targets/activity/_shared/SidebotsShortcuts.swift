import AppIntents

/// What Siri, Spotlight and the Action Button offer of the app without any setup.
struct SidebotsShortcuts: AppShortcutsProvider {
  static let shortcutTileColor = ShortcutTileColor.blue

  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: DictateTask(),
      phrases: ["Dictate to \(.applicationName)", "Dictate a task in \(.applicationName)", "Dictate a task to \(.applicationName)"],
      shortTitle: "Dictate a task",
      systemImageName: "mic.fill"
    )
    AppShortcut(
      intent: SendTask(),
      phrases: ["Send a task with \(.applicationName)", "Ask \(\.$agent) in \(.applicationName)", "Send \(\.$agent) a task in \(.applicationName)"],
      shortTitle: "Send a task",
      systemImageName: "paperplane.fill"
    )
  }
}

/// Tells Siri the agents' names again. The app's quick-actions module finds it by this name, since a module can't see the app's own code.
@objc(SidebotsShortcutNames) final class SidebotsShortcutNames: NSObject {
  @objc static func update() { SidebotsShortcuts.updateAppShortcutParameters() }
}

import ExpoModulesCore
import WidgetKit

/// The app's side of what is asked of it from outside: Siri, Control Center or
/// the Action Button asking to dictate, which the intent in native/AgentIntents
/// leaves in the app's defaults, and the agents that Siri and the widget show.
public final class QuickActionsModule: Module {
  /// A request the app took longer than this to get to is dropped, so the microphone never comes on as a surprise.
  private static let seconds = 60.0
  private static let key = "dictate"
  private var asked: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("QuickActions")

    Events("onDictate")

    OnStartObserving("onDictate") { [weak self] in
      self?.asked = NotificationCenter.default.addObserver(forName: Notification.Name("SidebotsDictate"), object: nil, queue: .main) { _ in
        self?.sendEvent("onDictate")
      }
    }

    OnStopObserving("onDictate") {
      if let asked = self.asked { NotificationCenter.default.removeObserver(asked) }
      self.asked = nil
    }

    Function("takeDictation") { () -> String? in
      let request = UserDefaults.standard.dictionary(forKey: Self.key)
      UserDefaults.standard.removeObject(forKey: Self.key)
      guard let at = request?["at"] as? Double, abs(Date.now.timeIntervalSince1970 - at) < Self.seconds else { return nil }
      return request?["agentId"] as? String ?? ""
    }

    Function("agentsChanged") {
      WidgetCenter.shared.reloadTimelines(ofKind: "today")
      let update = NSSelectorFromString("update")
      if let names = NSClassFromString("SidebotsShortcutNames") as? NSObject.Type, names.responds(to: update) { names.perform(update) }
    }
  }
}

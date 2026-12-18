import ExpoModulesCore
import ExpoNotifications
import UIKit
import UserNotifications

/// Answers an ask from the buttons on its notification. iOS wakes the app
/// unseen for that, so the answer goes from here and waits on no JavaScript. It
/// names the one ask the notification was of, which the server answers only
/// while the agent still waits. When the answer doesn't arrive, a notification
/// says why, and a tap on it opens the chat.
public final class AskAnswers: ExpoAppDelegateSubscriber, NotificationDelegate {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    NotificationCenterManager.shared.addDelegate(self)
    return true
  }

  public func didReceive(_ response: UNNotificationResponse, completionHandler: @escaping () -> Void) -> Bool {
    let content = response.notification.request.content
    guard
      content.categoryIdentifier == "ask", ["allow", "refuse"].contains(response.actionIdentifier),
      let data = content.userInfo["body"] as? [String: Any],
      let agentId = data["agent_id"] as? String, let messageId = data["message_id"] as? String
    else { return false }
    let allow = response.actionIdentifier == "allow"
    let name = content.title
    Task { @MainActor in
      let time = UIApplication.shared.beginBackgroundTask(withName: "answer")
      do {
        guard let client = SidebotsClient.paired else { throw SidebotsClient.unpaired }
        try await client.answerAsk(messageId, of: agentId, allow: allow)
      } catch {
        let told = UNMutableNotificationContent()
        told.title = "Couldn't answer \(name)"
        told.body = error.localizedDescription
        told.threadIdentifier = agentId
        told.userInfo["body"] = ["agent_id": agentId]
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "answer-\(messageId)", content: told, trigger: nil))
      }
      UIApplication.shared.endBackgroundTask(time)
    }
    return true
  }
}

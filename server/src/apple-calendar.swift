import CryptoKit
import EventKit
import Foundation

struct Request: Decodable {
  let action: String
  let account, calendar, id, revision, title, place, notes: String?
  let start, end: Double?
  let allDay, preview: Bool?
}

struct Refusal: Error {
  let message: String
  init(_ message: String) { self.message = message }
}

typealias Record = [String: Any]

func source(_ calendar: EKCalendar) -> Record {
  [
    "provider": "apple",
    "account": calendar.source.sourceIdentifier,
    "accountName": calendar.source.title,
    "calendar": calendar.calendarIdentifier,
    "name": calendar.title,
    "writable": calendar.allowsContentModifications,
    "subscribed": calendar.isSubscribed,
    "delegate": calendar.source.isDelegate,
  ]
}

func interval(_ event: EKEvent) -> Record {
  ["start": event.startDate.timeIntervalSince1970 * 1000, "end": event.endDate.timeIntervalSince1970 * 1000]
}

func restriction(_ event: EKEvent) -> String? {
  if event.hasRecurrenceRules || event.isDetached { return "Repeating events and their exceptions are read only." }
  if event.hasAttendees { return "Events with guests are read only." }
  if event.status == .canceled { return "Cancelled events are read only." }
  return nil
}

func details(_ event: EKEvent, full: Bool = false) throws -> Record {
  var row = interval(event)
  row["id"] = event.eventIdentifier
  row["title"] = event.title ?? ""
  row["allDay"] = event.isAllDay
  row["readOnlyReason"] = restriction(event)
  row["modified"] = event.lastModifiedDate?.timeIntervalSince1970
  row["place"] = event.location
  row["notes"] = event.notes
  let data = try JSONSerialization.data(withJSONObject: row, options: .sortedKeys)
  row["revision"] = Data(SHA256.hash(data: data)).base64EncodedString()
  if !full {
    row.removeValue(forKey: "place")
    row.removeValue(forKey: "notes")
  }
  return row
}

@available(macOS 14, *)
func perform(_ input: Request) async throws -> Record {
  let store = EKEventStore()
  if input.action == "probe" && EKEventStore.authorizationStatus(for: .event) != .fullAccess {
    _ = try await store.requestFullAccessToEvents()
  }
  guard EKEventStore.authorizationStatus(for: .event) == .fullAccess else {
    throw Refusal("Allow full Calendar access under System Settings → Privacy & Security → Calendars on this Mac.")
  }
  if input.action == "probe" { return [:] }
  let calendars = store.calendars(for: .event)
  if input.action == "list" { return ["sources": calendars.map(source)] }
  let matches = calendars.filter { $0.calendarIdentifier == input.calendar && $0.source.sourceIdentifier == input.account }
  guard matches.count == 1, let calendar = matches.first else {
    throw Refusal("No unique calendar with those account and calendar IDs. Check apple_calendar_list.")
  }
  var result = source(calendar)
  if input.action == "events" || input.action == "busy" {
    guard let start = input.start, let end = input.end, start < end else { throw Refusal("Invalid search interval.") }
    let predicate = store.predicateForEvents(withStart: Date(timeIntervalSince1970: start / 1000),
                                            end: Date(timeIntervalSince1970: end / 1000), calendars: [calendar])
    let events = store.events(matching: predicate).filter { $0.status != .canceled }
    if input.action == "busy" {
      let busy = events.filter { event in
        event.availability != .free && !(event.attendees ?? []).contains { $0.isCurrentUser && $0.participantStatus == .declined }
      }
      return ["busy": busy.map(interval)]
    }
    result["events"] = try events.sorted { $0.startDate < $1.startDate }.prefix(50).map { try details($0) }
    result["more"] = events.count > 50
    return result
  }
  let event: EKEvent
  if input.action == "add" {
    event = EKEvent(eventStore: store)
    event.calendar = calendar
  } else {
    guard let id = input.id, let found = store.event(withIdentifier: id), found.eventIdentifier == id,
          found.calendar.calendarIdentifier == calendar.calendarIdentifier,
          found.calendar.source.sourceIdentifier == input.account else {
      throw Refusal("Event not found on that calendar. Read the calendar again.")
    }
    event = found
    if input.action == "event" {
      if event.hasRecurrenceRules || event.isDetached { throw Refusal("Use apple_calendar_events for individual occurrences.") }
      result["event"] = try details(event, full: true)
      return result
    }
    if let reason = restriction(event) { throw Refusal(reason) }
    let current = try details(event)
    guard let revision = input.revision, current["revision"] as? String == revision else {
      throw Refusal("The event changed. Read it again before requesting approval.")
    }
    result["event"] = current
  }
  guard calendar.allowsContentModifications else { throw Refusal("This calendar is read only.") }
  if input.preview == true {
    result["duplicate"] = calendars.contains {
      $0.calendarIdentifier != calendar.calendarIdentifier && $0.title == calendar.title && $0.source.title == calendar.source.title
    }
    return result
  }
  switch input.action {
  case "remove":
    try store.remove(event, span: .thisEvent)
  case "add", "move":
    guard let start = input.start, let end = input.end, start < end, let allDay = input.allDay else {
      throw Refusal("Invalid event interval.")
    }
    if input.action == "add" {
      guard let title = input.title, !title.isEmpty else { throw Refusal("Give the event a title.") }
      event.title = title
      event.location = input.place
      event.notes = input.notes
    }
    event.isAllDay = allDay
    event.startDate = Date(timeIntervalSince1970: start / 1000)
    event.endDate = Date(timeIntervalSince1970: end / 1000)
    try store.save(event, span: .thisEvent)
    result["id"] = event.eventIdentifier
  default:
    throw Refusal("Unknown calendar operation.")
  }
  return result
}

let response: Record
do {
  guard #available(macOS 14, *) else { throw Refusal("Apple Calendar needs macOS 14 or later.") }
  let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
  response = try await perform(request)
} catch let refusal as Refusal {
  response = ["error": refusal.message]
} catch {
  response = ["error": error.localizedDescription]
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: response))

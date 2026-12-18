import { WORK } from "./suggestions.ts";
import { isSuggestion, oneLine, type Ask, type Found, type Message } from "../server/src/contract.ts";

// How much of a found message shows before the words that matched.
const SNIPPET_LEAD = 24;

/** A message as one line, in the chat list or quoted by a reply: an ask's plain words, its text without markdown's marks, what was sent when it has none, or "Done" for a reply with neither, as when an agent finishes without a word. */
export function preview(message: Message): string {
  if (message.body) return oneLine(message);
  if (message.attachments.length === 0) return "Done";
  return message.attachments.length === 1 ? "Attachment" : `${message.attachments.length} attachments`;
}

/** A found message as one line of the list, starting a little before the words that matched, so they show. */
export function foundLine(found: Found, search: string): string {
  const text = found.body.toLowerCase();
  const query = search.trim().toLowerCase();
  let at = text.indexOf(query);
  if (at < 0) {
    const matches = query.split(/\s+/).map((word) => text.indexOf(word)).filter((index) => index >= 0);
    if (matches.length) at = Math.min(...matches);
  }
  const start = at - SNIPPET_LEAD;
  const space = found.body.indexOf(" ", Math.max(start, 0));
  const body = start > 0 ? `…${found.body.slice(space >= 0 && space < at ? space + 1 : start)}` : found.body;
  return found.sender === "person" ? `You: ${body}` : body;
}

export function askOutcome(message: Message, ask: Exclude<Ask, "waiting">): string {
  const question = message.question;
  if (isSuggestion(message) && ask === "allowed") return WORK[message.status];
  if (question?.kind === "choice" || question?.kind === "secret") {
    if (ask !== "allowed") return ask === "refused" ? "Skipped" : "Expired";
    return question.kind === "secret" ? "Sent privately" : question.selected ?? "Answered";
  }
  if (question?.takeover) return { allowed: "Handed back", refused: "Skipped", unanswered: "Not answered" }[ask];
  if (question?.connection) return ask === "allowed" ? "Connected" : "Not connected";
  return { allowed: "Allowed", refused: "Not allowed", unanswered: "Not answered" }[ask];
}

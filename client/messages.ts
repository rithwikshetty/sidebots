import { WORK } from "./suggestions.ts";
import { sameDay } from "./time.ts";
import { isSuggestion, oneLine, type Ask, type Found, type Message, type Question } from "../server/src/contract.ts";

// How much of a found message shows before the words that matched.
const SNIPPET_LEAD = 24;
// How long after an agent's message its next one still reads as said in one go.
const RUN_GAP_MS = 5 * 60_000;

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

export function askWhy({ what, why }: Question): string | undefined {
  const reason = why?.trim();
  return reason && reason !== what.trim() && reason !== `${what.trim()}.` ? reason : undefined;
}

export function askDetailLabel({ kind, what, facts, detail, text, why }: Question, open = false): string | null {
  if (!detail || text !== undefined || detail === what) return null;
  if (kind === "command") return open ? "Hide the command" : "Show the command";
  if (kind === "page") {
    if (facts.some(([, value]) => value === detail)) return null;
    return open ? "Hide the address" : "Show the address";
  }
  if (kind === "work") {
    if (detail === why) return null;
    return open ? "Hide what it will do" : "Show what it will do";
  }
  if (kind === "file") {
    if (detail.includes("\n")) return open ? "Hide changes" : "View changes";
    return open ? "Hide the file" : "Show the file";
  }
  return "Details";
}

/**
 * Whether an agent's message carries on from the one drawn before it in the
 * chat of `chatId`, so it goes without the agent's name again: both are that
 * agent's own words or asks to the person, on one day and minutes apart. What
 * a job or started work sent, a suggestion, and anything between two agents
 * each start anew.
 */
export function continuesRun(before: Message | undefined, message: Message, chatId: string): boolean {
  const plain = (each: Message) => each.sender === "agent" && each.agent_id === chatId && each.job_id === null && each.peer_id === null && !each.switched && !isSuggestion(each);
  return before !== undefined && plain(before) && plain(message) && sameDay(before.created_at, message.created_at) && message.created_at - before.created_at <= RUN_GAP_MS;
}

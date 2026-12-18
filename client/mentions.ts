import { mentions, type AgentWithLatest } from "../server/src/contract.ts";

/** The name being typed after an @: where the @ is, and what follows it so far. */
export type Mentioning = { at: number; typed: string };

// The most words a name may have, past which what follows an @ is no name.
const LONGEST = 40;

/** The mention the caret is in, when it is in one: an @ that starts a word, with no line end and no second @ between it and the caret. */
export function mentionAt(text: string, caret: number): Mentioning | null {
  const at = text.lastIndexOf("@", caret - 1);
  const typed = text.slice(at + 1, caret);
  if (at < 0 || caret <= at || typed.length > LONGEST || /\n|^\s|\s{2}/.test(typed) || /[\p{L}\p{N}_@.]$/u.test(text.slice(0, at))) return null;
  return { at, typed };
}

/** The agents a mention may be of: the ones whose name, or a word in it, starts with what was typed, apart from the chat's own. */
export function mentionable<T extends Pick<AgentWithLatest, "id" | "name">>(agents: T[], chatId: string, typed: string): T[] {
  const start = typed.toLowerCase();
  const others = agents.filter((agent) => agent.id !== chatId);
  // A name that is written out already, with more after it, is done with.
  if (others.some(({ name }) => start.startsWith(`${name.toLowerCase()} `))) return [];
  const first = others.filter(({ name }) => name.toLowerCase().startsWith(start));
  return [...first, ...others.filter((agent) => !first.includes(agent) && agent.name.toLowerCase().includes(` ${start}`))];
}

/** The text with the mention completed as an agent's name and a space after it, and where the caret goes. */
export function withMention(text: string, { at, typed }: Mentioning, name: string): { text: string; caret: number } {
  const rest = text.slice(at + 1 + typed.length).replace(/^ /, "");
  const start = `${text.slice(0, at)}@${name} `;
  return { text: start + rest, caret: start.length };
}

/** The agents a draft goes straight to, in place of the chat's own: the ones it starts by naming. A reply and a draft with no such start stay in the chat. */
export function sentTo(text: string, agents: Pick<AgentWithLatest, "id" | "name">[], chatId: string): string[] {
  const names = agents.filter((agent) => agent.id !== chatId).map((agent) => agent.name);
  return mentions(text, names).filter((each) => each.leads).map((each) => each.name);
}

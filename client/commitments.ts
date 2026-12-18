import { listTime, nextTime } from "./time.ts";
import { needsYou, summary, type TodaySection } from "./today.ts";
import type { AgentWithLatest, Commitment, Fact, FactCategory } from "../server/src/contract.ts";
import { FACT_CATEGORIES } from "../server/src/contract.ts";

export type CommitmentBucket = "overdue" | "waiting" | "upcoming" | "snoozed" | "done";

export function isDueNow(commitment: Commitment, now = Date.now()): boolean {
  if (commitment.status === "done") return false;
  if (commitment.status === "snoozed" && commitment.snoozed_until !== null && commitment.snoozed_until > now) return false;
  return commitment.due_at !== null && commitment.due_at < now;
}

export function isSnoozedActive(commitment: Commitment, now = Date.now()): boolean {
  return commitment.status === "snoozed" && commitment.snoozed_until !== null && commitment.snoozed_until > now;
}

export function bucketOf(commitment: Commitment, now = Date.now()): CommitmentBucket {
  if (commitment.status === "done") return "done";
  if (isSnoozedActive(commitment, now)) return "snoozed";
  if (commitment.due_at !== null && commitment.due_at < now) return "overdue";
  if (commitment.owner === "other") return "waiting";
  return "upcoming";
}

export type CommitmentGroup = {
  id: CommitmentBucket;
  title: string;
  items: Commitment[];
};

const BUCKET_TITLES: Record<CommitmentBucket, string> = {
  overdue: "Overdue",
  waiting: "Waiting on others",
  upcoming: "Open",
  snoozed: "Snoozed",
  done: "Completed",
};

const BUCKET_ORDER: CommitmentBucket[] = ["overdue", "waiting", "upcoming", "snoozed", "done"];

export function groupCommitments(commitments: Commitment[], now = Date.now(), includeDone = false): CommitmentGroup[] {
  const map = new Map<CommitmentBucket, Commitment[]>();
  for (const item of commitments) {
    const bucket = bucketOf(item, now);
    if (bucket === "done" && !includeDone) continue;
    const list = map.get(bucket) ?? [];
    list.push(item);
    map.set(bucket, list);
  }
  return BUCKET_ORDER.flatMap((id) => {
    const items = map.get(id);
    return items?.length ? [{ id, title: BUCKET_TITLES[id], items }] : [];
  });
}

export function activeCommitmentCount(commitments: Commitment[], now = Date.now()): number {
  return commitments.filter((item) => item.status !== "done" && !isSnoozedActive(item, now)).length;
}

export function overdueCommitmentCount(commitments: Commitment[], now = Date.now()): number {
  return commitments.filter((item) => isDueNow(item, now)).length;
}

export type SnoozeOption = { id: "later" | "tomorrow" | "next_week"; label: string; at: number };

export function snoozeOptions(now = Date.now()): SnoozeOption[] {
  const base = new Date(now);
  const later = new Date(now + 3 * 60 * 60_000);
  const tomorrow = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1, 9, 0, 0, 0);
  const day = base.getDay();
  const daysToMonday = day === 0 ? 1 : 8 - day;
  const nextWeek = new Date(base.getFullYear(), base.getMonth(), base.getDate() + daysToMonday, 9, 0, 0, 0);
  return [
    { id: "later", label: "In 3 hours", at: later.getTime() },
    { id: "tomorrow", label: "Tomorrow 9:00", at: tomorrow.getTime() },
    { id: "next_week", label: "Next Monday 9:00", at: nextWeek.getTime() },
  ];
}

export function dueLabel(dueAt: number | null, now = Date.now()): string | null {
  if (dueAt === null) return null;
  const diffMs = dueAt - now;
  const date = new Date(dueAt);
  const today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (diffMs < 0) {
    const hours = Math.floor(-diffMs / 3_600_000);
    if (hours < 24) return hours < 1 ? "Overdue just now" : `Overdue ${hours}h`;
    const days = Math.floor(hours / 24);
    return `Overdue ${days}d`;
  }
  if (sameDay) return `Today, ${time}`;
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (date.getFullYear() === tomorrow.getFullYear() && date.getMonth() === tomorrow.getMonth() && date.getDate() === tomorrow.getDate()) {
    return `Tomorrow, ${time}`;
  }
  return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

export function followUpPrompt(commitment: Commitment): string {
  if (commitment.owner === "other") {
    const who = commitment.counterparty ? ` with ${commitment.counterparty}` : "";
    return `Help me follow up${who} on: "${commitment.title}". Check recent context and draft a polite nudge.`;
  }
  const who = commitment.counterparty ? ` for ${commitment.counterparty}` : "";
  return `Help me complete my commitment${who}: "${commitment.title}".`;
}

export type FactGroup = { category: FactCategory; title: string; items: Fact[] };

export function groupFacts(facts: Fact[]): FactGroup[] {
  const byCategory = new Map<FactCategory, Fact[]>();
  for (const fact of facts) {
    const list = byCategory.get(fact.category) ?? [];
    list.push(fact);
    byCategory.set(fact.category, list);
  }
  return (Object.keys(FACT_CATEGORIES) as FactCategory[]).flatMap((category) => {
    const items = byCategory.get(category);
    return items?.length ? [{ category, title: FACT_CATEGORIES[category], items }] : [];
  });
}

/** What a row says under a commitment: who it is between, when it is due, comes back or was done, and whether that time has passed. */
export function commitmentWords(commitment: Commitment, now: number): { who: string | null; when: string | null; late: boolean } {
  const { owner, counterparty, status, due_at, snoozed_until, updated_at } = commitment;
  const who = owner === "other" ? `Waiting on ${counterparty ?? "someone"}` : counterparty ? `For ${counterparty}` : null;
  if (status === "done") return { who, when: `Done ${listTime(updated_at, now)}`, late: false };
  if (isSnoozedActive(commitment, now)) return { who, when: `Back ${nextTime(snoozed_until!, now)}`, late: false };
  return { who, when: dueLabel(due_at, now), late: isDueNow(commitment, now) };
}

/** Today in a line, with the commitments that are overdue, which need the person as much as an agent's question does. */
export function todayLine(sections: TodaySection[], commitments: Commitment[], now: number): string {
  const late = overdueCommitmentCount(commitments, now);
  if (!late) return summary(sections);
  const words = `${late} ${late === 1 ? "commitment" : "commitments"} overdue`;
  return needsYou(sections) ? `${summary(sections)} · ${words}` : words;
}

/** The agent a commitment is taken up with: the one that tracked it, or the person's first. */
export function helperFor(commitment: Commitment, agents: AgentWithLatest[]): AgentWithLatest | undefined {
  return agents.find((agent) => agent.id === commitment.agent_id) ?? agents.find((agent) => !agent.hidden) ?? agents[0];
}

export const helpLabel = (commitment: Commitment) => (commitment.owner === "other" ? "Draft a nudge" : "Get help");

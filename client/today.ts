import { CONNECTIONS, plainText, type AgentWithLatest, type Connected, type Job, type Message } from "../server/src/contract.ts";
import { preview } from "./messages.ts";
import { WORK } from "./suggestions.ts";
import { listTime, nextTime } from "./time.ts";

const DAY_MS = 86_400_000;
/** How far back Today looks for replies, and how many of them and of the jobs to come it lists. */
export const RECENT_MS = 7 * DAY_MS;
export const RESULTS_LISTED = 6;
export const NEXT_LISTED = 5;

/** Where an item of Today leads: its agent's chat, at a message when it has one, or one of the agent's jobs. */
export type Jump = { agentId: string; messageId?: string; jobId?: string };

/**
 * One line of Today, about one agent: where the thing stands in a few words,
 * what it is, when it happened or, when `ahead`, is to happen, and where a
 * tap leads. `unread` marks a reply the person hasn't read.
 */
export type TodayItem = { key: string; agent: AgentWithLatest; state: string; text: string; at: number | null; ahead: boolean; jump: Jump; unread: boolean };

export type SectionId = "decide" | "failed" | "going" | "next" | "results";
export type TodaySection = { id: SectionId; title: string; items: TodayItem[] };

const TITLES: Record<SectionId, string> = { decide: "Needs you", failed: "Didn't finish", going: "In progress", next: "Coming up", results: "Recent results" };

function jobItem(agent: AgentWithLatest, job: Job, state: string, at: number | null, ahead = false): TodayItem {
  return { key: `${ahead ? "next" : "job"}/${job.id}`, agent, state, text: job.title, at, ahead, jump: { agentId: agent.id, jobId: job.id }, unread: false };
}

function messageItem(agent: AgentWithLatest, message: Message, state: string, text = preview(message)): TodayItem {
  return { key: `message/${message.id}`, agent, state, text, at: message.created_at, ahead: false, jump: { agentId: agent.id, messageId: message.id }, unread: false };
}

/** What an ask for the person's OK asks of them, in a few words. */
function askState(message: Message): string {
  const connection = message.question?.connection;
  return message.question?.kind === "connection" && connection ? `Sign in to ${CONNECTIONS[connection]?.name ?? connection}` : "Needs your OK";
}

/**
 * What Today shows, from the agents as the chat list has them: what waits on
 * the person's answer, oldest first; work and job runs that didn't finish;
 * what the agents are doing now, in their chats, beside them, with each
 * other and in a job's run, a paused or one-off job's included; the jobs that
 * run next, a job running now among them when it runs again; and the replies
 * of the last week before `now`, newest first, but for those of hidden
 * agents, which the person put away. Only the sections with something in them.
 */
export function today(agents: AgentWithLatest[], now = Date.now()): TodaySection[] {
  const sections: Record<SectionId, TodayItem[]> = { decide: [], failed: [], going: [], next: [], results: [] };
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  for (const agent of agents) {
    const { attention, failed_job: failedJob, next_job: nextJob, running_job: runningJob, result } = agent;
    const asking = attention?.ask === "waiting" ? attention : null;
    if (asking) sections.decide.push(messageItem(agent, asking, askState(asking)));
    else if (attention) sections.failed.push(messageItem(agent, attention, "Didn't finish"));
    if (failedJob && attention?.job_id !== failedJob.id) {
      const error = failedJob.last_run_error ? plainText(failedJob.last_run_error) : "";
      sections.failed.push({ ...jobItem(agent, failedJob, "Job failed", failedJob.last_run_at), text: error ? `${failedJob.title}: ${error}` : failedJob.title });
    }

    // A turn or a job's run held open for the person's OK is already among what needs them.
    const held = asking !== null && asking.job_id === null;
    if (agent.waiting_on) {
      sections.going.push({ ...chatItem(agent), state: `Waiting on ${names.get(agent.waiting_on) ?? "another agent"}` });
    } else if (agent.working && !held) {
      sections.going.push({ ...chatItem(agent), state: "Working" });
    }
    for (const work of agent.work) {
      if (asking?.reply_to === work.id) continue;
      sections.going.push(messageItem(agent, work, WORK[work.status], work.question?.what || preview(work)));
    }
    if (runningJob && asking?.job_id !== runningJob.id) sections.going.push(jobItem(agent, runningJob, "Running", runningJob.last_run_at));
    if (nextJob?.next_at) sections.next.push(jobItem(agent, nextJob, "Next run", nextJob.next_at, true));

    if (result && !agent.hidden && now - result.created_at <= RECENT_MS) {
      sections.results.push({ ...messageItem(agent, result, result.job_id ? "Finished work" : "Replied"), unread: result.created_at > agent.read_at });
    }
  }
  const oldestFirst = (a: TodayItem, b: TodayItem) => (a.at ?? 0) - (b.at ?? 0);
  sections.decide.sort(oldestFirst);
  sections.failed.sort((a, b) => oldestFirst(b, a));
  sections.going.sort((a, b) => oldestFirst(b, a));
  sections.next = sections.next.sort(oldestFirst).slice(0, NEXT_LISTED);
  sections.results = sections.results.sort((a, b) => oldestFirst(b, a)).slice(0, RESULTS_LISTED);
  return (Object.keys(TITLES) as SectionId[]).filter((id) => sections[id].length > 0).map((id) => ({ id, title: TITLES[id], items: sections[id] }));
}

/** An agent's chat as an item: what was said last, the person's own words marked as theirs. */
function chatItem(agent: AgentWithLatest): TodayItem {
  const { latest } = agent;
  const text = latest ? (latest.sender === "person" ? "You: " : "") + preview(latest) : "";
  return { key: `chat/${agent.id}`, agent, state: "", text, at: latest?.created_at ?? null, ahead: false, jump: { agentId: agent.id }, unread: false };
}

/** How many things wait on the person: asks for their OK and what didn't finish. */
export function needsYou(sections: TodaySection[]): number {
  return sections.reduce((total, section) => total + (section.id === "decide" || section.id === "failed" ? section.items.length : 0), 0);
}

/** Today's sections in a line, for under its date. */
export function summary(sections: TodaySection[]): string {
  const needs = needsYou(sections);
  const going = sections.find((section) => section.id === "going")?.items.length ?? 0;
  const first = needs ? `${needs} ${needs === 1 ? "thing needs" : "things need"} you` : "Nothing needs you right now";
  return going ? `${first} · ${going} in progress` : first;
}

/** When an item happened, as the chat list says it, or when it is to happen, as a job's next run is said. */
export function itemTime(item: TodayItem, now = Date.now()): string {
  if (item.at === null) return "";
  return item.ahead ? nextTime(item.at, now) : listTime(item.at, now);
}

/** Today's date, as its heading says it: "Sunday 13 December". */
export function dateLine(now = Date.now()): string {
  return new Date(now).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
}

/** A step of getting started, and whether the person has done it. */
export type StartStep = { id: "agent" | "apps" | "job"; title: string; note: string; done: boolean };

function inWords(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The steps that get someone new going: an agent, the apps it reads, and a
 * job it does by itself. None until the app knows the connections, so a step
 * done long ago doesn't flash up as one to do.
 */
export function quickStart(agents: AgentWithLatest[], connections: Connected[] | null): StartStep[] {
  if (connections === null) return [];
  const apps = connections.length ? connections.map((each) => each.name) : Object.values(CONNECTIONS).map((each) => each.name);
  return [
    { id: "agent", title: "Make an agent", note: "Give it a name and an avatar, then tell it what it's for.", done: agents.length > 0 },
    { id: "apps", title: "Connect your apps", note: `Let your agents read ${inWords(apps)}.`, done: connections.some((each) => each.account !== null) },
    { id: "job", title: "Give an agent a job", note: "Tell it what to do and when, such as every weekday at 8, sum up my inbox.", done: agents.some((agent) => agent.next_job || agent.running_job || agent.failed_job) },
  ];
}

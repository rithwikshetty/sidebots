import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentWithLatest, Connected, Job, Message } from "../../server/src/contract.ts";
import { NEXT_LISTED, needsYou, quickStart, summary, today } from "../today.ts";

const NOW = Date.UTC(2026, 11, 13, 12);
const MIN = 60_000;
const DAY = 86_400_000;

let order = 0;
const said = (id: string, rest: Partial<Message> = {}): Message => ({
  id,
  agent_id: "ruby",
  sender: "agent",
  body: id,
  attachments: [],
  status: "done",
  seen_at: null,
  reply_to: null,
  job_id: null,
  interim: false,
  ask: null,
  question: null,
  peer_id: null,
  switched: null,
  order: ++order,
  created_at: NOW - MIN,
  ...rest,
});
const job = (id: string, rest: Partial<Job> = {}): Job => ({
  id,
  agent_id: "ruby",
  title: id,
  what: "",
  schedule: { type: "daily", time: "08:00" },
  enabled: true,
  next_at: NOW + 60 * MIN,
  created_at: 0,
  last_run_at: null,
  last_run_status: "never",
  last_run_error: null,
  run_count: 0,
  ...rest,
});
const agent = (id: string, rest: Partial<AgentWithLatest> = {}): AgentWithLatest => ({
  id,
  person_id: "me",
  name: id,
  avatar_id: "moss",
  provider: "claude",
  model: "opus",
  effort: "medium",
  fast: false,
  ran_on: null,
  muted: false,
  hidden: false,
  color: null,
  allowed_connections: null,
  session_id: null,
  read_at: 0,
  chat_changes: 0,
  created_at: 0,
  latest: null,
  working: false,
  work: [],
  unread: 0,
  waiting_on: null,
  ...rest,
});
const asked = (id: string, at: number, rest: Partial<Message> = {}) =>
  said(id, { ask: "waiting", created_at: at, question: { kind: "command", title: "Run a command", what: id, facts: [], detail: "rm -rf build" }, ...rest });
const keys = (agents: AgentWithLatest[]) => Object.fromEntries(today(agents, NOW).map((section) => [section.id, section.items.map((item) => [item.key, item.state])]));

test("an agent with nothing going on gives Today nothing to show", () => {
  assert.deepEqual(today([agent("ruby")], NOW), []);
});

test("what waits on the person comes first, the ask waiting longest at the top, and a sign-in says which app", () => {
  const signIn = said("gmail", { ask: "waiting", created_at: NOW - 5 * MIN, question: { kind: "connection", title: "Connect Gmail", what: "Read your mail", facts: [], detail: "", connection: "gmail" } });
  const sections = today([agent("ruby", { attention: asked("command", NOW - MIN) }), agent("moss", { attention: signIn })], NOW);
  assert.equal(sections[0].title, "Needs you");
  assert.deepEqual(sections[0].items.map((item) => [item.agent.id, item.state, item.text]), [
    ["moss", "Sign in to Gmail", "Connect Gmail: Read your mail"],
    ["ruby", "Needs your OK", "Run a command: command"],
  ]);
  assert.deepEqual(sections[0].items[0].jump, { agentId: "moss", messageId: "gmail" });
});

test("work that failed and a job whose last run failed are what didn't finish, a job's failure told once", () => {
  const notice = said("notice", { sender: "sidebots", status: "failed", body: "The run stopped.", job_id: "digest" });
  const failed = job("digest", { last_run_status: "failed", last_run_error: "Gmail **signed out**", last_run_at: NOW - 2 * MIN });
  assert.deepEqual(keys([agent("ruby", { attention: notice, failed_job: failed })]).failed, [["message/notice", "Didn't finish"]]);
  const sections = today([agent("ruby", { failed_job: failed })], NOW);
  assert.deepEqual(sections.map((section) => section.id), ["failed"]);
  assert.equal(sections[0].items[0].text, "digest: Gmail signed out");
  assert.deepEqual(sections[0].items[0].jump, { agentId: "ruby", jobId: "digest" });
});

test("in progress are the chats an agent answers in, the work beside them, the agents waiting on another and the jobs running", () => {
  const started = said("plumber", { ask: "allowed", status: "running", question: { kind: "work", title: "Suggestion", what: "Find a plumber", facts: [], detail: "" } });
  const queued = said("dentist", { ask: "allowed", status: "queued", question: { kind: "work", title: "Suggestion", what: "Book the dentist", facts: [], detail: "" } });
  const running = job("digest", { last_run_status: "running", last_run_at: NOW - MIN });
  const going = keys([
    agent("ruby", { working: true, latest: said("hi", { sender: "person", body: "Plan **Friday**", created_at: NOW - 3 * MIN }) }),
    agent("moss", { working: true, waiting_on: "ruby", work: [started, queued], running_job: running }),
  ]).going;
  assert.deepEqual(new Map(going), new Map([["chat/ruby", "Working"], ["chat/moss", "Waiting on ruby"], ["message/plumber", "Working"], ["message/dentist", "Waiting its turn"], ["job/digest", "Running"]]));
  const chat = today([agent("ruby", { working: true, latest: said("hi", { sender: "person", body: "Plan **Friday**" }) })], NOW)[0].items[0];
  assert.equal(chat.text, "You: Plan Friday");
});

test("a turn held open for the person's OK, and work whose ask waits on them, show only as what needs them", () => {
  const started = said("plumber", { ask: "allowed", status: "running", question: { kind: "work", title: "Suggestion", what: "Find a plumber", facts: [], detail: "" } });
  assert.deepEqual(keys([agent("ruby", { working: true, attention: asked("command", NOW) })]), { decide: [["message/command", "Needs your OK"]] });
  assert.deepEqual(keys([agent("ruby", { work: [started], attention: asked("call", NOW, { reply_to: "plumber", job_id: "plumber" }) })]), { decide: [["message/call", "Needs your OK"]] });
});

test("a job run now by hand is in progress and still coming up, and a paused or one-off job shows while it finishes", () => {
  const digest = job("digest", { last_run_status: "running", last_run_at: NOW - MIN });
  assert.deepEqual(keys([agent("ruby", { running_job: digest, next_job: digest })]), { going: [["job/digest", "Running"]], next: [["next/digest", "Next run"]] });
  const paused = job("paused", { enabled: false, last_run_status: "running", last_run_at: NOW - MIN });
  const once = job("once", { next_at: null, schedule: { type: "once", at: NOW - MIN }, last_run_status: "running", last_run_at: NOW - MIN });
  assert.deepEqual(keys([agent("ruby", { running_job: paused, next_job: job("digest") }), agent("moss", { running_job: once })]), {
    going: [["job/paused", "Running"], ["job/once", "Running"]],
    next: [["next/digest", "Next run"]],
  });
});

test("a job's run held open for the person's OK shows only as what needs them", () => {
  const digest = job("digest", { last_run_status: "running", last_run_at: NOW - MIN });
  assert.deepEqual(keys([agent("ruby", { running_job: digest, attention: asked("send", NOW, { job_id: "digest" }) })]), { decide: [["message/send", "Needs your OK"]] });
});

test("a hidden agent's work and jobs show, and its last reply, which the person put away, doesn't", () => {
  const running = job("digest", { last_run_status: "running", last_run_at: NOW - MIN });
  assert.deepEqual(keys([agent("ruby", { hidden: true, result: said("old"), running_job: running, next_job: job("brief") })]), { going: [["job/digest", "Running"]], next: [["next/brief", "Next run"]] });
});

test("the jobs coming up are the soonest first, and only a few of them", () => {
  const agents = Array.from({ length: NEXT_LISTED + 2 }, (_, at) => agent(`a${at}`, { next_job: job(`j${at}`, { next_at: NOW + (10 - at) * MIN }) }));
  const next = today(agents, NOW)[0];
  assert.equal(next.id, "next");
  assert.equal(next.items.length, NEXT_LISTED);
  assert.deepEqual(next.items.slice(0, 2).map((item) => item.key), ["next/j6", "next/j5"]);
  assert.deepEqual(keys([agent("ruby", { next_job: job("done", { next_at: null }) })]), {});
});

test("recent results are the last week's replies, newest first, marked while the person hasn't read them", () => {
  const sections = today([
    agent("ruby", { read_at: NOW - 10 * MIN, result: said("old", { created_at: NOW - 20 * MIN }) }),
    agent("moss", { read_at: NOW - 10 * MIN, result: said("new", { created_at: NOW - 5 * MIN, job_id: "digest" }) }),
    agent("fern", { result: said("stale", { created_at: NOW - 8 * DAY }) }),
  ], NOW);
  assert.deepEqual(sections.map((section) => section.id), ["results"]);
  assert.deepEqual(sections[0].items.map((item) => [item.key, item.state, item.unread]), [
    ["message/new", "Finished work", true],
    ["message/old", "Replied", false],
  ]);
});

test("the summary counts what needs the person and what is in progress", () => {
  const sections = today([agent("ruby", { attention: asked("command", NOW) }), agent("moss", { working: true })], NOW);
  assert.equal(needsYou(sections), 1);
  assert.equal(summary(sections), "1 thing needs you · 1 in progress");
  assert.equal(summary([]), "Nothing needs you right now");
});

test("getting started waits for the connections, then marks the steps the person has done", () => {
  const gmail: Connected = { connection: "gmail", name: "Gmail", allows: "", logo: { path: "", color: null }, kind: "oauth", account: null, accounts: [] };
  const notion: Connected = { ...gmail, connection: "notion", name: "Notion" };
  const reminders: Connected = { ...gmail, connection: "reminders", name: "Apple Reminders", kind: "local", available: false };
  assert.deepEqual(quickStart([], null), []);
  const fresh = quickStart([], [gmail, notion, reminders]);
  assert.deepEqual(fresh.map((step) => [step.id, step.done]), [["agent", false], ["apps", false], ["job", false]]);
  assert.equal(fresh[1].note, "Let your agents read Gmail and Notion.");
  const going = quickStart([agent("ruby", { has_jobs: true, next_job: job("digest") })], [{ ...gmail, account: "me@example.com" }]);
  assert.deepEqual(going.map((step) => step.done), [true, true, true]);
  assert.equal(quickStart([agent("ruby", { has_jobs: true })], [gmail])[2].done, true);
});

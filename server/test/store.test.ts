import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { PAGE, RUN } from "../src/contract.ts";
import { jobRunId, openStore } from "../src/store.ts";

/** A new Sidebots with a person and two of their agents. */
function withAgents() {
  const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
  const store = openStore(home);
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  return { home, store, person, maya: store.createAgent(person, "Maya", "mochi", "claude"), theo: store.createAgent(person, "Theo", "mochi", "claude") };
}

test("what runs with every message, and with every look at the chat list or a chat, finds its messages by an index, so none of it reads every message there is", (t) => {
  // Every statement the store compiles, from the first it compiles as it opens.
  const compiled = t.mock.method(DatabaseSync.prototype, "prepare");
  const { home, store, person, maya, theo } = withAgents();
  const first = store.addMessage(maya.id, "person", "Hello.", "queued");
  store.addMessage(maya.id, "agent", "What do you think?", "queued", { peerId: theo.id });
  store.markSeen([first.id]);
  store.agentsFor(person.id);
  store.markRead(maya.id);
  store.messages(maya.id);
  store.messages(maya.id, { before: first.id });
  store.messages(maya.id, { after: first.id });
  store.messages(maya.id, { before: first.id, through: first.id });
  store.message(theo.id, first.id);
  store.messagesBefore(maya.id, first.id, 10);
  store.sentByRuns(maya.id, 10);
  store.toldOfRuns(maya.id, first.id);
  store.nextQueued(theo.id);
  store.nextWork(maya.id);
  store.closeSuggestions(maya.id);
  store.waitingFromPerson(maya.id);
  store.asked(maya.id);
  store.requestOf(first.id);
  store.pendingFor(first.id);
  store.setStatus(first.id, "done");
  const statements = [...new Set(compiled.mock.calls.map((call) => call.arguments[0] as string))].filter((sql) => /\bmessages\b/.test(sql));
  store.close();

  const db = new DatabaseSync(join(home, "sidebots.sqlite"));
  const plan = (sql: string) => (db.prepare(`explain query plan ${sql}`).all() as { detail: string }[]).map((step) => step.detail).join(", ");
  // The five the chat list asks of each agent, a chat's four pages, and what the runner asks before and after a turn.
  assert.ok(statements.length >= 21, `${statements.length} statements`);
  for (const sql of statements) assert.doesNotMatch(plan(sql), /SCAN messages/, sql);
  // Each index serves what it is there for: an agent's latest message, what is unread, whether it works, what it waits on, and a page of its chat. Without its index, each of these reads the agent's whole chat, which is no scan of every message.
  const served = (asks: string) => {
    const sql = statements.find((each) => each.includes(asks));
    assert.ok(sql, asks);
    return plan(sql);
  };
  assert.match(served("and not (interim = 1 and ask is not null) order by rowid desc limit 1"), /INDEX messages_agent \(/);
  assert.match(served("ask = 'waiting' and interim = 0 order by rowid"), /INDEX messages_decision \(/);
  assert.match(served("status = 'failed' and created_at >"), /INDEX messages_failure \(/);
  assert.match(served("interim = 0 and status = 'done' order by rowid"), /INDEX messages_result \(/);
  assert.match(served("count(*) as unread"), /INDEX messages_agent_created \(/);
  assert.match(served("select 1 from messages"), /INDEX messages_unfinished \(/);
  assert.match(served("indexed by messages_unfinished"), /INDEX messages_unfinished \(/);
  assert.match(served("indexed by messages_untold"), /INDEX messages_untold \(/);
  assert.match(served("union select"), /INDEX messages_agent \(.*INDEX messages_peer \(/);
  // A page is read in order, so none of the four sorts the chat to find it.
  const pages = statements.filter((sql) => sql.includes("union select"));
  assert.equal(pages.length, 4);
  for (const sql of pages) assert.doesNotMatch(plan(sql), /TEMP B-TREE/, sql);
});

test("each message carries the order it came in, whatever the clock said, as it is added, as it is told of and as it is read back", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 5_000 });
  const { store, maya, theo } = withAgents();
  const told: number[] = [];
  store.onChange((change) => void ("message" in change && told.push(change.message.order)));
  const first = store.addMessage(maya.id, "person", "Hello.", "queued");
  // The clock stands still for the second, and has gone back by the third.
  const second = store.addMessage(theo.id, "agent", "What do you think?", "queued", { peerId: maya.id });
  t.mock.timers.setTime(1_000);
  const third = store.addMessage(maya.id, "agent", "Hi.", "done");
  const orders = [first, second, third].map((message) => message.order);
  assert.ok(orders[0] < orders[1] && orders[1] < orders[2], String(orders));
  assert.deepEqual(told, orders);
  assert.deepEqual(store.messages(maya.id).map((message) => message.order), orders);
  // A message keeps its order as it changes.
  store.markSeen([first.id]);
  assert.deepEqual([store.message(maya.id, first.id)?.order, told.at(-1)], [orders[0], orders[0]]);

  // Theo is deleted, and with him the last messages there are: what he asked Maya, and one of his own. The next message still comes after them all, twice over.
  const last = store.addMessage(theo.id, "person", "Thanks.", "done").order;
  store.deleteAgent(theo);
  assert.ok(store.addMessage(maya.id, "person", "Anyone there?", "queued").order > last);
  const ruby = store.createAgent(store.personByName("Alex")!, "Ruby", "mochi", "claude");
  const hers = store.addMessage(ruby.id, "person", "Hello.", "done").order;
  store.deleteAgent(ruby);
  assert.ok(store.addMessage(maya.id, "person", "Hello?", "queued").order > hers);
});

test("a page of a chat holds its own messages and what another agent sent it, in the order they came", () => {
  const { store, maya, theo } = withAgents();
  // Every third message in Maya's chat is one Theo sent her, and Theo's chat has more that never reach hers.
  const sent = Array.from({ length: 120 }, (_, index) => {
    store.addMessage(theo.id, "person", `to Theo ${index}`, "done");
    return index % 3 === 0 ? store.addMessage(theo.id, "agent", `from Theo ${index}`, "done", { peerId: maya.id }) : store.addMessage(maya.id, "agent", `note ${index}`, "done");
  });
  const bodies = (messages: { body: string }[]) => messages.map((message) => message.body);
  const said = bodies(sent);

  const latest = store.messages(maya.id);
  assert.deepEqual(bodies(latest), said.slice(70));
  const older = store.messages(maya.id, { before: latest[0].id });
  assert.deepEqual(bodies(older), said.slice(20, 70));
  assert.deepEqual(bodies(store.messages(maya.id, { before: older[0].id })), said.slice(0, 20));
  assert.deepEqual(bodies(store.messages(maya.id, { after: sent[9].id })), said.slice(10));
  assert.deepEqual(store.messages(maya.id, { after: sent[119].id }), []);
  assert.deepEqual(store.messages(maya.id, { before: "no such message" }), []);
});

test("the run of a chat from a message holds everything from it through the one it runs to, up to its limit", () => {
  const { store, maya, theo } = withAgents();
  // Every third message in Maya's chat is one Theo sent her, and Theo's chat has more that never reach hers.
  const toTheo: string[] = [];
  const sent = Array.from({ length: RUN * 3 }, (_, index) => {
    toTheo.push(store.addMessage(theo.id, "person", `to Theo ${index}`, "done").id);
    return index % 3 === 0 ? store.addMessage(theo.id, "agent", `from Theo ${index}`, "done", { peerId: maya.id }) : store.addMessage(maya.id, "agent", `note ${index}`, "done");
  });
  const said = sent.map((message) => message.body);
  const bodies = (messages: { body: string }[]) => messages.map((message) => message.body);
  const newest = sent.at(-PAGE)!;

  assert.deepEqual(bodies(store.messages(maya.id, { before: newest.id, through: sent[400].id })), said.slice(400, sent.length - PAGE + 1));
  assert.deepEqual(bodies(store.messages(maya.id, { before: newest.id, through: sent[3].id })), said.slice(3, 3 + RUN));
  assert.deepEqual(bodies(store.messages(maya.id, { before: sent[3].id, through: sent[3].id })), [said[3]]);
  // A message after the one it runs to, or one in another chat, has no run.
  assert.deepEqual(store.messages(maya.id, { before: sent[3].id, through: newest.id }), []);
  assert.deepEqual(store.messages(maya.id, { before: newest.id, through: toTheo[3] }), []);
});

test("an agent's count of the changes to its chat moves by one with each message added or changed in it, in both chats when the message is between two agents, and with nothing else", () => {
  const { store, person, maya, theo } = withAgents();
  const counts = () => [maya, theo].map((agent) => store.agent(agent.id)!.chat_changes);
  /** How far a change moved Maya's count and Theo's. */
  const moved = (change: () => unknown) => {
    const before = counts();
    change();
    return counts().map((count, index) => count - before[index]);
  };
  const question = { kind: "command" as const, title: "Run a command", what: "Clear the old folder", facts: [], detail: "rm -r old" };
  assert.deepEqual(counts(), [0, 0]);

  let sent!: ReturnType<typeof store.addMessage>;
  assert.deepEqual(moved(() => (sent = store.addMessage(maya.id, "person", "Hello.", "queued"))), [1, 0]);
  // Maya reads it, which makes it `running` and gives it its `seen_at`. Read already, it doesn't change.
  assert.deepEqual(moved(() => store.markSeen([sent.id])), [1, 0]);
  assert.deepEqual(moved(() => store.markSeen([sent.id])), [0, 0]);
  // Her turn fails, and the person sends the message again.
  assert.deepEqual(moved(() => store.setStatus(sent.id, "failed")), [1, 0]);
  assert.deepEqual(moved(() => store.setStatus(sent.id, "queued")), [1, 0]);
  // An ask, and its closing. Closed already, it doesn't change.
  let ask!: ReturnType<typeof store.addMessage>;
  assert.deepEqual(moved(() => (ask = store.addMessage(maya.id, "agent", "", "done", { ask: "waiting", question }))), [1, 0]);
  assert.deepEqual(moved(() => store.answerAsk(ask.id, "allowed")), [1, 0]);
  assert.deepEqual(moved(() => store.answerAsk(ask.id, "refused")), [0, 0]);
  // What Maya asks Theo is in both their chats, as is its reading, and as is an ask Theo raises while working for her.
  let asked!: ReturnType<typeof store.addMessage>;
  assert.deepEqual(moved(() => (asked = store.addMessage(maya.id, "agent", "What do you think?", "queued", { peerId: theo.id }))), [1, 1]);
  assert.deepEqual(moved(() => store.markSeen([asked.id])), [1, 1]);
  assert.deepEqual(moved(() => store.addMessage(theo.id, "agent", "", "done", { ask: "waiting", question, peerId: maya.id })), [1, 1]);
  assert.deepEqual(store.agentsFor(person.id).map((agent) => [agent.name, agent.chat_changes]).sort(), [["Maya", 9], ["Theo", 3]]);

  // Reading a chat, a page of it and a change to its agent are no change to its messages.
  assert.deepEqual(moved(() => [store.markRead(maya.id), store.messages(maya.id), store.updateAgent(maya, { name: "Mia", muted: true })]), [0, 0]);
  // A server that starts again marks Theo's work interrupted, closes his ask and tells Maya.
  assert.deepEqual(moved(() => store.requeueInterrupted()), [3, 2]);
});

test("deleting an agent moves the count of each chat that held what it said", () => {
  const { store, maya, theo } = withAgents();
  const ruby = store.createAgent(store.personByName("Alex")!, "Ruby", "mochi", "claude");
  store.addMessage(maya.id, "agent", "What do you think?", "queued", { peerId: theo.id });
  store.addMessage(theo.id, "agent", "Looks fine.", "done", { peerId: maya.id });
  store.addMessage(ruby.id, "person", "Hello.", "done");
  const before = [maya, ruby].map((agent) => store.agent(agent.id)!.chat_changes);

  store.deleteAgent(theo);
  const after = [maya, ruby].map((agent) => store.agent(agent.id)!.chat_changes);
  assert.ok(after[0] > before[0]);
  assert.equal(after[1], before[1]);
  assert.deepEqual(store.messages(maya.id), []);
});

test("what an agent's own runs sent that its chat's session hasn't been told of is the latest few of them, oldest first, until it is told", () => {
  const { store, maya } = withAgents();
  const bodies = (messages: { body: string }[]) => messages.map((message) => message.body);
  const before = store.addMessage(maya.id, "agent", "post before the reply", "done", { jobId: "job" }).body;
  // A reply that came after, from a turn that was under way, is no sign its session saw the post.
  store.addMessage(maya.id, "agent", "The reply.", "done");
  const posts = [before, ...Array.from({ length: 30 }, (_, index) => store.addMessage(maya.id, "agent", `post ${index}`, "done", { jobId: "job" }).body)];
  store.addMessage(maya.id, "person", "Any news?", "queued");
  const after = store.addMessage(maya.id, "agent", "post after the message", "done", { jobId: "job" });

  // A post that came after the message waits with the rest, since its turn hasn't begun.
  assert.deepEqual(bodies(store.sentByRuns(maya.id, 5)), [...posts.slice(27), after.body]);
  const shown = store.sentByRuns(maya.id, 40);
  assert.deepEqual(bodies(shown), [...posts, after.body]);
  // Once the session has read them, it has been told of all up to the newest it was shown, and of nothing that came after. No device hears of that, since nothing a person sees has changed.
  const later = store.addMessage(maya.id, "agent", "post while the turn ran", "done", { jobId: "job" });
  const heard: unknown[] = [];
  const stop = store.onChange((change) => heard.push(change));
  store.toldOfRuns(maya.id, shown.at(-1)!.id);
  stop();
  assert.deepEqual([typeof store.messages(maya.id)[0].seen_at, heard.length], ["number", 0]);
  assert.deepEqual(bodies(store.sentByRuns(maya.id, 40)), [later.body]);
});

test("a suggestion waits quietly until the person answers, and one they start is the agent's work until its run ends", () => {
  const { store, person, maya } = withAgents();
  const offer = (what: string) => store.addMessage(maya.id, "agent", `Suggestion: ${what}`, "done", { ask: "waiting", interim: true, question: { kind: "work", title: "Suggestion", what, facts: [], detail: "Do it." } });
  store.addMessage(maya.id, "agent", "Two things today.", "done");
  const [first, second, third] = ["Reply to the plumber", "Renew the insurance", "Book the dentist"].map(offer);
  const shown = () => store.agentsFor(person.id).find((agent) => agent.id === maya.id)!;
  // Only the reply is unread, and nothing waits on the agent.
  assert.deepEqual([shown().unread, shown().working, shown().work], [1, false, []]);
  assert.equal(store.nextWork(maya.id), undefined);

  // Started, it waits for its run, beside the chat: the agent has work, and no turn in its chat.
  store.answerAsk(second.id, "allowed");
  store.answerAsk(first.id, "allowed");
  store.answerAsk(third.id, "refused");
  assert.deepEqual(store.messages(maya.id).slice(1).map((message) => [message.ask, message.status]), [["allowed", "queued"], ["allowed", "queued"], ["refused", "done"]]);
  assert.equal(store.nextQueued(maya.id), undefined);
  assert.equal(store.nextWork(maya.id)?.id, first.id);
  store.setStatus(second.id, "running");
  // The one its run is on comes first.
  assert.deepEqual([shown().working, shown().work.map((work) => work.id)], [false, [second.id, first.id]]);

  // A server that stopped part way marks the run interrupted, and leaves a suggestion nobody answered waiting.
  const fourth = offer("Water the plants");
  const turnAsk = store.addMessage(maya.id, "agent", "Run a command", "done", { ask: "waiting", question: { kind: "command", title: "Run a command", what: "List", facts: [], detail: "ls" } });
  assert.deepEqual(store.requeueInterrupted(), [maya.id]);
  assert.deepEqual([store.message(maya.id, second.id)?.status, store.message(maya.id, fourth.id)?.ask, store.message(maya.id, turnAsk.id)?.ask], ["failed", "waiting", "unanswered"]);

  // Its page lists what was started, newest first, and its next suggestions take the place of the ones left waiting.
  store.setStatus(second.id, "done");
  assert.deepEqual(store.about(maya).work.map((work) => [work.id, work.status]), [[second.id, "done"], [first.id, "queued"]]);
  store.closeSuggestions(maya.id);
  assert.equal(store.message(maya.id, fourth.id)?.ask, "unanswered");
});

test("a turn counts on the day it ran by the computer's clock, and a day without one counts nothing", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 10, 23, 59) });
  const { store, person, maya, theo } = withAgents();
  const days = () => store.usage(person.id).days.map((day) => [day.day, day.cost, day.tokens]);
  store.addUsage(maya.id, "reply", { sessionId: "evening", cost: 1, tokens: 1000 }, false);
  // Two minutes on, it is the next day.
  t.mock.timers.tick(2 * 60_000);
  store.addUsage(maya.id, "reply", { sessionId: "night", cost: 2, tokens: 2000 }, false);
  store.addUsage(theo.id, "job", { sessionId: "run", cost: 0.5, tokens: 500 }, false);

  t.mock.timers.setTime(new Date(2026, 10, 16, 12, 0).getTime());
  assert.deepEqual(days(), [
    ["2026-11-10", 1, 1000],
    ["2026-11-11", 2.5, 2500],
    ["2026-11-12", 0, 0],
    ["2026-11-13", 0, 0],
    ["2026-11-14", 0, 0],
    ["2026-11-15", 0, 0],
    ["2026-11-16", 0, 0],
  ]);
  // A day later, the oldest of the seven has gone.
  t.mock.timers.setTime(new Date(2026, 10, 17, 12, 0).getTime());
  assert.deepEqual(days().slice(0, 2), [
    ["2026-11-11", 2.5, 2500],
    ["2026-11-12", 0, 0],
  ]);
  assert.equal(days().length, 7);
});

test("a database made before the table changes gets them and keeps what it holds", () => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
  // The tables the changes touch, as the first published version made them, with an agent, a message, a phone that allows notifications, and an API key as that version saved one.
  const old = new DatabaseSync(join(home, "sidebots.sqlite"));
  old.exec(`
    create table people (id text primary key, name text not null unique, claude_config_dir text not null);
    create table devices (
      id text primary key, person_id text not null references people(id), name text not null, key_hash text not null unique,
      notification_key text not null, push_token text, environment text check (environment in ('sandbox', 'production')), paired_at integer not null
    );
    create table agents (
      id text primary key, person_id text not null references people(id), name text not null, avatar_id text not null,
      model text not null default 'opus', effort text not null default 'medium', muted integer not null default 0,
      hidden integer not null default 0, session_id text, read_at integer not null default 0, created_at integer not null
    );
    create table messages (
      id text primary key, agent_id text not null references agents(id), sender text not null check (sender in ('person', 'agent', 'sidebots')),
      body text not null, attachments text not null default '[]', status text not null check (status in ('queued', 'running', 'done', 'failed')),
      seen_at integer, reply_to text, job_id text, interim integer not null default 0, created_at integer not null
    );
    insert into people values ('me', 'Rithwik', '/tmp/claude');
    insert into agents (id, person_id, name, avatar_id, created_at) values ('maya', 'me', 'Maya', 'mochi', 1);
    insert into messages (id, agent_id, sender, body, status, created_at) values ('hello', 'maya', 'agent', 'Hello.', 'done', 2);
    insert into devices values ('phone', 'me', 'phone', 'hash', 'key', '${"a".repeat(64)}', 'production', 1);
  `);
  old.close();
  writeFileSync(join(home, "api-keys.json"), JSON.stringify({ me: "sk-ant-key" }));

  const store = openStore(home);
  assert.deepEqual(store.agentsFor("me").map((agent) => [agent.name, agent.provider, agent.color]), [["Maya", "claude", null]]);
  assert.deepEqual(store.messages("maya").map((message) => [message.body, message.ask]), [["Hello.", null]]);
  // Its chats count their changes from here on.
  store.setStatus("hello", "failed");
  assert.equal(store.agent("maya")?.chat_changes, 1);
  assert.deepEqual(store.people().map((person) => ({ ...person })), [{ id: "me", name: "Rithwik" }]);
  assert.deepEqual(store.accounts("me").map((account) => ({ ...account })), [{ person_id: "me", provider: "claude", config_dir: "/tmp/claude" }]);
  assert.equal(store.apiKey("me", "claude"), "sk-ant-key");
  assert.deepEqual(store.pushTargetsFor("me"), [{ token: "a".repeat(64), environment: "production", notificationKey: "key" }]);
  assert.deepEqual(store.devices().map((device) => [device.id, device.kind]), [["phone", "phone"]]);
  store.setPushToken("phone", { token: "b".repeat(64), environment: "sandbox", app: "app.sidebots.dev" });
  assert.deepEqual(store.pushTargetsFor("me"), [{ token: "b".repeat(64), environment: "sandbox", app: "app.sidebots.dev", notificationKey: "key" }]);

  // Opened again, it has every change already.
  const again = openStore(home);
  assert.deepEqual(again.pushTargetsFor("me"), store.pushTargetsFor("me"));
  assert.deepEqual(again.accounts("me"), store.accounts("me"));
});

test("the count of paired phones the relay hears leaves the desktop app out", () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-store-test-")));
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.pair(store.addPairing(person.id).code, "Alex's Mac", "desktop");
  assert.equal(store.counts().phones, 0);
  store.pair(store.addPairing(person.id).code, "iPhone", "phone");
  store.pair(store.addPairing(person.id).code, "iPad", "phone");
  assert.equal(store.counts().phones, 2);
  assert.equal(store.devices().length, 3);
});

test("a database a newer Sidebots has changed keeps its count of changes when an older one opens it", () => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
  openStore(home).close();
  const database = () => new DatabaseSync(join(home, "sidebots.sqlite"));
  const count = () => {
    const db = database();
    const { user_version } = db.prepare("pragma user_version").get() as { user_version: number };
    db.close();
    return user_version;
  };
  // A newer Sidebots made one change more than this one knows.
  const newer = count() + 1;
  const db = database();
  db.exec(`pragma user_version = ${newer}`);
  db.close();
  openStore(home).close();
  assert.equal(count(), newer);
});

test("several that open a new database at once all open it", async () => {
  // The Mac app starts the server and runs its `status` command at the same moment, on a database neither has made yet. One of them fails only some of the times, so this makes several databases.
  for (let round = 0; round < 6; round++) {
    const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
    const opens = `import { openStore } from ${JSON.stringify(new URL("../src/store.ts", import.meta.url).href)}; openStore(${JSON.stringify(home)}).close();`;
    const ends = Array.from({ length: 8 }, async () => {
      const child = spawn(process.execPath, ["--input-type=module", "--eval", opens], { stdio: ["ignore", "ignore", "pipe"] });
      let failure = "";
      child.stderr.on("data", (chunk) => (failure += chunk));
      const [code] = await once(child, "exit");
      return code === 0 ? "" : failure;
    });
    assert.deepEqual(await Promise.all(ends), Array(8).fill(""));
  }
});

// Takes the jobs table back to before a job could wait for meetings, when what its checks found and why they failed were of Gmail alone.
const BEFORE_MEETINGS = "alter table jobs drop column meeting_minutes; alter table jobs rename column last_check to gmail_check; alter table jobs rename column check_error to gmail_error;";
const BEFORE_SENDS = "drop index messages_progress; alter table messages drop column request_id; drop index messages_send; alter table messages drop column send_id;";

test("version 24 keeps chat history and sends, refreshes Codex tools once and retires a started job", () => {
  const { home, store, person, maya } = withAgents();
  store.addAccount(person.id, "codex", "/tmp/codex");
  const codex = store.createAgent(person, "Ruby", "cog", "codex");
  store.setSession(codex.id, "thread-1");
  const job = store.addJob(maya.id, { title: "Report", what: "Send a report", schedule: { type: "once", at: 20 }, enabled: true }, 20);
  const first = store.addMessage(maya.id, "person", "hello", "done");
  store.close();
  const old = new DatabaseSync(join(home, "sidebots.sqlite"));
  old.exec(`${BEFORE_SENDS} ${BEFORE_MEETINGS} alter table jobs drop column scheduled_runs; drop index jobs_failed; alter table jobs drop column gmail_error; alter table jobs drop column gmail_check; alter table jobs drop column gmail_query;
    update jobs set last_run_status = 'running', last_run_at = 21;
    pragma user_version = 24`);
  old.close();

  const upgraded = openStore(home);
  assert.deepEqual(upgraded.message(maya.id, first.id), first);
  assert.deepEqual(upgraded.requeueInterrupted(30), [codex.id]);
  assert.equal(upgraded.job(maya.id, job.id)?.last_run_status, "failed");
  assert.equal(upgraded.job(maya.id, job.id)?.next_at, null);
  const refresh = upgraded.nextQueued(codex.id)!;
  assert.equal(refresh.body, "Fresh start");
  upgraded.setStatus(refresh.id, "done");
  const sent = upgraded.addMessage(maya.id, "person", "hello", "queued", { sendId: "one" });
  upgraded.close();
  const reopened = openStore(home);
  assert.deepEqual(reopened.sentMessage(maya.id, "one"), sent);
  assert.equal(reopened.nextQueued(codex.id), undefined);
  reopened.close();
});

test("existing jobs keep their history and Codex sessions pick up calendar schedules once", () => {
  const { home, store, person } = withAgents();
  store.addAccount(person.id, "codex", "/tmp/codex");
  const agent = store.createAgent(person, "Ruby", "cog", "codex");
  store.setSession(agent.id, "thread-1");
  const job = store.addJob(agent.id, { title: "Check", what: "Check.", schedule: { type: "every", minutes: 5 }, enabled: true }, 10);
  store.jobStarted(job.id, 10, true);
  store.jobEnded(job.id, null, 10);
  store.close();
  const old = new DatabaseSync(join(home, "sidebots.sqlite"));
  old.exec(`${BEFORE_MEETINGS} drop index messages_progress; alter table messages drop column request_id; alter table jobs drop column scheduled_runs; pragma user_version = 26`);
  old.close();

  const upgraded = openStore(home);
  const saved = upgraded.job(agent.id, job.id)!;
  assert.deepEqual([saved.run_count, saved.scheduled_runs, saved.next_at], [1, 0, 10]);
  const refresh = upgraded.nextQueued(agent.id)!;
  assert.equal(refresh.body, "Fresh start");
  upgraded.setStatus(refresh.id, "done");
  upgraded.close();
  const reopened = openStore(home);
  assert.equal(reopened.nextQueued(agent.id), undefined);
  reopened.close();
});

test("a Gmail job keeps what its last check found and why it failed once jobs can wait for meetings, and Codex sessions start fresh once for the new tools", () => {
  const { home, store, person, maya } = withAgents();
  store.addAccount(person.id, "codex", "/tmp/codex");
  const codex = store.createAgent(person, "Ruby", "cog", "codex");
  store.setSession(codex.id, "thread-1");
  const job = store.addJob(maya.id, { title: "Invoices", what: "Check invoices.", schedule: { type: "every", minutes: 5 }, gmail_query: "subject:invoice", enabled: true }, 10);
  const check = { account: "alex@example.com", at: 5, ids: ["one"] };
  store.jobStarted(job.id, 5, false, check);
  store.jobEnded(job.id, null, 10);
  store.skipJob(job.id, 15, "Couldn't check Gmail. Offline");
  store.close();
  const old = new DatabaseSync(join(home, "sidebots.sqlite"));
  old.exec(`${BEFORE_MEETINGS} pragma user_version = 29`);
  old.close();

  const upgraded = openStore(home);
  const saved = upgraded.job(maya.id, job.id)!;
  assert.deepEqual([saved.gmail_query, saved.meeting_minutes, saved.last_run_status, saved.last_run_error], ["subject:invoice", null, "failed", "Couldn't check Gmail. Offline"]);
  assert.deepEqual(upgraded.lastCheck(job.id), check);
  const refresh = upgraded.nextQueued(codex.id)!;
  assert.equal(refresh.body, "Fresh start");
  upgraded.setStatus(refresh.id, "done");
  upgraded.close();
  const reopened = openStore(home);
  assert.equal(reopened.nextQueued(codex.id), undefined);
  reopened.close();
});

test("a job's check starts afresh when its condition changes, and keeps the meetings it prepared for when only the minutes ahead change", () => {
  const { store, maya } = withAgents();
  const fields = { title: "Prep", what: "Prepare.", schedule: { type: "every" as const, minutes: 5 }, enabled: true };
  const job = store.addJob(maya.id, { ...fields, meeting_minutes: 30 }, 10);
  const check = { account: "alex@example.com", at: 5, ids: ["meeting 100"] };
  store.jobStarted(job.id, 5, false, check);
  store.updateJob(maya.id, job.id, { ...fields, meeting_minutes: 60 }, 10);
  assert.deepEqual(store.lastCheck(job.id), check);
  assert.equal(store.job(maya.id, job.id)?.meeting_minutes, 60);
  store.updateJob(maya.id, job.id, { ...fields, gmail_query: "from:anna", meeting_minutes: null }, 10);
  assert.equal(store.lastCheck(job.id), undefined);
});

// The jobs table as it was before jobs had titles, could be paused, and kept how their last run went.
const BEFORE_JOB_RUNS =
  `${BEFORE_SENDS} create table jobs_before (id text primary key, agent_id text not null references agents(id), what text not null, schedule text not null, next_at integer not null, created_at integer not null); insert into jobs_before select id, agent_id, what, schedule, next_at, created_at from jobs; drop table jobs; alter table jobs_before rename to jobs;`;
// Takes a database back to before jobs had titles, to before each agent counted the changes to its chat, to before an agent had a fast mode, and to before `devices.kind`, the change before that.
const BEFORE_HELD = `${BEFORE_JOB_RUNS} alter table usage drop column session_held;`;
const BEFORE_COUNT = `${BEFORE_HELD} drop trigger messages_added; drop trigger messages_changed; drop trigger messages_removed; alter table agents drop column chat_changes;`;
const BEFORE_FAST = `${BEFORE_COUNT} alter table agents drop column fast; alter table agents drop column ran_on; alter table messages drop column switched;`;
const BEFORE_KIND = `alter table devices drop column kind; ${BEFORE_FAST}`;

test("two that open an older database at once make its changes once", async () => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
  openStore(home).close();
  // The database as it was before its last change, in the hands of one that has begun to make the change.
  const first = new DatabaseSync(join(home, "sidebots.sqlite"));
  first.exec(`${BEFORE_KIND} pragma user_version = 11; begin immediate`);
  // Another process opens the database meanwhile, as the Mac app's `status` command does beside the server.
  const opens = `import { openStore } from ${JSON.stringify(new URL("../src/store.ts", import.meta.url).href)}; console.log("opening"); openStore(${JSON.stringify(home)}).close();`;
  const second = spawn(process.execPath, ["--input-type=module", "--eval", opens], { stdio: ["ignore", "pipe", "pipe"] });
  let failure = "";
  second.stderr.on("data", (chunk) => (failure += chunk));
  const ended = once(second, "exit");
  await once(second.stdout, "data");
  // It has had the time to see how the database stands before the first is done.
  await wait(500);
  first.exec("alter table devices add column kind text not null default 'phone' check (kind in ('phone', 'desktop')); pragma user_version = 12; commit");
  first.close();
  assert.deepEqual(await ended, [0, null], failure);
});

test("a database that counted turns without their tokens keeps the turns, and counts tokens from the next turn of a session", () => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
  const fresh = openStore(home);
  const person = fresh.addPerson({ name: "Rithwik", provider: "claude", configDir: "/tmp/claude" });
  const agent = fresh.createAgent(person, "Maya", "mochi", "claude");
  fresh.close();
  // The database as it was before the usage table counted tokens, with a turn of a session that cost $2.
  const old = new DatabaseSync(join(home, "sidebots.sqlite"));
  old.exec(`
    alter table usage drop column tokens;
    alter table usage drop column session_tokens;
    ${BEFORE_KIND}
    insert into usage values ('${agent.id}', 'reply', 2, 'chat', 2, ${Date.now()});
    pragma user_version = 8;
  `);
  old.close();

  const store = openStore(home);
  // Nobody can tell how many of the session's 900,000 tokens the next turn used, so it counts from the one after.
  store.addUsage(agent.id, "reply", { sessionId: "chat", cost: 3, tokens: 900_000 }, true);
  store.addUsage(agent.id, "reply", { sessionId: "chat", cost: 3.5, tokens: 950_000 }, true);
  assert.deepEqual(store.usage(person.id).used.map((used) => ({ ...used })), [{ agent_id: agent.id, kind: "reply", turns: 3, cost: 3.5, tokens: 50_000 }]);
});

test("a Codex session from before the connections' tools, or before those tools changed, gets a fresh start, since a Codex chat keeps the tools it started with", () => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
  const fresh = openStore(home);
  const person = fresh.addPerson({ name: "Rithwik", provider: "claude", configDir: "/tmp/claude" });
  fresh.addAccount(person.id, "codex", "/tmp/codex");
  const [maya, theo, ruby] = [fresh.createAgent(person, "Maya", "mochi", "codex"), fresh.createAgent(person, "Theo", "mochi", "codex"), fresh.createAgent(person, "Ruby", "mochi", "claude")];
  // Maya and Ruby are in the middle of a session. Theo has yet to start one.
  fresh.setSession(maya.id, "thread-1");
  fresh.setSession(ruby.id, "session-1");
  fresh.close();
  // The database as it was before the fresh starts: without them, and without the change made after them.
  const old = new DatabaseSync(join(home, "sidebots.sqlite"));
  old.exec(`${BEFORE_KIND} pragma user_version = 10`);
  old.close();

  const store = openStore(home);
  assert.deepEqual([maya, theo, ruby].map((agent) => store.nextQueued(agent.id)?.body), ["Fresh start", undefined, undefined]);
  // An agent in the middle of a session ran its last turn on what it answers with now, so a move to another provider hands that session over.
  assert.deepEqual([maya, theo, ruby].map((agent) => store.agent(agent.id)?.ran_on?.provider ?? null), ["codex", null, "claude"]);
  assert.deepEqual(store.requeueInterrupted(), [maya.id]);
  // One fresh start is enough for the tools and for their change, and a database that has had the changes doesn't get them again.
  store.close();
  const again = openStore(home);
  assert.equal(again.messages(maya.id).length, 1);
  again.close();

  // The database as it was once the session had its fresh start and went on, before the tools changed.
  const later = new DatabaseSync(join(home, "sidebots.sqlite"));
  later.exec(`update messages set status = 'done'; ${BEFORE_FAST} pragma user_version = 12`);
  later.close();
  const changed = openStore(home);
  assert.equal(changed.messages(maya.id).length, 2);
  changed.close();

  // The database as it was before agents had \`suggest\`, with that fresh start done: the session gets one more, for the tool. Ruby, moved to Codex since its last turn, hands its Claude Code session over on its next one, and gets none.
  const latest = new DatabaseSync(join(home, "sidebots.sqlite"));
  latest.exec(`update messages set status = 'done'; update agents set provider = 'codex' where id = '${ruby.id}'; ${BEFORE_HELD} pragma user_version = 20`);
  latest.close();
  const last = openStore(home);
  assert.deepEqual(last.messages(maya.id).map((message) => [message.body, message.status]), [["Fresh start", "done"], ["Fresh start", "done"], ["Fresh start", "queued"]]);
  assert.deepEqual(last.messages(ruby.id), []);
  last.close();

  // The database as it was before jobs had titles, with that fresh start done: the session gets one more, for the job tools.
  const jobs = new DatabaseSync(join(home, "sidebots.sqlite"));
  jobs.exec(`update messages set status = 'done'; ${BEFORE_JOB_RUNS} pragma user_version = 22`);
  jobs.close();
  const titled = openStore(home);
  assert.deepEqual(titled.messages(maya.id).map((message) => message.status), ["done", "done", "done", "queued"]);
  assert.deepEqual(titled.messages(ruby.id), []);
  titled.close();

  const cards = new DatabaseSync(join(home, "sidebots.sqlite"));
  cards.exec("update messages set status = 'done'; pragma user_version = 32");
  cards.close();
  const refreshed = openStore(home);
  assert.deepEqual([maya, theo, ruby].map(({ id }) => refreshed.nextQueued(id)?.body), ["Fresh start", undefined, undefined]);
  refreshed.close();
  const reopened = openStore(home);
  assert.equal(reopened.messages(maya.id).length, 5);
  reopened.close();
});

test("a first agent's brief from before agents could offer work is told to offer it, and one the agent has rewritten stays as it is", () => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
  const fresh = openStore(home);
  const person = fresh.addPerson({ name: "Alex", provider: "claude", configDir: "/tmp/claude" });
  const ruby = fresh.createAgent(person, "Ruby", "cog", "claude");
  const starter =
    'Brief Alex on their day. Read today\'s calendar, the mail that has come since your last brief and needs an answer from them, and what is due in Notion, from whichever of those you have tools for. Lead with the one or two things that most need them today, then the rest in a few short lines. When you have tools for none of them, tell Alex once that saying "connect my calendar" or "connect my Gmail" gives you their day to brief them on, note in your memory that you told them, and stay silent on later runs until you have one.';
  const own = "Brief Alex on their day. Read today's calendar, the mail that has come since your last brief, and keep it to three lines.";
  fresh.addJob(ruby.id, { title: "Brief", what: starter, schedule: { type: "daily", time: "08:00" }, enabled: true }, 0);
  fresh.addJob(ruby.id, { title: "Evening", what: own, schedule: { type: "daily", time: "18:00" }, enabled: true }, 1);
  fresh.close();
  const old = new DatabaseSync(join(home, "sidebots.sqlite"));
  old.exec(`${BEFORE_HELD} pragma user_version = 19`);
  old.close();

  const store = openStore(home);
  assert.deepEqual(store.jobs(ruby.id).map((job) => job.what), [
    starter
      .replace("from whichever of those you have tools for.", "from whichever of those are connected.")
      .replace("short lines. When you have tools for none of them,", "short lines. When something in it is work you could do for them, offer it with `suggest`. When none of them are connected,"),
    own,
  ]);
});

test("a job from before jobs had titles is named for what it is for, runs, and has never run", () => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
  const fresh = openStore(home);
  const person = fresh.addPerson({ name: "Alex", provider: "claude", configDir: "/tmp/claude" });
  const ruby = fresh.createAgent(person, "Ruby", "cog", "claude");
  const brief = "Brief Alex on their day. Read today's calendar.";
  const invoice = "Get Alex's invoice email for this month ready, so they can send it by the 26th or the 27th of the month. Read memory first.";
  fresh.addJob(ruby.id, { title: "-", what: brief, schedule: { type: "daily", time: "08:00" }, enabled: true }, 5);
  fresh.addJob(ruby.id, { title: "-", what: invoice, schedule: { type: "once", at: 9 }, enabled: true }, 9);
  fresh.addJob(ruby.id, { title: "-", what: "Water the plants", schedule: { type: "every", minutes: 60 }, enabled: true }, 7);
  fresh.close();
  const old = new DatabaseSync(join(home, "sidebots.sqlite"));
  old.exec(`${BEFORE_HELD} pragma user_version = 21`);
  old.close();

  const store = openStore(home);
  assert.deepEqual(
    store.jobs(ruby.id).map(({ title, enabled, next_at, last_run_status, run_count }) => ({ title, enabled, next_at, last_run_status, run_count })),
    [
      { title: "Morning brief", enabled: true, next_at: 5, last_run_status: "never", run_count: 0 },
      { title: "Water the plants", enabled: true, next_at: 7, last_run_status: "never", run_count: 0 },
      { title: "Get Alex's invoice email for this month ready, so they can…", enabled: true, next_at: 9, last_run_status: "never", run_count: 0 },
    ],
  );
  assert.deepEqual(store.agentsWithDueJobs(9), [ruby.id]);
});

test("a paused job doesn't come due, and a run that a stopped server left running failed", () => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-store-test-"));
  const first = openStore(home);
  const person = first.addPerson({ name: "Alex", provider: "claude", configDir: "/tmp/claude" });
  const ruby = first.createAgent(person, "Ruby", "cog", "claude");
  const job = first.addJob(ruby.id, { title: "Check", what: "Check.", schedule: { type: "every", minutes: 5 }, enabled: true }, 10);
  first.updateJob(ruby.id, job.id, { ...job, enabled: false }, 10);
  assert.equal(first.dueJob(ruby.id, 20), undefined);
  assert.deepEqual(first.agentsWithDueJobs(20), []);
  first.updateJob(ruby.id, job.id, { ...job, enabled: true }, 10);
  first.jobStarted(job.id, 20);
  first.close();

  const store = openStore(home);
  store.requeueInterrupted(30);
  const after = store.job(ruby.id, job.id)!;
  assert.deepEqual([after.last_run_status, after.last_run_error, after.last_run_at, after.run_count], ["failed", "Sidebots stopped while it ran. Check what finished before running it again.", 20, 1]);
  assert.equal(store.dueJob(ruby.id, 30), undefined);
  assert.equal(after.next_at, 30 + 5 * 60_000);
});

test("a restart keeps meeting checks anchored to the Calendar search even after a slow response", () => {
  const { home, store, maya } = withAgents();
  const due = Date.UTC(2027, 0, 1, 9);
  const job = store.addJob(maya.id, { title: "Brief", what: "Prepare.", schedule: { type: "every", minutes: 15 }, meeting_minutes: 15, enabled: true }, due);
  store.jobStarted(job.id, due + 12_000, false, { account: "alex@example.com", at: due, ids: ["meeting"] });
  store.close();
  const reopened = openStore(home);
  reopened.requeueInterrupted(due + 20_000);
  assert.equal(reopened.job(maya.id, job.id)?.next_at, due + 15 * 60_000);
  reopened.close();
});

test("the last scheduled start survives a restart even if the run never finished", () => {
  const { home, store, maya } = withAgents();
  const at = new Date(2027, 0, 1, 9).getTime();
  const job = store.addJob(maya.id, { title: "Check", what: "Check.", schedule: { type: "custom", unit: "day", interval: 1, start: "2027-01-01", time: "09:00", count: 1 }, enabled: true }, at);
  store.jobStarted(job.id, at);
  store.close();
  const reopened = openStore(home);
  const running = reopened.job(maya.id, job.id)!;
  assert.deepEqual([running.schedule, running.scheduled_runs, running.run_count], [job.schedule, 1, 0]);
  reopened.requeueInterrupted(at + 1);
  const after = reopened.job(maya.id, job.id)!;
  assert.deepEqual([after.scheduled_runs, after.run_count, after.last_run_status, after.next_at], [1, 1, "failed", null]);
  reopened.close();
});

test("a restart keeps unsent work and future schedules but never repeats a started one-off or read chat", () => {
  const { home, store, maya } = withAgents();
  const once = (at: number) => store.addJob(maya.id, { title: "Page", what: "Make a page", enabled: true, schedule: { type: "once", at } }, at);
  const due = once(10);
  const manual = once(100);
  const edited = once(10);
  const waiting = once(12);
  store.jobStarted(due.id, 20);
  store.jobStarted(manual.id, 20, true);
  store.jobStarted(edited.id, 20);
  store.updateJob(maya.id, edited.id, { ...edited, schedule: { type: "once", at: 200 } }, 200);
  const sent = store.addMessage(maya.id, "person", "Make another page", "queued");
  store.markSeen([sent.id]);
  const unsent = store.addMessage(maya.id, "person", "Anything else?", "queued");
  store.close();
  const saved = openStore(home);
  assert.deepEqual(saved.requeueInterrupted(30), [maya.id]);
  assert.equal(saved.message(maya.id, sent.id)?.status, "failed");
  assert.equal(saved.nextQueued(maya.id)?.id, unsent.id);
  assert.equal(saved.dueJob(maya.id, 30)?.id, waiting.id);
  assert.deepEqual([due, manual, edited].map((job) => saved.job(maya.id, job.id)?.next_at), [null, 100, 200]);
  assert.equal(saved.job(maya.id, due.id)?.last_run_status, "failed");
  saved.requeueInterrupted(40);
  assert.equal(saved.job(maya.id, due.id)?.run_count, 1);
  saved.close();
});

test("restarting retires a delegated request's unfinished children without losing independent requests", () => {
  const { home, store, maya, theo, person } = withAgents();
  const ruby = store.createAgent(person, "Ruby", "mochi", "claude");
  const interrupted = store.addMessage(maya.id, "agent", "Book it", "running", { peerId: theo.id });
  const nested = store.addMessage(theo.id, "agent", "Send the booking", "queued", { peerId: ruby.id, requestId: interrupted.id });
  const separate = store.addMessage(theo.id, "person", "Find my receipt", "done");
  const other = store.addMessage(theo.id, "agent", "Check receipts", "queued", { peerId: ruby.id, requestId: separate.id });
  store.close();
  const saved = openStore(home);
  assert.deepEqual(saved.requeueInterrupted(), [ruby.id]);
  assert.equal(saved.message(theo.id, nested.id)?.status, "failed");
  assert.equal(saved.nextQueued(ruby.id)?.id, other.id);
  assert.equal(saved.requestOf(other.id), separate.id);
  assert.deepEqual(saved.pendingFor(separate.id), [other]);
  saved.close();
});

test("restarting cancels only requests from the interrupted run of a recurring job", () => {
  const { home, store, maya, theo } = withAgents();
  const job = store.addJob(maya.id, { title: "Check", what: "Check.", schedule: { type: "every", minutes: 5 }, enabled: true }, 10);
  const ask = () => store.addMessage(maya.id, "agent", "Check receipts", "queued", { peerId: theo.id, jobId: job.id, requestId: jobRunId(store.job(maya.id, job.id)!) });
  store.jobStarted(job.id, 10);
  const previous = ask();
  store.jobEnded(job.id, null, 20);
  store.jobStarted(job.id, 20);
  const interrupted = ask();
  store.close();
  const saved = openStore(home);
  assert.deepEqual(saved.requeueInterrupted(30), [theo.id]);
  assert.equal(saved.message(maya.id, interrupted.id)?.status, "failed");
  assert.equal(saved.message(maya.id, previous.id)?.status, "queued");
  saved.close();
});

test("Today keeps decisions until answered, failures until read, and completed results separate from chatter", () => {
  const { store, maya, theo } = withAgents();
  const shown = () => store.agentWithLatest(maya.id)!;
  const result = store.addMessage(maya.id, "agent", "Your itinerary", "done");
  const failed = store.addMessage(maya.id, "sidebots", "Interrupted", "failed");
  const ask = store.addMessage(maya.id, "agent", "Allow?", "done", { ask: "waiting" });
  store.addMessage(maya.id, "agent", "Draft", "done", { interim: true, ask: "waiting" });
  store.addMessage(maya.id, "agent", "Ask Theo", "done", { peerId: theo.id });
  store.addMessage(maya.id, "agent", "Working", "done", { interim: true });
  assert.deepEqual(shown().result, result);
  assert.deepEqual(shown().attention, ask);
  store.answerAsk(ask.id, "allowed");
  assert.deepEqual(shown().attention, failed);
  store.markRead(maya.id);
  assert.equal(shown().attention, null);
  const pending = store.addMessage(maya.id, "agent", "Another", "done", { ask: "waiting" });
  store.markRead(maya.id);
  assert.deepEqual(shown().attention, pending);
  store.close();
});

test("Today follows changes to the next scheduled job and failures without loading agent pages", () => {
  const { store, maya } = withAgents();
  const events: (string | undefined)[][] = [];
  store.onChange((event) => {
    if ("agent" in event && !event.deleted) events.push([event.agent.next_job?.title, event.agent.failed_job?.title]);
  });
  const fields = { title: "Later", what: "Report", enabled: true, schedule: { type: "every" as const, minutes: 3 } };
  const later = store.addJob(maya.id, fields, 200);
  const check = store.addJob(maya.id, { ...fields, title: "Now", gmail_query: "is:unread" }, 100);
  store.skipJob(check.id, 300, "Disconnected");
  store.removeJob(maya.id, check.id);
  assert.deepEqual(events, [["Later", undefined], ["Now", undefined], ["Later", "Now"], ["Later", undefined]]);
  store.jobStarted(later.id, 200);
  const summary = store.agentsFor(maya.person_id).find((agent) => agent.id === maya.id)!;
  assert.equal(summary.next_job, null);
  assert.equal(summary.running_job?.id, later.id);
  store.jobEnded(later.id, null, null);
  const finished = store.agentsFor(maya.person_id).find((agent) => agent.id === maya.id)!;
  assert.equal(finished.running_job, null);
  assert.equal(finished.has_jobs, true);
  store.close();
});

test("renaming an agent succeeds even if its instructions file was removed, and legacy Ruby morning briefs migrate to connected wording", () => {
  const { home, store, maya } = withAgents();
  rmSync(join(store.agentHome(maya.id), "CLAUDE.md"), { force: true });
  store.updateAgent(maya, { name: "Mila" });
  assert.equal(store.agent(maya.id)?.name, "Mila");

  const legacyWhat = `Brief Alex on their day. Read today's calendar, the mail that has come since your last brief and needs an answer from them, and what is due in Notion, from whichever of those you have tools for. Lead with the one or two things that most need them today, then the rest in a few short lines. When something in it is work you could do for them, offer it with \`suggest\`. When you have tools for none of them, tell Alex once that saying "connect my calendar" or "connect my Gmail" gives you their day to brief them on, note in your memory that you told them, and stay silent on later runs until you have one.`;
  const customWhat = "Brief Alex only on Notion tasks.";
  const legacyJob = store.addJob(maya.id, { title: "Morning brief", what: legacyWhat, schedule: { type: "daily", time: "08:00" }, enabled: true }, 10);
  const customJob = store.addJob(maya.id, { title: "Custom brief", what: customWhat, schedule: { type: "daily", time: "09:00" }, enabled: true }, 20);
  store.close();

  const old = new DatabaseSync(join(home, "sidebots.sqlite"));
  old.exec("pragma user_version = 31");
  old.close();

  const upgraded = openStore(home);
  assert.match(upgraded.job(maya.id, legacyJob.id)!.what, /from whichever of those are connected\.[\s\S]*When none of them are connected,/);
  assert.equal(upgraded.job(maya.id, customJob.id)!.what, customWhat);
  upgraded.close();
});

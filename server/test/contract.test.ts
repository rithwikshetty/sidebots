import { test } from "node:test";
import assert from "node:assert/strict";
import { askInFull, asksPerson, avatarStateOf, exchanges, isSuggestion, isVoiceNote, mentions, notifies, nextRun, scheduleProblem, scheduleWords, selectionWords, siteOf, type AgentWithLatest, type CustomSchedule, type Message, type Selection } from "../src/contract.ts";

/** A message in Mochi's chat, named by what it says. It is Mochi's reply to the person unless `more` says otherwise. */
const row = (body: string, more: Partial<Message> = {}): Message => ({
  id: body,
  agent_id: "mochi",
  sender: "agent",
  body,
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
  order: 0,
  created_at: 0,
  ...more,
});
const person = (body: string) => row(body, { sender: "person" });
const asks = (body: string, agent = "cog") => row(body, { peer_id: agent });
const answers = (asked: string, body: string) => row(body, { agent_id: "cog", peer_id: "mochi", reply_to: asked });
const said = (messages: Message[]) => exchanges(messages).map((exchange) => exchange.map((message) => message.body));

test("what two agents ask and answer one after another is one exchange, through an update, an ask for the person's OK and a notice", () => {
  assert.deepEqual(
    said([
      person("is my bike sorted?"),
      asks("What did the shop quote?"),
      row("I've asked Cog.", { interim: true }),
      row("Run a command: Look up the quote", { agent_id: "cog", peer_id: "mochi", ask: "allowed" }),
      answers("What did the shop quote?", "They quoted £85."),
      row("Fresh start", { sender: "sidebots" }),
      asks("Can they do Friday?"),
      answers("Can they do Friday?", "Friday works."),
    ]),
    [["What did the shop quote?", "They quoted £85.", "Can they do Friday?", "Friday works."]],
  );
});

test("an exchange ends when the agent gives the person a reply, its own or a job's, and when the person sends a message", () => {
  assert.deepEqual(
    said([
      asks("What did the shop quote?"),
      row("It's sorted: £85."),
      asks("Can they do Friday?"),
      person("and the lights?"),
      asks("Do they fit lights?"),
      row("The fare is $880.", { job_id: "fare" }),
      asks("Is the bike ready?"),
    ]),
    [["What did the shop quote?"], ["Can they do Friday?"], ["Do they fit lights?"], ["Is the bike ready?"]],
  );
});

test("an answer stays with what it answers however late it comes, and each other agent has an exchange of its own", () => {
  assert.deepEqual(
    said([asks("What did the shop quote?"), asks("Is Saturday dry?", "skye"), person("never mind the quote"), asks("Can they do Friday?"), answers("What did the shop quote?", "They quoted £85.")]),
    [["What did the shop quote?", "They quoted £85."], ["Is Saturday dry?"], ["Can they do Friday?"]],
  );
});

test("a suggestion tells nobody and holds no turn of the chat's, and neither does an ask one of the agent's own runs raised", () => {
  const offered = row("Suggestion: Reply to the plumber", { ask: "waiting", interim: true, question: { kind: "work", title: "Suggestion", what: "Reply to the plumber", facts: [], detail: "Draft a yes." } });
  const command = row("Run a command: List", { ask: "waiting", question: { kind: "command", title: "Run a command", what: "List", facts: [], detail: "ls" } });
  assert.deepEqual([isSuggestion(offered), isSuggestion(command), isSuggestion(row("A reply."))], [true, false, false]);
  assert.deepEqual([notifies(offered), notifies(command), notifies(row("A reply."))], [false, true, true]);
  // What the work replies tells the person as any reply does.
  assert.equal(notifies(row("The draft is ready.", { job_id: offered.id, reply_to: offered.id })), true);
  // Only an ask a turn of the chat's waits on holds the chat: not a suggestion, and not an ask the agent's own run raised.
  assert.deepEqual([asksPerson("mochi", [offered]), asksPerson("mochi", [{ ...command, job_id: offered.id }]), asksPerson("mochi", [command]), asksPerson("cog", [command])], [false, false, true, false]);
  // Work the person started has the avatar working, though no turn of the chat's is.
  const agent = { working: false, work: [{ ...offered, ask: "allowed", status: "running" }], unread: 0, latest: null } as unknown as AgentWithLatest;
  assert.deepEqual([avatarStateOf(agent), avatarStateOf({ ...agent, work: [] })], ["working", "resting"]);
});

test("a change of what an agent answers with reads as the parts that changed, and as all of each on another provider", () => {
  const opus: Selection = { provider: "claude", model: "opus", effort: "medium", fast: false };
  const words = (from: Selection, to: Selection) => [selectionWords(from, to).join(" "), selectionWords(to, from).join(" ")];
  assert.deepEqual(selectionWords(opus), ["Claude Opus 5.5", "Medium"]);
  assert.deepEqual(selectionWords({ ...opus, fast: true }), ["Claude Opus 5.5", "Medium", "Fast"]);
  assert.deepEqual(words(opus, { ...opus, model: "sonnet" }), ["Claude Opus 5.5", "Claude Sonnet 5.5"]);
  assert.deepEqual(words(opus, { ...opus, effort: "high" }), ["Medium", "High"]);
  assert.deepEqual(words(opus, { ...opus, fast: true }), ["Standard", "Fast"]);
  // Sonnet has no fast mode, so it answers at its usual speed whatever the agent is set to.
  assert.deepEqual(words({ ...opus, fast: true }, { ...opus, model: "sonnet", fast: true }), ["Claude Opus 5.5 Fast", "Claude Sonnet 5.5 Standard"]);
  assert.deepEqual(words(opus, { provider: "codex", model: "astra", effort: "high", fast: false }), ["Claude Opus 5.5 Medium", "GPT-6.3 Astra High"]);
  assert.deepEqual(words(opus, { provider: "codex", model: "sol", effort: "high", fast: true }), ["Claude Opus 5.5 Medium", "GPT-6.2 Sol High Fast"]);
});

const at = (day: string, time = "09:00") => new Date(`${day}T${time}`).getTime();
const daily: CustomSchedule = { type: "custom", unit: "day", interval: 1, start: "2026-12-24", time: "09:00" };
const monthly: CustomSchedule = { ...daily, unit: "month", on: { day: 24 } };

test("invoices run at 09:00 on the 24th or the nearest weekday from December through April", () => {
  const invoices: CustomSchedule = { ...monthly, weekend: "nearest", until: "2027-04-30" };
  let after = at("2026-12-23");
  assert.equal(scheduleProblem(invoices, after), null);
  assert.equal(scheduleWords(invoices), "Every month on the 24th (nearest weekday if on a weekend) at 09:00 from 2026-12-24 through 2027-04-30");
  for (const day of ["2026-12-24", "2027-01-25", "2027-02-24", "2027-03-24", "2027-04-23"]) {
    assert.equal(nextRun(invoices, after), at(day));
    after = at(day);
  }
  assert.equal(nextRun(invoices, after), null);
});

test("an interval counts local days from the start, and only completed scheduled runs use up the count", () => {
  const days: CustomSchedule = { ...daily, start: "2027-03-12", interval: 3, count: 2 };
  assert.equal(nextRun(days, at("2027-03-12") - 1), at("2027-03-12"));
  assert.equal(nextRun(days, at("2027-03-12"), 1), at("2027-03-15"));
  assert.equal(nextRun(days, at("2027-03-25"), 1), at("2027-03-27"));
  assert.equal(nextRun(days, at("2027-03-25"), 2), null);
  assert.equal(nextRun(days, at("2027-03-25"), 3), null);
  assert.equal(nextRun({ ...daily, until: daily.start }, at(daily.start) - 1), at(daily.start));
  assert.equal(nextRun({ ...daily, until: daily.start }, at(daily.start)), null);
});

test("every other week starts on Monday even when the schedule starts on Thursday", () => {
  const weeks: CustomSchedule = { ...daily, unit: "week", interval: 2, weekdays: [0, 1, 5] };
  assert.equal(scheduleWords(weeks), "Every 2 weeks on Mon, Fri, Sun at 09:00 from 2026-12-24");
  assert.equal(nextRun(weeks, at("2026-12-20")), at("2026-12-25"));
  assert.equal(nextRun(weeks, at("2026-12-25")), at("2026-12-27"));
  assert.equal(nextRun(weeks, at("2026-12-27")), at("2027-01-04"));
  assert.equal(nextRun(weeks, at("2027-01-04")), at("2027-01-08"));
});

test("a daily schedule with a single weekday can wait a full week, but an empty selection cannot run", () => {
  assert.equal(nextRun({ type: "daily", time: "09:00", weekdays: [1] }, at("2027-01-04")), at("2027-01-11"));
  assert.equal(nextRun({ type: "daily", time: "09:00", weekdays: [] }, at("2027-01-04")), null);
});

test("the 31st clamps to the last day of short months without shifting later months", () => {
  const monthEnd: CustomSchedule = { ...monthly, on: { day: 31 } };
  assert.equal(nextRun(monthEnd, at("2027-01-31")), at("2027-02-28"));
  assert.equal(nextRun(monthEnd, at("2027-02-28")), at("2027-03-31"));
  assert.equal(nextRun({ ...monthEnd, interval: 2 }, at("2027-01-01")), at("2027-02-28"));
  const years: CustomSchedule = { ...monthly, unit: "year", start: "2026-02-10", on: { day: 29 }, interval: 2 };
  assert.equal(nextRun(years, at("2026-02-28")), at("2028-02-29"));
  assert.equal(nextRun(years, at("2028-02-29")), at("2030-02-28"));
  assert.match(scheduleWords(years), /Every 2 years in February on the 29th/);
});

test("ordinal dates count the requested day, weekday or day of the week within the month", () => {
  const after = at("2026-12-31");
  assert.equal(nextRun({ ...monthly, on: { ordinal: 2, weekday: "day" } }, after), at("2027-01-02"));
  assert.equal(nextRun({ ...monthly, on: { ordinal: 2, weekday: "weekday" } }, after), at("2027-01-04"));
  assert.equal(nextRun({ ...monthly, on: { ordinal: 4, weekday: 0 } }, after), at("2027-01-24"));
  assert.equal(nextRun({ ...monthly, on: { ordinal: -1, weekday: 1 } }, after), at("2027-01-25"));
  assert.equal(nextRun({ ...monthly, on: { ordinal: -1, weekday: "weekday" } }, after), at("2027-01-29"));
});

test("weekend moves can cross a month boundary and the actual run date must be in range", () => {
  const last: CustomSchedule = { ...monthly, on: { ordinal: -1, weekday: "day" }, weekend: "next" };
  assert.equal(nextRun(last, at("2027-02-01", "08:59")), at("2027-02-01"));
  assert.equal(nextRun({ ...last, until: "2027-01-31" }, at("2027-01-01")), null);
  const first: CustomSchedule = { ...monthly, on: { day: 1 }, weekend: "previous", until: "2027-04-30" };
  assert.equal(nextRun(first, at("2027-04-01")), at("2027-04-30"));
  assert.equal(nextRun({ ...first, start: "2027-05-01", until: undefined }, at("2027-04-01")), at("2027-06-01"));
  assert.equal(nextRun({ ...monthly, weekend: "previous" }, at("2027-01-01")), at("2027-01-22"));
  assert.equal(nextRun({ ...monthly, weekend: "next" }, at("2027-04-01")), at("2027-04-26"));
});

test("bad dates, intervals and incompatible calendar rules fail validation and cannot run", () => {
  for (const changes of [
    { unit: "hour" }, { interval: 0 }, { interval: 1.5 }, { start: "2027-02-29" }, { start: "2027-1-02" },
    { time: "24:00" }, { time: "9:00" }, { until: "2026-12-23" }, { until: "2027-04-31" }, { count: 0 }, { count: 1.5 }, { count: 2, until: "2027-04-30" },
    { weekdays: [1] }, { unit: "week" }, { unit: "week", weekdays: [] }, { unit: "week", weekdays: [7] },
    { unit: "month" }, { unit: "year" }, { on: { day: 1 } }, { weekend: "next" },
    { unit: "month", on: { day: 0 } }, { unit: "month", on: { day: 32 } }, { unit: "month", on: { day: 1, ordinal: 2, weekday: 3 } },
    { unit: "year", on: { ordinal: 5, weekday: 3 } }, { unit: "year", on: { ordinal: 3, weekday: 7 } },
    { unit: "month", on: { day: 1 }, weekend: "skip" }, { unit: "month", on: { ordinal: -1, weekday: 0 }, weekend: "next" },
    { unit: "month", on: { ordinal: 1, weekday: "weekday" }, weekend: "previous" },
  ]) {
    const invalid = { ...daily, ...changes } as CustomSchedule;
    assert.ok(scheduleProblem(invalid, 0), JSON.stringify(changes));
    assert.equal(nextRun(invalid, 0), null, JSON.stringify(changes));
  }
});

test("a notification can answer an ask only when it shows all that Allow lets happen", () => {
  const command = { kind: "command", title: "Run a command", what: "List the invoices", facts: [["In", "~/Documents"]], detail: "ls ~/Documents/invoices" } as const;
  const shown = (question: object, ask: Message["ask"] = "waiting", room = 600) => askInFull(row("", { ask, question: { ...command, facts: [], ...question } as Message["question"] }), room);
  assert.equal(shown({ facts: [["In", "/srv"]], why: "Codex can't read there." }), "Run a command: List the invoices\nIn: /srv\nls ~/Documents/invoices\nCodex can't read there.");
  // A fact the thing itself already says isn't said twice.
  assert.equal(shown({ facts: command.facts }), "Run a command: List the invoices\nls ~/Documents/invoices");
  assert.equal(shown({ detail: "x".repeat(600) }), null);
  assert.equal(shown({ detail: `ls${"\n".repeat(20)}rm -rf ~` }), null);
  for (const hidden of ["\u202e", "\u200b", "\u0007", "\r", "\u2028"]) assert.equal(shown({ detail: `ls ${hidden} ~` }), null);
  assert.equal(shown({ detail: " " }), null);
  for (const kind of ["connection", "choice", "secret", "work"]) assert.equal(shown({ kind }), null);
  for (const ask of ["allowed", "refused", "unanswered", null] as const) assert.equal(shown({}, ask), null);
});

test("an @ names an agent anywhere in a message, and leads it when nothing but other names comes before", () => {
  const names = ["Cog", "Cog Two", "Ruby"];
  assert.deepEqual(mentions("@cog sum these", names), [{ name: "Cog", leads: true }]);
  assert.deepEqual(mentions("@Cog Two, and @ruby: sum these", names), [{ name: "Cog Two", leads: true }, { name: "Ruby", leads: true }]);
  assert.deepEqual(mentions("Ask @Cog and then @Ruby", names), [{ name: "Cog", leads: false }, { name: "Ruby", leads: false }]);
  assert.deepEqual(mentions("@Cog tell @Ruby", names), [{ name: "Cog", leads: true }, { name: "Ruby", leads: false }]);
  for (const text of ["mail me@cog.com", "@Cogs", "@Bea hello", "@ Cog", "Cog, sum these"]) assert.deepEqual(mentions(text, names), [], text);
});

test("a site is its host, the same with and without www, and only for a web page", () => {
  assert.equal(siteOf("https://www.example.com/a?b=1"), "example.com");
  assert.equal(siteOf("http://shop.example.com:8443/"), "shop.example.com:8443");
  for (const address of ["file:///etc/hosts", "javascript:alert(1)", "example.com", ""]) assert.equal(siteOf(address), undefined, address);
});

test("a voice note is told by the name the apps give one", () => {
  assert.ok(isVoiceNote("attachments/0a1b2c3d-Voice-note.m4a"));
  assert.ok(isVoiceNote("Voice-note.m4a"));
  assert.ok(!isVoiceNote("attachments/0a1b2c3d-Song.m4a"));
});

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTRACT_HEADER, CONTRACT_VERSION, KEEPALIVE_MS, PAGE, RUN, type AgentWithLatest, type Connected, type Message, type StreamEvent, type Usage } from "../../server/src/contract.ts";
import { openStore } from "../../server/src/store.ts";
import { ApiError } from "../api.ts";
import { createStore } from "../store.ts";

const agent = (id: string, more: Partial<AgentWithLatest> = {}): AgentWithLatest => ({
  id,
  person_id: "me",
  name: id,
  avatar_id: "mochi",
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
  ...more,
});

/** A message in Mochi's chat, named by what it says, unless `more` says otherwise. */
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

/** Messages of Mochi's chat in the order they came, named `m` and their place in it. A page of the chat is fifty of them. */
const said = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => row(`m${from + index}`, { order: from + index, created_at: from + index }));

const gmail: Connected = { connection: "gmail", name: "Gmail", allows: "Read and send your mail", logo: { path: "", color: null }, kind: "oauth", account: null, accounts: [] };

type Call = { method: string; path: string; body: unknown };

// What closes each stream a test made, as the signal a stream is opened with closes it.
const closes = new WeakMap<Response, () => void>();

/** An event stream the test speaks through, as a computer on `version` of the contract answers with it. */
function stream(version = CONTRACT_VERSION) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const body = new ReadableStream<Uint8Array>({ start: (given) => void (controller = given) });
  const write = (text: string) => controller.enqueue(new TextEncoder().encode(text));
  const response = new Response(body, { status: 200, headers: { [CONTRACT_HEADER]: String(version) } });
  closes.set(response, () => {
    if (!closed) controller.error(new Error("The app stopped listening."));
    closed = true;
  });
  return {
    response,
    write,
    say: (event: StreamEvent) => write(`data: ${JSON.stringify(event)}\n\n`),
    end: () => {
      closed = true;
      controller.close();
    },
    /** Whether the app closed the stream, or the computer ended it. */
    closed: () => closed,
  };
}

/** What a computer's own store answers when asked for an agent's chat: its newest page, the page before a message, or the run from one message to another. */
const chatOf =
  (computer: ReturnType<typeof openStore>, agentId: string) =>
  ({ path }: Call) => {
    const query = new URL(path, "http://computer").searchParams;
    return computer.messages(agentId, { before: query.get("before") ?? undefined, through: query.get("through") ?? undefined });
  };

/** Lets what the store has started run as far as it can without a timer. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * A store with a made-up computer behind it. `answers` are the computer's, by
 * method and path, or by method and path with `?` for a path with any query,
 * and a call it has none for is refused as not found.
 * `streams` are what it answers the event stream with, one for each time the
 * stream is opened. `saved` is the copy a store before this one left.
 * `heard.changed` calls a listener each time the store changes, as a screen
 * showing what the test last read of the store is called, until the function
 * it returns is called, as when the screen closes.
 */
function app(t: TestContext, saved: object = {}, disk?: Record<string, string>) {
  if (!disk) t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const calls: Call[] = [];
  const answers: Record<string, (call: Call) => unknown> = {
    "GET /avatars": () => [],
    "GET /connections": () => [],
    "GET /models": () => ({}),
  };
  const streams: (() => Promise<Response> | Response)[] = [];
  const opened: AbortSignal[] = [];
  const kept: Record<string, string> = disk ?? { "cache-11": JSON.stringify(saved) };
  const heard = { front: (_dropped = false) => {}, refused: 0, signIn: null as string | null | Promise<string | null>, cancelled: 0, changed: (_listener: () => void) => () => {} };
  const store = createStore<string>({
    async request<T>(path: string, init: { method?: string; body?: unknown } = {}) {
      const call = { method: init.method ?? "GET", path, body: init.body };
      calls.push(call);
      const answer = answers[`${call.method} ${path}`] ?? answers[`${call.method} ${path.replace(/\?.*/, "")}?`];
      if (!answer) throw new ApiError("Not found.", 404);
      return answer(call) as T;
    },
    async events(signal) {
      opened.push(signal);
      const next = streams.shift();
      if (!next) throw new Error("no answer");
      const response = await next();
      signal.addEventListener("abort", () => closes.get(response)?.());
      return response;
    },
    storage: { getItem: (key) => kept[key] ?? null, setItem: (key, value) => void (kept[key] = value) },
    onFront(listener) {
      heard.front = (dropped = false) => listener(dropped);
      return () => void (heard.front = () => {});
    },
    newSendId: () => crypto.randomUUID(),
    attach: (form, file) => form.append("files", file),
    signIn: async () => heard.signIn,
    cancelSignIn: () => void heard.cancelled++,
    onRefused: () => void heard.refused++,
    useSyncExternalStore: (subscribe, snapshot) => {
      heard.changed = subscribe;
      return snapshot();
    },
  });
  /** What the store has saved, once the wait before a save has passed. */
  const savedNow = () => {
    t.mock.timers.tick(300);
    return JSON.parse(kept["cache-11"]);
  };
  const asked = () => calls.map((call) => `${call.method} ${call.path}`);
  return { store, calls, asked, answers, streams, opened, heard, savedNow, restart: () => app(t, {}, kept), tick: (ms: number) => t.mock.timers.tick(ms) };
}

test("a store starts from the copy the app saved, and saves what it learns under the same key without what is only true for now", async (t) => {
  const { store, answers, savedNow } = app(t, { agents: [agent("mochi")], messages: { mochi: [row("hello")] } });
  assert.deepEqual(store.useAgents(), [agent("mochi")]);
  assert.deepEqual(store.useMessages("mochi"), [row("hello")]);
  assert.equal(store.useUsage(), null);
  assert.equal(store.useOnline(), true);

  answers["GET /usage"] = () => ({ used: [], days: [], accounts: [] });
  await store.loadUsage();
  assert.deepEqual(savedNow(), {
    agents: [agent("mochi")],
    messages: { mochi: [row("hello")] },
    caughtUp: {},
    avatars: [],
    about: {},
    usage: { used: [], days: [], accounts: [] },
    catalogs: {},
    connections: null,
    facts: null,
    commitments: null,
    pinned: {},
    pending: {},
  });
});

test("catalogs refresh separately from usage and a late answer cannot follow an unpair", async (t) => {
  const { store, answers, savedNow } = app(t);
  const catalogs = { claude: { models: { nova: "Nova" }, model: "nova", fast: ["nova"] } };
  answers["GET /usage"] = () => ({ used: [], days: [], accounts: [] });
  answers["GET /models"] = () => catalogs;
  await store.loadUsage();
  await settle();
  assert.deepEqual(savedNow().catalogs, catalogs);
  const late = Promise.withResolvers<object>();
  answers["GET /models"] = () => late.promise;
  await store.loadUsage();
  assert.deepEqual(store.useCatalogs(), catalogs);
  store.clear();
  late.resolve(catalogs);
  await settle();
  assert.deepEqual(store.useCatalogs(), {});
});

test("the event stream brings an agent to the top with its message, which lands only in a chat the app has opened", async (t) => {
  const { store, answers, streams } = app(t, { messages: { mochi: [row("hello")] } });
  answers["GET /agents"] = () => [agent("mochi"), agent("cog")];
  answers["GET /agents/mochi/messages"] = () => [row("hello")];
  const events = stream();
  streams.push(() => events.response);
  const told: string[][] = [];
  store.onAgents((agents) => told.push(agents.map((each) => each.id)));
  store.startSync();
  await settle();
  assert.deepEqual(told, [["mochi", "cog"]]);

  events.say({ message: row("hi", { agent_id: "cog" }), agent: agent("cog", { unread: 1, chat_changes: 1 }) });
  // An event the connection brings in two pieces is read once it is whole.
  const working = `data: ${JSON.stringify({ message: row("on it", { status: "running" }), agent: agent("mochi", { working: true, chat_changes: 1 }) })}\n\n`;
  events.write(working.slice(0, 40));
  await settle();
  assert.deepEqual(store.useAgents().map((each) => each.id), ["cog", "mochi"]);
  assert.equal(store.useAgent("cog")?.unread, 1);
  assert.deepEqual(store.useMessages("cog"), []);

  events.write(working.slice(40));
  await settle();
  assert.deepEqual(store.useAgents().map((each) => each.id), ["mochi", "cog"]);
  assert.deepEqual(store.useMessages("mochi"), [row("hello"), row("on it", { status: "running" })]);

  // A message the app has is replaced by the stream's newer copy of it.
  events.say({ message: row("on it"), agent: agent("mochi", { chat_changes: 2 }) });
  await settle();
  assert.deepEqual(store.useMessages("mochi"), [row("hello"), row("on it")]);
  assert.deepEqual(told.slice(1), [["cog", "mochi"], ["mochi", "cog"], ["mochi", "cog"]]);

  events.say({ deleted: "mochi" });
  await settle();
  assert.deepEqual(store.useAgents().map((each) => each.id), ["cog"]);
  assert.deepEqual(store.useMessages("mochi"), []);
  store.stopSync();
});

test("an agent the app has that the stream brings with no message keeps its place, and a new one goes to the top", async (t) => {
  const { store, answers, streams } = app(t);
  answers["GET /agents"] = () => [agent("mochi"), agent("cog"), agent("pip")];
  const events = stream();
  streams.push(() => events.response);
  const told: (string | undefined)[] = [];
  store.onAgents((agents) => told.push(agents.find((each) => each.id === "cog")?.name));
  store.startSync();
  await settle();

  // Another device renames and mutes Cog.
  events.say({ message: null, agent: agent("cog", { name: "Cogsworth", muted: true }) });
  await settle();
  assert.deepEqual(store.useAgents().map((each) => each.id), ["mochi", "cog", "pip"]);
  assert.deepEqual(store.useAgent("cog"), agent("cog", { name: "Cogsworth", muted: true }));
  assert.deepEqual(told, ["cog", "Cogsworth"]);

  events.say({ message: null, agent: agent("ember") });
  await settle();
  assert.deepEqual(store.useAgents().map((each) => each.id), ["ember", "mochi", "cog", "pip"]);
  store.stopSync();
});

test("a provider's plan from the stream takes its place in the usage the app has, and an event the app doesn't know is passed over", async (t) => {
  const { store, answers, streams, tick } = app(t);
  answers["GET /agents"] = () => [agent("mochi")];
  const events = stream();
  streams.push(() => events.response);
  const told: number[] = [];
  store.onAgents((agents) => told.push(agents.length));
  store.startSync();
  await settle();
  events.say({ connections: [gmail] });
  await settle();
  assert.deepEqual(store.useConnections(), [gmail]);
  const weekly = { name: "Weekly limit", used: 0.4, resets_at: 100, at: 1 };

  // An app that hasn't fetched usage has none to change.
  events.say({ plan: { provider: "claude", apiKey: false, limits: [weekly] } });
  await settle();
  assert.equal(store.useUsage(), null);

  // A plan the stream brings while usage is on its way is newer than what the computer answers with.
  const codex = { provider: "codex" as const, apiKey: false, limits: [] };
  let answer!: (usage: Usage) => void;
  answers["GET /usage"] = () => new Promise((resolve) => (answer = resolve));
  const loading = store.loadUsage();
  await settle();
  events.say({ plan: { provider: "claude", apiKey: false, limits: [weekly] } });
  await settle();
  answer({ used: [], days: [], accounts: [{ provider: "claude", apiKey: false, limits: [] }, codex] });
  await loading;
  assert.deepEqual(store.useUsage()?.accounts, [{ provider: "claude", apiKey: false, limits: [weekly] }, codex]);

  events.say({ plan: { provider: "codex", apiKey: true, limits: [] } });
  await settle();
  assert.deepEqual(store.useUsage()?.accounts, [{ provider: "claude", apiKey: false, limits: [weekly] }, { provider: "codex", apiKey: true, limits: [] }]);

  // A plan that waits for a fetch may name a limit that resets meanwhile, which is left out, as the computer leaves it out.
  const reset = { name: "5-hour limit", used: 1, resets_at: 4, at: 1 };
  const refetched = store.loadUsage();
  await settle();
  events.say({ plan: { provider: "claude", apiKey: false, limits: [reset, weekly] } });
  await settle();
  tick(5);
  answer({ used: [], days: [], accounts: [{ provider: "claude", apiKey: false, limits: [weekly] }, codex] });
  await refetched;
  assert.deepEqual(store.useUsage()?.accounts[0], { provider: "claude", apiKey: false, limits: [weekly] });
  // So is one in a plan that comes late.
  events.say({ plan: { provider: "claude", apiKey: false, limits: [reset, weekly] } });
  await settle();
  assert.deepEqual(store.useUsage()?.accounts[0], { provider: "claude", apiKey: false, limits: [weekly] });

  // What a newer computer might send, which this app reads nothing of, and the stream goes on.
  events.write(`event: news\ndata: ${JSON.stringify({ news: "something new" })}\n\n`);
  events.say({ message: null, agent: agent("mochi", { name: "Mochi" }) });
  await settle();
  assert.equal(store.useAgent("mochi")?.name, "Mochi");
  assert.equal(events.closed(), false);
  assert.deepEqual(told, [1, 1]);
  store.stopSync();
});

test("a chat is held from the moment it is opened, an empty one too, so a message the stream brings lands in it", async (t) => {
  const { store, answers, streams, savedNow } = app(t);
  answers["GET /agents"] = () => [agent("mochi"), agent("cog")];
  answers["GET /agents/mochi/messages"] = () => [];
  const events = stream();
  streams.push(() => events.response);
  store.startSync();
  await settle();

  await store.loadMessages("mochi");
  assert.deepEqual(savedNow().messages, { mochi: [] });
  events.say({ message: row("hello"), agent: agent("mochi", { unread: 1, chat_changes: 1 }) });
  await settle();
  assert.deepEqual(store.useMessages("mochi"), [row("hello")]);

  // A chat whose page can't be fetched is held all the same.
  await assert.rejects(store.loadMessages("cog"), { status: 404 });
  events.say({ message: row("hi", { agent_id: "cog" }), agent: agent("cog", { unread: 1, chat_changes: 1 }) });
  await settle();
  assert.deepEqual(store.useMessages("cog"), [row("hi", { agent_id: "cog" })]);
  store.stopSync();
});

test("a message that reaches a chat while its newest page is fetched goes after the page", async (t) => {
  const { store, answers, streams, asked } = app(t, { messages: { cog: [row("one", { agent_id: "cog" }), row("two", { agent_id: "cog" })] } });
  answers["GET /agents"] = () => [agent("mochi"), agent("cog")];
  answers["GET /agents/cog/messages"] = () => [row("one", { agent_id: "cog" }), row("two", { agent_id: "cog" })];
  const events = stream();
  streams.push(() => events.response);
  store.startSync();
  await settle();

  // The computer makes each page before the message the stream then brings, and the page reaches the app after it.
  let fetched!: (page: Message[]) => void;
  answers["GET /agents/mochi/messages"] = () => new Promise<Message[]>((resolve) => (fetched = resolve));
  const opening = store.loadMessages("mochi");
  events.say({ message: row("three"), agent: agent("mochi", { unread: 1, chat_changes: 1 }) });
  await settle();
  assert.deepEqual(store.useMessages("mochi"), [row("three")]);
  fetched([row("one"), row("two")]);
  await opening;
  assert.deepEqual(store.useMessages("mochi").map((message) => message.id), ["one", "two", "three"]);

  // The page may be older than what the stream brought ahead of it, so the chat is fetched again when it is next opened. A page that holds the message takes its place, and a message the person sends meanwhile is kept as the stream's is.
  answers["POST /agents/mochi/messages"] = () => row("four", { sender: "person", status: "queued" });
  const again = store.loadMessages("mochi");
  store.updateDraft("mochi", { text: "four" });
  await store.send("mochi");
  fetched([row("one"), row("two"), row("three")]);
  await again;
  assert.deepEqual(store.useMessages("mochi").map((message) => message.id), ["one", "two", "three", "four"]);
  assert.equal(asked().filter((call) => call === "GET /agents/mochi/messages").length, 2);

  // A chat that has moved on by more than a page lets go of what the app had before, and of nothing that came since.
  store.stopSync();
  answers["GET /agents/cog/messages"] = () => new Promise<Message[]>((resolve) => (fetched = resolve));
  answers["POST /agents/cog/messages"] = () => row("ten", { agent_id: "cog", sender: "person", status: "queued" });
  const moved = store.loadMessages("cog");
  store.updateDraft("cog", { text: "ten" });
  await store.send("cog");
  fetched([row("eight", { agent_id: "cog" }), row("nine", { agent_id: "cog" })]);
  await moved;
  assert.deepEqual(store.useMessages("cog").map((message) => message.id), ["eight", "nine", "ten"]);
});

test("catching up with the computer lets go of what the app kept of agents that are gone", async (t) => {
  const { store, answers, streams, savedNow } = app(t, {
    agents: [agent("mochi"), agent("cog")],
    messages: { mochi: [row("hello")], cog: [row("hi", { agent_id: "cog" })] },
    about: { cog: { instructions: "", memories: [], jobs: [], work: [] } },
    pending: { cog: { muted: true } },
  });
  answers["GET /agents"] = () => [agent("mochi")];
  answers["GET /agents/mochi/messages"] = () => [row("hello")];
  streams.push(() => stream().response);
  store.startSync();
  await settle();
  const { agents, messages, about, pending } = savedNow();
  assert.deepEqual([agents.length, Object.keys(messages), about, pending], [1, ["mochi"], {}, {}]);
  store.stopSync();
});

test("a full newest page joins onto the messages the app has when they run up to it and stands alone when the chat has moved on by more, and a page short of a full one is the whole chat", async (t) => {
  const { store, answers, heard, asked } = app(t, { messages: { mochi: [...said(0, 49), row("m49", { order: 49, created_at: 49, status: "running" })] } });
  const ids = () => store.useMessages("mochi").map((message) => message.id);
  // The chat is on screen, where it keeps what it had from before a page, and fetches it again with the page.
  store.useMessages("mochi");
  heard.changed(() => {});
  answers["GET /agents/mochi/messages"] = () => said(10, 60);
  answers["GET /agents/mochi/messages?before=m10&through=m0"] = () => said(0, 11);
  await store.loadMessages("mochi");
  assert.deepEqual(ids(), said(0, 60).map((message) => message.id));
  assert.equal(store.useMessages("mochi")[49].status, "done");
  assert.deepEqual(asked(), ["GET /agents/mochi/messages", "GET /agents/mochi/messages?before=m10&through=m0"]);

  // When the first of them has gone too, the computer has no run from it, and the chat lets go of what it held before the page.
  answers["GET /agents/mochi/messages"] = () => said(20, 70);
  answers["GET /agents/mochi/messages?before=m20&through=m0"] = () => [];
  await store.loadMessages("mochi");
  assert.deepEqual(ids(), said(20, 70).map((message) => message.id));

  answers["GET /agents/mochi/messages"] = () => said(200, 250);
  await store.loadMessages("mochi");
  assert.deepEqual(ids(), said(200, 250).map((message) => message.id));

  // What the chat has that a short page hasn't is gone from the computer, as what a deleted agent said in it, wherever in the chat it was.
  answers["GET /agents/mochi/messages"] = () => [row("m210"), row("m249")];
  await store.loadMessages("mochi");
  assert.deepEqual(ids(), ["m210", "m249"]);
  answers["GET /agents/mochi/messages"] = () => [];
  await store.loadMessages("mochi");
  assert.deepEqual(ids(), []);
});

test("a chat on screen that changed while the stream was down gets what it holds from before its newest page again, and one that isn't on screen gets its newest page alone", async (t) => {
  const { store, answers, streams, heard, asked, tick } = app(t);
  // The computer's own store answers. Mochi's chat is 300 messages long. One of them is what Cog said to Mochi, and one is a message of the person's whose turn failed.
  const computer = openStore(mkdtempSync(join(tmpdir(), "sidebots-client-")));
  const person = computer.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  const [mochi, cog, pip] = ["Mochi", "Cog", "Pip"].map((name) => computer.createAgent(person, name, "mochi", "claude"));
  const chat = Array.from({ length: 300 }, (_, index) => {
    t.mock.timers.tick(1);
    if (index === 170) return computer.addMessage(cog.id, "agent", "Looks fine.", "done", { peerId: mochi.id });
    return computer.addMessage(mochi.id, index % 2 ? "agent" : "person", `message ${index}`, index === 180 ? "failed" : "done");
  });
  const hers = Array.from({ length: 60 }, (_, index) => computer.addMessage(pip.id, "agent", `hello ${index}`, "done"));
  answers["GET /agents"] = () => computer.agentsFor(person.id);
  for (const { id } of [mochi, pip]) answers[`GET /agents/${id}/messages?`] = chatOf(computer, id);
  const [first, second] = [stream(), stream()];
  streams.push(() => first.response, () => second.response);
  store.startSync();
  await settle();

  // Mochi's chat is on screen and paged back by two pages, so it holds 150 messages. Pip's was opened and left.
  store.useMessages(mochi.id);
  heard.changed(() => {});
  await store.loadMessages(mochi.id);
  await store.loadOlder(mochi.id);
  await store.loadOlder(mochi.id);
  await store.loadMessages(pip.id);
  const held = () => store.useMessages(mochi.id).map((message) => chat.findIndex((each) => each.id === message.id));
  assert.deepEqual(held(), Array.from({ length: 150 }, (_, index) => 150 + index));

  // The stream drops. While it is down the failed message is sent again from another device, Cog is deleted, which takes what it said out of Mochi's chat, and Pip says five things more, so its newest page joins onto messages the app has.
  first.end();
  await settle();
  computer.setStatus(chat[180].id, "queued");
  computer.deleteAgent(cog);
  hers.push(...Array.from({ length: 5 }, (_, index) => computer.addMessage(pip.id, "agent", `hello ${60 + index}`, "done")));
  const before = asked().length;
  tick(1000);
  await settle();

  // Both changes were to messages from before Mochi's newest page, which the page alone wouldn't bring.
  assert.deepEqual(held(), Array.from({ length: 150 }, (_, index) => 150 + index).filter((index) => index !== 170));
  assert.equal(store.useMessages(mochi.id).find((message) => message.id === chat[180].id)?.status, "queued");
  assert.deepEqual(store.useMessages(pip.id).map((message) => message.id), hers.slice(-PAGE).map((message) => message.id));
  assert.deepEqual(
    asked().slice(before).filter((call) => call.includes("/messages")).sort(),
    [`GET /agents/${mochi.id}/messages`, `GET /agents/${mochi.id}/messages?before=${chat[250].id}&through=${chat[150].id}`, `GET /agents/${pip.id}/messages`].sort(),
  );
  store.stopSync();
});

test("a newest page that reaches back past a chat's hole fills it, and what the chat held before the page is fetched again as one run", async (t) => {
  const { store, answers, streams, heard, asked, tick } = app(t);
  // Mochi's chat is 400 messages long, and 90 of its last 100 are what Cog said to Mochi.
  const computer = openStore(mkdtempSync(join(tmpdir(), "sidebots-client-")));
  const person = computer.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  const [mochi, cog] = ["Mochi", "Cog"].map((name) => computer.createAgent(person, name, "mochi", "claude"));
  const chat = Array.from({ length: 400 }, (_, index) => {
    t.mock.timers.tick(1);
    return index >= 300 && index < 390 ? computer.addMessage(cog.id, "agent", `from Cog ${index}`, "done", { peerId: mochi.id }) : computer.addMessage(mochi.id, "agent", `message ${index}`, "done");
  });
  const id = mochi.id;
  answers["GET /agents"] = () => computer.agentsFor(person.id);
  answers[`GET /agents/${id}/messages?`] = chatOf(computer, id);
  const [first, second] = [stream(), stream()];
  streams.push(() => first.response, () => second.response);
  store.startSync();
  await settle();
  const held = () => store.useMessages(id).map((message) => chat.findIndex((each) => each.id === message.id));
  const run = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => from + index);

  // Opened at message 100, the chat holds a stretch from it with a hole after it, and its newest page.
  store.useMessages(id);
  heard.changed(() => {});
  await store.loadMessages(id);
  await store.loadOlder(id, chat[100].id);
  assert.deepEqual(held(), [...run(100, 100 + RUN), ...run(350, 400)]);
  assert.equal(store.useHole(id), chat[99 + RUN].id);

  // While the stream is down Cog is deleted, and what it said goes from Mochi's chat. The chat's newest fifty now begin inside the stretch.
  first.end();
  await settle();
  computer.deleteAgent(cog);
  const before = asked().length;
  tick(1000);
  await settle();
  assert.deepEqual(held(), [...run(100, 300), ...run(390, 400)]);
  assert.equal(store.useHole(id), undefined);
  assert.deepEqual(asked().slice(before).filter((call) => call.includes("/messages")), [`GET /agents/${id}/messages`, `GET /agents/${id}/messages?before=${chat[260].id}&through=${chat[100].id}`]);
  store.stopSync();
});

test("what a chat holds from before a page is dropped with the page when another page of the chat was asked for after it", async (t) => {
  const { store, answers, asked, heard } = app(t, { messages: { mochi: said(0, 50) } });
  store.useMessages("mochi");
  heard.changed(() => {});
  const third = (status: Message["status"]) => [...said(0, 3), row("m3", { order: 3, created_at: 3, status }), ...said(4, 20)];
  const runs: Record<string, { came: (run: Message[]) => void; failed: (failure: Error) => void }> = {};
  const pending = (path: string) => (answers[`GET /agents/mochi/messages?${path}`] = () => new Promise<Message[]>((came, failed) => (runs[path] = { came, failed })));
  const fetch = (from: number, thirtieth: Message["status"] = "done") => {
    answers["GET /agents/mochi/messages"] = () => said(from, from + PAGE).map((message) => (message.id === "m30" ? { ...message, status: thirtieth } : message));
    pending(`before=m${from}&through=m0`);
    return store.loadMessages("mochi");
  };

  // The chat is fetched, and asks again for what it holds from before the page. While that is on its way the chat is fetched once more, and the later fetch's messages come first. Then come the earlier one's, whose page was made while the thirtieth message was still being read.
  const earlier = fetch(10, "running");
  await settle();
  const later = fetch(11);
  await settle();
  runs["before=m11&through=m0"].came(third("failed").slice(0, 12));
  await later;
  runs["before=m10&through=m0"].came(third("done").slice(0, 11));
  await earlier;
  assert.deepEqual(store.useMessages("mochi").map((message) => message.id), said(0, 61).map((message) => message.id));
  assert.deepEqual([store.useMessages("mochi")[3].status, store.useMessages("mochi")[30].status], ["failed", "done"]);

  // An earlier fetch whose messages can't be had ends as the later one did.
  const failing = fetch(12);
  await settle();
  const coming = fetch(13);
  await settle();
  runs["before=m13&through=m0"].came(third("failed").slice(0, 14));
  runs["before=m12&through=m0"].failed(new ApiError("Sidebots couldn't be reached.", 0));
  await Promise.all([failing, coming]);
  assert.equal(store.useMessages("mochi").at(-1)?.id, "m62");

  // A page that comes once a later one was asked for asks for nothing from before it.
  let page = (_messages: Message[]) => {};
  answers["GET /agents/mochi/messages"] = () => new Promise<Message[]>((came) => (page = came));
  const superseded = store.loadMessages("mochi");
  await settle();
  const latest = fetch(15);
  await settle();
  page(said(14, 14 + PAGE));
  runs["before=m15&through=m0"].came(third("failed").slice(0, 16));
  await Promise.all([superseded, latest]);
  assert.deepEqual(asked().filter((call) => call.includes("before=m14")), []);
  assert.equal(store.useMessages("mochi").at(-1)?.id, "m64");
});

test("an ask never goes back to waiting", async (t) => {
  const { store, answers } = app(t, { messages: { mochi: [row("May I send it?", { ask: "allowed" }), row("May I pay?", { ask: "waiting" })] } });
  answers["GET /agents/mochi/messages"] = () => [row("May I send it?", { ask: "waiting" }), row("May I pay?", { ask: "unanswered" })];
  await store.loadMessages("mochi");
  assert.deepEqual(store.useMessages("mochi").map((message) => message.ask), ["allowed", "unanswered"]);
});

test("an older page goes before the messages the app has, until the chat's beginning", async (t) => {
  const { store, answers, asked } = app(t, { messages: { mochi: [row("three"), row("four")] } });
  answers["GET /agents/mochi/messages?before=three"] = () => [row("one"), row("two")];
  answers["GET /agents/mochi/messages?before=one"] = () => [];
  assert.equal(await store.loadOlder("mochi"), true);
  assert.deepEqual(store.useMessages("mochi").map((message) => message.id), ["one", "two", "three", "four"]);
  assert.equal(await store.loadOlder("mochi"), false);
  assert.equal(store.useMessages("mochi").length, 4);

  // A chat the app has nothing of has nothing to page back from.
  assert.equal(await store.loadOlder("cog"), false);
  assert.equal(asked().length, 2);
});

test("an older page asked for twice at once is fetched once, and both askers get it", async (t) => {
  const { store, answers, asked, heard } = app(t, { messages: { mochi: [row("three"), row("four")] } });
  const older: ((page: Message[]) => void)[] = [];
  answers["GET /agents/mochi/messages?before=three"] = () => new Promise<Message[]>((resolve) => older.push(resolve));
  answers["GET /agents/mochi/messages?before=one"] = () => [];
  // A screen looking for a message from further back asks for the next page as soon as it sees one come.
  let next: Promise<boolean> | undefined;
  store.useMessages("mochi");
  heard.changed(() => (next ??= store.loadOlder("mochi")));
  const both = [store.loadOlder("mochi"), store.loadOlder("mochi")];
  older.forEach((answer) => answer([row("one"), row("two")]));
  assert.deepEqual(await Promise.all(both), [true, true]);
  assert.deepEqual(store.useMessages("mochi").map((message) => message.id), ["one", "two", "three", "four"]);
  assert.equal(await next, false);
  assert.deepEqual(asked(), ["GET /agents/mochi/messages?before=three", "GET /agents/mochi/messages?before=one"]);
});

test("an older page is dropped when the chat was replaced while it was fetched", async (t) => {
  const { store, answers, asked } = app(t, { messages: { mochi: [row("three"), row("four")] } });
  let older!: (page: Message[]) => void;
  answers["GET /agents/mochi/messages?before=three"] = () => new Promise<Message[]>((resolve) => (older = resolve));
  answers["GET /agents/mochi/messages"] = () => [row("eight"), row("nine")];
  const loading = store.loadOlder("mochi");
  await store.loadMessages("mochi");
  // Whoever pages back from the chat as it now is fetches the page before its new oldest message, not the one on its way.
  answers["GET /agents/mochi/messages?before=eight"] = () => [row("seven")];
  const next = store.loadOlder("mochi");
  assert.equal(asked().at(-1), "GET /agents/mochi/messages?before=eight");
  older([row("one"), row("two")]);
  assert.deepEqual(await Promise.all([loading, next]), [true, true]);
  assert.deepEqual(store.useMessages("mochi").map((message) => message.id), ["seven", "eight", "nine"]);
});

test("an older page that reaches a chat while its newest page is fetched stays before the newest page, or goes with what the app had", async (t) => {
  const { store, answers, heard } = app(t, { messages: { mochi: said(100, 150) } });
  const ids = () => store.useMessages("mochi").map((message) => message.id);
  const idsOf = (from: number, to: number) => said(from, to).map((message) => message.id);
  store.useMessages("mochi");
  heard.changed(() => {});
  let fetched!: (page: Message[]) => void;
  answers["GET /agents/mochi/messages"] = () => new Promise<Message[]>((resolve) => (fetched = resolve));
  answers["GET /agents/mochi/messages?before=m100"] = () => said(50, 100);
  answers["POST /agents/mochi/messages"] = (call) => row((call.body as FormData).get("body") as string, { sender: "person", status: "queued", order: 350 });

  // The chat has moved on by more than a page. While its newest page is fetched, the page before what the app has arrives, and the person sends a message.
  const moved = store.loadMessages("mochi");
  assert.equal(await store.loadOlder("mochi"), true);
  store.updateDraft("mochi", { text: "ten" });
  await store.send("mochi");
  assert.deepEqual(ids(), [...idsOf(50, 150), "ten"]);
  fetched(said(300, 350));
  await moved;
  assert.deepEqual(ids(), [...idsOf(300, 350), "ten"]);

  // A newest page that runs up to what the app has keeps the older page before it.
  answers["GET /agents/mochi/messages?before=m300"] = () => said(250, 300);
  const joined = store.loadMessages("mochi");
  assert.equal(await store.loadOlder("mochi"), true);
  store.updateDraft("mochi", { text: "twelve" });
  await store.send("mochi");
  answers["GET /agents/mochi/messages?before=m302&through=m250"] = () => said(250, 303);
  fetched([...said(302, 350), row("ten", { sender: "person" }), row("eleven")]);
  await joined;
  assert.deepEqual(ids(), [...idsOf(250, 350), "ten", "eleven", "twelve"]);
});

test("a message any distance back in a chat thousands long is a request or two away, and the chat holds it as a stretch with a hole after it that it pages across", async (t) => {
  const { store, answers, streams, heard, asked } = app(t);
  // The computer's own store answers, with a chat of 5,000 messages, each a moment after the one before.
  const computer = openStore(mkdtempSync(join(tmpdir(), "sidebots-client-")));
  const person = computer.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  const mochi = computer.createAgent(person, "Mochi", "mochi", "claude");
  const chat = Array.from({ length: 5_000 }, (_, index) => {
    t.mock.timers.tick(1);
    return computer.addMessage(mochi.id, index % 2 ? "agent" : "person", `message ${index}`, "done");
  });
  const id = mochi.id;
  answers["GET /agents"] = () => [agent(id, { chat_changes: computer.agent(id)!.chat_changes })];
  answers[`GET /agents/${id}/messages?`] = chatOf(computer, id);
  const events = stream();
  streams.push(() => events.response);
  store.startSync();
  await settle();
  const place = new Map(chat.map((message, index) => [message.id, index]));
  const held = () => store.useMessages(id).map((message) => place.get(message.id));
  const run = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => from + index);
  const fetches = () => asked().filter((call) => call.startsWith(`GET /agents/${id}/messages`));

  // Opened at the newest messages, then at one 4,900 back, the chat asks for the run from it, and the page before it for the rows above it.
  store.useMessages(id);
  const close = heard.changed(() => {});
  await store.loadMessages(id);
  assert.equal(await store.loadOlder(id, chat[100].id), true);
  assert.equal(await store.loadOlder(id), true);
  assert.equal(fetches().length, 3);
  assert.deepEqual(held(), [...run(50, 100 + RUN), ...run(5_000 - PAGE, 5_000)]);
  assert.equal(store.useHole(id), chat[99 + RUN].id);

  // A message in the hole that changes is no new message at the chat's end. It has no place in the chat, which leaves the chat behind its count, and a change among the newest messages still lands.
  const changed = (index: number) => {
    computer.setStatus(chat[index].id, "failed");
    return { message: computer.message(id, chat[index].id)!, agent: agent(id, { chat_changes: computer.agent(id)!.chat_changes }) };
  };
  events.say(changed(2_000));
  events.say(changed(4_990));
  await settle();
  assert.equal(store.useMessages(id).length, 300);
  assert.equal(store.useMessages(id).at(-10)?.status, "failed");

  // A message in the stretch changes while the stream is down. Caught up as a new stream opens, the chat fetches its newest page, which joins its newest messages, and the stretch again, a run at a time. The stretch and its hole stay where they were. Caught up, it isn't fetched again.
  const before = fetches().length;
  store.stopSync();
  computer.setStatus(chat[150].id, "failed");
  streams.push(() => stream().response);
  store.startSync();
  await settle();
  const last = chat[99 + RUN].id;
  assert.deepEqual(fetches().slice(before), [`GET /agents/${id}/messages`, `GET /agents/${id}/messages?before=${last}&through=${chat[50].id}`, `GET /agents/${id}/messages?before=${last}&through=${chat[49 + RUN].id}`]);
  assert.deepEqual(held(), [...run(50, 100 + RUN), ...run(5_000 - PAGE, 5_000)]);
  assert.equal(store.useMessages(id)[100].status, "failed");
  assert.equal(store.useHole(id), chat[99 + RUN].id);
  await store.loadMessages(id);
  assert.equal(fetches().length, before + 3);

  // Paging down across the hole fetches a run at a time, until the chat is whole.
  let runs = 0;
  for (let hole = store.useHole(id); hole; hole = store.useHole(id), runs++) await store.loadOlder(id, hole);
  assert.equal(runs, Math.ceil((5_000 - PAGE - (100 + RUN)) / (RUN - 1)));
  assert.deepEqual(held(), run(50, 5_000));

  // A message a few pages back from the newest comes with everything after it, in one answer.
  close();
  store.useMessages(id);
  heard.changed(() => {});
  const near = fetches().length;
  assert.equal(await store.loadOlder(id, chat[4_850].id), true);
  assert.equal(fetches().length, near + 1);
  assert.deepEqual(held(), run(4_850, 5_000));
  assert.equal(store.useHole(id), undefined);

  // Back at the newest, the stretch and its hole go, as they do when the chat leaves the screen.
  await store.loadOlder(id, chat[10].id);
  assert.equal(store.useHole(id), chat[9 + RUN].id);
  store.backToNewest(id);
  assert.deepEqual(held(), run(4_850, 5_000));
  assert.equal(store.useHole(id), undefined);
  computer.close();
  store.stopSync();
});

test("a run that comes after the chat asked for another, or went back to its newest messages, is dropped", async (t) => {
  const { store, answers } = app(t, { messages: { mochi: [row("nine"), row("ten")] } });
  const ids = () => store.useMessages("mochi").map((message) => message.id);
  const waiting: Record<string, (page: Message[]) => void> = {};
  for (const from of ["one", "five"]) answers[`GET /agents/mochi/messages?before=nine&through=${from}`] = () => new Promise<Message[]>((resolve) => (waiting[from] = resolve));
  store.useMessages("mochi");

  // Opened at one message, then at another, then at the first again before either has come, the chat asks for the first run again and takes only that one, whichever comes first.
  const first = store.loadOlder("mochi", "one");
  const stale = waiting.one;
  const second = store.loadOlder("mochi", "five");
  const third = store.loadOlder("mochi", "one");
  assert.notEqual(waiting.one, stale);
  waiting.five([row("five"), row("six")]);
  waiting.one([row("one"), row("two")]);
  stale([row("one"), row("two"), row("three")]);
  await Promise.all([first, second, third]);
  assert.deepEqual(ids(), ["one", "two", "nine", "ten"]);
  assert.equal(store.useHole("mochi"), "two");

  // Back at the newest messages, the run fetched for the hole that was there doesn't bring it back.
  answers["GET /agents/mochi/messages?before=nine&through=two"] = () => new Promise<Message[]>((resolve) => (waiting.two = resolve));
  const filling = store.loadOlder("mochi", "two");
  store.backToNewest("mochi");
  waiting.two([row("two"), row("three")]);
  await filling;
  assert.deepEqual(ids(), ["nine", "ten"]);
  assert.equal(store.useHole("mochi"), undefined);
});

test("a run keeps the chat's copy of the message it runs from only when the stream changed it meanwhile, and a hole whose message has gone from the chat lets its stretch go", async (t) => {
  const { store, answers } = app(t, { messages: { mochi: [row("nine"), row("ten")] } });
  const ids = () => store.useMessages("mochi").map((message) => message.id);
  store.useMessages("mochi");
  answers["GET /agents/mochi/messages?before=nine&through=one"] = () => [row("one"), row("two", { ask: "waiting" })];
  await store.loadOlder("mochi", "one");
  assert.equal(store.useHole("mochi"), "two");

  // The person answers the ask that ends the stretch while the run after it is on its way, and the run's copy of it is from before.
  let fill!: (page: Message[]) => void;
  answers["GET /agents/mochi/messages?before=nine&through=two"] = () => new Promise<Message[]>((resolve) => (fill = resolve));
  answers["POST /agents/mochi/asks/two"] = () => row("two", { ask: "allowed" });
  const filling = store.loadOlder("mochi", "two");
  await store.answerAsk(row("two", { ask: "waiting" }), true);
  fill([row("two", { ask: "waiting" }), row("three"), row("nine")]);
  await filling;
  assert.deepEqual(ids(), ["one", "two", "three", "nine", "ten"]);
  assert.equal(store.useMessages("mochi")[1].ask, "allowed");
  assert.equal(store.useHole("mochi"), undefined);

  // An ask answered on another device while this one was away comes answered with the run, and the chat's copy from before gives way to it.
  answers["GET /agents/mochi/messages?before=one&through=zero"] = () => [row("zero", { ask: "waiting" })];
  await store.loadOlder("mochi", "zero");
  assert.equal(store.useHole("mochi"), "zero");
  answers["GET /agents/mochi/messages?before=one&through=zero"] = () => [row("zero", { ask: "allowed" }), row("one")];
  await store.loadOlder("mochi", "zero");
  assert.deepEqual(ids(), ["zero", "one", "two", "three", "nine", "ten"]);
  assert.equal(store.useMessages("mochi")[0].ask, "allowed");
  assert.equal(store.useHole("mochi"), undefined);

  // The message a hole comes after has gone from the chat on the computer, so the run from it is empty.
  answers["GET /agents/mochi/messages?before=zero&through=minus"] = () => [row("minus")];
  await store.loadOlder("mochi", "minus");
  assert.equal(store.useHole("mochi"), "minus");
  answers["GET /agents/mochi/messages?before=zero&through=minus"] = () => [];
  assert.equal(await store.loadOlder("mochi", "minus"), false);
  assert.deepEqual(ids(), ["zero", "one", "two", "three", "nine", "ten"]);
  assert.equal(store.useHole("mochi"), undefined);
});

test("a change to an agent shows at once over what the server says, and changes go one at a time in the order they were made", async (t) => {
  const { store, calls, answers, streams, savedNow } = app(t, { agents: [agent("mochi", { name: "Mochi" }), agent("cog")] });
  const taken: (() => void)[] = [];
  // The computer takes a change when the test lets it, and answers with the agent as it then stands.
  let server = agent("mochi", { name: "Mochi" });
  answers["PATCH /agents/mochi"] = ({ body }) => new Promise((resolve) => taken.push(() => resolve((server = { ...server, ...(body as object) }))));
  answers["GET /agents"] = () => [server, agent("cog")];
  const events = stream();
  streams.push(() => events.response);
  store.startSync();
  await settle();

  const first = store.changeAgent("mochi", { name: "Mo" });
  assert.equal(store.useAgent("mochi")?.name, "Mo");
  const second = store.changeAgent("mochi", { muted: true });
  const third = store.changeAgent("mochi", { name: "Momo" });
  assert.deepEqual(calls.filter((call) => call.method === "PATCH").map((call) => call.body), [{ name: "Mo" }]);
  assert.deepEqual(savedNow().pending, { mochi: { name: "Momo", muted: true } });

  // The server's own word on the agent, while a change waits, doesn't undo the change.
  events.say({ message: null, agent: agent("mochi", { name: "Mochi", working: true }) });
  await settle();
  assert.deepEqual([store.useAgent("mochi")?.name, store.useAgent("mochi")?.muted, store.useAgent("mochi")?.working], ["Momo", true, true]);

  taken.shift()!();
  await settle();
  assert.equal(store.useAgent("mochi")?.name, "Momo");
  assert.deepEqual(calls.filter((call) => call.method === "PATCH").map((call) => call.body), [{ name: "Mo" }, { name: "Momo", muted: true }]);

  taken.shift()!();
  await Promise.all([first, second, third]);
  assert.deepEqual([store.useAgent("mochi")?.name, store.useAgent("mochi")?.muted], ["Momo", true]);
  assert.deepEqual(savedNow().pending, {});
  assert.equal(calls.filter((call) => call.method === "PATCH").length, 2);

  // An agent the app doesn't have takes no change.
  await store.changeAgent("gone", { muted: true });
  assert.deepEqual(savedNow().pending, {});
  store.stopSync();
});

test("permission changes require a live response and are never queued for a later reconnect", async (t) => {
  const { store, answers, savedNow } = app(t, { agents: [agent("mochi", { approval_mode: "auto" })], pending: {} });
  answers["PATCH /agents/mochi"] = () => { throw new ApiError("offline", 0); };
  await assert.rejects(store.changeAgent("mochi", { approval_mode: "full" }));
  assert.equal(store.useAgent("mochi")?.approval_mode, "auto");
  assert.deepEqual(savedNow().pending, {});
  answers["PATCH /agents/mochi"] = () => agent("mochi", { approval_mode: "supervised", approvals: [{ key: "one", label: "private@example.com" }] });
  await store.changeAgent("mochi", { approval_mode: "supervised" });
  assert.equal(store.useAgent("mochi")?.approval_mode, "supervised");
  assert.equal(store.useAgent("mochi")?.approvals?.length, 1);
  assert.doesNotMatch(JSON.stringify(savedNow()), /private@example/);
});

test("the apps an agent may use show at once, and letting it use every app sends null", async (t) => {
  const { store, calls, answers, savedNow } = app(t, { agents: [agent("mochi")] });
  answers["PATCH /agents/mochi"] = ({ body }) => agent("mochi", body as object);
  const limiting = store.changeAgent("mochi", { allowed_connections: ["gmail"] });
  assert.deepEqual(store.useAgent("mochi")?.allowed_connections, ["gmail"]);
  await limiting;
  await store.changeAgent("mochi", { allowed_connections: [] });
  assert.deepEqual(store.useAgent("mochi")?.allowed_connections, []);
  await store.changeAgent("mochi", { allowed_connections: null });
  assert.equal(store.useAgent("mochi")?.allowed_connections, null);
  assert.deepEqual(calls.map((call) => call.body), [{ allowed_connections: ["gmail"] }, { allowed_connections: [] }, { allowed_connections: null }]);
  assert.deepEqual(savedNow().pending, {});
});

test("a change the server refuses fails, and the agent goes back to what the server has", async (t) => {
  const { store, answers, savedNow } = app(t, { agents: [agent("mochi", { name: "Mochi" })] });
  answers["PATCH /agents/mochi"] = () => {
    throw new ApiError("A name can't be empty.", 400);
  };
  answers["GET /agents"] = () => [agent("mochi", { name: "Mochi", unread: 3 })];
  const changing = store.changeAgent("mochi", { name: "" });
  assert.equal(store.useAgent("mochi")?.name, "");
  await assert.rejects(changing, { message: "A name can't be empty.", status: 400 });
  assert.deepEqual(store.useAgents(), [agent("mochi", { name: "Mochi", unread: 3 })]);
  assert.deepEqual(savedNow().pending, {});
});

test("a change made while the server is out of reach waits on the device, and goes when the stream is back", async (t) => {
  const { store, calls, answers, streams, savedNow } = app(t, { agents: [agent("mochi")] });
  answers["PATCH /agents/mochi"] = () => {
    throw new ApiError("Can't reach Sidebots.", 0);
  };
  await store.changeAgent("mochi", { hidden: true, avatarId: "ember" });
  assert.deepEqual([store.useAgent("mochi")?.hidden, store.useAgent("mochi")?.avatar_id], [true, "ember"]);
  assert.deepEqual(savedNow().pending, { mochi: { hidden: true, avatarId: "ember" } });

  answers["PATCH /agents/mochi"] = () => agent("mochi", { hidden: true, avatar_id: "ember" });
  answers["GET /agents"] = () => [agent("mochi")];
  streams.push(() => stream().response);
  store.startSync();
  await settle();
  assert.deepEqual(calls.filter((call) => call.method === "PATCH").map((call) => call.body), [
    { hidden: true, avatarId: "ember" },
    { hidden: true, avatarId: "ember" },
  ]);
  assert.deepEqual(store.useAgents(), [agent("mochi", { hidden: true, avatar_id: "ember" })]);
  assert.deepEqual(savedNow().pending, {});
  store.stopSync();
});

test("reading a chat clears its count at once and tells the server, and a chat with nothing unread tells it nothing", async (t) => {
  const { store, answers, asked } = app(t, { agents: [agent("mochi", { unread: 2 }), agent("cog")] });
  let read!: (agent: AgentWithLatest) => void;
  answers["POST /agents/mochi/read"] = () => new Promise<AgentWithLatest>((resolve) => (read = resolve));
  store.markRead("mochi");
  store.markRead("cog");
  assert.equal(store.useAgent("mochi")?.unread, 0);
  assert.deepEqual(asked(), ["POST /agents/mochi/read"]);
  read(agent("mochi", { read_at: 5 }));
  await settle();
  assert.deepEqual(store.useAgent("mochi"), agent("mochi", { read_at: 5 }));
});

test("a message goes as a form with its files, and its answer joins the chat unless the stream brought it first", async (t) => {
  const { store, calls, answers } = app(t, { messages: { mochi: [row("hello")] } });
  answers["POST /agents/mochi/messages"] = () => row("and the lights?", { sender: "person", status: "queued" });
  store.updateDraft("mochi", { text: "and the lights?", files: ["a.png", "b.pdf"], replyTo: row("hello") });
  await store.send("mochi");
  const form = calls[0].body as FormData;
  assert.deepEqual([form.get("body"), form.get("replyTo"), form.getAll("files")], ["and the lights?", "hello", ["a.png", "b.pdf"]]);
  assert.deepEqual(store.useMessages("mochi").map((message) => message.status), ["done", "queued"]);

  // The answer is the message as it was made, so the copy the app has, which may be newer, stays.
  answers["POST /agents/mochi/messages"] = () => row("hello", { status: "queued" });
  store.updateDraft("mochi", { text: "hello" });
  await store.send("mochi");
  assert.equal((calls[1].body as FormData).has("replyTo"), false);
  assert.deepEqual(store.useMessages("mochi").map((message) => message.status), ["done", "queued"]);
});

test("a lost answer restores the whole draft and retries its send ID, while the same words sent again get a new ID", async (t) => {
  const { store, answers, calls } = app(t, { messages: { mochi: [row("question", { order: 1 }), row("later", { order: 3 })] } });
  const draft = { text: "  These  ", files: ["a.png", "b.pdf"], replyTo: row("question") };
  store.updateDraft("mochi", draft);
  const form = (i: number) => calls[i].body as FormData;
  answers["POST /agents/mochi/messages"] = () => {
    throw new ApiError("Lost response", 0);
  };
  await assert.rejects(store.send("mochi"), /Lost response/);
  assert.equal(store.useDraft("mochi", "text"), draft.text);
  assert.equal(store.useDraft("mochi", "files"), draft.files);
  assert.equal(store.useDraft("mochi", "replyTo"), draft.replyTo);
  assert.ok(form(0).get("sendId"));

  answers["POST /agents/mochi/messages"] = () => row("These", { sender: "person", order: 2 });
  await store.send("mochi");
  assert.deepEqual([...form(1)], [...form(0)]);
  assert.deepEqual(store.useMessages("mochi").map((message) => message.id), ["question", "These", "later"]);
  assert.equal(store.useDraft("mochi", "text"), "");
  assert.deepEqual(store.useDraft("mochi", "files"), []);
  assert.equal(store.useDraft("mochi", "replyTo"), null);
  store.updateDraft("mochi", draft);
  await store.send("mochi");
  assert.notEqual(form(2).get("sendId"), form(0).get("sendId"));
});

test("changing the text, files or quote of a failed send starts a new send", async (t) => {
  const { store, answers, calls } = app(t);
  answers["POST /agents/mochi/messages"] = () => {
    throw new ApiError("Lost response", 0);
  };
  for (const change of [{ text: "hello" }, { files: ["one"] }, { replyTo: row("question") }, { text: "changed" }]) {
    store.updateDraft("mochi", change);
    await assert.rejects(store.send("mochi"));
  }
  assert.equal(new Set(calls.map((call) => (call.body as FormData).get("sendId"))).size, 4);
});

test("files picked while a send fails join the restored draft and give it a fresh ID", async (t) => {
  const { store, answers, calls } = app(t);
  const first = Promise.withResolvers<Message>();
  answers["POST /agents/mochi/messages"] = () => first.promise;
  store.updateDraft("mochi", { files: ["first.png"] });
  const sent = store.send("mochi");
  assert.deepEqual(store.useDraft("mochi", "files"), []);
  first.reject(new ApiError("Lost response", 0));
  await assert.rejects(sent);
  store.updateDraft("mochi", (current) => ({ files: [...current.files, "second.png"] }));
  answers["POST /agents/mochi/messages"] = () => row("both");
  await store.send("mochi");
  const [firstForm, secondForm] = calls.map((call) => call.body as FormData);
  assert.deepEqual(secondForm.getAll("files"), ["first.png", "second.png"]);
  assert.notEqual(firstForm.get("sendId"), secondForm.get("sendId"));
});

test("an older failure leaves both the next draft and a later send alone", async (t) => {
  const { store, answers } = app(t);
  const first = Promise.withResolvers<Message>();
  const second = Promise.withResolvers<Message>();
  answers["POST /agents/mochi/messages"] = () => first.promise;
  store.updateDraft("mochi", { text: "one", files: ["a"], replyTo: row("old") });
  const sending = store.send("mochi");
  assert.deepEqual(store.useOutgoing("mochi"), { body: "one", files: ["a"], quote: "old", after: undefined });
  store.updateDraft("mochi", { text: "two" });
  answers["POST /agents/mochi/messages"] = () => second.promise;
  const later = store.send("mochi");
  first.reject(new ApiError("Lost first", 0));
  await assert.rejects(sending, /Lost first/);
  assert.equal(store.useOutgoing("mochi")?.body, "two");
  assert.equal(store.useDraft("mochi", "text"), "");
  store.updateDraft("mochi", { text: "three", files: ["c"], replyTo: row("new") });
  second.reject(new ApiError("Lost second", 0));
  await assert.rejects(later, /Lost second/);
  assert.equal(store.useOutgoing("mochi"), null);
  assert.equal(store.useDraft("mochi", "text"), "three");
  assert.deepEqual(store.useDraft("mochi", "files"), ["c"]);
  assert.equal(store.useDraft("mochi", "replyTo")?.id, "new");
});

test("an answered ask closes in both chats it shows in", async (t) => {
  const ask = row("May I look it up?", { agent_id: "cog", peer_id: "mochi", ask: "waiting" });
  const { store, calls, answers } = app(t, { messages: { mochi: [ask], cog: [ask] } });
  answers["POST /agents/cog/asks/May I look it up?"] = () => ({ ...ask, ask: "allowed" });
  await store.answerAsk(ask, true);
  assert.deepEqual(calls[0].body, { allow: true });
  assert.deepEqual([store.useMessages("mochi")[0].ask, store.useMessages("cog")[0].ask], ["allowed", "allowed"]);
});

test("the answer to starting a suggestion doesn't put back a card the stream has already brought to its end", async (t) => {
  const offered = (status: Message["status"], ask: Message["ask"]) =>
    row("Write a haiku", { ask, status, interim: true, question: { kind: "work", title: "Suggestion", what: "Write a haiku", facts: [], detail: "Write one." } });
  const { store, answers, streams } = app(t, { agents: [agent("mochi")], messages: { mochi: [offered("done", "waiting")] } });
  const events = stream();
  streams.push(() => events.response);
  answers["GET /agents"] = () => [agent("mochi")];
  answers["GET /agents/mochi/messages?"] = () => [offered("done", "waiting")];
  store.startSync();
  await settle();
  // The work is quick: the stream says it is done before the answer to Start, which says it is running, has come.
  let answer!: (message: Message) => void;
  answers["POST /agents/mochi/asks/Write a haiku"] = () => new Promise<Message>((resolve) => (answer = resolve));
  const starting = store.answerAsk(offered("done", "waiting"), true);
  await settle();
  events.say({ message: offered("done", "allowed"), agent: agent("mochi", { chat_changes: 1 }) });
  await settle();
  answer(offered("running", "allowed"));
  await starting;
  assert.deepEqual([store.useMessages("mochi")[0].ask, store.useMessages("mochi")[0].status], ["allowed", "done"]);

  // Nor does an answer that says the work waits its turn put back a card whose run has since begun.
  answers["POST /agents/mochi/asks/Write a haiku"] = () => offered("queued", "allowed");
  events.say({ message: offered("running", "allowed"), agent: agent("mochi", { chat_changes: 2 }) });
  await settle();
  await store.answerAsk(offered("done", "waiting"), true);
  assert.equal(store.useMessages("mochi")[0].status, "running");
  store.stopSync();
});

const redirect = "com.googleusercontent.apps.sidebots-test:/oauth2redirect";
const googlePage = {
  url: "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: "sidebots-test.apps.googleusercontent.com", state: "one", redirect_uri: redirect, response_type: "code", code_challenge: "challenge", code_challenge_method: "S256",
  }),
  redirect,
};
const signedIn = `${redirect}?state=one&code=1`;

test("a dismissed session makes no connection and a successful one survives an older refresh", async (t) => {
  const { store, calls, answers, heard, asked } = app(t, { connections: [gmail] });
  answers["POST /connections/gmail/sign-in"] = () => googlePage;
  answers["PUT /connections/gmail"] = () => ({ ...gmail, account: "me@example.com" });
  await store.connect("gmail");
  assert.deepEqual(asked(), ["POST /connections/gmail/sign-in", "DELETE /connections/gmail/sign-in"]);
  assert.deepEqual(store.useConnections(), [gmail]);
  const old = Promise.withResolvers<Connected[]>();
  answers["GET /connections"] = () => old.promise;
  const refresh = store.loadConnections();
  heard.signIn = signedIn;
  await store.connect("gmail");
  old.resolve([gmail]);
  await refresh;
  assert.deepEqual(calls.at(-1), { method: "PUT", path: "/connections/gmail", body: { url: signedIn } });
  assert.deepEqual(store.useConnections(), [{ ...gmail, account: "me@example.com" }]);
});

test("Outlook signs in at Microsoft and returns on the shared app scheme", async (t) => {
  const outlook: Connected = { ...gmail, connection: "outlook", name: "Microsoft 365 Outlook" };
  const { store, answers, heard } = app(t, { connections: [outlook] });
  const redirect = "app.sidebots://oauth2redirect";
  const page = new URLSearchParams({ client_id: "work", redirect_uri: redirect, response_type: "code", state: "one", code_challenge: "x", code_challenge_method: "S256" });
  answers["POST /connections/outlook/sign-in"] = () => ({ url: `https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?${page}`, redirect });
  answers["PUT /connections/outlook"] = () => ({ ...outlook, account: "alex@example.com" });
  const late = Promise.withResolvers<string>();
  heard.signIn = late.promise;
  const connecting = store.connect("outlook");
  await settle();
  assert.equal(store.useSignIn()?.status, "Finish signing in to Microsoft…");
  late.resolve(`${redirect}?code=two&state=one`);
  await connecting;
  assert.equal(store.useConnections()?.[0].account, "alex@example.com");
});

test("a declined sign-in ends as quietly as a closed one, and any other refusal still fails", async (t) => {
  const { store, answers, heard, asked } = app(t, { connections: [gmail] });
  answers["POST /connections/gmail/sign-in"] = () => googlePage;
  answers["PUT /connections/gmail"] = () => {
    throw new ApiError("Google didn't sign you in.", 400);
  };
  heard.signIn = `${redirect}?state=one&error=access_denied`;
  await store.connect("gmail");
  assert.deepEqual(asked(), ["POST /connections/gmail/sign-in", "DELETE /connections/gmail/sign-in"]);
  assert.equal(store.useSignIn(), null);
  assert.deepEqual(store.useConnections(), [gmail]);
  heard.signIn = `${redirect}?state=one&error=server_error`;
  await assert.rejects(store.connect("gmail"), /didn't sign you in/);
});

test("a tool server is listed once it is added, signed in to on its own page, and gone once it is removed", async (t) => {
  const { store, calls, answers, heard } = app(t, { connections: [gmail] });
  const server: Connected = { ...gmail, connection: "mcp-linear-1a2b3c", name: "Linear", kind: "server" };
  const redirect = "app.sidebots:/oauth2redirect";
  const page = new URLSearchParams({ client_id: "c", redirect_uri: redirect, response_type: "code", state: "one", code_challenge: "x", code_challenge_method: "S256" });
  answers["POST /connections"] = () => server;
  assert.deepEqual(await store.addServer("Linear", "https://mcp.linear.app/mcp"), server);
  assert.deepEqual(calls.at(-1), { method: "POST", path: "/connections", body: { name: "Linear", url: "https://mcp.linear.app/mcp" } });
  assert.deepEqual(store.useConnections(), [gmail, server]);
  answers["POST /connections/mcp-linear-1a2b3c/sign-in"] = () => ({ url: `https://linear.app/oauth/authorize?${page}`, redirect });
  answers["PUT /connections/mcp-linear-1a2b3c"] = () => ({ ...server, account: "mcp.linear.app" });
  heard.signIn = `${redirect}?code=two&state=one`;
  await store.connect("mcp-linear-1a2b3c");
  assert.equal(store.useConnections()?.[1].account, "mcp.linear.app");
  answers["DELETE /connections/mcp-linear-1a2b3c"] = () => ({});
  await store.removeConnection(store.useConnections()![1]);
  assert.deepEqual(store.useConnections(), [gmail]);
});

test("removing one account keeps the others connected, and removing the last disconnects the app", async (t) => {
  const both: Connected = { ...gmail, account: "me@example.com", accounts: [{ account: "me@example.com" }, { account: "work+mail@example.com" }] };
  const left: Connected = { ...gmail, account: "me@example.com", accounts: [{ account: "me@example.com" }] };
  const notion: Connected = { ...gmail, connection: "notion", name: "Notion" };
  const { store, answers, asked } = app(t, { connections: [both, notion] });
  answers["DELETE /connections/gmail?account=work%2Bmail%40example.com"] = () => left;
  await store.removeConnection(both, "work+mail@example.com");
  assert.deepEqual(store.useConnections(), [left, notion]);
  answers["DELETE /connections/gmail?account=me%40example.com"] = () => gmail;
  await store.removeConnection(left, "me@example.com");
  assert.deepEqual(store.useConnections(), [gmail, notion]);
  answers["DELETE /connections/gmail"] = () => gmail;
  await store.removeConnection(both);
  assert.deepEqual(asked(), ["DELETE /connections/gmail?account=work%2Bmail%40example.com", "DELETE /connections/gmail?account=me%40example.com", "DELETE /connections/gmail"]);
});

test("one of the Mac's own apps turns on and off, and stays as it was when the computer refuses", async (t) => {
  const reminders: Connected = { ...gmail, connection: "reminders", name: "Apple Reminders", kind: "local", available: true };
  const on: Connected = { ...reminders, account: "On this Mac", accounts: [{ account: "On this Mac" }] };
  const { store, calls, answers } = app(t, { connections: [gmail, reminders] });
  answers["PUT /connections/reminders/local"] = ({ body }) => ((body as { enabled: boolean }).enabled ? on : reminders);
  await store.setLocalConnection("reminders", true);
  assert.deepEqual(store.useConnections(), [gmail, on]);
  await store.setLocalConnection("reminders", false);
  assert.deepEqual(store.useConnections(), [gmail, reminders]);
  assert.deepEqual(calls.map((call) => call.body), [{ enabled: true }, { enabled: false }]);
  answers["PUT /connections/reminders/local"] = () => {
    throw new ApiError("Apple Reminders is only available on a Mac.", 400);
  };
  await assert.rejects(store.setLocalConnection("reminders", true), /only available on a Mac/);
  assert.deepEqual(store.useConnections(), [gmail, reminders]);
});

test("cancel, timeout, a late return or an unrelated page can't connect an account", async (t) => {
  const { store, answers, heard, asked, tick } = app(t, { connections: [gmail] });
  answers["POST /connections/gmail/sign-in"] = () => googlePage;
  const late = Promise.withResolvers<string>();
  heard.signIn = late.promise;
  const first = store.connect("gmail");
  await settle();
  await assert.rejects(store.connect("calendar"), /Finish the open sign-in/);
  store.useSignIn()?.cancel?.();
  await first;
  const retry = store.connect("gmail");
  await settle();
  tick(600_000);
  await assert.rejects(retry, /timed out/);
  late.resolve(signedIn);
  assert.equal(heard.cancelled, 2);
  assert.equal(store.useSignIn(), null);
  heard.signIn = signedIn.replace("one", "wrong");
  await assert.rejects(store.connect("gmail"), /doesn't match/);
  answers["POST /connections/gmail/sign-in"] = () => ({ ...googlePage, url: googlePage.url.replace("google.com", "google.com.example") });
  await assert.rejects(store.connect("gmail"), /verify/);
  assert.ok(!asked().includes("PUT /connections/gmail"));
});

test("a stream that can't be opened is tried again after a wait that doubles up to fifteen seconds, and starts over once one opens", async (t) => {
  const { store, answers, streams, opened, tick } = app(t, { agents: [agent("mochi")] });
  answers["GET /agents"] = () => [agent("mochi")];
  // The server answers once that it is broken, and after that nothing answers.
  streams.push(() => new Response("broken", { status: 500, headers: { [CONTRACT_HEADER]: String(CONTRACT_VERSION) } }));
  store.startSync();
  await settle();
  assert.equal(store.useOnline(), false);
  for (const [tries, wait] of [1000, 2000, 4000, 8000, 15_000, 15_000].entries()) {
    tick(wait - 1);
    await settle();
    assert.equal(opened.length, tries + 1);
    tick(1);
    await settle();
    assert.equal(opened.length, tries + 2);
  }
  assert.equal(store.useOnline(), false);

  const events = stream();
  streams.push(() => events.response);
  tick(15_000);
  await settle();
  assert.equal(store.useOnline(), true);

  // The computer ends the stream, and the wait is a second again.
  events.end();
  await settle();
  assert.equal(store.useOnline(), false);
  tick(1000);
  await settle();
  assert.equal(opened.length, 9);
  store.stopSync();
});

test("a stream the app can't catch up from is closed before another is opened", async (t) => {
  const { store, answers, streams, opened, tick } = app(t);
  const first = stream();
  const second = stream();
  streams.push(() => first.response, () => second.response);
  // The stream opens, and then the computer can't be reached for what the app asks next, as on a bad connection.
  answers["GET /agents"] = () => {
    throw new ApiError("Can't reach Sidebots.", 0);
  };
  store.startSync();
  await settle();
  assert.deepEqual([opened.length, first.closed(), store.useOnline()], [1, true, false]);

  answers["GET /agents"] = () => [];
  tick(1000);
  await settle();
  assert.deepEqual([opened.length, second.closed(), store.useOnline()], [2, false, true]);
  store.stopSync();
});

test("a computer on another version of the contract is told apart from one out of reach, read nothing of, and asked again", async (t) => {
  const { store, answers, streams, asked, tick } = app(t, { agents: [agent("mochi")] });
  answers["GET /agents"] = () => [];
  const old = stream(CONTRACT_VERSION - 1);
  const ahead = stream(CONTRACT_VERSION + 1);
  streams.push(() => old.response, () => ahead.response, () => stream().response);
  store.startSync();
  await settle();
  assert.deepEqual([store.useBehind(), store.useOnline()], ["computer", false]);
  // The stream of a computer nothing is read from is closed, not left open.
  assert.equal(old.closed(), true);

  tick(1000);
  await settle();
  assert.equal(store.useBehind(), "app");
  assert.deepEqual([asked(), store.useAgents()], [[], [agent("mochi")]]);

  tick(2000);
  await settle();
  assert.deepEqual([store.useBehind(), store.useOnline(), store.useAgents()], [null, true, []]);
  store.stopSync();
});

test("a computer that doesn't know the device ends the sync and tells the app, which can start it again", async (t) => {
  const { store, streams, opened, heard, asked, tick } = app(t, { agents: [agent("mochi")] });
  streams.push(() => new Response(JSON.stringify({ error: "This device isn't paired with this computer." }), { status: 401, headers: { [CONTRACT_HEADER]: String(CONTRACT_VERSION) } }));
  store.startSync();
  await settle();
  assert.equal(heard.refused, 1);
  tick(60_000);
  await settle();
  assert.deepEqual([opened.length, asked(), store.useAgents()], [1, [], [agent("mochi")]]);

  store.startSync();
  await settle();
  assert.equal(opened.length, 2);
  store.stopSync();
});

test("the app coming back to the front leaves a stream the computer spoke on lately, and opens another in place of one gone quiet or one the system may have dropped", async (t) => {
  const { store, answers, streams, opened, heard, asked, tick } = app(t, { messages: { mochi: [row("hello")] } });
  answers["GET /agents"] = () => [agent("mochi")];
  answers["GET /agents/mochi/messages"] = () => [row("hello")];
  const events = stream();
  streams.push(() => events.response, () => stream().response, () => stream().response);
  store.startSync();
  store.startSync();
  await settle();
  assert.equal(opened.length, 1);
  const agents = ["GET /agents", "GET /avatars", "GET /connections", "GET /models"];
  const caughtUp = [...agents, "GET /agents/mochi/messages"];
  assert.deepEqual(asked(), caughtUp);

  // The computer pings the stream every keepalive, so a stream it spoke on since then is open, and nothing is asked again.
  tick(KEEPALIVE_MS);
  events.write("event: ping\ndata: \n\n");
  await settle();
  tick(KEEPALIVE_MS);
  heard.front();
  await settle();
  assert.deepEqual([opened.length, asked()], [1, caughtUp]);

  // A stream quiet for longer has dropped without a word. Nothing changed in the chat meanwhile, so the app asks how the agents stand and fetches no page.
  tick(KEEPALIVE_MS);
  heard.front();
  await settle();
  assert.deepEqual(opened.map((signal) => signal.aborted), [true, false]);
  assert.deepEqual(asked(), [...caughtUp, ...agents]);
  assert.equal(store.useOnline(), true);

  // One the system may have dropped, as iOS does in the background, is opened again however lately it was heard.
  heard.front(true);
  await settle();
  assert.deepEqual(opened.map((signal) => signal.aborted), [true, true, false]);

  store.stopSync();
  heard.front();
  tick(60_000);
  await settle();
  assert.deepEqual(opened.map((signal) => signal.aborted), [true, true, true]);
});

test("a page asked for before another of the same chat is dropped, whichever of the two comes first", async (t) => {
  const { store, answers, streams } = app(t, { messages: { mochi: [row("hello", { sender: "person", status: "queued" })] } });
  answers["GET /agents"] = () => [agent("mochi")];
  // The app opens on the chat before the stream is up, and that page is slow.
  let early!: (page: Message[]) => void;
  answers["GET /agents/mochi/messages"] = () => new Promise<Message[]>((resolve) => (early = resolve));
  const opening = store.loadMessages("mochi");
  answers["GET /agents/mochi/messages"] = () => [row("hello", { sender: "person", status: "running" })];
  const events = stream();
  streams.push(() => events.response);
  store.startSync();
  await settle();
  events.say({ message: row("hello", { sender: "person" }), agent: agent("mochi", { chat_changes: 1 }) });
  await settle();

  early([row("hello", { sender: "person", status: "queued" })]);
  await opening;
  assert.deepEqual(store.useMessages("mochi"), [row("hello", { sender: "person" })]);
  store.stopSync();

  // Cog's chat is fetched twice at once. The first page was made while Cog's chat held what Pip said to it, and the second once Pip was deleted. The first comes first, and what it holds isn't taken for something said since the second was asked for.
  const pages: ((page: Message[]) => void)[] = [];
  answers["GET /agents/cog/messages"] = () => new Promise<Message[]>((resolve) => pages.push(resolve));
  const both = [store.loadMessages("cog"), store.loadMessages("cog")];
  pages[0]([row("Looks fine.", { agent_id: "pip", peer_id: "cog" })]);
  pages[1]([]);
  await Promise.all(both);
  assert.deepEqual(store.useMessages("cog"), []);
});

test("catching up waits for the page asked for last of a chat fetched twice, and fails when that one does and not when an earlier one does", async (t) => {
  const sent = (status: Message["status"]) => row("on it", { sender: "person", status });
  const { store, answers, streams, opened, tick } = app(t, { agents: [agent("mochi", { chat_changes: 2 })], messages: { mochi: [sent("queued")] }, caughtUp: { mochi: 2 } });
  answers["GET /agents"] = () => [agent("mochi", { chat_changes: 3 })];
  let pages: { came: (page: Message[]) => void; failed: (failure: Error) => void }[] = [];
  answers["GET /agents/mochi/messages"] = () => new Promise<Message[]>((came, failed) => pages.push({ came, failed }));
  // The stream is open by the time Mochi's turn fails, so it brings the failure once the app has caught up.
  const events = stream();
  events.say({ message: sent("failed"), agent: agent("mochi", { chat_changes: 4 }) });
  streams.push(() => events.response, () => stream().response, () => stream().response);
  store.startSync();
  await settle();
  // The person opens the chat while the catch-up's page of it is on its way. Both pages were made while the turn ran.
  const opening = store.loadMessages("mochi");
  pages[0].came([sent("running")]);
  await settle();
  pages[1].came([sent("running")]);
  await opening;
  await settle();
  assert.deepEqual(store.useMessages("mochi"), [sent("failed")]);

  // The stream drops, and the same happens as the next one opens, but the page asked for last can't be had. The catch-up has failed with it, so the stream is opened again.
  pages = [];
  answers["GET /agents"] = () => [agent("mochi", { chat_changes: 5 })];
  events.end();
  await settle();
  tick(1000);
  await settle();
  const again = store.loadMessages("mochi");
  pages[0].came([sent("failed")]);
  await settle();
  pages[1].failed(new ApiError("Sidebots couldn't be reached.", 0));
  await assert.rejects(again);
  await settle();
  tick(2000);
  await settle();
  assert.equal(opened.length, 3);

  // On the stream opened then, the page asked for last comes and the one before it can't be had, which fails nothing.
  const third = store.loadMessages("mochi");
  pages[3].came([sent("failed")]);
  pages[2].failed(new ApiError("Sidebots couldn't be reached.", 0));
  await third;
  await settle();
  tick(4000);
  await settle();
  assert.deepEqual([opened.length, store.useOnline()], [3, true]);
  store.stopSync();
});

test("a chat is fetched when its count of changes isn't the one the app caught it up at, and each change the stream brings keeps a caught-up chat so", async (t) => {
  const { store, answers, streams, asked, tick } = app(t, { messages: { mochi: [row("hello")] } });
  const counts = { mochi: 4, cog: 7 };
  answers["GET /agents"] = () => [agent("mochi", { chat_changes: counts.mochi }), agent("cog", { chat_changes: counts.cog })];
  answers["GET /agents/mochi/messages"] = () => [row("hello")];
  answers["GET /agents/cog/messages"] = () => [row("hi", { agent_id: "cog" })];
  const pages = () => asked().filter((call) => call.endsWith("/messages"));

  // With no stream open nothing says how the chats stand now, so each opening fetches.
  await store.loadMessages("mochi");
  await store.loadMessages("mochi");
  assert.equal(pages().length, 2);

  // The stream opens, and the chat the app holds is caught up once.
  const [first, second, third] = [stream(), stream(), stream()];
  streams.push(() => first.response, () => second.response, () => third.response);
  store.startSync();
  await settle();
  assert.equal(pages().length, 3);

  // The person goes from chat to chat and back.
  await store.loadMessages("cog");
  await store.loadMessages("mochi");
  await store.loadMessages("cog");
  assert.deepEqual(pages().slice(3), ["GET /agents/cog/messages"]);
  // A message the stream brings is the one change since, so the chat it lands in is caught up at the new count.
  first.say({ message: row("more"), agent: agent("mochi", { unread: 1, chat_changes: ++counts.mochi }) });
  await settle();
  await store.loadMessages("mochi");
  assert.deepEqual(store.useMessages("mochi"), [row("hello"), row("more")]);
  assert.equal(pages().length, 4);

  // The stream ends and another opens. Nothing changed meanwhile, so no chat is fetched, when the stream opens or when a chat does.
  const reopen = async (ended: ReturnType<typeof stream>) => {
    ended.end();
    await settle();
    tick(1000);
    await settle();
  };
  await reopen(first);
  await store.loadMessages("mochi");
  await store.loadMessages("cog");
  assert.equal(asked().filter((call) => call === "GET /agents").length, 2);
  assert.equal(pages().length, 4);

  // While it is down again, Mochi reads a message, which changes it where it is. Only Mochi's chat is fetched.
  counts.mochi++;
  answers["GET /agents/mochi/messages"] = () => [row("hello"), row("more", { seen_at: 9 })];
  await reopen(second);
  assert.deepEqual(pages().slice(4), ["GET /agents/mochi/messages"]);
  assert.deepEqual(store.useMessages("mochi"), [row("hello"), row("more", { seen_at: 9 })]);

  // With the stream closed, nothing says the chat is still as the computer has it.
  store.stopSync();
  await store.loadMessages("mochi");
  assert.equal(pages().length, 6);
});

test("catching up fetches only the chats that changed while the app was away, however a message in them changed", async (t) => {
  const chats = { mochi: [row("hello")], cog: [row("on it", { agent_id: "cog", sender: "person", status: "queued" })], pip: [row("hi", { agent_id: "pip" })], ember: [row("hey", { agent_id: "ember" })] };
  const { store, answers, streams, asked, savedNow } = app(t, {
    agents: [agent("mochi", { chat_changes: 3 }), agent("cog", { chat_changes: 5 }), agent("pip", { chat_changes: 2 }), agent("ember", { chat_changes: 1 })],
    messages: chats,
    // Ember's chat was opened once with the computer out of reach, so the app never had it as the computer does.
    caughtUp: { mochi: 3, cog: 5, pip: 2 },
  });
  // While the app was away Cog read the person's message, and Mochi asked Pip something, which is in Pip's chat and is nobody's latest.
  answers["GET /agents"] = () => [agent("mochi", { chat_changes: 3 }), agent("cog", { chat_changes: 6 }), agent("pip", { chat_changes: 3 }), agent("ember", { chat_changes: 1 })];
  const read = row("on it", { agent_id: "cog", sender: "person", status: "running", seen_at: 9 });
  const between = row("What do you think?", { agent_id: "mochi", peer_id: "pip", status: "queued" });
  answers["GET /agents/cog/messages"] = () => [read];
  answers["GET /agents/pip/messages"] = () => [...chats.pip, between];
  answers["GET /agents/ember/messages"] = () => chats.ember;
  streams.push(() => stream().response);
  store.startSync();
  await settle();

  assert.deepEqual(asked().filter((call) => call.endsWith("/messages")).sort(), ["GET /agents/cog/messages", "GET /agents/ember/messages", "GET /agents/pip/messages"]);
  assert.deepEqual([store.useMessages("mochi"), store.useMessages("cog"), store.useMessages("pip")], [chats.mochi, [read], [...chats.pip, between]]);
  assert.deepEqual(savedNow().caughtUp, { mochi: 3, cog: 6, pip: 3, ember: 1 });
  store.stopSync();
});

test("a change the stream brings out of step leaves its chat to be fetched when it is next opened", async (t) => {
  const { store, answers, streams, asked } = app(t, {
    agents: [agent("mochi", { chat_changes: 3 }), agent("cog", { chat_changes: 5 }), agent("pip", { chat_changes: 2 })],
    messages: { mochi: [row("hello")], cog: [row("Looks fine.", { agent_id: "pip", peer_id: "cog" }), row("hi", { agent_id: "cog" })] },
    caughtUp: { mochi: 3, cog: 5 },
  });
  let agents = [agent("mochi", { chat_changes: 3 }), agent("cog", { chat_changes: 5 }), agent("pip", { chat_changes: 2 })];
  answers["GET /agents"] = () => agents;
  answers["GET /agents/mochi/messages"] = () => [row("hello"), row("one"), row("two")];
  answers["GET /agents/cog/messages"] = () => [row("hi", { agent_id: "cog" })];
  const pages = () => asked().filter((call) => call.endsWith("/messages"));
  const events = stream();
  streams.push(() => events.response);
  store.startSync();
  await settle();
  assert.deepEqual(pages(), []);

  // Pip is deleted, which takes what it said to Cog out of Cog's chat on the computer. Cog comes after it with a new count and no message.
  events.say({ deleted: "pip" });
  events.say({ message: null, agent: agent("cog", { chat_changes: 6 }) });
  await settle();
  await store.loadMessages("mochi");
  await store.loadMessages("cog");
  await store.loadMessages("cog");
  assert.deepEqual(pages(), ["GET /agents/cog/messages"]);
  assert.deepEqual(store.useMessages("cog"), [row("hi", { agent_id: "cog" })]);

  // A message that isn't the next change to its chat came after one the app never heard of, so landing it doesn't catch the chat up.
  events.say({ message: row("two"), agent: agent("mochi", { chat_changes: 5 }) });
  await settle();
  assert.deepEqual(store.useMessages("mochi"), [row("hello"), row("two")]);
  await store.loadMessages("mochi");
  await store.loadMessages("mochi");
  assert.deepEqual(pages().slice(1), ["GET /agents/mochi/messages"]);
  assert.deepEqual(store.useMessages("mochi"), [row("hello"), row("one"), row("two")]);

  // A page that a change reached the chat ahead of may be older than the change, so it catches the chat up at nothing.
  agents = [agent("mochi", { chat_changes: 5 }), agent("cog", { chat_changes: 6 })];
  let fetched!: (page: Message[]) => void;
  answers["GET /agents/ember/messages"] = () => new Promise<Message[]>((resolve) => (fetched = resolve));
  events.say({ message: null, agent: agent("ember", { chat_changes: 1 }) });
  await settle();
  const opening = store.loadMessages("ember");
  events.say({ message: row("hey", { agent_id: "ember" }), agent: agent("ember", { chat_changes: 2 }) });
  await settle();
  fetched([]);
  await opening;
  answers["GET /agents/ember/messages"] = () => [row("hey", { agent_id: "ember" })];
  await store.loadMessages("ember");
  await store.loadMessages("ember");
  assert.equal(pages().filter((call) => call === "GET /agents/ember/messages").length, 2);
  store.stopSync();
});

test("a message the stream brings from before the app caught up is left as the page has it", async (t) => {
  const { store, answers, streams, asked } = app(t, { agents: [agent("cog", { chat_changes: 5 })], messages: { cog: [row("hi", { agent_id: "cog" })] }, caughtUp: { cog: 5 } });
  // The stream opens, Pip says something to Cog and is deleted, which takes it out of Cog's chat again, and only then does the app ask how the agents stand. The stream brings all of it after the app has caught up.
  answers["GET /agents"] = () => [agent("cog", { chat_changes: 7 })];
  answers["GET /agents/cog/messages"] = () => [row("hi", { agent_id: "cog" })];
  const events = stream();
  events.say({ message: row("Looks fine.", { agent_id: "pip", peer_id: "cog" }), agent: agent("cog", { chat_changes: 6 }) });
  events.say({ deleted: "pip" });
  events.say({ message: null, agent: agent("cog", { chat_changes: 7 }) });
  streams.push(() => events.response);
  store.startSync();
  await settle();

  assert.deepEqual(store.useMessages("cog"), [row("hi", { agent_id: "cog" })]);
  await store.loadMessages("cog");
  assert.equal(asked().filter((call) => call === "GET /agents/cog/messages").length, 1);
  store.stopSync();
});

test("how the agents stood for a stream that has closed since is dropped when it comes, as is the page of a chat the app has let go of", async (t) => {
  const { store, answers, streams, heard, savedNow } = app(t, { agents: [agent("mochi"), agent("cog")] });
  let late!: (agents: AgentWithLatest[]) => void;
  answers["GET /agents"] = () => new Promise<AgentWithLatest[]>((resolve) => (late = resolve));
  let page!: (page: Message[]) => void;
  answers["GET /agents/cog/messages"] = () => new Promise<Message[]>((resolve) => (page = resolve));
  streams.push(() => stream().response, () => stream().response);
  store.startSync();
  const opening = store.loadMessages("cog");
  await settle();

  // The app comes back to the front and opens another stream, which catches up first: Cog is gone and Mochi has a new name.
  answers["GET /agents"] = () => [agent("mochi", { name: "Mochi the second" })];
  heard.front(true);
  await settle();
  late([agent("mochi"), agent("cog")]);
  page([row("hi", { agent_id: "cog" })]);
  await opening;
  await settle();
  assert.deepEqual(store.useAgents().map((each) => [each.id, each.name]), [["mochi", "Mochi the second"]]);
  assert.deepEqual(savedNow().messages, {});
  store.stopSync();
});

test("a message that reaches the app after a later one this device sent goes before it, by the order they came in", async (t) => {
  const { store, answers, streams, asked } = app(t, {
    agents: [agent("mochi", { chat_changes: 3 }), agent("cog", { chat_changes: 0 })],
    messages: { mochi: [row("hello", { order: 5 })], cog: [] },
    caughtUp: { mochi: 3, cog: 0 },
  });
  answers["GET /agents"] = () => [agent("mochi", { chat_changes: 3 }), agent("cog", { chat_changes: 0 })];
  const events = stream();
  streams.push(() => events.response);
  store.startSync();
  await settle();
  const sent = (agentId: string, body: string, order: number) => row(body, { agent_id: agentId, sender: "person", status: "queued", order });

  // Another device sends Mochi a message a moment before this one does, and the computer's answer to this device comes ahead of what the stream says of the other's.
  answers["POST /agents/mochi/messages"] = () => sent("mochi", "mine", 11);
  store.updateDraft("mochi", { text: "mine" });
  await store.send("mochi");
  events.say({ message: sent("mochi", "theirs", 10), agent: agent("mochi", { chat_changes: 4 }) });
  events.say({ message: sent("mochi", "mine", 11), agent: agent("mochi", { chat_changes: 5 }) });
  await settle();
  assert.deepEqual(store.useMessages("mochi").map((message) => message.id), ["hello", "theirs", "mine"]);
  await store.loadMessages("mochi");
  assert.deepEqual(asked().filter((call) => call.endsWith("/messages")), ["POST /agents/mochi/messages"]);

  // The same in a chat that held nothing: what this device sent is all the chat holds, so the other's message looks like one from before it. The chat is left behind its count, and has the message once it is next opened.
  answers["POST /agents/cog/messages"] = () => sent("cog", "mine", 13);
  store.updateDraft("cog", { text: "mine" });
  await store.send("cog");
  events.say({ message: sent("cog", "theirs", 12), agent: agent("cog", { chat_changes: 1 }) });
  events.say({ message: sent("cog", "mine", 13), agent: agent("cog", { chat_changes: 2 }) });
  await settle();
  answers["GET /agents/cog/messages"] = () => [sent("cog", "theirs", 12), sent("cog", "mine", 13)];
  await store.loadMessages("cog");
  assert.deepEqual(store.useMessages("cog").map((message) => message.id), ["theirs", "mine"]);
  store.stopSync();
});

test("a chat holds what was fetched and said of it only while it is on screen, and its newest page is what is saved", async (t) => {
  const { store, answers, streams, heard, asked, savedNow } = app(t);
  const ids = (messages: Message[]) => messages.map((message) => message.id);
  answers["GET /agents"] = () => [agent("mochi")];
  answers["GET /agents/mochi/messages"] = () => said(250, 300);
  for (const oldest of [250, 200, 150, 100, 50]) answers[`GET /agents/mochi/messages?before=m${oldest}`] = () => said(oldest - PAGE, oldest);
  const events = stream();
  streams.push(() => events.response);
  store.startSync();
  await settle();

  // A chat is opened and paged back to its beginning, and a long turn's messages come over the stream.
  store.useMessages("mochi");
  const close = heard.changed(() => {});
  await store.loadMessages("mochi");
  for (let page = 0; page < 5; page++) assert.equal(await store.loadOlder("mochi"), true);
  said(300, 400).forEach((message, index) => events.say({ message, agent: agent("mochi", { chat_changes: index + 1 }) }));
  await settle();
  assert.deepEqual(ids(store.useMessages("mochi")), ids(said(0, 400)));
  assert.deepEqual(ids(savedNow().messages.mochi), ids(said(350, 400)));

  // Closed, it goes back to its newest page, and what comes then takes the place of the oldest.
  close();
  assert.deepEqual(ids(store.useMessages("mochi")), ids(said(350, 400)));
  events.say({ message: row("m400", { order: 400, created_at: 400 }), agent: agent("mochi", { chat_changes: 101 }) });
  const fetches = () => asked().filter((call) => call === "GET /agents/mochi/messages").length;
  await settle();
  await store.loadMessages("mochi");
  assert.equal(fetches(), 1);
  // A message from before that page that changes, as one sent again, is no new message at the chat's end, though it was made in the same millisecond as the oldest message the chat holds. The chat has no place for it.
  events.say({ message: row("m10", { order: 10, created_at: 351, status: "queued" }), agent: agent("mochi", { chat_changes: 102 }) });
  await settle();
  assert.deepEqual(ids(store.useMessages("mochi")), ids(said(351, 401)));
  assert.deepEqual(ids(savedNow().messages.mochi), ids(said(351, 401)));
  // A new message goes at the chat's end, though the computer's clock went back before it was made.
  events.say({ message: row("m401", { order: 401, created_at: 5 }), agent: agent("mochi", { chat_changes: 103 }) });
  await settle();
  assert.deepEqual(ids(store.useMessages("mochi")), ids(said(352, 402)));
  // The message the chat had no place for left it behind its count, so it is fetched again when it is next opened.
  answers["GET /agents/mochi/messages"] = () => [...said(352, 401), row("m401", { order: 401, created_at: 5 })];
  await store.loadMessages("mochi");
  assert.equal(fetches(), 2);
  store.stopSync();
});

test("a store that starts from a copy with more than a page of a chat holds its newest page", async (t) => {
  const { store } = app(t, { messages: { mochi: Array.from({ length: PAGE + 10 }, (_, index) => row(`m${index}`)) } });
  assert.deepEqual([store.useMessages("mochi").length, store.useMessages("mochi")[0].id], [PAGE, "m10"]);
});

test("clearing the store lets go of everything it kept", async (t) => {
  const { store, savedNow } = app(t, { agents: [agent("mochi")], messages: { mochi: [row("hello")] }, pending: { mochi: { muted: true } } });
  store.clear();
  assert.deepEqual([store.useAgents(), store.useMessages("mochi"), store.useOnline()], [[], [], true]);
  assert.deepEqual(savedNow(), { agents: [], messages: {}, caughtUp: {}, avatars: [], about: {}, usage: null, catalogs: {}, connections: null, facts: null, commitments: null, pinned: {}, pending: {} });
});

test("an agent's page lists a suggestion the person starts as its work, and follows where the work stands", async (t) => {
  const { store, answers, streams } = app(t);
  const events = stream();
  streams.push(() => events.response);
  const offered = (ask: Message["ask"], status: Message["status"]) =>
    row("Reply to the plumber", { ask, status, interim: true, question: { kind: "work", title: "Suggestion", what: "Reply to the plumber", facts: [], detail: "Draft a yes." } });
  answers["GET /agents"] = () => [agent("mochi")];
  answers["GET /agents/mochi/about"] = () => ({ instructions: "", memories: [], jobs: [], work: [] });
  store.startSync();
  await settle();
  await store.loadAbout("mochi");

  // Offered, it is no work yet. Started, it is listed, and the list follows it to its end.
  events.say({ message: offered("waiting", "done"), agent: agent("mochi", { chat_changes: 1 }) });
  await settle();
  assert.deepEqual(store.useAbout("mochi")?.work, []);
  events.say({ message: offered("allowed", "running"), agent: agent("mochi", { chat_changes: 2 }) });
  await settle();
  assert.deepEqual(store.useAbout("mochi")?.work.map((work) => work.status), ["running"]);
  events.say({ message: offered("allowed", "done"), agent: agent("mochi", { chat_changes: 3 }) });
  await settle();
  assert.deepEqual(store.useAbout("mochi")?.work.map((work) => work.status), ["done"]);
  store.stopSync();
});

test("saving the shared memory shows it as the computer kept it on every agent's page the app has", async (t) => {
  const { store, calls, answers } = app(t);
  answers["GET /agents/mochi/about"] = () => ({ instructions: "", memories: [], shared_memory: "", jobs: [], work: [] });
  answers["GET /agents/cog/about"] = () => ({ instructions: "", memories: [], shared_memory: "", jobs: [], work: [] });
  answers["PUT /shared-memory"] = () => ({ text: "I live in Melbourne." });
  await store.loadAbout("mochi");
  await store.loadAbout("cog");
  assert.equal(await store.saveSharedMemory(" I live in Melbourne. ", ""), "I live in Melbourne.");
  assert.deepEqual(calls.at(-1), { method: "PUT", path: "/shared-memory", body: { text: " I live in Melbourne. ", base: "" } });
  assert.deepEqual([store.useAbout("mochi")?.shared_memory, store.useAbout("cog")?.shared_memory], ["I live in Melbourne.", "I live in Melbourne."]);
});

test("a shared memory save the computer refuses because it changed elsewhere shows what it keeps now, even when the app missed that change", async (t) => {
  const { store, answers } = app(t);
  answers["GET /agents/mochi/about"] = () => ({ instructions: "", memories: [], shared_memory: "", jobs: [], work: [] });
  answers["PUT /shared-memory"] = () => {
    throw new ApiError("Shared memory changed elsewhere.", 409, { error: "Shared memory changed elsewhere.", text: "I live in Sydney." });
  };
  await store.loadAbout("mochi");
  await assert.rejects(store.saveSharedMemory("I live in Perth.", ""), { status: 409, message: "Shared memory changed elsewhere." });
  assert.equal(store.useAbout("mochi")?.shared_memory, "I live in Sydney.");
});

test("an agent's page takes the answer to what it asked for last, so an older one that comes late is dropped", async (t) => {
  const { store, answers } = app(t);
  const page = (status: Message["status"]) => ({ instructions: "", memories: [], jobs: [], work: [row("Write a haiku", { ask: "allowed", status })] });
  // The page is asked for as the work starts and again as it ends, and the first answer comes last.
  let first!: (about: unknown) => void;
  answers["GET /agents/mochi/about"] = () => new Promise((resolve) => (first = resolve));
  const started = store.loadAbout("mochi");
  await settle();
  answers["GET /agents/mochi/about"] = () => page("done");
  await store.loadAbout("mochi");
  first(page("running"));
  await started;
  assert.deepEqual(store.useAbout("mochi")?.work.map((work) => work.status), ["done"]);
});

test("a job saved before its agent's page has come shows once the page comes, though the first answer was asked for before the save", async (t) => {
  const { store, answers } = app(t);
  const plants = { id: "plants", agent_id: "mochi", title: "Plants", what: "Water them.", schedule: { type: "every", minutes: 60 }, enabled: true, next_at: 1, created_at: 0, last_run_at: null, last_run_status: "never", last_run_error: null, run_count: 0 };
  let first!: (about: unknown) => void;
  answers["GET /agents/mochi/about"] = () => new Promise((resolve) => (first = resolve));
  const opened = store.loadAbout("mochi");
  await settle();
  answers["POST /agents/mochi/jobs"] = () => plants;
  answers["GET /agents/mochi/about"] = () => ({ instructions: "", memories: [], jobs: [plants], work: [] });
  await store.saveJob("mochi", { title: "Plants", what: "Water them.", schedule: { type: "every", minutes: 60 } });
  await settle();
  first({ instructions: "", memories: [], jobs: [], work: [] });
  await opened;
  assert.deepEqual(store.useAbout("mochi")?.jobs.map((job) => job.title), ["Plants"]);
});

test("retrying an earlier failed upload uses its own send ID and keeps the new draft", async (t) => {
  const { store, answers, calls } = app(t);
  const first = Promise.withResolvers<Message>();
  answers["POST /agents/mochi/messages"] = () => first.promise;
  store.updateDraft("mochi", { text: "one", files: ["a"], replyTo: row("old") });
  const sending = store.send("mochi", async (message) => {
    assert.match(message, /one/);
    return true;
  });
  store.updateDraft("mochi", { text: "two" });
  answers["POST /agents/mochi/messages"] = () => row("one", { sender: "person" });
  first.reject(new ApiError("Lost first", 0));
  assert.equal(await sending, true);
  assert.deepEqual([...(calls[0].body as FormData)], [...(calls[1].body as FormData)]);
  assert.equal(store.useDraft("mochi", "text"), "two");
});

test("a silent connection recovers while the chat stays open", async (t) => {
  const { store, answers, streams, opened, tick } = app(t);
  const events = stream();
  streams.push(() => events.response, () => stream().response);
  answers["GET /agents"] = () => [agent("mochi")];
  store.startSync();
  await settle();
  tick(KEEPALIVE_MS);
  events.write("event: ping\ndata: \n\n");
  await settle();
  tick(KEEPALIVE_MS);
  assert.equal(events.closed(), false);
  tick(10_000);
  await settle();
  assert.equal(events.closed(), true);
  assert.equal(store.useOnline(), false);
  answers["GET /agents"] = () => [agent("mochi", { unread: 1 })];
  tick(1000);
  await settle();
  assert.equal(opened.length, 2);
  assert.equal(store.useAgent("mochi")?.unread, 1);
  assert.equal(store.useOnline(), true);
  store.stopSync();
});

test("a late refusal from a replaced connection cannot unpair a reconnected phone", async (t) => {
  const { store, answers, streams, heard } = app(t);
  const late = Promise.withResolvers<Response>();
  const current = stream();
  streams.push(() => late.promise, () => current.response);
  answers["GET /agents"] = () => [];
  store.startSync();
  heard.front(true);
  await settle();
  late.resolve(new Response(null, { status: 401, headers: { [CONTRACT_HEADER]: String(CONTRACT_VERSION) } }));
  await settle();
  assert.equal(heard.refused, 0);
  assert.equal(current.closed(), false);
  store.stopSync();
});

test("a read receipt that arrives after a new message leaves its unread count intact", async (t) => {
  const { store, answers, streams } = app(t);
  const events = stream();
  streams.push(() => events.response);
  answers["GET /agents"] = () => [agent("mochi", { unread: 1 })];
  const receipt = Promise.withResolvers<AgentWithLatest>();
  answers["POST /agents/mochi/read"] = () => receipt.promise;
  store.startSync();
  await settle();
  store.markRead("mochi");
  const next = agent("mochi", { read_at: 5, unread: 1, chat_changes: 1, latest: row("next") });
  events.say({ agent: next, message: next.latest });
  await settle();
  receipt.resolve(agent("mochi", { read_at: 5 }));
  await settle();
  assert.deepEqual(store.useAgent("mochi"), next);
  store.stopSync();
});

test("a shared memory edit on another device survives a late agent page and a late save", async (t) => {
  const { store, answers, streams } = app(t);
  const events = stream();
  streams.push(() => events.response);
  answers["GET /agents"] = () => [agent("mochi")];
  store.startSync();
  await settle();
  const old = Promise.withResolvers<unknown>();
  const saving = Promise.withResolvers<unknown>();
  answers["GET /agents/mochi/about"] = () => old.promise;
  answers["PUT /shared-memory"] = () => saving.promise;
  const refresh = store.loadAbout("mochi");
  const save = store.saveSharedMemory("First", "");
  events.say({ shared_memory: "Second" });
  await settle();
  old.resolve({ instructions: "", memories: [], jobs: [], work: [], shared_memory: "" });
  saving.resolve({ text: "First" });
  await Promise.all([refresh, save]);
  assert.equal(store.useAbout("mochi")?.shared_memory, "Second");
  events.say({ shared_memory: "" });
  await settle();
  assert.equal(store.useAbout("mochi")?.shared_memory, "");
  store.stopSync();
});

test("the schedule follows other devices, fast runs and missed changes without polling", async (t) => {
  const { store, answers, heard, streams, tick, asked } = app(t);
  const events = stream();
  streams.push(() => events.response, () => stream().response);
  answers["GET /agents"] = () => [agent("mochi")];
  const page = { instructions: "", memories: [], jobs: [], work: [] };
  answers["GET /agents/mochi/about"] = () => page;
  store.startSync();
  await settle();
  await store.loadAbout("mochi");
  const jobs = () => store.useAbout("mochi")?.jobs;
  assert.deepEqual(jobs(), []);
  const close = heard.changed(() => {});
  const job = { id: "invoice", agent_id: "mochi", title: "Invoice", what: "Check", enabled: true, schedule: { type: "daily" as const, time: "09:00" }, created_at: 1, next_at: 2, last_run_at: null, last_run_status: "never" as const, last_run_error: null, run_count: 0 };
  const old = Promise.withResolvers<unknown>();
  answers["GET /agents/mochi/about"] = () => old.promise;
  const refresh = store.loadAbout("mochi");
  events.say({ job });
  await settle();
  assert.deepEqual(jobs(), [job]);
  const started = Promise.withResolvers<unknown>();
  answers["POST /agents/mochi/jobs/invoice/run"] = () => started.promise;
  const run = store.runJob("mochi", job.id);
  events.say({ job: { ...job, last_run_status: "running" } });
  await settle();
  assert.equal(jobs()?.[0].last_run_status, "running");
  const done = { ...job, last_run_status: "succeeded" as const, run_count: 1 };
  events.say({ job: done });
  await settle();
  started.resolve({});
  await run;
  old.resolve({ ...page, jobs: [job] });
  await refresh;
  assert.deepEqual(jobs(), [done]);
  events.say({ removedJob: job.id, agentId: "mochi" });
  await settle();
  assert.deepEqual(jobs(), []);
  tick(10_000);
  assert.equal(asked().filter((path) => path.endsWith("/about")).length, 2);
  answers["GET /agents/mochi/about"] = () => ({ ...page, jobs: [job] });
  heard.front(true);
  await settle();
  assert.deepEqual(jobs(), [job]);
  close();
  store.stopSync();
});

test("text and quotes survive closing the app and a send interrupted before its receipt keeps its ID", async (t) => {
  const first = app(t);
  const question = row("Which invoice?");
  first.store.updateDraft("mochi", { text: "December", replyTo: question });
  first.tick(300);
  const second = first.restart();
  assert.equal(second.store.useDraft("mochi", "text"), "December");
  assert.deepEqual(second.store.useDraft("mochi", "replyTo"), question);
  second.answers["POST /agents/mochi/messages"] = () => new Promise(() => {});
  void second.store.send("mochi");
  const third = second.restart();
  assert.deepEqual(third.asked(), []);
  third.answers["POST /agents/mochi/messages"] = () => row("December");
  await third.store.send("mochi");
  assert.deepEqual([...(third.calls[0].body as FormData)], [...(second.calls[0].body as FormData)]);
  assert.equal(third.restart().store.useDraft("mochi", "text"), "");
});

test("an old receipt leaves newer writing on disk and unpairing clears it immediately", async (t) => {
  const { store, answers, restart, tick } = app(t);
  const sent = Promise.withResolvers<Message>();
  answers["POST /agents/mochi/messages"] = () => sent.promise;
  store.updateDraft("mochi", { text: "Hello" });
  const sending = store.send("mochi");
  store.updateDraft("mochi", { text: "Next" });
  store.updateDraft("cog", { text: "See attached" });
  tick(300);
  store.updateDraft("cog", { files: ["a.png"] });
  sent.resolve(row("Hello"));
  await sending;
  const reopened = restart().store;
  assert.equal(reopened.useDraft("mochi", "text"), "Next");
  assert.equal(reopened.useDraft("cog", "text"), "");
  reopened.clear();
  assert.equal(restart().store.useDraft("mochi", "text"), "");
});

test("two failed sends each get a retry decision without replacing the next draft", async (t) => {
  const { store, answers, calls } = app(t);
  const failures = [Promise.withResolvers<Message>(), Promise.withResolvers<Message>()];
  const prompts: string[] = [];
  const first = Promise.withResolvers<boolean>();
  const retry = (detail: string) => {
    prompts.push(detail);
    return prompts.length === 1 ? first.promise : Promise.resolve(true);
  };
  const send = (index: number) => {
    answers["POST /agents/mochi/messages"] = () => failures[index].promise;
    store.updateDraft("mochi", { text: `note ${index}`, files: [`file${index}`] });
    return store.send("mochi", retry);
  };
  const a = send(0);
  const b = send(1);
  store.updateDraft("mochi", { text: "next" });
  answers["POST /agents/mochi/messages"] = () => row("received");
  for (const send of failures) send.reject(new ApiError("Offline", 0));
  await settle();
  assert.equal(prompts.length, 1);
  first.resolve(true);
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
  assert.match(prompts[1], /note 1/);
  for (const i of [0, 1]) assert.deepEqual([...(calls[i].body as FormData)], [...(calls[i + 2].body as FormData)]);
  assert.equal(store.useDraft("mochi", "text"), "next");
});

test("saving instructions updates only that agent, syncs 409 conflicts, and preserves newer stream edits", async (t) => {
  const { store, calls, answers, streams } = app(t);
  const events = stream();
  streams.push(() => events.response);
  answers["GET /agents"] = () => [agent("mochi"), agent("cog")];
  answers["GET /agents/mochi/about"] = () => ({ instructions: "Old", memories: [], jobs: [], work: [] });
  answers["GET /agents/cog/about"] = () => ({ instructions: "Cog role", memories: [], jobs: [], work: [] });
  store.startSync();
  await settle();
  await store.loadAbout("mochi");
  await store.loadAbout("cog");

  answers["PUT /agents/mochi/instructions"] = () => ({ text: "Watch flights." });
  assert.equal(await store.saveInstructions("mochi", " Watch flights. ", "Old"), "Watch flights.");
  assert.deepEqual(calls.at(-1), { method: "PUT", path: "/agents/mochi/instructions", body: { text: " Watch flights. ", base: "Old" } });
  assert.deepEqual([store.useAbout("mochi")?.instructions, store.useAbout("cog")?.instructions], ["Watch flights.", "Cog role"]);

  answers["PUT /agents/mochi/instructions"] = () => {
    throw new ApiError("Changed elsewhere.", 409, { error: "Changed elsewhere.", text: "From phone." });
  };
  await assert.rejects(store.saveInstructions("mochi", "Mine", "Watch flights."), { status: 409 });
  assert.equal(store.useAbout("mochi")?.instructions, "From phone.");

  // A stream edit that lands while loadAbout and saveInstructions are in flight wins over both stale answers.
  const oldPage = Promise.withResolvers<unknown>();
  const oldSave = Promise.withResolvers<unknown>();
  answers["GET /agents/mochi/about"] = () => oldPage.promise;
  answers["PUT /agents/mochi/instructions"] = () => oldSave.promise;
  const refresh = store.loadAbout("mochi");
  const saving = store.saveInstructions("mochi", "Draft", "From phone.");
  events.say({ agentId: "mochi", instructions: "Latest from Mac." });
  await settle();
  oldPage.resolve({ instructions: "Stale page", memories: [], jobs: [], work: [] });
  oldSave.resolve({ text: "Draft" });
  await Promise.all([refresh, saving]);
  assert.equal(store.useAbout("mochi")?.instructions, "Latest from Mac.");
  store.stopSync();
});

test("private answers go straight to the waiting card and stay out of cached chats and drafts", async (t) => {
  const card = row("private", { ask: "waiting", question: { kind: "secret", title: "Private request", what: "Enter a code", facts: [], detail: "" } });
  const { store, answers, savedNow } = app(t, { agents: [agent("mochi")], messages: { mochi: [card] } });
  answers["POST /agents/mochi/asks/private"] = ({ body }) => {
    assert.deepEqual(body, { secret: "one-time-value" });
    return { ...card, ask: "allowed" };
  };
  await store.answerAsk(card, { secret: "one-time-value" });
  assert.equal(store.useMessages("mochi")[0].ask, "allowed");
  assert.equal(JSON.stringify(savedNow()).includes("one-time-value"), false);
});

test("Send waits for the model change and restores the draft if it cannot be confirmed", async (t) => {
  const { store, answers, calls } = app(t, { agents: [agent("mochi")] });
  const patch = Promise.withResolvers<AgentWithLatest>();
  answers["PATCH /agents/mochi"] = () => patch.promise;
  answers["POST /agents/mochi/messages"] = () => row("hello", { sender: "person" });
  store.updateDraft("mochi", { text: "hello" });
  const change = store.changeAgent("mochi", { provider: "codex", model: "sol" });
  const send = store.send("mochi");
  await settle();
  assert.deepEqual(calls.map(({ method }) => method), ["PATCH"]);
  patch.resolve(agent("mochi", { provider: "codex", model: "sol" }));
  await change;
  assert.equal(await send, true);
  answers["PATCH /agents/mochi"] = () => { throw new ApiError("Offline", 0); };
  await store.changeAgent("mochi", { model: "luna" });
  store.updateDraft("mochi", { text: "later" });
  await assert.rejects(store.send("mochi"), /confirm the model/);
  assert.equal(store.useDraft("mochi", "text"), "later");
  assert.equal(calls.filter(({ method }) => method === "POST").length, 1);
});

test("Send again and a new draft wait through a rejected model change until the picker rolls back", async (t) => {
  const { store, answers, calls } = app(t, { agents: [agent("mochi")] });
  const patch = Promise.withResolvers<AgentWithLatest>();
  const refresh = Promise.withResolvers<AgentWithLatest[]>();
  answers["PATCH /agents/mochi"] = () => patch.promise;
  answers["GET /agents"] = () => refresh.promise;
  const change = store.changeAgent("mochi", { model: "other" });
  const retry = store.resend(row("failed", { sender: "person", status: "failed" }));
  await settle();
  assert.deepEqual(calls.map(({ method }) => method), ["PATCH"]);
  patch.reject(new ApiError("No such model.", 400));
  await settle();
  store.updateDraft("mochi", { text: "wait" });
  const send = store.send("mochi");
  assert.equal(store.useAgent("mochi")?.model, "other");
  const rejected = Promise.all([change, retry, send].map((action) => assert.rejects(action, /No such model/)));
  refresh.resolve([agent("mochi")]);
  await rejected;
  assert.deepEqual(calls.map(({ method }) => method), ["PATCH", "GET"]);
  assert.equal(store.useAgent("mochi")?.model, "opus");
  assert.equal(store.useDraft("mochi", "text"), "wait");
});

test("a failed pin cannot roll back the next reply and a late list cannot undo a pin", async (t) => {
  const { store, answers, streams } = app(t, { agents: [agent("mochi")], messages: { mochi: [row("first")] }, caughtUp: { mochi: 0 } });
  const events = stream();
  streams.push(() => events.response);
  answers["GET /agents"] = () => [agent("mochi")];
  store.startSync();
  await settle();
  const late = Promise.withResolvers<Message>();
  answers["POST /agents/mochi/messages/first/pin"] = () => late.promise;
  const pending = store.togglePin("mochi", "first", true);
  events.say({ agent: agent("mochi", { chat_changes: 1 }), message: row("second", { order: 1 }) });
  await settle();
  late.reject(new Error("offline"));
  await assert.rejects(pending, /offline/);
  assert.deepEqual(store.useMessages("mochi").map(m => m.body), ["first", "second"]);
  const old = Promise.withResolvers<Message[]>();
  answers["GET /agents/mochi/pinned"] = () => old.promise;
  const list = store.loadPinned("mochi");
  const pinned = row("first", { pinned: true });
  answers["GET /agents/mochi/pinned"] = () => [pinned];
  events.say({ agent: agent("mochi", { chat_changes: 2 }), message: pinned });
  await settle();
  old.resolve([]);
  await list;
  assert.deepEqual(store.usePinned("mochi"), [pinned]);
  store.stopSync();
});

test("late fact and commitment saves cannot put another computer's data into a cleared store", async (t) => {
  const { store, answers } = app(t);
  const saving = Promise.withResolvers<object>();
  answers["POST /facts"] = answers["POST /commitments"] = () => saving.promise;
  const writes = [store.saveFact({ key: "Drink", value: "Tea" }), store.addCommitment({ title: "Buy tea" })];
  store.clear();
  saving.resolve({ id: "old" });
  await Promise.all(writes);
  assert.equal(store.useCommitments(), null);
  assert.equal(store.useFacts(), null);
});

test("Google replies and account details stay live, and only chats missing replies need to catch up after restart", async (t) => {
  const ordinary = row("hello");
  const reply = {
    ...row("private body", {
      id: "reply", order: 1, pinned: true, attachments: ["private.pdf"], ask: "allowed",
      question: { kind: "work", title: "Suggestion", what: "private title", facts: [], detail: "private detail" },
    }),
    google: true as const,
  };
  const mochi = agent("mochi", { chat_changes: 2, latest: reply, attention: reply, result: reply, work: [reply] });
  const cog = agent("cog", { chat_changes: 1 });
  const connected = { ...gmail, account: "private@example.com", accounts: [{ account: "private@example.com" }, { account: "second@example.com" }] };
  const first = app(t, { messages: { mochi: [], cog: [row("hi", { agent_id: "cog" })] }, caughtUp: { cog: 1 } });
  const responses = {
    "GET /connections": () => [connected],
    "GET /agents": () => [mochi, cog],
    "GET /agents/mochi/messages": () => [ordinary, reply],
    "GET /agents/mochi/pinned": () => [reply, ordinary],
    "GET /agents/mochi/about": () => ({ instructions: "", memories: [], jobs: [], work: [reply, ordinary] }),
  };
  Object.assign(first.answers, responses);
  first.streams.push(() => stream().response);
  first.store.startSync();
  await settle();
  await first.store.loadAbout("mochi");
  await first.store.loadPinned("mochi");
  first.store.updateDraft("mochi", { text: "My answer", replyTo: reply });
  const saved = first.savedNow();
  assert.doesNotMatch(JSON.stringify(saved), /private|second@example/);
  assert.deepEqual(saved.caughtUp, { cog: 1 });
  assert.deepEqual(saved.messages.mochi, [ordinary]);
  assert.deepEqual(saved.pinned.mochi, [ordinary]);
  assert.deepEqual(saved.about.mochi.work, [ordinary]);
  assert.deepEqual(saved.agents[0], agent("mochi", { chat_changes: 2, attention: null, result: null }));
  assert.deepEqual(first.store.useAgent("mochi"), mochi);
  assert.deepEqual(first.store.useConnections(), [connected]);
  assert.deepEqual(first.store.useAbout("mochi")?.work, [reply, ordinary]);
  first.store.stopSync();

  const second = first.restart();
  assert.deepEqual(second.store.useMessages("mochi"), [ordinary]);
  assert.equal(second.store.useDraft("mochi", "text"), "My answer");
  assert.doesNotMatch(JSON.stringify(second.store.useDraft("mochi", "replyTo")), /private/);
  assert.equal(second.store.useConnections(), null);
  Object.assign(second.answers, responses);
  const events = stream();
  second.streams.push(() => events.response);
  second.store.startSync();
  await settle();
  assert.deepEqual(second.asked().filter((path) => path.endsWith("/messages")), ["GET /agents/mochi/messages"]);
  assert.deepEqual(second.store.useMessages("mochi"), [ordinary, reply]);
  assert.deepEqual(second.store.usePinned("mochi"), [reply, ordinary]);
  assert.deepEqual(second.store.useDraft("mochi", "replyTo"), reply);
  assert.deepEqual(second.store.useConnections(), [connected]);
  await second.store.loadAbout("mochi");

  const removed = row("Reply removed", { id: reply.id, order: 1, pinned: true });
  events.say({ agent: agent("mochi", { chat_changes: 3, latest: removed }), message: removed });
  await settle();
  assert.deepEqual(second.store.usePinned("mochi"), [removed, ordinary]);
  assert.deepEqual(second.store.useMessages("mochi"), [ordinary, removed]);
  assert.deepEqual(second.store.useAbout("mochi")?.work, [ordinary]);
  assert.deepEqual(second.store.useDraft("mochi", "replyTo"), removed);
  assert.equal(second.savedNow().caughtUp.mochi, 3);
  second.store.stopSync();
});

test("an interrupted reply to Google content preserves the send and reply IDs without saving the quote", async (t) => {
  const first = app(t);
  const reply = { ...row("private reply", { id: "reply" }), google: true as const };
  first.store.updateDraft("mochi", { text: "Thanks", replyTo: reply });
  first.answers["POST /agents/mochi/messages"] = () => new Promise(() => {});
  void first.store.send("mochi");
  const second = first.restart();
  assert.doesNotMatch(JSON.stringify(second.store.useDraft("mochi", "replyTo")), /private/);
  second.answers["POST /agents/mochi/messages"] = () => row("Thanks");
  await second.store.send("mochi");
  assert.equal((second.calls[0].body as FormData).get("replyTo"), "reply");
  assert.deepEqual([...(first.calls[0].body as FormData)], [...(second.calls[0].body as FormData)]);
});

test("late chat, work and pin requests cannot restore a Google reply after removal", async (t) => {
  const { store, answers, streams } = app(t);
  const reply = { ...row("private reply", { id: "reply", pinned: true }), google: true as const };
  const removed = row("Removed", { id: reply.id, pinned: true });
  const events = stream();
  streams.push(() => events.response);
  answers["GET /agents"] = () => [agent("mochi")];
  store.startSync();
  await settle();
  const old = Promise.withResolvers<Message[]>();
  answers["GET /agents/mochi/messages"] = () => old.promise;
  answers["GET /agents/mochi/pinned"] = () => old.promise;
  answers["GET /agents/mochi/about"] = async () => ({ instructions: "", jobs: [], memories: [], work: await old.promise });
  const loads = [store.loadMessages("mochi"), store.loadPinned("mochi"), store.loadAbout("mochi")];
  answers["GET /agents/mochi/pinned"] = () => [removed];
  events.say({ agent: agent("mochi", { chat_changes: 1 }), message: removed });
  await settle();
  old.resolve([reply]);
  await Promise.all(loads);
  assert.deepEqual(store.useMessages("mochi"), [removed]);
  assert.deepEqual(store.usePinned("mochi"), [removed]);
  assert.deepEqual(store.useAbout("mochi")?.work, []);
  store.stopSync();
});

test("a cache that contains connected Google accounts drops their details and rechecks unmarked messages", async (t) => {
  const connected = { ...gmail, account: "me@example.com", accounts: [{ account: "me@example.com" }] };
  const ordinary = row("hello");
  const { store, savedNow, answers, streams } = app(t, { connections: [connected], messages: { mochi: [ordinary] }, caughtUp: { mochi: 1 } });
  assert.equal(savedNow().connections, null);
  assert.deepEqual(store.useMessages("mochi"), [ordinary]);
  const reply = { ...row("private", { id: "reply", pinned: true }), google: true as const };
  answers["GET /agents"] = () => [agent("mochi", { chat_changes: 1 })];
  answers["GET /agents/mochi/messages"] = () => [ordinary, reply];
  answers["GET /agents/mochi/pinned"] = () => [reply];
  const events = stream();
  streams.push(() => events.response);
  store.startSync();
  await settle();
  await store.loadPinned("mochi");
  assert.deepEqual(store.useMessages("mochi"), [ordinary, reply]);
  const removed = row("Removed", { id: reply.id, pinned: true });
  events.say({ agent: agent("mochi", { chat_changes: 1 }), message: removed });
  await settle();
  assert.deepEqual(store.usePinned("mochi"), [removed]);
  assert.deepEqual(store.useMessages("mochi"), [ordinary, removed]);
  store.stopSync();
});

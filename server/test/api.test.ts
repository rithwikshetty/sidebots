import { mcpCall, mcpReply } from "./workspace.ts";
import { test, type TestContext } from "node:test";
import type { spawn } from "node:child_process";
import { createDecipheriv, createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { z } from "zod";
import { makeZip } from "./zip.ts";
import { googleSource, openStore } from "../src/store.ts";
import { keepMacAwake } from "../src/awake.ts";
import { createConnections } from "../src/connections.ts";
import { addFirstAgent, createQueue, runTool, toolsFor, type Driver, type Turn, type TurnResult } from "../src/runner.ts";
import { claude } from "../src/claude.ts";
import { codex } from "../src/codex.ts";
import { createApi } from "../src/api.ts";
import { CONNECTIONS, CONTRACT_VERSION, MESSAGE_BYTES, type AgentWithLatest, type Day, type Job, type Limit, type Message, type Question, type Used } from "../src/contract.ts";
import { startPush, type Ended, type Notice, type Sealed } from "../src/push.ts";

/** A turn's reply, as a fake provider gives it. No reply means the fake gave its replies itself. */
type Answer = TurnResult & { reply?: string };

/** Waits until push has told the phones of what came, which it does a moment after, and at once in these tests. */
const pushed = () => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * A Sidebots whose turns `answer` runs instead of Claude Code and Codex,
 * which still word the failures. Claude Code forgets the sessions too. The
 * fake reads the turn's first message, then replies to it. With `starts`,
 * the turn waits for it before it reads the message, as a provider's turn
 * takes a moment to start. Asked where a plan's limits stand, either answers
 * as `plan.limits` does. What Sidebots asks Google, `web.request` answers.
 */
function setup(answer: (turn: Turn) => Promise<Answer>, now: () => number = Date.now, starts?: (turn: Turn) => Promise<void>, keepAwake?: ReturnType<typeof keepMacAwake>) {
  const runTurn = async (turn: Turn): Promise<TurnResult> => {
    if (starts) await starts(turn);
    turn.seen([turn.prompt.id]);
    const { reply: text, ...result } = await answer(turn);
    if (text !== undefined) turn.replied(text, [turn.prompt.id]);
    return result;
  };
  const home = mkdtempSync(join(tmpdir(), "sidebots-test-"));
  const store = openStore(home);
  store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.addPerson({ name: "Robin", provider: "claude", configDir: "/config/robin" });
  const plan = { models: (async () => []) as Driver["models"], limits: async (): Promise<Limit[] | null> => [] };
  const limits = () => plan.limits();
  const models: Driver["models"] = (...args) => plan.models(...args);
  const web = { request: async (_url: string, _init?: RequestInit): Promise<Response> => Response.json({}) };
  const connections = createConnections(store, { google: "sidebots-test.apps.googleusercontent.com" }, (url, init) => web.request(String(url), init), now);
  const queue = createQueue(store, { claude: { ...claude, runTurn, models, limits }, codex: { ...codex, runTurn, models, forget: () => undefined, limits } }, connections, now, keepAwake);
  const app = createApi(store, queue, connections, "Test computer", true);
  const notificationKeys = new Map<string, string>();
  /** Pairs another phone as the person, and returns what it sends with each request. */
  const pair = (name: string) => {
    const keys = store.pair(store.addPairing(store.personByName(name)!.id).code, `${name}'s phone`, "phone")!;
    notificationKeys.set(keys.key, keys.notificationKey);
    return { Authorization: `Bearer ${keys.key}` };
  };
  /** Opens a notice sealed for a phone, with that phone's notification key. */
  const open = (phone: { Authorization: string }, push: Sealed | Ended): Notice => {
    assert.ok("sealed" in push);
    const bytes = Buffer.from(push.sealed, "base64");
    const key = Buffer.from(notificationKeys.get(phone.Authorization.slice("Bearer ".length))!, "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString()) as Notice;
  };
  const phones = new Map<string, { Authorization: string }>();
  /** What the person's phone sends with each request. The phone pairs the first time it is used. */
  const phoneOf = (name: string) => phones.get(name) ?? phones.set(name, pair(name)).get(name)!;
  const call = async (who: string | { Authorization: string }, method: string, path: string, body?: unknown) => {
    const response = await app.request(path, {
      method,
      headers: { ...(typeof who === "string" ? phoneOf(who) : who), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() };
  };
  /** Sends a message the way the app does, as a form with any files. */
  const say = async (name: string, agentId: string, body: string, files: File[] = []) => {
    const form = new FormData();
    form.append("body", body);
    for (const file of files) form.append("files", file);
    const response = await app.request(`/agents/${agentId}/messages`, { method: "POST", headers: phoneOf(name), body: form });
    return { status: response.status, json: await response.json() };
  };
  return { home, store, queue, connections, plan, web, call, say, app, phoneOf, pair, open };
}

const reply = (text: string, sessionId = "session-1", contextTokens = 0, cost = 0, tokens = 0): Answer => ({ reply: text, sessionId, contextTokens, cost, tokens });

/** An ask to run a command, as a driver hands the runner one. */
const command = (detail: string, why?: string): Question => ({ kind: "command", title: "Run a command", what: "Clear the old folder", facts: [], detail, ...(why ? { why } : {}) });

const ME = "Alex";
const HER = "Robin";

test("a phone pairs once with a code, and only a paired phone is let in", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 16, 9, 0) });
  const { store, call, app } = setup(async () => reply("ok"));
  const alex = store.personByName(ME)!;
  const pairWith = async (code: string) => {
    const response = await app.request("/pair", {
      method: "POST",
      headers: { Authorization: `Pairing ${code}`, "Content-Type": "application/json", "Sidebots-Contract": String(CONTRACT_VERSION) },
      body: JSON.stringify({ name: "Alex's phone" }),
    });
    return { status: response.status, json: await response.json() };
  };

  assert.equal((await app.request("/agents")).status, 401);
  assert.equal((await call({ Authorization: "Bearer made-up" }, "GET", "/agents")).status, 401);
  assert.equal((await pairWith("made-up")).status, 401);

  const { code } = store.addPairing(alex.id);
  const paired = await pairWith(code);
  assert.equal(paired.status, 201);
  assert.equal(paired.json.machine, "Test computer");
  assert.equal((await pairWith(code)).status, 401);
  // The code works as a code only, and the key as a key only.
  assert.equal((await call({ Authorization: `Bearer ${code}` }, "GET", "/agents")).status, 401);
  assert.deepEqual((await call({ Authorization: `Bearer ${paired.json.key}` }, "GET", "/agents")).json, []);

  // Asked how it stands, the server answers a paired phone with nothing, and anyone with the version of the contract it speaks.
  const [known, unknown] = await Promise.all([paired.json.key, "made-up"].map((key) => app.request("/status", { headers: { Authorization: `Bearer ${key}` } })));
  assert.deepEqual([known.status, await known.text(), unknown.status], [204, "", 401]);
  for (const answer of [known, unknown]) assert.equal(answer.headers.get("Sidebots-Contract"), String(CONTRACT_VERSION));

  const late = store.addPairing(alex.id);
  assert.equal(late.expiresAt, Date.now() + 10 * 60_000);
  t.mock.timers.tick(10 * 60_000);
  assert.equal((await pairWith(late.code)).status, 401);

  // A code made to work for longer pairs until its own time is up.
  const DAY = 24 * 60 * 60_000;
  const [used, unused] = [store.addPairing(alex.id, 14 * DAY), store.addPairing(alex.id, 14 * DAY)];
  t.mock.timers.tick(14 * DAY - 1);
  assert.equal((await pairWith(used.code)).status, 201);
  t.mock.timers.tick(1);
  assert.equal((await pairWith(unused.code)).status, 401);
});

test("a phone that pairs again with the key it had takes the place of its earlier pairing", async () => {
  const { store, call, pair, app } = setup(async () => reply("ok"));
  const alex = store.personByName(ME)!;
  /** Pairs as the app does, which sends the hash of the key it still holds from a pairing it lost. */
  const pairWith = async (code: string, lost?: string) => {
    const replaces = lost && createHash("sha256").update(lost).digest("hex");
    const response = await app.request("/pair", {
      method: "POST",
      headers: { Authorization: `Pairing ${code}`, "Content-Type": "application/json", "Sidebots-Contract": String(CONTRACT_VERSION) },
      body: JSON.stringify({ name: "iPhone", replaces }),
    });
    return { status: response.status, key: ((await response.json()) as { key?: string }).key };
  };
  const other = pair(ME);
  const lost = await pairWith(store.addPairing(alex.id).code);

  const again = await pairWith(store.addPairing(alex.id).code, lost.key);
  assert.equal((await call({ Authorization: `Bearer ${lost.key}` }, "GET", "/agents")).status, 401);
  assert.equal((await call({ Authorization: `Bearer ${again.key}` }, "GET", "/agents")).status, 200);
  assert.equal((await call(other, "GET", "/agents")).status, 200);
  assert.deepEqual(store.devices().map((device) => device.name), ["Alex's phone", "iPhone"]);

  // A key without a code that works replaces nothing.
  assert.equal((await pairWith("made-up", again.key)).status, 401);
  assert.equal((await call({ Authorization: `Bearer ${again.key}` }, "GET", "/agents")).status, 200);
});

test("the desktop app pairs as a desktop, a device that names no kind is a phone, and a kind the server doesn't know is refused before the code is used", async () => {
  const { store, call, app } = setup(async () => reply("ok"));
  const alex = store.personByName(ME)!;
  const pairAs = async (code: string, body: { name: string; kind?: string }) => {
    const response = await app.request("/pair", {
      method: "POST",
      headers: { Authorization: `Pairing ${code}`, "Content-Type": "application/json", "Sidebots-Contract": String(CONTRACT_VERSION) },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as { key?: string; error?: string } };
  };

  const desktop = await pairAs(store.addPairing(alex.id).code, { name: "Alex's Mac", kind: "desktop" });
  assert.equal(desktop.status, 201);
  assert.equal((await call({ Authorization: `Bearer ${desktop.json.key}` }, "GET", "/agents")).status, 200);
  assert.equal((await pairAs(store.addPairing(alex.id).code, { name: "iPhone" })).status, 201);
  assert.equal((await pairAs(store.addPairing(alex.id).code, { name: "iPad", kind: "phone" })).status, 201);

  const { code } = store.addPairing(alex.id);
  const refused = await pairAs(code, { name: "Watch", kind: "watch" });
  assert.equal(refused.status, 400);
  assert.equal(refused.json.error, "A device is a phone or a desktop.");
  assert.equal((await pairAs(code, { name: "iPhone 2" })).status, 201);

  assert.deepEqual(store.devices().map((device) => [device.name, device.kind]), [
    ["Alex's Mac", "desktop"],
    ["iPhone", "phone"],
    ["iPad", "phone"],
    ["iPhone 2", "phone"],
  ]);
  await pairAs(store.addPairing(alex.id, undefined, true).code, { name: "Local", kind: "desktop" });
  assert.deepEqual(store.devices().filter(device => device.remote).map(device => device.name), ["Alex's Mac"]);
});

test("a phone removed on the computer is refused from its next request, and the person's other phones stay paired", async () => {
  const { store, call, pair } = setup(async () => reply("ok"));
  const kept = pair(ME);
  const removed = pair(ME);
  const [, phone] = store.devices();

  assert.equal(store.removeDevice(phone.id)?.name, "Alex's phone");
  assert.equal(store.removeDevice(phone.id), undefined);
  assert.equal((await call(removed, "GET", "/agents")).status, 401);
  assert.equal((await call(kept, "GET", "/agents")).status, 200);
  assert.deepEqual(store.devices().map((device) => device.id), [store.deviceByKey(kept.Authorization.slice("Bearer ".length))!.id]);
});

test("a phone that unpairs itself is forgotten by the computer, and the person's other phones stay paired", async () => {
  const { store, call, pair } = setup(async () => reply("ok"));
  const kept = pair(ME);
  const leaving = pair(ME);
  await call(leaving, "PUT", "/push-token", { token: "ab".repeat(32), environment: "production" });

  assert.equal((await call(leaving, "DELETE", "/device")).status, 200);
  assert.equal((await call(leaving, "GET", "/agents")).status, 401);
  assert.equal((await call(kept, "GET", "/agents")).status, 200);
  assert.deepEqual(store.devices().map((device) => device.id), [store.deviceByKey(kept.Authorization.slice("Bearer ".length))!.id]);
  assert.deepEqual(store.pushTargetsFor(store.personByName(ME)!.id), []);
});

test("an app on another version of the contract can't pair, and its code still works once the versions match", async () => {
  const { store, app } = setup(async () => reply("ok"));
  const { code } = store.addPairing(store.personByName(ME)!.id);
  const pairAs = async (version?: number) => {
    const headers: Record<string, string> = { Authorization: `Pairing ${code}`, "Content-Type": "application/json" };
    if (version !== undefined) headers["Sidebots-Contract"] = String(version);
    const response = await app.request("/pair", { method: "POST", headers, body: JSON.stringify({ name: "Alex's phone" }) });
    return { status: response.status, version: response.headers.get("Sidebots-Contract"), json: await response.json() };
  };

  // An older app, a newer one, and one that sends no version. Each hears the server's version, so it can say which side to update.
  for (const version of [CONTRACT_VERSION - 1, CONTRACT_VERSION + 1, undefined]) {
    const refused = await pairAs(version);
    assert.equal(refused.status, 409);
    assert.equal(refused.version, String(CONTRACT_VERSION));
    assert.equal(refused.json.key, undefined);
  }
  // A phone is stored only as its code is used, so the code still pairing shows none was stored before.
  const paired = await pairAs(CONTRACT_VERSION);
  assert.equal(paired.status, 201);
  assert.equal(store.deviceByKey(paired.json.key)?.name, "Alex's phone");
});

test("every answer says which version of the contract the server speaks", async () => {
  const { store, app, phoneOf } = setup(async () => reply("ok"));
  const pairWith = (code: string) =>
    app.request("/pair", {
      method: "POST",
      headers: { Authorization: `Pairing ${code}`, "Content-Type": "application/json", "Sidebots-Contract": String(CONTRACT_VERSION) },
      body: JSON.stringify({ name: "Alex's phone" }),
    });
  const phone = phoneOf(ME);
  const events = await app.request("/events", { headers: phone });
  const answers = [
    await pairWith(store.addPairing(store.personByName(ME)!.id).code),
    await pairWith("made-up"),
    await app.request("/agents"),
    await app.request("/agents", { headers: phone }),
    await app.request("/agents/none/messages", { headers: phone }),
    await app.request("/nowhere", { headers: phone }),
    events,
  ];
  await events.body?.cancel();
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [201, 401, 401, 200, 404, 404, 200],
  );
  for (const answer of answers) assert.equal(answer.headers.get("Sidebots-Contract"), String(CONTRACT_VERSION));
});

test("a message gets the agent's reply, run in the agent's folder under its owner's login", async () => {
  const turns: Turn[] = [];
  const { store, queue, call, say } = setup(async (turn) => {
    turns.push(turn);
    return reply(`You said: ${turn.prompt.text}`);
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;

  const sent = await say(ME, agent.id, "hello");
  assert.equal(sent.status, 201);
  assert.equal(sent.json.status, "queued");
  await queue.kick(agent.id);

  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(
    messages.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]),
    [
      ["person", "hello", "done"],
      ["agent", "You said: hello", "done"],
    ],
  );
  assert.equal(turns[0].cwd, store.agentHome(agent.id));
  assert.equal(turns[0].configDir, "/config/alex");
  assert.equal(turns[0].sessionId, null);
  assert.match(readFileSync(join(store.agentHome(agent.id), "CLAUDE.md"), "utf8"), /You are Theo, one of Alex's agents/);
});

test("messages sent while the agent is busy run one at a time, in order, on the same session", async () => {
  let running = 0;
  let most = 0;
  const seen: [string, string | null][] = [];
  const { queue, call, say } = setup(async (turn) => {
    running++;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    seen.push([turn.prompt.text, turn.sessionId]);
    running--;
    return reply("ok");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Money", avatarId: "cog" })).json;

  for (const body of ["one", "two", "three"]) await say(ME, agent.id, body);
  await queue.kick(agent.id);

  assert.equal(most, 1);
  assert.deepEqual(seen, [
    ["one", null],
    ["two", "session-1"],
    ["three", "session-1"],
  ]);
});

test("a failed turn keeps the message and adds a note from Sidebots saying why", async () => {
  const { queue, call, say } = setup(async () => {
    throw new Error("Claude Code process exited with code 1");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;

  await say(ME, agent.id, "find me a flat");
  await queue.kick(agent.id);

  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(
    messages.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]),
    [
      ["person", "find me a flat", "failed"],
      ["sidebots", "Sidebots couldn't finish this. Claude Code process exited with code 1", "failed"],
    ],
  );
});

test("a turn that fails for a reason the person can fix says what to do on the computer, not in Claude Code", async () => {
  // Each turn fails with what the person's newest message says, which ends the prompt.
  const { queue, call, say } = setup(async (turn) => {
    throw new Error(turn.prompt.text.split("\n").at(-1));
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  const failures = [
    "Not logged in · Please run /login",
    "Invalid API key · Fix external API key",
    "You've hit your 5-hour limit · resets 3pm (Europe/London)",
    "Claude usage limit reached.",
  ];
  for (const failure of failures) {
    await say(ME, agent.id, failure);
    await queue.kick(agent.id);
  }

  const notices = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.filter((m: { sender: string }) => m.sender === "sidebots");
  assert.deepEqual(
    notices.map((m: { body: string }) => m.body),
    [
      "Sidebots couldn't finish this. Claude Code on your computer is signed out. Sign in to it there.",
      "Sidebots couldn't finish this. Anthropic refused your API key. Save a new one on your computer.",
      "Sidebots couldn't finish this. Your Claude usage limit is reached. It resets at 3pm (Europe/London).",
      "Sidebots couldn't finish this. Your Claude usage limit is reached. Try again once it resets.",
    ],
  );
});

test("a person with an API key has every turn, job and fresh start run on it, and the key reaches nothing the phone sees", async () => {
  const KEY = "sk-ant-robins-key";
  let time = new Date(2026, 10, 16, 9, 0).getTime();
  const turns: Turn[] = [];
  const { home, store, queue, call, say, phoneOf, open } = setup(async (turn) => {
    turns.push(turn);
    if (turn.prompt.text === "watch the price") turn.scheduleJob({ title: "Watch", what: "Check the price.", every_minutes: 5 });
    if (turn.prompt.text.endsWith("buy it")) throw new Error(`Anthropic refused ${KEY}.`);
    return reply("ok");
  }, () => time);
  store.setApiKey(store.personByName(HER)!.id, "claude", KEY);
  assert.equal(statSync(join(home, "api-keys.json")).mode & 0o777, 0o600);
  const notices: Notice[] = [];
  startPush(store, async (_device, notice) => {
    if ("sealed" in notice) notices.push(open(phoneOf(HER), notice));
    return "sent";
  }, 0);
  await call(HER, "PUT", "/push-token", { token: "c".repeat(64), environment: "production" });

  const hers = (await call(HER, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await say(HER, hers.id, "watch the price");
  await queue.kick(hers.id);
  time += 5 * 60_000;
  await queue.kick(hers.id);
  await call(HER, "POST", `/agents/${hers.id}/fresh-start`);
  await queue.kick(hers.id);
  await say(HER, hers.id, "buy it");
  await queue.kick(hers.id);

  // A message, a job's run, the save before a fresh start, and a turn that fails.
  assert.deepEqual(
    turns.map((turn) => [turn.prompt.text.slice(0, 20), turn.apiKey, turn.configDir]),
    [
      ["watch the price", KEY, "/config/robin"],
      ["This is a run of one", KEY, "/config/robin"],
      ["This session is abou", KEY, "/config/robin"],
      ["This is a fresh sess", KEY, "/config/robin"],
    ],
  );

  // Alex has no key, so his turns run on the login in his config folder.
  const mine = (await call(ME, "POST", "/agents", { name: "Gym", avatarId: "hop" })).json;
  await say(ME, mine.id, "hello");
  await queue.kick(mine.id);
  assert.deepEqual([turns[4].apiKey, turns[4].configDir], [undefined, "/config/alex"]);

  const messages = (await call(HER, "GET", `/agents/${hers.id}/messages`)).json;
  assert.equal(messages.at(-1).body, "Sidebots couldn't finish this. Anthropic refused your API key.");
  // The same notice goes to the chat list and to the phone as a notification.
  await pushed();
  const sent = [messages, (await call(HER, "GET", "/agents")).json, notices];
  assert.equal(JSON.stringify(sent).includes(KEY), false);

  // Without her key, her turns run on the login in her config folder.
  store.setApiKey(store.personByName(HER)!.id, "claude", null);
  await say(HER, hers.id, "hello again");
  await queue.kick(hers.id);
  assert.deepEqual([turns.at(-1)!.apiKey, turns.at(-1)!.configDir], [undefined, "/config/robin"]);
});

test("each person only reaches their own agents", async () => {
  const { call, say } = setup(async () => reply("ok"));
  const mine = (await call(ME, "POST", "/agents", { name: "Gym", avatarId: "hop" })).json;

  assert.deepEqual((await call(HER, "GET", "/agents")).json, []);
  assert.equal((await call(HER, "GET", `/agents/${mine.id}/messages`)).status, 404);
  assert.equal((await say(HER, mine.id, "hi")).status, 404);
});

test("the event stream carries the person's own messages and their status changes, and nobody else's", async () => {
  let finish!: () => void;
  const { queue, call, say, app, phoneOf } = setup(() => new Promise((resolve) => (finish = () => resolve(reply("done")))));
  const mine = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  const hers = (await call(HER, "POST", "/agents", { name: "Garden", avatarId: "moss" })).json;

  const response = await app.request("/events", { headers: phoneOf(ME) });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  await say(HER, hers.id, "not for you");
  await say(ME, mine.id, "hello");
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 1));
  finish();
  await queue.kick(mine.id);

  let text = "";
  while ((text.match(/event: message/g) ?? []).length < 4) text += (await reader.read()).value;
  await reader.cancel();
  const events = text
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)) as { message: { sender: string; body: string; status: string }; agent: { name: string; working: boolean } });
  assert.deepEqual(
    events.map(({ message, agent }) => [message.sender, message.body, message.status, agent.name, agent.working]),
    [
      ["person", "hello", "queued", "Theo", true],
      ["person", "hello", "running", "Theo", true],
      ["agent", "done", "done", "Theo", true],
      ["person", "hello", "done", "Theo", false],
    ],
  );
});

test("a message costs the database the same however many devices listen for it", async (t) => {
  const { store, call, app, pair } = setup(async () => reply("ok"));
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  // Every statement the store runs.
  const ran = (["get", "all", "run"] as const).map((method) => t.mock.method(StatementSync.prototype, method));
  const cost = (body: string) => {
    const before = ran.reduce((total, each) => total + each.mock.callCount(), 0);
    store.addMessage(agent.id, "agent", body, "done");
    return ran.reduce((total, each) => total + each.mock.callCount(), 0) - before;
  };
  const unheard = cost("Nobody hears this.");

  const readers = [];
  for (const phone of [pair(ME), pair(ME), pair(ME)]) {
    const reader = (await app.request("/events", { headers: phone })).body!.pipeThrough(new TextDecoderStream()).getReader();
    t.after(() => reader.cancel());
    // The stream's first ping says it is listening.
    await reader.read();
    readers.push(reader);
  }
  assert.equal(cost("Three hear this."), unheard);
  for (const reader of readers) {
    let text = "";
    while (!text.includes("event: message")) text += (await reader.read()).value;
    const heard = JSON.parse(text.split("\n").find((line) => line.startsWith("data: {"))!.slice(6)) as { message: Message; agent: AgentWithLatest };
    assert.deepEqual([heard.message.body, heard.agent.name, heard.agent.latest?.body], ["Three hear this.", "Theo", "Three hear this."]);
  }
});

test("the event stream carries the agents the person adds, changes and deletes on another phone, and nobody else's", async () => {
  const { call, app, phoneOf, pair } = setup(async () => reply("ok"));
  const otherPhone = pair(ME);
  const response = await app.request("/events", { headers: phoneOf(ME) });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const hers = (await call(HER, "POST", "/agents", { name: "Garden", avatarId: "moss" })).json;
  await call(HER, "PATCH", `/agents/${hers.id}`, { muted: true });
  await call(HER, "PUT", "/shared-memory", { text: "Private" });
  await call(otherPhone, "PUT", "/shared-memory", { text: "Our notes" });
  const added = (await call(otherPhone, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  const changed = (await call(otherPhone, "PATCH", `/agents/${added.id}`, { name: "Theodore", muted: true, hidden: true })).json;
  // A change that names nothing to change, or reads a chat, tells nobody.
  await call(otherPhone, "PATCH", `/agents/${added.id}`, {});
  await call(otherPhone, "POST", `/agents/${added.id}/read`);
  await call(otherPhone, "DELETE", `/agents/${added.id}`);

  let text = "";
  while (!text.includes("event: deleted")) text += (await reader.read()).value;
  await reader.cancel();
  const events = text
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)));
  assert.deepEqual([changed.name, changed.muted, changed.hidden], ["Theodore", true, true]);
  assert.deepEqual(events, [
    { shared_memory: "Our notes" },
    { message: null, agent: { ...added, attention: null, result: null, has_jobs: false, running_job: null, next_job: null, failed_job: null, latest: null, working: false, work: [], unread: 0, waiting_on: null } },
    { message: null, agent: changed },
    { deleted: added.id },
  ]);
});

test("a message's line breaks are kept as plain newlines, however the app that sent it wrote them", async () => {
  const { call, say } = setup(async () => reply("ok"));
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  // A form made as a browser makes one writes each line break as CRLF.
  assert.equal((await say(ME, agent.id, "one\ntwo\n\nthree\n")).json.body, "one\ntwo\n\nthree");
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/messages`, { body: "four\r\nfive" })).json.body, "four\nfive");
  const kept = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.filter((message: { sender: string }) => message.sender === "person");
  assert.deepEqual(kept.map((message: { body: string }) => message.body), ["one\ntwo\n\nthree", "four\nfive"]);
});

test("after a known message returns only what came later", async () => {
  const { queue, call, say } = setup(async (turn) => reply(`re: ${turn.prompt.text}`));
  const agent = (await call(ME, "POST", "/agents", { name: "Books", avatarId: "wisp" })).json;
  const first = (await say(ME, agent.id, "first")).json;
  await queue.kick(agent.id);

  const later = (await call(ME, "GET", `/agents/${agent.id}/messages?after=${first.id}`)).json;
  assert.deepEqual(later.map((m: { body: string }) => m.body), ["re: first"]);
});

test("retrying an accepted reply returns the same message, writes its files once and starts one turn", async () => {
  const turns: string[] = [];
  const { store, app, call, queue, phoneOf } = setup(async (turn) => {
    turns.push(turn.prompt.id);
    return reply("ok");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  const quote = store.addMessage(agent.id, "agent", "Which file?", "done");
  const post = async (sendId: string) => {
    const form = new FormData();
    form.append("sendId", sendId);
    form.append("body", "These");
    form.append("replyTo", quote.id);
    form.append("files", new File(["first"], "one.png"));
    form.append("files", new File(["second"], "two.pdf"));
    const response = await app.request(`/agents/${agent.id}/messages`, { method: "POST", headers: phoneOf(ME), body: form });
    return { status: response.status, message: (await response.json()) as Message };
  };
  const both = await Promise.all([post("first"), post("first")]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 201]);
  const sent = both[0].message;
  assert.equal(both[1].message.id, sent.id);
  assert.equal(sent.reply_to, quote.id);
  assert.equal(sent.attachments.length, 2);
  await queue.kick(agent.id);
  const retry = await post("first");
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.message, store.message(agent.id, sent.id));
  assert.equal(retry.message.status, "done");
  assert.equal("send_id" in retry.message, false);
  assert.deepEqual(retry.message.attachments, sent.attachments);
  assert.deepEqual(readdirSync(join(store.agentHome(agent.id), "attachments")).sort(), sent.attachments.map((path) => path.slice("attachments/".length)).sort());
  assert.deepEqual(turns, [sent.id]);

  const next = await post("second");
  await queue.kick(agent.id);
  assert.equal(next.status, 201);
  assert.notEqual(next.message.id, sent.id);
  assert.deepEqual(turns, [sent.id, next.message.id]);
});

test("a send ID belongs to one agent and only that agent's owner can replay it", async () => {
  const { call, queue } = setup(async () => reply("ok"));
  const mine = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  const hers = (await call(HER, "POST", "/agents", { name: "Ruby", avatarId: "moss" })).json;
  const send = (who: string, id: string, sendId?: unknown) => call(who, "POST", `/agents/${id}/messages`, { body: "Hello", sendId });
  const first = await send(ME, mine.id, "one");
  assert.equal((await send(HER, mine.id, "one")).status, 404);
  const other = await send(HER, hers.id, "one");
  assert.equal(other.status, 201);
  assert.notEqual(other.json.id, first.json.id);
  assert.equal((await send(ME, mine.id, "one")).json.id, first.json.id);
  for (const invalid of ["", "a".repeat(65), ["one"], null]) assert.equal((await send(ME, mine.id, invalid)).status, 400);
  assert.notEqual((await send(ME, mine.id)).json.id, (await send(ME, mine.id)).json.id);
  await Promise.all([queue.kick(mine.id), queue.kick(hers.id)]);
});

test("files sent with a message go into the agent's folder, the agent is told where, only their owner can open them, and HEAD says how big each is", async () => {
  const prompts: string[] = [];
  const { store, queue, call, say, app, phoneOf } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    return reply("nice");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;

  const sent = await say(ME, agent.id, "what is this?", [new File(["jpeg bytes"], "IMG%20 0042.jpg", { type: "image/jpeg" })]);
  await queue.kick(agent.id);

  const [path] = sent.json.attachments as string[];
  assert.match(path, /^attachments\/[0-9a-f]{8}-IMG-0042\.jpg$/);
  assert.equal(readFileSync(join(store.agentHome(agent.id), path), "utf8"), "jpeg bytes");
  assert.equal(prompts[0], `what is this?\n\nSent with this message: ${path}`);

  const mine = await app.request(`/agents/${agent.id}/${path}`, { headers: phoneOf(ME) });
  assert.equal(mine.headers.get("Content-Type"), "image/jpeg");
  assert.equal(await mine.text(), "jpeg bytes");
  const sized = await app.request(`/agents/${agent.id}/${path}`, { method: "HEAD", headers: phoneOf(ME) });
  assert.equal(sized.status, 200);
  assert.equal(sized.headers.get("Content-Length"), "10");
  assert.equal(await sized.text(), "");
  // A large file comes a piece at a time.
  writeFileSync(join(store.agentHome(agent.id), "attachments", "film.mov"), new Uint8Array(1024 * 1024));
  const film = (await app.request(`/agents/${agent.id}/attachments/film.mov`, { headers: phoneOf(ME) })).body!.getReader();
  const pieces: number[] = [];
  for (let piece = await film.read(); !piece.done; piece = await film.read()) pieces.push(piece.value.byteLength);
  assert.ok(pieces.length > 1);
  assert.equal(pieces.reduce((total, piece) => total + piece, 0), 1024 * 1024);
  assert.equal((await app.request(`/agents/${agent.id}/${path}`, { headers: phoneOf(HER) })).status, 404);
  assert.equal((await app.request(`/agents/${agent.id}/attachments/..`, { headers: phoneOf(ME) })).status, 404);
  assert.equal((await say(ME, agent.id, "  ")).status, 400);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/messages`, { body: "text alone, as JSON" })).json.body, "text alone, as JSON");
});

test("a fresh start has the agent save its memory, then gives the next message a new session that is shown the chat so far", async () => {
  const turns: Turn[] = [];
  const { queue, call, say } = setup(async (turn) => {
    turns.push(turn);
    return reply("sure", `session-${turns.length}`);
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  await say(ME, agent.id, "book the band");
  await queue.kick(agent.id);

  const marker = await call(ME, "POST", `/agents/${agent.id}/fresh-start`);
  assert.equal(marker.status, 201);
  await say(ME, agent.id, "any news?");
  await queue.kick(agent.id);

  assert.deepEqual(turns.map((turn) => turn.sessionId), [null, "session-1", null]);
  assert.match(turns[1].prompt.text, /Save what is worth keeping .* learned about Alex/);
  assert.equal(
    turns[2].prompt.text,
    "This is a fresh session in a chat that was already going. The latest messages in it:\n\nAlex: book the band\n\nYou: sure\n\nAlex's new message:\n\nany news?",
  );
  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(
    messages.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]),
    [
      ["person", "book the band", "done"],
      ["agent", "sure", "done"],
      ["sidebots", "Fresh start", "done"],
      ["person", "any news?", "done"],
      ["agent", "sure", "done"],
    ],
  );
});

test("an agent moved to another provider hands over: it saves its memory where it was, and answers in a new session there that is shown the chat so far", async () => {
  const turns: Turn[] = [];
  const { home, store, queue, call, say } = setup(async (turn) => {
    turns.push(turn);
    return reply("sure", `session-${turns.length}`);
  });
  store.addAccount(store.personByName(ME)!.id, "codex", "/config/alex-codex");
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  await say(ME, agent.id, "book the band");
  await queue.kick(agent.id);

  // A provider the person hasn't set up is refused, and so is a model of the provider the agent leaves.
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { provider: "abacus" })).status, 400);
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { provider: "codex", model: "opus" })).status, 400);
  // A Claude Code model sent from another device as the move lands is checked against the provider the agent has moved to.
  const [move, late] = await Promise.all([call(ME, "PATCH", `/agents/${agent.id}`, { provider: "codex" }), call(ME, "PATCH", `/agents/${agent.id}`, { model: "haiku" })]);
  assert.equal(late.status, 400);
  const moved = move.json;
  const opus = { provider: "claude", model: "opus", effort: "medium", fast: false };
  const sol = { provider: "codex", model: "sol", effort: "medium", fast: false };
  assert.deepEqual([moved.provider, moved.model, moved.effort, moved.ran_on, moved.session_id], ["codex", "sol", "medium", opus, "session-1"]);
  // Its instructions went with it, to the file Codex reads.
  assert.match(readFileSync(join(home, "agents", agent.id, "AGENTS.md"), "utf8"), /^# Theo\n/);
  assert.equal(existsSync(join(home, "agents", agent.id, "CLAUDE.md")), false);
  // Nothing in the chat says so until a turn runs on it.
  assert.equal((await call(ME, "GET", `/agents/${agent.id}/messages`)).json.length, 2);

  await say(ME, agent.id, "any news?");
  await queue.kick(agent.id);
  // The memory is saved in the session on Claude Code, and the reply comes from a new one on Codex.
  assert.deepEqual(
    turns.map((turn) => [turn.configDir, turn.model, turn.sessionId]),
    [
      ["/config/alex", "opus", null],
      ["/config/alex", "opus", "session-1"],
      ["/config/alex-codex", "sol", null],
    ],
  );
  assert.match(turns[1].prompt.text, /Save what is worth keeping/);
  assert.equal(
    turns[2].prompt.text,
    "This is a fresh session in a chat that was already going. The latest messages in it:\n\nAlex: book the band\n\nYou: sure\n\nAlex's new message:\n\nany news?",
  );
  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(
    messages.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]),
    [
      ["person", "book the band", "done"],
      ["agent", "sure", "done"],
      ["person", "any news?", "done"],
      ["sidebots", "Switched from Claude Opus 5.5 Medium to GPT-6.2 Sol Medium", "done"],
      ["agent", "sure", "done"],
    ],
  );
  assert.deepEqual(messages[3].switched, { from: opus, to: sol });
  const [after] = (await call(ME, "GET", "/agents")).json;
  assert.deepEqual([after.ran_on, after.session_id], [sol, "session-3"]);
});

test("a move to another provider while a turn runs hands over before the next turn, as the session is the old provider's", async () => {
  const turns: Turn[] = [];
  const { store, queue, call, say } = setup(async (turn) => {
    turns.push(turn);
    // The person picks Claude Code as the agent's first reply arrives, before its turn on Codex has ended.
    if (turns.length === 1) await call(ME, "PATCH", `/agents/${agent.id}`, { provider: "claude" });
    return reply("sure", `session-${turns.length}`);
  });
  store.addAccount(store.personByName(ME)!.id, "codex", "/config/alex-codex");
  const agent = (await call(ME, "POST", "/agents", { name: "Tony", avatarId: "mochi", provider: "codex" })).json;
  await say(ME, agent.id, "hi");
  await queue.kick(agent.id);
  await say(ME, agent.id, "hi again");
  await queue.kick(agent.id);
  // The Codex thread is saved to on Codex and never handed to Claude Code.
  assert.deepEqual(
    turns.map((turn) => [turn.configDir, turn.sessionId]),
    [
      ["/config/alex-codex", null],
      ["/config/alex-codex", "session-1"],
      ["/config/alex", null],
    ],
  );
  const notices = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.filter((m: { sender: string }) => m.sender === "sidebots");
  assert.deepEqual(notices.map((m: { body: string; status: string }) => [m.body, m.status]), [["Switched from GPT-6.2 Sol Medium to Claude Opus 5.5 Medium", "done"]]);
});

test("another model, effort or speed on the same provider keeps the session, and the chat says what changed before the turn that first runs on it", async () => {
  const turns: Turn[] = [];
  const { queue, call, say } = setup(async (turn) => {
    turns.push(turn);
    return reply("sure");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  // An agent that has yet to answer has nothing to switch from.
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { model: "sonnet" })).json.ran_on, null);
  await call(ME, "PATCH", `/agents/${agent.id}`, { model: "opus" });
  await say(ME, agent.id, "book the band");
  await queue.kick(agent.id);
  const notices = async () => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.filter((m: { sender: string }) => m.sender === "sidebots").map((m: { body: string }) => m.body);

  // A choice the person takes back before a turn runs on it changes nothing.
  await call(ME, "PATCH", `/agents/${agent.id}`, { model: "haiku" });
  await call(ME, "PATCH", `/agents/${agent.id}`, { model: "opus" });
  // Several choices before the next turn are one change.
  await call(ME, "PATCH", `/agents/${agent.id}`, { effort: "high" });
  await call(ME, "PATCH", `/agents/${agent.id}`, { fast: true });
  await say(ME, agent.id, "any news?");
  await queue.kick(agent.id);
  assert.deepEqual(await notices(), ["Switched from Medium Standard to High Fast"]);
  assert.deepEqual(
    turns.map((turn) => [turn.model, turn.effort, turn.fast, turn.sessionId]),
    [
      ["opus", "medium", false, null],
      ["opus", "high", true, "session-1"],
    ],
  );

  // Sonnet has no fast mode, so its turns run without it.
  await call(ME, "PATCH", `/agents/${agent.id}`, { model: "sonnet" });
  await say(ME, agent.id, "and now?");
  await queue.kick(agent.id);
  assert.deepEqual((await notices()).at(-1), "Switched from Claude Opus 5.5 Fast to Claude Sonnet 5.5 Standard");
  assert.deepEqual([turns[2].model, turns[2].fast], ["sonnet", false]);
});

test("a session its provider compacts is marked in the chat before the reply, and a job's own session is not", async () => {
  let time = new Date(2026, 10, 16, 9, 0).getTime();
  const { queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "watch the price") turn.scheduleJob({ title: "Watch", what: "Check the price.", every_minutes: 5 });
    turn.compacted();
    return reply("ok");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Money", avatarId: "cog" })).json;
  await say(ME, agent.id, "watch the price");
  await queue.kick(agent.id);
  time += 5 * 60_000;
  await queue.kick(agent.id);

  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(messages.map((m: Message) => [m.sender, m.body, m.status]), [
    ["person", "watch the price", "done"],
    ["sidebots", "Compacted", "done"],
    ["agent", "ok", "done"],
    ["agent", "ok", "done"],
  ]);
});

test("a large Claude Code session that has sat an hour is compacted before the next message's turn, and a smaller or fresher one is read as it is", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 16, 9, 0) });
  const prompts: string[] = [];
  let held = 250_000;
  const { queue, call, say } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    if (turn.prompt.text === "/compact") {
      held = 30_000;
      turn.compacted();
    }
    return reply("ok", "chat", held);
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Money", avatarId: "cog" })).json;
  const sayAfter = async (minutes: number, text: string) => {
    t.mock.timers.tick(minutes * 60_000);
    await say(ME, agent.id, text);
    await queue.kick(agent.id);
  };
  await sayAfter(0, "budget");
  await sayAfter(59, "and rent");
  await sayAfter(60, "and savings");
  await sayAfter(60, "and the deposit");

  assert.deepEqual(prompts, ["budget", "and rent", "/compact", "and savings", "and the deposit"]);
  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(messages.map((m: Message) => m.body), ["budget", "ok", "and rent", "ok", "and savings", "Compacted", "ok", "and the deposit", "ok"]);
});

test("a search, by an agent or from the app, reaches all of the person's chats and nobody else's", async () => {
  const searches: string[] = [];
  const { queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "search") searches.push(await turn.searchHistory("florist"));
    return reply("ok");
  });
  const theo = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  const money = (await call(ME, "POST", "/agents", { name: "Money", avatarId: "cog" })).json;
  const hers = (await call(HER, "POST", "/agents", { name: "Garden", avatarId: "moss" })).json;
  await say(ME, theo.id, "The florist quoted 400");
  await say(HER, hers.id, "my florist is a secret");
  await queue.kick(theo.id);
  await queue.kick(hers.id);

  await say(ME, money.id, "search");
  await queue.kick(money.id);

  assert.match(searches[0], /^\d{4}-\d{2}-\d{2}, chat with Theo, the person: The florist quoted 400$/);

  const found = (await call(ME, "GET", "/search?text=florist")).json;
  assert.deepEqual(
    found.map((m: { agent_id: string; body: string }) => [m.agent_id, m.body]),
    [[theo.id, "The florist quoted 400"]],
  );
});

test("a reply or a failed turn notifies the person's phones, and a phone Apple has dropped is forgotten", async () => {
  let fail = false;
  const { store, queue, call, say, phoneOf, pair, open } = setup(async () => {
    if (fail) throw new Error("Signed out.");
    return reply("Booked.");
  });
  const sent: [string, Notice][] = [];
  const myPhone = phoneOf(ME);
  const oldPhone = pair(ME);
  const read: string[] = [];
  startPush(store, async (device, notice) => {
    if ("read" in notice) return read.push(device.token), "sent";
    const phone = device.token === OLD_PHONE ? oldPhone : device.token === PHONE ? myPhone : phoneOf(HER);
    // Each phone's notice opens with its own key, and with no other phone's.
    assert.throws(() => open(phone === oldPhone ? myPhone : oldPhone, notice));
    sent.push([device.token, open(phone, notice)]);
    return device.token === OLD_PHONE ? "gone" : "sent";
  }, 0);
  const PHONE = "a".repeat(64);
  const OLD_PHONE = "b".repeat(64);
  const HER_PHONE = "c".repeat(64);
  for (const [phone, token] of [[myPhone, PHONE], [oldPhone, OLD_PHONE], [phoneOf(HER), HER_PHONE]] as const) {
    assert.equal((await call(phone, "PUT", "/push-token", { token, environment: "production" })).status, 200);
  }
  assert.equal((await call(ME, "PUT", "/push-token", { token: "nope", environment: "production" })).status, 400);
  assert.equal((await call(ME, "PUT", "/push-token", { token: PHONE, environment: "sandbox", app: "not an app" })).status, 400);
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  // A reply counts as unread when it is newer than the chat was read, which begins at the agent's creation.
  await new Promise((resolve) => setTimeout(resolve, 1));

  await say(ME, agent.id, "book the band");
  await queue.kick(agent.id);
  await pushed();
  fail = true;
  await say(ME, agent.id, "and the florist");
  await queue.kick(agent.id);
  await call(ME, "POST", `/agents/${agent.id}/fresh-start`);
  await queue.kick(agent.id);
  await pushed();

  assert.deepEqual(
    sent.map(([token, notice]) => [token, notice.title, notice.body, notice.badge, notice.agentId]),
    [
      [PHONE, "Theo", "Booked.", 1, agent.id],
      [OLD_PHONE, "Theo", "Booked.", 1, agent.id],
      [PHONE, "Theo", "Sidebots couldn't finish this. Signed out.", 2, agent.id],
    ],
  );

  // Reading the chat clears the count, and the phone that was notified is told, so its notifications go. A fresh start is nothing to read.
  assert.equal((await call(ME, "GET", "/agents")).json[0].unread, 2);
  assert.deepEqual(read, []);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/read`)).json.unread, 0);
  assert.deepEqual(read, [PHONE]);
  assert.equal((await call(HER, "POST", `/agents/${agent.id}/read`)).status, 404);
  // A chat with nothing unread is read already, which is nothing to tell.
  await call(ME, "POST", `/agents/${agent.id}/read`);
  assert.deepEqual(read, [PHONE]);
});

test("a reply the person reads as it comes reaches no phone", async () => {
  const { store, queue, call, say } = setup(async () => reply("Booked."));
  const sent: string[] = [];
  const HOLD_MS = 20;
  startPush(store, async (_device, push) => (sent.push("read" in push ? "read" : "notice"), "sent"), HOLD_MS);
  await call(ME, "PUT", "/push-token", { token: "a".repeat(64), environment: "production" });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  await new Promise((resolve) => setTimeout(resolve, 1));

  // The chat is open on another device, which marks the reply read as it shows it.
  await say(ME, agent.id, "book the band");
  await queue.kick(agent.id);
  await call(ME, "POST", `/agents/${agent.id}/read`);
  await new Promise((resolve) => setTimeout(resolve, HOLD_MS * 2));
  assert.deepEqual(sent, []);

  // Nobody is looking at the next one. The phone is told, and told again when the agent is deleted with it unread.
  await say(ME, agent.id, "and the florist");
  await queue.kick(agent.id);
  await new Promise((resolve) => setTimeout(resolve, HOLD_MS * 2));
  assert.deepEqual(sent, ["notice"]);
  await call(ME, "DELETE", `/agents/${agent.id}`);
  assert.deepEqual(sent, ["notice", "read"]);
});

test("the Live Activity a phone shows for a working agent ends with the agent's work, on the state its avatar is left in", async () => {
  let fail = false;
  let finish = () => {};
  const { store, queue, connections, call, say, phoneOf } = setup(async (turn) => {
    // A prompt that starts a session comes with the chat so far, so the newest message is looked for first.
    if (turn.prompt.text.includes("clear the old folder")) await turn.ask(command("rm -rf ~/old"), new AbortController().signal);
    else if (turn.prompt.text.includes("wait there")) return untilStopped(turn);
    else await new Promise<void>((resolve) => (finish = resolve));
    if (fail) throw new Error("Signed out.");
    return reply("Booked.");
  });
  const ended: unknown[] = [];
  startPush(store, async (to, push) => {
    if ("ended" in push) ended.push([to, push]);
    return "sent";
  });
  const activity = { token: "d".repeat(256), environment: "sandbox", app: "app.sidebots.dev" };
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  const token = (who: string | { Authorization: string }, body: unknown = activity) => call(who, "PUT", `/agents/${agent.id}/activity-token`, body);
  /** Sends a message, gives the server the activity's token while the agent works, then lets the turn end. */
  const work = async (start: () => Promise<unknown>) => {
    await start();
    const turn = queue.kick(agent.id);
    await new Promise((resolve) => setTimeout(resolve, 1));
    assert.equal((await token(ME)).status, 200);
    finish();
    await turn;
  };

  // An agent with no work has no activity to end, and nobody gives a token for another person's agent.
  assert.equal((await token(ME)).status, 409);
  assert.equal((await token(HER)).status, 404);
  assert.equal((await token(ME, { token: "nope", environment: "sandbox" })).status, 400);

  await new Promise((resolve) => setTimeout(resolve, 1));
  await work(() => say(ME, agent.id, "book the band"));
  // The push is the token and the state. The agent's name and what it said are in the notification, which is encrypted.
  assert.deepEqual(ended, [[activity, { ended: "replied" }]]);

  // The token was for that activity, so the next turn ends nothing until the phone shows another.
  // A server with no relay could never end one, and says so while the agent works.
  await say(ME, agent.id, "and the florist");
  const unshown = queue.kick(agent.id);
  await new Promise((resolve) => setTimeout(resolve, 1));
  const noRelay = createApi(store, queue, connections, "Test computer", false);
  const refused = await noRelay.request(`/agents/${agent.id}/activity-token`, { method: "PUT", headers: { ...phoneOf(ME), "Content-Type": "application/json" }, body: JSON.stringify(activity) });
  assert.equal(refused.status, 501);
  finish();
  await unshown;
  assert.equal(ended.length, 1);

  fail = true;
  await work(() => say(ME, agent.id, "and the cake"));
  assert.deepEqual(ended.at(-1), [activity, { ended: "failed" }]);

  // A fresh start leaves nothing to read once the chat has been read, so the activity goes at once.
  fail = false;
  await call(ME, "POST", `/agents/${agent.id}/read`);
  await work(() => call(ME, "POST", `/agents/${agent.id}/fresh-start`));
  assert.deepEqual(ended.at(-1), [activity, { ended: "resting" }]);
  assert.equal(ended.length, 3);

  // A turn the person stops leaves the agent resting too.
  await say(ME, agent.id, "wait there");
  await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal((await token(ME)).status, 200);
  await call(ME, "POST", `/agents/${agent.id}/stop`);
  await queue.kick(agent.id);
  assert.deepEqual(ended.at(-1), [activity, { ended: "resting" }]);
  assert.equal(ended.length, 4);

  // An agent that waits on an ask is still at work, so its activity stays until the turn the answer lets go on has ended.
  await say(ME, agent.id, "clear the old folder");
  await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal((await token(ME)).status, 200);
  const asked = ((await call(ME, "GET", `/agents/${agent.id}/messages`)).json as { id: string; ask: string | null }[]).at(-1)!;
  assert.equal(asked.ask, "waiting");
  assert.equal(ended.length, 4);
  await call(ME, "POST", `/agents/${agent.id}/asks/${asked.id}`, { allow: true });
  await queue.kick(agent.id);
  assert.deepEqual(ended.at(-1), [activity, { ended: "replied" }]);
  assert.equal(ended.length, 5);
});

test("live models belong to one login and drive creation, selection and fast turns, with the last good list kept on failure", async () => {
  let now = Date.now();
  const turns: Turn[] = [];
  const { app, call, plan, queue, say, store } = setup(async (turn) => {
    turns.push(turn);
    return reply("ok");
  }, () => now);
  let asked = 0;
  plan.models = async (folder) => {
    asked++;
    return folder === "/config/alex" ? [{ id: "new", name: "New model", fast: true }, { id: "plain", name: "Plain", fast: false, preferred: true }] : [];
  };
  for (const path of ["/models", "/provider-updates"]) assert.equal((await app.request(path)).status, 401);
  const mine = () => call(ME, "GET", "/models").then(({ json }) => json);
  const [one, two] = await Promise.all([mine(), mine()]);
  assert.deepEqual(one, { claude: { models: { new: "New model", plain: "Plain" }, model: "plain", fast: ["new"] } });
  assert.deepEqual(two, one);
  assert.equal(asked, 1);
  const create = (who: string) => call(who, "POST", "/agents", { name: "Maya", avatarId: "cog" }).then(({ json }) => json);
  const agent = await create(ME);
  const other = await create(HER);
  assert.deepEqual([agent.model, other.model], ["plain", "opus"]);
  assert.equal((await call(HER, "PATCH", `/agents/${other.id}`, { model: "new" })).status, 400);
  for (const model of ["opus", "__proto__", ["plain"]]) assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { model })).status, 400);
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { model: "new", fast: true })).status, 200);
  await say(ME, agent.id, "hello");
  await queue.kick(agent.id);
  assert.deepEqual(turns.map(({ model, fast }) => [model, fast]), [["new", true]]);
  now += 301_000;
  plan.models = async () => { throw new Error("offline"); };
  assert.deepEqual(await mine(), one);
  store.setApiKey(agent.person_id, "claude", "another-key");
  assert.equal((await mine()).claude.model, "opus");
  assert.equal(store.agent(agent.id)?.model, "new");
});

test("an agent's name, avatar, model and effort can be changed, and its turns run on its model at its effort", async () => {
  const models: string[][] = [];
  const { store, queue, call, say } = setup(async (turn) => {
    models.push([turn.model, turn.effort]);
    return reply("ok");
  });
  store.installStarterAvatars(join(import.meta.dirname, "..", "..", "avatars"));
  const agent = (await call(ME, "POST", "/agents", { name: "Money", avatarId: "cog" })).json;
  assert.deepEqual([agent.model, agent.effort], ["opus", "medium"]);

  const changed = await call(ME, "PATCH", `/agents/${agent.id}`, { name: "Budget", avatarId: "moss", model: "haiku", effort: "high" });
  assert.deepEqual([changed.json.name, changed.json.avatar_id, changed.json.model, changed.json.effort], ["Budget", "moss", "haiku", "high"]);
  assert.match(readFileSync(join(store.agentHome(agent.id), "CLAUDE.md"), "utf8"), /^# Budget\n\nYou are Budget, one of Alex's agents/);
  await say(ME, agent.id, "hello");
  await queue.kick(agent.id);
  assert.deepEqual(models, [["haiku", "high"]]);

  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { model: "gpt" })).status, 400);
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { effort: "ultracode" })).status, 400);
  // Each provider has its own efforts: Claude Code goes up to Max, and Ultra is Codex's alone.
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { effort: "max" })).json.effort, "max");
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { effort: "ultra" })).status, 400);
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { avatarId: "dragon" })).status, 400);
  assert.equal((await call(HER, "PATCH", `/agents/${agent.id}`, { name: "Mine" })).status, 404);
});

test("an agent's chat takes its avatar's colour until the person picks one, and goes back to it on null", async () => {
  const { store, call } = setup(async () => reply("ok"));
  store.installStarterAvatars(join(import.meta.dirname, "..", "..", "avatars"));
  // Each avatar's colour is its body colour, dark enough to read white text on.
  const colors = Object.fromEntries((await call(ME, "GET", "/avatars")).json.map((avatar: { id: string; color: string }) => [avatar.id, avatar.color]));
  assert.equal(colors.mochi, "#E31775");
  assert.equal(colors.skye, "#286BF5");

  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "mochi" })).json;
  assert.equal(agent.color, null);
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { color: "#0b7a6a" })).json.color, "#0B7A6A");
  assert.equal((await call(ME, "GET", "/agents")).json[0].color, "#0B7A6A");
  assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { color: null })).json.color, null);
  for (const color of ["teal", "#0B7A6", 7]) assert.equal((await call(ME, "PATCH", `/agents/${agent.id}`, { color })).status, 400);
});

test("deleting an agent removes its messages, its jobs, what it used, its folder and its Claude Code sessions", async () => {
  const { home, store, queue, call, say } = setup(async (turn) => {
    turn.scheduleJob({ title: "Watch", what: "check", every_minutes: 5 });
    return reply("ok");
  });
  const configDir = join(home, "claude");
  store.addPerson({ name: "Sam", provider: "claude", configDir });
  const agent = (await call("Sam", "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  const folder = store.agentHome(agent.id);
  const sessions = join(configDir, "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, "session-1.jsonl"), "{}");
  await say("Sam", agent.id, "hello");
  await queue.kick(agent.id);

  assert.equal((await call(ME, "DELETE", `/agents/${agent.id}`)).status, 404);
  assert.equal((await call("Sam", "DELETE", `/agents/${agent.id}`)).status, 200);

  assert.deepEqual((await call("Sam", "GET", "/agents")).json, []);
  assert.equal((await call("Sam", "GET", `/agents/${agent.id}/messages`)).status, 404);
  assert.deepEqual(store.jobs(agent.id), []);
  assert.deepEqual((await call("Sam", "GET", "/usage")).json.used, []);
  assert.equal(existsSync(folder), false);
  assert.equal(existsSync(sessions), false);
});

test("each agent's turns are counted with what they cost and the tokens they used, a job's runs apart from its replies, by day for seven days and for their owner alone", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 16, 23, 30) });
  // Claude Code says what a session has cost and used in all. The chat's session goes on from turn to turn, and each of a job's runs is a session of its own.
  let chat = 0;
  let runs = 0;
  const { queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "watch the price") turn.scheduleJob({ title: "Watch", what: "Check the price.", every_minutes: 5 });
    if (turn.prompt.text.startsWith("This is a run of one of your jobs")) return reply("SILENT", `run-${++runs}`, 0, 0.125, 1000);
    chat += turn.prompt.text === "watch the price" ? 0.5 : 0.25;
    return reply("ok", "chat", 0, chat, chat * 40_000);
  }, () => Date.now());
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  const used = async (who: string) =>
    (await call(who, "GET", "/usage")).json.used.map((each: Used) => [each.agent_id, each.kind, each.turns, each.cost, each.tokens]).sort();
  const days = async (who: string) => (await call(who, "GET", "/usage")).json.days.map((each: Day) => [each.day, each.cost, each.tokens]);

  await say(ME, agent.id, "watch the price");
  await queue.kick(agent.id);
  for (let run = 0; run < 2; run++) {
    t.mock.timers.tick(5 * 60_000);
    await queue.kick(agent.id);
  }
  await say(ME, agent.id, "buy it");
  await queue.kick(agent.id);
  await call(ME, "POST", `/agents/${agent.id}/fresh-start`);
  await queue.kick(agent.id);

  assert.deepEqual(await used(ME), [
    [agent.id, "job", 2, 0.25, 2000],
    [agent.id, "memory", 1, 0.25, 10_000],
    [agent.id, "reply", 2, 0.75, 30_000],
  ]);
  // Every one of the seven days is there, the oldest first, and all the turns ran today.
  assert.deepEqual(await days(ME), [
    ["2026-11-10", 0, 0],
    ["2026-11-11", 0, 0],
    ["2026-11-12", 0, 0],
    ["2026-11-13", 0, 0],
    ["2026-11-14", 0, 0],
    ["2026-11-15", 0, 0],
    ["2026-11-16", 1.25, 42_000],
  ]);
  assert.deepEqual(await used(HER), []);
  assert.deepEqual((await days(HER)).at(-1), ["2026-11-16", 0, 0]);

  // A reply after midnight falls in the next day, as does the job's run that had come due.
  t.mock.timers.tick(60 * 60_000);
  await say(ME, agent.id, "is it here yet");
  await queue.kick(agent.id);
  assert.deepEqual((await days(ME)).slice(-2), [
    ["2026-11-16", 1.25, 42_000],
    ["2026-11-17", 0.375, 11_000],
  ]);

  // The sixth day after is the last that counts the first day's turns.
  t.mock.timers.tick(5 * 24 * 60 * 60_000);
  assert.deepEqual((await days(ME)).slice(0, 2), [
    ["2026-11-16", 1.25, 42_000],
    ["2026-11-17", 0.375, 11_000],
  ]);
  t.mock.timers.tick(24 * 60 * 60_000);
  assert.deepEqual(await used(ME), [
    [agent.id, "job", 1, 0.125, 1000],
    [agent.id, "reply", 1, 0.25, 10_000],
  ]);
  assert.deepEqual((await days(ME))[0], ["2026-11-17", 0.375, 11_000]);
});

test("a session that ran turns before they were counted uses nothing on its first counted turn, and one whose count starts again uses all of it", async () => {
  const totals = [[5, 900_000], [6, 950_000], [0.5, 20_000]];
  const { store, queue, call, say } = setup(async () => reply("ok", "old", 0, ...totals.shift()!));
  const agent = (await call(ME, "POST", "/agents", { name: "Money", avatarId: "cog" })).json;
  store.setSession(agent.id, "old");
  const used = async () => (({ cost, tokens }: Used) => [cost, tokens])((await call(ME, "GET", "/usage")).json.used[0]);

  await say(ME, agent.id, "budget");
  await queue.kick(agent.id);
  assert.deepEqual(await used(), [0, 0]);
  await say(ME, agent.id, "and savings");
  await queue.kick(agent.id);
  assert.deepEqual(await used(), [1, 50_000]);
  await say(ME, agent.id, "and the deposit");
  await queue.kick(agent.id);
  assert.deepEqual(await used(), [1.5, 70_000]);
});

test("a plan's limits stand as the provider last said while a turn ran, even one that failed, until they reset; an API key has none", async (t) => {
  const start = new Date(2026, 10, 16, 9, 0).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const HOUR = 60 * 60_000;
  const { store, queue, call, say } = setup(async (turn) => {
    turn.limits([
      { name: "Weekly limit", used: turn.prompt.text === "hello" ? 0.32 : 0.4, resets_at: start + 48 * HOUR, at: Date.now() },
      ...(turn.prompt.text === "hello" ? [{ name: "5-hour limit", used: 1.02, resets_at: start + 2 * HOUR, at: Date.now() }] : []),
    ]);
    if (turn.prompt.text === "hello") throw new Error("You've hit your limit · resets 11am");
    return reply("ok");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Gym", avatarId: "hop" })).json;
  const accounts = async (who: string) => (await call(who, "GET", "/usage")).json.accounts;
  assert.deepEqual(await accounts(ME), [{ provider: "claude", apiKey: false, limits: [] }]);

  await say(ME, agent.id, "hello");
  await queue.kick(agent.id);
  assert.deepEqual(await accounts(ME), [
    {
      provider: "claude",
      apiKey: false,
      limits: [
        { name: "5-hour limit", used: 1.02, resets_at: start + 2 * HOUR, at: start },
        { name: "Weekly limit", used: 0.32, resets_at: start + 48 * HOUR, at: start },
      ],
    },
  ]);
  assert.deepEqual(await accounts(HER), [{ provider: "claude", apiKey: false, limits: [] }]);

  // A later turn says where one limit stands now. The other keeps what was last said of it, and goes once it has reset.
  t.mock.timers.tick(HOUR);
  await say(ME, agent.id, "hello again");
  await queue.kick(agent.id);
  const weekly = { name: "Weekly limit", used: 0.4, resets_at: start + 48 * HOUR, at: start + HOUR };
  assert.deepEqual((await accounts(ME))[0].limits, [{ name: "5-hour limit", used: 1.02, resets_at: start + 2 * HOUR, at: start }, weekly]);
  t.mock.timers.tick(HOUR);
  assert.deepEqual((await accounts(ME))[0].limits, [weekly]);

  store.setApiKey(store.personByName(ME)!.id, "claude", "sk-ant-alexs-key");
  assert.deepEqual(await accounts(ME), [{ provider: "claude", apiKey: true, limits: [] }]);
});

/** Opens the person's event stream, and returns what reads the next event of the given type. */
async function eventsOn(app: ReturnType<typeof setup>["app"], phone: { Authorization: string }, t: TestContext, event = "plan"): Promise<() => Promise<unknown>> {
  const reader = (await app.request("/events", { headers: phone })).body!.pipeThrough(new TextDecoderStream()).getReader();
  t.after(() => reader.cancel());
  let text = "";
  return async () => {
    for (;;) {
      const end = text.indexOf("\n\n");
      if (end < 0) {
        text += (await reader.read()).value;
        continue;
      }
      const frame = text.slice(0, end);
      text = text.slice(end + 2);
      if (frame.startsWith(`event: ${event}\n`)) return JSON.parse(frame.split("\n").find((line) => line.startsWith("data: "))!.slice(6));
    }
  };
}

test("asking for usage answers at once with what the provider last said, and asks it again once a minute at most, once for requests that come together; what it says reaches the person's devices, and one that fails leaves what it last said", async (t) => {
  const start = new Date(2026, 10, 16, 9, 0).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const { store, call, plan, app, phoneOf } = setup(async () => reply("ok"), () => Date.now());
  let asked = 0;
  const fable = (used: number, at: number) => ({ name: "Fable limit", used, resets_at: start + 48 * 60 * 60_000, at });
  plan.limits = async () => [fable(0.02 * ++asked, Date.now())];
  const limits = async (who = ME) => (await call(who, "GET", "/usage")).json.accounts[0].limits;
  const mine = await eventsOn(app, phoneOf(ME), t);
  const hers = await eventsOn(app, phoneOf(HER), t);

  // Nothing has been said yet. Two requests at once share the one ask, and its answer comes on the stream.
  assert.deepEqual(await Promise.all([limits(), limits()]), [[], []]);
  assert.deepEqual(await mine(), { plan: { provider: "claude", apiKey: false, limits: [fable(0.02, start)] } });
  assert.equal(asked, 1);
  t.mock.timers.tick(59_000);
  assert.deepEqual(await limits(), [fable(0.02, start)]);
  assert.equal(asked, 1);
  t.mock.timers.tick(1000);
  assert.deepEqual(await limits(), [fable(0.02, start)]);
  assert.deepEqual(await mine(), { plan: { provider: "claude", apiKey: false, limits: [fable(0.04, start + 60_000)] } });

  plan.limits = async () => {
    asked++;
    throw new Error("Not logged in");
  };
  t.mock.timers.tick(60_000);
  assert.deepEqual(await limits(), [fable(0.04, start + 60_000)]);
  assert.equal(asked, 3);

  // What another person's provider says goes to their devices only, so the next plan this stream brings is the next one of the person's own.
  plan.limits = async () => [fable(0.5, Date.now())];
  assert.deepEqual(await limits(HER), []);
  assert.deepEqual(await hers(), { plan: { provider: "claude", apiKey: false, limits: [fable(0.5, start + 120_000)] } });
  plan.limits = async () => [fable(0.08, Date.now())];
  t.mock.timers.tick(60_000);
  await limits();
  assert.deepEqual(await mine(), { plan: { provider: "claude", apiKey: false, limits: [fable(0.08, start + 180_000)] } });

  // An API key has no plan to ask about.
  plan.limits = async () => {
    asked++;
    return [];
  };
  store.setApiKey(store.personByName(ME)!.id, "claude", "sk-ant-alexs-key");
  t.mock.timers.tick(60_000);
  assert.deepEqual(await limits(), []);
  assert.equal(asked, 3);
});

test("a login that is an API key is billed as one, with no plan, until the provider says of a plan again", async (t) => {
  const start = new Date(2026, 10, 16, 9, 0).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const { call, plan, app, phoneOf } = setup(async () => reply("ok"), () => Date.now());
  const accounts = async () => (await call(ME, "GET", "/usage")).json.accounts;
  const next = await eventsOn(app, phoneOf(ME), t);
  const weekly = { name: "Weekly limit", used: 0.1, resets_at: start + 48 * 60 * 60_000, at: start };
  plan.limits = async () => [weekly];
  await accounts();
  assert.deepEqual(await next(), { plan: { provider: "claude", apiKey: false, limits: [weekly] } });

  // The person saves a key as the login. The limits of the plan they left are no longer theirs to see.
  plan.limits = async () => null;
  t.mock.timers.tick(60_000);
  assert.deepEqual(await accounts(), [{ provider: "claude", apiKey: false, limits: [weekly] }]);
  assert.deepEqual(await next(), { plan: { provider: "claude", apiKey: true, limits: [] } });
  assert.deepEqual(await accounts(), [{ provider: "claude", apiKey: true, limits: [] }]);
  // A provider that fails to answer leaves what it last said, and tells nobody.
  plan.limits = async () => {
    throw new Error("Codex stopped without a reply");
  };
  t.mock.timers.tick(60_000);
  assert.deepEqual(await accounts(), [{ provider: "claude", apiKey: true, limits: [] }]);

  plan.limits = async () => [{ ...weekly, at: Date.now() }];
  t.mock.timers.tick(60_000);
  await accounts();
  assert.deepEqual(await next(), { plan: { provider: "claude", apiKey: false, limits: [{ ...weekly, at: start + 180_000 }] } });
  assert.deepEqual(await accounts(), [{ provider: "claude", apiKey: false, limits: [{ ...weekly, at: start + 180_000 }] }]);
});

test("an agent runs on a provider its owner has set up: the one they pick, or the first they set up", async () => {
  const ranIn: string[] = [];
  const { home, store, queue, call, say } = setup(async (turn) => {
    ranIn.push(turn.configDir);
    return reply("ok");
  });
  // Alex has set up Claude Code alone.
  const refused = await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss", provider: "codex" });
  assert.deepEqual([refused.status, refused.json.error], [400, "Codex isn't set up on your computer."]);
  assert.equal((await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss", provider: "abacus" })).json.error, "That isn't set up on your computer.");

  store.addAccount(store.personByName(ME)!.id, "codex", "/config/alex-codex");
  const maya = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss", provider: "codex" })).json;
  assert.deepEqual([maya.provider, maya.model, maya.effort], ["codex", "sol", "medium"]);
  // Its instructions are in the file Codex reads.
  assert.match(readFileSync(join(home, "agents", maya.id, "AGENTS.md"), "utf8"), /^# Maya\n/);
  // It takes Codex's models, and none of Claude Code's.
  assert.equal((await call(ME, "PATCH", `/agents/${maya.id}`, { model: "opus" })).status, 400);
  assert.equal((await call(ME, "PATCH", `/agents/${maya.id}`, { model: "luna" })).json.model, "luna");

  const gym = (await call(ME, "POST", "/agents", { name: "Gym", avatarId: "hop" })).json;
  assert.equal(gym.provider, "claude");
  // Each runs on its own provider's config folder.
  for (const agent of [maya, gym]) {
    await say(ME, agent.id, "hello");
    await queue.kick(agent.id);
  }
  assert.deepEqual(ranIn, ["/config/alex-codex", "/config/alex"]);
  assert.deepEqual((await call(ME, "GET", "/usage")).json.accounts.map((account: { provider: string }) => account.provider), ["claude", "codex"]);
});

test("a job runs when its time comes, in a session of its own, and only a run with something to say sends a message", async () => {
  let time = new Date(2026, 10, 16, 9, 0).getTime();
  const runs: [string, string | null, boolean][] = [];
  let found = "SILENT";
  const { queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "watch the price") {
      assert.match(turn.scheduleJob({ title: "Watch", what: "Check the price. Stay silent unless it dropped.", every_minutes: 5 }), /^Saved job \w+, "Watch": Every 5 min, next at 2026-11-16T09:05, never run\. It is now 2026-11-16T09:00\.$/);
      assert.match(turn.scheduleJob({ title: "Watch", what: "x", every_minutes: 5, daily_at: "08:00" }), /^Give exactly one of every_minutes, daily_at, once_at, custom, folder or webhook\./);
      assert.match(turn.scheduleJob({ title: "Watch", what: "x", once_at: "2026-11-16T08:00" }), /^That time has passed/);
      return reply("Watching.");
    }
    runs.push([turn.prompt.text, turn.sessionId, turn.keepSession]);
    return turn.prompt.text.startsWith("This is a run of one of your jobs") ? reply(found, "job-session") : reply("ok");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await say(ME, agent.id, "watch the price");
  await queue.kick(agent.id);
  const bodies = async () => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.map((m: { body: string }) => m.body);

  // Before its time nothing runs. At its time it runs and stays silent.
  time += 4 * 60_000;
  await queue.kick(agent.id);
  assert.equal(runs.length, 0);
  time += 60_000;
  await queue.kick(agent.id);
  assert.equal(runs.length, 1);
  assert.match(runs[0][0], /"Watch" \(id [\da-f]+, Every 5 min\), started by Sidebots' clock[\s\S]*Check the price\. Stay silent unless it dropped\.[\s\S]*reply with only the word SILENT/);
  assert.deepEqual(runs[0].slice(1), [null, false]);
  assert.deepEqual(await bodies(), ["watch the price", "Watching."]);
  const [job] = (await call(ME, "GET", `/agents/${agent.id}/about`)).json.jobs;
  assert.deepEqual([job.what, job.schedule, job.next_at], ["Check the price. Stay silent unless it dropped.", { type: "every", minutes: 5 }, time + 5 * 60_000]);

  // The next run has something to say, which arrives as the agent's message and leaves the chat's session alone.
  time += 5 * 60_000;
  found = "The price dropped to 300.";
  await queue.kick(agent.id);
  assert.deepEqual(await bodies(), ["watch the price", "Watching.", "The price dropped to 300."]);
  assert.equal((await call(ME, "GET", "/agents")).json[0].session_id, "session-1");

  // The chat's session hears what the job sent with the next message.
  await say(ME, agent.id, "buy it");
  await queue.kick(agent.id);
  assert.match(runs[2][0], /They sent Alex these messages[\s\S]*You: The price dropped to 300\.[\s\S]*Alex's new message:\n\nbuy it$/);
  assert.deepEqual(runs[2].slice(1), ["session-1", true]);

  // The person can remove it, and then nothing runs.
  assert.equal((await call(HER, "DELETE", `/agents/${agent.id}/jobs/${job.id}`)).status, 404);
  assert.equal((await call(ME, "DELETE", `/agents/${agent.id}/jobs/${job.id}`)).status, 200);
  time += 60 * 60_000;
  await queue.kick(agent.id);
  assert.equal(runs.length, 3);
});

test("a person starts with an agent that knows it briefs them every morning, has the job for it, and says so first", async (t) => {
  let time = new Date(2026, 10, 16, 21, 0).getTime();
  // The agent and its first message are saved in the same millisecond.
  t.mock.timers.enable({ apis: ["Date"], now: time });
  const runs: string[] = [];
  const { store, queue, call } = setup(async (turn) => {
    runs.push(turn.prompt.text);
    return reply("Standup at 10, and Sam wants an answer on the quote.", "job-session");
  }, () => time);
  const ruby = addFirstAgent(store, store.personByName(ME)!, "08:00", time);

  // It is in the person's list with its first message unread, and its instructions say what it is for.
  const [listed] = (await call(ME, "GET", "/agents")).json;
  assert.deepEqual([listed.name, listed.avatar_id, listed.unread], ["Ruby", "cog", 1]);
  assert.match(listed.latest.body, /^Hi, I'm Ruby\. Every morning at 8/);
  const offered = (await call(ME, "GET", `/agents/${ruby.id}/messages`)).json.slice(1);
  assert.deepEqual(offered.map((m: { ask: string; question: Question }) => [m.ask, m.question.kind, m.question.what, m.question.connection]), [
    ["waiting", "work", "Summarize today and tomorrow in Google Calendar", undefined],
    ["waiting", "work", "Find recent Gmail messages that need a reply", undefined],
  ]);
  const about = (await call(ME, "GET", `/agents/${ruby.id}/about`)).json;
  assert.match(about.instructions, /You brief Alex every morning/);
  assert.doesNotMatch(about.instructions, /You don't have a role yet/);
  assert.deepEqual([about.jobs[0].schedule, about.jobs[0].next_at], [{ type: "daily", time: "08:00" }, new Date(2026, 10, 17, 8, 0).getTime()]);

  // Nothing runs that evening. The next morning its brief arrives.
  await queue.kick(ruby.id);
  assert.equal(runs.length, 0);
  time = new Date(2026, 10, 17, 8, 0).getTime();
  await queue.kick(ruby.id);
  assert.match(runs[0], new RegExp(`"Morning brief" \\(id ${about.jobs[0].id}, Daily at 08:00\\)[\\s\\S]*It is now 2026-11-17T08:00[\\s\\S]*Brief Alex on their day[\\s\\S]*whichever of those are connected[\\s\\S]*offer it with \`suggest\`[\\s\\S]*don't call \`connect\`[\\s\\S]*\`schedule_job\` or \`cancel_job\``));
  const bodies = (await call(ME, "GET", `/agents/${ruby.id}/messages`)).json.map((m: { body: string }) => m.body);
  assert.equal(bodies.at(-1), "Standup at 10, and Sam wants an answer on the quote.");
  assert.equal(bodies.length, 4);
});

test("the first agent briefs at the time the person chose, or has no brief when they chose none", async () => {
  const now = new Date(2026, 10, 16, 21, 0).getTime();
  const { store, call } = setup(async () => reply("unused", "session"));
  const early = addFirstAgent(store, store.personByName(ME)!, "07:30", now);
  const about = (await call(ME, "GET", `/agents/${early.id}/about`)).json;
  assert.deepEqual([about.jobs[0].schedule, about.jobs[0].next_at], [{ type: "daily", time: "07:30" }, new Date(2026, 10, 17, 7, 30).getTime()]);
  assert.equal(about.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  const hello = (await call(ME, "GET", `/agents/${early.id}/messages`)).json[0];
  assert.match(hello.body, /^Hi, I'm Ruby\. Every morning at 7:30 I'll send you a short brief/);

  const plain = addFirstAgent(store, store.personByName("Robin")!, null, now);
  const without = (await call("Robin", "GET", `/agents/${plain.id}/about`)).json;
  assert.deepEqual(without.jobs, []);
  assert.match(without.instructions, /\nYou help Robin with whatever they ask\./);
  const messages = (await call("Robin", "GET", `/agents/${plain.id}/messages`)).json;
  assert.match(messages[0].body, /^Hi, I'm Ruby\. Ask me for anything\./);
  assert.doesNotMatch(messages[0].body, /brief/);
  assert.deepEqual(messages.slice(1).map((m: Message) => m.question?.kind), ["work", "work"]);
});

test("connecting Google apps leaves Ruby's suggestions waiting until the person starts one", async () => {
  const runs: string[] = [];
  const { store, queue, web, call } = setup(async (turn) => {
    runs.push(turn.prompt.text);
    return reply("Two emails need you.", "work-session");
  });
  google(web, "alex@example.com");
  const person = store.personByName(ME)!;
  const ruby = addFirstAgent(store, person, null);
  const [calendar, gmail] = store.waitingSuggestions(ruby.id);

  const signIn = (await call(ME, "POST", "/connections/gmail/sign-in")).json as { url: string; redirect: string };
  const made = await call(ME, "PUT", "/connections/gmail", { url: `${signIn.redirect}?state=${new URL(signIn.url).searchParams.get("state")}&code=one-time` });
  assert.equal(made.status, 200);
  queue.connected(person.id, "calendar");
  await queue.kick(ruby.id);
  assert.deepEqual(runs, []);
  assert.deepEqual(store.waitingSuggestions(ruby.id), [calendar, gmail]);

  assert.equal((await call(ME, "POST", `/agents/${ruby.id}/asks/${gmail.id}`, { allow: true })).status, 200);
  await queue.kick(ruby.id);
  assert.equal(runs.length, 1);
  assert.match(runs[0], /Find recent Gmail messages that need a reply[\s\S]*If Gmail isn't connected, use `connect`/);
  assert.equal(store.messages(ruby.id).at(-1)?.reply_to, gmail.id);
  assert.deepEqual(store.waitingSuggestions(ruby.id), [calendar]);
});

test("recovery retires pending connection suggestions without running them", async () => {
  const runs: string[] = [];
  const { store, queue } = setup(async (turn) => {
    runs.push(turn.prompt.text);
    return reply("Unexpected summary");
  });
  const person = store.personByName(ME)!;
  const ruby = store.createAgent(person, "Ruby", "cog", "claude");
  for (const connection of ["calendar", "gmail"] as const) {
    const question: Question = { kind: "work", title: "Suggestion", what: `Connect ${CONNECTIONS[connection].name}`, connection, facts: [], detail: "Read and summarize." };
    const card = store.addMessage(ruby.id, "agent", question.what, "done", { interim: true, question, ask: "waiting" });
    if (connection === "calendar") {
      queue.connected(person.id, connection);
      assert.equal(store.message(ruby.id, card.id)?.ask, "waiting");
      assert.equal(queue.answer(ruby.id, card.id, true), false);
    } else store.answerAsk(card.id, "allowed");
  }
  queue.recover();
  await queue.kick(ruby.id);
  assert.deepEqual(runs, []);
  assert.deepEqual(store.messages(ruby.id).map((m) => m.ask), ["unanswered", "unanswered"]);
});

test("a reply is shown the latest twenty of what the agent's jobs sent that its session hasn't been told of, and told when there were more", async () => {
  let time = new Date(2026, 10, 16, 9, 0).getTime();
  const prompts: string[] = [];
  let posts = 0;
  const { queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "watch the price") {
      turn.scheduleJob({ title: "Watch", what: "Say the price.", every_minutes: 5 });
      return reply("Watching.");
    }
    if (turn.prompt.text.startsWith("This is a run of one of your jobs")) return reply(`Post ${++posts}.`, "job-session");
    prompts.push(turn.prompt.text);
    return reply("ok");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await say(ME, agent.id, "watch the price");
  await queue.kick(agent.id);
  /** Lets the job run so many times, then sends the agent a message. */
  const sayAfter = async (runs: number, text: string) => {
    for (let run = 0; run < runs; run++) {
      time += 5 * 60_000;
      await queue.kick(agent.id);
    }
    await say(ME, agent.id, text);
    await queue.kick(agent.id);
  };
  const shown = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => `You: Post ${from + index}.`).join("\n\n");

  // Twenty is all of them.
  await sayAfter(20, "how is it going");
  assert.equal(prompts[0], `Your jobs and the work Alex started run in sessions of their own. They sent Alex these messages, which this session hasn't seen:\n\n${shown(1, 20)}\n\nAlex's new message:\n\nhow is it going`);

  // Of twenty-two since that reply, the first two are left out.
  await sayAfter(22, "buy it");
  assert.equal(
    prompts[1],
    `Your jobs and the work Alex started run in sessions of their own. They sent Alex messages this session hasn't seen. These are the latest 20, and \`search_history\` finds earlier ones by a word or phrase in them:\n\n${shown(23, 42)}\n\nAlex's new message:\n\nbuy it`,
  );
});

test("a job set for one time runs once, a daily one keeps to its days, and a job that keeps failing says so once", async () => {
  let time = new Date(2026, 10, 16, 9, 0).getTime(); // A Monday.
  let fail = false;
  const { store, queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "set up") {
      turn.scheduleJob({ title: "Watch", what: "Say it is time to call the garage.", once_at: "2026-11-16T17:00" });
      assert.match(turn.scheduleJob({ title: "Watch", what: "Morning brief.", daily_at: "08:00", weekdays: [1, 5] }), /"Watch": Mon, Fri at 08:00, next at 2026-11-20T08:00, never run\./);
      assert.match(turn.listJobs(), /"Watch": Once, 16 Nov at 17:00, next at 2026-11-16T17:00, never run\. Say it is time to call the garage\.[\s\S]*It is now 2026-11-16T09:00\.$/);
      return reply("Done.");
    }
    if (fail) throw new Error("You've reached your usage limit.");
    return reply("Time to call the garage.");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Errands", avatarId: "hop" })).json;
  await say(ME, agent.id, "set up");
  await queue.kick(agent.id);

  time = new Date(2026, 10, 16, 17, 0).getTime();
  await queue.kick(agent.id);
  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.equal(messages.at(-1).body, "Time to call the garage.");
  assert.equal(typeof messages.at(-1).job_id, "string");
  // The job that ran its one time stays, with no run to come.
  const sinceRun = (job: Job) => [job.what, job.next_at, job.last_run_status, job.run_count];
  assert.deepEqual(store.jobs(agent.id).map(sinceRun), [
    ["Morning brief.", new Date(2026, 10, 20, 8, 0).getTime(), "never", 0],
    ["Say it is time to call the garage.", null, "succeeded", 1],
  ]);

  // Friday's run fails, and so does the next Monday's. Sidebots says so once.
  fail = true;
  time = new Date(2026, 10, 20, 8, 0).getTime();
  await queue.kick(agent.id);
  assert.equal(store.jobs(agent.id)[0].next_at, new Date(2026, 10, 23, 8, 0).getTime());
  time = new Date(2026, 10, 23, 8, 0).getTime();
  await queue.kick(agent.id);
  const after = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.map((m: { body: string }) => m.body);
  assert.deepEqual(after.slice(-2), ["Time to call the garage.", "Sidebots couldn't run a job. Your Claude usage limit is reached. Try again once it resets."]);
  const [failed] = store.jobs(agent.id);
  assert.deepEqual([failed.last_run_status, failed.last_run_error, failed.run_count], ["failed", "Your Claude usage limit is reached. Try again once it resets.", 2]);
});

test("the person makes, changes, pauses and runs a job from the app, and the agent does the same with its tools", async () => {
  let time = new Date(2026, 10, 16, 9, 0).getTime(); // A Monday.
  const runs: string[] = [];
  let jobId = "";
  const { store, queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text.endsWith("pause it, and run it once")) {
      assert.match(turn.scheduleJob({ id: jobId, enabled: false }), /^Saved job \w+, "Water the plants": Every 30 min, paused, last run at 2026-11-16T09:00, succeeded\./);
      assert.match(turn.scheduleJob({ id: "nope", title: "Plants" }), /^No such job\. It is now 2026-11-16T09:00\.$/);
      assert.equal(turn.runJobNow(jobId), "It runs now, in a session of its own, and what it replies goes to the person.");
      return reply("Done.");
    }
    runs.push(turn.prompt.text);
    return reply("Water the plants.", "job-session");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Errands", avatarId: "hop" })).json;
  const jobs = `/agents/${agent.id}/jobs`;
  const plants = { title: "Plants", what: "Remind me to water the plants.", schedule: { type: "daily", time: "18:00", weekdays: [1, 3] } };
  const stands = (job: Job) => ({ title: job.title, enabled: job.enabled, next_at: job.next_at, last_run_status: job.last_run_status, run_count: job.run_count });

  // A job needs a title, what it does and a schedule that can run, and is the agent's person's alone.
  assert.deepEqual((await call(ME, "POST", jobs, { ...plants, title: " " })).json, { error: "Give the job a name." });
  assert.deepEqual((await call(ME, "POST", jobs, { ...plants, schedule: { type: "daily", time: "6pm" } })).json, { error: "Give the time of day as HH:MM on a 24-hour clock." });
  assert.deepEqual((await call(ME, "POST", jobs, { ...plants, schedule: { type: "daily", time: "18:00", weekdays: [] } })).json, { error: "Pick at least one day." });
  assert.equal((await call(HER, "POST", jobs, plants)).status, 404);
  const made = await call(ME, "POST", jobs, plants);
  assert.equal(made.status, 201);
  jobId = made.json.id;
  assert.deepEqual(stands(made.json), { title: "Plants", enabled: true, next_at: new Date(2026, 10, 16, 18, 0).getTime(), last_run_status: "never", run_count: 0 });

  // Run now runs it beside its schedule, which it keeps.
  assert.equal((await call(HER, "POST", `${jobs}/${jobId}/run`)).status, 404);
  assert.equal((await call(ME, "POST", `${jobs}/${jobId}/run`)).status, 200);
  await queue.kick(agent.id);
  assert.match(runs[0], /"Plants" \(id [\da-f]+, Mon, Wed at 18:00\), started now, beside its schedule/);
  assert.deepEqual(stands(store.job(agent.id, jobId)!), { title: "Plants", enabled: true, next_at: new Date(2026, 10, 16, 18, 0).getTime(), last_run_status: "succeeded", run_count: 1 });

  // Paused, it doesn't run at its time, and turned back on it runs at the next.
  assert.equal((await call(ME, "PATCH", `${jobs}/${jobId}`, { enabled: false })).json.enabled, false);
  time = new Date(2026, 10, 16, 18, 0).getTime();
  await queue.kick(agent.id);
  assert.equal(runs.length, 1);
  time = new Date(2026, 10, 16, 18, 30).getTime();
  assert.equal((await call(ME, "PATCH", `${jobs}/${jobId}`, { enabled: true })).json.next_at, new Date(2026, 10, 18, 18, 0).getTime());

  // A new schedule works out its next run again, and new words alone leave it.
  const moved = (await call(ME, "PATCH", `${jobs}/${jobId}`, { schedule: { type: "every", minutes: 30 } })).json;
  assert.equal(moved.next_at, time + 30 * 60_000);
  const renamed = (await call(ME, "PATCH", `${jobs}/${jobId}`, { title: "Water the plants" })).json;
  assert.deepEqual([renamed.title, renamed.what, renamed.next_at], ["Water the plants", plants.what, moved.next_at]);
  assert.equal((await call(ME, "PATCH", `${jobs}/nope`, { title: "x" })).status, 404);

  // The agent pauses it and runs it once with its tools, and a paused job runs when it is asked to.
  time = new Date(2026, 10, 16, 9, 0).getTime();
  await say(ME, agent.id, "pause it, and run it once");
  await queue.kick(agent.id);
  await queue.kick(agent.id);
  assert.equal(runs.length, 2);
  assert.deepEqual(stands(store.job(agent.id, jobId)!), { title: "Water the plants", enabled: false, next_at: moved.next_at, last_run_status: "succeeded", run_count: 2 });

  // A one-time job whose time passed while it was paused can't be turned back on.
  const once = (await call(ME, "POST", jobs, { title: "Garage", what: "Say it is time to call the garage.", schedule: { type: "once", at: time + 60_000 }, enabled: false })).json;
  time += 2 * 60_000;
  assert.deepEqual((await call(ME, "PATCH", `${jobs}/${once.id}`, { enabled: true })).json, { error: "That time has passed. Pick a time still to come." });
});

test("a monthly subscription job keeps its schedule when receipts move and returns a review pack with gaps", async () => {
  let time = new Date(2027, 0, 1).getTime();
  const custom = { unit: "month", interval: 1, start: "2027-02-01", time: "09:00", on: { day: 1 } };
  const what = "Reconcile the previous calendar month. Exclude personal plans.";
  const { store, queue, say, home, web } = setup(async (turn) => {
    const tools = Object.fromEntries(toolsFor(turn).map((tool) => [tool.name, tool]));
    const use = (name: string, args: object) => tools[name].run(z.object(tools[name].input).parse(args));
    if (turn.followUps) {
      const [saved] = store.jobs(agent.id);
      const sources = saved ? "~/Downloads, Drive, Gmail and work mail" : "Drive and Gmail";
      if (saved) assert.ok((await use("list_jobs", {})).includes(saved.what));
      await use("remember_fact", { category: "routine", key: "Subscription receipts", value: sources });
      return reply(await use("schedule_job", { ...(saved ? { id: saved.id } : { title: "Monthly subscriptions", custom }), what: saved?.what ?? what, subscription_sources: sources }));
    }
    assert.match(turn.prompt.text, /Approved sources: ~\/Downloads, Drive, Gmail and work mail/);
    assert.doesNotMatch(turn.prompt.text, /Drive and Gmail/);
    assert.equal(turn.prompt.text.match(/Approved sources:/g)?.length, 1);
    assert.ok(turn.prompt.text.includes(what));
    assert.match(turn.prompt.text, /continue with the rest/);
    assert.match(turn.instructions, /Subscription receipts: ~\/Downloads/);
    assert.match(turn.instructions, /latest directions/);
    assert.match(turn.instructions, /Never email or submit/);
    assert.equal(tools.prepare_subscription_pack.checked, "reads");
    assert.match(await use("prepare_subscription_pack", { month: "2027-01", entries: [], gaps: ["private-test-key"] }), /Keep private values out/);
    const file = store.keepFile(agent.id, { name: "receipt.pdf", bytes: Buffer.from("original") });
    await use("track_commitment", { title: "Find missing Studio receipts for January" });
    const saved = await use("drive_download", { id: "credit", filename: "credit.pdf" });
    assert.match(saved, /Downloaded "credit.pdf" to attachments\/credit\.pdf/);
    const paid = { vendor: "Studio", currency: "USD", date: "2027-01-04", kind: "payment", amount: "10.10", source: "Downloads", evidence: "original" };
    const review = await use("prepare_subscription_pack", {
      month: "2027-01",
      entries: [
        { ...paid, reference: "one", file },
        { ...paid, reference: "two", source: "Gmail", evidence: "bank_alert" },
        { ...paid, reference: "three", file: join(home, "outside.pdf") },
        { ...paid, reference: "four", source: "Drive credit", file: "attachments/credit.pdf", kind: "refund", amount: "1.25" },
      ],
      gaps: ["Work mail unavailable"],
    });
    assert.match(review, /Follow up/);
    assert.match(await use("track_commitment", { title: "Save the Drive refund" }), /Keep Google results out of saved commitments/);
    return reply(review);
  }, () => time);
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  store.setApiKey(person.id, "claude", "private-test-key");
  store.setConnection(person.id, "drive", { account: "billing@example.com", token: "test", expires: null });
  writeFileSync(join(home, "outside.pdf"), "private");
  await say(ME, agent.id, "Prepare a monthly subscription review.");
  await queue.kick(agent.id);
  const [job] = store.jobs(agent.id);
  assert.match(job.what, /Drive and Gmail/);
  await say(ME, agent.id, "Check Downloads and work mail too.");
  await queue.kick(agent.id);
  assert.deepEqual(store.jobs(agent.id).map((j) => [j.id, j.next_at]), [[job.id, job.next_at]]);
  time = job.next_at!;
  web.request = async (url, init) => {
    assert.equal(url, "https://drivemcp.googleapis.com/mcp/v1");
    const { id, params } = mcpCall(init);
    assert.equal(params.arguments.fileId, "credit");
    if (params.name === "get_file_metadata") return mcpReply(id, { id: "credit", title: "credit.pdf", mimeType: "application/pdf" });
    assert.equal(params.name, "download_file_content");
    return mcpReply(id, { content: Buffer.from("credit note").toString("base64") });
  };
  await queue.kick(agent.id);
  const message = store.messages(agent.id).at(-1)!;
  assert.equal(message.job_id, job.id, message.body);
  assert.equal(message.attachments.length, 3, message.body);
  const [summary, original, credit] = message.attachments.map((path) => readFileSync(join(store.agentHome(agent.id), path), "utf8"));
  assert.equal(original, "original");
  assert.equal(credit, "credit note");
  assert.match(summary, /2027-01-payment-1.pdf/);
  assert.match(summary, /bank alert only/);
  assert.match(summary, /original missing or unreadable/);
  assert.match(summary, /Work mail unavailable/);
  assert.match(summary, /awaiting receipts 20.20\nBalance for review USD 8.85/);
  assert.equal(store.commitments(person.id)[0].title, "Find missing Studio receipts for January");
  assert.equal(store.job(agent.id, job.id)?.next_at, new Date(2027, 2, 1, 9).getTime());
});

test("the agent schedules and edits monthly invoices and each run gets its date and month-specific instructions", async () => {
  let time = new Date(2027, 0, 1).getTime();
  const custom = { unit: "month", interval: 1, start: "2027-01-01", time: "09:00", on: { day: 24 }, weekend: "nearest", until: "2027-04-30" };
  const what = "Prepare the invoice. In February include the deposit. In April include the final balance.";
  const runs: string[] = [];
  let id = "";
  const { store, queue, call, say } = setup(async (turn) => {
    if (!turn.keepSession) {
      runs.push(turn.prompt.text);
      return reply("SILENT");
    }
    const tool = toolsFor(turn).find((tool) => tool.name === "schedule_job")!;
    const input = z.object(tool.input);
    const request = id ? { id, custom, what } : { title: "Invoices", what: "Prepare the invoice.", custom: { ...custom, time: "08:00" } };
    const saved = await tool.run(input.parse(request));
    return reply(saved + " " + turn.listJobs());
  }, () => time);
  const agent = store.createAgent(store.personByName(ME)!, "Ruby", "cog", "claude");
  await say(ME, agent.id, "Schedule invoices");
  await queue.kick(agent.id);
  const [job] = store.jobs(agent.id);
  id = job.id;
  assert.equal(job.next_at, new Date(2027, 0, 25, 8).getTime());
  await say(ME, agent.id, "Move them to nine and add the special instructions");
  await queue.kick(agent.id);
  const about = (await call(ME, "GET", `/agents/${agent.id}/about`)).json;
  assert.deepEqual(about.jobs.map((job: Job) => [job.id, job.schedule, job.what]), [[id, { type: "custom", ...custom }, what]]);
  const listed = store.messages(agent.id).at(-1)!.body;
  assert.match(listed, /nearest weekday.*2027-04-30.*next at 2027-01-25T09:00/);
  assert.ok(listed.includes(what));
  for (const [month, day] of [25, 24, 24, 23].entries()) {
    time = new Date(2027, month, day, 9).getTime();
    assert.equal(store.job(agent.id, id)?.next_at, time);
    await queue.kick(agent.id);
    assert.ok(runs[month].includes(what));
  }
  assert.match(runs[1], /2027-02-24T09:00/);
  assert.match(runs[3], /2027-04-23T09:00/);
  assert.equal(store.job(agent.id, id)?.next_at, null);
});

test("a run limit counts scheduled starts across pauses and resets only for a changed schedule", async () => {
  let time = new Date(2027, 0, 4, 8).getTime();
  const { store, queue, call } = setup(async () => reply("SILENT"), () => time);
  const agent = store.createAgent(store.personByName(ME)!, "Ruby", "cog", "claude");
  const jobs = `/agents/${agent.id}/jobs`;
  const schedule = { type: "custom", unit: "week", interval: 1, start: "2027-01-04", time: "09:00", weekdays: [1, 3], count: 2 };
  const fields = { title: "Check", what: "Check.", schedule };
  assert.equal((await call(ME, "POST", jobs, { ...fields, schedule: { ...schedule, weekdays: [] } })).status, 400);
  assert.equal((await call(ME, "POST", jobs, { ...fields, schedule: { ...schedule, weekdays: [3], until: "2027-01-05" } })).status, 400);
  const made = await call(ME, "POST", jobs, fields);
  assert.equal(made.status, 201);
  const path = `${jobs}/${made.json.id}`;
  const current = () => store.job(agent.id, made.json.id)!;
  await call(ME, "POST", path + "/run");
  await queue.kick(agent.id);
  assert.deepEqual([current().run_count, current().scheduled_runs], [1, 0]);
  time = new Date(2027, 0, 4, 9).getTime();
  await queue.kick(agent.id);
  assert.deepEqual([current().run_count, current().scheduled_runs], [2, 1]);
  await call(ME, "PATCH", path, { enabled: false });
  time = new Date(2027, 0, 7, 8).getTime();
  const resumed = await call(ME, "PATCH", path, { enabled: true, title: "Weekly check", schedule: { count: 2, weekdays: [3, 1], type: "custom", unit: "week", interval: 1, start: "2027-01-04", time: "09:00" } });
  assert.deepEqual([resumed.json.scheduled_runs, resumed.json.next_at], [1, new Date(2027, 0, 11, 9).getTime()]);
  time = resumed.json.next_at;
  await queue.kick(agent.id);
  assert.deepEqual([current().run_count, current().scheduled_runs, current().next_at], [3, 2, null]);
  await call(ME, "PATCH", path, { enabled: false });
  assert.equal((await call(ME, "PATCH", path, { enabled: true })).status, 400);
  const changed = await call(ME, "PATCH", path, { enabled: true, schedule: { ...schedule, time: "10:00" } });
  assert.deepEqual([changed.json.run_count, changed.json.scheduled_runs, changed.json.next_at], [3, 0, new Date(2027, 0, 11, 10).getTime()]);
});

test("a reply to a message tells the agent which one, and the chat pages back through older messages", async () => {
  const prompts: string[] = [];
  const { store, queue, call, say, app, phoneOf } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    return reply("The florist is Petal & Co.");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  await say(ME, agent.id, "who is the florist?");
  await queue.kick(agent.id);
  const [, answer] = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;

  const form = new FormData();
  form.append("body", "call them");
  form.append("replyTo", answer.id);
  const sent = await (await app.request(`/agents/${agent.id}/messages`, { method: "POST", headers: phoneOf(ME), body: form })).json();
  assert.equal(sent.reply_to, answer.id);
  await queue.kick(agent.id);
  assert.equal(prompts[1], 'Replying to your message: "The florist is Petal & Co."\n\ncall them');

  for (let count = 0; count < 60; count++) store.addMessage(agent.id, "agent", `note ${count}`, "done");
  const latest = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.equal(latest.length, 50);
  const older = (await call(ME, "GET", `/agents/${agent.id}/messages?before=${latest[0].id}`)).json;
  assert.deepEqual(older.map((m: { body: string }) => m.body).slice(0, 2), ["who is the florist?", "The florist is Petal & Co."]);
  assert.equal(older.length, 14);
});

test("a muted agent notifies nobody, and a hidden one comes back when it has something to say unless it is muted", async () => {
  const { store, queue, call, say, phoneOf, open } = setup(async () => reply("Booked."));
  const sent: Notice[] = [];
  startPush(store, async (_device, notice) => {
    if ("sealed" in notice) sent.push(open(phoneOf(ME), notice));
    return "sent";
  }, 0);
  await call(ME, "PUT", "/push-token", { token: "a".repeat(64), environment: "production" });
  const loud = (await call(ME, "POST", "/agents", { name: "Errands", avatarId: "hop" })).json;
  const quiet = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await call(ME, "PATCH", `/agents/${loud.id}`, { hidden: true });
  await call(ME, "PATCH", `/agents/${quiet.id}`, { hidden: true, muted: true });

  await say(ME, quiet.id, "book it");
  await queue.kick(quiet.id);
  await say(ME, loud.id, "book it");
  await queue.kick(loud.id);

  await pushed();
  const agents = (await call(ME, "GET", "/agents")).json as { id: string; hidden: boolean; unread: number }[];
  const of = (id: string) => agents.find((agent) => agent.id === id)!;
  assert.deepEqual([of(loud.id).hidden, of(quiet.id).hidden, of(quiet.id).unread], [false, true, 1]);
  assert.deepEqual(sent.map((notice) => [notice.agentId, notice.badge]), [[loud.id, 1]]);
});

test("a message sent while the agent works goes into the turn it is running, and reads as read once the agent takes it in", async () => {
  let release: (() => void) | undefined;
  const prompts: string[] = [];
  const { queue, call, say } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    await new Promise<void>((resolve) => (release = resolve));
    const [later] = turn.followUps!.take();
    prompts.push(later.text);
    turn.seen([later.id]);
    turn.replied("Booked the band and the florist.", [turn.prompt.id, later.id]);
    return { sessionId: "session-1", contextTokens: 0, cost: 0, tokens: 0 };
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  await say(ME, agent.id, "book the band");
  const working = queue.kick(agent.id);
  while (!release) await new Promise((resolve) => setTimeout(resolve, 1));
  const followUp = (await say(ME, agent.id, "and the florist")).json;
  const before = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  release();
  await working;

  const status = (messages: { id: string; status: string; seen_at: number | null }[], id: string) => messages.find((m) => m.id === id);
  assert.deepEqual([status(before, followUp.id)?.status, status(before, followUp.id)?.seen_at], ["queued", null]);
  const after = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(
    after.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]),
    [
      ["person", "book the band", "done"],
      ["person", "and the florist", "done"],
      ["agent", "Booked the band and the florist.", "done"],
    ],
  );
  assert.equal(typeof status(after, followUp.id)?.seen_at, "number");
  assert.deepEqual(prompts, ["book the band", "and the florist"]);
});

test("an agent's updates while it works wait a minute, then come no more than every few minutes, and notify nobody; its reply does", async () => {
  let time = new Date(2026, 10, 16, 9, 0).getTime();
  const answers: string[] = [];
  const { store, queue, call, say, phoneOf, open } = setup(async (turn) => {
    answers.push(turn.sendUpdate!("Started."));
    time += 2 * 60_000;
    answers.push(turn.sendUpdate!("Found three flats, checking the third."));
    time += 60_000;
    answers.push(turn.sendUpdate!("Still checking."));
    return reply("Here are the three flats.");
  }, () => time);
  const sent: Notice[] = [];
  startPush(store, async (_device, notice) => {
    if ("sealed" in notice) sent.push(open(phoneOf(ME), notice));
    return "sent";
  }, 0);
  await call(ME, "PUT", "/push-token", { token: "a".repeat(64), environment: "production" });
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await new Promise((resolve) => setTimeout(resolve, 1));
  await say(ME, agent.id, "find me a flat");
  await queue.kick(agent.id);
  await pushed();

  assert.match(answers[0], /^Too soon/);
  assert.equal(answers[1], "Sent. Carry on with the work.");
  assert.match(answers[2], /^You sent an update moments ago/);
  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(
    messages.map((m: { sender: string; body: string; interim: boolean }) => [m.sender, m.body, m.interim]),
    [
      ["person", "find me a flat", false],
      ["agent", "Found three flats, checking the third.", true],
      ["agent", "Here are the three flats.", false],
    ],
  );
  assert.deepEqual(sent.map((notice) => [notice.body, notice.badge]), [["Here are the three flats.", 1]]);
});

test("an agent's files go with its next message, an update or its reply, and open as the person's own do", async () => {
  let time = new Date(2026, 10, 16, 9, 0).getTime();
  const answers: string[] = [];
  const { home, queue, call, say, app, phoneOf } = setup(async (turn) => {
    if (turn.prompt.text !== "chart my week") {
      // A run of the job: a file sent with nothing to say goes nowhere, and one sent with a reply goes with it.
      writeFileSync(join(turn.cwd, "week.png"), "this week");
      turn.sendFiles(["week.png"]);
      return reply(time > new Date(2026, 10, 16, 9, 10).getTime() ? "Your week so far." : "SILENT");
    }
    turn.scheduleJob({ title: "Watch", what: "Chart the week.", every_minutes: 5 });
    writeFileSync(join(turn.cwd, "chart.png"), "first draft");
    writeFileSync(join(home, "Week 47 report.pdf"), "the report");
    answers.push(turn.sendFiles(["chart.png", "missing.png"]));
    answers.push(turn.sendFiles(["chart.png"]));
    // What is sent is the file as it was when the agent named it, whatever becomes of it after.
    writeFileSync(join(turn.cwd, "chart.png"), "final");
    time += 2 * 60_000;
    turn.sendUpdate!("Here is the chart so far.");
    answers.push(turn.sendFiles(["chart.png", join(home, "Week 47 report.pdf")]));
    // Files that would take the message past what it can carry are left out, and the ones already added stay.
    writeFileSync(join(turn.cwd, "film.mov"), "");
    truncateSync(join(turn.cwd, "film.mov"), MESSAGE_BYTES);
    answers.push(turn.sendFiles(["film.mov"]));
    // A file is sized before it is read, so one too large to read at all is left out the same way.
    truncateSync(join(turn.cwd, "film.mov"), 3 * 1024 ** 3);
    answers.push(turn.sendFiles(["film.mov"]));
    return reply("Both are here.");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await say(ME, agent.id, "chart my week");
  await queue.kick(agent.id);
  for (const minutes of [5, 10]) {
    time += minutes * 60_000;
    await queue.kick(agent.id);
  }

  assert.deepEqual(answers, [
    "There is no file at missing.png. Nothing was added, so give the paths again.",
    "Added. They go with the next message you send.",
    "Added. They go with the next message you send.",
    "A message carries up to 95 MB of files. Nothing was added, so send fewer or smaller ones.",
    "A message carries up to 95 MB of files. Nothing was added, so send fewer or smaller ones.",
  ]);
  const [, update, answer, fromJob, ...rest] = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json as { body: string; attachments: string[] }[];
  assert.deepEqual(rest, []);
  const names = (message: { attachments: string[] }) => message.attachments.map((path) => path.replace(/^attachments\/[0-9a-f]{8}-/, ""));
  assert.deepEqual([update.body, names(update)], ["Here is the chart so far.", ["chart.png"]]);
  assert.deepEqual([answer.body, names(answer)], ["Both are here.", ["chart.png", "Week-47-report.pdf"]]);
  assert.deepEqual([fromJob.body, names(fromJob)], ["Your week so far.", ["week.png"]]);

  const open = async (path: string) => app.request(`/agents/${agent.id}/${path}`, { headers: phoneOf(ME) });
  assert.equal(await (await open(update.attachments[0])).text(), "first draft");
  assert.equal(await (await open(answer.attachments[0])).text(), "final");
  assert.equal(await (await open(answer.attachments[1])).text(), "the report");
});

test("a job's run can't send updates", async () => {
  let time = new Date(2026, 10, 16, 9, 0).getTime();
  const updates: boolean[] = [];
  const { queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "set up") turn.scheduleJob({ title: "Watch", what: "Check.", every_minutes: 5 });
    else updates.push(turn.sendUpdate !== undefined);
    return reply("SILENT");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await say(ME, agent.id, "set up");
  await queue.kick(agent.id);
  time += 5 * 60_000;
  await queue.kick(agent.id);
  assert.deepEqual(updates, [false]);
});

test("an agent asks before it does what its provider won't decide, waits for the person's answer, and goes on by it", async () => {
  // Longer than a notification shows, with its end the part that matters.
  const long = `echo ${"a".repeat(3000)} && rm -rf ~/Downloads`;
  const answers: string[] = [];
  const { store, queue, call, say, phoneOf, open } = setup(async (turn) => {
    const question = turn.prompt.text === "and the downloads" ? command(long) : command("rm -rf ~/old", "It deletes\na folder.");
    const answer = await turn.ask(question, new AbortController().signal);
    answers.push(answer.allowed ? "allowed" : answer.words);
    return reply(answer.allowed ? "Deleted." : "Left it.");
  });
  const sent: Notice[] = [];
  startPush(store, async (_device, notice) => {
    if ("sealed" in notice) sent.push(open(phoneOf(ME), notice));
    return "sent";
  }, 0);
  await call(ME, "PUT", "/push-token", { token: "a".repeat(64), environment: "production" });
  const agent = (await call(ME, "POST", "/agents", { name: "Tidy", avatarId: "mochi" })).json;
  await new Promise((resolve) => setTimeout(resolve, 1));
  const chat = async () => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json as Message[];

  await say(ME, agent.id, "clear out the old folder");
  await pushed();
  const first = (await chat()).at(-1)!;
  assert.deepEqual([first.sender, first.ask, first.body], ["agent", "waiting", "Run a command: Clear the old folder\n\n```\nrm -rf ~/old\n```\n\n> It deletes a folder."]);
  // The phone draws the card from the question's parts.
  assert.deepEqual(first.question, command("rm -rf ~/old", "It deletes\na folder."));
  // The agent is still at work, and its ask is something to read.
  const [row] = (await call(ME, "GET", "/agents")).json;
  assert.deepEqual([row.working, row.unread], [true, 1]);
  assert.equal((await call(HER, "POST", `/agents/${agent.id}/asks/${first.id}`, { allow: true })).status, 404);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${first.id}`, {})).status, 400);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${first.id}`, { choice: "Yes" })).status, 409);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${first.id}`, { secret: "Yes" })).status, 409);
  const allowed = await call(ME, "POST", `/agents/${agent.id}/asks/${first.id}`, { allow: true });
  assert.deepEqual([allowed.status, allowed.json.ask], [200, "allowed"]);
  // An ask takes one answer.
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${first.id}`, { allow: false })).status, 409);
  await queue.kick(agent.id);
  await pushed();

  await say(ME, agent.id, "and the downloads");
  await pushed();
  const second = (await chat()).at(-1)!;
  // The chat shows all of what Allow would let happen.
  assert.equal(second.body, `Run a command: Clear the old folder\n\n\`\`\`\n${long}\n\`\`\``);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${second.id}`, { allow: false })).json.ask, "refused");
  await queue.kick(agent.id);
  await pushed();

  assert.equal(answers[0], "allowed");
  assert.match(answers[1], /^Alex said no to this\./);
  assert.deepEqual(
    (await chat()).map((message) => [message.sender, message.body.split("\n")[0], message.ask]),
    [
      ["person", "clear out the old folder", null],
      ["agent", "Run a command: Clear the old folder", "allowed"],
      ["agent", "Deleted.", null],
      ["person", "and the downloads", null],
      ["agent", "Run a command: Clear the old folder", "refused"],
      ["agent", "Left it.", null],
    ],
  );
  // The ask notifies the phone as a reply does. One short enough shows the command too, and only that one can be answered there. Its answer notifies nobody.
  assert.deepEqual(
    sent.map((notice) => [notice.body, notice.answerable, notice.messageId === first.id]),
    [
      ["Run a command: Clear the old folder\nrm -rf ~/old\nIt deletes\na folder.", true, true],
      ["Deleted.", undefined, false],
      ["Run a command: Clear the old folder", undefined, false],
      ["Left it.", undefined, false],
    ],
  );
});

test("a phone remembers a send only for this agent and account, and can revoke it mid-turn", async () => {
  const decisions: boolean[] = [];
  const { store, queue, call } = setup(async (turn) => {
    for (const account of ["home@example.com", "home@example.com", "work@example.com", "home@example.com"]) {
      const answer = await turn.askTool("gmail_send", { account, subject: "Hello", to: ["a@example.com"], body: "Hi" }, turn.stop.signal);
      decisions.push(answer.allowed);
    }
    return reply("Done");
  });
  const person = store.personByName(ME)!;
  for (const account of ["home@example.com", "work@example.com"]) store.setConnection(person.id, "gmail", { account, token: "refresh" });
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  const other = store.createAgent(person, "Pip", "cog", "claude");
  const path = `/agents/${agent.id}`;
  assert.equal((await call(HER, "PATCH", path, { approval_mode: "full" })).status, 404);
  assert.equal((await call(ME, "PATCH", path, { approval_mode: "typo" })).status, 400);
  const scopes: string[] = [];
  store.onChange((change) => {
    if (!("message" in change) || change.message.ask !== "waiting") return;
    const message = change.message;
    scopes.push(message.question!.remember!);
    queueMicrotask(async () => {
      if (scopes.length === 2) {
        const saved = store.agent(agent.id)!.approvals!;
        assert.equal(saved.length, 1);
        assert.deepEqual(store.agent(other.id)!.approvals, []);
        await call(ME, "PATCH", path, { revoke_approval: saved[0].key });
      }
      await call(ME, "POST", `${path}/asks/${message.id}`, scopes.length === 1 ? { remember: true } : { allow: false });
    });
  });
  store.addMessage(agent.id, "person", "send", "queued");
  await queue.kick(agent.id);
  assert.deepEqual(decisions, [true, true, false, false]);
  assert.deepEqual(scopes, ["Gmail send · home@example.com", "Gmail send · work@example.com", "Gmail send · home@example.com"]);
  assert.deepEqual(store.agent(agent.id)!.approvals, []);
});

test("Full access respects denied apps and still requires a person for provider requests", async () => {
  const decisions: boolean[] = [];
  const { store, queue, call } = setup(async (turn) => {
    decisions.push((await turn.askTool("gmail_send", {}, turn.stop.signal)).allowed);
    decisions.push((await turn.ask(command("echo ok"), turn.stop.signal)).allowed);
    return reply("Done");
  });
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  const path = `/agents/${agent.id}`;
  assert.equal((await call(ME, "PATCH", path, { approval_mode: "full", allowed_connections: [] })).status, 200);
  store.onChange((change) => {
    if (!("message" in change) || change.message.ask !== "waiting") return;
    queueMicrotask(() => {
      assert.equal(queue.answer(agent.id, change.message.id, { remember: true }), false);
      queue.answer(agent.id, change.message.id, false);
    });
  });
  store.addMessage(agent.id, "person", "test", "queued");
  await queue.kick(agent.id);
  assert.deepEqual(decisions, [false, false]);
});

test("a group of calendar additions waits for one decision before making any writes", async () => {
  const events = ["Breakfast", "Lunch"].map((title, i) => ({ title, start: `2026-12-2${i}`, end: `2026-12-2${i + 1}` }));
  const { store, queue, web, call } = setup(async (turn) => {
    const tool = toolsFor(turn).find((item) => item.name === "calendar_add_events")!;
    const result = await runTool(turn, tool, { events }, turn.stop.signal);
    return reply(result.text);
  });
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  store.setConnection(person.id, "calendar", { account: "alex@example.com", token: "refresh" });
  const sent: string[] = [];
  web.request = async (url, init) => {
    if (url.endsWith("/token")) return Response.json({ access_token: "access", expires_in: 3600, scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly" });
    const { id, params } = mcpCall(init);
    sent.push(params.name);
    return mcpReply(id, { id: "created" });
  };
  for (const allow of [false, true]) {
    store.addMessage(agent.id, "person", "Add both", "queued");
    const task = queue.kick(agent.id);
    await pushed();
    const card = store.messages(agent.id).at(-1)!;
    assert.equal(card.question?.what, "Add 2 events?");
    assert.match(card.question!.text!, /Breakfast[\s\S]*Lunch/);
    assert.deepEqual(sent, []);
    assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${card.id}`, { allow })).status, 200);
    await task;
  }
  assert.deepEqual(sent, ["create_event", "create_event"]);
  assert.equal(store.messages(agent.id).filter((message) => message.ask).length, 2);
});

test("a calendar move asks with the event and both local times, and withdrawing it leaves the event alone", async () => {
  const input = { id: "e1", calendar: "work@group.calendar.google.com", start: "2026-12-23T10:00", end: "2026-12-23T10:15" };
  const withdrawn = new AbortController();
  const { store, queue, say, call, web } = setup(async (turn) => {
    const answer = await turn.askTool("calendar_change_event", input, withdrawn.signal);
    return reply(answer.allowed ? await turn.useConnection("calendar_change_event", input) : "Left it.");
  });
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  store.setConnection(person.id, "calendar", { account: "alex@example.com", token: "refresh" });
  const requests: string[] = [];
  web.request = async (url, init) => {
    if (url.endsWith("/token")) return Response.json({ access_token: "access", expires_in: 3600, scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly" });
    const { id, params } = mcpCall(init);
    requests.push(params.name);
    if (params.name === "list_calendars") return mcpReply(id, { calendars: [{ id: input.calendar, summary: "Work" }] });
    return mcpReply(id, { id: "e1", summary: "Call Alex", start: { dateTime: new Date("2026-12-15T10:00").toISOString() }, end: { dateTime: new Date("2026-12-15T10:15").toISOString() } });
  };
  await say(ME, agent.id, "move the call");
  await pushed();
  const message = ((await call(ME, "GET", `/agents/${agent.id}/messages`)).json as Message[]).at(-1)!;
  withdrawn.abort();
  await queue.kick(agent.id);
  assert.equal(message.ask, "waiting");
  const question = message.question!;
  assert.deepEqual([question.title, question.what, JSON.parse(question.detail)], ["Google Calendar", "Move “Call Alex”?", { ...input, account: "alex@example.com" }]);
  assert.deepEqual(question.facts.map(([label, value]) => [label, value.replace(/\s+/g, " ")]), [
    ["Calendar", "Work"],
    ["From", "Tue, 15 Dec 2026, 10:00 – 10:15 am"],
    ["To", "Wed, 23 Dec 2026, 10:00 – 10:15 am"],
  ]);
  assert.equal(store.message(agent.id, message.id)?.ask, "unanswered");
  assert.deepEqual(requests, ["list_calendars", "get_event"]);
});

test("a calendar write keeps the approved calendar and checks for edits at both approval prompts", async () => {
  const input = { id: "e1", calendar: "Work", start: "2026-12-23T10:15", guests: ["anna@example.com"] };
  const { store, queue, say, call, web } = setup(async (turn) => {
    const tool = toolsFor(turn).find((each) => each.name === "calendar_change_event")!;
    return reply((await runTool(turn, tool, input, turn.stop.signal)).text);
  });
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  store.setConnection(person.id, "calendar", { account: "alex@example.com", token: "refresh" });
  const event = { id: "e1", summary: "Call", start: { dateTime: "2026-12-23T10:00" }, end: { dateTime: "2026-12-23T11:00" }, attendees: [{ email: "anna@example.com" }] };
  const writes: string[] = [];
  let calendar = "work-id";
  web.request = async (url, init) => {
    if (url.endsWith("/token")) return Response.json({ access_token: "access", expires_in: 3600, scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly" });
    const { id, params } = JSON.parse(String(init?.body));
    if (params.name === "list_calendars") return mcpReply(id, { calendars: [{ id: calendar, summary: "Work" }] });
    assert.equal(params.arguments.calendarId, "work-id");
    if (params.name === "get_event") return mcpReply(id, event);
    assert.equal(params.name, "update_event");
    assert.equal(params.arguments.endTime, "2026-12-23T11:00:00");
    writes.push(params.inputResponses?.approval_choice.content.approval_choice ?? "preview");
    if (params.requestState) return mcpReply(id, event);
    const field = { title: "Update?", enum: ["ALLOW_ONCE", "DENY_ONCE"], enumNames: ["Allow", "Deny"] };
    const form = { method: "elicitation/create", params: { mode: "form", message: "Preview", requestedSchema: { properties: { approval_choice: field } } } };
    return Response.json({ jsonrpc: "2.0", id, result: { resultType: "input_required", requestState: "private", inputRequests: { approval_choice: form } } });
  };
  const approve = async (body: object) => {
    const card = store.messages(agent.id).at(-1)!;
    assert.equal(card.ask, "waiting");
    assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${card.id}`, body)).status, 200);
  };
  for (const change of ["end", "guests", "none"]) {
    calendar = "work-id";
    event.end.dateTime = "2026-12-23T11:00";
    event.attendees.length = 1;
    await say(ME, agent.id, "Move the call");
    await pushed();
    calendar = "replacement";
    if (change === "end") event.end.dateTime = "2026-12-23T12:00";
    await approve({ allow: true });
    if (change !== "end") {
      await pushed();
      if (change === "guests") event.attendees.push({ email: "pat@example.com" });
      await approve({ choice: "Allow" });
    }
    await queue.kick(agent.id);
    if (change !== "none") assert.match(store.messages(agent.id).at(-1)!.body, /changed during approval/);
  }
  assert.deepEqual(writes, ["preview", "preview", "ALLOW_ONCE"]);
});

test("an ask closes unanswered when the person sends a message instead, takes too long, or the turn ends, and a restart closes the ones it left", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answers: string[] = [];
  const withdrawn = new AbortController();
  const { store, queue, call, say } = setup(async (turn) => {
    const later: string[] = [];
    turn.followUps!.onArrival(() => later.push(...turn.followUps!.take().map((each) => each.id)));
    const asking = turn.ask(command("make clean"), withdrawn.signal);
    if (turn.prompt.text === "and crash") throw new Error("Claude Code stopped.");
    const answer = await asking;
    answers.push(answer.allowed ? "allowed" : answer.words);
    turn.seen(later);
    turn.replied("Done.", [turn.prompt.id, ...later]);
    return { sessionId: "session-1", contextTokens: 0, cost: 0, tokens: 0 };
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Tidy", avatarId: "mochi" })).json;
  const chat = async () => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json as { id: string; ask: string | null }[];
  const asks = async () => (await chat()).flatMap((message) => message.ask ?? []);

  await say(ME, agent.id, "tidy up");
  assert.deepEqual(await asks(), ["waiting"]);
  await say(ME, agent.id, "wait, not the build folder");
  await queue.kick(agent.id);

  await say(ME, agent.id, "tidy up again");
  assert.deepEqual(await asks(), ["unanswered", "waiting"]);
  t.mock.timers.tick(30 * 60_000);
  await queue.kick(agent.id);

  // This turn ends with its ask still waiting.
  await say(ME, agent.id, "and crash");
  await queue.kick(agent.id);

  // Claude Code takes this one back.
  await say(ME, agent.id, "once more");
  assert.deepEqual(await asks(), ["unanswered", "unanswered", "unanswered", "waiting"]);
  withdrawn.abort();
  await queue.kick(agent.id);

  assert.match(answers[0], /^Alex sent a message instead of answering\./);
  assert.match(answers[1], /^Alex didn't answer in time\./);
  assert.deepEqual(await asks(), ["unanswered", "unanswered", "unanswered", "unanswered"]);
  // Nothing is left for an answer to reach.
  const last = (await chat()).findLast((message) => message.ask)!;
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${last.id}`, { allow: true })).status, 409);

  // A server that stops mid-turn leaves its ask waiting, and the next start closes it.
  store.addMessage(agent.id, "agent", "Can I run this command?", "done", { ask: "waiting" });
  store.requeueInterrupted();
  assert.deepEqual((await asks()).at(-1), "unanswered");
});

test("the switch notice a server leaves when it stops mid hand-over is done with, and not taken for a fresh start", async () => {
  const { store, queue, call, say } = setup(async () => reply("sure"));
  const agent = (await call(ME, "POST", "/agents", { name: "Tony", avatarId: "mochi" })).json;
  const opus = { provider: "claude", model: "opus", effort: "medium", fast: false } as const;
  const sol = { provider: "codex", model: "sol", effort: "medium", fast: false } as const;
  store.addMessage(agent.id, "sidebots", "Switched from Claude Opus 5.5 Medium to GPT-6.2 Sol Medium", "running", { switched: { from: opus, to: sol } });
  store.requeueInterrupted();
  assert.equal(store.nextQueued(agent.id), undefined);
  await say(ME, agent.id, "hi");
  await queue.kick(agent.id);
  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]);
  assert.deepEqual(messages, [
    ["sidebots", "Switched from Claude Opus 5.5 Medium to GPT-6.2 Sol Medium", "done"],
    ["person", "hi", "done"],
    ["agent", "sure", "done"],
  ]);
});

/** A turn that works until it is stopped, as a provider's does: it then ends with no reply, in the session it had. */
const untilStopped = (turn: Turn, sessionId = "session-1") =>
  new Promise<Answer>((resolve) => turn.stop.signal.addEventListener("abort", () => resolve({ sessionId, contextTokens: 0, cost: 0, tokens: 0 })));

function fakeCaffeinate() {
  const runs: (EventEmitter & { command: string; args: string[]; stops: number })[] = [];
  const launch = ((command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { command, args, stops: 0, unref() {}, kill() { this.stops++; } });
    runs.push(child);
    return child;
  }) as unknown as typeof spawn;
  return { launch, runs, stops: () => runs.map((run) => run.stops) };
}

test("chat, jobs and started suggestions keep the Mac awake until the last turn finishes, stops or fails", async () => {
  const { launch, runs, stops } = fakeCaffeinate();
  const { store, queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "plan") {
      turn.scheduleJob({ title: "Watch", what: "Check the price.", every_minutes: 5 });
      turn.suggest({ title: "Compare", why: "", what: "Compare prices." });
      return reply("Watching.");
    }
    if (turn.prompt.text.includes("started a piece of work you suggested")) throw new Error("Failed");
    return untilStopped(turn);
  }, Date.now, undefined, keepMacAwake("darwin", launch));
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await queue.kick(agent.id);
  assert.deepEqual(stops(), []);
  await say(ME, agent.id, "plan");
  await queue.kick(agent.id);
  assert.deepEqual(stops(), [1]);
  assert.deepEqual([runs[0].command, runs[0].args], ["/usr/bin/caffeinate", ["-i", "-w", String(process.pid)]]);

  const [job] = store.jobs(agent.id);
  queue.runJobNow(agent.id, job.id);
  assert.deepEqual(stops(), [1, 0]);
  await say(ME, agent.id, "any news?");
  runs[0].emit("exit");
  queue.stopRun(agent.id, job.id);
  assert.deepEqual(stops(), [1, 0]);
  queue.stop(agent.id);
  assert.deepEqual(stops(), [1, 1]);
  await queue.kick(agent.id);

  const [offer] = store.waitingSuggestions(agent.id);
  queue.answer(agent.id, offer.id, true);
  assert.deepEqual(stops(), [1, 1, 0]);
  await queue.kick(agent.id);
  assert.deepEqual(stops(), [1, 1, 1]);
});

test("only Macs start caffeinate and a launch failure leaves the next turn free to retry", (t) => {
  const { launch, runs, stops } = fakeCaffeinate();
  const log = t.mock.method(console, "error", () => {});
  const first = new AbortController();
  keepMacAwake("linux", launch)(first.signal);
  assert.deepEqual(stops(), []);
  const start = t.mock.fn(launch);
  start.mock.mockImplementationOnce(() => { throw new Error("Unavailable"); });
  const hold = keepMacAwake("darwin", start);
  hold(new AbortController().signal)?.[Symbol.dispose]();
  using one = hold(first.signal);
  runs[0].emit("error", new Error("Unavailable"));
  assert.equal(log.mock.callCount(), 2);
  const second = new AbortController();
  using two = hold(second.signal);
  second.abort();
  assert.deepEqual(stops(), [0, 0]);
  first.abort();
  assert.deepEqual(stops(), [0, 1]);
});

test("stopping an agent ends the turn it is running, says so in the chat, and the next message carries on in the same session", async () => {
  const turns: Turn[] = [];
  const { store, queue, call, say, phoneOf, open } = setup(async (turn) => {
    turns.push(turn);
    return turn.prompt.text === "book the band" ? untilStopped(turn) : reply("Carrying on.");
  });
  const sent: Notice[] = [];
  startPush(store, async (_device, notice) => {
    if ("sealed" in notice) sent.push(open(phoneOf(ME), notice));
    return "sent";
  }, 0);
  await call(ME, "PUT", "/push-token", { token: "a".repeat(64), environment: "production" });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  const shown = async () => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]);

  // With nothing running there is nothing to stop, and nothing is said.
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/stop`)).status, 200);
  assert.deepEqual(await shown(), []);

  await say(ME, agent.id, "book the band");
  const working = queue.kick(agent.id);
  assert.equal((await call(HER, "POST", `/agents/${agent.id}/stop`)).status, 404);
  assert.equal(turns[0].stop.signal.aborted, false);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/stop`)).status, 200);
  await working;

  assert.deepEqual(await shown(), [
    ["person", "book the band", "done"],
    ["sidebots", "Stopped", "done"],
  ]);
  // The agent rests, with the session the stopped turn was in. Stopping it is nothing to read or be told of.
  const [stopped] = (await call(ME, "GET", "/agents")).json;
  assert.deepEqual([stopped.working, stopped.session_id, stopped.unread], [false, "session-1", 0]);
  await pushed();
  assert.deepEqual(sent, []);

  await say(ME, agent.id, "carry on");
  await queue.kick(agent.id);
  assert.deepEqual([turns[1].sessionId, turns[1].prompt.text], ["session-1", "carry on"]);
  assert.deepEqual((await shown()).slice(-2), [
    ["person", "carry on", "done"],
    ["agent", "Carrying on.", "done"],
  ]);
});

test("a stopped turn leaves what the agent never read to send again, and a message sent after the stop gets its own turn", async () => {
  const turns: Turn[] = [];
  let read: (() => void) | undefined;
  let end: (() => void) | undefined;
  const { queue, call, say } = setup(async (turn) => {
    turns.push(turn);
    if (turns.length > 1) return reply("On it.");
    // The agent reads the first follow-up at a pause, then works on. Like a provider, the turn takes what is sent into it until it is stopped, and then takes a moment to end, in which it reports one more message read.
    await new Promise<void>((resolve) => (read = resolve));
    turn.seen(turn.followUps!.take().map((each) => each.id));
    const taken: { id: string; text: string }[] = [];
    const stopTaking = turn.followUps!.onArrival(() => taken.push(...turn.followUps!.take()));
    await new Promise<void>((resolve) => turn.stop.signal.addEventListener("abort", () => resolve()));
    stopTaking();
    turn.seen(taken.filter((each) => each.text === "and a DJ").map((each) => each.id));
    await new Promise<void>((resolve) => (end = resolve));
    return { sessionId: "session-1", contextTokens: 0, cost: 0, tokens: 0 };
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  await say(ME, agent.id, "book the band");
  const working = queue.kick(agent.id);
  await say(ME, agent.id, "and the florist");
  read!();
  await say(ME, agent.id, "and a cake");
  await say(ME, agent.id, "and a DJ");
  await call(ME, "POST", `/agents/${agent.id}/stop`);
  await say(ME, agent.id, "only the band, after all");
  end!();
  await working;

  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(
    messages.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]),
    [
      ["person", "book the band", "done"],
      ["person", "and the florist", "done"],
      ["person", "and a cake", "failed"],
      ["person", "and a DJ", "done"],
      ["person", "only the band, after all", "done"],
      ["sidebots", "Stopped", "done"],
      ["agent", "On it.", "done"],
    ],
  );
  assert.deepEqual([turns.length, turns[1].prompt.text, turns[1].sessionId], [2, "only the band, after all", "session-1"]);
});

test("a job runs beside the chat, so a message sent meanwhile has its turn, and removing the job stops its run", async () => {
  let time = new Date(2026, 10, 16, 9, 0).getTime();
  const runs: Turn[] = [];
  const { store, queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "watch the price") {
      turn.scheduleJob({ title: "Watch", what: "Check the price.", every_minutes: 5 });
      return reply("Watching.");
    }
    if (!turn.prompt.text.startsWith("This is a run of one of your jobs")) return reply("Not yet.");
    runs.push(turn);
    return untilStopped(turn, "job-session");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await say(ME, agent.id, "watch the price");
  await queue.kick(agent.id);

  time += 5 * 60_000;
  const running = queue.kick(agent.id);
  await say(ME, agent.id, "any drop yet?");
  await pushed();
  // The chat had its turn while the job's run goes on, and stopping the chat leaves the run alone.
  const bodies = async () => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]);
  assert.deepEqual(await bodies(), [
    ["person", "watch the price", "done"],
    ["agent", "Watching.", "done"],
    ["person", "any drop yet?", "done"],
    ["agent", "Not yet.", "done"],
  ]);
  await call(ME, "POST", `/agents/${agent.id}/stop`);
  assert.equal(runs[0].stop.signal.aborted, false);

  time += 60_000;
  const [job] = store.jobs(agent.id);
  assert.equal((await call(ME, "DELETE", `/agents/${agent.id}/jobs/${job.id}`)).status, 200);
  await running;
  assert.equal(runs[0].stop.signal.aborted, true);
  assert.equal((await bodies()).length, 4);
  assert.deepEqual(store.jobs(agent.id), []);
  // The chat's session is the one it had.
  assert.equal((await call(ME, "GET", "/agents")).json[0].session_id, "session-1");
});

test("an agent offers work as suggestions under its reply, which tell nobody by themselves, and its next ones take the place of those left unanswered", async () => {
  const { store, queue, call, say, phoneOf, open } = setup(async (turn) => {
    if (turn.prompt.text === "what's on today?") {
      assert.match(turn.suggest({ title: "Reply to the plumber's quote", why: "Marlow Plumbing asked for an answer by Friday.", what: "Draft a yes to the quote." }), /^Offered\. It goes to Alex as a card under your reply\./);
      assert.match(turn.suggest({ title: "Renew the car insurance", why: "It runs out on 3 December.", what: "Compare three quotes." }), /^Offered\./);
      assert.equal(turn.suggest({ title: " ", why: "", what: "Something." }), "A suggestion needs a title and what you will do.");
      assert.match(turn.suggest({ title: "Book the dentist", why: "", what: "Find a slot next week." }), /^Offered\./);
      assert.equal(turn.suggest({ title: "A fourth", why: "", what: "Something." }), "3 is the most to suggest at once. Keep the ones that matter most.");
      return reply("The dentist at 11:30, and two emails need a reply.");
    }
    turn.suggest({ title: "Water the plants", why: "", what: "Remind Alex this evening." });
    return reply("Nothing new.");
  });
  const sent: Notice[] = [];
  startPush(store, async (_device, notice) => {
    if ("sealed" in notice) sent.push(open(phoneOf(ME), notice));
    return "sent";
  }, 0);
  await call(ME, "PUT", "/push-token", { token: "a".repeat(64), environment: "production" });
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  type Said = { id: string; body: string; ask: string | null; interim: boolean; status: string; question: Question | null };
  const chat = async (): Promise<Said[]> => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;

  await say(ME, agent.id, "what's on today?");
  await queue.kick(agent.id);
  await pushed();
  const first = await chat();
  // The reply comes first, and what the agent offered follows it.
  assert.deepEqual(first.map((m) => [m.body.split("\n")[0], m.ask, m.interim]), [
    ["what's on today?", null, false],
    ["The dentist at 11:30, and two emails need a reply.", null, false],
    ["Suggestion: Reply to the plumber's quote", "waiting", true],
    ["Suggestion: Renew the car insurance", "waiting", true],
    ["Suggestion: Book the dentist", "waiting", true],
  ]);
  assert.deepEqual(first[2].question, { kind: "work", title: "Suggestion", what: "Reply to the plumber's quote", facts: [], detail: "Draft a yes to the quote.", why: "Marlow Plumbing asked for an answer by Friday." });
  assert.deepEqual(first[4].question, { kind: "work", title: "Suggestion", what: "Book the dentist", facts: [], detail: "Find a slot next week." });
  // Only the reply notified the person, and only it is unread.
  assert.deepEqual(sent.map((notice) => notice.body), ["The dentist at 11:30, and two emails need a reply."]);
  const [shown] = (await call(ME, "GET", "/agents")).json;
  assert.deepEqual([shown.unread, shown.working, shown.work], [1, false, []]);

  // Not now, which only the person the agent belongs to can say.
  assert.equal((await call(HER, "POST", `/agents/${agent.id}/asks/${first[3].id}`, { allow: false })).status, 404);
  const refused = await call(ME, "POST", `/agents/${agent.id}/asks/${first[3].id}`, { allow: false });
  assert.deepEqual([refused.status, refused.json.ask, refused.json.status], [200, "refused", "done"]);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${first[3].id}`, { allow: true })).status, 409);

  await say(ME, agent.id, "anything else?");
  await queue.kick(agent.id);
  assert.deepEqual((await chat()).filter((m) => m.question).map((m) => [m.question!.what, m.ask]), [
    ["Reply to the plumber's quote", "unanswered"],
    ["Renew the car insurance", "refused"],
    ["Book the dentist", "unanswered"],
    ["Water the plants", "waiting"],
  ]);
  // One that gave way can no longer be started.
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${first[2].id}`, { allow: true })).status, 409);
});

test("work the person starts from a suggestion runs beside the chat, in a session of its own, and its reply answers the suggestion", async () => {
  let finish!: () => void;
  const held = new Promise<void>((resolve) => (finish = resolve));
  const turns: [string, string | null, boolean, boolean][] = [];
  const { queue, call, say } = setup(async (turn) => {
    turns.push([turn.prompt.text, turn.sessionId, turn.keepSession, turn.followUps !== undefined]);
    if (turn.prompt.text === "what's on today?") {
      turn.suggest({ title: "Reply to the plumber's quote", why: "Marlow Plumbing asked for an answer by Friday.", what: "Draft a yes to the quote." });
      return reply("Two emails need a reply.");
    }
    if (turn.prompt.text.includes("started a piece of work you suggested")) {
      await held;
      turn.suggest({ title: "Book the plumber's visit", why: "The quote is accepted.", what: "Offer Thursday morning." });
      return reply("The draft is ready.", "work-session");
    }
    return reply(turn.prompt.text.endsWith("send it") ? "Sent." : "Dinner is at 7.");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  type Said = { id: string; body: string; ask: string | null; status: string; reply_to: string | null; job_id: string | null; interim: boolean };
  const chat = async (): Promise<Said[]> => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  const shown = async () => (await call(ME, "GET", "/agents")).json[0];
  await say(ME, agent.id, "what's on today?");
  await queue.kick(agent.id);
  const card = (await chat())[2];

  const started = await call(ME, "POST", `/agents/${agent.id}/asks/${card.id}`, { allow: true });
  assert.deepEqual([started.status, started.json.ask, started.json.status], [200, "allowed", "running"]);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${card.id}`, { allow: true })).status, 409);

  // While its run goes on, the chat is free: the agent answers there, and counts as at work beside it.
  await say(ME, agent.id, "what time is dinner?");
  await pushed();
  assert.deepEqual((await chat()).slice(3).map((m) => m.body), ["what time is dinner?", "Dinner is at 7."]);
  let agentNow = await shown();
  assert.deepEqual([agentNow.working, agentNow.work.map((work: Said) => [work.id, work.status])], [false, [[card.id, "running"]]]);
  assert.equal((await call(ME, "PUT", `/agents/${agent.id}/activity-token`, { token: "b".repeat(128), environment: "production" })).status, 200);

  finish();
  await queue.kick(agent.id);
  const after = await chat();
  // What the run replied answers the suggestion, and what it offered next follows.
  assert.deepEqual(after.slice(5).map((m) => [m.body.split("\n")[0], m.reply_to, m.job_id, m.interim]), [
    ["The draft is ready.", card.id, card.id, false],
    ["Suggestion: Book the plumber's visit", null, card.id, true],
  ]);
  assert.equal(after[2].status, "done");
  agentNow = await shown();
  assert.deepEqual([agentNow.work, agentNow.session_id, agentNow.unread], [[], "session-1", 3]);
  // The run was given what the agent wrote for it, in a session of its own that nobody talks to.
  const run = turns.find(([text]) => text.includes("started a piece of work you suggested"))!;
  assert.match(run[0], /^Alex started a piece of work you suggested: "Reply to the plumber's quote"\. You offered it because: Marlow Plumbing asked for an answer by Friday\. What you wrote for it:\n\nDraft a yes to the quote\.\n\nDo it now\./);
  assert.deepEqual(run.slice(1), [null, false, false]);
  assert.deepEqual((await call(ME, "GET", `/agents/${agent.id}/about`)).json.work.map((work: Said) => [work.id, work.status]), [[card.id, "done"]]);

  // The chat's session hears what the run sent with the next message, though it replied in between, and hears it once.
  await say(ME, agent.id, "send it");
  await queue.kick(agent.id);
  assert.match(turns.at(-1)![0], /^Your jobs and the work Alex started run in sessions of their own\. They sent Alex these messages, which this session hasn't seen:\n\nYou: The draft is ready\.\n\nYou: Suggestion: Book the plumber's visit[\s\S]*Alex's new message:\n\nsend it$/);
  assert.deepEqual(turns.at(-1)!.slice(1), ["session-1", true, true]);
  await say(ME, agent.id, "thanks");
  await queue.kick(agent.id);
  assert.equal(turns.at(-1)![0], "thanks");
});

test("work started as the agent's own lane finds nothing to do still runs", async () => {
  const { queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text !== "plan the week") return reply("Chased.", "work-session");
    turn.suggest({ title: "Chase the invoice", why: "", what: "Chase it." });
    return reply("One thing.");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  await say(ME, agent.id, "plan the week");
  await queue.kick(agent.id);
  const card = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json[2];

  // A kick finds the lane with nothing to do, and the start comes before the lane has let go.
  const idle = queue.kick(agent.id);
  assert.equal(queue.answer(agent.id, card.id, true), true);
  await idle;
  const after = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual([after[2].status, after.at(-1).body, after.at(-1).reply_to], ["done", "Chased.", card.id]);
});

test("work that fails says so, an ask it raises answers its suggestion and outlasts the chat's turns, and a no to work that was started stops it", async () => {
  const runs: Turn[] = [];
  let fails = true;
  const { queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "plan the week") {
      for (const title of ["Chase the invoice", "Tidy the inbox", "Book the van"]) turn.suggest({ title, why: "", what: `${title}.` });
      return reply("Three things.");
    }
    if (!turn.prompt.text.includes("started a piece of work you suggested")) return reply("ok");
    if (fails) throw new Error("The provider is down.");
    runs.push(turn);
    if (turn.prompt.text.includes('"Tidy the inbox"')) {
      const answer = await turn.ask(command("rm -rf ~/old"), turn.stop.signal);
      return reply(answer.allowed ? "Tidied." : "Left as it was.", "work-session");
    }
    return untilStopped(turn, "work-session");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  type Said = { id: string; sender: string; body: string; ask: string | null; status: string; reply_to: string | null };
  const chat = async (): Promise<Said[]> => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  const answer = (id: string, allow: boolean) => call(ME, "POST", `/agents/${agent.id}/asks/${id}`, { allow });
  await say(ME, agent.id, "plan the week");
  await queue.kick(agent.id);
  const [invoice, inbox, van] = (await chat()).slice(2);

  // A run that fails leaves the work failed, and the chat says why.
  await answer(invoice.id, true);
  await queue.kick(agent.id);
  let now = await chat();
  assert.deepEqual([now[2].ask, now[2].status], ["allowed", "failed"]);
  assert.deepEqual([now.at(-1)!.sender, now.at(-1)!.body, now.at(-1)!.status], ["sidebots", 'Sidebots couldn\'t finish "Chase the invoice". The provider is down.', "failed"]);

  // An ask the run raises answers its suggestion. A message in the chat has its own turn, and doesn't close it.
  fails = false;
  await answer(inbox.id, true);
  await pushed();
  const asked = (await chat()).at(-1)!;
  assert.deepEqual([asked.ask, asked.reply_to], ["waiting", inbox.id]);
  await say(ME, agent.id, "how is it going?");
  await pushed();
  assert.deepEqual((await chat()).slice(-2).map((m) => m.body), ["how is it going?", "ok"]);
  assert.equal((await chat()).find((m) => m.id === asked.id)!.ask, "waiting");

  // Work that waits for its run leaves the line on a no, and a no to the one that runs stops it.
  await answer(van.id, true);
  assert.equal((await chat()).find((m) => m.id === van.id)!.status, "queued");
  assert.deepEqual([(await answer(van.id, false)).status, (await chat()).find((m) => m.id === van.id)!.status], [200, "failed"]);
  assert.equal((await answer(van.id, false)).status, 409);
  // The answer says the work is over at once, before its run has ended.
  const stopped = await answer(inbox.id, false);
  assert.deepEqual([stopped.status, stopped.json.status], [200, "failed"]);
  await queue.kick(agent.id);
  now = await chat();
  assert.deepEqual([runs.length, runs[0].stop.signal.aborted], [1, true]);
  assert.deepEqual([now.find((m) => m.id === inbox.id)!.status, now.find((m) => m.id === asked.id)!.ask], ["failed", "unanswered"]);
  // Nothing was sent for the stopped run, and the agent has no work left.
  assert.deepEqual(now.slice(-2).map((m) => m.body), ["how is it going?", "ok"]);
  assert.deepEqual((await call(ME, "GET", "/agents")).json[0].work, []);
});

test("stopping a fresh start calls it off, and the agent keeps its session", async () => {
  const turns: Turn[] = [];
  const { queue, call, say } = setup(async (turn) => {
    turns.push(turn);
    return turn.prompt.text.startsWith("This session is about to be replaced") ? untilStopped(turn) : reply("sure");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  await say(ME, agent.id, "book the band");
  await queue.kick(agent.id);

  await call(ME, "POST", `/agents/${agent.id}/fresh-start`);
  await call(ME, "POST", `/agents/${agent.id}/stop`);
  await say(ME, agent.id, "any news?");
  await queue.kick(agent.id);

  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;
  assert.deepEqual(
    messages.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]),
    [
      ["person", "book the band", "done"],
      ["agent", "sure", "done"],
      ["sidebots", "Fresh start", "done"],
      ["sidebots", "Stopped", "done"],
      ["person", "any news?", "done"],
      ["agent", "sure", "done"],
    ],
  );
  assert.deepEqual([turns[2].sessionId, turns[2].prompt.text], ["session-1", "any news?"]);
});

test("deleting an agent stops the turn it is running, and runs nothing that waited for it", async () => {
  const turns: Turn[] = [];
  const { store, queue, call, say } = setup(async (turn) => {
    turns.push(turn);
    return untilStopped(turn);
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  await call(ME, "POST", `/agents/${agent.id}/fresh-start`);
  const working = queue.kick(agent.id);
  await say(ME, agent.id, "find me a flat");
  const said: string[] = [];
  store.onChange((change) => "message" in change && said.push(change.message.body));

  assert.equal((await call(ME, "DELETE", `/agents/${agent.id}`)).status, 200);
  await working;
  assert.deepEqual([turns.length, said], [1, []]);
  assert.deepEqual((await call(ME, "GET", "/agents")).json, []);
});

test("a message the agent never answered is sent again as it was, with its file and the message it answers", async () => {
  const prompts: string[] = [];
  const { queue, call, app, phoneOf } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    if (prompts.length === 2) throw new Error("Signed out.");
    return reply("It is a receipt.");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Maya", avatarId: "moss" })).json;
  const first = (await call(ME, "POST", `/agents/${agent.id}/messages`, { body: "what is this?" })).json;
  await queue.kick(agent.id);
  const [, answer] = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json;

  // A photo with no words, in answer to the agent's reply, in a turn that fails.
  const form = new FormData();
  form.append("body", "");
  form.append("replyTo", answer.id);
  form.append("files", new File(["jpeg bytes"], "IMG_0042.jpg", { type: "image/jpeg" }));
  const photo = await (await app.request(`/agents/${agent.id}/messages`, { method: "POST", headers: phoneOf(ME), body: form })).json();
  await queue.kick(agent.id);
  const status = async () => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.find((m: { id: string }) => m.id === photo.id).status;
  assert.equal(await status(), "failed");

  assert.equal((await call(HER, "POST", `/agents/${agent.id}/messages/${photo.id}/resend`)).status, 404);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/messages/${first.id}/resend`)).status, 404);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/messages/${photo.id}/resend`)).status, 200);
  await queue.kick(agent.id);

  assert.equal(await status(), "done");
  assert.ok(prompts[2].startsWith('Replying to your message: "It is a receipt."') && prompts[2].endsWith(`Sent with this message: ${photo.attachments[0]}`));
  assert.equal(prompts[2], prompts[1]);
});

test("a stop that lands as the last reply comes in says nothing, unless a message of the person's was still unread", async () => {
  let end: (() => void) | undefined;
  let turns = 0;
  // Each turn replies, then takes a moment to end, in which it takes no more messages.
  const { queue, call, say } = setup(async (turn) => {
    turns++;
    turn.replied("Booked.", [turn.prompt.id]);
    await new Promise<void>((resolve) => (end = resolve));
    return { sessionId: "session-1", contextTokens: 0, cost: 0, tokens: 0 };
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  const shown = async () => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json.map((m: { sender: string; body: string; status: string }) => [m.sender, m.body, m.status]);

  await say(ME, agent.id, "book the band");
  let working = queue.kick(agent.id);
  await call(ME, "POST", `/agents/${agent.id}/stop`);
  end!();
  await working;
  const replied = [
    ["person", "book the band", "done"],
    ["agent", "Booked.", "done"],
  ];
  assert.deepEqual(await shown(), replied);

  await say(ME, agent.id, "and the florist");
  working = queue.kick(agent.id);
  await say(ME, agent.id, "and a cake");
  await call(ME, "POST", `/agents/${agent.id}/stop`);
  end!();
  await working;
  assert.deepEqual(await shown(), [
    ...replied,
    ["person", "and the florist", "done"],
    ["agent", "Booked.", "done"],
    ["person", "and a cake", "failed"],
    ["sidebots", "Stopped", "done"],
  ]);
  assert.equal(turns, 2);
});

test("stopping a turn that waits on an ask closes the ask, and the turn is counted with what it cost", async () => {
  const answers: string[] = [];
  const { queue, call, say } = setup(async (turn) => {
    void turn.ask(command("rm -rf ~/old"), new AbortController().signal).then((answer) => answers.push(answer.allowed ? "allowed" : answer.words));
    return { ...(await untilStopped(turn)), cost: 0.5 };
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Tidy", avatarId: "mochi" })).json;
  const chat = async () => (await call(ME, "GET", `/agents/${agent.id}/messages`)).json as { id: string; sender: string; body: string; status: string; ask: string | null }[];

  await say(ME, agent.id, "clear out the old folder");
  const ask = (await chat()).at(-1)!;
  assert.equal(ask.ask, "waiting");
  await call(ME, "POST", `/agents/${agent.id}/stop`);
  await queue.kick(agent.id);

  assert.deepEqual(
    (await chat()).map((message) => [message.sender, message.body.split("\n")[0], message.status, message.ask]),
    [
      ["person", "clear out the old folder", "done", null],
      ["agent", "Run a command: Clear the old folder", "done", "unanswered"],
      ["sidebots", "Stopped", "done", null],
    ],
  );
  assert.deepEqual(answers, ["The turn ended."]);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${ask.id}`, { allow: true })).status, 409);
  assert.equal((await call(ME, "GET", "/agents")).json[0].working, false);
  const used = (await call(ME, "GET", "/usage")).json.used.map((each: { kind: string; turns: number; cost: number }) => [each.kind, each.turns, each.cost]);
  assert.deepEqual(used, [["reply", 1, 0.5]]);
});

/** Two of Alex's agents, and a fake provider that is handed each turn with whether it is Cog's. */
async function twoAgents(answer: (turn: Turn, cogs: boolean) => Promise<Answer>, starts?: (turn: Turn, cogs: boolean) => Promise<void>) {
  let cogId = "";
  const cogs = (turn: Turn) => turn.cwd.endsWith(cogId);
  const sidebots = setup((turn) => answer(turn, cogs(turn)), Date.now, starts && ((turn) => starts(turn, cogs(turn))));
  const mochi = (await sidebots.call(ME, "POST", "/agents", { name: "Mochi", avatarId: "mochi" })).json as { id: string };
  const cog = (await sidebots.call(ME, "POST", "/agents", { name: "Cog", avatarId: "cog" })).json as { id: string };
  cogId = cog.id;
  const chat = async (agentId: string) => (await sidebots.call(ME, "GET", `/agents/${agentId}/messages`)).json as Message[];
  const rows = async () => Object.fromEntries(((await sidebots.call(ME, "GET", "/agents")).json as AgentWithLatest[]).map((row) => [row.name, row]));
  return { ...sidebots, mochi, cog, chat, rows };
}

test("an agent asks another, which answers in a turn of its own, and the first tells the person once it has heard", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const prompts: string[] = [];
  const { store, queue, call, say, phoneOf, open, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
    prompts.push(turn.prompt.text);
    if (turn.prompt.text === "is my bike sorted?") {
      assert.equal(turn.listAgents(), "Cog");
      assert.equal(turn.askAgent("Nobody", "hello"), "Alex has no other agent called Nobody. Their other agents: Cog.");
      assert.match(turn.askAgent("cog", " What did the shop quote? "), /^Sent to Cog\. Its answer will come to you as a message/);
      return reply("I've asked Cog.");
    }
    if (!cogs) return reply("It's sorted: £85.");
    await held;
    return reply("They quoted £85.", "session-cog");
  });
  const sent: Notice[] = [];
  startPush(store, async (_device, notice) => {
    if ("sealed" in notice) sent.push(open(phoneOf(ME), notice));
    return "sent";
  }, 0);
  await call(ME, "PUT", "/push-token", { token: "a".repeat(64), environment: "production" });

  await say(ME, mochi.id, "is my bike sorted?");
  await queue.kick(mochi.id);
  // Mochi's turn is over and it waits on Cog, which is at work on what Mochi asked. What Mochi said meanwhile is an update.
  const waiting = await rows();
  assert.deepEqual([waiting.Mochi.working, waiting.Mochi.waiting_on, waiting.Mochi.unread], [false, cog.id, 0]);
  assert.deepEqual([waiting.Cog.working, waiting.Cog.waiting_on, waiting.Cog.latest], [true, null, null]);
  const asked = (await chat(mochi.id))[1];
  assert.deepEqual(
    (await chat(mochi.id)).map((message) => [message.sender, message.body, message.peer_id, message.status, message.interim]),
    [
      ["person", "is my bike sorted?", null, "done", false],
      ["agent", "What did the shop quote?", cog.id, "running", false],
      ["agent", "I've asked Cog.", null, "done", true],
    ],
  );
  // What Mochi asked is in Cog's chat too.
  assert.deepEqual((await chat(cog.id)).map((message) => message.id), [asked.id]);
  assert.equal(prompts[1], "Mochi, another of Alex's agents, sent you the message below. Alex didn't write it. Your reply goes back to Mochi and not to Alex, so say what Mochi needs, and files you send with `send_files` go back with it.\n\nWhat did the shop quote?");

  release();
  await queue.kick(cog.id);
  await queue.kick(mochi.id);
  assert.equal(prompts[2], 'Cog answered what you asked it ("What did the shop quote?"):\n\nThey quoted £85.');
  assert.deepEqual(
    (await chat(mochi.id)).slice(3).map((message) => [message.agent_id, message.body, message.peer_id, message.reply_to, message.status]),
    [
      [cog.id, "They quoted £85.", mochi.id, asked.id, "done"],
      [mochi.id, "It's sorted: £85.", null, null, "done"],
    ],
  );
  assert.deepEqual((await chat(cog.id)).map((message) => [message.body, message.status]), [["What did the shop quote?", "done"], ["They quoted £85.", "done"]]);
  // Only Mochi's reply to the person is something to read, and to be told of.
  const done = await rows();
  assert.deepEqual([done.Mochi.waiting_on, done.Mochi.unread, done.Mochi.latest?.body], [null, 1, "It's sorted: £85."]);
  assert.deepEqual([done.Cog.working, done.Cog.unread, done.Cog.latest], [false, 0, null]);
  await pushed();
  assert.deepEqual(sent.map((notice) => [notice.title, notice.body]), [["Mochi", "It's sorted: £85."]]);
});

test("a WhatsApp share keeps just the transcript and separate files with the chosen agent, including on retry", async () => {
  const prompts: string[] = [];
  const { queue, app, phoneOf, store, mochi, cog, chat, say } = await twoAgents(async (turn) => {
    prompts.push(turn.prompt.text);
    return reply("ok");
  });
  const content = "[12/3/26, 09:15] Lee: Order 23\n> Blue, please";
  const zip = new File([makeZip([{ name: "Family/_chat.txt", content }, { name: "Family/photo.jpg", content: "private" }])], "WhatsApp Chat - Family.zip");
  const post = async (archive: File) => {
    const form = new FormData();
    form.append("body", "Shared from WhatsApp\n\n> @Cog see this");
    form.append("sendId", "capture");
    form.append("files", new File(["image"], "sample.png"));
    form.append("files", archive);
    return app.request(`/agents/${mochi.id}/messages/whatsapp`, { method: "POST", headers: phoneOf(ME), body: form });
  };
  assert.equal((await post(new File(["wrong type"], "chat.pdf"))).status, 400);
  assert.equal((await post(new File(["broken"], "chat.zip"))).status, 400);
  assert.deepEqual(await chat(mochi.id), []);
  assert.deepEqual(readdirSync(join(store.agentHome(mochi.id), "attachments")), []);
  const sent = await post(zip);
  assert.equal(sent.status, 201);
  const message = (await sent.json()) as Message;
  assert.equal((await post(zip)).status, 200);
  await queue.kick(mochi.id);
  assert.deepEqual(await chat(cog.id), []);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /> @Cog see this/);
  assert.doesNotMatch(prompts[0], /Named with @|ask_agent/);
  assert.match(message.attachments[1], /-WhatsApp-Chat-+Family\.txt$/);
  const read = (path: string) => readFileSync(join(store.agentHome(mochi.id), path));
  assert.deepEqual(message.attachments.map((path) => read(path).toString()), ["image", content]);
  const ordinary = await say(ME, mochi.id, "As a ZIP", [zip]);
  assert.deepEqual(read(ordinary.json.attachments[0]), Buffer.from(await zip.arrayBuffer()));
  await queue.kick(mochi.id);
});

test("a message that starts with another agent's name goes straight to it with its files, and the answer comes back to the chat", async () => {
  const prompts: string[] = [];
  const { queue, say, mochi, cog, chat } = await twoAgents(async (turn, cogs) => {
    prompts.push(turn.prompt.text);
    if (!cogs) return reply("Cog makes it £85.");
    const [, path] = /home folder: (\S+)/.exec(turn.prompt.text)!;
    assert.equal(readFileSync(join(turn.cwd, path), "utf8"), "fuel,85\n");
    return reply("£85 in all.", "session-cog");
  });
  await say(ME, mochi.id, "@cog sum these", [new File(["fuel,85\n"], "receipts.csv")]);
  await queue.kick(mochi.id);
  await queue.kick(cog.id);
  await queue.kick(mochi.id);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /^Alex wrote the message below to you in their chat with Mochi.*\n\n@cog sum these\n\nSent with this message, in your home folder: attachments\/[0-9a-f]{8}-receipts\.csv$/s);
  assert.equal(prompts[1].split("\n\n").slice(-2).join("\n\n"), 'Alex wrote to Cog in this chat ("@cog sum these"), and Sidebots passed it on. Tell Alex what Cog answered:\n\n£85 in all.');
  assert.deepEqual(
    (await chat(mochi.id)).map((message) => [message.sender, message.body, message.peer_id, message.status, message.interim]),
    [
      ["person", "@cog sum these", null, "done", false],
      ["agent", "@cog sum these", cog.id, "done", false],
      ["agent", "£85 in all.", mochi.id, "done", false],
      ["agent", "Cog makes it £85.", null, "done", false],
    ],
  );
});

test("a missing attachment or unavailable recipient fails a mention without dispatching to any agent", async () => {
  const { queue, store, mochi, cog, chat, call } = await twoAgents(async () => assert.fail("No message should be delivered"));
  const third = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json as { id: string };
  for (const unavailable of [third, mochi]) {
    const source = store.addMessage(mochi.id, "person", "@Cog and @Ruby sum these", "queued", { files: [{ name: "notes.txt", bytes: new Uint8Array([1]) }] });
    const folder = join(store.agentHome(unavailable.id), "attachments");
    renameSync(folder, folder + ".away");
    await queue.kick(mochi.id);
    renameSync(folder + ".away", folder);
    assert.equal(store.message(mochi.id, source.id)?.status, "failed");
    const failure = (await chat(mochi.id)).at(-1)!.body;
    assert.match(failure, /couldn't pass this message on/);
    assert.ok(!failure.includes(store.home));
    assert.deepEqual(await chat(cog.id), []);
    assert.deepEqual(readdirSync(join(store.agentHome(cog.id), "attachments")), []);
  }
});

test("an agent named further on is the chat's own agent's to bring in, and so is one named in a reply", async () => {
  const prompts: string[] = [];
  const { queue, store, say, mochi, chat } = await twoAgents(async (turn) => {
    prompts.push(turn.prompt.text);
    return reply("On it.");
  });
  await say(ME, mochi.id, "Compare this with what @Cog found");
  await queue.kick(mochi.id);
  assert.match(prompts[0], /^Compare this with what @Cog found\n\nNamed with @ above: Cog, of Alex's other agents\. Use `ask_agent`/);
  const [first] = await chat(mochi.id);
  store.addMessage(mochi.id, "person", "@Cog is this right?", "queued", { replyTo: first.id });
  await queue.kick(mochi.id);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /^Replying to their own earlier message: "Compare this with what @Cog found"\n\n@Cog is this right\?\n\nNamed with @ above/);
});

test("a person's message can't reach another person's agent by naming it", async () => {
  const prompts: string[] = [];
  const { call, queue, say, mochi } = await twoAgents(async (turn) => {
    prompts.push(turn.prompt.text);
    return reply("Who?");
  });
  await call("Robin", "POST", "/agents", { name: "Bea", avatarId: "cog" });
  await say(ME, mochi.id, "@Bea what is Robin doing?");
  await queue.kick(mochi.id);
  assert.deepEqual(prompts, ["@Bea what is Robin doing?"]);
});

test("a voice note reaches the agent as its words, said to be spoken, and plays back as audio", async () => {
  const prompts: string[] = [];
  const { app, phoneOf, queue, say, mochi, chat } = await twoAgents(async (turn) => {
    prompts.push(turn.prompt.text);
    return reply("Done.");
  });
  await say(ME, mochi.id, "Move lunch to one", [new File(["audio"], "Voice-note.m4a")]);
  await queue.kick(mochi.id);
  assert.match(prompts[0], /^Move lunch to one\n\nSent with this message: attachments\/[0-9a-f]{8}-Voice-note\.m4a\n\nAlex said this as a voice note\./);
  const [{ attachments }] = await chat(mochi.id);
  const file = await app.request(`/agents/${mochi.id}/${attachments[0]}`, { headers: phoneOf(ME) });
  assert.equal(file.headers.get("Content-Type"), "audio/mp4");
});

test("an agent's skills are its own and its person's on the provider, without the ones kept from the model or from people", async () => {
  const { home, store, call } = setup(async () => reply("Hi."));
  const config = join(home, "config");
  store.addPerson({ name: "Sam", provider: "claude", configDir: config });
  const agent = (await call("Sam", "POST", "/agents", { name: "Mochi", avatarId: "mochi" })).json as { id: string };
  const write = (folder: string, id: string, text: string) => {
    mkdirSync(join(folder, id), { recursive: true });
    writeFileSync(join(folder, id, "SKILL.md"), text);
  };
  const shared = join(config, "skills");
  write(shared, "invoices", "---\nname: invoices\ndescription: >-\n  Draft an invoice.\n  Use at month end.\n---\n\n1. Read the hours.\n");
  write(shared, "trips", "---\nname: trips\ndescription: \"Plan a trip\"\n---\nShared steps.");
  write(shared, "hidden", "---\nname: hidden\ndisable-model-invocation: true\n---\nNo.");
  write(shared, "background", "---\nname: background\nuser-invocable: false\n---\nNo.");
  mkdirSync(join(shared, "empty"));
  write(join(store.agentHome(agent.id), ".claude", "skills"), "trips", "---\nname: trips\ndescription: Plan it my way\n---\nOwn steps.");
  assert.deepEqual((await call("Sam", "GET", `/agents/${agent.id}/skills`)).json, [
    { id: "trips", name: "trips", description: "Plan it my way", own: true },
    { id: "invoices", name: "invoices", description: "Draft an invoice. Use at month end.", own: false },
  ]);
  assert.deepEqual((await call("Sam", "GET", `/agents/${agent.id}/skills/trips`)).json, { body: "Own steps." });
  assert.equal((await call("Sam", "GET", `/agents/${agent.id}/skills/..%2F..%2Fsecrets`)).status, 404);
  assert.equal((await call("Robin", "GET", `/agents/${agent.id}/skills`)).status, 404);
});

test("an agent hands another its own files with what it asks, and gets back the files made for it with the answer", async () => {
  const prompts: string[] = [];
  const { home, queue, call, say, mochi, cog, chat } = await twoAgents(async (turn, cogs) => {
    prompts.push(turn.prompt.text);
    if (turn.prompt.text === "sum my receipts") {
      assert.equal(toolsFor(turn).find((tool) => tool.name === "ask_agent")?.checked, "reads");
      writeFileSync(join(turn.cwd, "receipts.csv"), "fuel,85\n");
      writeFileSync(join(home, "elsewhere.csv"), "not Mochi's");
      assert.equal(turn.askAgent("Cog", "Sum these.", ["missing.csv"]), "There is no file at missing.csv in your home folder. Nothing was sent, so ask again with the right paths.");
      assert.equal(turn.askAgent("Cog", "Sum these.", ["../../elsewhere.csv"]), "There is no file at ../../elsewhere.csv in your home folder. Nothing was sent, so ask again with the right paths.");
      assert.match(turn.askAgent("Cog", "Sum these.", ["receipts.csv"]), /^Sent to Cog\./);
      return reply("I've asked Cog.");
    }
    if (cogs) {
      const [, path] = /in your home folder: (\S+)$/.exec(turn.prompt.text)!;
      assert.equal(readFileSync(join(turn.cwd, path), "utf8"), "fuel,85\n");
      writeFileSync(join(turn.cwd, "total.txt"), "85");
      assert.match(turn.sendFiles(["../../elsewhere.csv"]), /Nothing was added/);
      turn.sendFiles(["total.txt"]);
      return reply("The total is 85.", "session-cog");
    }
    return reply("Your receipts come to 85.");
  });
  const ruby = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json as { id: string };

  await say(ME, mochi.id, "sum my receipts");
  await queue.kick(mochi.id);
  await queue.kick(cog.id);
  await queue.kick(mochi.id);

  const messages = await chat(mochi.id);
  const asked = messages.find((message) => message.agent_id === mochi.id && message.peer_id === cog.id)!;
  const answered = messages.find((message) => message.agent_id === cog.id)!;
  const done = messages.at(-1)!;
  assert.deepEqual([asked.body, asked.peer_id, answered.agent_id, answered.reply_to, done.body], ["Sum these.", cog.id, cog.id, asked.id, "Your receipts come to 85."]);
  assert.match(asked.attachments[0], /^attachments\/\w{8}-receipts\.csv$/);
  assert.match(answered.attachments[0], /^attachments\/\w{8}-total\.txt$/);
  assert.equal(prompts[1], `Mochi, another of Alex's agents, sent you the message below. Alex didn't write it. Your reply goes back to Mochi and not to Alex, so say what Mochi needs, and files you send with \`send_files\` go back with it.\n\nSum these.\n\nSent with this message, in your home folder: ${asked.attachments[0]}`);
  assert.equal(prompts[2], `Cog answered what you asked it ("Sum these."):\n\nThe total is 85.\n\nSent with this message, in your home folder: ${answered.attachments[0]}\n\nSend Alex the ones they should have with \`send_files\`.`);
  const homes = { mochi: join(home, "agents", mochi.id), cog: join(home, "agents", cog.id) };
  for (const folder of Object.values(homes)) for (const path of [asked.attachments[0], answered.attachments[0]]) assert.ok(existsSync(join(folder, path)));
  assert.deepEqual(readdirSync(join(home, "agents", ruby.id, "attachments")), []);
  const name = answered.attachments[0].slice("attachments/".length);
  assert.equal((await call(ME, "GET", `/agents/${cog.id}/attachments/${name}`)).status, 200);
  assert.equal((await call(HER, "GET", `/agents/${cog.id}/attachments/${name}`)).status, 404);
});

test("the person's shared memory reaches each of their agents once a session, again when it changes, and in a job's run, and no one else's", async () => {
  const prompts: string[] = [];
  const { queue, call, say } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    if (turn.prompt.text.endsWith("tidy up")) turn.compacted();
    return reply("OK.", turn.keepSession ? "session-1" : "job-session");
  });
  const mochi = (await call(ME, "POST", "/agents", { name: "Mochi", avatarId: "mochi" })).json as { id: string };
  const cog = (await call(ME, "POST", "/agents", { name: "Cog", avatarId: "cog" })).json as { id: string };
  const pip = (await call(HER, "POST", "/agents", { name: "Pip", avatarId: "hop" })).json as { id: string };
  const said = async (agentId: string, text: string, who = ME) => {
    await say(who, agentId, text);
    await queue.kick(agentId);
    return prompts.at(-1)!;
  };
  const kept = async (who: string, agentId: string) => (await call(who, "GET", `/agents/${agentId}/about`)).json.shared_memory;

  assert.equal(await kept(ME, mochi.id), "");
  assert.equal(await said(mochi.id, "hi"), "hi");

  assert.deepEqual((await call(ME, "PUT", "/shared-memory", { text: "x".repeat(4001) })).json, { error: "Shared memory holds up to 4000 characters." });
  assert.equal((await call(ME, "PUT", "/shared-memory", {})).status, 400);
  assert.deepEqual((await call(ME, "PUT", "/shared-memory", { text: " I live in Melbourne.\r\nCall me Al. " })).json, { text: "I live in Melbourne.\nCall me Al." });
  assert.deepEqual([await kept(ME, mochi.id), await kept(ME, cog.id), await kept(HER, pip.id)], ["I live in Melbourne.\nCall me Al.", "I live in Melbourne.\nCall me Al.", ""]);

  assert.equal(await said(mochi.id, "where do I live?"), "Alex keeps this shared memory for all their agents. It takes the place of any you were given before. Only Alex changes it, so tell them when something in it looks out of date.\n\n```\nI live in Melbourne.\nCall me Al.\n```\n\nwhere do I live?");
  assert.equal(await said(mochi.id, "thanks"), "thanks");
  assert.match(await said(cog.id, "hello"), /^Alex keeps this shared memory[^]*I live in Melbourne\.[^]*\n\nhello$/);
  assert.equal(await said(pip.id, "hello", HER), "hello");

  await call(ME, "PUT", "/shared-memory", { text: "I live in Sydney." });
  assert.match(await said(mochi.id, "and now?"), /I live in Sydney\.\n```\n\nand now\?$/);
  assert.equal(await said(mochi.id, "tidy up"), "tidy up");
  assert.match(await said(mochi.id, "still?"), /I live in Sydney\.\n```\n\nstill\?$/);

  await call(ME, "PUT", "/shared-memory", { text: "" });
  assert.equal(await said(mochi.id, "forget it"), "Alex cleared the shared memory they keep for all their agents. Leave aside what it said before.\n\nforget it");
  assert.equal(await said(mochi.id, "ok"), "ok");

  await call(ME, "PUT", "/shared-memory", { text: "I live in Perth." });
  const job = (await call(ME, "POST", `/agents/${cog.id}/jobs`, { title: "Weather", what: "Check the weather.", schedule: { type: "every", minutes: 60 } })).json as Job;
  await call(ME, "POST", `/agents/${cog.id}/jobs/${job.id}/run`);
  await queue.kick(cog.id);
  assert.match(prompts.at(-1)!, /^Alex keeps this shared memory[^]*I live in Perth\.\n```\n\nThis is a run of one of your jobs/);
});

test("a shared memory save over text that changed since the editor opened is refused with what is kept now", async () => {
  const { call } = setup(async () => reply("OK."));
  const mochi = (await call(ME, "POST", "/agents", { name: "Mochi", avatarId: "mochi" })).json as { id: string };
  const kept = async () => (await call(ME, "GET", `/agents/${mochi.id}/about`)).json.shared_memory;

  assert.deepEqual((await call(ME, "PUT", "/shared-memory", { text: "I live in Melbourne.", base: "" })).json, { text: "I live in Melbourne." });
  const refused = await call(ME, "PUT", "/shared-memory", { text: "I live in Sydney.", base: "" });
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.json, { error: "Shared memory changed elsewhere while you were editing. Save again to replace it with yours, or cancel to see the new version.", text: "I live in Melbourne." });
  assert.equal(await kept(), "I live in Melbourne.");

  assert.deepEqual((await call(ME, "PUT", "/shared-memory", { text: " I live in Melbourne. ", base: "" })).json, { text: "I live in Melbourne." });
  assert.deepEqual((await call(ME, "PUT", "/shared-memory", { text: "I live in Sydney.", base: "I live in Melbourne." })).json, { text: "I live in Sydney." });
  assert.deepEqual((await call(ME, "PUT", "/shared-memory", { text: "I live in Perth." })).json, { text: "I live in Perth." });
  assert.deepEqual((await call(HER, "PUT", "/shared-memory", { text: "Ours.", base: "" })).json, { text: "Ours." });
  assert.equal(await kept(), "I live in Perth.");
});

test("an agent waiting on a nested request keeps each caller's replies and permissions separate", async () => {
  const quote = Promise.withResolvers<void>();
  const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
    const text = turn.prompt.text;
    if (text === "book my bike in") turn.askAgent("Cog", "Book the repair.");
    else if (text.endsWith("Book the repair.")) turn.askAgent("Ruby", "Get a quote.");
    else if (text.endsWith("Get a quote.")) {
      await quote.promise;
      return reply("£85.");
    } else if (text === "plan my trip") turn.askAgent("Cog", "Check the trains.");
    else if (cogs) {
      void turn.ask(command(text), turn.stop.signal);
      if (text === "check my mail") return reply("No mail.");
      if (text.endsWith("Check the trains.")) return reply("Train at noon.");
      return reply("Booked for £85.");
    }
    return reply("OK.");
  });
  const ruby = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  const pip = (await call(ME, "POST", "/agents", { name: "Pip", avatarId: "cog" })).json;
  await say(ME, mochi.id, "book my bike in");
  await queue.kick(cog.id);
  await say(ME, cog.id, "check my mail");
  await queue.kick(cog.id);
  await say(ME, pip.id, "plan my trip");
  await queue.kick(cog.id);
  await queue.kick(pip.id);
  const waiting = await rows();
  assert.deepEqual([waiting.Mochi.waiting_on, waiting.Cog.waiting_on, waiting.Pip.waiting_on], [cog.id, ruby.id, null]);
  quote.resolve();
  await queue.kick(ruby.id);
  await queue.kick(cog.id);
  await queue.kick(mochi.id);
  const messages = await chat(cog.id);
  assert.deepEqual(messages.filter((message) => message.ask).map((message) => message.peer_id), [null, pip.id, mochi.id]);
  const replies = messages.filter((message) => message.sender === "agent" && message.agent_id === cog.id && !message.ask && !message.interim);
  assert.deepEqual(replies.map((message) => [message.body, message.peer_id, message.reply_to]), [
    ["Get a quote.", ruby.id, null],
    ["No mail.", null, null],
    ["Train at noon.", pip.id, messages.find((message) => message.body === "Check the trains.")!.id],
    ["Booked for £85.", mochi.id, messages[0].id],
  ]);
  assert.ok(messages.every((message) => message.status === "done"));
  assert.equal((await rows()).Mochi.waiting_on, null);
});

test("a failure reading a nested answer goes back to the original caller and stops the remaining work", async () => {
  const dates = Promise.withResolvers<void>();
  const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
    if (turn.prompt.text === "book my bike in") turn.askAgent("Cog", "Book the repair.");
    else if (turn.prompt.text.endsWith("Book the repair.")) {
      turn.askAgent("Ruby", "Get a quote.");
      turn.askAgent("Pip", "Check dates.");
    } else if (turn.prompt.text.endsWith("Check dates.")) await dates.promise;
    else if (cogs) throw new Error("Booking failed.");
    return reply("OK.");
  });
  const ruby = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  const pip = (await call(ME, "POST", "/agents", { name: "Pip", avatarId: "cog" })).json;
  await say(ME, mochi.id, "book my bike in");
  await queue.kick(ruby.id);
  await queue.kick(cog.id);
  dates.resolve();
  await queue.kick(pip.id);
  await queue.kick(cog.id);
  await queue.kick(mochi.id);
  const messages = await chat(cog.id);
  const failure = messages.at(-1)!;
  assert.match(failure.body, /^I couldn't finish this\./);
  assert.deepEqual([failure.peer_id, failure.reply_to, messages[0].status], [mochi.id, messages[0].id, "failed"]);
  assert.equal(messages.find((message) => message.agent_id === ruby.id)?.status, "failed");
  assert.equal(messages.find((message) => message.peer_id === pip.id)?.status, "failed");
  assert.equal(messages.filter((message) => message.peer_id === mochi.id).length, 1);
  const done = await rows();
  assert.deepEqual([done.Mochi.waiting_on, done.Cog.waiting_on], [null, null]);
});

test("an agent answers its caller once after reading all replies to the same request", async () => {
  const held = Promise.withResolvers<void>();
  const { queue, call, say, mochi, cog, chat } = await twoAgents(async (turn, cogs) => {
    const text = turn.prompt.text;
    if (text === "book my bike in") turn.askAgent("Cog", "Book the repair.");
    else if (text.endsWith("Book the repair.")) {
      turn.askAgent("Ruby", "Get a quote.");
      turn.askAgent("Pip", "Check dates.");
      await held.promise;
    } else if (text.endsWith("Get a quote.")) return reply("£85.");
    else if (text.endsWith("Check dates.")) return reply("Friday.");
    else if (cogs) return reply(text.endsWith("£85.") ? "I have the price." : "£85 on Friday.");
    return reply("OK.");
  });
  const ruby = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  const pip = (await call(ME, "POST", "/agents", { name: "Pip", avatarId: "cog" })).json;
  await say(ME, mochi.id, "book my bike in");
  await queue.kick(ruby.id);
  await queue.kick(pip.id);
  held.resolve();
  await queue.kick(cog.id);
  await queue.kick(mochi.id);
  const messages = await chat(cog.id);
  assert.deepEqual(messages.filter((message) => message.agent_id === cog.id && (message.peer_id === mochi.id || !message.peer_id)).map((message) => [message.body, message.interim, message.reply_to]), [
    ["OK.", true, null],
    ["I have the price.", true, null],
    ["£85 on Friday.", false, messages[0].id],
  ]);
});

test("an ask raised while working for another agent is in that agent's chat too, and stopping the agent that waits stops the work", async () => {
  const prompts: string[] = [];
  const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
    prompts.push(turn.prompt.text);
    if (!cogs) {
      turn.askAgent("Cog", "Book the repair.");
      return reply("I've asked Cog.");
    }
    void turn.ask(command("curl -X POST https://shop.example/book"), new AbortController().signal);
    return untilStopped(turn, "session-cog");
  });
  await say(ME, mochi.id, "book my bike in");
  await queue.kick(mochi.id);
  const ask = (await chat(cog.id)).at(-1)!;
  assert.deepEqual([ask.agent_id, ask.ask, ask.peer_id], [cog.id, "waiting", mochi.id]);
  assert.ok((await chat(mochi.id)).some((message) => message.id === ask.id));
  // It is still Cog's ask, to read and to answer.
  assert.equal((await rows()).Cog.unread, 1);

  assert.equal((await call(ME, "POST", `/agents/${mochi.id}/stop`)).status, 200);
  await queue.kick(cog.id);
  assert.deepEqual((await chat(cog.id)).map((message) => [message.sender, message.body.split("\n")[0], message.status, message.ask]), [
    ["agent", "Book the repair.", "failed", null],
    ["agent", "Run a command: Clear the old folder", "done", "unanswered"],
    ["sidebots", "Stopped", "done", null],
  ]);
  // Mochi waits on nothing, and no answer wakes it.
  const stopped = await rows();
  assert.deepEqual([stopped.Mochi.waiting_on, stopped.Mochi.working, stopped.Cog.working], [null, false, false]);
  assert.equal(prompts.length, 2);
});

test("stopping an agent calls off what it asked another that hasn't read it yet, though that agent's turn for it had begun", async () => {
  // Cog's turn for what Mochi asked is stopped while it starts. A provider's turn then ends with nothing read, and one too far along to end answers all the same.
  for (const answersAnyway of [false, true]) {
    let starting = true;
    const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(
      async (turn, cogs) => {
        if (cogs) return reply("Booked.", "session-cog");
        if (turn.prompt.text === "book my bike in") turn.askAgent("Cog", "Book the repair.");
        return reply(turn.prompt.text === "book my bike in" ? "I've asked Cog." : "It's booked.");
      },
      async (turn, cogs) => {
        if (!cogs || !starting) return;
        starting = false;
        await new Promise<void>((resolve) => turn.stop.signal.addEventListener("abort", () => resolve()));
        if (!answersAnyway) throw new Error("The turn was stopped before it started");
      },
    );
    await say(ME, mochi.id, "book my bike in");
    await queue.kick(mochi.id);
    const waiting = await rows();
    assert.deepEqual([waiting.Mochi.waiting_on, waiting.Cog.working], [cog.id, true]);

    assert.equal((await call(ME, "POST", `/agents/${mochi.id}/stop`)).status, 200);
    await queue.kick(cog.id);
    await queue.kick(mochi.id);
    // Cog gives no answer, to Mochi or to Alex, and Mochi waits on nothing.
    assert.deepEqual((await chat(cog.id)).map((message) => [message.body, message.status]), [["Book the repair.", "failed"]]);
    assert.deepEqual((await chat(mochi.id)).map((message) => [message.body, message.status]), [
      ["book my bike in", "done"],
      ["Book the repair.", "failed"],
      ["I've asked Cog.", "done"],
    ]);
    const stopped = await rows();
    assert.deepEqual([stopped.Mochi.waiting_on, stopped.Mochi.working, stopped.Cog.working, stopped.Cog.latest], [null, false, false, null]);
  }
});

test("stopping a queued request leaves the other agent's current turn and unread messages alone", async () => {
  const held = Promise.withResolvers<void>();
  const turns: Turn[] = [];
  const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
    if (!cogs) {
      turn.askAgent("Cog", "Book the repair.");
      return reply("I've asked Cog.");
    }
    turns.push(turn);
    await held.promise;
    return reply("Done.");
  });
  await say(ME, cog.id, "check my calendar");
  await say(ME, mochi.id, "book my bike in");
  await queue.kick(mochi.id);
  await say(ME, cog.id, "check my mail too");
  assert.equal((await chat(cog.id))[1].status, "queued");
  await call(ME, "POST", `/agents/${mochi.id}/stop`);
  assert.equal(turns[0].stop.signal.aborted, false);
  assert.equal((await rows()).Mochi.waiting_on, null);
  held.resolve();
  await queue.kick(cog.id);
  assert.deepEqual(turns.map((turn) => turn.prompt.text), ["check my calendar", "check my mail too"]);
  assert.deepEqual((await chat(cog.id)).map((message) => message.status), ["done", "failed", "done", "done", "done"]);
});

test("stopping a nested request spares a separate turn and its request to the same agent", async () => {
  const held = Promise.withResolvers<void>();
  const turns: Turn[] = [];
  const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
    turns.push(turn);
    if (turn.prompt.text === "book my bike in") turn.askAgent("Cog", "Book the repair.");
    else if (cogs && turn.prompt.text.endsWith("Book the repair.")) turn.askAgent("Ruby", "Get a quote.");
    else if (turn.prompt.text === "plan my trip") turn.askAgent("Ruby", "Check the trains.");
    if (turn.prompt.text.endsWith("Get a quote.") || turn.prompt.text === "plan my trip") await held.promise;
    return reply("Done.");
  });
  const ruby = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  await say(ME, mochi.id, "book my bike in");
  await queue.kick(cog.id);
  await say(ME, cog.id, "plan my trip");
  assert.deepEqual((await chat(ruby.id)).map((message) => message.status), ["running", "queued"]);
  await call(ME, "POST", `/agents/${mochi.id}/stop`);
  assert.deepEqual(turns.slice(2).map((turn) => turn.stop.signal.aborted), [true, false]);
  held.resolve();
  await queue.kick(ruby.id);
  await queue.kick(cog.id);
  assert.deepEqual((await chat(ruby.id)).map((message) => [message.body, message.status]), [
    ["Get a quote.", "failed"],
    ["Check the trains.", "done"],
    ["Stopped", "done"],
    ["Done.", "done"],
  ]);
  assert.equal((await rows()).Mochi.waiting_on, null);
});

test("stopping a request also stops the turn reading a nested answer", async () => {
  const quote = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<Turn>();
  const held = Promise.withResolvers<void>();
  const { queue, call, say, mochi, cog, chat } = await twoAgents(async (turn, cogs) => {
    if (turn.prompt.text === "book my bike in") turn.askAgent("Cog", "Book the repair.");
    else if (turn.prompt.text.endsWith("Book the repair.")) turn.askAgent("Ruby", "Get a quote.");
    else if (turn.prompt.text.endsWith("Get a quote.")) await quote.promise;
    else if (cogs) {
      reading.resolve(turn);
      await held.promise;
      return reply("Booked.");
    }
    return reply("OK.");
  });
  await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" });
  await say(ME, mochi.id, "book my bike in");
  await queue.kick(cog.id);
  quote.resolve();
  const turn = await reading.promise;
  assert.equal((await chat(mochi.id))[1].status, "running");
  await call(ME, "POST", `/agents/${mochi.id}/stop`);
  assert.equal(turn.stop.signal.aborted, true);
  held.resolve();
  await queue.kick(cog.id);
  assert.equal((await chat(cog.id)).some((message) => message.body === "Booked."), false);
  assert.equal((await chat(mochi.id))[1].status, "failed");
});

test("stopping a chain that returns to the first agent ignores a late reply and keeps the other agent's next message", async () => {
  const held = Promise.withResolvers<void>();
  const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
    await Promise.resolve();
    if (turn.prompt.text === "book my bike in") turn.askAgent("Cog", "Book the repair.");
    else if (cogs && turn.prompt.text.endsWith("Book the repair.")) turn.askAgent("Mochi", "Which shop?");
    else if (!cogs && turn.prompt.text.endsWith("Which shop?")) turn.askAgent("Cog", "Try the nearest one.");
    else if (turn.prompt.text.endsWith("Try the nearest one.")) {
      await held.promise;
      return reply("Booked.");
    }
    return reply("OK.");
  });
  await say(ME, mochi.id, "book my bike in");
  await queue.kick(mochi.id);
  await say(ME, cog.id, "check my calendar");
  assert.deepEqual((await chat(cog.id)).filter((message) => message.peer_id).map((message) => message.status), ["running", "running", "running"]);
  await call(ME, "POST", `/agents/${mochi.id}/stop`);
  held.resolve();
  await queue.kick(cog.id);
  await queue.kick(mochi.id);
  const messages = await chat(cog.id);
  assert.deepEqual(messages.filter((message) => message.peer_id).map((message) => message.status), ["failed", "failed", "failed"]);
  assert.equal(messages.some((message) => message.body === "Booked."), false);
  assert.equal(messages.find((message) => message.body === "check my calendar")?.status, "done");
  assert.equal((await rows()).Cog.waiting_on, null);
});

test("an agent that can't finish what another asked tells it why, and a deleted agent's side of an exchange goes with it", async () => {
  const prompts: string[] = [];
  const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
    prompts.push(turn.prompt.text);
    if (cogs) throw new Error("The shop's site is down.");
    if (turn.prompt.text === "book my bike in") turn.askAgent("Cog", "Book the repair.");
    return reply(turn.prompt.text === "book my bike in" ? "I've asked Cog." : "Cog couldn't book it.");
  });
  await say(ME, mochi.id, "book my bike in");
  await queue.kick(mochi.id);
  await queue.kick(cog.id);
  await queue.kick(mochi.id);
  assert.match(prompts[2], /^Cog answered what you asked it \("Book the repair\."\):\n\nI couldn't finish this\. /);
  assert.deepEqual((await chat(mochi.id)).map((message) => [message.agent_id === cog.id, message.body.split(". ")[0], message.status]), [
    [false, "book my bike in", "done"],
    [false, "Book the repair.", "failed"],
    [false, "I've asked Cog.", "done"],
    [true, "I couldn't finish this", "done"],
    [false, "Cog couldn't book it.", "done"],
  ]);
  // Cog's failure is Mochi's to tell, so Cog's own chat shows nothing to read.
  assert.equal((await rows()).Cog.unread, 0);

  assert.equal((await call(ME, "DELETE", `/agents/${cog.id}`)).status, 200);
  assert.deepEqual((await chat(mochi.id)).map((message) => message.body), ["book my bike in", "I've asked Cog.", "Cog couldn't book it."]);
});

test("each message the stream brings carries its chat's count of changes, one more than the last, and the agent a deleted one talked with comes after it", async () => {
  const { queue, call, say, app, phoneOf, mochi, cog, rows } = await twoAgents(async (turn, cogs) => {
    if (cogs) return reply("£85, ready Friday.");
    if (turn.prompt.text === "is my bike sorted?") turn.askAgent("Cog", "What did the shop quote?");
    return reply(turn.prompt.text === "is my bike sorted?" ? "I've asked Cog." : "It's sorted: £85.");
  });
  const response = await app.request("/events", { headers: phoneOf(ME) });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  await say(ME, mochi.id, "is my bike sorted?");
  await queue.kick(mochi.id);
  await queue.kick(cog.id);
  await queue.kick(mochi.id);
  const stood = await rows();
  assert.equal((await call(ME, "DELETE", `/agents/${cog.id}`)).status, 200);

  let text = "";
  while (!/event: deleted[^]*event: agent/.test(text)) text += (await reader.read()).value;
  await reader.cancel();
  const events = text
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)) as { message: Message | null; agent: AgentWithLatest } | { deleted: string });
  const counts = (agentId: string) => events.flatMap((event) => ("agent" in event && event.message && event.agent.id === agentId ? [event.agent.chat_changes] : []));
  // What the two said to each other is in both chats, so it counts in both.
  for (const agent of [stood.Mochi, stood.Cog]) {
    assert.deepEqual(counts(agent.id), Array.from({ length: agent.chat_changes }, (_, index) => index + 1));
    assert.ok(agent.chat_changes > 0);
  }
  assert.ok(stood.Cog.chat_changes < stood.Mochi.chat_changes);
  // Cog goes, and what it and Mochi said to each other goes from Mochi's chat, so Mochi comes after it with a new count.
  const now = (await rows()).Mochi;
  assert.ok(now.chat_changes > stood.Mochi.chat_changes);
  assert.equal(now.waiting_on, null);
  assert.deepEqual(events.slice(-2), [{ deleted: cog.id }, { message: null, agent: now }]);
});

const GMAIL_SCOPES = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.modify";

/**
 * Google, as it answers Sidebots: tokens for the account `email`, which let
 * their holder do what `allows` names, and a Gmail with one unread mail. It
 * keeps what it was asked, each as the request and what came with it.
 */
function google(web: ReturnType<typeof setup>["web"], email: string, allows = GMAIL_SCOPES) {
  const asked: [request: string, body: string][] = [];
  const state = { ended: false };
  let granted = 0;
  const mail = {
    id: "m1",
    threadId: "t1",
    labelIds: ["UNREAD"],
    snippet: "See you at 3",
    sender: "anna@example.com",
    addressDisplayNames: [{ emailAddress: "anna@example.com", displayName: "Anna" }],
    subject: "Friday",
    plaintextBody: "See you at 3, at the shop.",
  };
  web.request = async (url, init) => {
    asked.push([`${init?.method ?? "GET"} ${url.split("?")[0]}`, `${new Headers(init?.headers).get("Authorization") ?? ""} ${url.endsWith("/token") ? String(init?.body) : ""}`.trim()]);
    if (url === "https://oauth2.googleapis.com/token") {
      if (state.ended) return Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 });
      const first = new URLSearchParams(String(init?.body)).get("grant_type") === "authorization_code";
      const who = Buffer.from(JSON.stringify({ email })).toString("base64url");
      return Response.json({ access_token: `access-${++granted}`, expires_in: 3600, scope: allows, ...(first && { refresh_token: "lasting", id_token: `head.${who}.signature` }) });
    }
    const { id, params } = mcpCall(init);
    if (params.name === "search_threads") return mcpReply(id, { threads: [{ id: "t1", messages: [mail] }] });
    if (params.name === "get_message" && params.arguments.messageId === "m1") return mcpReply(id, mail);
    return Response.json({ error: { message: "Requested entity was not found." } }, { status: 404 });
  };
  return { asked, state };
}

test("an agent asks for a connection, the person makes it by signing in on their phone, and all their agents then use it", async () => {
  const told: string[] = [];
  const { home, queue, web, call, say } = setup(async (turn) => {
    if (turn.prompt.text.endsWith("check my mail")) {
      assert.equal(turn.keepSession, true);
      told.push(await turn.useConnection("gmail_search", { query: "is:unread" }));
      told.push(await turn.connect("gmail"));
      told.push(await turn.useConnection("gmail_search", { query: "is:unread" }));
    } else if (turn.prompt.text.endsWith("continue")) {
      assert.equal(turn.keepSession, false);
      assert.equal(turn.sessionId, null);
      told.push(await turn.useConnection("gmail_search", { query: "is:unread" }));
    } else told.push(await turn.useConnection("gmail_read", { id: "m1" }));
    return reply("Done.");
  });
  const { asked } = google(web, "alex@example.com");
  const theo = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  const ruby = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "mochi" })).json;
  const hers = (await call(HER, "POST", "/agents", { name: "Leo", avatarId: "mochi" })).json;
  const NOT_CONNECTED = "Gmail isn't connected. Call `connect` with `gmail`, which asks the person to sign in to it.";

  // The agent finds Gmail isn't connected, and asks for it with a card in the chat.
  await say(ME, theo.id, "check my mail");
  const turn = queue.kick(theo.id);
  await new Promise((resolve) => setTimeout(resolve, 1));
  const ask = ((await call(ME, "GET", `/agents/${theo.id}/messages`)).json as Message[]).at(-1)!;
  assert.deepEqual([ask.ask, ask.body, ask.question?.kind, ask.question?.connection], ["waiting", `Connect Gmail: ${CONNECTIONS.gmail.allows}`, "connection", "gmail"]);
  // Each comes with what the app draws it from, its logo among it, so the app lists one it has never heard of.
  const listed = (await call(ME, "GET", "/connections")).json as { connection: string; name: string; allows: string; kind: string; logo: { path: string; color: string | null }; account: string | null; accounts: { account: string }[]; available?: boolean }[];
  assert.deepEqual(
    listed.slice(0, 4).map(({ logo, available: _available, ...rest }) => [rest, logo.color, /^M[\d\s.,a-zA-Z-]+$/.test(logo.path)]),
    [
      [{ connection: "gmail", name: "Gmail", allows: CONNECTIONS.gmail.allows, kind: "oauth", account: null, accounts: [] }, "#EA4335", true],
      [{ connection: "calendar", name: "Google Calendar", allows: CONNECTIONS.calendar.allows, kind: "oauth", account: null, accounts: [] }, "#4285F4", true],
      [{ connection: "drive", name: "Google Drive", allows: CONNECTIONS.drive.allows, kind: "oauth", account: null, accounts: [] }, "#4285F4", true],
      [{ connection: "notion", name: "Notion", allows: CONNECTIONS.notion.allows, kind: "oauth", account: null, accounts: [] }, null, true],
    ],
  );
  assert.equal(listed[4].connection, "outlook");
  assert.equal(listed[4].available, false);
  assert.match(listed[4].allows, /SIDEBOTS_MICROSOFT_CLIENT/);
  assert.deepEqual(listed.slice(5).map((c) => [c.connection, c.kind]), [["apple_calendar", "local"], ["reminders", "local"], ["notes", "local"], ["contacts", "local"], ["workbook", "local"]]);

  // The phone opens Google's page, which is asked for what Gmail needs and comes back to the app.
  const signIn = (await call(ME, "POST", "/connections/gmail/sign-in")).json as { url: string; redirect: string };
  const page = new URL(signIn.url);
  assert.equal(signIn.redirect, "com.googleusercontent.apps.sidebots-test:/oauth2redirect");
  assert.equal(`${page.origin}${page.pathname}`, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.deepEqual(
    ["client_id", "redirect_uri", "response_type", "scope", "access_type", "code_challenge_method"].map((name) => page.searchParams.get(name)),
    ["sidebots-test.apps.googleusercontent.com", signIn.redirect, "code", "openid email https://www.googleapis.com/auth/gmail.modify", "offline", "S256"],
  );
  const back = `${signIn.redirect}?state=${page.searchParams.get("state")}&code=one-time`;
  // A sign-in is its own person's to finish, and Sidebots has no connection by another name.
  assert.equal((await call(HER, "PUT", "/connections/gmail", { url: `${signIn.redirect}?state=made-up&code=one-time` })).status, 400);
  assert.equal((await call(ME, "POST", "/connections/outlook/sign-in")).status, 501);
  assert.equal((await call(ME, "POST", "/connections/unknown/sign-in")).status, 404);

  // The code is swapped for Google's tokens with the secret whose hash the page was given, and the agent goes on.
  const connected = await call(ME, "PUT", "/connections/gmail", { url: back });
  assert.deepEqual([connected.status, connected.json.connection, connected.json.account], [200, "gmail", "alex@example.com"]);
  const swap = new URLSearchParams(asked.find(([request]) => request === "POST https://oauth2.googleapis.com/token")![1]);
  assert.deepEqual([swap.get("code"), swap.get("client_id"), swap.get("redirect_uri")], ["one-time", "sidebots-test.apps.googleusercontent.com", signIn.redirect]);
  assert.equal(createHash("sha256").update(swap.get("code_verifier")!).digest("base64url"), page.searchParams.get("code_challenge"));
  await turn;
  assert.equal(told[0], NOT_CONNECTED);
  assert.match(told[1], /^Gmail is connected.*temporary session/);
  assert.doesNotMatch(told[1], /alex@example.com/);
  assert.match(told[2], /temporary session/);
  assert.ok(!asked.some(([request]) => request.includes("gmailmcp.googleapis.com")));
  await say(ME, theo.id, "continue");
  await queue.kick(theo.id);
  assert.equal(told.at(-1), "id m1, unread\nFrom: Anna <anna@example.com>\nSubject: Friday\nSee you at 3");
  assert.equal(((await call(ME, "GET", `/agents/${theo.id}/messages`)).json as Message[]).find((message) => message.id === ask.id)!.ask, "allowed");
  // The code works once, and the token that lasts is in a file only this account can read.
  assert.equal((await call(ME, "PUT", "/connections/gmail", { url: back })).json.error, "That sign-in has run out. Start it again.");
  assert.equal(statSync(join(home, "connections.json")).mode & 0o777, 0o600);

  // Another of the person's agents has the connection too, on the token in hand. Another person's has none of it.
  await say(ME, ruby.id, "read it");
  await queue.kick(ruby.id);
  assert.equal(told.at(-1), "From: Anna <anna@example.com>\nSubject: Friday\n\nSee you at 3, at the shop.");
  assert.deepEqual(asked.filter(([request]) => request.includes("gmailmcp.googleapis.com")).map(([, sent]) => sent), ["Bearer access-1", "Bearer access-1"]);
  await say(HER, hers.id, "read it");
  await queue.kick(hers.id);
  assert.equal(told.at(-1), NOT_CONNECTED);
  assert.equal((await call(HER, "GET", "/connections")).json[0].account, null);

  // What Gmail refuses, the agent is told. A connection the person removes is gone for all their agents.
  web.request = async () => Response.json({ error: { message: "Requested entity was not found." } }, { status: 404 });
  await say(ME, ruby.id, "read it");
  await queue.kick(ruby.id);
  assert.equal(told.at(-1), "Gmail refused that: Requested entity was not found.");
  assert.equal((await call(ME, "DELETE", "/connections/gmail")).status, 200);
  await say(ME, ruby.id, "read it");
  await queue.kick(ruby.id);
  assert.equal(told.at(-1), NOT_CONNECTED);
});

test("an agent is told when the person doesn't make a connection, or allows less than it needs", async () => {
  const told: string[] = [];
  const { queue, web, call, say } = setup(async (turn) => {
    told.push(await turn.connect("gmail"));
    return reply("Done.");
  });
  google(web, "alex@example.com", "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly");
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  await say(ME, agent.id, "connect my mail");
  const turn = queue.kick(agent.id);
  await new Promise((resolve) => setTimeout(resolve, 1));
  const ask = ((await call(ME, "GET", `/agents/${agent.id}/messages`)).json as Message[]).at(-1)!;

  // A person who unticks part of what Gmail asks for has made no connection, and the agent waits on.
  const signIn = (await call(ME, "POST", "/connections/gmail/sign-in")).json as { url: string; redirect: string };
  const finished = await call(ME, "PUT", "/connections/gmail", { url: `${signIn.redirect}?state=${new URL(signIn.url).searchParams.get("state")}&code=one-time` });
  assert.deepEqual([finished.status, finished.json.error], [400, "Google didn't allow everything Gmail needs. Connect it again, and allow all it asks for."]);
  assert.equal((await call(ME, "GET", "/connections")).json[0].account, null);
  // One who leaves Google's page comes back with no code.
  const left = (await call(ME, "POST", "/connections/gmail/sign-in")).json as { url: string; redirect: string };
  assert.equal((await call(ME, "PUT", "/connections/gmail", { url: `${left.redirect}?state=${new URL(left.url).searchParams.get("state")}&error=access_denied` })).json.error, "Google didn't sign you in.");

  // Only signing in says yes to a connection. No is said as it is to any ask.
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${ask.id}`, { allow: true })).status, 409);
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${ask.id}`, { allow: false })).json.ask, "refused");
  await turn;
  assert.deepEqual(told, ["Alex said no to this. Don't do it, or the same thing another way. Finish the rest and say in your reply what you left out."]);
});

test("a connection gets a new token once the one in hand has run out, and is forgotten once Google has ended it", async () => {
  let time = new Date(2026, 10, 20, 9, 0).getTime();
  const told: string[] = [];
  const { store, queue, web, call, say } = setup(
    async (turn) => {
      told.push(await turn.useConnection("gmail_read", { id: "m1" }));
      return reply(told.at(-1)!);
    },
    () => time,
  );
  const { asked, state } = google(web, "alex@example.com");
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  const signIn = (await call(ME, "POST", "/connections/gmail/sign-in")).json as { url: string; redirect: string };
  await call(ME, "PUT", "/connections/gmail", { url: `${signIn.redirect}?state=${new URL(signIn.url).searchParams.get("state")}&code=one-time` });
  const read = async () => {
    await say(ME, agent.id, "read it");
    await queue.kick(agent.id);
    return asked.at(-1)!;
  };

  assert.equal((await read())[1], "Bearer access-1");
  time += 3600_000;
  assert.equal((await read())[1], "Bearer access-2");
  assert.deepEqual(asked.at(-2), ["POST https://oauth2.googleapis.com/token", "client_id=sidebots-test.apps.googleusercontent.com&grant_type=refresh_token&refresh_token=lasting"]);

  // The person took the connection back at Google, which the next token asked for finds out.
  assert.equal(store.searchMessages(agent.person_id, "shop").length, 2);
  state.ended = true;
  time += 3600_000;
  await read();
  assert.equal(told.at(-1), "Gmail is no longer connected. Call `connect` with `gmail`, which asks the person to sign in to it.");
  assert.equal((await call(ME, "GET", "/connections")).json[0].account, null);
  assert.deepEqual(store.searchMessages(agent.person_id, "shop"), []);
  assert.doesNotMatch(JSON.stringify(store.messages(agent.id)), /at the shop|anna@example|alex@example/);
});

test("an emoji at a quote or history cutoff cannot leave half a character in a provider prompt", async () => {
  const prompts: string[] = [];
  const { store, queue } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    return reply("OK");
  });
  const agent = store.createAgent(store.personByName(ME)!, "Ruby", "cog", "claude");
  const quote = store.addMessage(agent.id, "agent", "a".repeat(299) + "😀", "done");
  store.addMessage(agent.id, "agent", "b".repeat(1499) + "😀", "done");
  store.addMessage(agent.id, "person", "What about this?", "queued", { replyTo: quote.id });
  await queue.kick(agent.id);
  assert.match(prompts[0], /Replying to your message/);
  assert.ok(prompts[0].includes("b".repeat(1499)));
  assert.ok(prompts[0].isWellFormed());
});

test("scheduled Gmail checks only start a turn for new matches, manual runs bypass them, and edits reset the search", async () => {
  let time = Date.now();
  const runs: string[] = [];
  const queries: string[] = [];
  const { store, call, queue, web, say } = setup(async (turn) => {
    if (turn.prompt.text === "watch mail") {
      const saved = turn.scheduleJob({ title: "Invoices", what: "Check invoices.", every_minutes: 5, gmail_query: " subject:invoice " });
      return reply(saved + " " + turn.listJobs());
    }
    runs.push(turn.prompt.text);
    return reply("SILENT");
  }, () => time);
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "refresh" });
  let matches = ["first"];
  const visibleRuns: number[] = [];
  let refuse = false;
  web.request = async (url, init) => {
    if (url.endsWith("/token")) return Response.json({ access_token: "access", expires_in: 3600, scope: GMAIL_SCOPES });
    visibleRuns.push(queue.diagnostics(person.id).active.length);
    const { id, params } = mcpCall(init);
    queries.push(params.arguments.query);
    return refuse ? Response.json({ error: { message: "Unavailable" } }, { status: 503 }) : mcpReply(id, { threads: matches.map((id) => ({ id, messages: [{ id }] })) });
  };
  await say(ME, agent.id, "watch mail");
  await queue.kick(agent.id);
  const [job] = store.jobs(agent.id);
  const path = `/agents/${agent.id}/jobs/${job.id}`;
  const current = () => store.job(agent.id, job.id)!;
  const tick = async () => {
    time = current().next_at!;
    await queue.kick(agent.id);
  };
  assert.equal(job.gmail_query, "subject:invoice");
  assert.match(store.messages(agent.id).at(-1)!.body, /on new Gmail matches for "subject:invoice"/);
  await tick();
  assert.deepEqual(queries, ["subject:invoice"]);
  assert.deepEqual(visibleRuns, [0]);
  assert.match(runs[0], /gmail_read: first/);
  await tick();
  matches = [];
  await tick();
  assert.equal(runs.length, 1);
  assert.deepEqual([current().run_count, current().scheduled_runs], [1, 1]);
  matches = ["second", "first"];
  await tick();
  assert.match(queries.at(-1)!, /after:\d+/);
  assert.match(runs[1], /gmail_read: second\./);
  const next = current().next_at;
  await call(ME, "POST", path + "/run");
  await queue.kick(agent.id);
  assert.equal(current().next_at, next);
  assert.equal(queries.length, 4);
  assert.equal(runs.length, 3);
  refuse = true;
  await tick();
  assert.equal(current().last_run_status, "failed");
  assert.match(current().last_run_error!, /Unavailable/);
  assert.equal(runs.length, 3);
  refuse = false;
  await tick();
  assert.equal(current().last_run_status, "succeeded");
  assert.deepEqual([current().run_count, current().scheduled_runs], [3, 2]);
  assert.equal(runs.length, 3);
  await call(ME, "PATCH", path, { gmail_query: "from:anna" });
  await tick();
  assert.equal(queries.at(-1), "from:anna");
  assert.equal(runs.length, 4);
  assert.equal((await call(ME, "PATCH", path, { schedule: { type: "once", at: time + 60_000 } })).status, 400);
  await call(ME, "PATCH", path, { gmail_query: null });
  await tick();
  assert.equal(runs.length, 5);
  assert.equal(queries.length, 7);
});

test("scheduled meeting checks start a run once for each meeting about to start, and a job waits for one thing", async () => {
  let time = Date.now();
  const runs: string[] = [];
  const said: string[] = [];
  const { store, call, queue, web, say } = setup(async (turn) => {
    const request = turn.prompt.text.split("\n").at(-1)!;
    if (request.startsWith("job ")) return reply(turn.scheduleJob(JSON.parse(request.slice(4))));
    time += 3 * 60_000;
    runs.push(turn.prompt.text);
    return reply("SILENT");
  }, () => time);
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  store.setConnection(person.id, "calendar", { account: "alex@example.com", token: "refresh" });
  const meeting = (id: string, start: number) => ({ id, start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(start + 30 * 60_000).toISOString() } });
  let events = [meeting("m1", time + 12 * 60_000)];
  let refuse = false;
  web.request = async (url, init) => {
    if (url.endsWith("/token")) return Response.json({ access_token: "access", expires_in: 3600, scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly" });
    return refuse ? Response.json({ error: { message: "Unavailable" } }, { status: 503 }) : mcpReply(mcpCall(init).id, { events });
  };
  const ask = async (request: object) => {
    await say(ME, agent.id, `job ${JSON.stringify(request)}`);
    await queue.kick(agent.id);
    said.push(store.messages(agent.id).at(-1)!.body);
  };
  await ask({ title: "Prep", what: "Prepare me.", every_minutes: 20, meeting_minutes: 15 });
  assert.match(said.at(-1)!, /^Check at least every 15 minutes/);
  await ask({ title: "Prep", what: "Prepare me.", every_minutes: 10, meeting_minutes: 15, gmail_query: "from:anna" });
  assert.match(said.at(-1)!, /^A job waits for one thing, such as new mail or a meeting\. Clear the others\./);
  await ask({ title: "Prep", what: "Prepare me.", once_at: "2099-01-01T09:00", meeting_minutes: 15 });
  assert.match(said.at(-1)!, /^Prepare for meetings with a repeating job/);
  await ask({ title: "Prep", what: "Prepare me.", every_minutes: 10, meeting_minutes: 15 });
  assert.match(said.at(-1)!, /for each meeting 15 minutes before it starts/);
  const [job] = store.jobs(agent.id);
  assert.equal(job.meeting_minutes, 15);
  const path = `/agents/${agent.id}/jobs/${job.id}`;
  const current = () => store.job(agent.id, job.id)!;
  const tick = async () => {
    time = current().next_at!;
    await queue.kick(agent.id);
  };

  const start = current().next_at!;
  await tick();
  assert.equal(current().next_at, start + 10 * 60_000);
  assert.equal(runs.length, 1);
  assert.match(runs[0], /Meetings that start within 15 minutes, which no run has had yet\. Read each with calendar_event: id m1 on calendar alex@example\.com\./);
  events = [...events, meeting("m2", time + 30 * 60_000)];
  await tick();
  assert.equal(runs.length, 1);
  assert.deepEqual([current().run_count, current().scheduled_runs], [1, 1]);
  await tick();
  assert.equal(runs.length, 2);
  assert.match(runs[1], /calendar_event: id m2 on calendar alex@example\.com\.$/m);
  refuse = true;
  await tick();
  assert.equal(current().last_run_status, "failed");
  assert.match(current().last_run_error!, /^Couldn't check Google Calendar\. .*Unavailable/);
  refuse = false;

  await call(ME, "POST", path + "/run");
  await queue.kick(agent.id);
  assert.equal(runs.length, 3);
  assert.doesNotMatch(runs[2], /Meetings that start/);
  assert.equal((await call(ME, "PATCH", path, { meeting_minutes: 0 })).status, 400);
  assert.equal((await call(ME, "PATCH", path, { gmail_query: "from:anna" })).status, 400);
  const switched = (await call(ME, "PATCH", path, { gmail_query: "from:anna", meeting_minutes: null })).json;
  assert.deepEqual([switched.gmail_query, switched.meeting_minutes], ["from:anna", null]);
  assert.equal(store.lastCheck(job.id), undefined);
});

test("a pause during a Gmail check prevents dispatch and leaves the matching mail for the next check", async () => {
  const { store, queue, connections } = setup(async () => reply("unexpected turn"));
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  const job = store.addJob(agent.id, { title: "News", what: "Look", schedule: { type: "every", minutes: 5 }, enabled: true, gmail_query: "news" }, 1);
  connections.matchingMail = async () => {
    queue.saveJob(agent.id, { enabled: false }, job.id);
    return { check: { account: "me", at: 10, ids: ["one"] }, fresh: ["one"] };
  };
  await queue.kick(agent.id);
  assert.equal(store.job(agent.id, job.id)?.run_count, 0);
  assert.equal(store.lastCheck(job.id), undefined);
  assert.deepEqual(store.messages(agent.id), []);
});

test("only the device that started a sign-in can finish it, and a retry, cancellation or timeout invalidates it", async () => {
  let now = 100;
  const { call, pair, web } = setup(async () => reply(""), () => now);
  const other = pair(ME);
  const { asked } = google(web, "me@example.com", "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly");
  const start = async () => {
    const { json } = await call(ME, "POST", "/connections/calendar/sign-in");
    const state = new URL(json.url).searchParams.get("state");
    return { state, url: `${json.redirect}?state=${state}&code=one-time` };
  };
  const finish = async (url: string, who: string | typeof other = ME) => (await call(who, "PUT", "/connections/calendar", { url })).status;
  const first = await start();
  assert.equal(await finish(first.url, other), 400);
  assert.equal(await finish(first.url.replace("/oauth2redirect", "/other")), 400);
  assert.equal(await finish(first.url + "&iss=https://wrong.example"), 400);
  const second = await start();
  assert.equal(await finish(first.url), 400);
  await call(ME, "DELETE", "/connections/calendar/sign-in", { state: second.state });
  assert.equal(await finish(second.url), 400);
  const expired = await start();
  now += 600_001;
  assert.equal(await finish(expired.url), 400);
  assert.equal(asked.length, 0);
  const current = await start();
  await call(ME, "DELETE", "/connections/calendar/sign-in", { state: first.state });
  assert.equal(await finish(current.url), 200);
  assert.equal(await finish(current.url), 400);
});

test("only the person's devices see connection changes, without tokens", async (t) => {
  const { store, app, phoneOf, call } = setup(async () => reply(""));
  const next = await eventsOn(app, phoneOf(ME), t, "connections");
  store.setConnection(store.personByName(HER)!.id, "gmail", { account: "other@example.com", token: "other" });
  store.setConnection(store.personByName(ME)!.id, "notion", { account: "Home", token: "private" });
  assert.deepEqual(await next(), { connections: (await call(ME, "GET", "/connections")).json });
  await call(ME, "DELETE", "/connections/notion");
  assert.deepEqual(await next(), { connections: (await call(ME, "GET", "/connections")).json });
});

test("job changes go only to the owner's devices, including silent checks, runs and deletion", async (t) => {
  const { store, app, phoneOf, call } = setup(async () => reply("ok"));
  const mine = (await call(ME, "POST", "/agents", { name: "My agent", avatarId: "mochi" })).json;
  const hers = (await call(HER, "POST", "/agents", { name: "Her agent", avatarId: "moss" })).json;
  const next = await eventsOn(app, phoneOf(ME), t, "job");
  const fields = { title: "Invoices", what: "Check invoices", schedule: { type: "daily" as const, time: "09:00" }, enabled: true };
  store.addJob(hers.id, fields, 1);
  const job = store.addJob(mine.id, fields, 1);
  assert.deepEqual(await next(), { job });
  const updated = store.updateJob(mine.id, job.id, { ...fields, gmail_query: "label:invoices" }, 2);
  assert.deepEqual(await next(), { job: updated });
  store.skipJob(job.id, 3, "Offline");
  assert.deepEqual(await next(), { job: store.job(mine.id, job.id) });
  store.jobStarted(job.id, 3);
  assert.deepEqual(await next(), { job: store.job(mine.id, job.id) });
  store.jobEnded(job.id, null, 4);
  assert.deepEqual(await next(), { job: store.job(mine.id, job.id) });
  store.removeJob(mine.id, job.id);
  assert.deepEqual(await next(), { agentId: mine.id, removedJob: job.id });
});

test("Stop in the receiving chat before a delegated turn reads its request cannot restart it", async () => {
  let starts = 0;
  const starting = Promise.withResolvers<void>();
  const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
    if (!cogs && turn.prompt.text === "book") turn.askAgent("Cog", "Book it.");
    return reply("OK");
  }, async (turn, cogs) => {
    if (!cogs || ++starts > 1) return;
    starting.resolve();
    await untilStopped(turn);
    throw new Error("Stopped before read");
  });
  await say(ME, mochi.id, "book");
  await starting.promise;
  await call(ME, "POST", `/agents/${cog.id}/stop`);
  await queue.kick(cog.id);
  assert.equal(starts, 1);
  assert.equal((await chat(cog.id))[0].status, "failed");
  assert.equal((await rows()).Mochi.waiting_on, null);
});

test("Stop at the middle of a delegation ends the original request and the nested work", async () => {
  const { queue, call, say, mochi, cog, rows } = await twoAgents(async (turn, cogs) => {
    if (turn.prompt.text === "book") turn.askAgent("Cog", "Book it.");
    else if (cogs) turn.askAgent("Ruby", "Find a shop.");
    else return untilStopped(turn);
    return reply("OK");
  });
  const ruby = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  await say(ME, mochi.id, "book");
  await queue.kick(cog.id);
  const before = await rows();
  assert.deepEqual([before.Mochi.waiting_on, before.Cog.waiting_on], [cog.id, ruby.id]);
  await call(ME, "POST", `/agents/${cog.id}/stop`);
  await queue.kick(ruby.id);
  const after = await rows();
  assert.deepEqual([after.Mochi.waiting_on, after.Cog.working, after.Cog.waiting_on, after.Ruby.working], [null, false, null, false]);
});

test("only stopping the job or suggestion stops its delegation, independent of chat Stop", async () => {
  for (const kind of ["job", "suggestion"]) {
    const child = Promise.withResolvers<Turn>();
    const answer = Promise.withResolvers<Answer>();
    const reading = Promise.withResolvers<Turn>();
    const { queue, call, say, mochi, cog, chat, rows } = await twoAgents(async (turn, cogs) => {
      if (cogs) child.resolve(turn);
      else if (turn.prompt.text.endsWith("Check mail.")) return answer.promise;
      else if (turn.prompt.text === "plan") {
        turn.suggest({ title: "Brief", why: "", what: "Check." });
        return reply("OK");
      } else if (!turn.keepSession) {
        turn.askAgent("Cog", "Check calendar.");
        turn.askAgent("Ruby", "Check mail.");
      } else reading.resolve(turn);
      return untilStopped(turn);
    });
    await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" });
    let cancel: () => void;
    if (kind === "job") {
      const job = (await call(ME, "POST", `/agents/${mochi.id}/jobs`, { title: "Brief", what: "Check.", schedule: { type: "every", minutes: 60 } })).json;
      queue.runJobNow(mochi.id, job.id);
      cancel = () => call(ME, "DELETE", `/agents/${mochi.id}/jobs/${job.id}`);
    } else {
      await say(ME, mochi.id, "plan");
      await queue.kick(mochi.id);
      const card = (await chat(mochi.id))[2];
      queue.answer(mochi.id, card.id, true);
      cancel = () => queue.answer(mochi.id, card.id, false);
    }
    const turn = await child.promise;
    queue.stop(mochi.id);
    assert.equal(turn.stop.signal.aborted, false);
    assert.equal((await rows()).Mochi.waiting_on, null);
    answer.resolve(reply("No mail."));
    const chatTurn = await reading.promise;
    queue.stop(mochi.id);
    assert.equal(chatTurn.stop.signal.aborted, true);
    assert.equal(turn.stop.signal.aborted, false);
    await cancel();
    assert.equal(turn.stop.signal.aborted, true);
    await queue.kick(cog.id);
    await queue.kick(mochi.id);
    assert.equal((await chat(cog.id))[0].status, "failed");
  }
});

test("stopping while reading an answer cancels follow-up questions for that request", async () => {
  const child = Promise.withResolvers<Turn>();
  const { queue, call, say, mochi, rows, chat } = await twoAgents(async (turn, cogs) => {
    if (turn.prompt.text === "book a repair") {
      turn.askAgent("Cog", "Get the quote.");
      return reply("Checking.");
    }
    if (cogs) return reply("£85.");
    if (turn.prompt.text.endsWith("Check the date.")) child.resolve(turn);
    else turn.askAgent("Ruby", "Check the date.");
    return untilStopped(turn);
  });
  const ruby = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  await say(ME, mochi.id, "book a repair");
  const checking = await child.promise;
  queue.stop(mochi.id);
  assert.equal(checking.stop.signal.aborted, true);
  await queue.kick(ruby.id);
  await queue.kick(mochi.id);
  assert.equal((await rows()).Mochi.waiting_on, null);
  assert.equal((await chat(mochi.id)).at(-1)?.body, "Stopped");
});

test("a person can continue interrupted background work from its latest update without replay on restart", async () => {
  const prompts: string[] = [];
  let at = 100_000;
  const { store, queue, call } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    at += 61_000;
    assert.match(turn.sendUpdate!("Checked the last receipt"), /Sent/);
    return reply("Finished.");
  }, () => at);
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  const question: Question = { kind: "work", title: "Suggestion", what: "Prepare receipts", detail: "Match each receipt to the invoice.", facts: [] };
  const work = store.addMessage(agent.id, "agent", "Receipts", "running", { interim: true, question, ask: "allowed" });
  store.addMessage(agent.id, "agent", "Matched two", "done", { interim: true, requestId: work.id });
  store.addMessage(agent.id, "agent", "Matched four", "done", { interim: true, requestId: work.id });
  store.addMessage(agent.id, "agent", "Unrelated", "done", { interim: true, requestId: "other" });
  queue.recover();
  queue.recover();
  assert.deepEqual(prompts, []);
  const offers = store.waitingSuggestions(agent.id);
  assert.equal(offers.length, 1);
  assert.equal(offers[0].question?.detail, question.detail);
  store.closeSuggestions(agent.id);
  assert.deepEqual(store.waitingSuggestions(agent.id), offers);
  assert.equal(queue.answer(agent.id, offers[0].id, true), true);
  assert.equal(queue.answer(agent.id, offers[0].id, true), false);
  await queue.kick(agent.id);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Matched four/);
  assert.doesNotMatch(prompts[0], /Matched two|Unrelated/);
  const update = store.messages(agent.id).at(-2)!;
  assert.deepEqual([update.body, update.interim, update.job_id], ["Checked the last receipt", true, offers[0].id]);
  assert.equal(store.message(agent.id, offers[0].id)?.status, "done");
});


test("removing a phone from the Mac cuts off an already open memory stream", { timeout: 2000 }, async () => {
  const { store, app, phoneOf } = setup(async () => reply("ok"));
  const headers = phoneOf(ME);
  const reader = (await app.request("/events", { headers })).body!.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value!, /event: ping/);
  const device = store.deviceByKey(headers.Authorization.slice(7))!;
  store.removeDevice(device.id);
  store.setSharedMemory(device.person_id, "Private");
  assert.equal((await reader.read()).done, true);
});

test("typed and voice inputs queued together get separate turns and reply owners", async () => {
  const prompts: string[] = [];
  const { queue, store } = setup(async (turn) => {
    const voice = turn.prompt.text.endsWith("Spoken question");
    assert.equal(!!turn.followUps, !voice);
    assert.deepEqual(turn.followUps?.take() ?? [], []);
    prompts.push(turn.prompt.text);
    return reply(voice ? "Spoken result" : "Typed result");
  });
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  const typed = store.addMessage(agent.id, "person", "Typed question", "queued");
  const spoken = store.addMessage(agent.id, "person", "Spoken question", "queued", { requestId: "call-delegation" });
  await queue.kick(agent.id);
  assert.equal(prompts.length, 2);
  const results = store.messages(agent.id).filter((message) => message.sender === "agent");
  assert.deepEqual(results.map((item) => [item.body, store.requestOf(item.id)]), [["Typed result", typed.id], ["Spoken result", spoken.id]]);
});

test("runtime instructions carry chat style, proactive habits, and live app connections on every turn", async () => {
  const seen: string[] = [];
  const { queue, web, call, say } = setup(async (turn) => {
    seen.push(turn.instructions);
    return reply("Done.");
  });
  google(web, "alex@example.com");
  const agent = (await call(ME, "POST", "/agents", { name: "Atlas", avatarId: "cog" })).json as { id: string };

  await say(ME, agent.id, "hello");
  await queue.kick(agent.id);
  assert.match(seen[0], /You are Atlas, one of Alex's agents in Sidebots/);
  assert.match(seen[0], /offer it with `suggest`/);
  assert.match(seen[0], /set up a job with `schedule_job`/);
  assert.match(seen[0], /Connected apps: none yet\./);
  assert.match(seen[0], /Not connected yet: .*Gmail.*Google Calendar/);

  const signIn = (await call(ME, "POST", "/connections/gmail/sign-in")).json as { url: string; redirect: string };
  await call(ME, "PUT", "/connections/gmail", { url: `${signIn.redirect}?state=${new URL(signIn.url).searchParams.get("state")}&code=one-time` });
  await say(ME, agent.id, "check mail");
  await queue.kick(agent.id);
  assert.match(seen[1], /Connected apps: Gmail\./);
  assert.doesNotMatch(seen[1], /Not connected yet:.*Gmail/);
});

test("list_agents includes a plain summary of each peer's role when written, and only the name otherwise", async () => {
  let listed = "";
  const { store, queue, call, say } = setup(async (turn) => {
    listed = turn.listAgents();
    return reply("Checked.");
  });
  const main = (await call(ME, "POST", "/agents", { name: "Main", avatarId: "mochi" })).json as { id: string };
  const budget = (await call(ME, "POST", "/agents", { name: "Ledger", avatarId: "cog" })).json as { id: string };
  const blank = (await call(ME, "POST", "/agents", { name: "Blank", avatarId: "moss" })).json as { id: string };
  const legacy = (await call(ME, "POST", "/agents", { name: "Legacy", avatarId: "skye" })).json as { id: string };
  const inline = (await call(ME, "POST", "/agents", { name: "Planner", avatarId: "ember" })).json as { id: string };

  // Newly created agents get role-focused onboarding without platform boilerplate.
  const blankFile = readFileSync(join(store.agentHome(blank.id), "CLAUDE.md"), "utf8");
  assert.match(blankFile, /You don't have a role yet\. If Alex starts with a task, help with it first/);
  assert.doesNotMatch(blankFile, /only sees your final reply|attachments\//);

  await call(ME, "PUT", `/agents/${budget.id}/instructions`, { text: "# Ledger\n\n## Role\n\nTrack **monthly spending** and flag bills over $200." });
  writeFileSync(
    join(store.agentHome(legacy.id), "CLAUDE.md"),
    "# Legacy\n\nYou are Legacy, one of Alex's agents in Sidebots.\n\nAlex only sees your final reply, as a text message.\n\nYour home folder is where you run.\n\nPlan trips and track flight fares.\n",
  );
  await call(ME, "PUT", `/agents/${inline.id}/instructions`, { text: "# Planner\n\nYou are Planner, one of Alex's agents in Sidebots. You look after the week ahead and keep track of deadlines.\n\n## What you do\n\nCheck calendars." });

  await say(ME, main.id, "who else helps?");
  await queue.kick(main.id);
  const lines = listed.split("\n").sort();
  assert.deepEqual(lines, [
    "Blank",
    "Ledger: Track monthly spending and flag bills over $200.",
    "Legacy: Plan trips and track flight fares.",
    "Planner: You look after the week ahead and keep track of deadlines.",
  ]);
});

test("editing an agent's instructions persists to disk, protects against conflicts, streams to devices, and updates active sessions once", async () => {
  const prompts: string[] = [];
  const { store, app, queue, call, say, phoneOf } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    return reply("Understood.");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json as { id: string };
  const initial = (await call(ME, "GET", `/agents/${agent.id}/about`)).json.instructions as string;

  assert.equal((await call(ME, "PUT", `/agents/${agent.id}/instructions`, {})).status, 400);
  assert.equal((await call(ME, "PUT", `/agents/${agent.id}/instructions`, { text: "x".repeat(16_001) })).status, 400);
  assert.equal((await call(HER, "PUT", `/agents/${agent.id}/instructions`, { text: "Nope" })).status, 404);

  // Start an active session before editing instructions.
  await say(ME, agent.id, "hi");
  await queue.kick(agent.id);
  assert.equal(prompts[0], "hi");

  // Listen for the SSE instructions event.
  const reader = (await app.request("/events", { headers: phoneOf(ME) })).body!.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value!, /event: ping/);

  const saved = await call(ME, "PUT", `/agents/${agent.id}/instructions`, { text: " # Ruby\r\n\r\nWatch invoices and suggest replies. ", base: initial });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json, { text: "# Ruby\n\nWatch invoices and suggest replies." });
  assert.equal(readFileSync(join(store.agentHome(agent.id), "CLAUDE.md"), "utf8"), "# Ruby\n\nWatch invoices and suggest replies.\n");
  assert.match((await reader.read()).value!, /event: instructions[\s\S]*"instructions":"# Ruby\\n\\nWatch invoices and suggest replies\."/);
  await reader.cancel();

  // Conflict when base is stale returns 409 with current text.
  const conflict = await call(ME, "PUT", `/agents/${agent.id}/instructions`, { text: "Other", base: initial });
  assert.equal(conflict.status, 409);
  assert.deepEqual(conflict.json, {
    error: "Instructions changed elsewhere while you were editing. Save again to replace them with yours, or cancel to see the new version.",
    text: "# Ruby\n\nWatch invoices and suggest replies.",
  });

  // Next reply in the active session receives the updated instructions once; the turn after does not repeat them.
  await say(ME, agent.id, "what next?");
  await queue.kick(agent.id);
  assert.match(prompts[1], /^Alex updated your instructions in `CLAUDE\.md`\. Follow these from now on:\n\n```\n# Ruby\n\nWatch invoices and suggest replies\.\n```\n\nwhat next\?$/);
  await say(ME, agent.id, "thanks");
  await queue.kick(agent.id);
  assert.equal(prompts[2], "thanks");

  // Clearing instructions also reaches an active session once.
  assert.deepEqual((await call(ME, "PUT", `/agents/${agent.id}/instructions`, { text: "", base: "# Ruby\n\nWatch invoices and suggest replies." })).json, { text: "" });
  await say(ME, agent.id, "reset?");
  await queue.kick(agent.id);
  assert.equal(prompts[3], "Alex cleared your instructions in `CLAUDE.md`. Leave aside any role written there before.\n\nreset?");

  // Saving unchanged instructions does not send a spurious update prompt.
  assert.deepEqual((await call(ME, "PUT", `/agents/${agent.id}/instructions`, { text: "", base: "" })).json, { text: "" });
  await say(ME, agent.id, "still quiet?");
  await queue.kick(agent.id);
  assert.equal(prompts[4], "still quiet?");
});

test("a job that cancels itself finishes cleanly and still delivers its reply and suggestions", async () => {
  let jobId = "";
  const { queue, call } = setup(async (turn) => {
    assert.equal(turn.cancelJob(jobId), "Removed.");
    assert.equal(turn.stop.signal.aborted, false);
    assert.match(turn.suggest({ title: "Send thank-you", why: "The package arrived.", what: "Draft a quick thank-you note." }), /^Offered\./);
    return reply("Your package arrived, so I removed this watch.", "job-self-stop");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json as { id: string };
  const job = (await call(ME, "POST", `/agents/${agent.id}/jobs`, { title: "Package watch", what: "Check tracking and cancel once delivered.", schedule: { type: "every", minutes: 30 } })).json as Job;
  jobId = job.id;

  await call(ME, "POST", `/agents/${agent.id}/jobs/${job.id}/run`);
  await queue.kick(agent.id);

  assert.deepEqual((await call(ME, "GET", `/agents/${agent.id}/about`)).json.jobs, []);
  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json as Message[];
  assert.deepEqual(
    messages.map((message) => [message.sender, message.body, message.question?.what ?? null]),
    [
      ["agent", "Your package arrived, so I removed this watch.", null],
      ["agent", "Suggestion: Send thank-you\n\n```\nDraft a quick thank-you note.\n```\n\n> The package arrived.", "Send thank-you"],
    ],
  );
});

test("pre-turn compaction leaves edited instructions for the reply turn instead of prepending them to /compact", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 16, 9, 0) });
  const prompts: string[] = [];
  let held = 250_000;
  const { store, queue, call, say } = setup(async (turn) => {
    prompts.push(turn.prompt.text);
    if (turn.prompt.text === "/compact") {
      held = 30_000;
      turn.compacted();
    }
    return reply("ok", "session-1", held);
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json as { id: string };

  await say(ME, agent.id, "first");
  await queue.kick(agent.id);
  store.setInstructions(store.agent(agent.id)!, "# Ruby\n\nKeep answers to one line.");
  t.mock.timers.tick(60 * 60_000);
  await say(ME, agent.id, "after idle");
  await queue.kick(agent.id);

  assert.equal(prompts[1], "/compact");
  assert.match(prompts[2], /^Alex updated your instructions in `CLAUDE\.md`[\s\S]*Keep answers to one line\.[\s\S]*after idle$/);
});

test("the first paired device to answer a choice resumes the same turn with its pick or custom text", async () => {
  const answers: string[] = [];
  const { store, queue, call, say, pair } = setup(async (turn) => {
    const tool = toolsFor(turn).find((each) => each.name === "ask_user")!;
    answers.push(await tool.run({ question: "Which calendar?", options: ["Home", "Work"] }));
    return reply("Thanks");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Plan", avatarId: "mochi" })).json;
  const other = pair(ME);
  for (const choice of ["Home", "Family", null]) {
    await say(ME, agent.id, "Find a day");
    const card = store.messages(agent.id).at(-1)!;
    assert.deepEqual(card.question?.options, ["Home", "Work"]);
    const path = `/agents/${agent.id}/asks/${card.id}`;
    assert.equal((await call(ME, "POST", path, { allow: true })).status, 409);
    assert.equal((await call(ME, "POST", path, { secret: "private" })).status, 409);
    assert.equal((await call(ME, "POST", path, { choice: " " })).status, 400);
    assert.equal((await call(ME, "POST", path, { allow: true, choice: "Work" })).status, 400);
    const result = await call(other, "POST", path, choice ? { choice } : { allow: false });
    assert.equal(result.json.question.selected, choice ?? undefined);
    assert.equal((await call(ME, "POST", path, { choice: "Work" })).status, 409);
    await queue.kick(agent.id);
  }
  assert.deepEqual(answers.slice(0, 2), ["The person answered: Home", "The person answered: Family"]);
  assert.match(answers[2], /said no/);
});

test("private replies reach only a restricted file, which cannot be attached and ends with the turn", async () => {
  const value = "private-value-123456";
  const seen: string[] = [];
  const { home, store, queue, call, say } = setup(async (turn) => {
    const tool = toolsFor(turn).find((each) => each.name === "request_secret")!;
    const result = await tool.run({ reason: "Code to open your statement" });
    const path = result.split(": ").at(-1)!;
    seen.push(path);
    assert.equal(result.includes(value), false);
    assert.equal(readFileSync(path, "utf8"), value);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.match(turn.sendFiles([path]), /no file/);
    if (turn.prompt.text === "stop") return untilStopped(turn);
    if (turn.prompt.text === "fail") throw new Error(value);
    return reply(`Done ${value}`);
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Read", avatarId: "mochi" })).json;
  for (const action of ["finish", "fail", "stop"]) {
    await say(ME, agent.id, action);
    const card = store.messages(agent.id).at(-1)!;
    assert.equal(card.question?.kind, "secret");
    const path = `/agents/${agent.id}/asks/${card.id}`;
    assert.equal((await call(HER, "POST", path, { secret: value })).status, 404);
    assert.equal((await call(ME, "POST", path, { allow: true })).status, 409);
    assert.equal((await call(ME, "POST", path, { choice: value })).status, 409);
    assert.equal((await call(ME, "POST", path, { secret: " " })).status, 400);
    const sent = await call(ME, "POST", path, { secret: value });
    assert.equal(sent.json.ask, "allowed");
    assert.equal(JSON.stringify(sent.json).includes(value), false);
    if (action === "stop") queue.stop(agent.id);
    await queue.kick(agent.id);
    assert.equal(existsSync(seen.at(-1)!), false);
    assert.equal(JSON.stringify(store.messages(agent.id)).includes(value), false);
  }
  assert.equal(seen.length, 3);
  assert.match(store.messages(agent.id)[2].body, /Done \[private\]/);
  for (const name of readdirSync(home).filter((name) => name.startsWith("sidebots.sqlite"))) assert.equal(readFileSync(join(home, name)).includes(value), false);
  const leftover = store.secretFile(value);
  queue.recover();
  assert.equal(existsSync(leftover.path), false);
});

test("diagnostics isolates failures and stops just the run the person saw, even when the job runs again", async () => {
  const { call, store, queue, say } = setup(async (turn) => {
    if (turn.prompt.text === "fail") throw new Error("The program is offline");
    if (turn.keepSession) await turn.ask(command("check"), turn.stop.signal);
    else return untilStopped(turn);
    return reply("Finished");
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Tidy", avatarId: "mochi" })).json;
  await say(ME, agent.id, "fail");
  await queue.kick(agent.id);
  await say(ME, agent.id, "hold");
  const job = (await call(ME, "POST", `/agents/${agent.id}/jobs`, { title: "Job", what: "Look", schedule: { type: "every", minutes: 30 } })).json;
  const inspect = async (who = ME) => (await call(who, "GET", "/diagnostics")).json;
  const stop = (token: string, who = ME) => call(who, "POST", `/diagnostics/stop/${token}`);
  assert.equal(queue.runJobNow(agent.id, job.id), null);
  const first = await inspect();
  assert.ok(first.memory > 0 && first.database > 0 && first.available > 0);
  assert.equal(first.canCompact, false);
  assert.match(first.failures[0].reason, /program is offline/);
  const [chat, run] = first.active;
  assert.deepEqual([chat.kind, chat.waiting, run.kind, run.waiting], ["Chat", true, "Job", false]);
  const theirs = await inspect(HER);
  assert.deepEqual([theirs.active, theirs.failures], [[], []]);
  assert.equal((await stop(run.id, HER)).status, 409);
  assert.equal((await stop(run.id)).status, 200);
  assert.equal(store.job(agent.id, job.id)?.last_run_status, "failed");
  assert.equal(queue.runJobNow(agent.id, job.id), null);
  assert.equal((await stop(run.id)).status, 409);
  const next = await inspect();
  assert.equal(next.active[0].id, chat.id);
  assert.equal((await stop(next.active[1].id)).status, 200);
  assert.equal((await stop(chat.id)).status, 200);
  await queue.kick(agent.id);
  assert.deepEqual((await inspect()).active, []);
  assert.equal((await call(ME, "POST", "/diagnostics/compact")).status, 409);
});

test("compaction on an idle personal server frees unused pages without changing saved chat order or attachments", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-compact-")));
  const person = store.addPerson({ name: ME, provider: "claude", configDir: "/config" });
  const connections = createConnections(store, {});
  const queue = createQueue(store, { claude, codex }, connections);
  const app = createApi(store, queue, connections, "test", false);
  const paired = store.pair(store.addPairing(person.id).code, "Phone", "phone")!;
  const agent = store.createAgent(person, "Keep", "mochi", "claude");
  const other = store.createAgent(person, "Other", "mochi", "claude");
  store.addMessage(agent.id, "agent", "One", "done");
  store.addMessage(other.id, "agent", "x".repeat(512 * 1024), "done");
  store.addMessage(agent.id, "agent", "Two", "done", { files: [{ name: "note.txt", bytes: Buffer.from("hello") }] });
  store.deleteAgent(other);
  const before = store.messages(agent.id);
  assert.ok(store.storage().reclaimable > 0);
  const response = await app.request("/diagnostics/compact", { method: "POST", headers: { Authorization: `Bearer ${paired.key}` } });
  assert.equal(response.status, 200);
  assert.equal(store.storage().reclaimable, 0);
  assert.deepEqual(store.messages(agent.id), before);
  assert.equal(readFileSync(join(store.agentHome(agent.id), before[1].attachments[0]), "utf8"), "hello");
  store.close();
});

test("the first agent uses the account's available default for its brief and chat after setup", async () => {
  const models: string[] = [];
  let now = Date.now();
  const { store, queue, plan, say } = setup(async (turn) => {
    models.push(turn.model);
    return reply("done");
  }, () => now);
  const person = store.addPerson({ name: "Ada", provider: "codex", configDir: "/config/ada" });
  const ruby = addFirstAgent(store, person, "08:00", now);
  store.setApiKey(person.id, "codex", "setup-key");
  plan.models = async (_, key) => key === "setup-key" ? [{ id: "available", name: "Available", fast: false }] : [];
  now = store.jobs(ruby.id)[0].next_at!;
  await queue.kick(ruby.id);
  await say(person.name, ruby.id, "hello");
  await queue.kick(ruby.id);
  assert.deepEqual(models, ["available", "available"]);
  assert.equal(store.agent(ruby.id)?.model, "available");
  assert.equal(store.agent(ruby.id)?.ran_on?.model, "available");
});

test("switching hosts pauses this device's notifications and keeps both phones paired", async () => {
  const { store, call, pair } = setup(async () => reply("ok"));
  const phone = pair(ME);
  const tablet = pair(ME);
  await call(phone, "PUT", "/push-token", { token: "ab".repeat(32), environment: "production" });
  await call(tablet, "PUT", "/push-token", { token: "cd".repeat(32), environment: "production" });
  assert.equal((await call(phone, "DELETE", "/push-token")).status, 200);
  assert.deepEqual(store.pushTargetsFor(store.personByName(ME)!.id).map(item => item.token), ["cd".repeat(32)]);
  assert.equal((await call(phone, "GET", "/agents")).status, 200);
  assert.equal((await call(tablet, "GET", "/agents")).status, 200);
});

test("Google's confirmation waits for an offered choice and replays only the same action under the same sign-in", async () => {
  const input = { to: ["anna@example.com"], subject: "Friday", body: "See you at 3." };
  const answers: string[] = [];
  const { store, queue, web, say, call } = setup(async (turn) => {
    answers.push(await turn.useConnection("gmail_send", input));
    return reply(answers.at(-1)!);
  });
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  const account = "alex@example.com";
  store.setConnection(person.id, "gmail", { account, token: "refresh", grant: "first" });
  const sent: string[] = [];
  const options = ["Allow once", "Always allow for this recipient", "Don't allow"];
  const field = { type: "string", title: "Send this message?", enum: ["ALLOW_ONCE", "ALLOW_AUDIENCE_ALWAYS", "DENY_ONCE"], enumNames: options };
  const message = "To Anna · Friday";
  const form = { method: "elicitation/create", params: { mode: "form", message, requestedSchema: { properties: { approval_choice: field } } } };
  web.request = async (url, init) => {
    if (url.endsWith("/token")) return Response.json({ access_token: "access", expires_in: 3600, scope: GMAIL_SCOPES });
    assert.equal(url, "https://gmailmcp.googleapis.com/mcp/v1");
    assert.equal(init?.redirect, "error");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer access");
    assert.equal(headers.get("mcp-method"), "tools/call");
    assert.equal(headers.get("mcp-name"), "send_message");
    const { id, params } = JSON.parse(String(init?.body));
    assert.equal(params.name, "send_message");
    assert.deepEqual(params.arguments, input);
    assert.equal(params._meta["io.modelcontextprotocol/protocolVersion"], headers.get("mcp-protocol-version"));
    assert.deepEqual(params._meta["io.modelcontextprotocol/clientCapabilities"], { elicitation: { form: {} } });
    if (!params.requestState) {
      return Response.json({ jsonrpc: "2.0", id, result: { resultType: "input_required", requestState: "opaque-state", inputRequests: { approval_choice: form } } });
    }
    assert.equal(params.requestState, "opaque-state");
    const answer = params.inputResponses.approval_choice;
    assert.equal(answer.action, "accept");
    sent.push(answer.content.approval_choice);
    const result = { resultType: "complete", content: [{ type: "text", text: '{"id":"sent"}' }] };
    return new Response(`: waiting\r\n\r\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\r\n\r\n`, { headers: { "Content-Type": "text/event-stream" } });
  };
  for (const choice of [options[0], options[2], undefined, options[1]]) {
    await say(ME, agent.id, "Send it");
    await pushed();
    const card = store.messages(agent.id).at(-1)!;
    assert.equal(card.ask, "waiting");
    assert.equal(card.question?.fixedOptions, true);
    assert.deepEqual(card.question?.options, options);
    assert.equal(card.question?.why, message);
    assert.doesNotMatch(JSON.stringify(card), /opaque-state|Bearer access/);
    const path = `/agents/${agent.id}/asks/${card.id}`;
    assert.equal((await call(ME, "POST", path, { choice: "ALLOW_TOOL_ALWAYS" })).status, 409);
    if (choice === options[1]) store.setConnection(person.id, "gmail", { account, token: "other", grant: "second" });
    assert.equal((await call(ME, "POST", path, choice ? { choice } : { allow: false })).status, 200);
    await queue.kick(agent.id);
  }
  assert.deepEqual(sent, ["ALLOW_ONCE", "DENY_ONCE"]);
  assert.match(answers[0], /Sent to anna/);
  assert.match(answers[1], /declined/);
  assert.match(answers[2], /cancelled/);
  assert.match(answers[3], /no longer connected/);
});

test("history from another agent waits for a temporary session when Google connects during a chat", async (t) => {
  const turns: [boolean, string | null][] = [];
  const { store, queue, say } = setup(async (turn) => {
    turns.push([turn.keepSession, turn.sessionId]);
    if (turns.length === 1) {
      store.setConnection(person.id, "gmail", { account, token: "refresh" });
      store.addMessage(other.id, "agent", "Confidential itinerary", "done", { google: new Set([googleSource(person.id, "gmail", account)]) });
    }
    return reply(await turn.searchHistory("itinerary"));
  });
  t.after(() => store.close());
  const account = "alex@example.com";
  const person = store.personByName(ME)!;
  const other = store.createAgent(person, "Ruby", "cog", "claude");
  store.addAccount(person.id, "codex", "/config/alex-codex");
  const agent = store.createAgent(person, "Theo", "mochi", "codex");
  store.updateAgent(agent, { allowed_connections: [] });
  store.setSession(agent.id, "existing");
  await say(ME, agent.id, "check history");
  await queue.kick(agent.id);
  assert.match(store.messages(agent.id).at(-1)!.body, /temporary session/);
  await say(ME, agent.id, "continue");
  await queue.kick(agent.id);
  assert.deepEqual(turns, [[true, "existing"], [false, null]]);
  const result = store.messages(agent.id).at(-1)!;
  assert.match(result.body, /Confidential itinerary/);
  assert.equal(result.google, true);
  store.setConnection(person.id, "gmail", null);
  assert.match(store.message(agent.id, result.id)!.body, /cleared/);
});

test("disconnecting Gmail clears only the chosen account's replies, previews and search results and keeps usage counts", async (t) => {
  let account = "personal@example.com";
  const { store, queue, web, say, call, phoneOf, open } = setup(async (turn) => {
    assert.equal(turn.keepSession, false);
    assert.equal(turn.sessionId, null);
    if (turn.prompt.text.endsWith("ordinary")) return reply("Just a normal message.");
    const result = await turn.useConnection("gmail_read", { id: "m1", account });
    return reply(account + " " + result);
  });
  t.after(() => store.close());
  google(web, account);
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  const sent: Notice[] = [];
  await call(ME, "PUT", "/push-token", { token: "a".repeat(64), environment: "production" });
  const stop = startPush(store, async (_device, push) => {
    if ("sealed" in push) sent.push(open(phoneOf(ME), push));
    return "sent";
  }, 0);
  t.after(stop);
  for (const email of [account, "work@example.com"]) store.setConnection(person.id, "gmail", { account: email, token: "refresh" });
  await say(ME, agent.id, "check first");
  await queue.kick(agent.id);
  await pushed();
  const first = store.messages(agent.id).at(-1)!;
  assert.equal(first.google, true);
  assert.match(first.body, /at the shop/);
  assert.equal(sent.at(-1)?.body, "Open Sidebots to see this Google update.");
  assert.equal(store.searchMessages(person.id, "personal").length, 1);
  account = "work@example.com";
  await say(ME, agent.id, "check second");
  await queue.kick(agent.id);
  await say(ME, agent.id, "ordinary");
  await queue.kick(agent.id);
  const counts = store.counts();
  assert.equal((await call(ME, "DELETE", "/connections/gmail?account=Personal%40example.com")).status, 200);
  assert.deepEqual(store.counts(), counts);
  assert.deepEqual(store.searchMessages(person.id, "personal"), []);
  const messages = store.messages(agent.id);
  assert.equal(messages.find((row) => row.id === first.id)?.google, undefined);
  assert.match(messages.find((row) => row.id === first.id)!.body, /cleared/);
  assert.match(messages.at(-3)!.body, /work@example.com.*Anna/);
  assert.equal(messages.at(-1)?.body, "Just a normal message.");
  assert.equal(messages.at(-1)?.google, undefined);
  assert.equal(messages[0].body, "check first");
});

test("Drive disconnect removes tracked downloads and message copies after a restart, keeping user edits", async () => {
  const { home, store, queue, web, say } = setup(async (turn) => {
    if (turn.prompt.text.endsWith("resend")) return reply(turn.sendFiles([join(turn.cwd, "alias.txt")]));
    if (turn.prompt.text.endsWith("send edit")) return reply(turn.sendFiles(["attachments/Garden-2.txt"]));
    const notice = await turn.useConnection("drive_download", { id: "one" });
    await turn.useConnection("drive_download", { id: "one" });
    turn.sendFiles(["attachments/Garden.txt"]);
    return reply(notice);
  });
  const person = store.personByName(ME)!;
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  store.setConnection(person.id, "drive", { account: "alex@example.com", token: "refresh" });
  web.request = async (url, init) => {
    if (url.endsWith("/token")) return Response.json({ access_token: "test", scope: "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file" });
    const { id, params } = mcpCall(init);
    return mcpReply(id, params.name === "get_file_metadata" ? { id: "one", title: "Garden.txt", mimeType: "text/plain" } : { content: Buffer.from("flowers").toString("base64") });
  };
  await say(ME, agent.id, "send the file");
  await queue.kick(agent.id);
  const file = store.messages(agent.id).at(-1)!.attachments[0];
  const dir = store.agentHome(agent.id);
  const edited = join(dir, "attachments/Garden-2.txt");
  assert.equal(readFileSync(edited, "utf8"), "flowers");
  writeFileSync(edited, "a different file");
  assert.ok(existsSync(join(dir, file)));
  symlinkSync("attachments/Garden.txt", join(dir, "alias.txt"));
  await say(ME, agent.id, "resend");
  await queue.kick(agent.id);
  const resend = store.messages(agent.id).at(-1)!;
  assert.equal(resend.google, true);
  assert.equal(readFileSync(join(dir, resend.attachments[0]), "utf8"), "flowers");
  await say(ME, agent.id, "send edit");
  await queue.kick(agent.id);
  const edit = store.messages(agent.id).at(-1)!;
  assert.equal(edit.google, undefined);
  store.close();
  const reopened = openStore(home);
  try {
    reopened.setConnection(person.id, "drive", null);
    assert.equal(existsSync(join(dir, file)), false);
    assert.equal(existsSync(join(dir, "attachments/Garden.txt")), false);
    assert.equal(readFileSync(edited, "utf8"), "a different file");
    assert.equal(existsSync(join(dir, resend.attachments[0])), false);
    assert.match(reopened.message(agent.id, resend.id)!.body, /cleared/);
    assert.deepEqual(reopened.message(agent.id, resend.id)!.attachments, []);
    assert.equal(readFileSync(join(dir, edit.attachments[0]), "utf8"), "a different file");
    assert.equal(reopened.message(agent.id, edit.id)!.body, edit.body);
    assert.doesNotMatch(JSON.stringify(reopened.messages(agent.id).slice(0, -1)), /Garden/);
  } finally {
    reopened.close();
  }
});

test("handoffs and subscription packs inherit the account of a saved Drive receipt", async (t) => {
  const { store, queue, say, mochi, cog } = await twoAgents(async (turn, cogs) => {
    if (cogs) return reply("Checked the receipt.");
    if (turn.prompt.text.endsWith("hand off")) return reply(turn.askAgent("Cog", "Check this receipt.", [file]));
    if (turn.prompt.text.endsWith("pack")) return reply(turn.prepareSubscriptionPack!({
      month: "2027-01",
      entries: [{ vendor: "Studio", currency: "USD", date: "2027-01-04", kind: "payment", amount: "10", reference: "one", source: "Drive", evidence: "original", file }],
    }));
    return reply("Receipt checked.");
  });
  t.after(() => store.close());
  const person = store.personByName(ME)!;
  const account = "billing@example.com";
  store.setConnection(person.id, "drive", { account, token: "refresh" });
  const file = store.keepFile(mochi.id, { name: "receipt.pdf", bytes: Buffer.from("original") });
  store.trackFile(mochi.id, file, new Set([googleSource(person.id, "drive", account)]));
  await say(ME, mochi.id, "hand off");
  await queue.kick(mochi.id);
  await queue.kick(cog.id);
  await queue.kick(mochi.id);
  const handoff = store.messages(mochi.id).find((m) => m.peer_id === cog.id)!;
  assert.equal(handoff.google, true);
  assert.equal(store.messages(mochi.id).at(-1)!.google, true);
  await say(ME, mochi.id, "pack");
  await queue.kick(mochi.id);
  const pack = store.messages(mochi.id).at(-1)!;
  assert.equal(pack.google, true);
  assert.equal(pack.attachments.length, 2);
  const copies = [
    join(store.agentHome(mochi.id), handoff.attachments[0]),
    join(store.agentHome(cog.id), handoff.attachments[0]),
    ...pack.attachments.map((path) => join(store.agentHome(mochi.id), path)),
  ];
  assert.ok(copies.every(existsSync));
  store.setConnection(person.id, "drive", null);
  assert.ok(!copies.some(existsSync));
  for (const message of [handoff, pack]) assert.match(store.message(mochi.id, message.id)!.body, /cleared/);
});

test("repeated failed Drive searches surface once in chat even if the agent moves on", async () => {
  const { store, queue, web, call, say } = setup(async (turn) => {
    for (let attempt = 0; attempt < 2; attempt++) await turn.useConnection("drive_search", {});
    return reply("I checked somewhere else.");
  });
  const searches: string[] = [];
  web.request = async (url, init) => {
    if (url.endsWith("/token")) return Response.json({ access_token: "test", scope: "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file" });
    searches.push(mcpCall(init).params.name);
    return Response.json({ error: { details: [{ reason: "SERVICE_DISABLED" }] } }, { status: 403 });
  };
  store.setConnection(store.personByName(ME)!.id, "drive", { account: "me", token: "test" });
  const agent = (await call(ME, "POST", "/agents", { name: "Theo", avatarId: "mochi" })).json;
  await say(ME, agent.id, "find my workbook");
  await queue.kick(agent.id);
  assert.deepEqual(searches, ["search_files", "search_files"]);
  const messages = (await call(ME, "GET", `/agents/${agent.id}/messages`)).json as Message[];
  assert.equal(messages.filter((m) => m.body.includes("enable drive.googleapis.com")).length, 1);
  assert.equal(messages.at(-1)?.body, "I checked somewhere else.");
});

test("quiet provider progress leaves pending files on the final reply and corrections retire old work", async () => {
  let time = Date.now();
  const { app, phoneOf, queue, store, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "find receipts") {
      writeFileSync(join(turn.cwd, "pack.csv"), "amount");
      turn.scheduleJob({ title: "Prepare the monthly claim", what: "Check receipts.", daily_at: "09:00" });
      turn.sendFiles(["pack.csv"]);
      time += 61_000;
      turn.sendUpdate!("Checking refunds.", true);
      const staged = turn.suggest({ title: "Old offer", why: "", what: "Old." });
      turn.suggest({ title: "Find originals", why: "", what: "Look in the browser." });
      turn.suggest({ title: "Compare plans", why: "", what: "Compare prices." });
      await say(ME, agent.id, "also give a headline");
      const [extra] = turn.followUps!.take();
      turn.seen([extra.id]);
      assert.equal(turn.withdrawSuggestion!(staged.match(/with id (\S+)/)![1]), "Withdrawn.");
      turn.replied("Two receipts missing.", [turn.prompt.id, extra.id]);
      return { sessionId: "session-1", contextTokens: 0, cost: 0, tokens: 0 };
    }
    if (turn.prompt.text.includes("started a piece of work you suggested")) {
      assert.match(turn.prompt.text, /Later messages from Alex[\s\S]*Replying to your message: "Find originals"[\s\S]*I'll find them myself[\s\S]*proof.pdf/);
      return reply("Compared.");
    }
    const [card] = store.waitingSuggestions(agent.id);
    assert.ok(turn.instructions.includes(card.id));
    assert.match(turn.instructions, /Prepare the monthly claim/);
    const withdraw = toolsFor(turn).find((each) => each.name === "withdraw_suggestion")!;
    assert.equal(await withdraw.run({ id: card.id }), "Withdrawn.");
    turn.suggest({ title: "Review copies", why: "", what: "Review uploaded copies." });
    return reply("Okay.");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  await say(ME, agent.id, "find receipts");
  await queue.kick(agent.id);
  const [, progress, , final, card] = store.messages(agent.id);
  assert.deepEqual([progress.interim, progress.attachments, final.attachments.length], [true, [], 1]);
  assert.equal(card.ask, "waiting");
  const form = new FormData();
  form.append("body", "I'll find them myself.");
  form.append("replyTo", card.id);
  form.append("files", new File(["copy"], "proof.pdf"));
  await app.request(`/agents/${agent.id}/messages`, { method: "POST", headers: phoneOf(ME), body: form });
  await queue.kick(agent.id);
  assert.deepEqual(store.waitingSuggestions(agent.id).map((m) => m.question?.what), ["Compare plans", "Review copies"]);
  assert.equal(store.message(agent.id, card.id)?.ask, "unanswered");
  assert.equal((await call(ME, "POST", `/agents/${agent.id}/asks/${card.id}`, { allow: true })).status, 409);
  const [other] = store.waitingSuggestions(agent.id);
  assert.ok(queue.answer(agent.id, other.id, true));
  await queue.kick(agent.id);
  assert.equal(store.messages(agent.id).at(-1)?.body, "Compared.");
});

test("a scheduled brief sees the person's earlier decisions without rerunning a suggestion", async () => {
  let time = Date.now();
  const prompts: string[] = [];
  const { store, queue, call, say } = setup(async (turn) => {
    if (turn.prompt.text === "brief") {
      turn.scheduleJob({ title: "Brief", what: "Find open work.", every_minutes: 5 });
      return reply("Scheduled.");
    }
    prompts.push(turn.prompt.text);
    if (prompts.length === 1) turn.suggest({ title: "Draft the programme", why: "", what: "Draft it." });
    return reply("Morning.");
  }, () => time);
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  await say(ME, agent.id, "brief");
  await queue.kick(agent.id);
  time += 5 * 60_000;
  await queue.kick(agent.id);
  const [card] = store.waitingSuggestions(agent.id);
  await call(ME, "POST", `/agents/${agent.id}/asks/${card.id}`, { allow: false });
  time += 5 * 60_000;
  await queue.kick(agent.id);
  assert.match(prompts[1], /\(not now\) Draft the programme/);
  assert.doesNotMatch(prompts[1], /Draft it\./);
});

test("a correction just after publishing can replace one card by its original id", async () => {
  const { queue, store, call, say } = setup(async (turn) => {
    const first = turn.suggest({ title: "Find originals", why: "", what: "Look in Drive." });
    turn.suggest({ title: "Compare plans", why: "", what: "Compare prices." });
    turn.replied("Two options.", [turn.prompt.id]);
    await say(ME, agent.id, "Use Downloads instead.");
    const [later] = turn.followUps!.take();
    turn.seen([later.id]);
    assert.equal(turn.withdrawSuggestion!(first.match(/with id (\S+)/)![1]), "Withdrawn.");
    turn.suggest({ title: "Check Downloads", why: "", what: "Look in Downloads." });
    turn.replied("Updated.", [later.id]);
    return { sessionId: "session-1", contextTokens: 0, cost: 0, tokens: 0 };
  });
  const agent = (await call(ME, "POST", "/agents", { name: "Ruby", avatarId: "cog" })).json;
  await say(ME, agent.id, "find receipts");
  await queue.kick(agent.id);
  assert.deepEqual(store.waitingSuggestions(agent.id).map((m) => m.question?.what), ["Compare plans", "Check Downloads"]);
});

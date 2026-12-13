import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WebSocketServer, WebSocket } from "ws";
import { createApi } from "../src/api.ts";
import { createVoice } from "../src/voice.ts";
import { openStore } from "../src/store.ts";
import { createConnections } from "../src/connections.ts";
import { createQueue, type Turn } from "../src/runner.ts";
import { claude } from "../src/claude.ts";
import { codex } from "../src/codex.ts";
import type { Provider } from "../src/contract.ts";

async function setup(t: TestContext, provider: Provider = "claude") {
  const store = openStore(mkdtempSync(join(tmpdir(), "voice-test-")));
  const person = store.addPerson({ name: "Alex", provider, configDir: "/config" });
  const agent = store.createAgent(person, "Ruby", "mochi", provider);
  const second = store.addPerson({ name: "Sam", provider, configDir: "/sam" });
  const pair = (id: string) => store.pair(store.addPairing(id).code, "Phone", "phone")!.key;
  const mine = pair(person.id);
  const connections = createConnections(store, {});
  const work = Promise.withResolvers<Turn>();
  const finish = Promise.withResolvers<void>();
  const turns: string[] = [];
  const driver = (name: string) => async (turn: Turn) => {
    turns.push(name);
    turn.seen([turn.prompt.id]);
    work.resolve(turn);
    await finish.promise;
    turn.replied("The train leaves at noon.", [turn.prompt.id]);
    return { sessionId: "session", cost: 0, tokens: 0, contextTokens: 0 };
  };
  const queue = createQueue(store, { claude: { ...claude, runTurn: driver("claude") }, codex: { ...codex, runTurn: driver("codex") } }, connections);
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const peer = once(server, "connection").then(([socket]) => socket as WebSocket);
  const received: Record<string, string>[] = [];
  const result = Promise.withResolvers<void>();
  void peer.then((socket) => socket.on("message", (raw) => {
    const data = JSON.parse(raw.toString());
    received.push(data);
    if (data.delegation_id) result.resolve();
  }));
  t.after(() => {
    for (const client of server.clients) client.terminate();
    server.close();
    store.close();
  });
  const voice = createVoice(store, queue, async (key, id, config, offer) => {
    assert.equal(key, "voice-only");
    assert.equal(id, person.id);
    assert.equal(config.model, "gpt-live-1.1");
    assert.equal(config.delegation.type, "client");
    assert.equal(config.store, false);
    assert.equal(offer.dcid, 3);
    assert.doesNotMatch(JSON.stringify(config), /hidden|secret/);
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return { socket: new WebSocket(`ws://127.0.0.1:${address.port}`), id: "live_call", sdp: "answer" };
  });
  const app = createApi(store, queue, connections, "Mac", false, voice);
  const call = (key = mine, method = "POST", path = "", dcid = 3) => app.request(`/agents/${agent.id}/voice${path}`, {
    method, headers: { Authorization: "Bearer " + key, "content-type": "application/json" },
    body: method === "POST" ? JSON.stringify({ sdp: "v=0\r\n", dcid }) : undefined,
  });
  return { store, person, agent, other: pair(second.id), tablet: pair(person.id), call, peer, received, work, finish, turns, result, queue };
}

test("voice requires its own person's key, device, valid offer and one active call", async (t) => {
  const { store, person, agent, tablet, other, call, peer } = await setup(t);
  assert.equal((await call()).status, 409);
  assert.equal((await call(other)).status, 404);
  store.setApiKey(person.id, "voice", "voice-only");
  assert.equal(store.apiKey(person.id, "codex"), undefined);
  store.addMessage(agent.id, "agent", "hidden", "done", { interim: true });
  assert.equal((await call(undefined, "POST", "", -1)).status, 400);
  const first = call();
  assert.equal((await call(tablet)).status, 409);
  assert.deepEqual(await (await first).json(), { id: "live_call", sdp: "answer" });
  assert.equal((await call(tablet, "DELETE", "/live_call")).status, 404);
  const closed = once(await peer, "message");
  assert.equal((await call(undefined, "DELETE", "/live_call")).status, 200);
  assert.equal(JSON.parse((await closed)[0].toString()).type, "session.close");
});

for (const provider of ["codex", "claude"] as const) {
  test(`voice hands off once to ${provider}, even if a transcript arrives late, and speaks only that result`, { timeout: 5000 }, async (t) => {
    const { store, person, agent, call, peer, work, finish, turns, received, result } = await setup(t, provider);
    store.setApiKey(person.id, "voice", "voice-only");
    assert.equal((await call()).status, 201);
    const socket = await peer;
    socket.send(JSON.stringify({ type: "session.started" }));
    const delegate = { type: "session.delegation.created", delegation: { target: "client", id: "d1" }, offset_ms: 1100 };
    for (const event of [
      { type: "session.input_transcript.delta", delta: "Check ", event_id: "1", start_ms: 100, end_ms: 700 },
      delegate, delegate,
      { type: "session.input_transcript.delta", delta: "the train.", event_id: "2", start_ms: 700, end_ms: 1100 },
      { type: "session.input_transcript.delta", delta: "duplicate", event_id: "2" },
    ]) socket.send(JSON.stringify(event));
    const turn = await work.promise;
    assert.equal(turn.prompt.text, "Check the train.");
    store.addMessage(agent.id, "agent", "Unrelated reply", "done", { requestId: "another" });
    finish.resolve();
    await result.promise;
    assert.deepEqual(turns, [provider]);
    assert.deepEqual(received.filter((x) => x.delegation_id).map((x) => [x.delegation_id, x.content]), [["d1", "The train leaves at noon."]]);
    assert.equal((await call(undefined, "DELETE", "/live_call")).status, 200);
  });
}

test("hanging up leaves accepted work running in chat and sends no more audio updates", { timeout: 5000 }, async (t) => {
  const { store, person, agent, call, peer, work, finish, queue, received } = await setup(t);
  store.setApiKey(person.id, "voice", "voice-only");
  await call();
  const socket = await peer;
  socket.send(JSON.stringify({ type: "session.input_transcript.delta", delta: "Check the train." }));
  socket.send(JSON.stringify({ type: "session.delegation.created", delegation: { target: "client", id: "d" } }));
  const turn = await work.promise;
  await call(undefined, "DELETE", "/live_call");
  assert.equal(turn.stop.signal.aborted, false);
  finish.resolve();
  await queue.kick(agent.id);
  assert.equal(store.messages(agent.id).at(-1)?.body, "The train leaves at noon.");
  assert.equal(received.some((event) => event.delegation_id), false);
});

test("spoken answers leave a pending decision in chat for the caller", { timeout: 5000 }, async (t) => {
  const { store, person, agent, call, peer, turns, result, received } = await setup(t);
  store.setApiKey(person.id, "voice", "voice-only");
  const ask = store.addMessage(agent.id, "agent", "Send this?", "done", { ask: "waiting" });
  await call();
  const socket = await peer;
  socket.send(JSON.stringify({ type: "session.input_transcript.delta", delta: "Yes" }));
  socket.send(JSON.stringify({ type: "session.delegation.created", delegation: { target: "client", id: "d" } }));
  await result.promise;
  assert.match(received.at(-1)!.content, /Review it in chat/);
  assert.equal(store.message(agent.id, ask.id)?.ask, "waiting");
  assert.deepEqual(turns, []);
  await call(undefined, "DELETE", "/live_call");
});

test("a late transcript of the first task stays out of the next task", { timeout: 5000 }, async (t) => {
  const { store, person, agent, call, peer, finish, result, queue } = await setup(t);
  store.setApiKey(person.id, "voice", "voice-only");
  await call();
  const socket = await peer;
  const say = (delta: string, start_ms: number) => socket.send(JSON.stringify({ type: "session.input_transcript.delta", delta, start_ms, end_ms: start_ms + 500 }));
  const ask = (id: string, offset_ms: number) => socket.send(JSON.stringify({ type: "session.delegation.created", delegation: { target: "client", id }, offset_ms }));
  say("Check trains.", 0);
  ask("first", 500);
  finish.resolve();
  await result.promise;
  say("trains.", 0);
  say("Check buses.", 1600);
  ask("second", 2100);
  await once(socket, "message");
  await queue.kick(agent.id);
  assert.deepEqual(store.messages(agent.id).filter((m) => m.sender === "person").map((m) => m.body), ["Check trains.", "Check buses."]);
  await call(undefined, "DELETE", "/live_call");
});

for (const late of [false, true]) {
  test(`two quick voice tasks keep their own replies with ${late ? "late" : "immediate"} transcripts`, { timeout: 5000 }, async (t) => {
    const { store, person, agent, call, peer, finish, received, queue } = await setup(t);
    store.setApiKey(person.id, "voice", "voice-only");
    await call();
    const socket = await peer;
    const done = Promise.withResolvers<void>();
    socket.on("message", (raw) => {
      if (JSON.parse(raw.toString()).delegation_id === "second") done.resolve();
    });
    finish.resolve();
    for (const [id, delta, start_ms] of [["first", "Check trains.", 0], ["second", "Check buses.", 950]] as const) {
      const transcript = { type: "session.input_transcript.delta", delta, start_ms, end_ms: start_ms + 600 };
      const delegation = { type: "session.delegation.created", delegation: { target: "client", id }, offset_ms: start_ms + 600 };
      if (!late) socket.send(JSON.stringify(transcript));
      socket.send(JSON.stringify(delegation));
    }
    if (late) {
      socket.send(JSON.stringify({ type: "session.input_transcript.delta", delta: "Check trains.", start_ms: 0, end_ms: 600 }));
      socket.send(JSON.stringify({ type: "session.input_transcript.delta", delta: "Check buses.", start_ms: 950, end_ms: 1550 }));
    }
    await done.promise;
    await queue.kick(agent.id);
    assert.deepEqual(store.messages(agent.id).filter((m) => m.sender === "person").map((m) => m.body), ["Check trains.", "Check buses."]);
    assert.deepEqual(received.filter((e) => e.delegation_id).map((e) => e.delegation_id), ["first", "second"]);
    await call(undefined, "DELETE", "/live_call");
  });
}

test("a mid-sentence delegation stays open for the caller's correction and uses its revised id", { timeout: 6000 }, async (t) => {
  const { store, person, call, peer, work, turns, finish, received, result } = await setup(t);
  store.setApiKey(person.id, "voice", "voice-only");
  await call();
  const socket = await peer;
  const say = (delta: string, start_ms: number) => socket.send(JSON.stringify({ type: "session.input_transcript.delta", delta, start_ms, end_ms: start_ms + 600 }));
  const ask = (id: string, offset_ms: number) => socket.send(JSON.stringify({ type: "session.delegation.created", delegation: { target: "client", id }, offset_ms }));
  say("Book Friday,", 0);
  ask("original", 600);
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.deepEqual(turns, []);
  say(" actually Thursday.", 1150);
  ask("correction", 1750);
  const turn = await work.promise;
  assert.equal(turn.prompt.text, "Book Friday, actually Thursday.");
  assert.equal(turn.followUps, undefined);
  finish.resolve();
  await result.promise;
  assert.equal(received.at(-1)!.delegation_id, "correction");
  assert.equal(turns.length, 1);
  await call(undefined, "DELETE", "/live_call");
});

for (const complete of [true, false]) {
  test(`immediate hang-up leaves ${complete ? "the request running" : "a retry notice for incomplete words"} in chat`, { timeout: 3000 }, async (t) => {
    const { store, person, agent, call, peer, finish, queue, turns } = await setup(t);
    store.setApiKey(person.id, "voice", "voice-only");
    await call();
    const socket = await peer;
    finish.resolve();
    socket.send(JSON.stringify({ type: "session.input_transcript.delta", delta: complete ? "Check the train." : "Check", start_ms: 0, end_ms: complete ? 1200 : 100 }));
    socket.send(JSON.stringify({ type: "session.delegation.created", delegation: { target: "client", id: "d" }, offset_ms: 1200 }));
    socket.send(JSON.stringify({ type: "session.closed" }));
    await once(socket, "close");
    await queue.kick(agent.id);
    const last = store.messages(agent.id).at(-1)!;
    assert.equal(turns.length, Number(complete));
    if (complete) assert.equal(last.body, "The train leaves at noon.");
    else assert.match(last.body, /Please ask again/);
  });
}

test("revoking an idle caller's device closes the live session", { timeout: 5000 }, async (t) => {
  const { store, person, call, peer } = await setup(t);
  store.setApiKey(person.id, "voice", "voice-only");
  await call();
  const socket = await peer;
  for (const device of store.devices()) if (device.person_id === person.id) store.removeDevice(device.id);
  const [event] = await once(socket, "message");
  assert.equal(JSON.parse(event.toString()).type, "session.close");
});

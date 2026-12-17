import { test } from "node:test";
import assert from "node:assert/strict";
import { addToTurns, callTime, readVoiceEvent, VoiceCall, voiceLabel, type VoiceMedia } from "../voice.ts";

type Asked = { path: string; method?: string; body?: unknown };

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup({ answer = () => Promise.resolve({ id: "call-1", sdp: "answer" }) as Promise<unknown>, microphone = () => Promise.resolve(true), micBusy = () => null as string | null } = {}) {
  const asked: Asked[] = [];
  const sent: string[] = [];
  const accepted: string[] = [];
  const muted: boolean[] = [];
  let closed = 0;
  let opened = 0;
  let signal: AbortSignal | null = null;
  let onMessage: (data: string) => void = () => {};
  let onLost: () => void = () => {};
  let channelOpen = true;
  const media: VoiceMedia = {
    openMicrophone: (given) => (opened++, (signal = given), microphone()),
    connect: async (options) => {
      assert.equal(options.channelId, 4);
      onMessage = options.onMessage;
      onLost = options.onLost;
      return { offer: "offer", accept: async (sdp) => void accepted.push(sdp), send: (data) => channelOpen && (sent.push(data), true) };
    },
    setMuted: (value) => void muted.push(value),
    close: () => void closed++,
  };
  const store = new Map<string, string>();
  const call = new VoiceCall({
    request: async <T,>(path: string, init: { method?: string; body?: unknown } = {}) => {
      asked.push({ path, ...init });
      return (init.method === "DELETE" ? { ok: true } : await answer()) as T;
    },
    media,
    storage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => void store.set(key, value) },
    micBusy,
  });
  return {
    call,
    asked,
    sent,
    accepted,
    muted,
    closed: () => closed,
    opened: () => opened,
    signal: () => signal,
    event: (event: object) => onMessage(JSON.stringify(event)),
    lose: () => onLost(),
    closeChannel: () => void (channelOpen = false),
  };
}

test("a call sends the offer and channel, goes live on session.started, and ends after session.closed", async () => {
  const fake = setup();
  await fake.call.start("mochi");
  assert.deepEqual(fake.asked, [{ path: "/agents/mochi/voice", method: "POST", body: { sdp: "offer", dcid: 4 } }]);
  assert.deepEqual(fake.accepted, ["answer"]);
  assert.equal(fake.call.getSnapshot().status, "connecting");

  fake.event({ type: "session.started" });
  assert.equal(fake.call.getSnapshot().status, "listening");
  assert.ok(fake.call.getSnapshot().startedAt);

  fake.event({ type: "session.input_transcript.delta", delta: "What's on ", start_ms: 0, end_ms: 10 });
  fake.event({ type: "session.input_transcript.delta", delta: "today?", start_ms: 10, end_ms: 20 });
  fake.event({ type: "session.output_transcript.delta", delta: "Two meetings.", start_ms: 0, end_ms: 10 });
  assert.equal(fake.call.getSnapshot().status, "speaking");
  assert.deepEqual(fake.call.getSnapshot().turns, [
    { speaker: "person", text: "What's on today?" },
    { speaker: "agent", text: "Two meetings." },
  ]);

  fake.call.end();
  assert.deepEqual(fake.sent, ['{"type":"session.close"}']);
  assert.equal(fake.call.getSnapshot().status, "ending");
  assert.equal(fake.muted.at(-1), true);
  assert.equal(fake.closed(), 0);

  fake.event({ type: "session.closed" });
  assert.equal(fake.call.getSnapshot().status, "idle");
  assert.equal(fake.call.getSnapshot().agentId, null);
  assert.equal(fake.call.getSnapshot().error, null);
  assert.equal(fake.closed(), 1);
  assert.deepEqual(fake.asked.at(-1), { path: "/agents/mochi/voice/call-1", method: "DELETE" });
});

test("only one call runs at a time", async () => {
  const fake = setup();
  const first = fake.call.start("mochi");
  await fake.call.start("tofu");
  await first;
  assert.equal(fake.opened(), 1);
  assert.equal(fake.asked.length, 1);
  assert.equal(fake.call.getSnapshot().agentId, "mochi");
});

test("hanging up while the server makes the call drops it there once it answers", async () => {
  let answer: (value: unknown) => void = () => {};
  const fake = setup({ answer: () => new Promise((resolve) => (answer = resolve)) });
  const starting = fake.call.start("mochi");
  await settle();
  fake.call.end();
  assert.equal(fake.call.getSnapshot().status, "idle");
  assert.equal(fake.closed(), 1);
  answer({ id: "call-9", sdp: "late" });
  await starting;
  assert.deepEqual(fake.accepted, []);
  assert.deepEqual(fake.asked.at(-1), { path: "/agents/mochi/voice/call-9", method: "DELETE" });
});

test("a refused microphone or one in use by dictation never makes a call", async () => {
  const refused = setup({ microphone: () => Promise.reject(new Error("Allow the microphone.")) });
  await refused.call.start("mochi");
  assert.equal(refused.call.getSnapshot().status, "idle");
  assert.equal(refused.call.getSnapshot().error, "Allow the microphone.");
  assert.equal(refused.call.getSnapshot().errorNonce, 1);
  assert.deepEqual(refused.asked, []);

  const busy = setup({ micBusy: () => "Stop dictating to make a call." });
  await busy.call.start("mochi");
  assert.equal(busy.opened(), 0);
  assert.equal(busy.call.getSnapshot().error, "Stop dictating to make a call.");
});

test("a server refusal ends the call with its words, and the server is not asked to drop a call it never made", async () => {
  const fake = setup({ answer: () => Promise.reject(new Error("Voice isn't set up on this computer.")) });
  await fake.call.start("mochi");
  assert.equal(fake.call.getSnapshot().status, "idle");
  assert.equal(fake.call.getSnapshot().error, "Voice isn't set up on this computer.");
  assert.equal(fake.closed(), 1);
  assert.equal(fake.asked.length, 1);
});

test("a dropped leg ends the call and tells the person", async () => {
  const fake = setup();
  await fake.call.start("mochi");
  fake.event({ type: "session.started" });
  fake.lose();
  assert.equal(fake.call.getSnapshot().status, "idle");
  assert.equal(fake.call.getSnapshot().error, "The call dropped.");
  assert.deepEqual(fake.asked.at(-1), { path: "/agents/mochi/voice/call-1", method: "DELETE" });
  fake.event({ type: "session.started" });
  assert.equal(fake.call.getSnapshot().status, "idle");
});

test("a dropped call is called again only when the person asks, and leaving its chat lets it go", async () => {
  const fake = setup();
  await fake.call.start("mochi");
  fake.event({ type: "session.started" });
  fake.lose();
  await settle();
  assert.equal(fake.call.getSnapshot().redial, "mochi");
  assert.equal(fake.opened(), 1);
  assert.equal(fake.asked.filter((asked) => asked.method === "POST").length, 1);

  await fake.call.redial();
  assert.equal(fake.opened(), 2);
  assert.deepEqual(fake.asked.at(-1), { path: "/agents/mochi/voice", method: "POST", body: { sdp: "offer", dcid: 4 } });
  assert.equal(fake.call.getSnapshot().redial, null);
  assert.equal(fake.call.getSnapshot().status, "connecting");

  fake.event({ type: "session.started" });
  fake.lose();
  fake.call.endWith("tofu");
  assert.equal(fake.call.getSnapshot().redial, "mochi");
  fake.call.endWith("mochi");
  assert.equal(fake.call.getSnapshot().redial, null);
  await fake.call.redial();
  assert.equal(fake.opened(), 2);
});

test("a call that never connects offers no redial", async () => {
  const fake = setup();
  await fake.call.start("mochi");
  fake.lose();
  assert.equal(fake.call.getSnapshot().error, "Couldn't connect the call.");
  assert.equal(fake.call.getSnapshot().redial, null);
});

test("a microphone that never opens gives up in time, and makes no call when it opens late", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let open: (value: boolean) => void = () => {};
  const fake = setup({ microphone: () => new Promise<boolean>((resolve) => (open = resolve)) });
  const starting = fake.call.start("mochi");
  t.mock.timers.tick(15_000);
  assert.equal(fake.call.getSnapshot().status, "idle");
  assert.equal(fake.call.getSnapshot().error, "The call took too long to connect. Try again.");
  assert.equal(fake.signal()?.aborted, true);
  assert.equal(fake.closed(), 1);
  open(false);
  await starting;
  assert.deepEqual(fake.asked, []);
});

test("hanging up with the channel closed tears down at once", async () => {
  const fake = setup();
  await fake.call.start("mochi");
  fake.event({ type: "session.started" });
  fake.closeChannel();
  fake.call.end();
  assert.equal(fake.call.getSnapshot().status, "idle");
  assert.equal(fake.closed(), 1);
});

test("a close that is never answered, and a call that never starts, both give up in time", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const fake = setup();
  await fake.call.start("mochi");
  fake.event({ type: "session.started" });
  fake.call.end();
  t.mock.timers.tick(5_000);
  assert.equal(fake.call.getSnapshot().status, "idle");
  assert.equal(fake.call.getSnapshot().error, null);

  await fake.call.start("mochi");
  t.mock.timers.tick(15_000);
  assert.equal(fake.call.getSnapshot().status, "idle");
  assert.equal(fake.call.getSnapshot().error, "The call took too long to connect. Try again.");
});

test("the agent stops speaking a moment after its last words", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const fake = setup();
  await fake.call.start("mochi");
  fake.event({ type: "session.started" });
  fake.event({ type: "session.output_transcript.delta", delta: "Hi.", start_ms: 0, end_ms: 1 });
  assert.equal(fake.call.getSnapshot().status, "speaking");
  t.mock.timers.tick(1_200);
  assert.equal(fake.call.getSnapshot().status, "listening");
});

test("a provider error before the call is live ends it; during the call it is told and the call goes on", async () => {
  const early = setup();
  await early.call.start("mochi");
  early.event({ type: "error", error: { message: "Over quota." } });
  assert.equal(early.call.getSnapshot().status, "idle");
  assert.equal(early.call.getSnapshot().error, "Over quota.");

  const live = setup();
  await live.call.start("mochi");
  live.event({ type: "session.started" });
  live.event({ type: "error", error: {} });
  assert.equal(live.call.getSnapshot().status, "listening");
  assert.equal(live.call.getSnapshot().error, "The voice call reported a problem.");
  assert.equal(live.call.getSnapshot().errorNonce, 1);
});

test("mute reaches the microphone while a call is on, and only the call's own agent's chat hangs it up", async () => {
  const fake = setup();
  await fake.call.start("mochi");
  fake.event({ type: "session.started" });
  fake.call.setMuted(true);
  assert.equal(fake.call.getSnapshot().muted, true);
  assert.equal(fake.muted.at(-1), true);
  assert.equal(voiceLabel(fake.call.getSnapshot()), "Muted");
  fake.call.endWith("tofu");
  assert.equal(fake.call.getSnapshot().status, "listening");
  fake.call.endWith("mochi");
  assert.equal(fake.call.getSnapshot().status, "ending");
});

test("the notice shows until the person goes ahead once", () => {
  const { call } = setup();
  assert.equal(call.needsNotice(), true);
  call.acceptNotice();
  assert.equal(call.needsNotice(), false);
});

test("transcript pieces join their speaker's turn, and only the latest turns are kept", () => {
  let turns = addToTurns([], "agent", " ");
  assert.deepEqual(turns, []);
  turns = addToTurns(turns, "person", " Hello");
  turns = addToTurns(turns, "person", " there");
  assert.deepEqual(turns, [{ speaker: "person", text: "Hello there" }]);
  for (let i = 0; i < 10; i++) turns = addToTurns(turns, i % 2 ? "person" : "agent", `${i}`);
  assert.equal(turns.length, 6);
  assert.deepEqual(turns.at(-1), { speaker: "person", text: "9" });
});

test("events are read by their type, and anything else is ignored", () => {
  assert.deepEqual(readVoiceEvent('{"type":"session.started"}'), { type: "session.started" });
  assert.deepEqual(readVoiceEvent('{"type":"session.output_transcript.delta","delta":"Hi"}'), { type: "transcript", speaker: "agent", delta: "Hi" });
  assert.deepEqual(readVoiceEvent('{"type":"error","error":{"message":" "}}'), { type: "error", message: "The voice call reported a problem." });
  assert.equal(readVoiceEvent('{"type":"session.input_transcript.delta"}'), null);
  assert.equal(readVoiceEvent('{"type":"response.done"}'), null);
  assert.equal(readVoiceEvent("not json"), null);
});

test("call time and labels", () => {
  assert.equal(callTime(42_900), "0:42");
  assert.equal(callTime(3_725_000), "1:02:05");
  assert.equal(voiceLabel({ status: "connecting", muted: false }), "Connecting");
  assert.equal(voiceLabel({ status: "speaking", muted: true }), "Speaking");
  assert.equal(voiceLabel({ status: "idle", muted: false }), "");
});

test("voice setup allows time to unlock a saved key while the computer answers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const answer = Promise.withResolvers<unknown>();
  const fake = setup({ answer: () => answer.promise });
  const starting = fake.call.start("mochi");
  await settle();
  t.mock.timers.tick(32_000);
  assert.equal(fake.call.getSnapshot().status, "connecting");
  answer.resolve({ id: "call", sdp: "unlocked" });
  await starting;
  assert.deepEqual(fake.accepted, ["unlocked"]);
  fake.call.end();
});

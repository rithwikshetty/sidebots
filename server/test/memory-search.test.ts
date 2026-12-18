import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApi } from "../src/api.ts";
import { createConnections } from "../src/connections.ts";
import { CONTRACT_HEADER, CONTRACT_VERSION } from "../src/contract.ts";
import { createQueue, runtimeInstructions, toolsFor, type Drivers, type Turn } from "../src/runner.ts";
import { openStore } from "../src/store.ts";

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), "sidebots-mem-test-"));
  const store = openStore(dir);
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: join(dir, ".claude") });
  const other = store.addPerson({ name: "Sam", provider: "claude", configDir: join(dir, ".claude-sam") });
  const { code } = store.addPairing(person.id);
  const { key } = store.pair(code, "Test Mac", "desktop")!;
  const auth = { Authorization: `Bearer ${key}`, [CONTRACT_HEADER]: String(CONTRACT_VERSION) };
  const connections = createConnections(store, {});
  const noopDriver = {
    runTurn: async (turn: Turn) => {
      turn.replied("ok", [turn.prompt.id]);
      return { sessionId: "s1", contextTokens: 10, cost: 0, tokens: 10 };
    },
    failure: (w: string) => w,
    forget: () => {},
    models: async () => [],
    limits: async () => null,
  };
  const queue = createQueue(store, { claude: noopDriver, codex: noopDriver }, connections);
  const api = createApi(store, queue, connections, "Test Mac", false);
  return {
    dir,
    store,
    person,
    other,
    auth,
    api,
    queue,
    connections,
    cleanup: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("FTS5 search ranks prefix and multi-word matches, falls back for substrings/punctuation, and isolates per person", () => {
  const { store, person, other, cleanup } = makeEnv();
  try {
    const ruby = store.createAgent(person, "Ruby", "cog", "claude");
    const samAgent = store.createAgent(other, "SamBot", "cog", "claude");
    store.addMessage(ruby.id, "person", "Let's review the Melbourne 190 visa grant timeline and Brunswick rental", "done");
    store.addMessage(ruby.id, "agent", "Rent budget is $2,400/month in Brunswick or Fitzroy.", "done");
    store.addMessage(samAgent.id, "person", "Secret Melbourne visa details for Sam", "done");

    // Prefix + multi-word FTS5 search finds Alex's message and never Sam's.
    const hits = store.searchMessages(person.id, "melb visa");
    assert.equal(hits.length, 1);
    assert.match(hits[0].body, /Melbourne 190 visa/);

    // Special FTS characters and quotes never crash SQLite FTS5.
    const special = store.searchMessages(person.id, '2,400 "unclosed OR NOT');
    assert.ok(Array.isArray(special));

    // Mid-word substring falls back to LIKE cleanly.
    const sub = store.searchMessages(person.id, "bourne");
    assert.equal(sub.length, 1);
    assert.match(sub[0].body, /Melbourne/);

    // Punctuation-only query falls back to LIKE cleanly.
    const punct = store.searchMessages(person.id, "$2,400");
    assert.equal(punct.length, 1);
  } finally {
    cleanup();
  }
});

test("commitments, structured facts, pinning, and /search/all work end-to-end via HTTP API and agent tools", async () => {
  const { store, person, other, auth, api, connections, cleanup } = makeEnv();
  try {
    const ruby = store.createAgent(person, "Ruby", "cog", "claude");
    const m1 = store.addMessage(ruby.id, "agent", "Passport renewal checklist for Melbourne move", "done");
    const m2 = store.addMessage(ruby.id, "agent", "Regular reply", "done");

    // Pin and unpin via HTTP API
    const pinRes = await api.request(`/agents/${ruby.id}/messages/${m1.id}/pin`, { method: "POST", headers: auth });
    assert.equal(pinRes.status, 200);
    assert.equal((await pinRes.json()).pinned, true);

    const pinnedList = await (await api.request(`/agents/${ruby.id}/pinned`, { headers: auth })).json();
    assert.equal(pinnedList.length, 1);
    assert.equal(pinnedList[0].id, m1.id);

    const unpinRes = await api.request(`/agents/${ruby.id}/messages/${m1.id}/pin`, { method: "DELETE", headers: auth });
    assert.equal(unpinRes.status, 200);
    assert.equal((await unpinRes.json()).pinned, false);
    assert.equal((await (await api.request(`/agents/${ruby.id}/pinned`, { headers: auth })).json()).length, 0);
    assert.equal(m2.pinned, false);

    // Commitments CRUD via HTTP API
    const duePast = Date.now() - 3600_000;
    const createC = await api.request("/commitments", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Send lease deposit", owner: "me", counterparty: "Landlord", due_at: duePast, agent_id: ruby.id }),
    });
    assert.equal(createC.status, 201);
    const createdC = await createC.json();
    assert.equal(createdC.title, "Send lease deposit");
    assert.equal(createdC.status, "open");

    const snoozeUntil = Date.now() + 86_400_000;
    const patchC = await api.request(`/commitments/${createdC.id}`, {
      method: "PATCH",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "snoozed", snoozed_until: snoozeUntil }),
    });
    assert.equal(patchC.status, 200);
    assert.equal((await patchC.json()).status, "snoozed");

    const edited = await api.request(`/commitments/${createdC.id}`, {
      method: "PATCH", headers: auth, body: JSON.stringify({ notes: "Updated", snoozed_until: null }),
    });
    assert.equal((await edited.json()).snoozed_until, snoozeUntil);

    await api.request(`/commitments/${createdC.id}`, {
      method: "PATCH",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "open" }),
    });

    // Structured Facts CRUD + upsert by (category, lower(key))
    const createF = await api.request("/facts", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ category: "preference", key: "Coffee", value: "Oat flat white" }),
    });
    assert.equal(createF.status, 201);
    const f1 = await createF.json();

    const upsertF = await api.request("/facts", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ category: "preference", key: "coffee", value: "Long black" }),
    });
    assert.equal(upsertF.status, 201);
    const f2 = await upsertF.json();
    assert.equal(f2.id, f1.id);
    assert.equal(f2.value, "Long black");

    // Other person's facts/commitments are isolated
    store.setFact(other.id, { category: "preference", key: "Coffee", value: "Latte" });
    const myFacts = await (await api.request("/facts", { headers: auth })).json();
    assert.equal(myFacts.length, 1);

    // Unified /search/all finds messages + facts + commitments
    store.setFact(person.id, { category: "project", key: "Melbourne", value: "Moving in 2027" });
    const allRes = await (await api.request("/search/all?text=Melbourne", { headers: auth })).json();
    assert.equal(allRes.messages.length, 1);
    assert.equal(allRes.facts.length, 1);

    // runtimeInstructions includes saved facts and open commitments
    const instr = runtimeInstructions(ruby, person, connections.list(person.id), {
      facts: store.facts(person.id),
      commitments: store.commitments(person.id),
      now: Date.now(),
    });
    assert.match(instr, /Key facts about Alex:/);
    assert.match(instr, /\[preference\] coffee: Long black/);
    assert.match(instr, /Open commitments & follow-ups:/);
    assert.match(instr, /Send lease deposit.*overdue/);

    // Deleting an agent preserves commitments & facts with null agent references
    store.deleteAgent(ruby);
    assert.equal(store.commitment(person.id, createdC.id)?.agent_id, null);
    assert.equal(store.facts(person.id).length, 2);

    // Delete commitment and fact
    assert.equal((await api.request(`/commitments/${createdC.id}`, { method: "DELETE", headers: auth })).status, 200);
    assert.equal((await api.request(`/facts/${f1.id}`, { method: "DELETE", headers: auth })).status, 200);
  } finally {
    cleanup();
  }
});

test("agent tools track/update commitments, remember/forget facts, and block private secrets", async () => {
  const { store, person, connections, cleanup } = makeEnv();
  try {
    const ruby = store.createAgent(person, "Ruby", "cog", "claude");
    const privateValue = "test-private-key";
    store.setApiKey(person.id, "claude", privateValue);
    const toolOutputs: string[] = [];
    const driver = {
      runTurn: async (turn: Turn) => {
        const tools = Object.fromEntries(toolsFor(turn).map((t) => [t.name, t]));
        toolOutputs.push(await tools.track_commitment.run({ title: "Chase accountant", owner: "other", counterparty: "Priya", due_at: "2026-12-25" }));
        toolOutputs.push(await tools.list_commitments.run({}));
        const id = store.commitments(person.id)[0].id;
        toolOutputs.push(await tools.update_commitment.run({ id, status: "done" }));
        toolOutputs.push(await tools.remember_fact.run({ category: "person", key: "Accountant", value: "Priya" }));
        toolOutputs.push(await tools.list_facts.run({ category: "person" }));
        toolOutputs.push(await tools.forget_fact.run({ id_or_key: "Accountant" }));
        toolOutputs.push(await tools.remember_fact.run({ category: "person", key: "Key", value: privateValue }));
        toolOutputs.push(await tools.track_commitment.run({ title: "Keep " + privateValue }));
        toolOutputs.push(await tools.update_commitment.run({ id, notes: privateValue }));
        turn.replied("All tracked", [turn.prompt.id]);
        return { sessionId: "s1", contextTokens: 10, cost: 0, tokens: 10 };
      },
      failure: (w: string) => w,
      forget: () => {},
      models: async () => [],
      limits: async () => null,
    };
    const queue = createQueue(store, { claude: driver, codex: driver }, connections);
    store.addMessage(ruby.id, "person", "Track this", "queued");
    await queue.kick(ruby.id);
    assert.match(toolOutputs[0], /Tracked commitment/);
    assert.match(toolOutputs[1], /Chase accountant.*waiting on Priya/);
    assert.match(toolOutputs[2], /done/);
    assert.match(toolOutputs[3], /Remembered \[person\] Accountant: Priya/);
    assert.match(toolOutputs[4], /Accountant: Priya/);
    assert.match(toolOutputs[5], /Forgot that fact/);
    assert.equal(toolOutputs.length, 9);
    for (const answer of toolOutputs.slice(6)) assert.match(answer, /Keep private values out/);
    assert.doesNotMatch(JSON.stringify([store.facts(person.id), store.commitments(person.id)]), /test-private-key/);
  } finally {
    cleanup();
  }
});

test("either participant can pin a shared file, and search finds its name only for its owner", () => {
  const { store, person, other, cleanup } = makeEnv();
  try {
    const ruby = store.createAgent(person, "Ruby", "cog", "claude");
    const alex = store.createAgent(person, "Alex", "cog", "claude");
    const sam = store.createAgent(other, "Sam", "cog", "claude");
    const sent = store.addMessage(ruby.id, "agent", "", "done", { peerId: alex.id, files: [{ name: "Water-bill.pdf", bytes: new Uint8Array([1]) }] });
    assert.equal(store.pinMessage(sam.id, sent.id, true), undefined);
    assert.equal(store.pinMessage(alex.id, sent.id, true)?.pinned, true);
    assert.equal(store.pinnedMessages(ruby.id)[0].id, sent.id);
    assert.equal(store.searchAll(person.id, "water bill").messages[0].body.trim(), "Water-bill.pdf");
    assert.deepEqual(store.searchMessages(other.id, "water"), []);
    store.deleteAgent(alex);
    assert.deepEqual(store.searchMessages(person.id, "water"), []);
  } finally {
    cleanup();
  }
});

test("editing and deleting a fact cannot overwrite or erase another fact with a matching label", async () => {
  const { store, person, auth, api, cleanup } = makeEnv();
  try {
    const a = store.setFact(person.id, { key: "Coffee", value: "Black" });
    const b = store.setFact(person.id, { key: "Tea", value: "Green" });
    const edit = await api.request("/facts/" + a.id, { headers: auth, method: "PATCH", body: JSON.stringify({ key: "tea" }) });
    assert.equal(edit.status, 409);
    assert.equal((await api.request("/facts/Tea", { headers: auth, method: "DELETE" })).status, 404);
    assert.deepEqual(store.facts(person.id).map(f => f.id), [a.id, b.id]);
    const c = store.addCommitment(person.id, { title: "Pay rent" });
    for (const body of [{ status: "snoozed" }, { status: "snoozed", snoozed_until: -1 }, { due_at: 1e27 }]) {
      assert.equal((await api.request("/commitments/" + c.id, { headers: auth, method: "PATCH", body: JSON.stringify(body) })).status, 400);
    }
    assert.equal(store.commitment(person.id, c.id)?.status, "open");
  } finally {
    cleanup();
  }
});

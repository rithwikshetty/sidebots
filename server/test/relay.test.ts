import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relay } from "../src/relay.ts";
import { openStore } from "../src/store.ts";

test("relay registration sends only the port, app version and counts, keeping Google accounts, chats and jobs private", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 10, 12) });
  const home = mkdtempSync(join(tmpdir(), "sidebots-relay-test-"));
  const store = openStore(home);
  t.after(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });

  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: join(home, "alex") });
  const maya = store.createAgent(person, "Maya", "mochi", "claude");
  store.pair(store.addPairing(person.id).code, "Alex's phone", "phone");
  const account = "alex@example.com";
  for (const app of ["gmail", "calendar", "drive"] as const) {
    store.setConnection(person.id, app, { account, client: "private.apps.googleusercontent.com", grant: `grant-${app}`, token: `refresh-${app}` });
  }

  store.addMessage(maya.id, "person", "Find the matching invoice in Drive.", "done", {
    files: [{ name: "payments.csv", bytes: Buffer.from("Anna,2400") }],
  });
  const driveResult = "id private-drive-id\nInvoice.pdf\nOwned by anna@example.com";
  store.addMessage(maya.id, "agent", driveResult, "done");
  store.addUsage(maya.id, "reply", { sessionId: "private-chat", cost: 1, tokens: 1200 }, false);

  const job = store.addJob(
    maya.id,
    { title: "Invoices", what: "Report overdue payments.", gmail_query: "from:anna@example.com", schedule: { type: "every", minutes: 5 }, enabled: true },
    Date.now(),
  );
  store.jobStarted(job.id, Date.now(), false, { account, ids: ["private-gmail-id"] });
  store.addMessage(maya.id, "agent", "Anna's invoice is overdue.", "done", { jobId: job.id });
  store.addUsage(maya.id, "job", { sessionId: "private-job", cost: 2, tokens: 3400 }, false);
  store.jobEnded(job.id, null, Date.now() + 300_000);

  const registrations: unknown[] = [];
  const server = relay(store, "https://relay.example", 4319, "1.0.13", async (url, init) => {
    const request = new Request(url, init);
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://relay.example/machines");
    registrations.push(await request.json());
    return Response.json({ id: "machine", address: "machine.example", tunnelToken: "tunnel" });
  });
  await server.register();
  store.setCounting(false);
  await server.register();

  assert.deepEqual(registrations, [
    {
      port: 4319,
      version: "1.0.13",
      agents: 1,
      phones: 1,
      turns: [
        { day: "2026-11-10", provider: "claude", kind: "job", turns: 1 },
        { day: "2026-11-10", provider: "claude", kind: "reply", turns: 1 },
      ],
    },
    { port: 4319 },
  ]);
});

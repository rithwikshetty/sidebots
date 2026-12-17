import { test } from "node:test";
import assert from "node:assert/strict";
import type { Diagnostics } from "../../server/src/contract.ts";
import { checkDiagnostics } from "../diagnostics.ts";

const snapshot: Diagnostics = {
  at: 65_000, uptime: 3600, memory: 1024, database: 8192, reclaimable: 4096, available: 1024 ** 3, canCompact: true,
  active: [], failures: [],
};

test("Stop targets the selected run and uses the computer's new snapshot", async () => {
  const run = { id: "job/1", agent: "Ada", provider: "codex", kind: "Job", started: 1000, waiting: true, stopping: false } as const;
  const calls: string[] = [];
  const request = async <T>(path: string, init?: { method?: string }) => {
    calls.push(`${init?.method ?? "GET"} ${path}`);
    return (init ? snapshot : { ...snapshot, active: [run, { ...run, id: "2", stopping: true }] }) as T;
  };
  const { active } = await checkDiagnostics(request);
  assert.match(active[0].detail, /Waiting · 1m 4s/);
  assert.ok(active[0].stop);
  assert.equal(active[1].stop, null);
  assert.deepEqual((await checkDiagnostics(request, active[0].stop)).active, []);
  assert.deepEqual(calls, ["GET /diagnostics", "POST /diagnostics/stop/job%2F1"]);
});

test("Compact needs permission and free database pages, and updates storage after compacting", async () => {
  for (const change of [{ canCompact: false }, { reclaimable: 0 }]) {
    assert.equal((await checkDiagnostics(async <T>() => ({ ...snapshot, ...change }) as T)).compact, null);
  }
  const { compact } = await checkDiagnostics(async <T>() => snapshot as T);
  assert.ok(compact);
  const updated = await checkDiagnostics(async <T>(path: string, init?: { method?: string }) => {
    assert.equal(path, "/diagnostics/compact");
    assert.equal(init?.method, "POST");
    return { ...snapshot, reclaimable: 0, database: 4096 } as T;
  }, compact);
  assert.equal(updated.compact, null);
  assert.equal(updated.facts["Database size"], "4 KB");
  assert.equal(updated.facts["Free disk space"], "1.0 GB");
});

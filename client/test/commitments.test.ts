import assert from "node:assert/strict";
import { test } from "node:test";
import type { Commitment, Fact } from "../../server/src/contract.ts";
import { activeCommitmentCount, dueLabel, followUpPrompt, groupCommitments, groupFacts, overdueCommitmentCount, snoozeOptions } from "../commitments.ts";

const NOW = new Date(2026, 11, 18, 10, 0, 0).getTime();

function item(id: string, extra: Partial<Commitment> = {}): Commitment {
  return {
    id,
    person_id: "p1",
    agent_id: "a1",
    title: `Task ${id}`,
    owner: "me",
    counterparty: null,
    due_at: null,
    status: "open",
    snoozed_until: null,
    notes: null,
    source_message_id: null,
    created_at: NOW - 1000,
    updated_at: NOW - 1000,
    ...extra,
  };
}

test("groupCommitments sorts into Overdue, Waiting on others, Open, Snoozed and hides Completed by default", () => {
  const list: Commitment[] = [
    item("done", { status: "done" }),
    item("snoozed", { status: "snoozed", snoozed_until: NOW + 3600_000 }),
    item("woken", { status: "snoozed", snoozed_until: NOW - 1000, due_at: NOW - 7200_000 }),
    item("waiting", { owner: "other", counterparty: "Priya", due_at: NOW + 86400_000 }),
    item("open", { due_at: NOW + 3600_000 }),
  ];
  const groups = groupCommitments(list, NOW);
  assert.deepEqual(
    groups.map((g) => [g.id, g.items.map((i) => i.id)]),
    [
      ["overdue", ["woken"]],
      ["waiting", ["waiting"]],
      ["upcoming", ["open"]],
      ["snoozed", ["snoozed"]],
    ],
  );
  assert.equal(activeCommitmentCount(list, NOW), 3);
  assert.equal(overdueCommitmentCount(list, NOW), 1);
  assert.equal(groupCommitments(list, NOW, true).at(-1)?.id, "done");
});

test("snoozeOptions, dueLabel, followUpPrompt, and groupFacts produce clear labels", () => {
  const opts = snoozeOptions(NOW);
  assert.equal(opts.length, 3);
  assert.ok(opts.every((o) => o.at > NOW));
  assert.match(dueLabel(NOW - 2 * 3600_000, NOW) ?? "", /Overdue 2h/);
  assert.match(dueLabel(NOW + 2 * 3600_000, NOW) ?? "", /Today/);
  assert.match(followUpPrompt(item("1", { owner: "other", counterparty: "Priya", title: "Tax docs" })), /follow up with Priya.*Tax docs/);
  const facts: Fact[] = [
    { id: "1", person_id: "p1", category: "person", key: "Partner", value: "Neha", source_agent_id: null, updated_at: NOW },
    { id: "2", person_id: "p1", category: "preference", key: "Coffee", value: "Oat flat white", source_agent_id: null, updated_at: NOW },
  ];
  assert.deepEqual(groupFacts(facts).map((g) => g.category), ["preference", "person"]);
});

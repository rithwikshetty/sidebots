import { test } from "node:test";
import assert from "node:assert/strict";
import type { Message } from "../../server/src/contract.ts";
import { missingJobId } from "../jobs.ts";
import { preview } from "../messages.ts";

const message = (body: string, attachments: string[] = []): Message => ({
  id: "m-1",
  agent_id: "a-1",
  sender: "agent",
  body,
  attachments,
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
});

test("a message reads as its text on one line, or as what was sent with it, or as done when it has neither", () => {
  assert.equal(preview(message("**Booked** the flights.\n\nSee you there.")), "Booked the flights. See you there.");
  assert.equal(preview(message("", ["attachments/1-a.png"])), "Attachment");
  assert.equal(preview(message("", ["attachments/1-a.png", "attachments/2-b.pdf"])), "2 attachments");
  assert.equal(preview(message("")), "Done");
});

test("job links fetch missing schedules and skip replies to work the person started", () => {
  const brief = { ...message("Morning brief"), job_id: "brief" };
  const work = { ...message("Booked"), job_id: "offer", reply_to: "offer" };
  assert.equal(missingJobId("a-1", [brief, work], undefined), "brief");
  assert.equal(missingJobId("a-1", [work], undefined), undefined);
  assert.equal(missingJobId("a-2", [brief], undefined), undefined);
  assert.equal(missingJobId("a-1", [brief], { jobs: [], memories: [], instructions: "", work: [{ ...message("Offer"), id: "brief" }] }), undefined);
});

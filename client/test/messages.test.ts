import { test } from "node:test";
import assert from "node:assert/strict";
import type { Message, Question } from "../../server/src/contract.ts";
import { missingJobId } from "../jobs.ts";
import { fileKind, fileMeta, soundLength, soundName } from "../files.ts";
import { askDetailLabel, askOutcome, askWhy, continuesRun, foundLine, preview } from "../messages.ts";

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

test("an agent's messages carry on for up to five minutes on the same local day", () => {
  const noon = new Date(2026, 0, 15, 12).getTime();
  const first = { ...message("Checking flights"), created_at: noon };
  const next = { ...message("Found three"), id: "m-2", created_at: noon + 5 * 60_000 };
  assert.equal(continuesRun(undefined, first, "a-1"), false);
  assert.equal(continuesRun(first, next, "a-1"), true);
  assert.equal(continuesRun(first, { ...next, created_at: next.created_at + 1 }, "a-1"), false);
  const midnight = new Date(2026, 0, 16).getTime();
  assert.equal(continuesRun({ ...first, created_at: midnight - 1 }, { ...next, created_at: midnight }, "a-1"), false);
});

test("a person's message, job, suggestion, switch or exchange breaks the agent's run", () => {
  const first = message("Checking flights");
  const next = { ...message("Found three"), id: "m-3", created_at: 60_000 };
  const from = { provider: "claude", model: "opus", effort: "medium", fast: false } as const;
  const breaks: Record<string, Partial<Message>> = {
    person: { sender: "person" },
    job: { job_id: "brief" },
    suggestion: { ask: "waiting", question: { kind: "work", title: "Suggestion", what: "Track prices", facts: [], detail: "" } },
    switch: { switched: { from, to: { ...from, fast: true } } },
    exchange: { peer_id: "a-2" },
    otherAgent: { agent_id: "a-2" },
  };
  for (const [kind, fields] of Object.entries(breaks)) {
    const between = { ...message("Update"), id: "m-2", created_at: 30_000, ...fields };
    assert.equal(continuesRun(first, between, "a-1"), false, kind);
    assert.equal(continuesRun(between, next, "a-1"), false, kind);
  }
});

test("job links fetch missing schedules and skip replies to work the person started", () => {
  const brief = { ...message("Morning brief"), job_id: "brief" };
  const work = { ...message("Booked"), job_id: "offer", reply_to: "offer" };
  assert.equal(missingJobId("a-1", [brief, work], undefined), "brief");
  assert.equal(missingJobId("a-1", [work], undefined), undefined);
  assert.equal(missingJobId("a-2", [brief], undefined), undefined);
  assert.equal(missingJobId("a-1", [brief], { jobs: [], memories: [], instructions: "", work: [{ ...message("Offer"), id: "brief" }] }), undefined);
});

test("a search preview shows the matching passage for separated words", () => {
  const body = "This opening has nothing to do with the paragraph that follows. ".repeat(5) + "Melbourne rental and visa timeline";
  const result = foundLine({ ...message(body), agent: "Ruby" }, "visa melb");
  assert.match(result, /^….*Melbourne rental and visa/);
  assert.ok(result.length < 70);
});

test("a command shown in full needs no extra button, but a summary keeps the exact command available", () => {
  const command: Question = { kind: "command", title: "Run a command", what: "npm test", facts: [], detail: "npm test" };
  assert.equal(askDetailLabel(command), null);
  assert.equal(askWhy({ ...command, why: "npm test" }), undefined);
  assert.equal(askWhy({ ...command, why: "Needs network access" }), "Needs network access");
  for (const detail of ["npm test\nnpm run build", "/bin/zsh -lc 'npm test'", "npm  test"]) {
    assert.equal(askDetailLabel({ ...command, detail }), "Show the command");
  }
});

test("an address or suggestion only opens when there is more to read", () => {
  const page: Question = { kind: "page", title: "Open a page", what: "example.com", facts: [], detail: "https://example.com/times" };
  assert.equal(askDetailLabel(page), "Show the address");
  assert.equal(askDetailLabel({ ...page, what: page.detail }), null);
  assert.equal(askDetailLabel({ ...page, facts: [["To", page.detail]] }), null);
  const work: Question = { kind: "work", title: "Suggestion", what: "Check train times", facts: [], detail: "Check train times", why: "Check train times." };
  assert.equal(askWhy(work), undefined);
  assert.equal(askDetailLabel(work), null);
  assert.equal(askDetailLabel({ ...work, detail: "Check train times for Friday" }), "Show what it will do");
});

test("file reads, edits and tool calls name the extra detail, while an inline email needs no button", () => {
  const file: Question = { kind: "file", title: "Read a file", what: "plan.md", facts: [], detail: "/tmp/plan.md" };
  assert.equal(askDetailLabel(file), "Show the file");
  assert.equal(askDetailLabel({ ...file, detail: "/tmp/plan.md\n\n+Friday" }), "View changes");
  const mail: Question = { kind: "tool", title: "Gmail", what: "Send “Plans”?", facts: [], detail: "Subject: Plans\n\nSee you" };
  assert.equal(askDetailLabel(mail), "Details");
  assert.equal(askDetailLabel({ ...mail, text: "See you" }), null);
});

test("an ask that handed the browser over says it was handed back or skipped", () => {
  const ask = { ...message(""), question: { kind: "page" as const, title: "Your turn in the browser", what: "Sign in.", facts: [], detail: "", takeover: true } };
  assert.equal(askOutcome(ask, "allowed"), "Handed back");
  assert.equal(askOutcome(ask, "refused"), "Skipped");
});

test("a sound is told by its kind, and a voice note by what it is", () => {
  assert.equal(fileKind("Talk.MP3"), "audio");
  assert.equal(fileMeta("Voice-note.m4a", 2048), "Audio · 2 KB");
  assert.equal(soundName("Voice-note.m4a"), "Voice note");
  assert.equal(soundName("My-Talk.mp3"), "My-Talk.mp3");
  assert.deepEqual([0, 5.9, 65, 600].map(soundLength), ["0:00", "0:05", "1:05", "10:00"]);
});

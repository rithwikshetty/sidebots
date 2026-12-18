import { test } from "node:test";
import assert from "node:assert/strict";
import { mentionAt, mentionable, sentTo, withMention } from "../mentions.ts";

const agents = ["Mochi", "Nova", "Home Nurse", "Noor"].map((name, index) => ({ id: `a-${index}`, name }));
const names = (typed: string) => mentionable(agents, "a-0", typed).map((agent) => agent.name);

test("a mention is the @ that starts a word before the caret, and what follows it", () => {
  assert.deepEqual(mentionAt("@", 1), { at: 0, typed: "" });
  assert.deepEqual(mentionAt("ask @no about it", 7), { at: 4, typed: "no" });
  assert.deepEqual(mentionAt("@Home Nu", 8), { at: 0, typed: "Home Nu" });
  for (const text of ["", "hello", "me@example", "@ no", "@nova\nhello", `@${"a".repeat(60)}`]) assert.equal(mentionAt(text, text.length), null);
  assert.equal(mentionAt("hi @no", 2), null);
});

test("the agents offered match by the start of a word in their name, without the chat's own, and none once a name is written out", () => {
  assert.deepEqual(names(""), ["Nova", "Home Nurse", "Noor"]);
  assert.deepEqual(names("n"), ["Nova", "Noor", "Home Nurse"]);
  assert.deepEqual(names("mo"), []);
  assert.deepEqual(names("Nova"), ["Nova"]);
  assert.deepEqual(names("Nova can you"), []);
});

test("a picked name takes the place of what was typed, with the caret after it", () => {
  assert.deepEqual(withMention("ask @no about it", { at: 4, typed: "no" }, "Nova"), { text: "ask @Nova about it", caret: 10 });
  assert.deepEqual(withMention("@", { at: 0, typed: "" }, "Home Nurse"), { text: "@Home Nurse ", caret: 12 });
});

test("a draft goes straight to the agents it starts by naming, and to no others", () => {
  assert.deepEqual(sentTo("@Nova and @Noor plan this", agents, "a-0"), ["Nova", "Noor"]);
  assert.deepEqual(sentTo("ask @Nova", agents, "a-0"), []);
  assert.deepEqual(sentTo("@Mochi hello", agents, "a-0"), []);
});

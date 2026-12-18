import { test } from "node:test";
import assert from "node:assert/strict";
import { matchingSkills, withSkill } from "../skills.ts";

const skills = [
  { id: "weekly-review", name: "weekly-review", description: "Look back over the week and plan the next.", own: true },
  { id: "pdf", name: "pdf", description: "Read and fill in PDF forms.", own: false },
];

test("a search finds skills by name or purpose, with every word of it", () => {
  assert.equal(matchingSkills(skills, " ").length, 2);
  assert.deepEqual(matchingSkills(skills, "PLAN week").map(({ id }) => id), ["weekly-review"]);
  assert.deepEqual(matchingSkills(skills, "plan pdf"), []);
});

test("using a skill asks for it in plain words ahead of the draft, once", () => {
  const draft = withSkill("", skills[1]!);
  assert.equal(draft, "Use the pdf skill to ");
  assert.equal(withSkill(draft, skills[1]!), draft);
  assert.equal(withSkill("my tax form", skills[1]!), "Use the pdf skill: my tax form");
});

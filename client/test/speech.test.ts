import { test } from "node:test";
import assert from "node:assert/strict";
import { speechParts } from "../speech.ts";

test("a message is read a paragraph at a time, as its words without markdown's marks", () => {
  assert.deepEqual(speechParts("# Trains\n\nThe **9:15** is [cheapest](https://rail.example/a?b=c).\n- Window seat\n- Quiet coach\n\nSee https://www.rail.example/book/123 for more."), [
    "Trains",
    "The 9:15 is cheapest.",
    "Window seat",
    "Quiet coach",
    "See rail.example for more.",
  ]);
});

test("code is left out, and a table is read by row", () => {
  assert.deepEqual(speechParts("Run this:\n\n```sh\nrm -rf build\n```\n\nThen check.\n\n| Day | Cost |\n| --- | ---: |\n| Monday | 12 |"), ["Run this:", "Then check.", "Day, Cost.", "Monday, 12."]);
  assert.deepEqual(speechParts("```js\nnever closed"), []);
  assert.deepEqual(speechParts("---\n\n🎉"), []);
});

test("a long paragraph is cut between sentences, with nothing lost", () => {
  const long = Array.from({ length: 40 }, (_, index) => `Sentence number ${index} is here.`).join(" ");
  const parts = speechParts(long);
  assert.ok(parts.length > 1 && parts.every((part) => part.length <= 400 && part.endsWith(".")));
  assert.equal(parts.join(" "), long);
  assert.equal(speechParts("a".repeat(1000)).join(""), "a".repeat(1000));
});

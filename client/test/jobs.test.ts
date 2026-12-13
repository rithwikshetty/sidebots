import { test } from "node:test";
import assert from "node:assert/strict";
import type { Job } from "../../server/src/contract.ts";
import { agenda, draftSchedule, jobChanges, jobDraft, nextWords, schedulePreview, toggleDay } from "../jobs.ts";

const NOW = new Date(2026, 10, 16, 9, 30).getTime(); // A Monday.
const brief: Job = {
  id: "brief",
  agent_id: "ruby",
  title: "Morning brief",
  what: "Brief Alex on their day.",
  schedule: { type: "daily", time: "08:00", weekdays: [1, 2, 3, 4, 5] },
  enabled: true,
  next_at: new Date(2026, 10, 17, 8, 0).getTime(),
  created_at: 0,
  last_run_at: null,
  last_run_status: "never",
  last_run_error: null,
  run_count: 0,
};

test("a new job's form runs every day at nine, and Once starts on the next hour but one", () => {
  const draft = jobDraft(null, NOW);
  assert.deepEqual([draft.kind, draft.time, draft.weekdays.length, draft.minutes, draft.enabled], ["daily", "09:00", 7, "60", true]);
  assert.equal(draft.at, new Date(2026, 10, 16, 10, 0).getTime());
});

test("a new job's form saves all of it, and seven days is every day, which names none", () => {
  const draft = { ...jobDraft(null, NOW), title: "Plants", what: "Water them." };
  assert.deepEqual(jobChanges(draft, null), { title: "Plants", what: "Water them.", schedule: { type: "daily", time: "09:00" }, enabled: true });
});

test("a job's row says it is paused, has nothing to come, or when it next runs", () => {
  assert.equal(nextWords({ ...brief, enabled: false }, NOW), "Paused");
  assert.equal(nextWords({ ...brief, next_at: null }, NOW), "Not scheduled");
  assert.match(nextWords(brief, NOW), /^Next Tomorrow /);
  assert.match(nextWords({ ...brief, gmail_query: "label:receipts" }, NOW), /^Next check Tomorrow /);
});

test("recurring jobs save a trimmed Gmail search and omit it when unchanged", () => {
  const query = 'from:billing@example.com subject:"monthly invoice"';
  const draft = { ...jobDraft(null, NOW), gmailQuery: `  ${query}  ` };
  assert.equal(jobChanges(draft, null).gmail_query, query);
  assert.equal(jobChanges({ ...draft, kind: "every" }, null).gmail_query, query);
  const job = { ...brief, gmail_query: query };
  const edit = jobDraft(job, NOW);
  assert.equal(edit.gmailQuery, query);
  assert.deepEqual(jobChanges({ ...edit, enabled: false }, job), { title: job.title, what: job.what, enabled: false });
  assert.deepEqual(jobChanges({ ...edit, gmailQuery: "label:receipts" }, job), { title: job.title, what: job.what, enabled: true, gmail_query: "label:receipts" });
});

test("clearing the search or switching to Once removes a saved condition", () => {
  const job = { ...brief, gmail_query: "label:receipts" };
  const draft = jobDraft(job, NOW);
  assert.equal(jobChanges({ ...draft, gmailQuery: "   " }, job).gmail_query, null);
  const once = { ...draft, kind: "once" as const };
  assert.deepEqual(jobChanges(once, job), { title: job.title, what: job.what, enabled: true, schedule: { type: "once", at: draft.at }, gmail_query: null });
  assert.equal("gmail_query" in jobChanges(once, null), false);
});

test("a job's form saves its schedule only when it changed, so its next run stays, and keeps its days in their order by number", () => {
  const draft = jobDraft(brief, NOW);
  assert.deepEqual(jobChanges({ ...draft, title: "Brief" }, brief), { title: "Brief", what: brief.what, enabled: true });
  const withSunday = { ...draft, weekdays: toggleDay(draft, 0) };
  const weekend = { ...withSunday, weekdays: toggleDay(withSunday, 6) };
  assert.deepEqual(jobChanges(weekend, brief), { title: brief.title, what: brief.what, schedule: { type: "daily", time: "08:00" }, enabled: true });
  // A job saved with its days in another order, or with all seven named, still has the same schedule.
  assert.deepEqual(jobChanges({ ...jobDraft({ ...brief, schedule: { type: "daily", time: "08:00", weekdays: [5, 1] } }, NOW), title: "Brief" }, { ...brief, schedule: { type: "daily", time: "08:00", weekdays: [5, 1] } }), { title: "Brief", what: brief.what, enabled: true });
  const everyDay = { ...brief, schedule: { type: "daily" as const, time: "08:00", weekdays: [0, 1, 2, 3, 4, 5, 6] } };
  assert.deepEqual(jobChanges(jobDraft(everyDay, NOW), everyDay), { title: brief.title, what: brief.what, enabled: true });
  const sundayFirst = { ...draft, weekdays: [0, 1] };
  assert.deepEqual((jobChanges(sundayFirst, brief) as { schedule: unknown }).schedule, { type: "daily", time: "08:00", weekdays: [0, 1] });
});

test("the last day picked stays picked", () => {
  const draft = { ...jobDraft(null, NOW), weekdays: [3] };
  assert.deepEqual(toggleDay(draft, 3), [3]);
  assert.deepEqual(toggleDay(draft, 5), [3, 5]);
});

test("the agenda keeps each job once, in next-run order within each local day", () => {
  const jobs: Job[] = [
    brief,
    { ...brief, id: "paused", enabled: false, last_run_status: "failed" },
    { ...brief, id: "lunch", next_at: NOW + 3 * 3600_000 },
    { ...brief, id: "error", last_run_status: "failed", next_at: null },
    { ...brief, id: "complete", last_run_status: "succeeded", next_at: null },
    { ...brief, id: "working", last_run_status: "running", next_at: null },
    { ...brief, id: "first", last_run_status: "running", next_at: NOW + 60_000 },
  ];
  const groups = agenda(jobs, NOW);
  assert.deepEqual(groups.map(({ title, jobs, timed }) => [title, jobs.map((job) => job.id), timed]), [
    ["Needs attention", ["error"], false],
    ["Running", ["working"], false],
    ["Today", ["first", "lunch"], true],
    ["Tomorrow", ["brief"], true],
    ["Not scheduled", ["complete"], false],
    ["Paused", ["paused"], false],
  ]);
  assert.equal(jobs[0], brief);
  assert.deepEqual(agenda([], NOW), []);
});

test("agenda groups roll over at local midnight and keep the same date in different years separate", () => {
  const end = new Date(2026, 11, 31, 23, 59).getTime();
  const jobs = [2027, 2028, 2029].map((year) => ({ ...brief, next_at: new Date(year, 0, 1).getTime() }));
  const groups = agenda(jobs, end);
  assert.equal(groups[0].title, "Tomorrow");
  assert.equal(groups.length, 3);
  assert.equal(agenda(jobs, end + 60_000)[0].title, "Today");
});

test("Custom starts monthly at nine and previews the nearest weekday to the 24th through April", () => {
  const now = new Date(2027, 1, 1, 0, 30).getTime();
  const draft = jobDraft(null, now);
  draft.kind = "custom";
  draft.gmailQuery = "label:invoices";
  draft.custom = { ...draft.custom, day: "24", weekend: "nearest", ends: "until", until: "2027-04-30" };
  const schedule = { type: "custom", unit: "month", start: "2027-02-01", time: "09:00", interval: 1, on: { day: 24 }, weekend: "nearest", until: "2027-04-30" } as const;
  assert.deepEqual(jobChanges(draft, null).schedule, schedule);
  assert.deepEqual(schedulePreview(draft, null, now), {
    title: "Upcoming checks", problem: null, dates: ["Wed 2027-02-24 · 09:00", "Wed 2027-03-24 · 09:00", "Fri 2027-04-23 · 09:00"],
  });
  const saved = { ...brief, schedule };
  assert.deepEqual(draftSchedule(jobDraft(saved, now)), schedule);
  draft.custom.until = "2027-04-23";
  assert.deepEqual(schedulePreview(draft, null, new Date(2027, 3, 1).getTime()).dates, ["Fri 2027-04-23 · 09:00"]);
});

test("a custom repeat sends only the fields for its unit, day and ending", () => {
  const draft = jobDraft(null, NOW);
  draft.kind = "custom";
  draft.custom = { ...draft.custom, unit: "year", interval: "2", ordinal: -1, weekday: "day", weekend: "previous", ends: "count", count: "5" };
  const common = { type: "custom", start: "2026-11-16", interval: 2, time: "09:00" };
  assert.deepEqual(draftSchedule(draft), { ...common, unit: "year", on: { ordinal: -1, weekday: "day" }, weekend: "previous", count: 5 });
  draft.custom.weekday = 1;
  draft.custom.ends = "never";
  assert.deepEqual(draftSchedule(draft), { ...common, unit: "year", on: { ordinal: -1, weekday: 1 } });
  draft.custom.unit = "week";
  draft.custom.weekdays = toggleDay(draft.custom, 0);
  assert.deepEqual(draftSchedule(draft), { ...common, unit: "week", weekdays: [0, 1] });
  draft.custom.unit = "day";
  assert.deepEqual(draftSchedule(draft), { ...common, unit: "day" });
  assert.deepEqual(draftSchedule({ ...draft, kind: "daily" }), { type: "daily", time: "09:00" });
});

test("only a changed repeat resets the scheduled run count in a preview", () => {
  const job: Job = {
    ...brief, run_count: 10, scheduled_runs: 3,
    schedule: { type: "custom", unit: "week", interval: 1, start: "2026-11-01", weekdays: [5, 1], count: 4, time: "08:30" },
  };
  const draft = jobDraft(job, NOW);
  draft.title = "Updated";
  draft.custom.weekdays = [1, 5];
  assert.equal(jobChanges(draft, job).schedule, undefined);
  assert.deepEqual(schedulePreview(draft, job, NOW).dates, ["Fri 2026-11-20 · 08:30"]);
  const finished = { ...job, scheduled_runs: 4 };
  assert.deepEqual(schedulePreview(draft, finished, NOW), { title: "Upcoming runs", dates: [], problem: null });
  assert.ok(schedulePreview(draft, { ...finished, enabled: false }, NOW).problem);
  draft.custom.interval = "2";
  assert.equal(schedulePreview(draft, job, NOW).dates.length, 3);
});

test("incomplete or impossible custom dates have a problem and no preview", () => {
  const draft = jobDraft(null, NOW);
  draft.kind = "custom";
  for (const patch of [{ start: "" }, { time: "" }, { day: "32" }, { interval: "" }, { ends: "count", count: "" }, { ends: "until", until: "2026-11-16" }] as const) {
    const preview = schedulePreview({ ...draft, custom: { ...draft.custom, ...patch } }, null, NOW);
    assert.ok(preview.problem);
    assert.deepEqual(preview.dates, []);
  }
});

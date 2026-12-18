import { test } from "node:test";
import assert from "node:assert/strict";
import type { Job } from "../../server/src/contract.ts";
import { agenda, conditionWords, draftChecks, draftSchedule, jobChanges, jobDraft, nextWords, openWords, pickTrigger, schedulePreview, startChange, startMonth, toggleDay, zoneNote } from "../jobs.ts";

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
  const draft = { ...jobDraft(null, NOW), trigger: "gmail" as const, gmailQuery: `  ${query}  ` };
  assert.equal(jobChanges(draft, null).gmail_query, query);
  assert.equal(jobChanges({ ...draft, kind: "every" }, null).gmail_query, query);
  const job = { ...brief, gmail_query: query };
  const edit = jobDraft(job, NOW);
  assert.deepEqual([edit.trigger, edit.gmailQuery], ["gmail", query]);
  assert.deepEqual(jobChanges({ ...edit, enabled: false }, job), { enabled: false });
  assert.deepEqual(jobChanges({ ...edit, gmailQuery: "label:receipts" }, job), { gmail_query: "label:receipts" });
});

test("a job waits for meetings or for mail, one at a time, and its row says which", () => {
  const draft = { ...jobDraft(null, NOW), kind: "every" as const, minutes: "10", gmailQuery: "label:receipts", trigger: "meeting" as const };
  assert.equal(draft.meetingMinutes, "15");
  assert.ok(draftChecks(draft));
  // The search typed before the person picked Meetings stays in the form, and isn't saved.
  assert.deepEqual(jobChanges({ ...draft, meetingMinutes: "30" }, null), { title: "", what: "", enabled: true, schedule: { type: "every", minutes: 10 }, meeting_minutes: 30 });
  const job = { ...brief, schedule: { type: "every" as const, minutes: 10 }, meeting_minutes: 30 };
  const edit = jobDraft(job, NOW);
  assert.deepEqual([edit.trigger, edit.meetingMinutes], ["meeting", "30"]);
  assert.deepEqual(jobChanges({ ...edit, trigger: "gmail", gmailQuery: "from:anna" }, job), { gmail_query: "from:anna", meeting_minutes: null });
  assert.deepEqual(jobChanges({ ...edit, trigger: "schedule" }, job), { meeting_minutes: null });
  assert.ok(!draftChecks({ ...edit, trigger: "gmail", gmailQuery: " " }));
  assert.equal(conditionWords(job), "Meetings · 30 min before");
  assert.equal(conditionWords({ ...brief, gmail_query: "from:anna" }), "Gmail · from:anna");
  assert.equal(conditionWords(brief), null);
  assert.match(nextWords(job, NOW), /^Next check /);
});

test("a blank search cannot accidentally make a job unconditional", () => {
  const job = { ...brief, gmail_query: "label:receipts" };
  const draft = jobDraft(job, NOW);
  assert.throws(() => jobChanges({ ...draft, gmailQuery: "   " }, job), /Enter a Gmail search/);
  assert.equal(jobChanges({ ...draft, trigger: "schedule" }, job).gmail_query, null);
  const once = { ...draft, kind: "once" as const };
  assert.deepEqual(jobChanges(once, job), { schedule: { type: "once", at: draft.at }, gmail_query: null });
  assert.equal("gmail_query" in jobChanges(once, null), false);
});

test("a job's form saves its schedule only when it changed, so its next run stays, and keeps its days in their order by number", () => {
  const draft = jobDraft(brief, NOW);
  assert.deepEqual(jobChanges({ ...draft, title: "Brief" }, brief), { title: "Brief" });
  const withSunday = { ...draft, weekdays: toggleDay(draft, 0) };
  const weekend = { ...withSunday, weekdays: toggleDay(withSunday, 6) };
  assert.deepEqual(jobChanges(weekend, brief), { schedule: { type: "daily", time: "08:00" } });
  // A job saved with its days in another order, or with all seven named, still has the same schedule.
  assert.deepEqual(jobChanges({ ...jobDraft({ ...brief, schedule: { type: "daily", time: "08:00", weekdays: [5, 1] } }, NOW), title: "Brief" }, { ...brief, schedule: { type: "daily", time: "08:00", weekdays: [5, 1] } }), { title: "Brief" });
  const everyDay = { ...brief, schedule: { type: "daily" as const, time: "08:00", weekdays: [0, 1, 2, 3, 4, 5, 6] } };
  assert.deepEqual(jobChanges(jobDraft(everyDay, NOW), everyDay), {});
  const sundayFirst = { ...draft, weekdays: [0, 1] };
  assert.deepEqual((jobChanges(sundayFirst, brief) as { schedule: unknown }).schedule, { type: "daily", time: "08:00", weekdays: [0, 1] });
});

test("a job that follows up on meetings or on mail with no reply saves its own number, and lets go of it as it waits for something else", () => {
  const draft = { ...jobDraft(null, NOW), trigger: "unanswered" as const };
  assert.deepEqual(jobChanges(draft, null), { title: "", what: "", enabled: true, schedule: { type: "daily", time: "09:00" }, unanswered_days: 3 });
  const job = { ...brief, unanswered_days: 1 };
  const edit = jobDraft(job, NOW);
  assert.deepEqual([edit.trigger, edit.unansweredDays, conditionWords(job)], ["unanswered", "1", "Sent mail · no reply in 1 day"]);
  assert.deepEqual(jobChanges(edit, job), {});
  assert.deepEqual(jobChanges({ ...edit, trigger: "ended", endedMinutes: "20" }, job), { unanswered_days: null, meeting_ended_minutes: 20 });
  assert.throws(() => jobChanges({ ...edit, unansweredDays: "two" }, job), /number of days/);
  assert.equal(conditionWords({ ...brief, meeting_ended_minutes: 20 }), "Meetings · 20 min after");
  assert.deepEqual([jobDraft({ ...brief, meeting_ended_minutes: 20 }, NOW).trigger, draftChecks(edit)], ["ended", true]);
});

test("a job that starts on a file or a call keeps no schedule, and its row says what it waits for and what it needs", () => {
  const draft = { ...jobDraft(null, NOW), gmailQuery: "x", folder: " ~/Receipts ", webhookFilter: " type=paid " };
  assert.deepEqual(jobChanges({ ...draft, trigger: "folder" }, null).schedule, { type: "folder", path: "~/Receipts" });
  assert.deepEqual(jobChanges({ ...draft, trigger: "webhook" }, null), { title: "", what: "", enabled: true, schedule: { type: "webhook", filter: "type=paid" } });
  assert.deepEqual(jobChanges({ ...draft, trigger: "webhook", webhookFilter: " " }, null).schedule, { type: "webhook" });
  const folder: Job = { ...brief, id: "folder", schedule: { type: "folder", path: "/Users/alex/Receipts" }, next_at: null, waiting: 0 };
  const edit = jobDraft(folder, NOW);
  assert.deepEqual([edit.trigger, edit.folder, edit.kind, draftChecks(edit)], ["folder", "/Users/alex/Receipts", "daily", false]);
  assert.deepEqual(jobChanges(edit, folder), {});
  assert.deepEqual(jobChanges({ ...edit, trigger: "schedule" }, folder), { schedule: { type: "daily", time: "09:00" } });
  assert.deepEqual(jobChanges({ ...edit, trigger: "gmail", gmailQuery: "x" }, folder), { schedule: { type: "daily", time: "09:00" }, gmail_query: "x" });
  assert.equal(nextWords(folder, NOW), "Waiting for a file");
  assert.equal(nextWords({ ...folder, waiting: 2, next_at: NOW }, NOW), "2 waiting");
  assert.equal(nextWords({ ...folder, enabled: false, waiting: 2 }, NOW), "Paused");
  const hook: Job = { ...folder, id: "hook", schedule: { type: "webhook" }, webhook_url: null };
  assert.match(openWords(hook)!, /^Needs a key/);
  const keyed = { ...hook, id: "keyed", webhook_url: "https://calm.example/hooks/keyed" };
  assert.deepEqual([openWords(keyed), nextWords(keyed, NOW)], [null, "Waiting for a call"]);
  const groups = agenda([folder, hook, keyed, { ...keyed, id: "busy", last_run_status: "running", next_at: NOW }, { ...folder, id: "queued", next_at: NOW }], NOW);
  assert.deepEqual(groups.map(({ title, jobs, timed }) => [title, jobs.map((job) => job.id), timed]), [
    ["Needs attention", ["hook"], false],
    ["Running", ["busy"], false],
    ["When something arrives", ["queued", "folder", "keyed"], false],
  ]);
});

test("a new job that looks for mail or meetings looks often, until the person sets its schedule, and one that looks repeats", () => {
  const draft = jobDraft(null, NOW);
  const gmail = { ...draft, ...pickTrigger(draft, "gmail", null) };
  assert.deepEqual([gmail.trigger, gmail.kind, gmail.minutes], ["gmail", "every", "10"]);
  const back = { ...gmail, ...pickTrigger(gmail, "schedule", null) };
  assert.deepEqual(back, draft);
  assert.deepEqual(pickTrigger(gmail, "ended", null), { trigger: "ended" });
  assert.deepEqual(pickTrigger(draft, "unanswered", null), { trigger: "unanswered" });
  assert.deepEqual(pickTrigger({ ...draft, time: "08:00" }, "gmail", null), { trigger: "gmail" });
  assert.deepEqual(pickTrigger({ ...draft, kind: "once" }, "unanswered", null), { trigger: "unanswered", kind: "every", minutes: "10" });
  assert.deepEqual(pickTrigger(jobDraft({ ...brief, schedule: { type: "daily", time: "09:00" } }, NOW), "gmail", brief), { trigger: "gmail" });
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
  draft.trigger = "gmail";
  draft.gmailQuery = "label:invoices";
  draft.custom = { ...draft.custom, day: "24", weekend: "nearest", ends: "until", until: "2027-04-30" };
  const schedule = { type: "custom", unit: "month", start: "2027-02-01", time: "09:00", interval: 1, on: { day: 24 }, weekend: "nearest", until: "2027-04-30" } as const;
  assert.deepEqual(jobChanges(draft, null).schedule, schedule);
  assert.deepEqual(schedulePreview(draft, null, undefined, now), {
    title: "Upcoming checks", problem: null, dates: ["Wed 2027-02-24 · 09:00", "Wed 2027-03-24 · 09:00", "Fri 2027-04-23 · 09:00"],
    remaining: "3 checks left, the last on Fri 2027-04-23 · 09:00",
  });
  const saved = { ...brief, schedule };
  assert.deepEqual(draftSchedule(jobDraft(saved, now)), schedule);
  draft.custom.until = "2027-04-23";
  assert.deepEqual(schedulePreview(draft, null, undefined, new Date(2027, 3, 1).getTime()).dates, ["Fri 2027-04-23 · 09:00"]);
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
  assert.deepEqual(schedulePreview(draft, job, undefined, NOW), { title: "Upcoming runs", problem: null, dates: ["Fri 2026-11-20 · 08:30"], remaining: "1 of 4 runs left, the last on Fri 2026-11-20 · 08:30" });
  const finished = { ...job, scheduled_runs: 4 };
  assert.deepEqual(schedulePreview(draft, finished, undefined, NOW), { title: "Upcoming runs", dates: [], problem: null, remaining: "All 4 runs done" });
  assert.ok(schedulePreview(draft, { ...finished, enabled: false }, undefined, NOW).problem);
  draft.custom.interval = "2";
  const restarted = schedulePreview(draft, job, undefined, NOW);
  assert.equal(restarted.dates.length, 3);
  assert.equal(restarted.remaining, "Saving restarts the count. 4 runs left, the last on Fri 2026-12-11 · 08:30");
  assert.equal(schedulePreview({ ...draft, trigger: "gmail", gmailQuery: "label:receipts" }, job, undefined, NOW).remaining, "Saving restarts the count. 4 runs left. Only checks that find mail count");
  assert.equal(schedulePreview({ ...draft, trigger: "meeting" }, job, undefined, NOW).remaining, "Saving restarts the count. 4 runs left. Only checks that find a meeting count");
});

test("a custom repeat with no end says nothing of runs left", () => {
  const draft = { ...jobDraft(null, NOW), kind: "custom" as const };
  assert.equal(schedulePreview(draft, null, undefined, NOW).remaining, null);
});

test("a new start carries the day and weekday it set, and an end date it passes", () => {
  const custom = jobDraft(null, NOW).custom;
  assert.deepEqual([custom.day, custom.weekdays, custom.until], ["16", [1], "2027-11-16"]);
  assert.deepEqual(startChange(custom, "2028-03-24"), { start: "2028-03-24", day: "24", weekdays: [5], until: "2029-03-24" });
  assert.deepEqual(startChange({ ...custom, day: "1", weekdays: [1, 3] }, "2026-11-24"), { start: "2026-11-24" });
  assert.equal(startChange({ ...custom, ends: "until" }, "2028-03-24").until, undefined);
  assert.deepEqual(startChange(custom, ""), { start: "" });
  assert.equal(startMonth({ ...custom, start: "2027-03-24" }), "March");
  assert.equal(startMonth({ ...custom, start: "" }), null);
});

test("incomplete or impossible custom dates have a problem and no preview", () => {
  const draft = jobDraft(null, NOW);
  draft.kind = "custom";
  for (const patch of [{ start: "" }, { time: "" }, { day: "32" }, { interval: "" }, { ends: "count", count: "" }, { ends: "until", until: "2026-11-16" }] as const) {
    const preview = schedulePreview({ ...draft, custom: { ...draft.custom, ...patch } }, null, undefined, NOW);
    assert.ok(preview.problem);
    assert.deepEqual(preview.dates, []);
  }
});

test("an edit sends only what changed since the form opened, so a change made elsewhere meanwhile stays", () => {
  const opened = { ...brief, gmail_query: "label:receipts" };
  const draft = jobDraft(opened, NOW);
  assert.deepEqual(jobChanges({ ...draft, what: "Brief Alex, then Sam." }, opened), { what: "Brief Alex, then Sam." });
  assert.deepEqual(jobChanges({ ...draft, title: "Brief", enabled: false }, opened), { title: "Brief", enabled: false });
  assert.deepEqual(jobChanges(draft, opened), {});
});

test("a phone in Auckland previews a Custom schedule by the computer's clock in India", () => {
  const zone = process.env.TZ;
  process.env.TZ = "Pacific/Auckland";
  try {
    const kolkata = "Asia/Kolkata";
    // 10:00 on Mon 14 Dec in Auckland is 02:30 that day in India, so a run at nine on the last day is still to come.
    const now = Date.UTC(2026, 11, 13, 21, 0);
    const draft = { ...jobDraft(null, now, kolkata), kind: "custom" as const };
    draft.custom = { ...draft.custom, unit: "day", start: "2026-12-10", ends: "until", until: "2026-12-14" };
    assert.deepEqual(schedulePreview(draft, null, kolkata, now), {
      title: "Upcoming runs", problem: null, dates: ["Mon 2026-12-14 · 09:00"], remaining: "1 run left, the last on Mon 2026-12-14 · 09:00",
    });
    assert.ok(schedulePreview(draft, null, undefined, now).problem);
    // 05:00 on the 14th in Auckland is still the 13th in India, where a new schedule starts.
    const early = Date.UTC(2026, 11, 13, 16, 0);
    assert.equal(jobDraft(null, early, kolkata).custom.start, "2026-12-13");
    assert.equal(jobDraft(null, early).custom.start, "2026-12-14");
    assert.equal(jobDraft(null, now, "Pacific/Auckland").custom.start, jobDraft(null, now).custom.start);
    assert.equal(jobDraft(null, now, "Not/A_Zone").custom.start, jobDraft(null, now).custom.start);
    assert.equal(zoneNote(kolkata), "Times are in Asia/Kolkata, your computer's time zone.");
    assert.equal(zoneNote(undefined), null);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test("a daylight-saving gap on the phone cannot skip the computer's final run", () => {
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const now = Date.UTC(2027, 2, 14, 2, 15);
    const draft = { ...jobDraft(null, now, "UTC"), kind: "custom" as const };
    draft.custom = { ...draft.custom, unit: "day", time: "03:00", ends: "until", until: "2027-03-14" };
    assert.deepEqual(schedulePreview(draft, null, "UTC", now).dates, ["Sun 2027-03-14 · 03:00"]);
    draft.custom.time = "02:30";
    assert.deepEqual(schedulePreview(draft, null, "UTC", now).dates, ["Sun 2027-03-14 · 02:30"]);
    process.env.TZ = "UTC";
    assert.deepEqual(schedulePreview(draft, null, "America/New_York", now).dates, ["Sun 2027-03-14 · 03:30"]);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

// A job as its form holds it, in the phone app and the desktop app alike.

import { WEEK, WEEKDAYS, isSuggestion, nextRun, scheduleProblem, type About, type ScheduleClock, type CustomSchedule, type Message, type Job, type JobFields, type Schedule } from "../server/src/contract.ts";
import { nextDay, nextTime } from "./time.ts";

export const GMAIL_SEARCH_NOTE = "Run only when new mail matches this search. The first check includes existing matches. Run now skips the check.";
export const MEETING_NOTE = "Run once for each meeting on your ticked Google calendars, this many minutes before it starts. Check at least this often. Run now skips the check.";
/** What a repeating job's scheduled runs can wait for: nothing, new mail that matches a Gmail search, or a meeting about to start. */
export const CONDITIONS = { none: "None", gmail: "New mail", meeting: "Meetings" } as const;
export type Condition = keyof typeof CONDITIONS;

export const KINDS: Record<Schedule["type"], string> = { daily: "At a time", once: "Once", every: "Interval", custom: "Custom" };
const UNITS = ["day", "week", "month", "year"] as const;
export const ORDINALS = [["date", "Day"], [1, "First"], [2, "Second"], [3, "Third"], [4, "Fourth"], [-1, "Last"]] as const;
export const DAYS = [["day", "Day"], ["weekday", "Weekday"], ...WEEK.map((day) => [day, WEEKDAYS[day]] as const)] as const;
export const WEEKENDS = [["keep", "Keep the date"], ["nearest", "Nearest weekday"], ["previous", "Previous weekday"], ["next", "Next weekday"]] as const;
export const ENDS = [["never", "Never"], ["until", "On date"], ["count", "After"]] as const;

export type RepeatChoice<T extends string | number> = {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
};

export type CustomDraft = {
  unit: CustomSchedule["unit"];
  interval: string;
  start: string;
  time: string;
  weekdays: number[];
  day: string;
  ordinal: typeof ORDINALS[number][0];
  weekday: typeof DAYS[number][0];
  weekend: typeof WEEKENDS[number][0];
  ends: typeof ENDS[number][0];
  until: string;
  count: string;
};

const two = (value: number) => String(value).padStart(2, "0");
export const clock = (at: Date) => `${two(at.getHours())}:${two(at.getMinutes())}`;
export const localDate = (at: Date) => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
const calendarDay = (date: string) => new Date(`${date}T12:00`);

const clocks = new Map<string, Intl.DateTimeFormat>();

function computerClock(zone?: string): (ScheduleClock & { time: (at: number) => string }) | undefined {
  if (!zone || zone === Intl.DateTimeFormat().resolvedOptions().timeZone) return;
  let format = clocks.get(zone);
  if (!format) {
    try {
      format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour12: false, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
    } catch {
      return;
    }
    clocks.set(zone, format);
  }
  const parts = (at: number) => Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
  const offset = (at: number) => {
    const p = parts(at);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute) - at;
  };
  return {
    day(at) {
      const p = parts(at);
      return new Date(p.year, p.month - 1, p.day, 12);
    },
    time(at) {
      const p = parts(at);
      return `${two(p.hour % 24)}:${two(p.minute)}`;
    },
    at(day, hours, minutes) {
      const wall = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes);
      const earlier = offset(wall - 86_400_000);
      const candidate = wall - earlier;
      const actual = offset(candidate);
      if (actual === earlier) return candidate;
      const adjusted = wall - actual;
      return offset(adjusted) === actual ? adjusted : candidate;
    },
  };
}

export const zoneNote = (zone: string | undefined) => (zone ? `Times are in ${zone}, your computer's time zone.` : null);

function customDraft(schedule: CustomSchedule | undefined, today: Date): CustomDraft {
  const start = schedule?.start ?? localDate(today);
  const date = calendarDay(start);
  const on = schedule?.on;
  return {
    unit: schedule?.unit ?? "month",
    interval: String(schedule?.interval ?? 1),
    start,
    time: schedule?.time ?? "09:00",
    weekdays: schedule?.weekdays ?? [date.getDay()],
    day: String(on && "day" in on ? on.day : date.getDate()),
    ordinal: on && "ordinal" in on ? on.ordinal : "date",
    weekday: on && "weekday" in on ? on.weekday : "weekday",
    weekend: schedule?.weekend ?? "keep",
    ends: schedule?.until ? "until" : schedule?.count ? "count" : "never",
    until: schedule?.until ?? localDate(new Date(Math.max(today.getFullYear(), date.getFullYear()) + 1, date.getMonth(), date.getDate())),
    count: String(schedule?.count ?? 3),
  };
}

export function repeatUnits(interval: string) {
  return UNITS.map((unit) => [unit, Number(interval) === 1 ? unit : `${unit}s`] as const);
}

/** Move default days with the start date and keep an explicit end date. */
export function startChange(custom: CustomDraft, start: string): Partial<CustomDraft> {
  const patch: Partial<CustomDraft> = { start };
  const before = calendarDay(custom.start);
  const after = calendarDay(start);
  if (!start || Number.isNaN(after.getTime())) return patch;
  if (!Number.isNaN(before.getTime())) {
    if (custom.day === String(before.getDate())) patch.day = String(after.getDate());
    if (custom.weekdays.length === 1 && custom.weekdays[0] === before.getDay()) patch.weekdays = [after.getDay()];
  }
  if (custom.ends !== "until" && custom.until < start) patch.until = localDate(new Date(after.getFullYear() + 1, after.getMonth(), after.getDate()));
  return patch;
}

export function startMonth(custom: CustomDraft) {
  const date = calendarDay(custom.start);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString("en", { month: "long" });
}

export function shiftWeekends(custom: CustomDraft) {
  return (custom.unit === "month" || custom.unit === "year") && (custom.ordinal === "date" || custom.weekday === "day");
}

function customSchedule(custom: CustomDraft): CustomSchedule {
  const { unit, start, time, ordinal, weekday, weekend } = custom;
  const schedule: CustomSchedule = { type: "custom", unit, interval: Number(custom.interval), start, time };
  if (unit === "week") schedule.weekdays = [...custom.weekdays].sort((a, b) => a - b);
  if (unit === "month" || unit === "year") {
    schedule.on = ordinal === "date" ? { day: Number(custom.day) } : { ordinal, weekday };
    if (shiftWeekends(custom) && weekend !== "keep") schedule.weekend = weekend;
  }
  if (custom.ends === "until") schedule.until = custom.until;
  if (custom.ends === "count") schedule.count = Number(custom.count);
  return schedule;
}

/**
 * A job's form: its title, what the agent does on each run, which way of
 * saying when is picked, what is set for each way, and whether it runs. Each
 * way keeps what was set for it while another is picked, and so does each
 * condition. `minutes` and `meetingMinutes` are as the person typed them.
 */
export type JobDraft = { title: string; what: string; kind: Schedule["type"]; time: string; weekdays: number[]; at: number; minutes: string; custom: CustomDraft; condition: Condition; gmailQuery: string; meetingMinutes: string; enabled: boolean };

/** A new job's form, or one's as it is now. A new one runs every day at nine, Once starts on the next hour but one, and Custom starts on today's date on the computer, in `zone`. */
export function jobDraft(job: Job | null, now = Date.now(), zone?: string): JobDraft {
  const hour = new Date(now);
  hour.setHours(hour.getHours() + 1, 0, 0, 0);
  const schedule = job?.schedule;
  const custom = customDraft(schedule?.type === "custom" ? schedule : undefined, computerClock(zone)?.day(now) ?? new Date(now));
  const draft: JobDraft = { title: job?.title ?? "", what: job?.what ?? "", kind: job?.schedule.type ?? "daily", time: "09:00", weekdays: WEEK, at: hour.getTime(), minutes: "60", custom, condition: job?.meeting_minutes ? "meeting" : job?.gmail_query ? "gmail" : "none", gmailQuery: job?.gmail_query ?? "", meetingMinutes: String(job?.meeting_minutes ?? 15), enabled: job?.enabled ?? true };
  if (schedule?.type === "daily") return { ...draft, time: schedule.time, weekdays: schedule.weekdays ?? WEEK };
  if (schedule?.type === "once") return { ...draft, at: schedule.at };
  if (schedule?.type === "every") return { ...draft, minutes: String(schedule.minutes) };
  return draft;
}

/** The schedule a form sets. A daily job that runs on all seven days names none, and its days are in their order by number, as the computer keeps them. */
export function draftSchedule(draft: JobDraft): Schedule {
  if (draft.kind === "custom") return customSchedule(draft.custom);
  if (draft.kind === "every") return { type: "every", minutes: Number(draft.minutes) };
  if (draft.kind === "once") return { type: "once", at: draft.at };
  return draft.weekdays.length === 7 ? { type: "daily", time: draft.time } : { type: "daily", time: draft.time, weekdays: [...draft.weekdays].sort((a, b) => a - b) };
}

/** A form's days with `day` picked, or not. The last day picked stays, as a job runs on one day at least. */
export function toggleDay(draft: Pick<JobDraft, "weekdays">, day: number): number[] {
  if (!draft.weekdays.includes(day)) return [...draft.weekdays, day];
  return draft.weekdays.length > 1 ? draft.weekdays.filter((each) => each !== day) : draft.weekdays;
}

function scheduleChanged(schedule: Schedule, job: Job | null) {
  return !job || JSON.stringify(schedule) !== JSON.stringify(draftSchedule(jobDraft(job)));
}

/**
 * What to save of a job's form: all of a new job, or what differs from `job`
 * as the form opened on it. What is left out stays as the computer has it, a
 * change made elsewhere meanwhile too. A schedule the job still has is left
 * out, so its next run stays as it was, however the job's days were set out
 * when it was saved. The computer says what is wrong with what is saved.
 */
export function jobChanges(draft: JobDraft, job: Job | null): Partial<JobFields> {
  const { title, what, enabled } = draft;
  const changes: Partial<JobFields> = job ? {} : { title, what, enabled };
  if (job && title !== job.title) changes.title = title;
  if (job && what !== job.what) changes.what = what;
  if (job && enabled !== job.enabled) changes.enabled = enabled;
  const schedule = draftSchedule(draft);
  if (scheduleChanged(schedule, job)) changes.schedule = schedule;
  const repeats = draft.kind !== "once";
  const query = repeats && draft.condition === "gmail" ? draft.gmailQuery.trim() || null : null;
  if (repeats && draft.condition === "gmail" && !query) throw new Error("Enter a Gmail search or choose None under Condition.");
  if (query !== (job?.gmail_query ?? null)) changes.gmail_query = query;
  const minutes = repeats && draft.condition === "meeting" ? Number(draft.meetingMinutes) : null;
  if (minutes !== null && !Number.isFinite(minutes)) throw new Error("Enter the number of minutes before the meeting.");
  if (minutes !== (job?.meeting_minutes ?? null)) changes.meeting_minutes = minutes;
  return changes;
}

/** Whether a form's job checks for something before each scheduled run, and runs only when the check finds it. */
export const draftChecks = (draft: JobDraft) => draft.kind !== "once" && (draft.condition === "meeting" || (draft.condition === "gmail" && !!draft.gmailQuery.trim()));

/** What a job's scheduled runs wait for, as its row says under its name, or null when they wait for nothing. */
export function conditionWords(job: Job): string | null {
  if (job.gmail_query) return `Gmail · ${job.gmail_query}`;
  if (job.meeting_minutes) return `Meetings · ${job.meeting_minutes} min before`;
  return null;
}

const PREVIEW_LIMIT = 500;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * The next runs a form's Custom schedule makes, by the computer's clock in
 * `zone`, as the computer will run them: how many are left, the last of them,
 * or what is wrong with it. `job` is the job as the form opened on it.
 */
export function schedulePreview(draft: JobDraft, job: Job | null, zone?: string, now = Date.now()) {
  const computer = computerClock(zone);
  const runWhen = (at: number) => {
    const date = computer?.day(at) ?? new Date(at);
    return `${WEEKDAYS[date.getDay()]} ${localDate(date)} · ${computer?.time(at) ?? clock(date)}`;
  };
  const schedule = draftSchedule(draft);
  const changed = scheduleChanged(schedule, job);
  const checks = draftChecks(draft);
  const title = !draft.enabled ? "Schedule preview (paused)" : checks ? "Upcoming checks" : "Upcoming runs";
  const problem = scheduleProblem(schedule, now);
  const dates: string[] = [];
  if (problem) return { title, problem, dates, remaining: null };
  const runs = changed ? 0 : job?.scheduled_runs ?? 0;
  const { count, until }: Partial<CustomSchedule> = schedule.type === "custom" ? schedule : {};
  const limit = count || until ? PREVIEW_LIMIT : 3;
  let after = now;
  let left = 0;
  for (; left < limit; left++) {
    const next = nextRun(schedule, after, runs + left, computer);
    if (next === null) break;
    if (dates.length < 3) dates.push(runWhen(next));
    after = next;
  }
  const last = left && left < limit && !(checks && count) ? `, the last on ${runWhen(after)}` : "";
  let remaining: string | null = null;
  if (count) {
    const restarts = changed && job?.schedule.type === "custom" && !!job.schedule.count && !!job.scheduled_runs;
    if (runs >= count) remaining = `All ${plural(count, "run")} done`;
    else remaining = `${restarts ? "Saving restarts the count. " : ""}${runs ? `${count - runs} of ${count} runs` : plural(count, "run")} left${last}${checks ? `. Only checks that find ${draft.condition === "meeting" ? "a meeting" : "mail"} count` : ""}`;
  } else if (last) remaining = `${plural(left, checks ? "check" : "run")} left${last}`;
  const resumed = draft.enabled && job?.enabled === false;
  return { title, problem: (changed || resumed) && !dates.length ? "This schedule has no runs left. Pick a new schedule." : null, dates, remaining };
}

/** Where a job's next run stands, as its row says: paused, nothing to come, or when. */
export function nextWords(job: Job, now = Date.now()): string {
  if (!job.enabled) return "Paused";
  if (job.next_at === null) return "Not scheduled";
  return `${conditionWords(job) ? "Next check" : "Next"} ${nextTime(job.next_at, now)}`;
}

export function missingJobId(agentId: string, messages: Message[], about: About | undefined) {
  const known = new Set(about?.jobs.map((job) => job.id));
  for (const work of about?.work ?? []) known.add(work.id);
  return messages.findLast((message) =>
    message.sender === "agent" && message.agent_id === agentId && message.job_id && message.job_id !== message.reply_to && !isSuggestion(message) && !known.has(message.job_id)
  )?.job_id;
}

export function agenda(jobs: Job[], now = Date.now()) {
  const failed: Job[] = [];
  const running: Job[] = [];
  const days = new Map<string, Job[]>();
  const finished: Job[] = [];
  const paused: Job[] = [];
  for (const job of [...jobs].sort((a, b) => (a.next_at ?? Infinity) - (b.next_at ?? Infinity))) {
    if (!job.enabled) paused.push(job);
    else if (job.last_run_status === "failed") failed.push(job);
    else if (job.next_at !== null) {
      const title = nextDay(job.next_at, now);
      const day = days.get(title) ?? [];
      day.push(job);
      days.set(title, day);
    } else if (job.last_run_status === "running") running.push(job);
    else finished.push(job);
  }
  return [
    { title: "Needs attention", jobs: failed, timed: false },
    { title: "Running", jobs: running, timed: false },
    ...Array.from(days, ([title, jobs]) => ({ title, jobs, timed: true })),
    { title: "Not scheduled", jobs: finished, timed: false },
    { title: "Paused", jobs: paused, timed: false },
  ].filter((group) => group.jobs.length);
}

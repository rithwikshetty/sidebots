import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { AppleTool } from "./apple.ts";
import { CONNECTIONS, type Question } from "./contract.ts";

export type Interval = { start: number; end: number };
type Source = { account: string; calendar: string };
type Event = Interval & { title: string; allDay: boolean; id: string; revision: string };
type Response = {
  error?: string;
  sources?: (Source & { provider: string; name: string; accountName: string })[];
  more?: boolean;
  duplicate?: boolean;
  accountName?: string;
  name?: string;
  event?: Event;
  events?: Event[];
  busy?: Interval[];
  id?: string;
};
export type CalendarRunner = (request: Record<string, unknown>, signal?: AbortSignal) => Promise<Response>;
export type GoogleBusy = (source: Source, range: Interval) => Promise<Interval[]>;

const execute = promisify(execFile);
export const runCalendar: CalendarRunner = async (request, signal) => {
  const helper = join(import.meta.dirname, "../../bin/apple-calendar");
  const bundled = existsSync(helper);
  const execution = execute(bundled ? helper : "/usr/bin/swift", bundled ? [] : [join(import.meta.dirname, "apple-calendar.swift")], {
    signal, timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
  });
  execution.child.stdin!.on("error", () => {}).end(JSON.stringify(request));
  const result = JSON.parse((await execution).stdout) as Response;
  if (result.error) throw new Error(result.error);
  return result;
};

const identifier = z.string().trim().min(1);
const source = {
  account: identifier.describe("Exact Apple source ID from apple_calendar_list"),
  calendar: identifier.describe("Exact Apple calendar ID under that source. Never use a name."),
};
const event = { ...source, id: identifier.describe("Event ID from apple_calendar_events") };
const existing = { ...event, revision: identifier.describe("Revision from the latest read of this event") };
const time = z.union([z.iso.date(), z.iso.datetime({ local: true, offset: true }), z.iso.datetime({ offset: true, precision: -1 })]);
const when = {
  start: time.describe("ISO time with offset or in the Mac's time zone, or YYYY-MM-DD for all day"),
  end: time.describe("Exclusive end, in the same format. For all day give the day after the last day."),
};
const searchWindow = { from: time, to: time };
const coverage = "Only the selected calendars are covered. A shared calendar shows entries on it, not any person's full availability. Sharing and sync completeness are unknown. Report missing calendars or people.";
const selection = z.object({ provider: z.enum(["apple", "google"]), account: identifier, calendar: identifier });
const availability = {
  ...searchWindow,
  calendars: z.array(selection).min(1).max(20).describe("Explicit selections only. Use apple_calendar_list IDs for apple, or a connected account email and exact calendar_list ID for google."),
};

function range(start: string, end: string, search: boolean) {
  const allDay = start.length === 10;
  if (!search && allDay !== (end.length === 10)) throw new Error("Use two dates or two times.");
  const at = (value: string) => {
    const local = value.length === 10 ? value + "T00:00" : value;
    const date = new Date(local);
    if (!Number.isFinite(date.getTime()) || (!/(Z|[+-]\d\d:\d\d)$/.test(local) && date.getHours() !== Number(local.slice(11, 13)))) {
      throw new Error("Invalid local time. Give an ISO time with an explicit offset.");
    }
    return date.getTime();
  };
  const interval = { start: at(start), end: at(end), allDay };
  if (interval.end <= interval.start) throw new Error("The end must be after the start.");
  if (search && interval.end - interval.start > 366 * 86_400_000) throw new Error("Search at most 366 days at a time.");
  return interval;
}

const writes = {
  apple_calendar_add_event: { action: "add", input: { ...source, ...when, title: identifier, place: z.string().optional(), notes: z.string().optional() } },
  apple_calendar_move_event: { action: "move", input: { ...existing, ...when } },
  apple_calendar_remove_event: { action: "remove", input: existing },
} as const;

function writeRequest(tool: keyof typeof writes, input: unknown) {
  const { action, input: shape } = writes[tool];
  const data = z.object(shape).parse(input);
  return { ...data, action, ...("start" in data ? range(data.start, data.end, false) : {}) };
}

export function localEventTime(from: Date, to: Date, allDay: boolean) {
  const date = { weekday: "short", day: "numeric", month: "short", year: "numeric" } as const;
  if (allDay) {
    to.setDate(to.getDate() - 1);
    return `${new Intl.DateTimeFormat("en-GB", date).formatRange(from, to)}, all day`;
  }
  return new Intl.DateTimeFormat("en-GB", { ...date, hour: "numeric", minute: "2-digit", hour12: true }).formatRange(from, to);
}

export async function calendarQuestion(tool: string, input: Record<string, unknown>, run: CalendarRunner, signal: AbortSignal): Promise<Question> {
  if (!Object.hasOwn(writes, tool)) throw new Error("Unknown calendar action.");
  const request = writeRequest(tool as keyof typeof writes, input);
  const { name, accountName, event, duplicate } = await run({ ...request, preview: true }, signal);
  if (!name || !accountName || (request.action !== "add" && !event)) throw new Error("Couldn't confirm the calendar and event.");
  const facts: Question["facts"] = [["Calendar", name], ["Account", accountName]];
  if (duplicate) facts.push(["Calendar ID", request.calendar]);
  if (event) facts.push([request.action === "move" ? "From" : "When", localEventTime(new Date(event.start), new Date(event.end), event.allDay)]);
  if (request.start !== undefined && request.end !== undefined) {
    facts.push([event ? "To" : "When", localEventTime(new Date(request.start), new Date(request.end), !!request.allDay)]);
  }
  if (input.place) facts.push(["Place", String(input.place)]);
  if (input.notes) facts.push(["Notes", "See details"]);
  const action = { add: "Add", move: "Move", remove: "Remove" }[request.action];
  return { kind: "tool", title: CONNECTIONS.apple_calendar.name, what: `${action} “${event?.title ?? input.title}”?`, facts, detail: JSON.stringify(input, null, 2) };
}

async function combined(input: z.infer<z.ZodObject<typeof availability>>, run: CalendarRunner, google: GoogleBusy, signal?: AbortSignal) {
  const { start, end } = range(input.from, input.to, true);
  const intervals: Interval[] = [];
  const missing: number[] = [];
  for (const [index, { provider, ...source }] of input.calendars.entries()) {
    signal?.throwIfAborted();
    try {
      const busy = provider === "google" ? await google(source, { start, end }) : (await run({ action: "busy", ...source, start, end }, signal)).busy;
      if (!busy || !busy.every((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end >= item.start)) throw new Error("Missing intervals");
      for (const item of busy) {
        const clipped = { start: Math.max(start, item.start), end: Math.min(end, item.end) };
        if (clipped.start < clipped.end) intervals.push(clipped);
      }
    } catch {
      signal?.throwIfAborted();
      missing.push(index + 1);
    }
  }
  const merged: Interval[] = [];
  for (const item of intervals.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && last.end >= item.start) last.end = Math.max(last.end, item.end);
    else merged.push(item);
  }
  const iso = (time: number) => new Date(time).toISOString();
  return JSON.stringify({
    coverage, checked: input.calendars.length - missing.length, missingSelections: missing,
    warning: missing.length ? "Incomplete coverage. Missing selections by position, starting at 1. Do not infer free time." : undefined,
    busy: merged.map(({ start, end }) => ({ start: iso(start), end: iso(end) })),
  });
}

export const CALENDAR_TOOLS: AppleTool[] = [
  {
    connection: "apple_calendar", name: "apple_calendar_list", input: {},
    description: "List Apple Calendar sources on this Mac, including iCloud, with account and calendar IDs and write access. Ask which to use when names match. " + coverage,
    run: async (_, { runCalendar }, signal) => JSON.stringify({ ...await runCalendar({ action: "list" }, signal), coverage }),
  },
  {
    connection: "apple_calendar", name: "apple_calendar_events", input: { ...source, ...searchWindow },
    description: "Read events on one Apple calendar, including occurrences. Times are UTC, all-day boundaries use the Mac's time zone. If more, narrow the range. For availability use apple_calendar_availability.",
    run: async (input, { runCalendar }, signal) => {
      const { from, to, ...ids } = z.object({ ...source, ...searchWindow }).parse(input);
      return read(await runCalendar({ ...ids, action: "events", ...range(from, to, true) }, signal));
    },
  },
  {
    connection: "apple_calendar", name: "apple_calendar_event", input: event,
    description: "Read one non-repeating Apple Calendar event in full, with its current revision.",
    run: async (input, { runCalendar }, signal) => read(await runCalendar({ ...z.object(event).parse(input), action: "event" }, signal)),
  },
  ...Object.entries(writes).map(([name, { action, input }]): AppleTool => ({
    connection: "apple_calendar", name, input, checked: "acts",
    description: `Apple Calendar: ${action} one event${action === "move" ? " to a new time on the same calendar" : ""}. Use exact IDs. Never change repeating events or invitations.`,
    run: async (data, { runCalendar }, signal) => {
      const request = writeRequest(name as keyof typeof writes, data);
      const result = await runCalendar(request, signal);
      return JSON.stringify({ action, provider: "apple", account: request.account, calendar: request.calendar, accountName: result.accountName, name: result.name, id: result.id ?? data.id });
    },
  })),
  {
    connection: "apple_calendar", name: "apple_calendar_availability", input: availability,
    description: "Combine busy times in UTC across explicitly selected Mac and optionally Google calendars without event details. " + coverage,
    run: async (input, { runCalendar, googleBusy }, signal) => combined(z.object(availability).parse(input), runCalendar, googleBusy, signal),
  },
];

function read(result: Response) {
  const time = (at: number, allDay: boolean) => {
    const date = new Date(at);
    if (!allDay) return date.toISOString();
    return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  };
  const format = (item: Event) => ({ ...item, start: time(item.start, item.allDay), end: time(item.end, item.allDay) });
  return JSON.stringify({ ...result, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, events: result.events?.map(format), event: result.event && format(result.event), coverage });
}

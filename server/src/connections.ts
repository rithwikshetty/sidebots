// The apps outside Sidebots that a person's agents use as them: how the person
// signs in to each, and the tools it gives their agents. An app whose maker
// runs a server that gives its tools, as MCP, has no tools here, and neither
// does a server the person added by its address: the provider a turn runs on
// reads the server's tools and uses them, through a gateway on this computer
// that asks the server as the person. Local macOS apps run on this Mac without OAuth.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { chooseWorkbook, useWorkbook, WORKBOOK_TOOLS, type Ask, editCells, cellQuestion, row, column } from "./workbook.ts";
import { z } from "zod";
import { calendarQuestion as appleCalendarQuestion, localEventTime, runCalendar as nativeCalendar, type CalendarRunner, type GoogleBusy, type Interval } from "./apple-calendar.ts";
import { APPLE_TOOLS, appleQuestion as buildAppleQuestion, extractPdfText, isMac, probeLocalAccess, runOsascript, type JxaRunner, type LocalConnection } from "./apple.ts";
import { CONNECTIONS, SERVER_LOGO, SERVER_NAME_CHARS, SIGN_IN, SIGN_IN_MS, SIGN_IN_REDIRECT, clockInZone, isServer, signInReply, type Connected, type Connection, type ConnectionId, type Question, type ServerId, type SignIn } from "./contract.ts";
import { extractZipEntry, listZipEntries } from "./zip.ts";
import { createGateway, discover, greet, publicAddress, reachPublic, register, type Reach } from "./mcp.ts";
import type { Store, ConditionCheck, Device, Kept, McpServer } from "./store.ts";

/** What a maker's token address answers when it grants: a token that works for `expires_in` seconds, or until it is refused when the maker doesn't say, the one that outlasts it, what they let their holder do, and who signed in: to Google and Microsoft, in `id_token`, and to Notion, the workspace they chose. */
type Granted = { access_token: string; expires_in?: number; refresh_token?: string; scope?: string; id_token?: string; workspace_name?: string };
type Refused = { error: string; error_description?: string };

/** The tool servers a turn can use, by connection: what each is called, its address at the gateway, and the turn's pass to it. */
export type Servers = Record<string, { name: string; url: string; token: string }>;
/** The servers one turn uses. `allowed` says which the agent may use now, each with what changes when its sign-in does. The pass ends with `close`. */
export type Served = { servers(): Promise<Servers>; allowed(): Record<string, string>; close(): void };

const NOTION = "https://mcp.notion.com/mcp";
const NOTION_READS = new Set([
  "notion-search", "notion-fetch", "notion-get-context", "notion-get-comments", "notion-get-users", "notion-get-teams",
  "notion-query-data-sources", "notion-query-meeting-notes", "notion-list-pages", "notion-list-page-backlinks", "notion-get-file-content",
  "notion-calendar-list-calendars", "notion-calendar-list-events", "notion-calendar-search-events",
  "notion-calendar-list-coworkers-events", "notion-calendar-list-contacts", "notion-calendar-list-calendar-resources",
]);
type ApproveCall = (server: string, name: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<string | null>;
const LOCAL_ACCOUNT = "On this Mac";

/**
 * How a person signs in with an app's maker: OAuth's authorization code flow
 * with PKCE, which is how an app that can keep no secret signs in.
 */
type SignInWith = {
  name: string;
  authorize: string;
  issuer: string;
  asks: Record<string, string>;
  token: string;
  scopes: string[];
  resource?: string;
  account(granted: Granted): { account?: string; identity?: string };
  redirect(client: string): string;
};

function claims(granted: Granted): { email?: string; preferred_username?: string; tid?: string; oid?: string } {
  return JSON.parse(Buffer.from(granted.id_token?.split(".")[1] ?? "", "base64url").toString() || "{}");
}

const MICROSOFT_ID = z.object({ tid: z.guid(), oid: z.guid() });

function microsoftIdentity(user: ReturnType<typeof claims>): string {
  const parsed = MICROSOFT_ID.safeParse(user);
  if (!parsed.success) throw new Error("Microsoft didn't identify the tenant and user. Sign in with a work account.");
  return `${parsed.data.tid}:${parsed.data.oid}`.toLowerCase();
}

const MAKERS: Record<keyof typeof SIGN_IN, SignInWith> = {
  google: {
    ...SIGN_IN.google,
    // Offline access has Google grant a token that lasts, and asking for consent has it grant one at every sign-in, not only the first.
    asks: { access_type: "offline", prompt: "consent" },
    token: "https://oauth2.googleapis.com/token",
    scopes: ["openid", "email"],
    // The id token names the account. It comes straight from Google, so there is no signature to check.
    account: (granted) => ({ account: claims(granted).email }),
  },
  microsoft: {
    ...SIGN_IN.microsoft,
    asks: { prompt: "select_account", response_mode: "query" },
    token: "https://login.microsoftonline.com/organizations/oauth2/v2.0/token",
    scopes: ["openid", "profile", "email", "offline_access"],
    account: (granted) => {
      const user = claims(granted);
      const account = user.email?.trim() || user.preferred_username?.trim();
      if (!account) throw new Error("Microsoft didn't identify the account. Sign in with a work account.");
      return { account, identity: microsoftIdentity(user) };
    },
  },
  notion: {
    ...SIGN_IN.notion,
    asks: {},
    token: "https://mcp.notion.com/token",
    scopes: ["default"],
    resource: NOTION,
    // Notion names the workspace the person signed in to, and not the person.
    account: (granted) => ({ account: granted.workspace_name }),
  },
};
type Maker = keyof typeof MAKERS;
/** Where tokens for a connection are asked for: its maker's address, or the one a server the person added named. */
type Granter = { name: string; token: string; resource?: string; ask: (url: string, asked: { method: string; redirect: "error"; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<Response> };

/** Something a tool can't do, in words the agent reads. Carries optional HTTP status and API error reasons when returned by an upstream app. */
class Told extends Error {
  status?: number;
  reasons: string[];
  constructor(message: string, status?: number, reasons: string[] = []) {
    super(message);
    this.status = status;
    this.reasons = reasons;
  }
}

type CallRequest = { method?: string; body?: unknown; rawBody?: BodyInit; headers?: Record<string, string>; text?: true; bytes?: true };
type Call = { <Said>(url: string, request?: CallRequest): Promise<Said>; account: string };
type Read = { words: string; cut: boolean };
/** What a job's check found: what to keep of it for the next check, and what is new for a run to read. */
export type Checked = { check: ConditionCheck; fresh: string[] };
type Binary = { bytes: Uint8Array; cut: boolean; contentType: string };
type ToolContext = { canWriteDrive?: boolean; ask?: Ask; notify?: (words: string) => void; account?: string; agentHome?: string; signal?: AbortSignal; extractPdf?: typeof extractPdfText; checkAllowed?: (connection?: Connection) => string | null };

const READ_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_BYTES = 25 * 1024 * 1024;

async function bytesIn(response: Response, limit = READ_BYTES): Promise<Binary> {
  const chunks: Uint8Array[] = [];
  let had = 0;
  const reader = response.body?.getReader();
  while (reader && had <= limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    had += value.length;
  }
  await reader?.cancel().catch(() => undefined);
  return {
    bytes: new Uint8Array(Buffer.concat(chunks).subarray(0, limit)),
    cut: had > limit,
    contentType: response.headers.get("content-type") ?? "",
  };
}

async function wordsIn(response: Response): Promise<Read> {
  const { bytes, cut } = await bytesIn(response, READ_BYTES);
  // A cut can split a character, which then reads as one that can't be shown.
  return { words: new TextDecoder().decode(bytes).replace(/\uFFFD$/, ""), cut };
}

function saveAttachment(agentHome: string | undefined, rawName: string, data: Uint8Array): string {
  if (!agentHome) throw new Told("No agent folder is available to save this file.");
  const homeReal = realpathSync(agentHome);
  const dir = join(homeReal, "attachments");
  mkdirSync(dir, { recursive: true });
  const stat = lstatSync(dir);
  const dirReal = realpathSync(dir);
  const rel = relative(homeReal, dirReal);
  if (!stat.isDirectory() || stat.isSymbolicLink() || rel.startsWith("..") || rel.includes("..")) {
    throw new Told("The agent's attachments folder is unavailable.");
  }
  const cleaned = basename(rawName || "file").replace(/[^\w.-]+/g, "_").replace(/^\.+/, "") || "file";
  const ext = extname(cleaned);
  const stem = ext ? cleaned.slice(0, -ext.length) : cleaned;
  for (let i = 1; i <= 1000; i++) {
    const candidate = i === 1 ? cleaned : `${stem}-${i}${ext}`;
    try {
      writeFileSync(join(dirReal, candidate), data, { flag: "wx", mode: 0o600 });
      return `attachments/${candidate}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
  }
  throw new Told("Couldn't find a free filename in attachments/.");
}

type AppTool<Input extends z.ZodRawShape = z.ZodRawShape> = {
  name: string;
  description: string;
  checked?: "acts";
  input: Input;
  run(input: z.infer<z.ZodObject<Input>>, call: Call, context: ToolContext): Promise<string>;
};
const define = <Input extends z.ZodRawShape>(tool: AppTool<Input>): AppTool => tool as AppTool;

const ACCOUNT = {
  account: z.string().optional().describe("Which connected account to use, by email address. Leave out for the default account."),
};

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAIL_CHARS = 40_000;
type Part = {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: Part[];
};
type Mail = { id: string; threadId: string; internalDate?: string; labelIds?: string[]; snippet?: string; payload?: Part };

const header = (mail: Mail, name: string) => mail.payload?.headers?.find((each) => each.name.toLowerCase() === name.toLowerCase())?.value ?? "";
const headers = (mail: Mail, names: string[]) => names.flatMap((name) => (header(mail, name) ? [`${name}: ${header(mail, name)}`] : []));
const everyPart = (part: Part): Part[] => [part, ...(part.parts ?? []).flatMap(everyPart)];
const unescaped = (text: string) =>
  text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
const wordsOn = (html: string) =>
  unescaped(
    html
      .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
      // A link keeps the address it goes to, and the cells of a row stay apart.
      .replace(/<a(?=\s)[^>]*?\shref=(?:"(https?:[^"]+)"|'(https?:[^']+)')[^>]*>([\s\S]*?)<\/a>/gi, (_, double: string | undefined, single: string | undefined, text: string) => `${text} (${double ?? single})`)
      .replace(/<\/t[dh]>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

function mailWords(mail: Mail): string {
  const parts = everyPart(mail.payload ?? {}).filter((part) => !part.filename && part.body?.data);
  const read = (type: string) => parts.filter((part) => part.mimeType === type).map((part) => Buffer.from(part.body!.data!, "base64url").toString().trim()).filter(Boolean).join("\n\n") || undefined;
  const page = read("text/html");
  const words = read("text/plain") ?? (page ? wordsOn(page) : "");
  return limitedMail(words);
}

function limitedMail(words: string) {
  return words.length > MAIL_CHARS ? `${words.slice(0, MAIL_CHARS)}\n\nThe mail goes on past here.` : words;
}

/** A search with each day it looks before or after as the instant that day starts by this machine's clock. Gmail reads a day alone as one that starts at midnight in California. */
const byThisClock = (query: string) =>
  query.replace(/\b(after|before|newer|older):(\d{4})[/-](\d{1,2})[/-](\d{1,2})\b/gi, (_, word: string, year: string, month: string, day: string) => `${word}:${Math.floor(new Date(Number(year), Number(month) - 1, Number(day)).getTime() / 1000)}`);
const searchMail = (call: Call, query: string, most: number) =>
  call<{ messages?: { id: string; threadId: string }[]; nextPageToken?: string }>(`${GMAIL}/messages?${new URLSearchParams({ q: byThisClock(query), maxResults: String(most) })}`);
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();
const subjectLine = (subject: string) => (/^[\x20-\x7e]*$/.test(oneLine(subject)) ? oneLine(subject) : `=?UTF-8?B?${Buffer.from(oneLine(subject)).toString("base64")}?=`);

async function buildRawMail(call: Call, input: { to: string[]; subject?: string; body: string; cc?: string[]; answers?: string }) {
  if (input.to.length === 0) throw new Told("Say who the mail goes to.");
  const answered = input.answers
    ? await call<Mail>(`${GMAIL}/messages/${encodeURIComponent(input.answers)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject`)
    : undefined;
  const id = answered && header(answered, "Message-ID");
  // Gmail keeps an answer in a thread only under the subject of the mail it answers.
  const about = answered ? header(answered, "Subject").replace(/^(?!re:)/i, "Re: ") : input.subject;
  if (!about) throw new Told("Say the mail's subject.");
  const head = [
    `To: ${input.to.map(oneLine).join(", ")}`,
    ...(input.cc?.length ? [`Cc: ${input.cc.map(oneLine).join(", ")}`] : []),
    `Subject: ${subjectLine(about)}`,
    ...(id ? [`In-Reply-To: ${id}`, `References: ${[header(answered, "References"), id].filter(Boolean).join(" ")}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
  ];
  const raw = `${head.join("\r\n")}\r\n\r\n${Buffer.from(input.body).toString("base64").replace(/.{76}/g, "$&\r\n")}`;
  return { raw: Buffer.from(raw).toString("base64url"), threadId: answered?.threadId, subject: about };
}

function isInsufficientScope(error: unknown): boolean {
  if (!(error instanceof Told) || error.status !== 403) return false;
  if (error.reasons.some((r) => r === "ACCESS_TOKEN_SCOPE_INSUFFICIENT" || r === "insufficientPermissions")) return true;
  return /insufficient authentication scopes|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(error.message);
}

function scopeHint(connection: "gmail" | "drive", error: unknown): never {
  if (isInsufficientScope(error)) {
    const label = connection === "gmail" ? "drafting and triaging mail" : "creating files in Google Drive";
    throw new Told(`${CONNECTIONS[connection].name} was connected without permission for ${label}. Call \`connect\` with \`${connection}\` and \`reconnect: true\` so the person can reconnect the same Google account with updated access.`);
  }
  throw error;
}

const CALENDAR = "https://www.googleapis.com/calendar/v3";
const EVENTS_MOST = 50;
const NOTES_CHARS = 300;
type Calendar = { id: string; timeZone?: string; summary?: string; summaryOverride?: string; primary?: boolean; selected?: boolean; accessRole?: string };
const nameOf = (calendar: Calendar) => calendar.summaryOverride ?? calendar.summary ?? "(No name)";
const readOnly = (calendar: Calendar) => calendar.accessRole === "reader" || calendar.accessRole === "freeBusyReader";
const OWN: Calendar = { id: "primary", primary: true };
async function calendarsOf(call: Call) {
  const calendars: Calendar[] = [];
  const query = new URLSearchParams({ maxResults: "250" });
  for (;;) {
    const page = await call<{ items?: Calendar[]; nextPageToken?: string }>(`${CALENDAR}/users/me/calendarList?${query}`);
    calendars.push(...page.items ?? []);
    if (!page.nextPageToken) return calendars;
    query.set("pageToken", page.nextPageToken);
  }
}

async function calendarNamed(call: Call, named?: string): Promise<Calendar> {
  const wanted = named?.trim();
  if (!wanted || wanted === OWN.id) return OWN;
  const calendars = await calendarsOf(call);
  const called = calendars.filter((calendar) => nameOf(calendar).toLowerCase() === wanted.toLowerCase());
  const found = calendars.find((calendar) => calendar.id === wanted) ?? (called.length === 1 ? called[0] : undefined);
  if (!found) throw new Told(`The person has no one calendar called ${wanted}. Their calendars: ${calendars.map((calendar) => `${nameOf(calendar)} (id ${calendar.id})`).join(", ")}.`);
  return found;
}
const eventsOf = (calendar: Calendar) => `${CALENDAR}/calendars/${encodeURIComponent(calendar.id)}/events`;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
type Moment = { date?: string | null; dateTime?: string | null };
type Event = {
  id: string;
  // The same for every calendar's copy of an event, and for every time of one that repeats.
  iCalUID?: string;
  summary?: string;
  location?: string;
  description?: string;
  htmlLink?: string;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  recurringEventId?: string;
  start?: Moment;
  end?: Moment;
  attendees?: { email: string; responseStatus?: string; self?: boolean }[];
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function instant(time: string, name: string): string {
  const at = new Date(DAY.test(time) ? `${time}T00:00` : time);
  if (Number.isNaN(at.getTime())) throw new Told(`${name} must be a time such as 2026-11-16T17:00.`);
  return at.toISOString();
}
const moment = (time: string, name: string) => (DAY.test(time) ? { date: time, dateTime: null } : { date: null, dateTime: instant(time, name) });
type EventChanges = { title?: string; start?: string; end?: string; place?: string; notes?: string; guests?: string[] };
const eventOf = ({ title, start, end, place, notes, guests }: EventChanges) => ({
  ...(title !== undefined && { summary: title }),
  ...(start !== undefined && { start: moment(start, "start") }),
  ...(end !== undefined && { end: moment(end, "end") }),
  ...(place !== undefined && { location: place }),
  ...(notes !== undefined && { description: notes }),
  ...(guests !== undefined && { attendees: guests.map((email) => ({ email })) }),
});
const eventOn = (call: Call, on: Calendar, id: string) => call<Event>(`${eventsOf(on)}/${encodeURIComponent(id)}?${new URLSearchParams({ timeZone: zone() })}`);

function eventTime(start?: Moment, end?: Moment) {
  if (!start || !end) return "Time unavailable";
  const from = new Date(start.dateTime ?? `${start.date}T00:00`);
  const to = new Date(end.dateTime ?? `${end.date}T00:00`);
  return localEventTime(from, to, !!(start.date && end.date));
}

const starts = (event: Event) => Date.parse(event.start?.dateTime ?? `${event.start?.date}T00:00`);
const declined = (event: Event) => event.attendees?.some((guest) => guest.self && guest.responseStatus === "declined");
/** The time in a meeting's id as a job's check keeps it: the event's own id, a space, and when it starts or ended. */
const timeIn = (id: string) => Number(id.slice(id.lastIndexOf(" ") + 1));
const eventLines = (event: Event, calendar: Calendar, notes = NOTES_CHARS) => {
  const join = event.hangoutLink ?? event.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")?.uri;
  return [
    `id ${event.id}`,
    !calendar.primary && `Calendar: ${nameOf(calendar)}, id ${calendar.id}${readOnly(calendar) ? ", read only" : ""}`,
    event.summary ?? "(No title)",
    `${event.start?.dateTime ?? event.start?.date} to ${event.end?.dateTime ?? event.end?.date}`,
    event.recurringEventId && "One time of an event that repeats. Changing or removing it leaves the other times as they are.",
    event.location && `At ${event.location}`,
    join && `Join at ${join}`,
    event.attendees?.length && `With ${event.attendees.map((guest) => `${guest.email} (${guest.self && calendar.primary ? "the person, " : ""}${guest.responseStatus ?? "needsAction"})`).join(", ")}`,
    event.description && (event.description.length > notes ? `${event.description.slice(0, notes - 1)}…` : event.description),
  ]
    .filter(Boolean)
    .join("\n");
};

async function eventsBetween(call: Call, since: string, until: string, text?: string, calendar?: string) {
  const asked = new URLSearchParams({ timeMin: since, timeMax: until, timeZone: zone(), singleEvents: "true", orderBy: "startTime", maxResults: String(EVENTS_MOST), ...(text && { q: text }) });
  const named = calendar?.trim() ? await calendarNamed(call, calendar) : undefined;
  const calendars = named ? [named] : await calendarsOf(call);
  const looked = named ? calendars : calendars.filter((each) => each.selected);
  const answers = await Promise.allSettled(looked.map((on) => call<{ items?: Event[]; nextPageToken?: string }>(`${eventsOf(on)}?${asked}`)));
  const failed = answers.flatMap((answer, at) => (answer.status === "rejected" ? [{ on: looked[at], why: answer.reason as unknown }] : []));
  if (failed.length && failed.length === looked.length) throw failed[0].why;
  const found = answers.flatMap((answer, at) => (answer.status === "fulfilled" ? [{ on: looked[at], ...answer.value }] : []));
  // Deduplicate shared events appearing across multiple calendars (preferring the person's primary calendar copy).
  const told = new Set<string>();
  const events = found
    .sort((one, other) => Number(other.on.primary ?? false) - Number(one.on.primary ?? false))
    .flatMap(({ on, items = [] }) => items.map((event) => ({ event, on })))
    .filter(({ event }) => !event.start?.date || (starts(event) < Date.parse(until) && Date.parse(`${event.end?.date}T00:00`) > Date.parse(since)))
    .filter(({ event }) => {
      const one = `${event.iCalUID ?? event.id} ${starts(event)}`;
      return !told.has(one) && told.add(one);
    })
    .sort((one, other) => starts(one.event) - starts(other.event));
  const more = events.length > EVENTS_MOST || found.some((look) => look.nextPageToken);
  const unticked = calendars.filter((each) => !looked.includes(each)).map((each) => {
    const name = nameOf(each);
    const duplicate = calendars.some((other) => other !== each && nameOf(other).toLowerCase() === name.toLowerCase());
    return duplicate ? `${name} (id ${each.id})` : name;
  });
  return { events: events.slice(0, EVENTS_MOST), more, failed, unticked };
}

async function googleBusyTimes(call: Call, calendar: string, range: Interval) {
  const on = (await calendarsOf(call)).find((each) => each.id === calendar);
  if (!on) throw new Error("Missing calendar.");
  const query = new URLSearchParams({
    timeMin: new Date(range.start).toISOString(), timeMax: new Date(range.end).toISOString(),
    singleEvents: "true", maxResults: "2500", fields: "nextPageToken,timeZone,items(start,end,transparency,status,attendees(self,responseStatus))",
  });
  const page = await call<{ timeZone?: string; items?: (Event & { transparency?: string; status?: string })[]; nextPageToken?: string }>(`${eventsOf(on)}?${query}`);
  if (page.nextPageToken || !page.items) throw new Error("Incomplete calendar.");
  const timeZone = on.timeZone ?? page.timeZone;
  const clock = timeZone && clockInZone(timeZone);
  const boundary = (moment?: Moment) => {
    if (moment?.dateTime) return Date.parse(moment.dateTime);
    if (!moment?.date || !clock) throw new Error("Missing all-day date or calendar time zone.");
    return clock.instant(Date.parse(moment.date));
  };
  return page.items.filter((item) => item.transparency !== "transparent" && item.status !== "cancelled" && !declined(item))
    .map((item) => ({ start: boundary(item.start), end: boundary(item.end) }));
}

const EVENT_PARTS = {
  place: z.string().optional().describe("Where it is"),
  notes: z.string().optional().describe("What the event says about itself"),
  guests: z.array(z.string()).optional().describe("Who is invited, each an email address. Google mails each of them the invitation."),
};
const WHEN = "as YYYY-MM-DDTHH:MM by this machine's clock, or as YYYY-MM-DD for an event that takes whole days";
const ON = {
  calendar: z.string().optional().describe("The calendar the event is on: its id or its name, as calendar_events and calendar_list give them. Leave it out for the person's own calendar."),
  ...ACCOUNT,
};

const DRIVE = "https://www.googleapis.com/drive/v3";
const DRIVE_PROBE = `${DRIVE}/files?pageSize=1&fields=files(id)`;
class DriveProblem extends Told {}

async function refusal(response: Response, name: string, url: string): Promise<Told> {
  if (name === CONNECTIONS.drive.name && response.status === 401) {
    await response.body?.cancel().catch(() => undefined);
    return new DriveProblem("Google Drive rejected the sign-in. Retry or reconnect this account in Settings → Connections.", 401);
  }
  const { error } = await response.json().catch(() => ({})) as { error?: { message?: string; errors?: { reason?: string }[]; details?: { reason?: string; metadata?: { consumer?: string } }[] } };
  const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].map((e) => e.reason ?? "").filter(Boolean);
  const message = error?.message ?? response.statusText;
  if (name === CONNECTIONS.drive.name && response.status === 403 && (reasons.some((r) => r === "accessNotConfigured" || r === "SERVICE_DISABLED") || /(?:Drive|Sheets) API.*(?:has not been used|disabled)/i.test(message))) {
    const project = error?.details?.find((d) => d.metadata?.consumer)?.metadata?.consumer?.match(/^projects\/(\d+)$/)?.[1] ?? message.match(/project (\d+)/i)?.[1];
    const owner = `Ask the owner of the Sidebots Google Cloud project${project ? ` ${project}` : ""}`;
    if (url.startsWith("https://sheets.googleapis.com/")) return new Told(`${owner} to enable sheets.googleapis.com and retry.`, 403, reasons);
    return new DriveProblem(`The Google Drive API is disabled. ${owner} to enable drive.googleapis.com, wait a few minutes and retry.`, 403, reasons);
  }
  return new Told(`${name} refused that: ${message}`, response.status, reasons);
}

async function probeDrive(request: typeof fetch, access: string) {
  try {
    const response = await request(DRIVE_PROBE, { headers: { Authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(GRANT_MS), redirect: "error" });
    if (!response.ok) throw await refusal(response, CONNECTIONS.drive.name, DRIVE_PROBE);
    if (!Array.isArray((await response.json())?.files)) throw new Error();
  } catch (error) {
    if (error instanceof DriveProblem) throw error;
    throw new Told("Google Drive couldn't list files. Check access and try connecting again.");
  }
}

const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FILE_CHARS = 40_000;
type DriveFile = { id: string; name?: string; mimeType?: string; modifiedTime?: string; webViewLink?: string; owners?: { displayName?: string; emailAddress?: string }[]; shortcutDetails?: { targetId?: string } };
const FILE_FIELDS = "id,name,mimeType,modifiedTime,webViewLink,owners(displayName,emailAddress),shortcutDetails(targetId)";
const EVERY_DRIVE = { supportsAllDrives: "true" };
const GOOGLE_TYPE = "application/vnd.google-apps.";
const KINDS = {
  doc: ["Google Doc", `${GOOGLE_TYPE}document`],
  sheet: ["Google Sheet", `${GOOGLE_TYPE}spreadsheet`],
  slides: ["Google Slides", `${GOOGLE_TYPE}presentation`],
  pdf: ["PDF", "application/pdf"],
  folder: ["Folder", `${GOOGLE_TYPE}folder`],
} as const;
const EXPORTS: Record<string, string> = { [KINDS.doc[1]]: "text/markdown", [KINDS.sheet[1]]: "text/csv", [KINDS.slides[1]]: "text/plain" };
const DOWNLOAD_EXPORTS: Record<string, { mimeType: string; ext: string }> = {
  [KINDS.doc[1]]: { mimeType: "application/pdf", ext: ".pdf" },
  [KINDS.sheet[1]]: { mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: ".xlsx" },
  [KINDS.slides[1]]: { mimeType: "application/pdf", ext: ".pdf" },
};
const isText = (type = "") => type.startsWith("text/") || /^application\/(json|xml|x-yaml|yaml|javascript|x-sh)$/.test(type);
const quoted = (text: string) => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
const fileLines = (file: DriveFile) =>
  [
    `id ${file.id}`,
    file.name ?? "(No name)",
    Object.values(KINDS).find(([, type]) => type === file.mimeType)?.[0] ?? file.mimeType,
    file.modifiedTime && `Changed ${file.modifiedTime}`,
    file.owners?.length && `Owned by ${file.owners.map((owner) => owner.emailAddress ?? owner.displayName).join(", ")}`,
    file.webViewLink,
  ]
    .filter(Boolean)
    .join("\n");

function sheetHtmlToTsv(html: string): string {
  const rows: string[] = [];
  for (const rowMatch of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    // Skip <th> row-number headers emitted by Google Sheets HTML export; read <td> data cells only.
    const cells = [...rowMatch[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      unescaped(m[1].replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim(),
    );
    if (cells.some(Boolean)) rows.push(cells.join("\t"));
  }
  return rows.join("\n") || wordsOn(html);
}

function hasOtherGmailMods(input: { archive?: boolean; mark_read?: boolean; mark_unread?: boolean; star?: boolean; unstar?: boolean; add_labels?: string[]; remove_labels?: string[] }): boolean {
  return Boolean(input.archive || input.mark_read || input.mark_unread || input.star || input.unstar || input.add_labels?.length || input.remove_labels?.length);
}

const OUTLOOK_SETUP = "Set SIDEBOTS_MICROSOFT_CLIENT on the Sidebots server to your Microsoft Entra application ID to connect Outlook.";
const GRAPH = "https://graph.microsoft.com/v1.0/me";
type GraphPage<T> = { value: T[]; "@odata.nextLink"?: string };
type Recipient = { emailAddress?: { name?: string; address?: string } };
type OutlookMessage = {
  id: string;
  subject?: string;
  from?: Recipient;
  toRecipients?: Recipient[];
  ccRecipients?: Recipient[];
  receivedDateTime?: string;
  hasAttachments?: boolean;
  bodyPreview?: string;
  body?: { contentType?: string; content?: string };
};
type OutlookFile = { id: string; name: string; contentType?: string; size: number; "@odata.type"?: string };
type OutlookEvent = {
  id: string;
  subject?: string;
  start: { dateTime: string };
  end: { dateTime: string };
  isAllDay?: boolean;
  isCancelled?: boolean;
  showAs?: string;
  location?: { displayName?: string };
  organizer?: Recipient;
};
const MAIL_FIELDS = "id,subject,from,toRecipients,receivedDateTime,hasAttachments";
const recipient = ({ emailAddress }: Recipient) => [emailAddress?.name, emailAddress?.address].filter(Boolean).join(" ");
const outlookHeaders = (mail: OutlookMessage) => [
  `id ${mail.id}`,
  `From: ${mail.from ? recipient(mail.from) : "(unknown)"}`,
  `To: ${mail.toRecipients?.map(recipient).join(", ") ?? ""}`,
  ...(mail.ccRecipients?.length ? [`Cc: ${mail.ccRecipients.map(recipient).join(", ")}`] : []),
  `Subject: ${mail.subject || "(No subject)"}`,
  `Received: ${mail.receivedDateTime ?? "(unknown)"}`,
];
function outlookId(id: string) {
  if (!id || id === "." || id === "..") throw new Told("Use the Outlook id from the previous result.");
  return encodeURIComponent(id);
}

const OUTLOOK_WINDOW = {
  from: z.string().describe("Start as YYYY-MM-DDTHH:MM on this computer or ISO 8601 with an offset."),
  to: z.string().describe("Exclusive end, written the same way."),
  ...ACCOUNT,
};
function outlookWindow(from: string, to: string) {
  const startDateTime = instant(from, "from");
  const endDateTime = instant(to, "to");
  if (endDateTime <= startDateTime) throw new Told("The end must be after the start.");
  return { startDateTime, endDateTime };
}

type Schedule = { scheduleId?: string; availabilityView?: string; error?: unknown };
async function availability(call: Call, schedules: string[], from: string, to: string) {
  const { startDateTime, endDateTime } = outlookWindow(from, to);
  const start = Date.parse(startDateTime);
  const end = Date.parse(endDateTime);
  const minutes = 15;
  const interval = minutes * 60_000;
  if (end - start > 7 * DAY_MS) throw new Told("Check up to seven days at once.");
  const addresses = [...new Set(schedules.map((address) => address.trim().toLowerCase()))];
  if (!addresses.length || addresses.length > 20 || addresses.some((address) => !z.email().safeParse(address).success)) throw new Told("Give 1 to 20 email addresses to check.");
  const utc = (time: string) => ({ dateTime: time.slice(0, -1), timeZone: "UTC" });
  const result = await call<GraphPage<Schedule>>(`${GRAPH}/calendar/getSchedule`, {
    method: "POST",
    body: { schedules: addresses, startTime: utc(startDateTime), endTime: utc(endDateTime), availabilityViewInterval: minutes },
  }).catch((error) => {
    if (error instanceof Told && !error.status) throw error;
    throw new Told("Outlook couldn't check availability. Everyone's availability is unknown.");
  });
  const schedulesFound = Array.isArray(result?.value) ? result.value : [];
  const lines = addresses.map((address) => {
    const rows = schedulesFound.filter((row) => typeof row?.scheduleId === "string" && row.scheduleId.toLowerCase() === address);
    const view = rows[0]?.availabilityView;
    if (rows.length !== 1 || rows[0].error || typeof view !== "string" || view.length !== Math.ceil((end - start) / interval) || /[^0123]/.test(view)) {
      return `${address}: unknown (missing or incomplete coverage). Do not assume free.`;
    }
    const time = (slot: number) => new Date(Math.min(start + slot * interval, end)).toISOString();
    const busy = [...view.matchAll(/[123]+/g)].map((match) => `${time(match.index)} to ${time(match.index + match[0].length)}`);
    return `${address}: ${busy.length ? `busy ${busy.join(", ")}` : "free throughout"}`;
  });
  return [`${startDateTime} to ${endDateTime} in ${minutes}-minute slots. Tentative and out of office count as busy. Working elsewhere counts as free.`, ...lines].join("\n");
}

type OAuthConnection = "gmail" | "calendar" | "drive" | "notion" | "outlook";

const APPS: Record<OAuthConnection, { maker: Maker; multiAccount: boolean; scopes: string[]; requiredScopes?: string[]; anyScopeOf?: string[]; tools: AppTool[]; server?: string }> = {
  gmail: {
    maker: "google",
    multiAccount: true,
    scopes: ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.send"],
    requiredScopes: ["https://www.googleapis.com/auth/gmail.send"],
    anyScopeOf: ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.readonly"],
    tools: [
      define({
        name: "gmail_search",
        description: "Search the person's Gmail. Answers the mail that matches, newest first, each with its id, who it is from and to, its subject, its date and how it starts, and says so when more mail matches than it answers. Read one in full with gmail_read.",
        input: {
          query: z.string().describe("What to look for, in the words Gmail's own search takes, such as `from:anna newer_than:7d`, `is:unread` or `subject:invoice`"),
          most: z.number().optional().describe("How many to answer at most, up to 25. 10 when left out."),
          ...ACCOUNT,
        },
        run: async ({ query, most = 10 }, call) => {
          const { messages = [], nextPageToken } = await searchMail(call, query, Math.min(Math.max(Math.trunc(most), 1), 25));
          const found = await Promise.all(messages.map(({ id }) => call<Mail>(`${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`)));
          const more = nextPageToken ? ["More mail matches than this. Ask for more at once, up to 25, or search for less."] : [];
          return (
            [...found.map((mail) => [`id ${mail.id}${mail.labelIds?.includes("UNREAD") ? ", unread" : ""}${mail.labelIds?.includes("DRAFT") ? ", a draft that isn't sent" : ""}`, ...headers(mail, ["From", "To", "Subject", "Date"]), unescaped(mail.snippet ?? "")].join("\n")), ...more].join("\n\n") ||
            "No mail matches."
          );
        },
      }),
      define({
        name: "gmail_read",
        description: "Read one mail in the person's Gmail in full: who it is from and to, where it asks for answers to go, its subject, its date, what it says and the files sent with it (with attachment_id so you can download them with gmail_attachment).",
        input: {
          id: z.string().describe("The mail's id, as gmail_search gives it"),
          ...ACCOUNT,
        },
        run: async ({ id }, call) => {
          const mail = await call<Mail>(`${GMAIL}/messages/${encodeURIComponent(id)}?format=full`);
          const files = everyPart(mail.payload ?? {}).flatMap((part) => {
            if (!part.filename) return [];
            if (!part.body?.attachmentId) return [part.filename];
            const details = [part.mimeType, part.body?.size ? `${Math.max(1, Math.round(part.body.size / 1024))} KB` : "", `attachment_id ${part.body.attachmentId}`].filter(Boolean);
            return [`${part.filename} (${details.join(", ")})`];
          });
          return [...headers(mail, ["From", "Reply-To", "To", "Cc", "Subject", "Date"]), ...(files.length ? [`Files: ${files.join("; ")}`] : []), "", mailWords(mail)].join("\n");
        },
      }),
      define({
        name: "gmail_attachment",
        description: "Download an attachment from a Gmail message into your home folder (`attachments/`) so you can read, inspect or send it. Get the attachment_id from gmail_read.",
        input: {
          id: z.string().describe("The mail's id"),
          attachment_id: z.string().describe("The attachment_id from gmail_read"),
          filename: z.string().optional().describe("Suggested filename for the saved attachment"),
          ...ACCOUNT,
        },
        run: async ({ id, attachment_id, filename }, call, context) => {
          const data = await call<{ data?: string; size?: number }>(`${GMAIL}/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachment_id)}`);
          if (!data.data) throw new Told("That attachment has no data.");
          const bytes = new Uint8Array(Buffer.from(data.data, "base64url"));
          if (bytes.byteLength > DOWNLOAD_BYTES) throw new Told("That attachment is larger than the 25 MB download limit.");
          const saved = saveAttachment(context.agentHome, filename ?? `attachment-${id.slice(0, 8)}`, bytes);
          return `Saved attachment to ${saved} (${bytes.byteLength.toLocaleString("en")} bytes).`;
        },
      }),
      define({
        name: "gmail_draft",
        description: "Save a draft email in the person's Gmail without sending it. Great for preparing replies for the person to review.",
        checked: "acts",
        input: {
          to: z.array(z.string()).describe("Who it goes to, each an email address"),
          subject: z.string().optional().describe("The mail's subject. Leave it out of an answer, which takes the subject of the mail it answers."),
          body: z.string().describe("What the mail says, as plain text"),
          cc: z.array(z.string()).optional().describe("Who gets a copy, each an email address"),
          answers: z.string().optional().describe("The id of the mail this draft answers, so it joins that thread."),
          ...ACCOUNT,
        },
        run: async ({ to, subject, body, cc = [], answers }, call) => {
          const built = await buildRawMail(call, { to, subject, body, cc, answers });
          try {
            const draft = await call<{ id: string }>(`${GMAIL}/drafts`, {
              method: "POST",
              body: { message: { raw: built.raw, ...(built.threadId && { threadId: built.threadId }) } },
            });
            return `Saved draft ${draft.id} ("${built.subject}") for ${[...to, ...cc].map(oneLine).join(", ")}.`;
          } catch (error) {
            scopeHint("gmail", error);
          }
        },
      }),
      define({
        name: "gmail_modify",
        description: "Triage emails in the person's Gmail: archive, mark read or unread, star or unstar, add or remove labels, or move to trash (not combined with other changes). Accepts up to 25 message ids.",
        checked: "acts",
        input: {
          ids: z.array(z.string().trim().min(1)).min(1).max(25).describe("Message ids to update, from gmail_search"),
          archive: z.boolean().optional().describe("True to archive (remove INBOX label)"),
          mark_read: z.boolean().optional().describe("True to mark as read"),
          mark_unread: z.boolean().optional().describe("True to mark as unread"),
          star: z.boolean().optional().describe("True to star"),
          unstar: z.boolean().optional().describe("True to unstar"),
          add_labels: z.array(z.string().trim().min(1)).optional().describe("Label names or ids to add"),
          remove_labels: z.array(z.string().trim().min(1)).optional().describe("Label names or ids to remove"),
          trash: z.boolean().optional().describe("True to move to Trash. Cannot be combined with other modifications."),
          ...ACCOUNT,
        },
        run: async ({ ids, archive, mark_read, mark_unread, star, unstar, add_labels = [], remove_labels = [], trash }, call) => {
          if (trash && hasOtherGmailMods({ archive, mark_read, mark_unread, star, unstar, add_labels, remove_labels })) {
            throw new Told("Don't combine trash with other modifications. Move to Trash on its own, or update labels without trash.");
          }
          try {
            if (trash) {
              const settled = await Promise.allSettled(ids.map((id) => call(`${GMAIL}/messages/${encodeURIComponent(id)}/trash`, { method: "POST" })));
              const failures: string[] = [];
              let trashed = 0;
              for (let i = 0; i < settled.length; i++) {
                const res = settled[i];
                if (res.status === "fulfilled") trashed++;
                else {
                  if (isInsufficientScope(res.reason)) throw res.reason;
                  failures.push(`${ids[i]}: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`);
                }
              }
              if (failures.length === 0) return `Moved ${trashed} ${trashed === 1 ? "email" : "emails"} to Trash.`;
              return `Moved ${trashed} of ${ids.length} emails to Trash. Failed: ${failures.join("; ")}.`;
            }
            const add = new Set<string>();
            const remove = new Set<string>();
            if (archive) remove.add("INBOX");
            if (mark_read) remove.add("UNREAD");
            if (mark_unread) add.add("UNREAD");
            if (star) add.add("STARRED");
            if (unstar) remove.add("STARRED");
            if (add_labels.length || remove_labels.length) {
              const { labels = [] } = await call<{ labels?: { id: string; name: string }[] }>(`${GMAIL}/labels`);
              const resolveLabel = (wanted: string) => {
                const hit = labels.find((l) => l.id === wanted || l.name.toLowerCase() === wanted.toLowerCase());
                if (!hit) throw new Told(`No Gmail label named "${wanted}".`);
                return hit.id;
              };
              for (const name of add_labels) add.add(resolveLabel(name));
              for (const name of remove_labels) remove.add(resolveLabel(name));
            }
            if (!add.size && !remove.size) throw new Told("Specify at least one change: archive, mark_read, mark_unread, star, unstar, add_labels, remove_labels or trash.");
            await call(`${GMAIL}/messages/batchModify`, {
              method: "POST",
              body: { ids, addLabelIds: [...add], removeLabelIds: [...remove] },
            });
            return `Updated ${ids.length} ${ids.length === 1 ? "email" : "emails"}.`;
          } catch (error) {
            scopeHint("gmail", error);
          }
        },
      }),
      define({
        name: "gmail_send",
        description: "Send a mail from the person's Gmail, as them. Use it only for a mail the person asked for, to the people they named.",
        checked: "acts",
        input: {
          to: z.array(z.string()).describe("Who it goes to, each an email address"),
          subject: z.string().optional().describe("The mail's subject. Leave it out of an answer, which takes the subject of the mail it answers."),
          body: z.string().describe("What the mail says, as plain text"),
          cc: z.array(z.string()).optional().describe("Who gets a copy, each an email address"),
          answers: z.string().optional().describe("The id of the mail this one answers, as gmail_search gives it. The mail then joins that one's thread."),
          ...ACCOUNT,
        },
        run: async ({ to, subject, body, cc = [], answers }, call) => {
          const built = await buildRawMail(call, { to, subject, body, cc, answers });
          await call(`${GMAIL}/messages/send`, { method: "POST", body: { raw: built.raw, ...(built.threadId && { threadId: built.threadId }) } });
          return `Sent to ${[...to, ...cc].map(oneLine).join(", ")}.`;
        },
      }),
    ],
  },
  calendar: {
    maker: "google",
    multiAccount: true,
    scopes: ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"],
    tools: [
      define({
        name: "calendar_events",
        description:
          "Look at the person's Google Calendar: the events between two times on every calendar they have ticked there, earliest first, each with its id, its title, when it starts and ends by this machine's clock, where it is, who is invited and how its notes start. An event that takes whole days ends on the day after its last. An event on a calendar that isn't their own, such as one they follow or were shared, names that calendar and its id. A calendar Google copies in from elsewhere, whose id ends in @import.calendar.google.com, can be hours behind where it comes from. Read one event in full with calendar_event, and see which calendars there are with calendar_list.",
        input: {
          from: z.string().describe("The start of the time to look in, as YYYY-MM-DDTHH:MM by this machine's clock"),
          to: z.string().describe("The end of the time to look in, written the same way"),
          text: z.string().optional().describe("Words the events have in them"),
          calendar: z.string().optional().describe("The one calendar to look at, ticked or not: its id or its name. Leave it out for every calendar the person has ticked."),
          ...ACCOUNT,
        },
        run: async ({ from, to, text, calendar }, call) => {
          const { events, more, failed, unticked } = await eventsBetween(call, instant(from, "from"), instant(to, "to"), text, calendar);
          const left = failed.map(({ on, why }) => `The calendar ${nameOf(on)} is left out. ${why instanceof Error ? why.message : String(why)}`);
          const skipped = unticked.length ? `Not looked at, since the person has them unticked: ${unticked.join(", ")}.` : "";
          const summary = events.length || more ? skipped : ["The calendars have nothing then.", skipped].filter(Boolean).join(" ");
          return [summary, ...events.map(({ event, on }) => eventLines(event, on)), ...(more ? ["The calendars have more then than this. Look in a shorter time for the rest."] : []), ...left].filter(Boolean).join("\n\n");
        },
      }),
      define({
        name: "calendar_event",
        description: "Read one event in the person's Google Calendar in full, with all its notes, which is where the link to join a call often is.",
        input: { id: z.string().describe("The event's id, as calendar_events gives it"), ...ON },
        run: async ({ id, calendar }, call) => {
          const on = await calendarNamed(call, calendar);
          return eventLines(await eventOn(call, on, id), on, Infinity);
        },
      }),
      define({
        name: "calendar_list",
        description: "List the person's calendars in Google Calendar: each with its name and its id, and whether it is their own, whether they have it ticked there, and whether its events can only be read.",
        input: { ...ACCOUNT },
        run: async (_, call) => {
          const calendars = (await calendarsOf(call))
            .map((calendar) => [nameOf(calendar), `id ${calendar.id}`, calendar.primary && "the person's own", calendar.selected ? "ticked" : "unticked", readOnly(calendar) && "read only"].filter(Boolean).join(", "))
            .join("\n");
          return `Provider google, account ${call.account}\n${calendars || "The person has no calendars."}`;
        },
      }),
      define({
        name: "calendar_add_event",
        description: "Add an event to the person's Google Calendar.",
        checked: "acts",
        input: {
          title: z.string().describe("What the event is called"),
          start: z.string().describe(`When it starts, ${WHEN}`),
          end: z.string().describe("When it ends, written the same way. An event that takes whole days ends on the day after its last."),
          ...ON,
          ...EVENT_PARTS,
        },
        run: async ({ calendar, account: _account, ...event }, call) => {
          const added = await call<Event>(`${eventsOf(await calendarNamed(call, calendar))}?sendUpdates=all`, { method: "POST", body: eventOf(event) });
          return `Added, as event ${added.id}: ${added.htmlLink}`;
        },
      }),
      define({
        name: "calendar_change_event",
        description: "Change an event in the person's Google Calendar. Give only what changes. Google mails the event's guests the change.",
        checked: "acts",
        input: {
          id: z.string().describe("The event's id, as calendar_events gives it"),
          ...ON,
          title: z.string().optional().describe("What the event is called"),
          start: z.string().optional().describe(`When it starts, ${WHEN}`),
          end: z.string().optional().describe("When it ends, written the same way"),
          ...EVENT_PARTS,
          guests: z.array(z.string()).optional().describe("Everyone who is invited from now on, each an email address. It takes the place of the whole list, so name those who stay too."),
        },
        run: async ({ id, calendar, account: _account, ...changes }, call) => {
          const on = await calendarNamed(call, calendar);
          return eventLines(await call<Event>(`${eventsOf(on)}/${encodeURIComponent(id)}?sendUpdates=all`, { method: "PATCH", body: eventOf(changes) }), on);
        },
      }),
      define({
        name: "calendar_remove_event",
        description: "Remove an event from the person's Google Calendar. Google mails its guests that it is off.",
        checked: "acts",
        input: { id: z.string().describe("The event's id, as calendar_events gives it"), ...ON },
        run: async ({ id, calendar }, call) => {
          await call(`${eventsOf(await calendarNamed(call, calendar))}/${encodeURIComponent(id)}?sendUpdates=all`, { method: "DELETE" });
          return "Removed.";
        },
      }),
    ],
  },
  drive: {
    maker: "google",
    multiAccount: true,
    scopes: ["https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/drive.file"],
    requiredScopes: ["https://www.googleapis.com/auth/drive.readonly"],
    tools: [
      define({
        name: "drive_search",
        description:
          "Search the person's Google Drive, their own files and the shared drives they are in. Answers the files that match, each with its id, its name, its kind, when it last changed, who owns it and its link, and says when more match than it answers. With no words, answers the files changed most lately. Read one with drive_read or download it with drive_download.",
        input: {
          text: z.string().optional().describe("Words in the file's name or in what it says"),
          kind: z.enum(Object.keys(KINDS) as [keyof typeof KINDS, ...(keyof typeof KINDS)[]]).optional().describe("Keep to one kind of file"),
          folder: z.string().optional().describe("A folder's id, as this search gives it, to look only at what is in that folder"),
          most: z.number().optional().describe("How many to answer at most, up to 25. 10 when left out."),
          ...ACCOUNT,
        },
        run: async ({ text, kind, folder, most = 10 }, call) => {
          const q = ["trashed = false", text?.trim() && `fullText contains ${quoted(text.trim())}`, kind && `mimeType = '${KINDS[kind][1]}'`, folder?.trim() && `${quoted(folder.trim())} in parents`].filter(Boolean).join(" and ");
          const asked = new URLSearchParams({
            q,
            pageSize: String(Math.min(Math.max(Math.trunc(most), 1), 25)),
            fields: `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`,
            corpora: "allDrives",
            includeItemsFromAllDrives: "true",
            ...EVERY_DRIVE,
            ...(!text?.trim() && { orderBy: "modifiedTime desc" }),
          });
          const { files = [], nextPageToken, incompleteSearch } = await call<{ files?: DriveFile[]; nextPageToken?: string; incompleteSearch?: boolean }>(`${DRIVE}/files?${asked}`);
          const more = nextPageToken ? ["More files match than this. Ask for more at once, up to 25, or search for less."] : [];
          const partial = incompleteSearch ? ["Google searched only part of the shared drives, so files there can be missing."] : [];
          return [...files.map(fileLines), ...more, ...partial].join("\n\n") || "No files match.";
        },
      }),
      define({
        name: "drive_read",
        description: `Read one file in the person's Google Drive: a Google Doc as Markdown, a Google Sheet (pass \`list_tabs: true\` to list tabs or \`sheet\` to read a named tab), Google Slides, a PDF (extracted text on Mac), or a text file such as CSV or JSON, ${FILE_CHARS.toLocaleString("en")} characters at a time. For images or other binary files, use drive_download.`,
        input: {
          id: z.string().describe("The file's id, as drive_search gives it"),
          from: z.number().optional().describe("Where to start reading, in characters, as the last read of the file said. 0 when left out."),
          sheet: z.string().optional().describe("For a Google Sheet, the tab name to read. Leave out for the first tab."),
          list_tabs: z.boolean().optional().describe("For a Google Sheet, set true to list all tab names."),
          ...ACCOUNT,
        },
        run: async ({ id, from = 0, sheet, list_tabs }, call, context) => {
          const about = (fileId: string) => call<DriveFile>(`${DRIVE}/files/${encodeURIComponent(fileId)}?${new URLSearchParams({ fields: FILE_FIELDS, ...EVERY_DRIVE })}`);
          const named = await about(id);
          const file = named.shortcutDetails?.targetId ? await about(named.shortcutDetails.targetId) : named;
          const at = `${DRIVE}/files/${encodeURIComponent(file.id)}`;
          const type = file.mimeType ?? "";
          if (type === KINDS.folder[1]) return `${fileLines(file)}\n\nThis is a folder. See what is in it with drive_search and its id as \`folder\`.`;
          if (type === KINDS.pdf[1]) {
            const binary = await call<Binary>(`${at}?${new URLSearchParams({ alt: "media", ...EVERY_DRIVE })}`, { bytes: true });
            const start = Math.max(0, Math.trunc(from));
            const extractor = context.extractPdf ?? extractPdfText;
            const extracted = await extractor(binary.bytes, start, context.signal);
            if (!extracted) return `${fileLines(file)}\n\nCouldn't extract text from this PDF. Use drive_download to save it locally or open it at its link.`;
            const after = extracted.hasMore ? `The PDF goes on. Read on with from ${extracted.nextFrom}.` : binary.cut ? "The PDF goes on past the download limit." : undefined;
            return [fileLines(file), `Pages: ${extracted.pages}`, start ? `From character ${start}:` : undefined, extracted.text || "(No selectable text in this PDF.)", after].filter((line) => line !== undefined).join("\n\n");
          }
          if (type === KINDS.sheet[1] && (list_tabs || sheet?.trim())) {
            const zip = await call<Binary>(`${at}/export?${new URLSearchParams({ mimeType: "application/zip" })}`, { bytes: true });
            const entries = listZipEntries(zip.bytes).filter((entry) => /\.html?$/i.test(entry.name));
            if (!entries.length) return `${fileLines(file)}\n\nCouldn't read individual tabs. Leave \`sheet\` and \`list_tabs\` out to read the first tab as CSV.`;
            const tabNames = entries.map((t) => basename(t.name).replace(/\.html?$/i, ""));
            if (list_tabs) {
              return [fileLines(file), `Tabs (${tabNames.length}): ${tabNames.join(", ")}`].join("\n\n");
            }
            const idx = tabNames.findIndex((name) => name.toLowerCase() === sheet!.trim().toLowerCase());
            if (idx < 0) return `${fileLines(file)}\n\nNo tab named "${sheet}". Available tabs: ${tabNames.join(", ")}.`;
            const html = extractZipEntry(zip.bytes, entries[idx], READ_BYTES);
            if (html === null) return `${fileLines(file)}\n\nThat tab exceeds the 10 MB reading limit. Use drive_download to save the spreadsheet locally.`;
            const words = sheetHtmlToTsv(html);
            const start = Math.min(Math.max(Math.trunc(from), 0), words.length);
            const end = start + FILE_CHARS;
            const after = end < words.length ? `The tab goes on. Read on with from ${end}.` : `Tab "${tabNames[idx]}" of ${tabNames.length} (${tabNames.join(", ")}).`;
            return [fileLines(file), `Tab: ${tabNames[idx]}`, start ? `From character ${start}:` : undefined, words.slice(start, end), after].filter((line) => line !== undefined).join("\n\n");
          }
          const exported = EXPORTS[type];
          if (!exported && !isText(type)) return `${fileLines(file)}\n\nSidebots can't read this kind of file as words. Use drive_download to save a copy locally, or open it at its link.`;
          const read = await call<Read>(exported ? `${at}/export?${new URLSearchParams({ mimeType: exported })}` : `${at}?${new URLSearchParams({ alt: "media", ...EVERY_DRIVE })}`, { text: true });
          const words = read.words.replace(/<?data:image\/[\w.+-]+;base64,[\w+/=]+>?/g, "(a picture)");
          const start = Math.min(Math.max(Math.trunc(from), 0), words.length);
          const end = start + FILE_CHARS;
          const after =
            end < words.length ? `The file goes on. Read on with from ${end}.`
            : read.cut ? "The file goes on, past the 10 MB that Sidebots reads of a file."
            : type === KINDS.sheet[1] ? "That is the sheet's first tab. Pass `list_tabs: true` to list all tabs, or `sheet` with a tab name to read another tab."
            : undefined;
          return [fileLines(file), start ? `From character ${start}:` : undefined, words.slice(start, end), after].filter((line) => line !== undefined).join("\n\n");
        },
      }),
      define({
        name: "drive_download",
        description: "Download a file from Google Drive into your home folder (`attachments/`) so you can inspect images, PDFs, spreadsheets or send them with send_files. Google Docs/Slides export as PDF; Google Sheets export as XLSX.",
        input: {
          id: z.string().describe("The file's id, as drive_search gives it"),
          filename: z.string().optional().describe("Optional local filename"),
          ...ACCOUNT,
        },
        run: async ({ id, filename }, call, context) => {
          const about = (fileId: string) => call<DriveFile>(`${DRIVE}/files/${encodeURIComponent(fileId)}?${new URLSearchParams({ fields: FILE_FIELDS, ...EVERY_DRIVE })}`);
          const named = await about(id);
          const file = named.shortcutDetails?.targetId ? await about(named.shortcutDetails.targetId) : named;
          const type = file.mimeType ?? "";
          if (type === KINDS.folder[1]) throw new Told("That is a folder, not a file.");
          const exportInfo = DOWNLOAD_EXPORTS[type];
          const at = `${DRIVE}/files/${encodeURIComponent(file.id)}`;
          const binary = await call<Binary>(
            exportInfo ? `${at}/export?${new URLSearchParams({ mimeType: exportInfo.mimeType })}` : `${at}?${new URLSearchParams({ alt: "media", ...EVERY_DRIVE })}`,
            { bytes: true },
          );
          if (binary.cut) throw new Told("That file is larger than the 25 MB download limit.");
          const defaultName = (file.name || `drive-${file.id.slice(0, 8)}`) + (exportInfo && !file.name?.endsWith(exportInfo.ext) ? exportInfo.ext : "");
          const saved = saveAttachment(context.agentHome, filename ?? defaultName, binary.bytes);
          return `Downloaded "${file.name ?? file.id}" to ${saved} (${binary.bytes.byteLength.toLocaleString("en")} bytes).`;
        },
      }),
      define({
        name: "drive_create",
        description: "Create a new file in the person's Google Drive: a Google Doc (`doc`), Google Sheet from CSV (`sheet`), plain text/Markdown (`text`), or CSV (`csv`).",
        checked: "acts",
        input: {
          name: z.string().trim().min(1).describe("Name of the new file"),
          content: z.string().describe("Text, Markdown or CSV content of the file"),
          kind: z.enum(["doc", "text", "csv", "sheet"]).optional().describe("File type: `doc` (Google Doc, default), `text` (plain text/Markdown), `csv`, or `sheet` (CSV converted to Google Sheets)"),
          folder: z.string().optional().describe("Optional parent folder id in Google Drive"),
          ...ACCOUNT,
        },
        run: async ({ name, content, kind = "doc", folder }, call) => {
          const boundary = `sidebots_${randomBytes(12).toString("hex")}`;
          const targetMime = kind === "sheet" ? KINDS.sheet[1] : kind === "doc" ? KINDS.doc[1] : kind === "csv" ? "text/csv" : "text/plain";
          const uploadMime = kind === "doc" ? "text/markdown" : kind === "csv" || kind === "sheet" ? "text/csv" : "text/plain";
          const metadata = { name, mimeType: targetMime, ...(folder?.trim() ? { parents: [folder.trim()] } : {}) };
          const body =
            `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
            `--${boundary}\r\nContent-Type: ${uploadMime}; charset=UTF-8\r\n\r\n${content}\r\n` +
            `--${boundary}--`;
          try {
            const created = await call<DriveFile>(`${DRIVE_UPLOAD}/files?${new URLSearchParams({ uploadType: "multipart", fields: FILE_FIELDS, ...EVERY_DRIVE })}`, {
              method: "POST",
              headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
              rawBody: body,
            });
            return `Created ${created.name ?? name} (id ${created.id})${created.webViewLink ? `: ${created.webViewLink}` : ""}.`;
          } catch (error) {
            scopeHint("drive", error);
          }
        },
      }),
      define({
        name: "drive_edit_sheet",
        description: "Ask to edit literal cells on one tab of a native Google Sheet already authorized for Sidebots. Use exact raw values from the sheet. Cannot edit arbitrary Drive files, formulas or rich text. For local .xlsx use workbook_read and workbook_edit.",
        input: { id: z.string().regex(/^[a-zA-Z0-9_-]+$/), ...editCells, ...ACCOUNT },
        run: async ({ id, sheet, changes }, call, { account, canWriteDrive, ask, signal }) => {
          if (!canWriteDrive) throw new Told("Reconnect Google Drive with drive.file access to edit authorized spreadsheets.");
          const meta = () => call<DriveFile & { version?: string; isAppAuthorized?: boolean; capabilities?: { canEdit?: boolean } }>(
            `${DRIVE}/files/${id}?${new URLSearchParams({ fields: "id,name,mimeType,version,isAppAuthorized,capabilities(canEdit)", ...EVERY_DRIVE })}`,
          );
          const file = await meta();
          if (file.id !== id || file.mimeType !== KINDS.sheet[1] || !file.version || !file.isAppAuthorized || !file.capabilities?.canEdit) {
            throw new Told("Only editable native Google Sheets already authorized for Sidebots can be changed. Drive search access alone is read-only.");
          }
          const at = `https://sheets.googleapis.com/v4/spreadsheets/${id}`;
          const query = new URLSearchParams({ fields: "sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,pivotTable,dataSourceTable,dataSourceFormula,textFormatRuns,chipRuns))))" });
          const targets = changes.map(({ cell }) => ({ rowIndex: row(cell) - 1, columnIndex: column(cell) - 1 }));
          for (const { cell } of changes) query.append("ranges", `'${sheet.replaceAll("'", "''")}'!${cell}`);
          type Cell = {
            userEnteredValue?: { stringValue?: string; numberValue?: number; boolValue?: boolean; formulaValue?: string };
            effectiveValue?: object; pivotTable?: object; dataSourceTable?: object; dataSourceFormula?: object;
            textFormatRuns?: unknown[]; chipRuns?: unknown[];
          };
          type Grid = { startRow?: number; startColumn?: number; rowData?: { values?: Cell[] }[] };
          const inspect = async (field: "expected" | "value") => {
            const { sheets } = await call<{ sheets: { properties: { sheetId: number; title: string }; data: Grid[] }[] }>(`${at}?${query}`);
            const tab = sheets.find((s) => s.properties.title === sheet);
            if (!tab || !Number.isInteger(tab.properties.sheetId)) throw new Told("Couldn't verify that tab.");
            for (const [i, { rowIndex, columnIndex }] of targets.entries()) {
              const data = tab.data.find((d) => (d.startRow ?? 0) === rowIndex && (d.startColumn ?? 0) === columnIndex);
              const c = data?.rowData?.[0]?.values?.[0];
              const v = c?.userEnteredValue;
              const literal = v ? v.stringValue ?? v.numberValue ?? v.boolValue : null;
              if (!data || literal === undefined || (!v && c?.effectiveValue) || c?.pivotTable || c?.dataSourceTable || c?.dataSourceFormula || c?.textFormatRuns?.length || c?.chipRuns?.length) {
                throw new Told(`Couldn't verify ${changes[i].cell} as a plain literal or blank cell. Check its formula, generated data and formatting.`);
              }
              if (literal !== changes[i][field]) throw new Told(`${changes[i].cell} doesn't match. Current raw value: ${JSON.stringify(literal)}.`);
            }
            return tab.properties.sheetId;
          };
          const sheetId = await inspect("expected");
          if (!ask || !account) throw new Told("Approval is required.");
          const answer = await ask(cellQuestion("Google Sheets", file.name ?? id, { sheet, changes }, [["Account", account], ["File ID", id]]));
          if (!answer.allowed) return answer.words;
          signal?.throwIfAborted();
          const latest = await meta();
          if (!latest.isAppAuthorized || !latest.capabilities?.canEdit || latest.version !== file.version || (await inspect("expected")) !== sheetId) throw new Told("The sheet changed. Read it again.");
          const requests = changes.map(({ value }, i) => {
            const userEnteredValue = typeof value === "string" ? { stringValue: value } : typeof value === "boolean" ? { boolValue: value } : { numberValue: value };
            return { updateCells: { start: { sheetId, ...targets[i] }, rows: [{ values: [{ userEnteredValue }] }], fields: "userEnteredValue" } };
          });
          try {
            await call(`${at}:batchUpdate`, { method: "POST", body: { requests } });
            if ((await inspect("value")) !== sheetId) throw new Error("Tab changed.");
          } catch (error) {
            throw new Told(`Could not confirm the edit. Check the sheet before retrying. ${error instanceof Error ? error.message : ""}`);
          }
          return `Saved and verified ${file.name ?? id}, ${sheet}: ${changes.map((c) => c.cell).join(", ")}.`;
        },
      }),
    ],
  },
  outlook: {
    maker: "microsoft",
    multiAccount: true,
    scopes: ["Mail.Read", "Calendars.ReadBasic"],
    tools: [
      define({
        name: "outlook_search",
        description: "Search Microsoft 365 Outlook work mail. Use outlook_read with a message id and the same account for the body and attachment ids.",
        input: {
          query: z.string().describe("Outlook search terms such as subject:invoice, from:vendor@example.com or hasAttachments:true. Empty for recent mail."),
          most: z.number().optional().describe("Up to 25 messages, default 10."),
          ...ACCOUNT,
        },
        run: async ({ query, most = 10 }, call) => {
          const params = new URLSearchParams({ $select: `${MAIL_FIELDS},bodyPreview`, $top: String(Math.min(25, Math.max(1, Math.trunc(most)))) });
          if (query.trim()) params.set("$search", JSON.stringify(query.trim()));
          else params.set("$orderby", "receivedDateTime desc");
          const page = await call<GraphPage<OutlookMessage>>(`${GRAPH}/messages?${params}`);
          const lines = page.value.map((mail) => [...outlookHeaders(mail), ...(mail.hasAttachments ? ["Has attachments"] : []), mail.bodyPreview].join("\n"));
          if (page["@odata.nextLink"]) lines.push("More mail matches. Narrow the search or ask for up to 25 results.");
          return lines.join("\n\n") || "No mail matches.";
        },
      }),
      define({
        name: "outlook_read",
        description: "Read one Microsoft 365 Outlook message and list its file attachments for outlook_attachment.",
        input: { id: z.string().describe("Message id from outlook_search"), ...ACCOUNT },
        run: async ({ id }, call) => {
          const url = `${GRAPH}/messages/${outlookId(id)}`;
          const mail = await call<OutlookMessage>(`${url}?$select=${MAIL_FIELDS},ccRecipients,body`, { headers: { Prefer: 'outlook.body-content-type="text"' } });
          const lines = outlookHeaders(mail);
          const files = await call<GraphPage<OutlookFile>>(`${url}/attachments?$select=id,name,contentType,size&$top=100`);
          for (const file of files.value) {
            const key = file["@odata.type"] === "#microsoft.graph.fileAttachment" ? `attachment_id ${file.id}` : "not a downloadable file";
            lines.push(`File: ${file.name} (${file.contentType}, ${file.size} bytes, ${key})`);
          }
          if (files["@odata.nextLink"]) lines.push("More attachments were omitted.");
          const body = mail.body?.content ?? "";
          return [...lines, "", limitedMail(mail.body?.contentType?.toLowerCase() === "html" ? wordsOn(body) : body)].join("\n");
        },
      }),
      define({
        name: "outlook_attachment",
        description: "Download an Outlook file attachment such as an invoice to attachments/ in your folder. Use the same account as outlook_read.",
        input: { id: z.string().describe("Message id"), attachment_id: z.string().describe("File attachment id from outlook_read"), ...ACCOUNT },
        run: async ({ id, attachment_id }, call, context) => {
          const url = `${GRAPH}/messages/${outlookId(id)}/attachments/${outlookId(attachment_id)}`;
          const file = await call<OutlookFile>(`${url}?$select=id,name,size`);
          if (file["@odata.type"] !== "#microsoft.graph.fileAttachment") throw new Told("Only Outlook file attachments can be downloaded.");
          if (file.size > DOWNLOAD_BYTES) throw new Told("That attachment is larger than the 25 MB download limit.");
          const { bytes, cut } = await call<Binary>(`${url}/$value`, { bytes: true });
          if (cut) throw new Told("That attachment is larger than the 25 MB download limit.");
          const saved = saveAttachment(context.agentHome, file.name, bytes);
          return `Saved attachment to ${saved} (${bytes.byteLength.toLocaleString("en")} bytes).`;
        },
      }),
      define({
        name: "outlook_events",
        description: "Read Microsoft 365 Outlook events including recurring occurrences on the signed-in account's default calendar. Use outlook_free_busy for other people's availability.",
        input: OUTLOOK_WINDOW,
        run: async ({ from, to }, call) => {
          const params = new URLSearchParams({
            ...outlookWindow(from, to),
            $select: "id,subject,start,end,isAllDay,isCancelled,showAs,location,organizer",
            $orderby: "start/dateTime",
            $top: String(EVENTS_MOST),
          });
          const page = await call<GraphPage<OutlookEvent>>(`${GRAPH}/calendarView?${params}`, { headers: { Prefer: 'outlook.timezone="UTC"' } });
          const lines = page.value.map((event) => {
            const when = [event.start, event.end].map(({ dateTime }) => dateTime.replace(/(\.0+)?Z?$/, "Z")).join(" to ");
            return [event.subject || "(No title)", when, event.isAllDay && "all day", event.isCancelled ? "cancelled" : event.showAs, event.location?.displayName, event.organizer && recipient(event.organizer), `id ${event.id}`].filter(Boolean).join(" · ");
          });
          if (page["@odata.nextLink"]) lines.push("More events were omitted. Check a shorter time range.");
          return lines.join("\n") || "No events on the default Outlook calendar then.";
        },
      }),
      define({
        name: "outlook_free_busy",
        description: "Check shared Exchange free/busy without meeting details, up to seven days. Include each person's email, including your own if needed. Never report a common free time if any schedule is unknown.",
        input: { schedules: z.array(z.string()).describe("1 to 20 email addresses of people or rooms"), ...OUTLOOK_WINDOW },
        run: ({ schedules, from, to }, call) => availability(call, schedules, from, to),
      }),
    ],
  },
  notion: { maker: "notion", multiAccount: false, scopes: [], tools: [], server: NOTION },
};

/** A connection the person signs in to: an app, or a server they added. */
type SignedIn = OAuthConnection | ServerId;

const isOAuth = (connection: Connection): connection is OAuthConnection => CONNECTIONS[connection].kind === "oauth";
const isLocal = (connection: Connection): connection is LocalConnection | "workbook" => CONNECTIONS[connection].kind === "local";

/** Fresh sign-ins require all requested scopes; existing token renewals accept minimum scopes so prior logins keep working. */
function allowsAll(connection: OAuthConnection, granted: Granted, strict = false): boolean {
  const app = APPS[connection];
  const scopes = granted.scope?.split(" ") ?? [];
  if (app.maker === "microsoft") {
    const graph = scopes.map((scope) => scope.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//, ""));
    return app.scopes.every((scope) => graph.includes(scope.toLowerCase()));
  }
  if (strict) return app.scopes.every((scope) => scopes.includes(scope));
  const required = app.requiredScopes ?? app.scopes;
  if (!required.every((scope) => scopes.includes(scope))) return false;
  if (app.anyScopeOf && !app.anyScopeOf.some((scope) => scopes.includes(scope))) return false;
  return true;
}

export const CONNECTION_TOOLS: { name: string; description: string; checked?: "acts"; input: z.ZodRawShape; connection: Connection }[] = [
  ...(Object.keys(APPS) as OAuthConnection[]).flatMap((connection) => APPS[connection].tools.map((tool) => ({ ...tool, connection }))),
  ...WORKBOOK_TOOLS,
  ...APPLE_TOOLS.map(({ name, description, checked, input, connection }) => ({ name, description, checked, input, connection })),
];

// A token with less than this left is renewed before it is used.
const FRESH_MS = 2 * 60_000;
const GRANT_MS = 10_000;
// The longest a server the person added, and whoever signs people in to it, are given to say how. An app waits ten seconds for Sidebots.
const DISCOVER_MS = 8_000;
const DAY_MS = 24 * 60 * 60_000;
// The furthest back a job's check looks for what came while none ran.
const CATCH_UP_MS = 7 * DAY_MS;
const THREADS_AT_ONCE = 20;

export function createConnections(
  store: Store,
  clients: Partial<Record<Maker | "googleMac", string>>,
  request: typeof fetch = fetch,
  now: () => number = Date.now,
  local: { runCalendar?: CalendarRunner; runJxa?: JxaRunner; isMac?: () => boolean; extractPdf?: typeof extractPdfText; reach?: Reach } = {},
) {
  const signIns = new Map<string, { state: string; device?: string; client: string; redirect: string; verifier: string; until: number; issuer: string; namesIssuer: boolean; granter: Granter }>();
  const localGen = new Map<string, number>();
  const tokens = new Map<string, { token: string; until: number; canWriteDrive: boolean }>();
  const renewals = new Map<string, Promise<string>>();
  const reach = local.reach ?? reachPublic;
  const signInKey = (personId: string, connection: ConnectionId) => `${personId} ${connection}`;
  const bumpLocal = (personId: string, connection: Connection) => {
    const key = signInKey(personId, connection);
    const next = (localGen.get(key) ?? 0) + 1;
    localGen.set(key, next);
    return next;
  };
  const tokenKey = (personId: string, connection: ConnectionId, kept: Kept) => `${personId} ${connection} ${kept.identity ?? kept.account.toLowerCase()}`;
  const checkMac = local.isMac ?? isMac;
  const runJxa = local.runJxa ?? runOsascript;
  const runCalendar = local.runCalendar ?? nativeCalendar;

  const serverOf = (personId: string, id: ServerId): McpServer | undefined => store.servers(personId).find((each) => each.id === id);
  const nameOfConnection = (personId: string, connection: ConnectionId) => (isServer(connection) ? serverOf(personId, connection)?.name ?? "That server" : CONNECTIONS[connection].name);
  /** What an agent is told to do about a connection that isn't signed in. Only an app can be connected from a chat. */
  const howToConnect = (connection: SignedIn) => (isServer(connection) ? "The person can sign in to it under Settings → Connections." : `Call \`connect\` with \`${connection}\`, which asks the person to sign in to it.`);
  const makerOf = (maker: Maker): Granter => ({ ...MAKERS[maker], ask: request });

  const grant = async ({ name, token, resource, ask }: Granter, fields: Record<string, string>): Promise<Granted | Refused> => {
    const response = await ask(token, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ ...(resource && { resource }), ...fields }).toString(),
      signal: AbortSignal.timeout(GRANT_MS),
    });
    const { words } = await wordsIn(response);
    let result: Granted | Refused | null = null;
    try {
      result = JSON.parse(words);
    } catch {
      // An answer that isn't one of OAuth's grants nothing.
    }
    if (result && typeof result === "object" && "error" in result) return result;
    if (!response.ok || typeof result?.access_token !== "string" || !result.access_token || (result.expires_in !== undefined && !(result.expires_in > 0))) throw new Error(`${name} didn't return a usable sign-in. Try again.`);
    return result;
  };

  const listed = (personId: string, connection: ConnectionId): Connected => {
    if (isServer(connection)) {
      const server = serverOf(personId, connection);
      if (!server) throw new Error("That server was removed.");
      const { host } = new URL(server.url);
      const account = server.open || store.connection(personId, connection) ? host : null;
      return { connection, name: server.name, allows: `Your agents can use the tools at ${host}.`, logo: SERVER_LOGO, kind: "server", account, accounts: account ? [{ account }] : [], available: true };
    }
    const meta = CONNECTIONS[connection];
    const kept = store.connectionAccounts(personId, connection);
    const needsSetup = connection === "outlook" && !clients.microsoft && !kept.length;
    const available = meta.kind === "local" ? checkMac() : !needsSetup;
    return {
      connection,
      name: meta.name,
      allows: connection === "workbook" && kept.length ? `Selected “${kept[0].account}”. Turn off to revoke access, then turn on to choose another file.` : needsSetup ? OUTLOOK_SETUP : meta.allows,
      logo: meta.logo,
      kind: meta.kind,
      account: kept[0]?.account ?? null,
      accounts: kept.map(({ account, problem }) => ({ account, ...(problem && { problem }) })),
      available,
    };
  };

  const hold = (personId: string, connection: ConnectionId, kept: Kept, granted: Granted) => {
    tokens.set(tokenKey(personId, connection, kept), { token: granted.access_token, canWriteDrive: connection === "drive" && allowsAll("drive", granted, true), until: now() + (granted.expires_in ?? Infinity) * 1000 - FRESH_MS });
    return granted.access_token;
  };

  const inHand = (personId: string, connection: ConnectionId, kept: Kept) => {
    const held = tokens.get(tokenKey(personId, connection, kept));
    return held && held.until > now() ? held.token : undefined;
  };

  function resolveAccount(personId: string, connection: SignedIn, requested?: string) {
    const name = nameOfConnection(personId, connection);
    const accounts = store.connectionAccounts(personId, connection);
    if (connection === "outlook" && !clients.microsoft && !accounts.length) throw new Told(OUTLOOK_SETUP);
    if (accounts.length === 0) throw new Told(`${name} isn't connected. ${howToConnect(connection)}`);
    if (!requested?.trim()) return accounts[0];
    const match = accounts.find((each) => each.account.trim().toLowerCase() === requested.trim().toLowerCase());
    if (!match) {
      throw new Told(`No connected ${name} account named "${requested}". Connected accounts: ${accounts.map((a) => a.account).join(", ")}.`);
    }
    return match;
  }

  function forgetRejectedClient(personId: string, connection: SignedIn, client: string | undefined, error: string | null, issuer?: string) {
    if (!isServer(connection) || error !== "invalid_client") return false;
    const server = serverOf(personId, connection);
    if (server?.registration && server.registration.client === client && (!issuer || server.registration.issuer === issuer)) {
      store.setServer(personId, { ...server, registration: undefined });
    }
    return true;
  }

  /** Renews the exact bound account. Never substitutes a different connected account when an account is revoked. */
  async function renewed(personId: string, connection: SignedIn, kept: Kept): Promise<string> {
    const name = nameOfConnection(personId, connection);
    const connect = howToConnect(connection);
    const granter: Granter = isServer(connection) ? { name, ...kept.auth!, ask: reach } : makerOf(APPS[connection].maker);
    const granted = await grant(granter, {
      client_id: kept.client ?? (isServer(connection) ? "" : clients[APPS[connection].maker] ?? ""),
      grant_type: "refresh_token",
      refresh_token: kept.token,
      ...(connection === "outlook" && { scope: [...MAKERS.microsoft.scopes, ...APPS.outlook.scopes].join(" ") }),
    });
    // If the person re-signed this exact account while renewal was in flight, use its replacement token.
    const latest = store.connection(personId, connection, kept.account);
    if (!latest || latest.identity !== kept.identity) throw new Told(`${name} (${kept.account}) was removed. ${connect}`);
    if (latest.token !== kept.token || (latest.grant ?? "") !== (kept.grant ?? "")) return inHand(personId, connection, latest) ?? renewed(personId, connection, latest);
    if (!("error" in granted) && (isServer(connection) || allowsAll(connection, granted, false))) {
      if (connection === "outlook" && granted.id_token && microsoftIdentity(claims(granted)) !== kept.identity) throw new Told("Microsoft returned a different account. Reconnect Outlook.");
      if (granted.refresh_token && granted.refresh_token !== kept.token) store.setConnection(personId, connection, { ...latest, token: granted.refresh_token });
      return hold(personId, connection, kept, granted);
    }
    // What a server the person added says in its own words stays out of the chat, since anyone can run one.
    if ("error" in granted && granted.error !== "invalid_grant" && !forgetRejectedClient(personId, connection, kept.client, granted.error)) throw new Told(`${granter.name} wouldn't renew the sign-in${isServer(connection) || connection === "outlook" ? "." : ` to ${name}: ${granted.error_description ?? granted.error}`}`);
    const hadMultiple = store.connectionAccounts(personId, connection).length > 1;
    store.setConnection(personId, connection, null, kept.account);
    tokens.delete(tokenKey(personId, connection, kept));
    throw new Told(`${name}${hadMultiple ? ` (${kept.account})` : ""} is no longer connected. ${connect}`);
  }

  async function token(personId: string, connection: SignedIn, account?: string): Promise<string> {
    const kept = resolveAccount(personId, connection, account);
    if (kept.expires !== undefined) {
      if (kept.expires === null || kept.expires > now()) return kept.token;
      store.setConnection(personId, connection, null, kept.account);
      throw new Told(`${nameOfConnection(personId, connection)} is no longer connected. ${howToConnect(connection)}`);
    }
    const held = inHand(personId, connection, kept);
    if (held) return held;
    const key = tokenKey(personId, connection, kept);
    const renewal = renewals.get(key) ?? renewed(personId, connection, kept).finally(() => renewals.delete(key));
    renewals.set(key, renewal);
    return renewal;
  }

  const checkedDrive = new Map<string, number>();
  function driveStatus(personId: string, kept: Kept, access: string, problem?: DriveProblem) {
    const current = store.connection(personId, "drive", kept.account);
    const key = tokenKey(personId, "drive", kept);
    if (!current || current.grant !== kept.grant || tokens.get(key)?.token !== access) return;
    if (problem?.status === 401) tokens.delete(key);
    if (current.problem !== problem?.message) store.setConnection(personId, "drive", { ...current, problem: problem?.message });
  }

  async function callFor(personId: string, connection: OAuthConnection, signal?: AbortSignal, account?: string, checkAllowed?: () => string | null): Promise<Call> {
    const { name } = CONNECTIONS[connection];
    const kept = resolveAccount(personId, connection, account);
    const held = await token(personId, connection, kept.account);
    const call = async <Said>(url: string, { method = "GET", body, rawBody, headers: extraHeaders, text, bytes }: CallRequest = {}) => {
      const denied = checkAllowed?.();
      if (denied) throw new Told(denied);
      signal?.throwIfAborted();
      const current = store.connection(personId, connection, kept.account);
      if (!current || current.identity !== kept.identity || (connection === "drive" && current.grant !== kept.grant)) {
        throw new Told(`${name} is no longer connected as ${kept.account}.`);
      }
      const response = await request(url, {
        method,
        ...(connection === "outlook" && { redirect: "error" }),
        signal,
        headers: {
          Authorization: `Bearer ${held}`,
          ...(body !== undefined && rawBody === undefined && { "Content-Type": "application/json" }),
          ...extraHeaders,
        },
        body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) {
        const error = await refusal(response, name, url);
        if (error instanceof DriveProblem) driveStatus(personId, kept, held, error);
        throw error;
      }
      if (connection === "drive" && url.startsWith(DRIVE) && current.problem) driveStatus(personId, kept, held);
      if (bytes) return (await bytesIn(response, DOWNLOAD_BYTES)) as Said;
      if (text) return (await wordsIn(response)) as Said;
      const answered = (await response.json().catch((error) => {
        if (response.status !== 204 && method === "GET") throw error;
        return {};
      })) as Said;
      return answered;
    };
    return Object.assign(call, { account: kept.account });
  }

  /**
   * The servers a person's agents can use now, of those `allowed`: the
   * address of each, whether it is open to anyone, what changes when its
   * sign-in does, and its path at the gateway. The path changes with the
   * sign-in, so a turn that began under one never goes on under another.
   */
  function ready(personId: string, allowed: ConnectionId[] | null): { id: SignedIn; name: string; url: string; open: boolean; identity: string; path: string }[] {
    const apps = (Object.keys(APPS) as OAuthConnection[]).flatMap((id) => (APPS[id].server ? [{ id, name: CONNECTIONS[id].name, url: APPS[id].server, open: false }] : []));
    return [...apps, ...store.servers(personId)].flatMap(({ id, name, url, open }) => {
      if (allowed && !allowed.includes(id)) return [];
      const kept = open ? undefined : store.connection(personId, id);
      if (!open && !kept) return [];
      const identity = kept ? `${kept.account}\0${kept.grant ?? ""}` : url;
      return [{ id, name, url, open, identity, path: `${id}/${createHash("sha256").update(identity).digest("hex").slice(0, 16)}` }];
    });
  }

  // The turns that run now, by the pass each was given to its servers.
  const turns = new Map<string, { personId: string; allowed: () => ConnectionId[] | null; approve?: ApproveCall }>();
  const gateway = createGateway(async (pass, path, asked) => {
    const turn = turns.get(pass);
    const find = () => (turn && turns.has(pass) ? ready(turn.personId, turn.allowed()).find((each) => each.path === path) : undefined);
    const at = find();
    if (!turn || !at) return null;
    const connection = at.id;
    if (asked.body) {
      let rpc;
      try {
        rpc = JSON.parse(typeof asked.body === "string" ? asked.body : new TextDecoder("utf-8", { fatal: true }).decode(asked.body));
      } catch {
        return new Response(null, { status: 400 });
      }
      if (!rpc || typeof rpc !== "object" || Array.isArray(rpc)) return new Response(null, { status: 400 });
      asked.body = JSON.stringify(rpc);
      if (rpc.method === "tools/call") {
        const { name, arguments: input = {} } = rpc.params ?? {};
        if (typeof name !== "string" || !name || !input || typeof input !== "object" || Array.isArray(input)) return new Response(null, { status: 400 });
        if (connection !== "notion" || !NOTION_READS.has(name.replaceAll("_", "-"))) {
          const reason = turn.approve ? await turn.approve(at.name, name, input, asked.signal!) : "This action needs approval.";
          if (reason !== null) return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { isError: true, content: [{ type: "text", text: reason }] } });
        }
      }
    }
    const send = async (held?: string) => {
      // The person may have taken the server from the agent, or changed its sign-in, while a token was asked for.
      if (!find() || asked.signal?.aborted) return null;
      return reach(at.url, { ...asked, headers: { ...asked.headers, ...(held && { authorization: `Bearer ${held}` }) } });
    };
    const held = at.open ? undefined : await token(turn.personId, connection);
    const answer = await send(held);
    if (answer?.status !== 401) return answer;
    // A server that refuses its token has ended it early, so it is asked once more with a new one. One with nothing to renew needs the person to sign in again.
    await answer.body?.cancel();
    const kept = store.connection(turn.personId, connection);
    if (held && kept && kept.expires === undefined) {
      const key = tokenKey(turn.personId, connection, kept);
      if (tokens.get(key)?.token === held) tokens.delete(key);
      return send(await token(turn.personId, connection, kept.account));
    }
    if (find()) {
      if (held) store.setConnection(turn.personId, connection, null);
      else if (isServer(connection)) store.setServer(turn.personId, { ...serverOf(turn.personId, connection)!, open: false });
    }
    return new Response(null, { status: 401 });
  });

  /** Starts a sign-in, and answers the page it opens. */
  function begin(personId: string, connection: SignedIn, device: string | undefined, at: { authorize: string; client: string; redirect: string; asks: Record<string, string>; scopes: string[]; issuer: string; namesIssuer: boolean; granter: Granter }): SignIn {
    const { client, redirect, issuer, namesIssuer, granter } = at;
    const [state, verifier] = [randomBytes(16).toString("base64url"), randomBytes(32).toString("base64url")];
    signIns.set(signInKey(personId, connection), { state, device, client, redirect, verifier, until: now() + SIGN_IN_MS, issuer, namesIssuer, granter });
    const page = new URL(at.authorize);
    const asked = {
      ...at.asks,
      ...(granter.resource && { resource: granter.resource }),
      client_id: client,
      redirect_uri: redirect,
      response_type: "code",
      ...(at.scopes.length && { scope: at.scopes.join(" ") }),
      state,
      // PKCE: the maker hands tokens only to whoever holds the verifier for this challenge.
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    };
    for (const [name, value] of Object.entries(asked)) page.searchParams.set(name, value);
    return { url: page.href, redirect };
  }

  /**
   * Starts a job's check on the one account it keeps to, which fails when it
   * is no longer connected. `before` is what that account's last check found.
   * `settled`, called once the check has read all it needs, fails when the
   * agent or the job lost the account meanwhile.
   */
  async function pinnedCheck(personId: string, connection: "gmail" | "calendar", trigger: string, last: ConditionCheck | undefined, stop: AbortSignal, checkAllowed?: () => string | null, wait = 15_000) {
    const { name } = CONNECTIONS[connection];
    const allowed = () => {
      const denied = checkAllowed?.();
      if (denied) throw new Error(denied);
    };
    allowed();
    const connected = store.connectionAccounts(personId, connection);
    if (!connected.length) throw new Error(`Connect ${name} to check this job.`);
    const same = (each: { account: string }, account: string) => each.account.toLowerCase() === account.toLowerCase();
    const pinned = last?.account ? connected.find((each) => same(each, last.account)) : connected[0];
    if (!pinned) throw new Error(`This job checks ${name} for ${last!.account}, which is no longer connected. Reconnect ${last!.account}, or clear and re-save its ${trigger} to switch accounts.`);
    const { account } = pinned;
    return {
      account,
      before: last?.at !== undefined && same(last, account) ? last : undefined,
      at: now(),
      call: await callFor(personId, connection, AbortSignal.any([stop, AbortSignal.timeout(wait)]), account, checkAllowed),
      settled() {
        allowed();
        if (!store.connectionAccounts(personId, connection).some((each) => same(each, account))) throw new Error(`The ${name} account changed during the check.`);
      },
    };
  }

  return {
    async checkDrive(personId: string) {
      await Promise.all(store.connectionAccounts(personId, "drive").map(async (kept) => {
        const key = tokenKey(personId, "drive", kept);
        if ((checkedDrive.get(key) ?? 0) > now()) return;
        checkedDrive.set(key, now() + FRESH_MS);
        const access = await token(personId, "drive", kept.account).catch(() => undefined);
        if (!access) return;
        try {
          await probeDrive(request, access);
          driveStatus(personId, kept, access);
        } catch (error) {
          if (error instanceof DriveProblem) driveStatus(personId, kept, access, error);
        }
      }));
    },

    list(personId: string): Connected[] {
      return [...(Object.keys(CONNECTIONS) as Connection[]), ...store.servers(personId).map(({ id }) => id)].map((connection) => listed(personId, connection));
    },

    /** Adds a server by its address, once an MCP server answers there and says how to sign in to it when it needs that. */
    async addServer(personId: string, { name, url }: { name: string; url: string }): Promise<Connected> {
      const called = name.trim();
      if (!called || called.length > SERVER_NAME_CHARS || /\p{Cc}/u.test(called)) throw new Error(`Give the server a name of up to ${SERVER_NAME_CHARS} characters.`);
      const address = publicAddress(url).href;
      const signal = AbortSignal.timeout(DISCOVER_MS);
      const { open, challenge } = await greet(reach, address, signal);
      if (!open) await discover(reach, address, challenge, signal);
      const same = store.servers(personId).find((each) => each.url === address);
      if (same) throw new Error(`You've already added that server, as ${same.name}.`);
      const slug = called.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 20);
      const id: ServerId = `mcp-${slug ? `${slug}-` : ""}${randomBytes(3).toString("hex")}`;
      store.setServer(personId, { id, name: called, url: address, open });
      return listed(personId, id);
    },

    /** Starts a sign-in to a server the person added, as the server now says it works. */
    async signInServer(personId: string, id: ServerId, device?: Pick<Device, "id">): Promise<SignIn> {
      const server = serverOf(personId, id);
      if (!server) throw new Error("That server was removed.");
      const signal = AbortSignal.timeout(DISCOVER_MS);
      const { challenge } = await greet(reach, server.url, signal);
      const at = await discover(reach, server.url, challenge, signal);
      // Sidebots' file says what it is to whoever reads one, as Notion does. Anyone else is asked for a client id.
      const file = at.takesFile && clients.notion;
      const known = server.registration?.issuer === at.issuer && server.registration.client;
      const client = file || known || await register(reach, at, SIGN_IN_REDIRECT, signal);
      const current = serverOf(personId, id);
      if (!current) throw new Error("That server was removed.");
      if (!file && !known) store.setServer(personId, { ...current, registration: { issuer: at.issuer, client } });
      return begin(personId, id, device?.id, { ...at, client, redirect: SIGN_IN_REDIRECT, asks: {}, granter: { name: server.name, token: at.token, resource: at.resource, ask: reach } });
    },

    listed,

    account(personId: string, connection: ConnectionId): string | null {
      return listed(personId, connection).account;
    },

    accounts(personId: string, connection: Connection): string[] {
      return store.connectionAccounts(personId, connection).map((each) => each.account);
    },

    isMultiAccount(connection: Connection): boolean {
      return isOAuth(connection) && APPS[connection].multiAccount;
    },

    async setLocal(personId: string, connection: Connection, enabled: boolean): Promise<Connected> {
      if (!isLocal(connection)) throw new Error(`${CONNECTIONS[connection].name} signs in with OAuth.`);
      const gen = bumpLocal(personId, connection);
      let selected: Kept = { account: LOCAL_ACCOUNT, token: "local" };
      if (enabled) {
        if (!checkMac()) throw new Error(`${CONNECTIONS[connection].name} is only available on a Mac.`);
        if (connection === "workbook") {
          const path = await chooseWorkbook(runJxa);
          selected = { account: basename(path), token: path, grant: randomUUID() };
        } else if (connection === "apple_calendar") await runCalendar({ action: "probe" });
        else await probeLocalAccess(connection, runJxa, checkMac);
        if (localGen.get(signInKey(personId, connection)) !== gen) return listed(personId, connection);
      }
      store.setConnection(personId, connection, enabled ? selected : null, undefined, true);
      return listed(personId, connection);
    },

    signIn(personId: string, connection: Connection, device?: Pick<Device, "id" | "kind">): SignIn {
      if (!isOAuth(connection)) throw new Error(`${CONNECTIONS[connection].name} runs locally on this Mac and doesn't need OAuth sign-in.`);
      const { maker, scopes } = APPS[connection];
      const { name, authorize, asks, redirect, scopes: who, issuer } = MAKERS[maker];
      const client = maker === "google" && device?.kind === "desktop" ? clients.googleMac ?? clients.google : clients[maker];
      if (!client && maker === "microsoft") throw new Error(OUTLOOK_SETUP);
      if (!client) throw new Error(`Sidebots on your computer isn't set up to sign in to ${name}.`);
      return begin(personId, connection, device?.id, { authorize, client, redirect: redirect(client), asks, scopes: [...who, ...scopes], issuer, namesIssuer: false, granter: makerOf(maker) });
    },

    cancel(personId: string, connection: ConnectionId, device: string, state: string) {
      const id = signInKey(personId, connection);
      const pending = signIns.get(id);
      if (pending?.device === device && pending.state === state) signIns.delete(id);
    },

    async finish(personId: string, connection: ConnectionId, url: string, device?: string): Promise<Connected> {
      if (!isServer(connection) && !isOAuth(connection)) throw new Error(`${CONNECTIONS[connection].name} doesn't use OAuth sign-in.`);
      const multiAccount = !isServer(connection) && APPS[connection].multiAccount;
      const id = signInKey(personId, connection);
      const pending = signIns.get(id);
      const expired = "That sign-in has run out. Start it again.";
      if (!pending?.verifier || pending.device !== device || pending.until <= now()) throw new Error(expired);
      const { client, issuer, granter } = pending;
      const { name } = granter;
      const back = signInReply(url, pending.redirect, pending.state);
      if ((back.has("iss") || pending.namesIssuer) && (back.getAll("iss").length !== 1 || back.get("iss") !== issuer)) throw new Error("Unexpected sign-in provider. Start again.");
      const verifier = pending.verifier;
      pending.verifier = "";
      let granted: Granted | Refused;
      try {
        forgetRejectedClient(personId, connection, client, back.get("error"), issuer);
        const code = back.get("code");
        if (!code) throw new Error(`${name} didn't sign you in.`);
        granted = await grant(granter, { client_id: client, grant_type: "authorization_code", code, redirect_uri: pending.redirect, code_verifier: verifier });
        if (signIns.get(id) !== pending || pending.until <= now()) throw new Error(expired);
        if (connection === "drive" && !("error" in granted) && granted.refresh_token && allowsAll(connection, granted, true)) {
          await probeDrive(request, granted.access_token);
          if (signIns.get(id) !== pending || pending.until <= now()) throw new Error(expired);
        }
        if ("error" in granted) {
          forgetRejectedClient(personId, connection, client, granted.error, issuer);
          throw new Error(`${name} couldn't complete sign-in. Please try again.`);
        }
      } finally {
        if (signIns.get(id) === pending) signIns.delete(id);
      }
      if (isServer(connection)) {
        const server = serverOf(personId, connection);
        if (!server) throw new Error(expired);
        const { host } = new URL(server.url);
        const lasting = granted.refresh_token ? { token: granted.refresh_token } : { token: granted.access_token, expires: granted.expires_in === undefined ? null : now() + granted.expires_in * 1000 };
        const kept = { account: host, ...lasting, grant: randomUUID(), client, auth: { token: granter.token, resource: granter.resource! } };
        tokens.delete(tokenKey(personId, connection, kept));
        store.setConnection(personId, connection, kept, undefined, true);
        if (granted.refresh_token) hold(personId, connection, kept, granted);
        return listed(personId, connection);
      }
      const { maker } = APPS[connection];
      if (!granted.refresh_token || !allowsAll(connection, granted, true)) {
        throw new Error(`${name} didn't allow everything ${CONNECTIONS[connection].name} needs. Connect it again, and allow all it asks for.`);
      }
      const { account: label, identity } = MAKERS[maker].account(granted);
      const account = label?.trim() || name;
      if (!multiAccount) {
        for (const old of store.connectionAccounts(personId, connection)) tokens.delete(tokenKey(personId, connection, old));
      }
      const kept = { account, identity, token: granted.refresh_token, grant: randomUUID(), ...((maker === "google" || maker === "microsoft") && { client }) };
      store.setConnection(personId, connection, kept, undefined, !multiAccount);
      hold(personId, connection, kept, granted);
      return listed(personId, connection);
    },

    remove(personId: string, connection: Connection, account?: string): Connected {
      signIns.delete(signInKey(personId, connection));
      bumpLocal(personId, connection);
      for (const each of store.connectionAccounts(personId, connection)) {
        if (!account || each.account.toLowerCase() === account.toLowerCase()) tokens.delete(tokenKey(personId, connection, each));
      }
      store.setConnection(personId, connection, null, account);
      return listed(personId, connection);
    },

    /** Forgets a server the person added, with its sign-in and every agent's access to it. */
    removeServer(personId: string, id: ServerId): void {
      signIns.delete(signInKey(personId, id));
      for (const each of store.connectionAccounts(personId, id)) tokens.delete(tokenKey(personId, id, each));
      store.removeServer(personId, id);
    },

    /** Has a turn use the servers of the person's connections, of those `allowed`, which is read again at each use. A server whose sign-in can't be renewed is left out. */
    serve(personId: string, allowed: () => ConnectionId[] | null = () => null, approve?: ApproveCall): Served {
      const pass = randomBytes(32).toString("base64url");
      turns.set(pass, { personId, allowed, approve });
      const identities = () => Object.fromEntries(ready(personId, allowed()).map(({ id, identity }) => [id, identity]));
      return {
        allowed: identities,
        servers: async () => {
          const made = ready(personId, allowed());
          if (!made.length) return {};
          const origin = await gateway.origin();
          const usable = await Promise.all(made.map(({ id, open }) => open || token(personId, id).then(() => true, () => false)));
          const still = identities();
          return Object.fromEntries(made.flatMap(({ id, name, identity, path }, index) => (usable[index] && still[id] === identity ? [[id, { name, url: `${origin}/${path}`, token: pass }]] : [])));
        },
        close: () => void turns.delete(pass),
      };
    },

    async matchingMail(personId: string, query: string, last: ConditionCheck | undefined, stop: AbortSignal, checkAllowed?: () => string | null): Promise<Checked> {
      const { account, before, at, call, settled } = await pinnedCheck(personId, "gmail", "Gmail search", last, stop, checkAllowed);
      const search = before ? `(${query}) after:${Math.floor(before.at! / 1000) - 60}` : query;
      const { messages = [], nextPageToken } = await searchMail(call, search, 500);
      if (nextPageToken) throw new Error("More than 500 emails match. Narrow the search or check more often.");
      settled();
      const ids = messages.map(({ id }) => id);
      const seen = new Set(before?.ids);
      return { check: { account, at, ids }, fresh: ids.filter((id) => !seen.has(id)) };
    },

    /**
     * The mail the person sent that has had no answer for `days` days: the
     * last one in its thread, sent to someone else. Each check takes up where
     * the last stopped, so a thread is told once. The first looks a week
     * further back. An automatic reply is no answer.
     */
    async unansweredMail(personId: string, days: number, last: ConditionCheck | undefined, stop: AbortSignal, checkAllowed?: () => string | null): Promise<Checked> {
      const { account, before, at, call, settled } = await pinnedCheck(personId, "gmail", "trigger", last, stop, checkAllowed, 60_000);
      const until = at - days * DAY_MS;
      const since = Math.max(before?.at ?? 0, until - CATCH_UP_MS);
      const fresh: string[] = [];
      if (since < until) {
        const { messages = [], nextPageToken } = await searchMail(call, `in:sent after:${Math.floor(since / 1000) - 1} before:${Math.ceil(until / 1000) + 1}`, 500);
        if (nextPageToken) throw new Error("More than 500 sent emails to look through. Check more often.");
        const threads = [...new Set(messages.map(({ threadId }) => threadId))];
        const asked = "format=metadata&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Auto-Submitted";
        for (let from = 0; from < threads.length; from += THREADS_AT_ONCE) {
          const read = await Promise.all(threads.slice(from, from + THREADS_AT_ONCE).map((id) =>
            call<{ messages?: Mail[] }>(`${GMAIL}/threads/${encodeURIComponent(id)}?${asked}`).catch((error: unknown) => {
              if (error instanceof Told && error.status === 404) return { messages: [] };
              throw error;
            }),
          ));
          for (const { messages: mails = [] } of read) {
            const mail = mails.filter((each) => !each.labelIds?.some((label) => label === "DRAFT" || label === "TRASH") && !/^auto-/i.test(header(each, "Auto-Submitted"))).at(-1);
            const sent = Number(mail?.internalDate);
            const to = mail ? `${header(mail, "To")} ${header(mail, "Cc")}`.match(/[^\s<>,;:"]+@[^\s<>,;:"]+/g) ?? [] : [];
            if (mail?.labelIds?.includes("SENT") && sent > since && sent <= until && to.some((address) => address.toLowerCase() !== account.toLowerCase())) fresh.push(mail.id);
          }
        }
      }
      settled();
      return { check: { account, at: Math.max(since, until), ids: [] }, fresh };
    },

    async approachingMeetings(personId: string, minutes: number, last: ConditionCheck | undefined, stop: AbortSignal, checkAllowed?: () => string | null): Promise<Checked> {
      const { account, before, at, call, settled } = await pinnedCheck(personId, "calendar", "meeting trigger", last, stop, checkAllowed);
      const until = at + minutes * 60_000;
      const { events, more, failed } = await eventsBetween(call, new Date(at).toISOString(), new Date(until + 1000).toISOString());
      settled();
      const meetings = events.filter(({ event }) => event.start?.dateTime && starts(event) > at && starts(event) <= until && !declined(event));
      const ids = meetings.map(({ event }) => `${event.iCalUID ?? event.id} ${starts(event)}`);
      const seen = new Set(before?.ids);
      const kept = more || failed.length ? [...new Set([...ids, ...Array.from(seen).filter((id) => timeIn(id) > at)])] : ids;
      return { check: { account, at, ids: kept }, fresh: meetings.flatMap(({ event, on }, index) => (seen.has(ids[index]) ? [] : [`id ${event.id} on calendar ${on.id}`])) };
    },

    /**
     * The meetings that ended at least `minutes` minutes ago. Each check takes
     * up where the last stopped, so a meeting is told once, and the first one
     * tells none. When a calendar couldn't be read in full, the next check
     * looks at the same time again, past the ids of the meetings told by then.
     */
    async endedMeetings(personId: string, minutes: number, last: ConditionCheck | undefined, stop: AbortSignal, checkAllowed?: () => string | null): Promise<Checked> {
      const { account, before, at, call, settled } = await pinnedCheck(personId, "calendar", "meeting trigger", last, stop, checkAllowed, 60_000);
      const until = at - minutes * 60_000;
      const since = Math.max(before?.at ?? until, until - CATCH_UP_MS);
      const told = new Set(before?.ids.filter((id) => timeIn(id) > since));
      const fresh: string[] = [];
      let whole = true;
      for (let from = since; from < until; from += DAY_MS) {
        const to = Math.min(from + DAY_MS, until);
        const { events, more, failed } = await eventsBetween(call, new Date(from).toISOString(), new Date(to).toISOString());
        if (more || failed.length) whole = false;
        for (const { event, on } of events) {
          const end = Date.parse(event.end?.dateTime ?? "");
          const id = `${event.iCalUID ?? event.id} ${end}`;
          if (!(end > from && end <= to) || declined(event) || told.has(id)) continue;
          told.add(id);
          fresh.push(`id ${event.id} on calendar ${on.id}`);
        }
      }
      settled();
      return { check: whole ? { account, at: Math.max(since, until), ids: [] } : { account, at: since, ids: [...told] }, fresh };
    },

    async calendarQuestion(personId: string, tool: string, input: EventChanges & { id?: string; calendar?: string; account?: string }, signal: AbortSignal, checkAllowed?: () => string | null): Promise<{ question: Question; account: string }> {
      const kept = resolveAccount(personId, "calendar", input.account);
      const call = await callFor(personId, "calendar", signal, kept.account, checkAllowed);
      const on = await calendarNamed(call, input.calendar);
      const current = input.id !== undefined ? await eventOn(call, on, input.id) : undefined;
      const changingTime = input.start !== undefined || input.end !== undefined;
      const action = tool === "calendar_add_event" ? "Add" : tool === "calendar_remove_event" ? "Remove" : changingTime ? "Move" : "Update";
      const title = current ? current.summary : input.title;
      const facts: Question["facts"] = [["Calendar", on.primary ? "Primary" : nameOf(on)]];
      if (store.connectionAccounts(personId, "calendar").length > 1 || input.account) facts.push(["Account", kept.account]);
      if (current) facts.push([changingTime ? "From" : "When", eventTime(current.start, current.end)]);
      if (changingTime) {
        const start = input.start === undefined ? current?.start : moment(input.start, "start");
        const end = input.end === undefined ? current?.end : moment(input.end, "end");
        facts.push([current ? "To" : "When", eventTime(start, end)]);
      }
      if (current && input.title !== undefined) facts.push(["New title", input.title || "(No title)"]);
      if (input.place !== undefined) facts.push(["Place", input.place || "Remove location"]);
      if (input.guests) {
        const guests = input.guests.join(", ");
        facts.push(["Guests", guests.length > 80 ? `${input.guests.length} invited · See details` : guests || "Remove all guests"]);
      }
      if (input.notes !== undefined) facts.push(["Notes", input.notes ? "See details" : "Remove notes"]);
      return {
        account: kept.account,
        question: { kind: "tool", title: CONNECTIONS.calendar.name, what: `${action} “${title || "(No title)"}”?`, facts, detail: JSON.stringify({ ...input, account: kept.account }, null, 2) },
      };
    },

    async gmailQuestion(personId: string, tool: string, input: Record<string, unknown>, signal: AbortSignal, checkAllowed?: () => string | null): Promise<{ question: Question; account: string }> {
      const requested = typeof input.account === "string" ? input.account : undefined;
      const kept = resolveAccount(personId, "gmail", requested);
      const showAccount = store.connectionAccounts(personId, "gmail").length > 1 || Boolean(requested);
      if (tool === "gmail_send" || tool === "gmail_draft") {
        const toList = Array.isArray(input.to) ? input.to.map(String) : [];
        const ccList = Array.isArray(input.cc) ? input.cc.map(String) : [];
        const to = toList.join(", ");
        const cc = ccList.join(", ");
        let subject = typeof input.subject === "string" ? input.subject : "";
        if (typeof input.answers === "string" && input.answers) {
          const call = await callFor(personId, "gmail", signal, kept.account, checkAllowed);
          const answered = await call<Mail>(`${GMAIL}/messages/${encodeURIComponent(input.answers)}?format=metadata&metadataHeaders=Subject`);
          const base = header(answered, "Subject");
          if (base) subject = base.replace(/^(?!re:)/i, "Re: ");
        }
        const shownSubject = subject || (input.answers ? "Reply" : "(No subject)");
        const facts: Question["facts"] = [];
        if (showAccount) facts.push(["From", kept.account]);
        if (to) facts.push(["To", to.length > 80 ? `${toList.length} recipients · See details` : to]);
        if (cc) facts.push(["Cc", cc.length > 80 ? `${ccList.length} copied · See details` : cc]);
        const detail = [
          `From: ${kept.account}`,
          `To: ${to || "(none)"}`,
          ...(cc ? [`Cc: ${cc}`] : []),
          `Subject: ${shownSubject}`,
          "",
          typeof input.body === "string" ? input.body : "",
        ].join("\n");
        const verb = tool === "gmail_draft" ? "Save draft" : "Send";
        return { account: kept.account, question: { kind: "tool", title: CONNECTIONS.gmail.name, what: `${verb} “${shownSubject}”?`, facts, detail } };
      }
      if (input.trash && hasOtherGmailMods(input as Record<string, never>)) {
        throw new Told("Don't combine trash with other modifications.");
      }
      const ids = Array.isArray(input.ids) ? input.ids.map(String) : [];
      const actions = [
        input.trash && "Move to Trash",
        input.archive && "Archive",
        input.mark_read && "Mark as read",
        input.mark_unread && "Mark as unread",
        input.star && "Star",
        input.unstar && "Unstar",
        Array.isArray(input.add_labels) && input.add_labels.length && `Add ${input.add_labels.join(", ")}`,
        Array.isArray(input.remove_labels) && input.remove_labels.length && `Remove ${input.remove_labels.join(", ")}`,
      ].filter(Boolean) as string[];
      const previews: string[] = [];
      if (ids.length) {
        const call = await callFor(personId, "gmail", signal, kept.account, checkAllowed);
        const looked = await Promise.allSettled(
          ids.map((id) => call<Mail>(`${GMAIL}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`)),
        );
        for (let i = 0; i < looked.length; i++) {
          const res = looked[i];
          if (res.status === "fulfilled") {
            const from = header(res.value, "From") || "(Unknown sender)";
            const subj = header(res.value, "Subject") || "(No subject)";
            previews.push(`• ${subj} — ${from} (${ids[i]})`);
          } else {
            if (res.reason instanceof Told && (res.reason.status === 401 || isInsufficientScope(res.reason))) throw res.reason;
            previews.push(`• ${ids[i]}`);
          }
        }
      }
      const facts: Question["facts"] = [["Emails", `${ids.length} ${ids.length === 1 ? "message" : "messages"}`]];
      if (showAccount) facts.push(["Account", kept.account]);
      const detail = [
        `Account: ${kept.account}`,
        `Actions: ${actions.join(", ") || "Modify mail"}`,
        "",
        ...(previews.length ? previews : ids.map((id) => `• ${id}`)),
      ].join("\n");
      return { account: kept.account, question: { kind: "tool", title: CONNECTIONS.gmail.name, what: `${actions.join(", ") || "Modify mail"}?`, facts, detail } };
    },

    driveQuestion(personId: string, _tool: string, input: Record<string, unknown>): { question: Question; account: string } {
      const requested = typeof input.account === "string" ? input.account : undefined;
      const kept = resolveAccount(personId, "drive", requested);
      const name = typeof input.name === "string" ? input.name : "Untitled";
      const kind = input.kind === "sheet" ? "Google Sheet" : input.kind === "csv" ? "CSV" : input.kind === "text" ? "Text file" : "Google Doc";
      const facts: Question["facts"] = [["Type", kind]];
      if (store.connectionAccounts(personId, "drive").length > 1 || requested) facts.push(["Account", kept.account]);
      if (typeof input.folder === "string" && input.folder) facts.push(["Folder ID", input.folder]);
      const detail = [`Account: ${kept.account}`, `Name: ${name}`, `Type: ${kind}`, "", typeof input.content === "string" ? input.content : ""].join("\n");
      return { account: kept.account, question: { kind: "tool", title: CONNECTIONS.drive.name, what: `Create “${name}”?`, facts, detail } };
    },

    async appleQuestion(personId: string, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<Question | null> {
      const appleTool = APPLE_TOOLS.find((each) => each.name === tool);
      if (!appleTool) return null;
      if (appleTool.connection === "apple_calendar") {
        if (!checkMac() || !store.connection(personId, appleTool.connection)) throw new Error("Turn on Apple Calendar on this Mac first.");
        return appleCalendarQuestion(tool, input, runCalendar, signal);
      }
      if (!checkMac() || !store.connection(personId, appleTool.connection)) return buildAppleQuestion(tool, input, async () => "{}");
      return buildAppleQuestion(tool, input, runJxa, signal);
    },

    async use(personId: string, toolName: string, input: unknown, context: ToolContext = {}): Promise<string> {
      if (WORKBOOK_TOOLS.some((tool) => tool.name === toolName)) {
        const kept = store.connection(personId, "workbook");
        if (!checkMac() || !kept) return "Choose an Excel workbook on the Mac under Settings → Connections.";
        const allowed = () => {
          context.signal?.throwIfAborted();
          const denied = context.checkAllowed?.();
          if (denied || store.connection(personId, "workbook")?.grant !== kept.grant) throw new Error(denied ?? "The workbook selection changed. Read it again.");
        };
        try {
          allowed();
          return await useWorkbook(kept.token, toolName, input, allowed, context.ask);
        } catch (error) {
          return `Excel workbook: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      const appleTool = APPLE_TOOLS.find((each) => each.name === toolName);
      if (appleTool) {
        const meta = CONNECTIONS[appleTool.connection];
        if (!checkMac()) return `${meta.name} is only available on a Mac.`;
        if (!store.connection(personId, appleTool.connection)) {
          return `${meta.name} isn't turned on yet. The person can turn it on under Settings → Connections.`;
        }
        try {
          const denied = () => context.checkAllowed?.(appleTool.connection) || (!store.connection(personId, appleTool.connection) ? "Apple Calendar was turned off." : null);
          const calendar: CalendarRunner = async (request, signal) => {
            const reason = denied();
            if (reason) throw new Error(reason);
            return runCalendar(request, signal);
          };
          const googleAccounts = new Set<string>();
          const googleBusy: GoogleBusy = async ({ account, calendar }, range) => {
            const refused = () => denied() || context.checkAllowed?.("calendar") || null;
            if (refused()) throw new Error("Calendar access denied.");
            const call = await callFor(personId, "calendar", context.signal, account, refused);
            const times = await googleBusyTimes(call, calendar, range);
            googleAccounts.add(call.account);
            return times;
          };
          const result = await appleTool.run(input as never, { runJxa, runCalendar: calendar, googleBusy }, context.signal);
          if (appleTool.connection === "apple_calendar" && denied()) throw new Error("Calendar access changed. Check the result before retrying.");
          for (const account of googleAccounts) {
            if (context.checkAllowed?.("calendar") || !store.connection(personId, "calendar", account)) throw new Error("Google Calendar access changed. Discarded availability.");
          }
          return result;
        } catch (error) {
          return `${meta.name} failed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      const entry = (Object.keys(APPS) as OAuthConnection[]).flatMap((connection) => APPS[connection].tools.map((tool) => ({ tool, connection }))).find(({ tool }) => tool.name === toolName);
      if (!entry) return `You have no tool called ${toolName}.`;
      const { name } = CONNECTIONS[entry.connection];
      const requestedAccount = input && typeof input === "object" && "account" in input && typeof (input as { account?: unknown }).account === "string" ? (input as { account: string }).account : undefined;
      try {
        const kept = resolveAccount(personId, entry.connection, requestedAccount);
        const { account } = kept;
        const call = await callFor(personId, entry.connection, context.signal, account, context.checkAllowed);
        const given = toolName === "drive_edit_sheet" ? z.strictObject(entry.tool.input).parse(input) : input;
        return await entry.tool.run(given as never, call, {
          ...context, account,
          canWriteDrive: tokens.get(tokenKey(personId, entry.connection, kept))?.canWriteDrive,
          extractPdf: local.extractPdf ?? context.extractPdf,
        });
      } catch (error) {
        const words = error instanceof Told ? error.message : `${name} couldn't be reached: ${error instanceof Error ? error.message : String(error)}`;
        if (entry.connection === "drive" && !context.signal?.aborted) {
          if (error instanceof DriveProblem) context.notify?.(error.message);
          else if (toolName === "drive_search") context.notify?.("Google Drive search failed. Results from other apps may be incomplete. Retry or check Settings → Connections.");
        }
        return words;
      }
    },
  };
}

export type Connections = ReturnType<typeof createConnections>;

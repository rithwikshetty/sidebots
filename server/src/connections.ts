// The apps outside Sidebots that a person's agents use as them: how the person
// signs in to each, and the tools it gives their agents. An app whose maker
// runs a server that gives its tools, as MCP, has no tools here: a turn is
// handed the server with a token, and the provider it runs on reads the
// server's tools and uses them. For the rest, this is the only module that
// talks to the app.

import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { CONNECTIONS, SIGN_IN, SIGN_IN_MS, signInReply, type Connected, type Connection, type Question, type SignIn } from "./contract.ts";
import type { Store, ConditionCheck, Device } from "./store.ts";

/** What a maker's token address answers when it grants: a token that works for `expires_in` seconds, the one that outlasts it, what they let their holder do, and who signed in: to Google, in `id_token`, and to Notion, the workspace they chose. */
type Granted = { access_token: string; expires_in: number; refresh_token?: string; scope?: string; id_token?: string; workspace_name?: string };
type Refused = { error: string; error_description?: string };

/**
 * The tool servers of the connections a person has made whose makers run one,
 * by connection: each with its address and a token that asks it as the person.
 */
export type Servers = Partial<Record<Connection, { url: string; token: string }>>;

const NOTION = "https://mcp.notion.com/mcp";

/**
 * How a person signs in with an app's maker: OAuth's authorization code flow
 * with PKCE, which is how an app that can keep no secret signs in.
 * `authorize` is the maker's page the person signs in on, `asks` is what that
 * page takes besides what OAuth names, and `token` is where the code the page
 * hands back is swapped for tokens. `scopes` go with every sign-in.
 * `resource` is the server the tokens are for, when the maker is told it with
 * every request. `account` reads who signed in from what was granted, when
 * the maker says. `redirect` is the address the page goes to once the person
 * has signed in, for the client id Sidebots signs in with.
 */
type SignInWith = {
  name: string;
  authorize: string;
  issuer: string;
  asks: Record<string, string>;
  token: string;
  scopes: string[];
  resource?: string;
  account(granted: Granted): string | undefined;
  redirect(client: string): string;
};

/** The makers of the apps. */
const MAKERS: Record<"google" | "notion", SignInWith> = {
  google: {
    name: "Google",
    ...SIGN_IN.google,
    // Offline access has Google grant a token that lasts, and asking for consent has it grant one at every sign-in, not only the first.
    asks: { access_type: "offline", prompt: "consent" },
    token: "https://oauth2.googleapis.com/token",
    // These have Google say who signed in.
    scopes: ["openid", "email"],
    // The id token names the account. It comes straight from Google, so there is no signature to check.
    account: (granted) => (JSON.parse(Buffer.from(granted.id_token?.split(".")[1] ?? "", "base64url").toString() || "{}") as { email?: string }).email,
  },
  notion: {
    name: "Notion",
    ...SIGN_IN.notion,
    asks: {},
    token: "https://mcp.notion.com/token",
    scopes: ["default"],
    resource: NOTION,
    // Notion names the workspace the person signed in to, and not the person.
    account: (granted) => granted.workspace_name,
  },
};
type Maker = keyof typeof MAKERS;

/** Something a tool can't do, in words the agent reads. */
class Told extends Error {}

/** Asks an app something as the person, and answers what the app said. With `text`, it answers what the app sent as `Read`, its words and not its JSON. */
type Call = <Said>(url: string, request?: { method?: string; body?: unknown; text?: true }) => Promise<Said>;
/** What a file says, as far as Sidebots reads it, and whether the file goes on past that. */
type Read = { words: string; cut: boolean };
// The most of a file Sidebots downloads, which is the most Google exports of one of its own.
const READ_BYTES = 10 * 1024 * 1024;
/** The words an answer carries, up to READ_BYTES of them, reading no further. */
async function wordsIn(response: Response): Promise<Read> {
  const chunks: Uint8Array[] = [];
  let had = 0;
  const reader = response.body?.getReader();
  while (reader && had <= READ_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    had += value.length;
  }
  await reader?.cancel().catch(() => undefined);
  // A cut can split a character, which then reads as one that can't be shown.
  return { words: new TextDecoder().decode(Buffer.concat(chunks).subarray(0, READ_BYTES)).replace(/\uFFFD$/, ""), cut: had > READ_BYTES };
}

/**
 * A tool an app gives the agents: its name, what the agent is told it does,
 * what it takes, and what it does through `call`, in words the agent reads. A
 * tool that is `checked` acts as the person: it changes something in the app
 * or speaks as them, as sending a mail does.
 */
type AppTool<Input extends z.ZodRawShape = z.ZodRawShape> = {
  name: string;
  description: string;
  checked?: "acts";
  input: Input;
  run(input: z.infer<z.ZodObject<Input>>, call: Call): Promise<string>;
};
const define = <Input extends z.ZodRawShape>(tool: AppTool<Input>): AppTool => tool as AppTool;

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
// The most of a mail's words an agent is given.
const MAIL_CHARS = 40_000;
type Part = { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: Part[] };
type Mail = { id: string; threadId: string; labelIds?: string[]; snippet?: string; payload?: Part };

const header = (mail: Mail, name: string) => mail.payload?.headers?.find((each) => each.name.toLowerCase() === name.toLowerCase())?.value ?? "";
/** The headers a mail has among `names`, a line each. */
const headers = (mail: Mail, names: string[]) => names.flatMap((name) => (header(mail, name) ? [`${name}: ${header(mail, name)}`] : []));
const everyPart = (part: Part): Part[] => [part, ...(part.parts ?? []).flatMap(everyPart)];
/** Text with HTML's names for characters as the characters. */
const unescaped = (text: string) =>
  text.replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code))).replace(/&amp;/g, "&");
/** A page of HTML as the words on it. */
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
/** What a mail says: its plain text when it has some, and otherwise its HTML as words. */
function mailWords(mail: Mail): string {
  const parts = everyPart(mail.payload ?? {}).filter((part) => !part.filename && part.body?.data);
  // A mail can say what it says in several parts, as one does with a picture set between its paragraphs.
  const read = (type: string) => parts.filter((part) => part.mimeType === type).map((part) => Buffer.from(part.body!.data!, "base64url").toString().trim()).filter(Boolean).join("\n\n") || undefined;
  const page = read("text/html");
  const words = read("text/plain") ?? (page ? wordsOn(page) : "");
  return words.length > MAIL_CHARS ? `${words.slice(0, MAIL_CHARS)}\n\nThe mail goes on past here.` : words;
}
/** A search with each day it looks before or after as the instant that day starts by this machine's clock. Gmail reads a day alone as one that starts at midnight in California. */
const byThisClock = (query: string) =>
  query.replace(/\b(after|before|newer|older):(\d{4})[/-](\d{1,2})[/-](\d{1,2})\b/gi, (_, word: string, year: string, month: string, day: string) => `${word}:${Math.floor(new Date(Number(year), Number(month) - 1, Number(day)).getTime() / 1000)}`);
const searchMail = (call: Call, query: string, most: number) =>
  call<{ messages?: { id: string }[]; nextPageToken?: string }>(`${GMAIL}/messages?${new URLSearchParams({ q: byThisClock(query), maxResults: String(most) })}`);
/** A value as one line of a mail's header. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();
/** A subject as a mail's header carries it: as it is in ASCII, and encoded otherwise. */
const subjectLine = (subject: string) => (/^[\x20-\x7e]*$/.test(oneLine(subject)) ? oneLine(subject) : `=?UTF-8?B?${Buffer.from(oneLine(subject)).toString("base64")}?=`);

const CALENDAR = "https://www.googleapis.com/calendar/v3";
// The most events one look at the calendars answers, and asks Google for of each calendar, and the most of an event's notes.
const EVENTS_MOST = 50;
const NOTES_CHARS = 300;
/** A calendar in the person's list in Google Calendar: their own, which is `primary`, and each one they made, follow or were shared. `selected` is whether they have it ticked there, `summaryOverride` is the name they gave it, and `accessRole` is what they may do with its events. */
type Calendar = { id: string; summary?: string; summaryOverride?: string; primary?: boolean; selected?: boolean; accessRole?: string };
const nameOf = (calendar: Calendar) => calendar.summaryOverride ?? calendar.summary ?? "(No name)";
/** Whether the person can read a calendar's events and not change them, as with one they follow. */
const readOnly = (calendar: Calendar) => calendar.accessRole === "reader" || calendar.accessRole === "freeBusyReader";
/** The person's own calendar, by the name Google has for it whoever asks. */
const OWN: Calendar = { id: "primary", primary: true };
/** The person's calendars in Google Calendar, ticked or not. */
const calendarsOf = async (call: Call) => (await call<{ items?: Calendar[] }>(`${CALENDAR}/users/me/calendarList?maxResults=250`)).items ?? [];
/** The calendar an agent named, by its id or by its name when one calendar has it. With none named it is the person's own. */
async function calendarNamed(call: Call, named?: string): Promise<Calendar> {
  const wanted = named?.trim();
  if (!wanted || wanted === OWN.id) return OWN;
  const calendars = await calendarsOf(call);
  const called = calendars.filter((calendar) => nameOf(calendar).toLowerCase() === wanted.toLowerCase());
  const found = calendars.find((calendar) => calendar.id === wanted) ?? (called.length === 1 ? called[0] : undefined);
  if (!found) throw new Told(`The person has no one calendar called ${wanted}. Their calendars: ${calendars.map((calendar) => `${nameOf(calendar)} (id ${calendar.id})`).join(", ")}.`);
  return found;
}
/** Where Google keeps a calendar's events. */
const eventsOf = (calendar: Calendar) => `${CALENDAR}/calendars/${encodeURIComponent(calendar.id)}/events`;
/** The zone of this machine's clock, which Google is asked to answer an event's times in. */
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
/** A time as an agent writes one, as an instant. A time with no zone is this machine's own, and a day alone is the start of it. */
function instant(time: string, name: string): string {
  const at = new Date(DAY.test(time) ? `${time}T00:00` : time);
  if (Number.isNaN(at.getTime())) throw new Told(`${name} must be a time such as 2026-11-16T17:00.`);
  return at.toISOString();
}
/** When an event starts or ends, as Google takes it: a day alone for an event that takes whole days, and otherwise an instant. Naming the other as null changes an event from one to the other. */
const moment = (time: string, name: string) => (DAY.test(time) ? { date: time, dateTime: null } : { date: null, dateTime: instant(time, name) });
type EventChanges = { title?: string; start?: string; end?: string; place?: string; notes?: string; guests?: string[] };
/** An event as Google takes one, from the parts of it an agent gave. */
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
  const date = { weekday: "short", day: "numeric", month: "short", year: "numeric" } as const;
  if (start.date && end.date) {
    to.setDate(to.getDate() - 1);
    return `${new Intl.DateTimeFormat("en-GB", date).formatRange(from, to)}, all day`;
  }
  return new Intl.DateTimeFormat("en-GB", { ...date, hour: "numeric", minute: "2-digit", hour12: true }).formatRange(from, to);
}

/** When an event starts, as a number to sort by. One that takes whole days starts with its first day, by this machine's clock. */
const starts = (event: Event) => Date.parse(event.start?.dateTime ?? `${event.start?.date}T00:00`);
/** An event as an agent reads it, on the calendar it is on, with its notes cut to `notes` characters. One on a calendar that isn't the person's own names the calendar. Google marks as `self` the guest whose calendar an event is on, who is the person only on their own. */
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
  return { events: events.slice(0, EVENTS_MOST), more, failed, unticked: calendars.filter((each) => !looked.includes(each)).map(nameOf) };
}

const EVENT_PARTS = {
  place: z.string().optional().describe("Where it is"),
  notes: z.string().optional().describe("What the event says about itself"),
  guests: z.array(z.string()).optional().describe("Who is invited, each an email address. Google mails each of them the invitation."),
};
const WHEN = "as YYYY-MM-DDTHH:MM by this machine's clock, or as YYYY-MM-DD for an event that takes whole days";
const ON = { calendar: z.string().optional().describe("The calendar the event is on: its id or its name, as calendar_events and calendar_list give them. Leave it out for the person's own calendar.") };

const DRIVE = "https://www.googleapis.com/drive/v3";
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

/**
 * What Sidebots knows of each connection: whose app it is, what its sign-in
 * asks that maker to allow, and the tools it gives the agents, or `server`,
 * where its maker serves them.
 */
const APPS: Record<Connection, { maker: Maker; scopes: string[]; tools: AppTool[]; server?: string }> = {
  gmail: {
    maker: "google",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send"],
    tools: [
      define({
        name: "gmail_search",
        description: "Search the person's Gmail. Answers the mail that matches, newest first, each with its id, who it is from and to, its subject, its date and how it starts, and says so when more mail matches than it answers. Read one in full with gmail_read.",
        input: {
          query: z.string().describe("What to look for, in the words Gmail's own search takes, such as `from:anna newer_than:7d`, `is:unread` or `subject:invoice`"),
          most: z.number().optional().describe("How many to answer at most, up to 25. 10 when left out."),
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
        description: "Read one mail in the person's Gmail in full: who it is from and to, where it asks for answers to go, its subject, its date, what it says and the names of the files sent with it.",
        input: { id: z.string().describe("The mail's id, as gmail_search gives it") },
        run: async ({ id }, call) => {
          const mail = await call<Mail>(`${GMAIL}/messages/${encodeURIComponent(id)}?format=full`);
          const files = everyPart(mail.payload ?? {}).flatMap((part) => (part.filename ? [part.filename] : []));
          return [...headers(mail, ["From", "Reply-To", "To", "Cc", "Subject", "Date"]), ...(files.length ? [`Files: ${files.join(", ")}`] : []), "", mailWords(mail)].join("\n");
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
        },
        run: async ({ to, subject, body, cc = [], answers }, call) => {
          if (to.length === 0) throw new Told("Say who the mail goes to.");
          const answered = answers ? await call<Mail>(`${GMAIL}/messages/${encodeURIComponent(answers)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject`) : undefined;
          const id = answered && header(answered, "Message-ID");
          // Gmail keeps an answer in a thread only under the subject of the mail it answers.
          const about = answered ? header(answered, "Subject").replace(/^(?!re:)/i, "Re: ") : subject;
          if (!about) throw new Told("Say the mail's subject.");
          const head = [
            `To: ${to.map(oneLine).join(", ")}`,
            ...(cc.length ? [`Cc: ${cc.map(oneLine).join(", ")}`] : []),
            `Subject: ${subjectLine(about)}`,
            ...(id ? [`In-Reply-To: ${id}`, `References: ${[header(answered, "References"), id].filter(Boolean).join(" ")}`] : []),
            "MIME-Version: 1.0",
            "Content-Type: text/plain; charset=utf-8",
            "Content-Transfer-Encoding: base64",
          ];
          const raw = `${head.join("\r\n")}\r\n\r\n${Buffer.from(body).toString("base64").replace(/.{76}/g, "$&\r\n")}`;
          await call(`${GMAIL}/messages/send`, { method: "POST", body: { raw: Buffer.from(raw).toString("base64url"), ...(answered && { threadId: answered.threadId }) } });
          return `Sent to ${[...to, ...cc].map(oneLine).join(", ")}.`;
        },
      }),
    ],
  },
  calendar: {
    maker: "google",
    // The first is for the events of every calendar, and the second for which calendars the person has.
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
        },
        run: async ({ from, to, text, calendar }, call) => {
          const { events, more, failed, unticked } = await eventsBetween(call, instant(from, "from"), instant(to, "to"), text, calendar);
          const left = failed.map(({ on, why }) => `The calendar ${nameOf(on)} is left out. ${why instanceof Error ? why.message : String(why)}`);
          const none = events.length || more ? [] : [`The calendars have nothing then.${unticked.length ? ` Not looked at, since the person has them unticked: ${unticked.join(", ")}.` : ""}`];
          return [...none, ...events.map(({ event, on }) => eventLines(event, on)), ...(more ? ["The calendars have more then than this. Look in a shorter time for the rest."] : []), ...left].join("\n\n");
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
        input: {},
        run: async (_, call) =>
          (await calendarsOf(call))
            .map((calendar) => [nameOf(calendar), `id ${calendar.id}`, calendar.primary && "the person's own", calendar.selected ? "ticked" : "unticked", readOnly(calendar) && "read only"].filter(Boolean).join(", "))
            .join("\n") || "The person has no calendars.",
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
        run: async ({ calendar, ...event }, call) => {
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
        run: async ({ id, calendar, ...changes }, call) => {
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
    scopes: ["https://www.googleapis.com/auth/drive.readonly"],
    tools: [
      define({
        name: "drive_search",
        description:
          "Search the person's Google Drive, their own files and the shared drives they are in. Answers the files that match, each with its id, its name, its kind, when it last changed, who owns it and its link, and says when more match than it answers. With no words, answers the files changed most lately. Read one with drive_read.",
        input: {
          text: z.string().optional().describe("Words in the file's name or in what it says"),
          kind: z.enum(Object.keys(KINDS) as [keyof typeof KINDS, ...(keyof typeof KINDS)[]]).optional().describe("Keep to one kind of file"),
          folder: z.string().optional().describe("A folder's id, as this search gives it, to look only at what is in that folder"),
          most: z.number().optional().describe("How many to answer at most, up to 25. 10 when left out."),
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
        description: `Read one file in the person's Google Drive: a Google Doc as Markdown, the first tab of a Google Sheet as CSV, the words of Google Slides, or a text file such as a CSV or JSON, ${FILE_CHARS.toLocaleString("en")} characters at a time. Other files, such as a PDF or an image, answer only what the file is and its link.`,
        input: {
          id: z.string().describe("The file's id, as drive_search gives it"),
          from: z.number().optional().describe("Where to start reading, in characters, as the last read of the file said. 0 when left out."),
        },
        run: async ({ id, from = 0 }, call) => {
          const about = (fileId: string) => call<DriveFile>(`${DRIVE}/files/${encodeURIComponent(fileId)}?${new URLSearchParams({ fields: FILE_FIELDS, ...EVERY_DRIVE })}`);
          const named = await about(id);
          const file = named.shortcutDetails?.targetId ? await about(named.shortcutDetails.targetId) : named;
          const at = `${DRIVE}/files/${encodeURIComponent(file.id)}`;
          const type = file.mimeType ?? "";
          if (type === KINDS.folder[1]) return `${fileLines(file)}\n\nThis is a folder. See what is in it with drive_search and its id as \`folder\`.`;
          const exported = EXPORTS[type];
          if (!exported && !isText(type)) return `${fileLines(file)}\n\nSidebots can't read this kind of file as words. The person can open it at its link.`;
          const read = await call<Read>(exported ? `${at}/export?${new URLSearchParams({ mimeType: exported })}` : `${at}?${new URLSearchParams({ alt: "media", ...EVERY_DRIVE })}`, { text: true });
          const words = read.words.replace(/<?data:image\/[\w.+-]+;base64,[\w+/=]+>?/g, "(a picture)");
          const start = Math.min(Math.max(Math.trunc(from), 0), words.length);
          const end = start + FILE_CHARS;
          const after =
            end < words.length ? `The file goes on. Read on with from ${end}.`
            : read.cut ? "The file goes on, past the 10 MB that Sidebots reads of a file."
            : type === KINDS.sheet[1] ? "That is the sheet's first tab. The person can open the rest at its link."
            : undefined;
          return [fileLines(file), start ? `From character ${start}:` : undefined, words.slice(start, end), after].filter((line) => line !== undefined).join("\n\n");
        },
      }),
    ],
  },
  notion: { maker: "notion", scopes: [], tools: [], server: NOTION },
};

/** Whether what a maker granted allows all a connection needs. It allows less when the person unticked part of what the sign-in asked for, and when the sign-in asked for less than the connection needs. */
const allowsAll = (connection: Connection, granted: Granted) => APPS[connection].scopes.every((scope) => granted.scope?.split(" ").includes(scope));

/** Every connection's tools, each with the connection it is of. */
export const CONNECTION_TOOLS = (Object.keys(APPS) as Connection[]).flatMap((connection) => APPS[connection].tools.map((tool) => ({ ...tool, connection })));

// A token can go to a turn for as long as the turn runs, so one in hand with less than this left is replaced.
const TURN_MS = 30 * 60_000;
// How long a maker has to answer a request for tokens, since a turn waits for it before it starts.
const GRANT_MS = 10_000;

/**
 * A person's connections. `clients` holds the client id each maker gave this
 * Sidebots, and a maker with none can't be signed in to. A phone starts a
 * sign-in, opens its page, and brings back the address the page ended on,
 * which carries a code that works once. `finish` swaps the code for the
 * maker's tokens and keeps the one that lasts. From then on every agent of
 * the person's can `use` the connection's tools.
 */
export function createConnections(store: Store, clients: Partial<Record<Maker | "googleMac", string>>, request: typeof fetch = fetch, now: () => number = Date.now) {
  const signIns = new Map<string, { state: string; device?: string; client: string; redirect: string; verifier: string; until: number }>();
  // The token each connection is asking its app with, until it runs out, and the next one while its maker is asked for it.
  const tokens = new Map<string, { token: string; until: number }>();
  const renewals = new Map<string, Promise<string>>();
  const key = (personId: string, connection: Connection) => `${personId} ${connection}`;

  /** Asks a maker for tokens. */
  const grant = async (maker: Maker, fields: Record<string, string>): Promise<Granted | Refused> => {
    const { token, resource } = MAKERS[maker];
    const asked: RequestInit = { method: "POST", redirect: "error", body: new URLSearchParams({ client_id: clients[maker] ?? "", ...(resource && { resource }), ...fields }), signal: AbortSignal.timeout(GRANT_MS) };
    const response = await request(token, asked);
    const result = await response.json() as Granted | Refused;
    if (result && "error" in result) return result;
    if (!response.ok || !result?.access_token || !(result.expires_in > 0)) throw new Error(`${MAKERS[maker].name} didn't return a usable sign-in. Try again.`);
    return result;
  };

  const listed = (personId: string, connection: Connection): Connected => ({ connection, ...CONNECTIONS[connection], account: store.connection(personId, connection)?.account ?? null });

  const hold = (personId: string, connection: Connection, granted: Granted) => {
    tokens.set(key(personId, connection), { token: granted.access_token, until: now() + granted.expires_in * 1000 - TURN_MS });
    return granted.access_token;
  };

  /** The token a connection is asking its app with, while it lasts. */
  const inHand = (personId: string, connection: Connection) => {
    const held = tokens.get(key(personId, connection));
    return held && held.until > now() ? held.token : undefined;
  };

  /** A new token for a connection, from its maker. */
  async function renewed(personId: string, connection: Connection): Promise<string> {
    const { name } = CONNECTIONS[connection];
    const connect = `Call \`connect\` with \`${connection}\`, which asks the person to sign in to it.`;
    const kept = store.connection(personId, connection);
    if (!kept) throw new Told(`${name} isn't connected. ${connect}`);
    const maker = APPS[connection].maker;
    const granted = await grant(maker, { ...(kept.client && { client_id: kept.client }), grant_type: "refresh_token", refresh_token: kept.token });
    // The person may have removed the connection, or made it again, while the maker answered. What it said is then of a sign-in that is gone.
    if (store.connection(personId, connection)?.token !== kept.token) return inHand(personId, connection) ?? renewed(personId, connection);
    if (!("error" in granted) && allowsAll(connection, granted)) {
      // A maker may answer with a new token that lasts, which ends the one before it.
      if (granted.refresh_token && granted.refresh_token !== kept.token) store.setConnection(personId, connection, { ...kept, token: granted.refresh_token });
      return hold(personId, connection, granted);
    }
    if ("error" in granted && granted.error !== "invalid_grant") throw new Told(`${MAKERS[maker].name} wouldn't renew the sign-in to ${name}: ${granted.error_description ?? granted.error}`);
    // The person took the connection back at the maker's, the maker ended it, or its sign-in allows less than the connection needs.
    store.setConnection(personId, connection, null);
    tokens.delete(key(personId, connection));
    throw new Told(`${name} is no longer connected. ${connect}`);
  }

  /** A token to ask a connection's app with as the person: the one in hand, or a new one from the maker once that has run out. */
  function token(personId: string, connection: Connection): Promise<string> {
    const held = inHand(personId, connection);
    if (held && store.connection(personId, connection)) return Promise.resolve(held);
    // Those that ask at once wait for one new token between them, since a maker may end the token that lasts as it answers with the next.
    const renewal = renewals.get(key(personId, connection)) ?? renewed(personId, connection).finally(() => renewals.delete(key(personId, connection)));
    renewals.set(key(personId, connection), renewal);
    return renewal;
  }

  async function callFor(personId: string, connection: Connection, signal?: AbortSignal): Promise<Call> {
    const { name } = CONNECTIONS[connection];
    const held = await token(personId, connection);
    return async <Said>(url: string, { method = "GET", body, text }: { method?: string; body?: unknown; text?: true } = {}) => {
      const response = await request(url, {
        method,
        signal,
        headers: { Authorization: `Bearer ${held}`, ...(body !== undefined && { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (text && response.ok) return (await wordsIn(response)) as Said;
      // An app answers some things, such as a removal, with nothing.
      const answered = (await response.json().catch((error) => {
        if (response.ok && response.status !== 204 && method === "GET") throw error;
        return {};
      })) as Said & { error?: { message?: string } };
      if (!response.ok) throw new Told(`${name} refused that: ${answered.error?.message ?? response.statusText}`);
      return answered;
    };
  }

  return {
    /** Every connection, each with the account the person connected it as. */
    list(personId: string): Connected[] {
      return (Object.keys(CONNECTIONS) as Connection[]).map((connection) => listed(personId, connection));
    },

    /** The account the person signed in to a connection with, or null while it isn't connected. */
    account(personId: string, connection: Connection): string | null {
      return listed(personId, connection).account;
    },

    /** Starts the person's sign-in to a connection, and answers where a phone opens it. It fails in words for the person. */
    signIn(personId: string, connection: Connection, device?: Pick<Device, "id" | "kind">): SignIn {
      const { maker, scopes } = APPS[connection];
      const { name, authorize, asks, redirect, scopes: who, resource } = MAKERS[maker];
      const client = maker === "google" && device?.kind === "desktop" ? clients.googleMac ?? clients.google : clients[maker];
      if (!client) throw new Error(`Sidebots on your computer isn't set up to sign in to ${name}.`);
      const [state, verifier] = [randomBytes(16).toString("base64url"), randomBytes(32).toString("base64url")];
      signIns.set(key(personId, connection), { state, device: device?.id, client, redirect: redirect(client), verifier, until: now() + SIGN_IN_MS });
      const asked = {
        ...asks,
        ...(resource && { resource }),
        client_id: client,
        redirect_uri: redirect(client),
        response_type: "code",
        scope: [...who, ...scopes].join(" "),
        state,
        // The maker hands tokens only to whoever holds what this is the hash of, so a code read off the phone is no use to anyone else.
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      };
      return { url: `${authorize}?${new URLSearchParams(asked)}`, redirect: redirect(client) };
    },

    cancel(personId: string, connection: Connection, device: string, state: string) {
      const id = key(personId, connection);
      const pending = signIns.get(id);
      if (pending?.device === device && pending.state === state) signIns.delete(id);
    },

    async finish(personId: string, connection: Connection, url: string, device?: string): Promise<Connected> {
      const { maker } = APPS[connection];
      const { name, issuer } = MAKERS[maker];
      const id = key(personId, connection);
      const pending = signIns.get(id);
      const expired = "That sign-in has run out. Start it again.";
      if (!pending?.verifier || pending.device !== device || pending.until <= now()) throw new Error(expired);
      const back = signInReply(url, pending.redirect, pending.state);
      if (back.has("iss") && (back.getAll("iss").length !== 1 || back.get("iss") !== issuer)) throw new Error("Unexpected sign-in provider. Start again.");
      const verifier = pending.verifier;
      pending.verifier = "";
      let granted: Granted | Refused;
      try {
        const code = back.get("code");
        if (!code) throw new Error(`${name} didn't sign you in.`);
        granted = await grant(maker, { client_id: pending.client, grant_type: "authorization_code", code, redirect_uri: pending.redirect, code_verifier: verifier });
        if (signIns.get(id) !== pending || pending.until <= now()) throw new Error(expired);
        if ("error" in granted) throw new Error(`${name} couldn't complete sign-in. Please try again.`);
      } finally {
        if (signIns.get(id) === pending) signIns.delete(id);
      }
      if (!granted.refresh_token || !allowsAll(connection, granted)) {
        throw new Error(`${name} didn't allow everything ${CONNECTIONS[connection].name} needs. Connect it again, and allow all it asks for.`);
      }
      store.setConnection(personId, connection, { account: MAKERS[maker].account(granted) ?? name, token: granted.refresh_token, ...(maker === "google" && { client: pending.client }) });
      hold(personId, connection, granted);
      return listed(personId, connection);
    },

    /** Forgets a connection the person made, so no agent of theirs can use it. */
    remove(personId: string, connection: Connection): void {
      signIns.delete(key(personId, connection));
      store.setConnection(personId, connection, null);
      tokens.delete(key(personId, connection));
    },

    /**
     * The tool servers of the connections the person has made whose makers
     * run one, each with a token that lasts a turn. One whose maker won't
     * renew its sign-in, or can't be reached, is left out.
     */
    async servers(personId: string): Promise<Servers> {
      const made = (Object.keys(APPS) as Connection[]).flatMap((connection) => (APPS[connection].server && store.connection(personId, connection) ? [{ connection, url: APPS[connection].server }] : []));
      const each = await Promise.all(made.map(({ connection, url }) => token(personId, connection).then((held) => [[connection, { url, token: held }]] as const, () => [])));
      return Object.fromEntries(each.flat());
    },

    async matchingMail(personId: string, query: string, last: ConditionCheck | undefined, stop: AbortSignal) {
      const account = listed(personId, "gmail").account;
      if (!account) throw new Error("Connect Gmail to check this job.");
      const before = last?.account === account ? last : undefined;
      const at = now();
      const search = before ? `(${query}) after:${Math.floor(before.at / 1000) - 60}` : query;
      const call = await callFor(personId, "gmail", AbortSignal.any([stop, AbortSignal.timeout(15_000)]));
      const { messages = [], nextPageToken } = await searchMail(call, search, 500);
      if (nextPageToken) throw new Error("More than 500 emails match. Narrow the search or check more often.");
      if (account !== listed(personId, "gmail").account) throw new Error("The Gmail account changed during the check.");
      const ids = messages.map(({ id }) => id);
      const seen = new Set(before?.ids);
      return { check: { account, at, ids }, fresh: ids.filter((id) => !seen.has(id)) };
    },

    async approachingMeetings(personId: string, minutes: number, last: ConditionCheck | undefined, stop: AbortSignal) {
      const account = listed(personId, "calendar").account;
      if (!account) throw new Error("Connect Google Calendar to check this job.");
      const before = last?.account === account ? last : undefined;
      const at = now();
      const until = at + minutes * 60_000;
      const call = await callFor(personId, "calendar", AbortSignal.any([stop, AbortSignal.timeout(15_000)]));
      const { events, more, failed } = await eventsBetween(call, new Date(at).toISOString(), new Date(until + 1000).toISOString());
      if (account !== listed(personId, "calendar").account) throw new Error("The Google Calendar account changed during the check.");
      const meetings = events.filter(({ event }) => event.start?.dateTime && starts(event) > at && starts(event) <= until && !event.attendees?.some((guest) => guest.self && guest.responseStatus === "declined"));
      const ids = meetings.map(({ event }) => `${event.iCalUID ?? event.id} ${starts(event)}`);
      const seen = new Set(before?.ids);
      const kept = more || failed.length ? [...new Set([...ids, ...Array.from(seen).filter((id) => Number(id.slice(id.lastIndexOf(" ") + 1)) > at)])] : ids;
      return { check: { account, at, ids: kept }, fresh: meetings.flatMap(({ event, on }, index) => (seen.has(ids[index]) ? [] : [`id ${event.id} on calendar ${on.id}`])) };
    },

    async calendarQuestion(personId: string, tool: string, input: EventChanges & { id?: string; calendar?: string }, signal: AbortSignal): Promise<Question> {
      const call = await callFor(personId, "calendar", signal);
      const on = await calendarNamed(call, input.calendar);
      const current = input.id !== undefined ? await eventOn(call, on, input.id) : undefined;
      const changingTime = input.start !== undefined || input.end !== undefined;
      const action = tool === "calendar_add_event" ? "Add" : tool === "calendar_remove_event" ? "Remove" : changingTime ? "Move" : "Update";
      const title = current ? current.summary : input.title;
      const facts: Question["facts"] = [["Calendar", on.primary ? "Primary" : nameOf(on)]];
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
      return { kind: "tool", title: CONNECTIONS.calendar.name, what: `${action} “${title || "(No title)"}”?`, facts, detail: JSON.stringify(input, null, 2) };
    },

    /** Uses a tool of one of the person's connections as them. Answers in words the agent reads, also when the connection isn't made or its app refuses. */
    async use(personId: string, toolName: string, input: unknown): Promise<string> {
      const tool = CONNECTION_TOOLS.find((each) => each.name === toolName);
      if (!tool) return `You have no tool called ${toolName}.`;
      const { name } = CONNECTIONS[tool.connection];
      try {
        const call = await callFor(personId, tool.connection);
        return await tool.run(input as never, call);
      } catch (error) {
        return error instanceof Told ? error.message : `${name} couldn't be reached: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };
}

export type Connections = ReturnType<typeof createConnections>;

import { mcpCall, mcpReply } from "./workspace.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type ConditionCheck } from "../src/store.ts";
import { CONNECTION_TOOLS, createConnections } from "../src/connections.ts";

// What a sign-in to Gmail, one to Google Calendar and one to Google Drive ask Google to allow, as Google names it back.
const EVERYTHING = ["openid", "userinfo.email", "gmail.modify", "calendar.events", "calendar.calendarlist.readonly", "drive.readonly", "drive.file"].map((scope) => (scope === "openid" ? scope : `https://www.googleapis.com/auth/${scope}`)).join(" ");

/** A person with Gmail, Google Calendar and Google Drive connected, and a Google that answers each request as `answer` does, with a refusal when that is a `Response`, and keeps what it was sent. Its sign-ins let their holder do what `allows` names. */
function setup(answer: (name: string, args: Record<string, any>) => unknown = () => ({}), allows = EVERYTHING) {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-test-")));
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "lasting" });
  store.setConnection(person.id, "calendar", { account: "alex@example.com", token: "lasting" });
  store.setConnection(person.id, "drive", { account: "alex@example.com", token: "lasting" });
  const sent: [name: string, args: Record<string, any>][] = [];
  const connections = createConnections(store, { google: "sidebots-test.apps.googleusercontent.com" }, async (url, init) => {
    if (String(url) === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access", expires_in: 3600, scope: allows });
    const { id, params } = mcpCall(init);
    sent.push([params.name, params.arguments]);
    const answered = answer(params.name, params.arguments);
    return answered instanceof Response ? answered : mcpReply(id, answered);
  });
  const prepareCalendar = (tool: string, input: object) => connections.calendarQuestion(person.id, tool, input, new AbortController().signal);
  return {
    sent,
    prepareCalendar,
    calendarQuestion: (tool: string, input: object) => prepareCalendar(tool, input).then((r) => r.question),
    use: (tool: string, input: unknown, context?: { agentHome?: string; checkAllowed?: () => string | null }) => connections.use(person.id, tool, input, context),
    account: () => connections.account(person.id, "calendar"),
    meetings: (minutes: number, last?: ConditionCheck) => connections.approachingMeetings(person.id, minutes, last, new AbortController().signal),
    ended: (minutes: number, last?: ConditionCheck) => connections.endedMeetings(person.id, minutes, last, new AbortController().signal),
    unanswered: (days: number, last?: ConditionCheck, allowed?: () => string | null) => connections.unansweredMail(person.id, days, last, new AbortController().signal, allowed),
  };
}

test("mail and drafts use plain text, and replies use the original subject and message id", async () => {
  const { sent, use } = setup((name) => name === "get_message" ? { id: "m1", subject: "Friday" } : { id: "d1" });
  const to = ["anna@example.com"];
  const cc = ["sam@example.com"];
  const body = "Hello Anna,\n\nFriday at 3 works. I'll bring the old cable so you can match it.\n\nAlex";
  assert.equal(await use("gmail_send", { to, subject: "Café on Friday\nBcc: someone@else.example", body, cc }), "Sent to anna@example.com, sam@example.com.");
  assert.deepEqual(sent, [["send_message", { to, cc, subject: "Café on Friday Bcc: someone@else.example", body }]]);

  const reply = { to, subject: "See you there", body: "Yes.", answers: "m1" };
  const args = { to, subject: "Re: Friday", body: "Yes.", replyToMessageId: "m1" };
  await use("gmail_send", reply);
  assert.deepEqual(sent.slice(1), [["get_message", { messageId: "m1", messageFormat: "MINIMAL" }], ["send_message", args]]);
  assert.equal(await use("gmail_draft", reply), 'Saved draft d1 ("Re: Friday") for anna@example.com.');
  assert.deepEqual(sent.slice(3), [["get_message", { messageId: "m1", messageFormat: "MINIMAL" }], ["create_draft", args]]);
  assert.equal(await use("gmail_send", { to: [], subject: "Hello", body: "Hi" }), "Say who the mail goes to.");
  assert.equal(await use("gmail_send", { to, body: "Hi" }), "Say the mail's subject.");
  assert.equal(sent.length, 5);
});

test("Gmail resolves label names and ids, reports partial updates and trashes separately", async () => {
  const { sent, use } = setup((name, args) => {
    if (name === "list_labels") return { labels: [{ labelId: "Label_1", name: "Travel" }, { labelId: "Label_2", name: "Work" }] };
    if (args.messageId === "m2") return Response.json({ error: { message: "Not found" } }, { status: 404 });
    return {};
  });
  const result = await use("gmail_modify", { ids: ["m1", "m2"], star: true, archive: true, mark_read: true, add_labels: ["travel"], remove_labels: ["Label_2"] });
  assert.match(result, /Updated 1 of 2 emails\. Failed: m2/);
  const labels = { addLabelIds: ["STARRED", "Label_1"], removeLabelIds: ["INBOX", "UNREAD", "Label_2"] };
  assert.deepEqual(sent, [
    ["list_labels", {}],
    ["update_message_labels", { messageId: "m1", ...labels }],
    ["update_message_labels", { messageId: "m2", ...labels }],
  ]);
  assert.equal(await use("gmail_modify", { ids: ["m1"], trash: true }), "Moved 1 email to Trash.");
  assert.deepEqual(sent.at(-1), ["trash_message", { messageId: "m1" }]);
});

test("a token asked for under a sign-in the person has since replaced is not used, and its refusal leaves the new connection be", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-test-")));
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "old" });
  const used: string[] = [];
  const connections = createConnections(store, { google: "sidebots-test.apps.googleusercontent.com" }, async (url, init) => {
    if (String(url) !== "https://oauth2.googleapis.com/token") {
      used.push(new Headers(init?.headers).get("Authorization")!);
      return mcpReply(mcpCall(init).id, {});
    }
    const lasting = new URLSearchParams(String(init?.body)).get("refresh_token");
    if (lasting === "new") return Response.json({ access_token: "access-new", expires_in: 3600, scope: EVERYTHING });
    // The person re-signs in the same account while Google is asked about the old token.
    store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "new" });
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  });
  assert.equal(await connections.use(person.id, "gmail_search", { query: "is:unread" }), "No mail matches.");
  assert.deepEqual([used, connections.account(person.id, "gmail")], [["Bearer access-new"], "alex@example.com"]);
});

test("an expired personal account never silently falls back to a connected work account", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-test-")));
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(person.id, "gmail", { account: "personal@example.com", token: "revoked-personal" });
  store.setConnection(person.id, "gmail", { account: "work@company.com", token: "good-work" });
  const sentAuth: string[] = [];
  const connections = createConnections(store, { google: "sidebots-test.apps.googleusercontent.com" }, async (url, init) => {
    if (String(url) === "https://oauth2.googleapis.com/token") {
      const refresh = new URLSearchParams(String(init?.body)).get("refresh_token");
      if (refresh === "revoked-personal") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "work-token", expires_in: 3600, scope: EVERYTHING });
    }
    sentAuth.push(new Headers(init?.headers).get("Authorization") ?? "");
    return mcpReply(mcpCall(init).id, { id: "sent-1" });
  });
  const reply = await connections.use(person.id, "gmail_send", { to: ["mom@example.com"], subject: "Hi", body: "Hello" });
  assert.match(reply, /Gmail \(personal@example\.com\) is no longer connected/);
  assert.deepEqual(sentAuth, []);
  assert.deepEqual(connections.accounts(person.id, "gmail"), ["work@company.com"]);
  store.close();
});

test("a mail with no plain text is read as the words of its page", async () => {
  const page = "<html><head><style>p { color: red }</style></head><body><p>Your order &amp; receipt</p><table><tr><td>Total:</td><td>&lt;£20&gt;</td></tr></table><div>Thanks<br><a class='button' data-href='https://shop.example/not-this' href='https://shop.example/track?order=7&#38;key=k'>Track it</a> <a href=\"https://shop.example/o'brien\">Yours</a></div></body></html>";
  const { sent, use } = setup(() => ({
    id: "m2",
    sender: "shop@example.com",
    addressDisplayNames: [{ emailAddress: "shop@example.com", displayName: "Shop" }],
    plaintextBody: " \r\n",
    htmlBody: page,
    attachments: [{ id: "a1", filename: "receipt.pdf", mimeType: "application/pdf" }],
    viewUrl: "https://mail.google.com/mail/u/0/#all/m2",
  }));
  assert.equal(await use("gmail_read", { id: "m2" }), "From: Shop <shop@example.com>\nFiles: receipt.pdf (application/pdf)\nOpen in Gmail: https://mail.google.com/mail/u/0/#all/m2\n\nYour order & receipt\nTotal: <£20>\nThanks\nTrack it (https://shop.example/track?order=7&key=k) Yours (https://shop.example/o'brien)");
  assert.deepEqual(sent, [["get_message", { messageId: "m2", messageFormat: "FULL_CONTENT" }]]);
  const plain = setup(() => ({ id: "m3", plaintextBody: "Here is the photo.\n\nSee you Friday.", htmlBody: page, attachments: [{ filename: "photo.jpg" }] }));
  assert.equal(await plain.use("gmail_read", { id: "m3" }), "Files: photo.jpg\n\nHere is the photo.\n\nSee you Friday.");
});

test("Gmail search reads a day by this machine's clock and reports more matches and omitted conversations", async () => {
  const threads = [{ id: "t1", messages: [{ id: "m1", labelIds: ["UNREAD"], toRecipients: ["anna@example.com"], snippet: "See you at 3" }] }];
  const { sent, use } = setup((_, args) => {
    if (args.pageSize === 1) return { threads, nextPageToken: "more" };
    if (!args.pageToken) return { nextPageToken: "next", omittedContent: { omittedReasonCounts: [{ omittedCount: 2, reason: "CONFIDENTIAL" }] } };
    return { threads };
  });
  const first = "id m1, unread\nTo: anna@example.com\nSee you at 3";
  assert.equal(await use("gmail_search", { query: "from:anna after:2026/11/20 before:2026-11-21 OLDER:2026/11/21", most: 1 }), `${first}\n\nMore mail matches than this. Ask for more at once, up to 25, or search for less.`);
  const seconds = (day: Date) => Math.floor(day.getTime() / 1000);
  const query = `from:anna after:${seconds(new Date(2026, 10, 20))} before:${seconds(new Date(2026, 10, 21))} OLDER:${seconds(new Date(2026, 10, 21))}`;
  assert.deepEqual(sent, [["search_threads", { query, pageSize: 1, view: "THREAD_VIEW_SUMMARY" }]]);
  assert.equal(await use("gmail_search", { query: "newer_than:2d" }), `${first}\n\nGmail omitted conversations: 2 confidential.`);
  const args = { query: "newer_than:2d", pageSize: 10, view: "THREAD_VIEW_SUMMARY" };
  assert.deepEqual(sent.slice(1), [["search_threads", args], ["search_threads", { ...args, pageToken: "next" }]]);
});

test("calendar searches read the primary or a named calendar with local times, notes and meeting links", async () => {
  const work = "work@import.calendar.google.com";
  const notes = `Agenda: the week ahead. ${"_".repeat(300)} Join the call: https://calls.example/standup`;
  const event = {
    id: "e1",
    summary: "Bike repair",
    conferenceUrl: "https://meet.example/bike",
    start: { dateTime: new Date("2026-11-20T15:00").toISOString() },
    end: { dateTime: new Date("2026-11-20T16:00").toISOString() },
    location: "The shop",
    attendees: [{ email: "anna@example.com", responseStatus: "accepted" }, { email: "alex@example.com", self: true, responseStatus: "tentative" }],
  };
  const standup = {
    id: "w2",
    summary: "Standup",
    recurringEventId: "w",
    conferenceData: { videoEntryPoint: { uri: "https://calls.example/abc" } },
    description: notes,
    start: { dateTime: new Date("2026-11-20T09:30").toISOString() },
    end: { dateTime: new Date("2026-11-20T10:00").toISOString() },
    attendees: [{ email: "sam@work.example", self: true, responseStatus: "declined" }],
  };
  const { sent, use } = setup((name, args) => {
    if (name === "list_calendars") return args.pageToken ? { calendars: [{ id: work, summary: "Work" }] } : { calendars: [{ id: "alex@example.com", summary: "Alex" }], nextPageToken: "next" };
    if (name === "get_event") return standup;
    if (args.calendarId === work) return {
      accessRole: "reader",
      events: [
        standup,
        { id: "w0", summary: "Day off", start: { date: "2026-11-18" }, end: { date: "2026-11-19" } },
        { id: "w1", summary: "Offsite", start: { date: "2026-11-19" }, end: { date: "2026-11-20" } },
        { id: "w5", summary: "Day after", start: { date: "2026-11-21" }, end: { date: "2026-11-22" } },
      ],
    };
    return { events: [event], ...(args.fullText === "busy" && { nextPageToken: "more" }) };
  });
  const from = "2026-11-19";
  const to = "2026-11-21T00:00";
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const range = { startTime: "2026-11-19T00:00:00", endTime: "2026-11-21T00:00:00", timeZone, orderBy: "startTime", pageSize: 50, eventType: ["DEFAULT", "OUT_OF_OFFICE", "FOCUS_TIME", "WORKING_LOCATION", "BIRTHDAY", "FROM_GMAIL"] };
  assert.equal(
    await use("calendar_events", { from, to, text: "bike", calendar: "primary" }),
    "id e1\nBike repair\n2026-11-20T15:00:00 to 2026-11-20T16:00:00\nAt The shop\nJoin at https://meet.example/bike\nWith anna@example.com (accepted), alex@example.com (the person, tentative)",
  );
  assert.deepEqual(sent, [["list_events", { ...range, fullText: "bike" }]]);
  assert.match(await use("calendar_events", { from, to, text: "busy" }), /The calendars have more then than this\. Look in a shorter time for the rest\.$/);
  assert.deepEqual(sent.slice(-2).map(([, args]) => args.calendarId), ["alex@example.com", work]);
  assert.equal(await use("calendar_events", { from: "next Friday", to }), "from must be a time such as 2026-11-16T17:00.");

  sent.length = 0;
  assert.equal(await use("calendar_list", {}), `Provider google, account alex@example.com\nAlex, id alex@example.com, the person's own, selection unknown\nWork, id ${work}, selection unknown`);
  assert.deepEqual(sent, [["list_calendars", { pageSize: 250 }], ["list_calendars", { pageSize: 250, pageToken: "next" }]]);
  const label = `Calendar: Work, id ${work}`;
  const lines = "Standup\n2026-11-20T09:30:00 to 2026-11-20T10:00:00\nOne time of an event that repeats. Changing or removing it leaves the other times as they are.\nJoin at https://calls.example/abc\nWith sam@work.example (declined)";
  assert.equal(
    await use("calendar_events", { from, to, calendar: "work" }),
    `id w1\n${label}, read only\nOffsite\n2026-11-19 to 2026-11-20\n\nid w2\n${label}, read only\n${lines}\n${notes.slice(0, 299)}…`,
  );
  assert.deepEqual(sent.at(-1), ["list_events", { ...range, calendarId: work }]);
  assert.equal(await use("calendar_event", { id: "w2", calendar: work }), `id w2\n${label}\n${lines}\n${notes}`);
  assert.deepEqual(sent.at(-1), ["get_event", { eventId: "w2", calendarId: work }]);
});

test("Google Calendar merges selected calendars, prefers the primary copy and identifies skipped or unavailable calendars", async () => {
  const work = "work@import.calendar.google.com";
  const calendars = [
    { id: work, summary: "Calendar", summaryOverride: "Work", selected: true, accessRole: "reader" },
    { id: "alex@example.com", summary: "Alex", selected: true },
    { id: "races", summary: "Races", selected: false },
    { id: "gone", summary: "Club", selected: true },
  ];
  const bike = { id: "e1", iCalUID: "bike", summary: "Bike repair", start: { date: "2026-11-20" }, end: { date: "2026-11-21" } };
  const standup = { id: "w1", iCalUID: "standup", summary: "Standup", start: { date: "2026-11-19" }, end: { date: "2026-11-20" } };
  const { sent, use } = setup((name, args) => {
    if (name === "list_calendars") return { calendars };
    if (args.calendarId === "gone") return Response.json({ error: { message: "Not Found" } }, { status: 404 });
    if (args.calendarId === work) return { events: [standup, { ...bike, id: "w2" }, { ...standup, id: "w3", start: { date: "2026-11-21" }, end: { date: "2026-11-22" } }] };
    return { events: [bike] };
  });
  const range = { from: "2026-11-19", to: "2026-11-22" };
  const label = `Calendar: Work, id ${work}, read only`;
  assert.equal(await use("calendar_events", { ...range, text: "bike" }), [
    "Not looked at, since the person has them unticked: Races.",
    `id w1\n${label}\nStandup\n2026-11-19 to 2026-11-20`,
    "id e1\nBike repair\n2026-11-20 to 2026-11-21",
    `id w3\n${label}\nStandup\n2026-11-21 to 2026-11-22`,
    "The calendar Club is left out. Google Calendar refused that: Not Found",
  ].join("\n\n"));
  assert.deepEqual(sent.slice(1).map(([name, args]) => [name, args.calendarId, args.fullText]), [work, "alex@example.com", "gone"].map((id) => ["list_events", id, "bike"]));
  assert.equal(await use("calendar_list", {}), [
    "Provider google, account alex@example.com",
    `Work, id ${work}, ticked, read only`,
    "Alex, id alex@example.com, the person's own, ticked",
    "Races, id races, unticked",
    "Club, id gone, ticked",
  ].join("\n"));
  sent.length = 0;
  assert.match(await use("calendar_events", { ...range, calendar: "Races" }), /^id e1\nCalendar: Races, id races\nBike repair\n/);
  assert.deepEqual(sent.map(([name, args]) => [name, args.calendarId]), [["list_calendars", undefined], ["list_events", "races"]]);
  assert.equal(await use("calendar_events", { ...range, calendar: "Club" }), "Google Calendar refused that: Not Found");
});

test("calendar writes target only the requested calendar and fields, notify guests and keep the end shown for a start-only change", async () => {
  const work = "work@group.calendar.google.com";
  const event = {
    id: "e1",
    summary: "Bike repair",
    htmlLink: "https://calendar.example/e1",
    start: { dateTime: new Date("2026-11-20T15:00").toISOString() },
    end: { dateTime: new Date("2026-11-20T16:00").toISOString() },
    attendees: [{ email: "alex@example.com", self: true }, { email: "owner@example.com", organizer: true }, { email: "anna@example.com", responseStatus: "accepted" }, { email: "sam@example.com" }],
  };
  const { use, sent, calendarQuestion } = setup((name) => (name === "list_calendars" ? { calendars: [{ id: work, summary: "Work" }] } : event));
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const input = { title: "Bike repair", start: "2026-11-20T15:00", end: "2026-11-20T16:00", guests: ["anna@example.com"] };
  assert.equal(await use("calendar_add_event", { ...input, calendar: "Wedding" }), `The person has no one calendar called Wedding. Their calendars: Work (id ${work}).`);
  assert.deepEqual(sent, [["list_calendars", { pageSize: 250 }]]);
  assert.equal(await use("calendar_add_event", { ...input, calendar: "Work", account: "alex@example.com" }), "Added, as event e1: https://calendar.example/e1");
  assert.deepEqual(sent.at(-1), ["create_event", {
    calendarId: work, summary: "Bike repair", startTime: "2026-11-20T15:00:00", endTime: "2026-11-20T16:00:00", timeZone, allDay: false, attendees: [{ email: "anna@example.com" }], notificationLevel: "ALL",
  }]);
  await use("calendar_change_event", { id: "e1", calendar: work, start: "2026-11-21", end: "2026-11-22" });
  assert.deepEqual(sent.at(-1), ["update_event", { calendarId: work, eventId: "e1", startTime: "2026-11-21T00:00:00", endTime: "2026-11-22T00:00:00", timeZone, allDay: true, notificationLevel: "ALL" }]);
  const move = { id: "e1", start: "2026-11-20T15:30", account: "alex@example.com" };
  const question = await calendarQuestion("calendar_change_event", move);
  assert.deepEqual(question.facts[1], ["Account", move.account]);
  assert.match(question.facts.at(-1)![1].replace(/\s+/g, " "), /3:30 – 4:00 pm/);
  assert.deepEqual(JSON.parse(question.detail), move);
  await use("calendar_change_event", move);
  assert.deepEqual(sent.slice(-2), [
    ["get_event", { eventId: "e1" }],
    ["update_event", { eventId: "e1", startTime: "2026-11-20T15:30:00", endTime: "2026-11-20T16:00:00", timeZone, allDay: false, notificationLevel: "ALL" }],
  ]);
  await use("calendar_change_event", { id: "e1", calendar: work, guests: ["Anna@example.com", "pat@example.com"] });
  assert.deepEqual(sent.slice(-2), [
    ["get_event", { calendarId: work, eventId: "e1" }],
    ["update_event", { calendarId: work, eventId: "e1", addedAttendees: [{ email: "pat@example.com" }], removedAttendeeEmails: ["sam@example.com"], notificationLevel: "ALL" }],
  ]);
  await use("calendar_change_event", { id: "e1", guests: [] });
  assert.deepEqual(sent.at(-1), ["update_event", { eventId: "e1", removedAttendeeEmails: ["anna@example.com", "sam@example.com"], notificationLevel: "ALL" }]);
  sent.length = 0;
  await use("calendar_change_event", { id: "e1", title: "Dinner", place: "", notes: "" });
  assert.deepEqual(sent, [["update_event", { eventId: "e1", summary: "Dinner", location: "", description: "", notificationLevel: "ALL" }]]);
  assert.equal(await use("calendar_remove_event", { id: "e1", calendar: "primary" }), "Removed.");
  assert.deepEqual(sent.at(-1), ["delete_event", { eventId: "e1", notificationLevel: "ALL" }]);
});

test("one Google Calendar review lists all ten events and pins the account, calendar and reviewed invitations", async () => {
  const tool = "calendar_add_events";
  const meta = CONNECTION_TOOLS.find(({ name }) => name === tool);
  assert.deepEqual([meta?.connection, meta?.checked], ["calendar", "acts"]);
  const { prepareCalendar, use, sent } = setup((name, args) => name === "list_calendars"
    ? { calendars: [{ id: "work-id", summary: "Work" }] }
    : { id: args.summary, htmlLink: `https://calendar.example/${args.summary}` });
  const guests = ["anna@example.com"];
  const events = [
    { title: "Kickoff", start: "2026-12-15T15:00", end: "2026-12-15T16:00", guests, place: "Office", notes: "Bring plans" },
    ...Array.from({ length: 9 }, (_, i) => ({ title: `Day ${i + 1}`, start: `2026-12-${16 + i}`, end: `2026-12-${17 + i}` })),
  ];
  const { question, updatedInput } = await prepareCalendar(tool, { calendar: "Work", events });
  assert.deepEqual(sent, [["list_calendars", { pageSize: 250 }]]);
  assert.equal(question.what, "Add 10 events?");
  assert.deepEqual(question.facts, [["Calendar", "Work"], ["Account", "alex@example.com"]]);
  assert.deepEqual(JSON.parse(question.detail), { account: "alex@example.com", calendar: "work-id", events });
  const lines = question.text!.split("\n\n");
  assert.deepEqual(lines.map((line) => line.split("\n")[0]), events.map(({ title }, i) => `${i + 1}. ${title}`));
  assert.match(lines[0].replace(/\s+/g, " "), /15 Dec 2026.*3:00 – 4:00 pm.*Office.*anna@example.com.*Bring plans/);
  assert.match(lines[9], /24 Dec 2026, all day/);
  guests.push("unreviewed@example.com");
  const result = await use(tool, updatedInput);
  assert.match(result, /^Added 10 events\./);
  assert.match(result, /https:\/\/calendar.example\/Day 9/);
  assert.deepEqual(sent.slice(1).map(([name, args]) => [name, args.calendarId, args.summary]), events.map(({ title }) => ["create_event", "work-id", title]));
  assert.deepEqual(sent[1][1].attendees, [{ email: "anna@example.com" }]);
  assert.equal(sent[1][1].notificationLevel, "ALL");
  assert.equal(sent[10][1].allDay, true);
});

test("a bad later event or a second calendar or account prevents the whole group from starting", async () => {
  const { prepareCalendar, use, sent } = setup();
  const event = { title: "Trip", start: "2026-12-23", end: "2026-12-24" };
  for (const invalid of [{ end: event.start }, { start: "2026-12-23T10:00" }, { account: "other@example.com" }, { calendar: "Work" }]) {
    const input = { events: [event, { ...event, ...invalid }] };
    await assert.rejects(prepareCalendar("calendar_add_events", input));
    await use("calendar_add_events", input);
  }
  assert.deepEqual(sent, []);
});

test("grouped creation stops on an unconfirmed event or revoked access without retrying", async () => {
  const events = ["First", "Second", "Third"].map((title) => ({ title, start: "2026-12-23", end: "2026-12-24" }));
  const { use, sent } = setup((_, args) => args.summary === "Second"
    ? Response.json({ error: { message: "Unavailable" } }, { status: 503 })
    : { id: "e1" });
  const result = await use("calendar_add_events", { events });
  assert.match(result, /Confirmed 1 of 3 events.*First.*e1.*Second.*Unavailable.*Third — Not attempted/s);
  assert.deepEqual(sent.map(([, args]) => args.summary), ["First", "Second"]);

  sent.length = 0;
  const revoked = await use("calendar_add_events", { events }, { checkAllowed: () => sent.length ? "Access revoked" : null });
  assert.match(revoked, /Confirmed 0 of 3 events.*First.*Access revoked.*Second — Not attempted.*Third — Not attempted/s);
  assert.deepEqual(sent.map(([, args]) => args.summary), ["First"]);
});

test("adding keeps the calendar id even if its name is reused, and removing stops after a rename of the event", async () => {
  let calendar = "original";
  const event = { id: "e1", summary: "Call" };
  const { prepareCalendar, use, sent } = setup((name) => name === "list_calendars" ? { calendars: [{ id: calendar, summary: "Work" }] } : event);
  const add = await prepareCalendar("calendar_add_event", { calendar: "Work", title: "Call", start: "2026-12-23", end: "2026-12-24" });
  calendar = "replacement";
  await use("calendar_add_event", add.updatedInput);
  assert.deepEqual(sent.map(([name, args]) => [name, args.calendarId]), [["list_calendars", undefined], ["create_event", "original"]]);
  const remove = await prepareCalendar("calendar_remove_event", { id: "e1" });
  event.summary = "Another call";
  assert.match(await use("calendar_remove_event", remove.updatedInput), /changed during approval/);
  assert.ok(!sent.some(([name]) => name === "delete_event"));
});

test("Google Calendar checks all pages for duplicate names and reports skipped names alongside events", async () => {
  const { use, sent } = setup((name, args) => {
    if (name === "list_calendars") return args.pageToken === "second"
      ? { calendars: [{ id: "other", summary: "Home", selected: false }] }
      : { calendars: [{ id: "one", summary: "Home", selected: true }], nextPageToken: "second" };
    return { events: [{ id: "e1", summary: "Practice", start: { date: "2026-12-01" }, end: { date: "2026-12-02" } }] };
  });
  assert.match(await use("calendar_remove_event", { calendar: "Home", id: "e1" }), /no one calendar called Home/);
  assert.deepEqual(sent.map(([name]) => name), ["list_calendars", "list_calendars"]);
  const result = await use("calendar_events", { from: "2026-12-01", to: "2026-12-02" });
  assert.match(result, /unticked: Home \(id other\)/);
  assert.match(result, /Practice/);
  assert.deepEqual(sent.filter(([name]) => name === "list_events").map(([, args]) => args.calendarId), ["one"]);
});

test("calendar approvals show the actual days off and name the event being changed or removed", async () => {
  const { calendarQuestion } = setup(() => ({ id: "e1", summary: "Day off", start: { date: "2026-12-15" }, end: { date: "2026-12-16" } }));
  const add = await calendarQuestion("calendar_add_event", { title: "Day off", start: "2026-12-15", end: "2026-12-16" });
  const remove = await calendarQuestion("calendar_remove_event", { id: "e1" });
  assert.deepEqual([add.what, remove.what], ["Add “Day off”?", "Remove “Day off”?"]);
  assert.deepEqual(add.facts, [["Calendar", "Primary"], ["When", "Tue, 15 Dec 2026, all day"]]);
  assert.deepEqual(remove.facts, add.facts);

  const rename = await calendarQuestion("calendar_change_event", { id: "e1", title: "Holiday" });
  assert.equal(rename.what, "Update “Day off”?");
  assert.deepEqual(rename.facts, [...add.facts, ["New title", "Holiday"]]);
  const guests = Array.from({ length: 10 }, (_, i) => `guest${i}@example.com`);
  const invite = await calendarQuestion("calendar_change_event", { id: "e1", guests });
  assert.deepEqual(invite.facts.at(-1), ["Guests", "10 invited · See details"]);
  assert.deepEqual(JSON.parse(invite.detail).guests, guests);
});

test("calendar changes stop when Google cannot identify the calendar or the requested event", async () => {
  const { use, sent } = setup((name) => (name === "list_calendars" ? { calendars: [{ summary: "Work" }] } : { id: "another" }));
  assert.match(await use("calendar_remove_event", { id: "e1", calendar: "Work" }), /calendar without an id/);
  assert.match(await use("calendar_change_event", { id: "e1", guests: [] }), /couldn't find that event/);
  assert.deepEqual(sent.map(([name]) => name), ["list_calendars", "get_event"]);
});

test("a calendar search distinguishes no matches from an unreadable calendar", async () => {
  const { use } = setup((name, args) => {
    if (name === "list_calendars") return { calendars: [{ id: "club@group.calendar.google.com", summary: "Club" }] };
    return args.calendarId ? Response.json({ error: { message: "Not Found" } }, { status: 404 }) : {};
  });
  const range = { from: "2026-11-20", to: "2026-11-21" };
  assert.equal(await use("calendar_events", { ...range, calendar: "primary" }), "The calendars have nothing then.");
  assert.match(await use("calendar_events", { ...range, calendar: "Club" }), /Not Found|404/);
});

test("Settings flags just the Google account missing permissions until its grant recovers", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "sidebots-test-"));
  const store = openStore(home);
  t.after(() => store.close());
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  const file = join(home, "connections.json");
  writeFileSync(file, JSON.stringify({ [id]: { drive: { account: "home", token: "one" } } }));
  const connections = createConnections(store, {}, async (url, init) => {
    if (!String(url).endsWith("/token")) return mcpReply(mcpCall(init).id, { files: [] });
    const refresh = new URLSearchParams(String(init?.body)).get("refresh_token");
    if (refresh === "one") return Response.json({ access_token: "short", refresh_token: "rotated", scope: "https://www.googleapis.com/auth/drive.readonly" });
    assert.equal(refresh, "rotated");
    return Response.json({ access_token: "full", scope: EVERYTHING });
  });
  const accounts = () => connections.list(id).find((app) => app.connection === "drive")!.accounts;
  await connections.checkDrive(id);
  assert.match(accounts()[0].problem!, /Add account/);
  assert.equal(JSON.parse(readFileSync(file, "utf8"))[id].drive[0].token, "rotated");
  store.setConnection(id, "drive", { account: "work", token: "two" });
  assert.equal(accounts()[1].problem, undefined);
  assert.equal(await connections.use(id, "drive_search", { account: "home" }), "No files match.");
  assert.deepEqual(accounts(), [{ account: "home" }, { account: "work" }]);
  store.setConnection(id, "drive", null, "home");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8"))[id].drive, [{ account: "work", token: "two" }]);
});

test("a partial grant prompts for updated permissions without treating it as a disconnect", async () => {
  const { sent, use, account } = setup(undefined, EVERYTHING.replace(" https://www.googleapis.com/auth/calendar.calendarlist.readonly", ""));
  assert.match(await use("calendar_events", { from: "2026-11-20T00:00", to: "2026-11-21T00:00" }), /needs updated permissions.*reconnect: true/);
  assert.deepEqual([sent, account()], [[], "alex@example.com"]);
});

test("a turn reaches Notion's own server through the gateway and never holds its token, once the person has signed in with the file that says what Sidebots is", async (t) => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-test-")));
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  // Gmail is connected too, and has no server: its tools are Sidebots' own.
  store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "lasting" });
  const swaps: URLSearchParams[] = [];
  let lasting = 0;
  let time = 0;
  let reached = true;
  // What Notion's tool server was asked as.
  const askedAs: unknown[] = [];
  // Notion ends the token that lasts as it answers with the next.
  const connections = createConnections(
    store,
    { google: "sidebots-test.apps.googleusercontent.com", notion: "https://sidebots.example/oauth-client.json" },
    async (url, init) => {
      assert.equal(String(url), "https://mcp.notion.com/token");
      if (!reached) throw new Error("fetch failed");
      const swap = new URLSearchParams(String(init?.body));
      swaps.push(swap);
      if (swap.get("grant_type") === "refresh_token" && swap.get("refresh_token") !== `lasting-${lasting}`) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: `access-${++lasting}`, expires_in: 3600, refresh_token: `lasting-${lasting}`, workspace_name: "Home" });
    },
    () => time,
    {
      reach: async (url, { headers }) => {
        askedAs.push([url, headers?.authorization]);
        return Response.json({});
      },
    },
  );
  const turn = connections.serve(person.id);
  t.after(turn.close);
  /** Uses Notion as a turn's provider does, and answers what Notion was asked as. */
  const use = async () => {
    const { notion } = await turn.servers();
    await fetch(notion.url, { method: "POST", headers: { Authorization: `Bearer ${notion.token}` }, body: "{}" });
    return askedAs.at(-1);
  };
  assert.deepEqual(await turn.servers(), {});

  // Notion's page is asked for tokens for its tool server, and comes back to the address the file lists.
  const signIn = connections.signIn(person.id, "notion");
  const page = new URL(signIn.url);
  assert.equal(`${page.origin}${page.pathname}`, "https://mcp.notion.com/authorize");
  assert.deepEqual(
    [signIn.redirect, ...["client_id", "redirect_uri", "scope", "resource", "code_challenge_method"].map((name) => page.searchParams.get(name))],
    ["app.sidebots:/oauth2redirect", "https://sidebots.example/oauth-client.json", "app.sidebots:/oauth2redirect", "default", "https://mcp.notion.com/mcp", "S256"],
  );
  // Notion names the workspace the person signed in to, which the connection is listed as.
  const connected = await connections.finish(person.id, "notion", `${signIn.redirect}?state=${page.searchParams.get("state")}&code=one-time`);
  const stored = store.connection(person.id, "notion");
  assert.deepEqual([connected.account, stored?.account, stored?.token], ["Home", "Home", "lasting-1"]);
  assert.ok(stored?.grant);
  assert.deepEqual(["code", "client_id", "resource"].map((name) => swaps[0].get(name)), ["one-time", "https://sidebots.example/oauth-client.json", "https://mcp.notion.com/mcp"]);
  const given = (await turn.servers()).notion;
  assert.match(given.url, /^http:\/\/127\.0\.0\.1:\d+\/notion\/[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(given).includes("access-1"));
  assert.deepEqual(await use(), ["https://mcp.notion.com/mcp", "Bearer access-1"]);

  const call = (name: string) => fetch(given.url, {
    method: "POST", headers: { Authorization: `Bearer ${given.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name } }),
  });
  const before = askedAs.length;
  const reads = ["notion-calendar-list-events", "notion_calendar_list_coworkers_events", "notion-calendar-list-contacts", "notion-calendar-list-calendar-resources"];
  for (const name of reads) assert.equal((await call(name)).status, 200);
  for (const name of ["notion-calendar-create-events", "notion_calendar_update_events", "notion-update-page"]) {
    assert.equal((await (await call(name)).json()).result.isError, true);
  }
  assert.equal(askedAs.length, before + reads.length);

  // A token about to run out is replaced first. Requests at once ask for one new token between them, and the new token that lasts is kept.
  time = 3_500_000;
  assert.deepEqual(await Promise.all([use(), use()]), [["https://mcp.notion.com/mcp", "Bearer access-2"], ["https://mcp.notion.com/mcp", "Bearer access-2"]]);
  assert.deepEqual([swaps.length, swaps[1].get("refresh_token"), store.connection(person.id, "notion")?.token], [2, "lasting-1", "lasting-2"]);

  // A Notion that can't be reached leaves its server out of the turn and the connection be. One that has ended the sign-in has the connection forgotten.
  time = 7_100_000;
  reached = false;
  assert.deepEqual([await turn.servers(), connections.account(person.id, "notion")], [{}, "Home"]);
  reached = true;
  lasting = 9;
  assert.deepEqual([await turn.servers(), connections.account(person.id, "notion")], [{}, null]);
});

test("removing an account during exchange discards the reply and a Mac login refreshes with the same client", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-test-")));
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  const clients = { googleMac: "mac.apps.googleusercontent.com", google: "phone.apps.googleusercontent.com" };
  const device = { id: "mac", kind: "desktop" } as const;
  const swaps: string[] = [];
  const connections = createConnections(store, clients, async (url, init) => {
    if (String(url) !== "https://oauth2.googleapis.com/token") return mcpReply(mcpCall(init).id, {});
    assert.equal(init?.redirect, "error");
    swaps.push(new URLSearchParams(String(init.body)).get("client_id")!);
    return Response.json({ access_token: "access", refresh_token: "lasting", expires_in: 120, scope: EVERYTHING });
  });
  const finish = () => {
    const { url, redirect } = connections.signIn(id, "gmail", device);
    assert.equal(redirect, "com.googleusercontent.apps.mac:/oauth2redirect");
    return connections.finish(id, "gmail", `${redirect}?code=one-time&state=${new URL(url).searchParams.get("state")}`, device.id);
  };
  const old = finish();
  connections.remove(id, "gmail");
  await assert.rejects(old, /run out/);
  assert.equal(connections.account(id, "gmail"), null);
  await finish();
  await connections.use(id, "gmail_search", { query: "invoice" });
  assert.deepEqual(swaps, [clients.googleMac, clients.googleMac, clients.googleMac]);
  store.close();
});

const DOC = "application/vnd.google-apps.document";

test("a Drive search looks for files that say the words, kept to a kind and a folder, and with no words answers those changed last", async () => {
  const { sent, use } = setup(() => ({
    files: [{ id: "d1", title: "Plan", mimeType: DOC, modifiedTime: "2026-12-01T10:00:00Z", viewUrl: "https://docs.google.com/document/d/d1", owner: "anna@example.com" }],
    nextPageToken: "more",
  }));
  assert.equal(
    await use("drive_search", { text: " Anna's plan ", kind: "doc", folder: "f1", most: 50 }),
    [
      "id d1\nPlan\nGoogle Doc\nChanged 2026-12-01T10:00:00Z\nOwned by anna@example.com\nhttps://docs.google.com/document/d/d1",
      "More files match than this. Ask for more at once, up to 25, or search for less.",
    ].join("\n\n"),
  );
  assert.deepEqual(sent[0], ["search_files", {
    query: "trashed = false and fullText contains 'Anna\\'s plan' and mimeType = 'application/vnd.google-apps.document' and parentId = 'f1'",
    pageSize: 25,
    excludeContentSnippets: true,
  }]);
  await use("drive_search", {});
  assert.deepEqual(sent[1], ["search_files", { query: "trashed = false", orderBy: "modifiedTime desc", pageSize: 10, excludeContentSnippets: true }]);
});

test("a Drive file is read a bounded part at a time: a document as Markdown without its pictures' data, a sheet's first tab through a shortcut, a text file as it is, and any other file only as what it is", async () => {
  const words = `# Plan\n\n![][image1]\n\n${"a".repeat(45_000)}\n\n[image1]: <data:image/png;base64,iVBORw0KGgo=>`;
  const files: Record<string, object> = {
    d1: { id: "d1", title: "Plan", mimeType: DOC },
    s1: { id: "s1", title: "Budget", mimeType: "application/vnd.google-apps.shortcut", shortcutDetails: { targetFileId: "sh1" } },
    sh1: { id: "sh1", title: "Budget", mimeType: "application/vnd.google-apps.spreadsheet" },
    p1: { id: "p1", title: "Archive.zip", mimeType: "application/zip", viewUrl: "https://drive.google.com/file/d/p1" },
    t1: { id: "t1", title: "notes.txt", mimeType: "text/plain" },
    big: { id: "big", title: "log.txt", mimeType: "text/plain" },
  };
  const { sent, use } = setup((name, { fileId, exportMimeType }) => {
    if (name === "get_file_metadata") return files[fileId];
    const text = exportMimeType === "text/markdown" ? words : exportMimeType === "text/csv" ? "a,b\n1,2" : fileId === "big" ? "x".repeat(10 * 1024 * 1024 + 10) : "hello";
    return { id: fileId, content: Buffer.from(text).toString("base64") };
  });
  const first = await use("drive_read", { id: "d1" });
  assert.ok(first.startsWith("id d1\nPlan\nGoogle Doc\n\n# Plan\n\n![][image1]"));
  assert.ok(first.endsWith("The file goes on. Read on with from 40000."));
  assert.ok(first.length < 40_200);
  assert.deepEqual(sent, [
    ["get_file_metadata", { fileId: "d1", excludeContentSnippets: true }],
    ["download_file_content", { fileId: "d1", exportMimeType: "text/markdown" }],
  ]);
  const rest = await use("drive_read", { id: "d1", from: 40_000 });
  assert.match(rest, /From character 40000:/);
  assert.match(rest, /\[image1\]: \(a picture\)$/);
  assert.doesNotMatch(rest, /base64/);

  assert.equal(await use("drive_read", { id: "s1" }), "id sh1\nBudget\nGoogle Sheet\n\na,b\n1,2\n\nThat is the sheet's first tab. Pass `list_tabs: true` to list all tabs, or `sheet` with a tab name to read another tab.");
  assert.deepEqual(sent.slice(-3), [
    ["get_file_metadata", { fileId: "s1", excludeContentSnippets: true }],
    ["get_file_metadata", { fileId: "sh1", excludeContentSnippets: true }],
    ["download_file_content", { fileId: "sh1", exportMimeType: "text/csv" }],
  ]);

  const before = sent.length;
  assert.equal(await use("drive_read", { id: "p1" }), "id p1\nArchive.zip\napplication/zip\nhttps://drive.google.com/file/d/p1\n\nSidebots can't read this kind of file as words. Use drive_download to save a copy locally, or open it at its link.");
  assert.equal(sent.length, before + 1);

  assert.equal(await use("drive_read", { id: "t1" }), "id t1\nnotes.txt\ntext/plain\n\nhello");
  assert.deepEqual(sent.at(-1), ["download_file_content", { fileId: "t1" }]);
  assert.match(await use("drive_read", { id: "big", from: 10 * 1024 * 1024 - 5 }), /x{5}\n\nThe file goes on, past the 10 MB that Sidebots reads of a file\.$/);
});

test("Drive downloads save decoded exports under attachments and refuse invalid content and oversized files", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const agentHome = mkdtempSync(join(tmpdir(), "sidebots-test-"));
  const data = Buffer.from([0, 255, 128, 1]);
  const { sent, use } = setup((name, { fileId }) => {
    if (name === "get_file_metadata") {
      if (fileId === "big") return { id: fileId, title: "large.zip", mimeType: "application/zip", fileSize: String(25 * 1024 * 1024 + 1) };
      return { id: fileId, title: "../Plan", mimeType: DOC };
    }
    return { id: fileId, content: fileId === "bad" ? "!!!!" : data.toString("base64") };
  });
  assert.match(await use("drive_download", { id: "d1" }, { agentHome }), /attachments\/Plan\.pdf \(4 bytes\)/);
  assert.deepEqual(sent.at(-1), ["download_file_content", { fileId: "d1", exportMimeType: "application/pdf" }]);
  assert.deepEqual(readFileSync(join(agentHome, "attachments", "Plan.pdf")), data);
  assert.match(await use("drive_download", { id: "bad" }, { agentHome }), /invalid file content/);
  assert.match(await use("drive_download", { id: "big" }, { agentHome }), /25 MB download limit/);
  assert.equal(sent.at(-1)![0], "get_file_metadata");
  assert.deepEqual(readdirSync(join(agentHome, "attachments")), ["Plan.pdf"]);
});

test("Drive creation converts Markdown to a Doc and keeps plain text and CSV in their original formats", async () => {
  const { sent, use } = setup((_, { title }) => ({ id: "d1", title, viewUrl: "https://docs.google.com/document/d/d1" }));
  assert.equal(await use("drive_create", { name: "Plan", content: "# Café", folder: " f1 ", account: "alex@example.com" }), "Created Plan (id d1): https://docs.google.com/document/d/d1.");
  await use("drive_create", { name: "Notes", content: "hello", kind: "text" });
  await use("drive_create", { name: "Data", content: "a,b", kind: "csv" });
  assert.deepEqual(sent, [
    ["create_file", { title: "Plan", contentMimeType: "text/markdown", textContent: "# Café", disableConversionToGoogleType: false, parentId: "f1" }],
    ["create_file", { title: "Notes", contentMimeType: "text/plain", textContent: "hello", disableConversionToGoogleType: true }],
    ["create_file", { title: "Data", contentMimeType: "text/csv", textContent: "a,b", disableConversionToGoogleType: true }],
  ]);
});

test("a meeting check finds each meeting about to start on the primary calendar once, leaves out what they declined, what takes the day and what is under way, and finds a moved meeting anew", async () => {
  const start = Date.now();
  const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
  const event = (id: string, minutes: number, extra: object = {}) => ({ id, start: { dateTime: at(minutes) }, end: { dateTime: at(minutes + 30) }, ...extra });
  let moved = 25;
  const { sent, meetings } = setup((_, args) => {
    if (args.pageToken === "more") return { events: [event("e1", 10), event("e7", moved)] };
    return {
      nextPageToken: "more",
      events: [
        event("cancelled", 10, { status: "cancelled" }),
        event("e1", 10, { attendees: [{ email: "alex@example.com", self: true, responseStatus: "accepted" }] }),
        event("e3", 20, { attendees: [{ email: "alex@example.com", self: true, responseStatus: "declined" }] }),
        { id: "e4", start: { date: at(0).slice(0, 10) }, end: { date: at(24 * 60).slice(0, 10) } },
        event("e5", -5),
      ],
    };
  });
  const first = await meetings(30);
  assert.deepEqual(first.fresh, ["id e1 on calendar alex@example.com", "id e7 on calendar alex@example.com"]);
  assert.equal(first.check.account, "alex@example.com");
  assert.deepEqual(sent.map(([name, args]) => [name, args.calendarId, args.pageToken]), [["list_events", undefined, undefined], ["list_events", undefined, "more"]]);
  const looked = sent.at(-1)![1];
  assert.equal(Date.parse(looked.endTime) - Date.parse(looked.startTime), 30 * 60_000 + 1000);
  const second = await meetings(30, first.check);
  assert.deepEqual(second.fresh, []);
  moved = 28;
  assert.deepEqual((await meetings(30, second.check)).fresh, ["id e7 on calendar alex@example.com"]);
  await assert.rejects(() => meetings(30, { ...first.check, account: "other@example.com" }), /no longer connected/);
});

test("a meeting at the end of the window is found despite Google's exclusive upper bound", async () => {
  const { meetings } = setup((_, args) => {
    const start = Date.parse(args.startTime) + 15 * 60_000;
    const before = Date.parse(args.endTime);
    return { events: [start, start + 500].filter((at) => at < before).map((at) => ({ id: at === start ? "due" : "later", start: { dateTime: new Date(at).toISOString() } })) };
  });
  assert.deepEqual((await meetings(15)).fresh, ["id due on calendar alex@example.com"]);
});

const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;

test("a check for meetings that ended tells each once, from where the last check stopped, over days with no check, and retries a failed page", async (t) => {
  const start = new Date(2026, 10, 16, 9, 0).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const event = (id: string, ended: number, extra: object = {}) => ({ id, start: { dateTime: new Date(ended - 30 * MINUTE).toISOString() }, end: { dateTime: new Date(ended).toISOString() }, ...extra });
  const all: { id: string; start: { date?: string; dateTime?: string }; end: { date?: string; dateTime?: string } }[] = [
    event("before", start - 5 * MINUTE),
    event("standup", start + 10 * MINUTE),
    event("declined", start + 10 * MINUTE, { attendees: [{ email: "alex@example.com", self: true, responseStatus: "declined" }] }),
    event("late", start + 20 * MINUTE),
    { id: "holiday", start: { date: "2026-11-16" }, end: { date: "2026-11-17" } },
    event("weekend", start + 3 * DAY_MS),
  ];
  let down = false;
  const { sent, ended } = setup((_, args) => {
    if (args.pageToken === "more") return down ? new Response("{}", { status: 503 }) : { events: [event("review", start + 4 * DAY_MS)] };
    const from = Date.parse(args.startTime);
    const to = Date.parse(args.endTime);
    const events = all.filter((each) => Date.parse(each.end.dateTime ?? `${each.end.date}T00:00`) > from && Date.parse(each.start.dateTime ?? `${each.start.date}T00:00`) < to);
    return { events, ...(from < start + 4 * DAY_MS && to >= start + 4 * DAY_MS && { nextPageToken: "more" }) };
  });
  // As the job is saved it starts from then, so what ended before is left alone.
  const pinned = { account: "alex@example.com", at: start, ids: [] };
  assert.deepEqual((await ended(10)).fresh, []);
  assert.deepEqual(await ended(10, pinned), { check: pinned, fresh: [] });
  t.mock.timers.setTime(start + 19 * MINUTE);
  assert.deepEqual((await ended(10, pinned)).fresh, []);
  t.mock.timers.setTime(start + 20 * MINUTE);
  const first = await ended(10, pinned);
  assert.deepEqual(first, { check: { account: "alex@example.com", at: start + 10 * MINUTE, ids: [] }, fresh: ["id standup on calendar alex@example.com"] });
  t.mock.timers.setTime(start + 5 * DAY_MS);
  down = true;
  sent.length = 0;
  await assert.rejects(() => ended(10, first.check));
  assert.equal(sent.at(-1)![1].pageToken, "more");
  down = false;
  const second = await ended(10, first.check);
  assert.deepEqual(second.fresh, ["id late on calendar alex@example.com", "id weekend on calendar alex@example.com", "id review on calendar alex@example.com"]);
  assert.deepEqual(second.check, { account: "alex@example.com", at: start + 5 * DAY_MS - 10 * MINUTE, ids: [] });
  const third = await ended(10, second.check);
  assert.deepEqual(third.fresh, []);
  // A job that was off for months looks back a week and no further.
  t.mock.timers.setTime(start + 60 * DAY_MS);
  sent.length = 0;
  await ended(10, third.check);
  assert.equal(sent.filter(([name]) => name === "list_events").length, 7);
  await assert.rejects(() => ended(10, { ...pinned, account: "other@example.com" }), /no longer connected/);
});

test("a check for mail with no answer finds the last mail of each thread the person sent someone that long ago, and takes an automatic reply for no answer", async (t) => {
  const start = new Date(2026, 10, 16, 9, 0).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const mail = (id: string, days: number, sent: boolean, to = sent ? "anna@example.com" : "alex@example.com") => ({
    id,
    date: new Date(start - days * DAY_MS).toISOString(),
    labelIds: [sent ? "SENT" : "INBOX"],
    toRecipients: [to],
  });
  const threads: Record<string, object[] | undefined> = {
    quiet: [mail("q1", 4, true)],
    answered: [mail("a1", 4, true), mail("a2", 1, false)],
    away: [mail("w1", 4, true), mail("w2", 4, false)],
    complex: [mail("x1", 4, true), mail("x2", 1, false)],
    chased: [mail("c1", 5, true), mail("c2", 1, true)],
    trashed: [mail("d1", 4, true), { ...mail("d2", 1, true), labelIds: ["SENT", "TRASH"] }],
    self: [mail("s1", 4, true, "Alex@example.com")],
    old: [mail("o1", 11, true)],
    deleted: undefined,
  };
  const { sent, unanswered } = setup((name, args) => {
    if (name === "get_message") {
      if (args.messageId === "x2") return Response.json({ error: { message: "INVALID_ARGUMENT" } }, { status: 400 });
      return { raw: args.messageId === "w2" ? "Auto-Submitted: auto-replied\r\n\r\nAway" : "Subject: Reply\r\n\r\nAuto-Submitted: auto-replied" };
    }
    if (name === "get_thread") {
      const messages = threads[args.threadId];
      return messages ? { id: args.threadId, messages } : Response.json({ error: { message: "Not found" } }, { status: 404 });
    }
    const ids = Object.keys(threads);
    return args.pageToken ? { threads: ids.slice(1).map((id) => ({ id })) } : { threads: [{ id: ids[0] }], nextPageToken: "next" };
  });
  const first = await unanswered(3);
  assert.deepEqual(first, { check: { account: "alex@example.com", at: start - 3 * DAY_MS, ids: [] }, fresh: ["q1", "w1", "d1"] });
  const query = `in:sent after:${(start - 10 * DAY_MS) / 1000 - 1} before:${(start - 3 * DAY_MS) / 1000 + 1}`;
  const args = { query, pageSize: 50, view: "THREAD_VIEW_IDS_ONLY" };
  assert.deepEqual(sent.slice(0, 2), [["search_threads", args], ["search_threads", { ...args, pageToken: "next" }]]);
  assert.deepEqual(sent.filter(([name]) => name === "get_thread"), Object.keys(threads).map((threadId) => ["get_thread", { threadId, messageFormat: "METADATA_ONLY" }]));
  assert.deepEqual(sent.filter(([name]) => name === "get_message").map(([, args]) => args).sort((a, b) => a.messageId.localeCompare(b.messageId)), ["a2", "w2", "x2"].map((messageId) => ({ messageId, messageFormat: "RAW" })));
  // The same time isn't looked at twice, and a mail that chased an earlier one has days of its own.
  sent.length = 0;
  assert.deepEqual(await unanswered(3, first.check), { check: first.check, fresh: [] });
  assert.equal(sent.length, 0);
  t.mock.timers.setTime(start + 2 * DAY_MS);
  assert.deepEqual((await unanswered(3, first.check)).fresh, ["c2"]);
  // More days wait for their time to come round, and tell nothing twice.
  assert.deepEqual(await unanswered(6, first.check), { check: first.check, fresh: [] });
  await assert.rejects(() => unanswered(3, { ...first.check, account: "other@example.com" }), /This job checks Gmail for other@example\.com, which is no longer connected/);
  let allowed = true;
  await assert.rejects(() => unanswered(3, first.check, () => ((allowed = !allowed) ? "Not allowed." : null)), /Not allowed/);
});

test("declining a Gmail preview stops the bulk action before another message or confirmation", async (t) => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-test-")));
  t.after(() => store.close());
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "lasting" });
  const seen: string[] = [];
  const connections = createConnections(store, { google: "client" }, async (url, init) => {
    if (String(url).endsWith("/token")) return Response.json({ access_token: "test", scope: EVERYTHING });
    const { id, params } = mcpCall(init);
    assert.equal(params.name, "get_message");
    seen.push(params.arguments.messageId);
    if ("requestState" in params) return mcpReply(id, {});
    const field = { title: "Read this message?", enum: ["ALLOW_ONCE", "DENY_ONCE"], enumNames: ["Allow", "Deny"] };
    const form = { method: "elicitation/create", params: { mode: "form", message: "Preview", requestedSchema: { properties: { approval_choice: field } } } };
    return Response.json({ jsonrpc: "2.0", id, result: { resultType: "input_required", requestState: "private", inputRequests: { approval_choice: form } } });
  });
  const input = { ids: ["first", "second"], trash: true };
  await assert.rejects(connections.gmailQuestion(person.id, "gmail_modify", input, AbortSignal.timeout(5000), undefined, async () => "Deny"), /declined/);
  assert.deepEqual(seen, ["first", "first"]);
});

test("a disabled Drive service directs the owner to the Cloud project instead of another sign-in", async () => {
  const { use } = setup(() => Response.json({ error: { message: "Drive MCP API has not been used in project 123 before or it is disabled." } }, { status: 403 }));
  assert.match(await use("drive_search", { text: "Garden" }), /project 123 to enable drive\.googleapis\.com and drivemcp\.googleapis\.com/);
});

test("a scheduled check uses Google's unattended tools and fails closed on an approval request or a policy block", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-test-")));
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "lasting" });
  const results = [
    { resultType: "input_required", requestState: "private" },
    { resultType: "complete", isError: true, content: [{ type: "text", text: "Blocked by administrator" }] },
  ];
  const connections = createConnections(store, { google: "client" }, async (url, init) => {
    if (String(url).endsWith("/token")) return Response.json({ access_token: "test", scope: EVERYTHING });
    assert.equal(url, "https://gmailmcp.googleapis.com/mcp/v1self");
    const { id, params } = mcpCall(init);
    assert.equal(params.name, "search_threads");
    return Response.json({ jsonrpc: "2.0", id, result: results.shift() });
  });
  const check = () => connections.matchingMail(person.id, "from:alex", undefined, new AbortController().signal);
  await assert.rejects(check, /needs your approval/);
  await assert.rejects(check, /Blocked by administrator/);
  store.close();
});

test("the agent can find the earlier matching message when Gmail returns a later reply", async () => {
  const { use, sent } = setup((name) => name === "get_message"
    ? { id: "last", threadId: "conversation", sender: "alex@example.com", plaintextBody: "Paid." }
    : { messages: [{ id: "invoice", sender: "anna@example.com", subject: "Invoice" }, { id: "last", sender: "alex@example.com" }] });
  const read = await use("gmail_read", { id: "last", conversation: true });
  assert.match(read, /Paid\.[\s\S]*id invoice\nFrom: anna@example.com\nSubject: Invoice/);
  assert.deepEqual(sent.at(-1), ["get_thread", { threadId: "conversation", messageFormat: "MINIMAL" }]);
});

test("Drive probes a live files list before saving a grant, rejects disabled APIs and respects cancellation during the probe", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-drive-")));
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  const account = "alex@example.com";
  let status = "disabled";
  const connections = createConnections(store, { google: "test.apps.googleusercontent.com" }, async (url, init) => {
    if (String(url).endsWith("/token")) return Response.json({
      access_token: "new", refresh_token: "new-lasting", scope: EVERYTHING,
      id_token: `x.${Buffer.from(JSON.stringify({ email: account })).toString("base64url")}.x`,
    });
    assert.equal(url, "https://drivemcp.googleapis.com/mcp/v1self");
    const { id: requestId, params } = mcpCall(init);
    assert.equal(params.name, "search_files");
    assert.equal(params.arguments.pageSize, 1);
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer new");
    if (status === "disabled") return Response.json({ error: { details: [{ reason: "SERVICE_DISABLED", metadata: { consumer: "projects/12345" } }] } }, { status: 403 });
    if (status === "cancel") connections.remove(id, "drive");
    return mcpReply(requestId, { files: [] });
  });
  const signIn = () => {
    const { url, redirect } = connections.signIn(id, "drive");
    const page = new URL(url);
    assert.equal(page.searchParams.get("scope"), "openid email https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file");
    return connections.finish(id, "drive", `${redirect}?code=test&state=${page.searchParams.get("state")}`);
  };
  await assert.rejects(signIn(), /project 12345 to enable drive.googleapis.com/);
  assert.equal(connections.account(id, "drive"), null);
  store.setConnection(id, "drive", { account, token: "old" });
  await assert.rejects(signIn(), /disabled/);
  assert.equal(store.connection(id, "drive")?.token, "old");
  status = "cancel";
  await assert.rejects(signIn(), /run out/);
  assert.equal(connections.account(id, "drive"), null);
  status = "ready";
  assert.equal((await signIn()).account, account);
  assert.equal(store.connection(id, "drive")?.token, "new-lasting");
});

test("an existing disabled Drive grant is flagged per account, recovers on success and stays connected for file-specific errors", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-drive-")));
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  for (const token of ["one", "two"]) store.setConnection(id, "drive", { account: token, token });
  let reason = "accessNotConfigured";
  const connections = createConnections(store, {}, async (url, init) => {
    if (String(url).endsWith("/token")) return Response.json({ access_token: new URLSearchParams(String(init?.body)).get("refresh_token"), scope: EVERYTHING });
    const { id, params } = mcpCall(init);
    assert.equal(params.name, reason === "insufficientFilePermissions" ? "get_file_metadata" : "search_files");
    if (reason && new Headers(init?.headers).get("Authorization") === "Bearer one") return Response.json({ error: { errors: [{ reason }] } }, { status: 403 });
    return mcpReply(id, { files: [] });
  });
  const accounts = () => connections.list(id).find((c) => c.connection === "drive")!.accounts;
  await connections.checkDrive(id);
  assert.match(accounts()[0].problem!, /enable drive.googleapis.com/);
  assert.equal(accounts()[1].problem, undefined);
  reason = "";
  assert.equal(await connections.use(id, "drive_search", {}), "No files match.");
  assert.equal(accounts()[0].problem, undefined);
  reason = "insufficientFilePermissions";
  await connections.use(id, "drive_read", { id: "a" });
  assert.equal(accounts()[0].problem, undefined);
  assert.equal(accounts().length, 2);
});

test("native Sheets edits require app authorization, unchanged version and explicit approval, write only userEnteredValue and verify it", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-drive-")));
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(id, "drive", { account: "me", token: "lasting" });
  const file = { id: "d1", name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet", isAppAuthorized: false, capabilities: { canEdit: true }, version: "1" };
  const input = { id: file.id, sheet: "Jan's", changes: [{ cell: "B3", expected: 12, value: "=literal" }] };
  const writes: unknown[] = [];
  let saved = false;
  let confirm = false;
  const connections = createConnections(store, {}, async (url, init) => {
    if (String(url).endsWith("/token")) return Response.json({ access_token: "one", scope: EVERYTHING });
    if (new URL(String(url)).pathname === "/drive/v3/files/d1") return Response.json(file);
    assert.equal(url, "https://sheetsmcp.googleapis.com/mcp/v1");
    const { id, params } = mcpCall(init);
    assert.equal(params.arguments.spreadsheetId, file.id);
    if (params.name === "update_spreadsheet") {
      if (confirm && !("requestState" in params)) {
        const field = { title: "Update this sheet?", enum: ["ALLOW_ONCE", "DENY_ONCE"], enumNames: ["Allow", "Deny"] };
        const form = { method: "elicitation/create", params: { mode: "form", message: "Budget", requestedSchema: { properties: { approval_choice: field } } } };
        return Response.json({ jsonrpc: "2.0", id, result: { resultType: "input_required", requestState: "private", inputRequests: { approval_choice: form } } });
      }
      writes.push(params.arguments);
      return mcpReply(id, {});
    }
    assert.equal(params.name, "get_spreadsheet");
    assert.equal(params.arguments.includeGridData, true);
    assert.deepEqual(params.arguments.ranges, ["'Jan''s'!B3"]);
    const userEnteredValue = saved && writes.length > 1 ? { stringValue: "=literal" } : { numberValue: 12 };
    return mcpReply(id, { content: { sheets: [{ properties: { title: input.sheet, sheetId: 0 }, data: [{ startRow: 2, startColumn: 1, rowData: [{ values: [{ userEnteredValue }] }] }] }] } });
  });
  const yes = async () => ({ allowed: true } as const);
  const edit = () => connections.use(id, "drive_edit_sheet", input, { ask: yes });
  assert.match(await edit(), /already authorized/);
  file.isAppAuthorized = true;
  assert.match(await connections.use(id, "drive_edit_sheet", input), /Approval/);
  assert.match(await connections.use(id, "drive_edit_sheet", input, { ask: async (question) => {
    assert.deepEqual(question.facts.slice(0, 2), [["Account", "me"], ["File ID", "d1"]]);
    file.version = "2";
    return yes();
  } }), /sheet changed/);
  confirm = true;
  assert.match(await connections.use(id, "drive_edit_sheet", input, { ask: yes, choose: async (question) => {
    assert.equal(question.title, "Google Sheets");
    file.version = "3";
    return "Allow";
  } }), /sheet changed/);
  confirm = false;
  assert.equal(writes.length, 0);
  assert.match(await edit(), /Could not confirm/);
  saved = true;
  assert.match(await edit(), /Saved and verified/);
  assert.deepEqual(writes[1], { spreadsheetId: file.id, requests: [{ updateCells: { start: { sheetId: 0, rowIndex: 2, columnIndex: 1 }, rows: [{ values: [{ userEnteredValue: { stringValue: "=literal" } }] }], fields: "userEnteredValue" } }] });
  const legacy = setup(undefined, EVERYTHING.replace(" https://www.googleapis.com/auth/drive.file", ""));
  assert.match(await legacy.use("drive_edit_sheet", input), /needs updated permissions.*reconnect: true/);
  assert.equal(legacy.sent.length, 0);
});

for (const partial of [false, true]) test(`a Drive probe flags a rejected token, renews on retry and ignores a late 401 for an older token (partial renewal: ${partial})`, async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-drive-")));
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(id, "drive", { account: "me", token: "refresh" });
  const pending = Promise.withResolvers<Response>();
  const probing = Promise.withResolvers<void>();
  let now = 0;
  let renewals = 0;
  const connections = createConnections(store, {}, async (url, init) => {
    if (String(url).endsWith("/token")) return Response.json({ access_token: String(++renewals), scope: partial && renewals === 3 ? "" : EVERYTHING, expires_in: 3600 });
    const auth = new Headers(init?.headers).get("Authorization");
    const { id, params } = mcpCall(init);
    assert.equal(params.name, "search_files");
    if (auth === "Bearer 1") return new Response(null, { status: 401 });
    if (auth === "Bearer 2" && params.arguments.pageSize === 1) {
      probing.resolve();
      return pending.promise;
    }
    return mcpReply(id, { files: [] });
  }, () => now);
  const issue = () => connections.list(id).find((c) => c.connection === "drive")!.accounts[0].problem;
  await connections.checkDrive(id);
  assert.match(issue()!, /reconnect this account/);
  assert.equal(await connections.use(id, "drive_search", {}), "No files match.");
  assert.equal(issue(), undefined);
  now += 180_000;
  const check = connections.checkDrive(id);
  await probing.promise;
  now += 3_600_000;
  if (partial) assert.match(await connections.use(id, "drive_search", {}), /needs updated permissions/);
  else assert.equal(await connections.use(id, "drive_search", {}), "No files match.");
  pending.resolve(new Response(null, { status: 401 }));
  await check;
  if (partial) assert.match(issue()!, /Add account/);
  else assert.equal(issue(), undefined);
  assert.equal(await connections.use(id, "drive_search", {}), "No files match.");
  assert.equal(renewals, partial ? 4 : 3);
});

test("Sheets refuses generated cells before approval and on recheck, and returns typed literals on a mismatch", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-drive-")));
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(id, "drive", { account: "me", token: "lasting" });
  let cell: object = {};
  let writes = 0;
  let asks = 0;
  const connections = createConnections(store, {}, async (url, init) => {
    if (String(url).endsWith("/token")) return Response.json({ access_token: "one", scope: EVERYTHING });
    if (new URL(String(url)).pathname === "/drive/v3/files/test") return Response.json({ id: "test", mimeType: "application/vnd.google-apps.spreadsheet", isAppAuthorized: true, capabilities: { canEdit: true }, version: "1" });
    assert.equal(url, "https://sheetsmcp.googleapis.com/mcp/v1");
    const { id, params } = mcpCall(init);
    if (params.name === "update_spreadsheet") writes++;
    assert.equal(params.name, "get_spreadsheet");
    const fields = params.arguments.fields;
    for (const field of ["effectiveValue", "pivotTable", "dataSourceTable", "dataSourceFormula"]) assert.ok(fields.includes(`sheets.data.rowData.values.${field}`));
    return mcpReply(id, { content: { sheets: [{ properties: { sheetId: 0, title: "Tab" }, data: [{ rowData: [{ values: [cell] }] }] }] } });
  });
  const edit = (duringApproval?: object) => connections.use(id, "drive_edit_sheet", {
    id: "test", sheet: "Tab", changes: [{ cell: "A1", expected: null, value: 1 }],
  }, { ask: async () => {
    asks++;
    if (duringApproval) cell = duringApproval;
    return { allowed: true };
  } });
  const unsupported = [{ effectiveValue: { numberValue: 0 } }, { pivotTable: {} }, { dataSourceTable: {} }, { dataSourceFormula: {} }, { userEnteredValue: { formulaValue: "=1" } }];
  for (cell of unsupported) assert.match(await edit(), /Couldn't verify A1/);
  for (const [key, raw] of [["numberValue", 12.345], ["stringValue", "12.345"], ["boolValue", false]] as const) {
    cell = { userEnteredValue: { [key]: raw }, effectiveValue: { [key]: raw } };
    assert.ok((await edit()).includes(`Current raw value: ${JSON.stringify(raw)}.`));
  }
  assert.equal(asks, 0);
  for (const generated of unsupported) {
    cell = {};
    assert.match(await edit(generated), /Couldn't verify A1/);
  }
  assert.equal(asks, unsupported.length);
  assert.equal(writes, 0);
});

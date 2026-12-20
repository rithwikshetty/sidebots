import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type ConditionCheck } from "../src/store.ts";
import { createConnections } from "../src/connections.ts";

// What a sign-in to Gmail, one to Google Calendar and one to Google Drive ask Google to allow, as Google names it back.
const EVERYTHING = ["openid", "userinfo.email", "gmail.modify", "gmail.send", "calendar.events", "calendar.calendarlist.readonly", "drive.readonly", "drive.file"].map((scope) => (scope === "openid" ? scope : `https://www.googleapis.com/auth/${scope}`)).join(" ");

/** A person with Gmail, Google Calendar and Google Drive connected, and a Google that answers each request as `answer` does, with a refusal when that is a `Response`, and keeps what it was sent. Its sign-ins let their holder do what `allows` names. */
function setup(answer: (request: string) => unknown = () => ({}), allows = EVERYTHING) {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-test-")));
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "lasting" });
  store.setConnection(person.id, "calendar", { account: "alex@example.com", token: "lasting" });
  store.setConnection(person.id, "drive", { account: "alex@example.com", token: "lasting" });
  const sent: [request: string, body: unknown][] = [];
  const connections = createConnections(store, { google: "sidebots-test.apps.googleusercontent.com" }, async (url, init) => {
    if (String(url) === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access", expires_in: 3600, scope: allows });
    const request = `${init?.method ?? "GET"} ${String(url)}`;
    sent.push([request, init?.body ? JSON.parse(String(init.body)) : undefined]);
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    const answered = answer(request);
    return answered instanceof Response ? answered : Response.json(answered);
  });
  return {
    sent,
    calendarQuestion: (tool: string, input: object) => connections.calendarQuestion(person.id, tool, input, new AbortController().signal).then((r) => r.question),
    use: (tool: string, input: unknown) => connections.use(person.id, tool, input),
    account: () => connections.account(person.id, "calendar"),
    meetings: (minutes: number, last?: ConditionCheck) => connections.approachingMeetings(person.id, minutes, last, new AbortController().signal),
    ended: (minutes: number, last?: ConditionCheck) => connections.endedMeetings(person.id, minutes, last, new AbortController().signal),
    unanswered: (days: number, last?: ConditionCheck, allowed?: () => string | null) => connections.unansweredMail(person.id, days, last, new AbortController().signal, allowed),
  };
}

test("a mail is sent as the person, with a subject outside ASCII encoded, and an answer joins the thread of the mail it answers", async () => {
  const { sent, use } = setup(() => ({
    id: "m1",
    threadId: "t1",
    payload: { headers: [{ name: "Message-Id", value: "<one@mail.example>" }, { name: "References", value: "<zero@mail.example>" }, { name: "Subject", value: "Friday" }] },
  }));
  /** The mail Gmail was last sent, as its thread, the lines of its head and what it says. */
  const mailed = () => {
    const [request, mail] = sent.at(-1) as [string, { raw: string; threadId?: string }];
    assert.equal(request, "POST https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    const [head, encoded] = Buffer.from(mail.raw, "base64url").toString().split("\r\n\r\n");
    assert.ok(encoded.split("\r\n").every((line) => line.length <= 76));
    return { thread: mail.threadId, head: head.split("\r\n"), body: Buffer.from(encoded, "base64").toString() };
  };
  const body = "Hello Anna,\n\nFriday at 3 works. I'll bring the old cable so you can match it.\n\nAlex";
  const how = ["MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64"];

  assert.equal(await use("gmail_send", { to: ["anna@example.com"], subject: "Café on Friday\nBcc: someone@else.example", body, cc: ["sam@example.com"] }), "Sent to anna@example.com, sam@example.com.");
  // A line break in a subject can't start a header of its own.
  assert.deepEqual(mailed(), {
    thread: undefined,
    head: ["To: anna@example.com", "Cc: sam@example.com", `Subject: =?UTF-8?B?${Buffer.from("Café on Friday Bcc: someone@else.example").toString("base64")}?=`, ...how],
    body,
  });

  // An answer goes under the subject of the mail it answers, whatever subject it was given, since Gmail keeps the two together only then.
  await use("gmail_send", { to: ["anna@example.com"], subject: "See you there", body: "Yes.", answers: "m1" });
  assert.deepEqual(mailed(), {
    thread: "t1",
    head: ["To: anna@example.com", "Subject: Re: Friday", "In-Reply-To: <one@mail.example>", "References: <zero@mail.example> <one@mail.example>", ...how],
    body: "Yes.",
  });
  assert.equal(await use("gmail_send", { to: [], subject: "Hello", body: "Hi" }), "Say who the mail goes to.");
  assert.equal(await use("gmail_send", { to: ["anna@example.com"], body: "Hi" }), "Say the mail's subject.");
});

test("a token asked for under a sign-in the person has since replaced is not used, and its refusal leaves the new connection be", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-test-")));
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "old" });
  const used: string[] = [];
  const connections = createConnections(store, { google: "sidebots-test.apps.googleusercontent.com" }, async (url, init) => {
    if (String(url) !== "https://oauth2.googleapis.com/token") return (used.push(new Headers(init?.headers).get("Authorization")!), Response.json({ messages: [] }));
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
    return Response.json({ id: "sent-1" });
  });
  const reply = await connections.use(person.id, "gmail_send", { to: ["mom@example.com"], subject: "Hi", body: "Hello" });
  assert.match(reply, /Gmail \(personal@example\.com\) is no longer connected/);
  assert.deepEqual(sentAuth, []);
  assert.deepEqual(connections.accounts(person.id, "gmail"), ["work@company.com"]);
  store.close();
});

test("a mail with no plain text is read as the words of its page", async () => {
  const page = "<html><head><style>p { color: red }</style></head><body><p>Your order &amp; receipt</p><table><tr><td>Total:</td><td>&lt;£20&gt;</td></tr></table><div>Thanks<br><a class='button' data-href='https://shop.example/not-this' href='https://shop.example/track?order=7&#38;key=k'>Track it</a> <a href=\"https://shop.example/o'brien\">Yours</a></div></body></html>";
  const { use } = setup(() => ({
    id: "m2",
    threadId: "t2",
    payload: {
      mimeType: "multipart/mixed",
      headers: [{ name: "From", value: "Shop <shop@example.com>" }, { name: "Reply-To", value: "orders@shop.example" }],
      parts: [
        // A plain part with nothing in it is no reason to pass over the page.
        { mimeType: "text/plain", body: { data: Buffer.from(" \r\n").toString("base64url") } },
        { mimeType: "text/html", body: { data: Buffer.from(page).toString("base64url") } },
        { mimeType: "application/pdf", filename: "receipt.pdf", body: {} },
      ],
    },
  }));
  // The cells of a row stay apart, a link keeps where it goes, and the mail says where an answer to it goes.
  assert.equal(await use("gmail_read", { id: "m2" }), "From: Shop <shop@example.com>\nReply-To: orders@shop.example\nFiles: receipt.pdf\n\nYour order & receipt\nTotal: <£20>\nThanks\nTrack it (https://shop.example/track?order=7&key=k) Yours (https://shop.example/o'brien)");

  // A mail that says what it says in parts, around a picture, is read as all of them.
  const part = (text: string) => ({ mimeType: "text/plain", body: { data: Buffer.from(text).toString("base64url") } });
  const around = setup(() => ({ id: "m3", payload: { mimeType: "multipart/mixed", parts: [part("Here is the photo."), { mimeType: "image/jpeg", filename: "photo.jpg", body: {} }, part("See you Friday.")] } }));
  assert.equal(await around.use("gmail_read", { id: "m3" }), "Files: photo.jpg\n\nHere is the photo.\n\nSee you Friday.");
});

test("a search reads a day by this machine's clock, and says when more mail matches than it answers", async () => {
  const { sent, use } = setup((request) => (request.includes("/messages?") ? { messages: [{ id: "m1" }], ...(new URL(request.slice("GET ".length)).searchParams.get("maxResults") === "1" && { nextPageToken: "more" }) } : { id: "m1", labelIds: ["DRAFT"], snippet: "See you at 3", payload: { headers: [{ name: "To", value: "anna@example.com" }] } }));
  assert.equal(await use("gmail_search", { query: "from:anna after:2026/11/20 before:2026-11-21 OLDER:2026/11/21", most: 1 }), "id m1, a draft that isn't sent\nTo: anna@example.com\nSee you at 3\n\nMore mail matches than this. Ask for more at once, up to 25, or search for less.");
  // Gmail takes a day alone as one in California, and an instant as it is.
  const seconds = (day: Date) => Math.floor(day.getTime() / 1000);
  assert.equal(new URL(sent[0][0].slice("GET ".length)).searchParams.get("q"), `from:anna after:${seconds(new Date(2026, 10, 20))} before:${seconds(new Date(2026, 10, 21))} OLDER:${seconds(new Date(2026, 10, 21))}`);
  assert.equal(await use("gmail_search", { query: "newer_than:2d" }), "id m1, a draft that isn't sent\nTo: anna@example.com\nSee you at 3");
  assert.equal(new URL(sent.at(-2)![0].slice("GET ".length)).searchParams.get("q"), "newer_than:2d");
  assert.deepEqual(new URL(sent.at(-1)![0].slice("GET ".length)).searchParams.getAll("metadataHeaders"), ["From", "To", "Subject", "Date"]);
});

test("the events of every calendar the person has ticked are looked at as one, and an event is added, changed and removed on the calendar named, with times read by this machine's clock", async () => {
  const event = { id: "e1", iCalUID: "bike@calendar.example", summary: "Bike repair", htmlLink: "https://calendar.example/e1", hangoutLink: "https://meet.example/bike", start: { dateTime: "2026-11-20T15:00:00+11:00" }, end: { dateTime: "2026-11-20T16:00:00+11:00" }, location: "The shop", attendees: [{ email: "anna@example.com", responseStatus: "accepted" }, { email: "alex@example.com", self: true, responseStatus: "tentative" }] };
  // A calendar from work that the person follows and gave a name, their own, one they have unticked, and one whose owner has taken it back.
  const WORK = "work@import.calendar.google.com";
  const calendars = [
    { id: WORK, summary: "Calendar", summaryOverride: "Work", selected: true, accessRole: "reader" },
    { id: "alex@example.com", summary: "alex@example.com", primary: true, selected: true, accessRole: "owner" },
    { id: "races@import.calendar.google.com", summary: "Races" },
    { id: "gone@group.calendar.google.com", summary: "Club", selected: true },
  ];
  const notes = `Agenda: the week ahead. ${"_".repeat(300)} Join the call: https://calls.example/standup`;
  // Google marks as `self` the guest whose calendar an event is on, which on the calendar from work is the one at work who shared it.
  const standup = { id: "w2", iCalUID: "standup@work.example", summary: "Standup", recurringEventId: "w", conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:+61-2-5550-0100" }, { entryPointType: "video", uri: "https://calls.example/abc" }] }, description: notes, start: { dateTime: "2026-11-20T09:30:00+11:00" }, end: { dateTime: "2026-11-20T10:00:00+11:00" }, attendees: [{ email: "sam@work.example", self: true, responseStatus: "declined" }] };
  // The calendar from work has its own copy of the bike repair, since someone there is its guest, and a day off that ended as the look begins.
  const atWork = [{ id: "w0", summary: "Day off", start: { date: "2026-11-18" }, end: { date: "2026-11-19" } }, { id: "w1", summary: "Offsite", start: { date: "2026-11-19" }, end: { date: "2026-11-20" } }, standup, { ...event, id: "w3", attendees: [] }, { ...standup, id: "w4", description: undefined, start: { dateTime: "2026-11-20T23:30:00+11:00" }, end: { dateTime: "2026-11-20T23:45:00+11:00" } }, { id: "w5", summary: "Day after", start: { date: "2026-11-21" }, end: { date: "2026-11-22" } }];
  const { sent, use } = setup((request) => {
    if (request.startsWith("GET https://www.googleapis.com/calendar/v3/users/me/calendarList")) return { items: calendars };
    if (request.includes("gone%40group")) return Response.json({ error: { message: "Not Found" } }, { status: 404 });
    if (request.includes("/events/w2?")) return standup;
    if (!request.startsWith("GET")) return event;
    return request.includes(encodeURIComponent(WORK)) ? { items: atWork, ...(request.includes("q=busy") && { nextPageToken: "more" }) } : { items: [event] };
  });
  const [from, to] = ["2026-11-19", "2026-11-21T00:00"];
  // A time with more events than one look answers says so, so the agent doesn't take the rest of it for free.
  assert.match(await use("calendar_events", { from, to, text: "busy" }), /\n\nThe calendars have more then than this\. Look in a shorter time for the rest\.\n\n/);
  sent.length = 0;

  // The events come earliest first whichever calendar each is on, and one on a calendar that isn't the person's own names it. One that two calendars have is told once, as the person's, and each time of one that repeats is told. A whole day that Google answers from outside the look by this machine's clock is left out, and so, in words, is a calendar Google won't show.
  const work = `Calendar: Work, id ${WORK}, read only`;
  const repeats = "One time of an event that repeats. Changing or removing it leaves the other times as they are.";
  const standupLines = `id w2\n${work}\nStandup\n2026-11-20T09:30:00+11:00 to 2026-11-20T10:00:00+11:00\n${repeats}\nJoin at https://calls.example/abc\nWith sam@work.example (declined)`;
  assert.equal(
    await use("calendar_events", { from, to, text: "bike" }),
    [
      "Not looked at, since the person has them unticked: Races.",
      `id w1\n${work}\nOffsite\n2026-11-19 to 2026-11-20`,
      `${standupLines}\n${notes.slice(0, 299)}…`,
      "id e1\nBike repair\n2026-11-20T15:00:00+11:00 to 2026-11-20T16:00:00+11:00\nAt The shop\nJoin at https://meet.example/bike\nWith anna@example.com (accepted), alex@example.com (the person, tentative)",
      `${standupLines.replace("id w2", "id w4").replace("09:30:00+11:00 to 2026-11-20T10:00", "23:30:00+11:00 to 2026-11-20T23:45")}`,
      "The calendar Club is left out. Google Calendar refused that: Not Found",
    ].join("\n\n"),
  );
  const looked = sent.map(([request]) => new URL(request.slice("GET ".length)));
  assert.deepEqual(
    looked.map((look) => decodeURIComponent(look.pathname)),
    ["/calendar/v3/users/me/calendarList", `/calendar/v3/calendars/${WORK}/events`, "/calendar/v3/calendars/alex@example.com/events", "/calendar/v3/calendars/gone@group.calendar.google.com/events"],
  );
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.deepEqual(
    ["timeMin", "timeMax", "timeZone", "singleEvents", "orderBy", "q"].map((name) => looked[2].searchParams.get(name)),
    // A day alone is the start of it by this machine's clock.
    [new Date(`${from}T00:00`).toISOString(), new Date(to).toISOString(), zone, "true", "startTime", "bike"],
  );
  // One calendar is looked at alone when it is named, ticked or not, and its refusal is then the look's.
  sent.length = 0;
  assert.match(await use("calendar_events", { from: "2026-11-19", to, calendar: "races" }), /^id e1\nCalendar: Races, id races@import\.calendar\.google\.com\nBike repair\n/);
  assert.deepEqual(sent.map(([request]) => decodeURIComponent(new URL(request.slice("GET ".length)).pathname)), ["/calendar/v3/users/me/calendarList", "/calendar/v3/calendars/races@import.calendar.google.com/events"]);
  assert.equal(await use("calendar_events", { from, to, calendar: "Club" }), "Google Calendar refused that: Not Found");
  // One event is read with all its notes, on the calendar named by the name the person gave it.
  assert.equal(await use("calendar_event", { id: "w2", calendar: "work" }), `${standupLines}\n${notes}`);
  assert.equal(sent.at(-1)![0], `GET https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(WORK)}/events/w2?timeZone=${encodeURIComponent(zone)}`);
  // The calendars are listed, and an event is added to the one named. A name no one calendar has is answered with those there are.
  assert.equal(
    await use("calendar_list", {}),
    ["Provider google, account alex@example.com", `Work, id ${WORK}, ticked, read only`, "alex@example.com, id alex@example.com, the person's own, ticked", "Races, id races@import.calendar.google.com, unticked", "Club, id gone@group.calendar.google.com, ticked"].join("\n"),
  );
  assert.equal(await use("calendar_add_event", { title: "Dinner", start: "2026-11-20T19:00", end: "2026-11-20T21:00", calendar: "Races" }), "Added, as event e1: https://calendar.example/e1");
  assert.equal(sent.at(-1)![0], "POST https://www.googleapis.com/calendar/v3/calendars/races%40import.calendar.google.com/events?sendUpdates=all");
  assert.equal(
    await use("calendar_add_event", { title: "Dinner", start: "2026-11-20T19:00", end: "2026-11-20T21:00", calendar: "Wedding" }),
    `The person has no one calendar called Wedding. Their calendars: Work (id ${WORK}), alex@example.com (id alex@example.com), Races (id races@import.calendar.google.com), Club (id gone@group.calendar.google.com).`,
  );
  assert.equal(await use("calendar_events", { from: "next Friday", to }), "from must be a time such as 2026-11-16T17:00.");

  assert.equal(await use("calendar_add_event", { title: "Bike repair", start: "2026-11-20T15:00", end: "2026-11-20T16:00", guests: ["anna@example.com"] }), "Added, as event e1: https://calendar.example/e1");
  assert.deepEqual(sent.at(-1), [
    "POST https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all",
    {
      summary: "Bike repair",
      start: { date: null, dateTime: new Date("2026-11-20T15:00").toISOString() },
      end: { date: null, dateTime: new Date("2026-11-20T16:00").toISOString() },
      attendees: [{ email: "anna@example.com" }],
    },
  ]);
  // A change sends only what changes, to the calendar the event is on, and a day alone is an event that takes whole days.
  await use("calendar_change_event", { id: "w2", calendar: WORK, start: "2026-11-21", end: "2026-11-22" });
  assert.deepEqual(sent.at(-1), [
    `PATCH https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(WORK)}/events/w2?sendUpdates=all`,
    { start: { date: "2026-11-21", dateTime: null }, end: { date: "2026-11-22", dateTime: null } },
  ]);
  // The person's own calendar goes by Google's name for it too, and is found without a look at the list.
  sent.length = 0;
  assert.equal(await use("calendar_remove_event", { id: "e1", calendar: "primary" }), "Removed.");
  assert.deepEqual(sent.map(([request]) => request), ["DELETE https://www.googleapis.com/calendar/v3/calendars/primary/events/e1?sendUpdates=all"]);
});

test("Google Calendar checks all pages for duplicate names and reports skipped names alongside events", async () => {
  const { use, sent } = setup((request) => {
    if (request.includes("pageToken=second")) return { items: [{ id: "other", summary: "Home", selected: false }] };
    if (request.includes("/calendarList")) return { items: [{ id: "one", summary: "Home", selected: true }], nextPageToken: "second" };
    return { items: [{ id: "e1", summary: "Practice", start: { date: "2026-12-01" }, end: { date: "2026-12-02" } }] };
  });
  assert.match(await use("calendar_remove_event", { calendar: "Home", id: "e1" }), /no one calendar called Home/);
  assert.ok(sent.every(([request]) => request.includes("calendarList")));
  const result = await use("calendar_events", { from: "2026-12-01", to: "2026-12-02" });
  assert.match(result, /unticked: Home \(id other\)/);
  assert.match(result, /Practice/);
  assert.equal(sent.some(([request]) => request.includes("/other/events")), false);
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

test("a look that finds nothing names the calendars the person has unticked, which it didn't look at", async () => {
  const { use } = setup((request) => (request.includes("/calendarList") ? { items: [{ id: "alex@example.com", primary: true, selected: true }, { id: "work@import.calendar.google.com", summary: "Work" }] } : {}));
  assert.equal(await use("calendar_events", { from: "2026-11-20", to: "2026-11-21" }), "The calendars have nothing then. Not looked at, since the person has them unticked: Work.");
  assert.equal(await use("calendar_events", { from: "2026-11-20", to: "2026-11-21", calendar: "Work" }), "The calendars have nothing then.");

  // A calendar that is left out doesn't stand for the ones that had nothing.
  const broken = setup((request) => {
    if (request.includes("/calendarList")) return { items: [{ id: "alex@example.com", primary: true, selected: true }, { id: "club@group.calendar.google.com", summary: "Club", selected: true }, { id: "work@import.calendar.google.com", summary: "Work" }] };
    return request.includes("club%40group") ? Response.json({ error: { message: "Not Found" } }, { status: 404 }) : {};
  });
  assert.equal(
    await broken.use("calendar_events", { from: "2026-11-20", to: "2026-11-21" }),
    "The calendars have nothing then. Not looked at, since the person has them unticked: Work.\n\nThe calendar Club is left out. Google Calendar refused that: Not Found",
  );
});

test("a connection whose sign-in allows less than it needs is forgotten, so that the agent asks the person to sign in again", async () => {
  const { sent, use, account } = setup(undefined, EVERYTHING.replace(" https://www.googleapis.com/auth/calendar.calendarlist.readonly", ""));
  assert.equal(await use("calendar_events", { from: "2026-11-20T00:00", to: "2026-11-21T00:00" }), "Google Calendar is no longer connected. Call `connect` with `calendar`, which asks the person to sign in to it.");
  assert.deepEqual([sent, account()], [[], null]);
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
    if (String(url) !== "https://oauth2.googleapis.com/token") return Response.json({ messages: [] });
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

test("a Drive search looks in every drive the person reaches for files that say the words, kept to a kind and a folder, and with no words answers those changed last", async () => {
  const { sent, use } = setup(() => ({
    files: [{ id: "d1", name: "Plan", mimeType: DOC, modifiedTime: "2026-12-01T10:00:00Z", webViewLink: "https://docs.google.com/document/d/d1", owners: [{ displayName: "Anna", emailAddress: "anna@example.com" }] }],
    nextPageToken: "more",
    incompleteSearch: true,
  }));
  assert.equal(
    await use("drive_search", { text: " Anna's plan ", kind: "doc", folder: "f1", most: 50 }),
    [
      "id d1\nPlan\nGoogle Doc\nChanged 2026-12-01T10:00:00Z\nOwned by anna@example.com\nhttps://docs.google.com/document/d/d1",
      "More files match than this. Ask for more at once, up to 25, or search for less.",
      "Google searched only part of the shared drives, so files there can be missing.",
    ].join("\n\n"),
  );
  const asked = (at: number) => new URL(sent[at][0].replace(/^GET /, "")).searchParams;
  assert.equal(asked(0).get("q"), "trashed = false and fullText contains 'Anna\\'s plan' and mimeType = 'application/vnd.google-apps.document' and 'f1' in parents");
  assert.deepEqual(["pageSize", "corpora", "includeItemsFromAllDrives", "supportsAllDrives", "orderBy"].map((name) => asked(0).get(name)), ["25", "allDrives", "true", "true", null]);
  await use("drive_search", {});
  assert.deepEqual(["q", "orderBy", "pageSize"].map((name) => asked(1).get(name)), ["trashed = false", "modifiedTime desc", "10"]);
});

test("a Drive file is read a bounded part at a time: a document as Markdown without its pictures' data, a sheet's first tab through a shortcut, a text file as it is, and any other file only as what it is", async () => {
  const words = `# Plan\n\n![][image1]\n\n${"a".repeat(45_000)}\n\n[image1]: <data:image/png;base64,iVBORw0KGgo=>`;
  const files: Record<string, object> = {
    d1: { id: "d1", name: "Plan", mimeType: DOC },
    s1: { id: "s1", name: "Budget", mimeType: "application/vnd.google-apps.shortcut", shortcutDetails: { targetId: "sh1" } },
    sh1: { id: "sh1", name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet" },
    p1: { id: "p1", name: "Archive.zip", mimeType: "application/zip", webViewLink: "https://drive.google.com/file/d/p1" },
    t1: { id: "t1", name: "notes.txt", mimeType: "text/plain" },
    big: { id: "big", name: "log.txt", mimeType: "text/plain" },
  };
  const { sent, use } = setup((request) => {
    const url = new URL(request.replace(/^GET /, ""));
    const id = url.pathname.split("/")[4];
    if (url.pathname.endsWith("/export")) return new Response(url.searchParams.get("mimeType") === "text/markdown" ? words : "a,b\n1,2");
    if (url.searchParams.get("alt") === "media") return new Response(id === "big" ? "x".repeat(10 * 1024 * 1024 + 10) : "hello");
    return files[id];
  });
  const first = await use("drive_read", { id: "d1" });
  assert.ok(first.startsWith("id d1\nPlan\nGoogle Doc\n\n# Plan\n\n![][image1]"));
  assert.ok(first.endsWith("The file goes on. Read on with from 40000."));
  assert.ok(first.length < 40_200);
  assert.match(sent[1][0], /\/files\/d1\/export\?mimeType=text%2Fmarkdown$/);
  const rest = await use("drive_read", { id: "d1", from: 40_000 });
  assert.match(rest, /From character 40000:/);
  assert.match(rest, /\[image1\]: \(a picture\)$/);
  assert.doesNotMatch(rest, /base64/);

  assert.equal(await use("drive_read", { id: "s1" }), "id sh1\nBudget\nGoogle Sheet\n\na,b\n1,2\n\nThat is the sheet's first tab. Pass `list_tabs: true` to list all tabs, or `sheet` with a tab name to read another tab.");
  assert.match(sent.at(-1)![0], /\/files\/sh1\/export\?mimeType=text%2Fcsv$/);

  const before = sent.length;
  assert.equal(await use("drive_read", { id: "p1" }), "id p1\nArchive.zip\napplication/zip\nhttps://drive.google.com/file/d/p1\n\nSidebots can't read this kind of file as words. Use drive_download to save a copy locally, or open it at its link.");
  assert.equal(sent.length, before + 1);

  assert.equal(await use("drive_read", { id: "t1" }), "id t1\nnotes.txt\ntext/plain\n\nhello");
  assert.match(sent.at(-1)![0], /\/files\/t1\?alt=media&supportsAllDrives=true$/);
  assert.match(await use("drive_read", { id: "big", from: 10 * 1024 * 1024 - 5 }), /x{5}\n\nThe file goes on, past the 10 MB that Sidebots reads of a file\.$/);
});

test("a meeting check finds each meeting about to start on the person's ticked calendars once, leaves out what they declined, what takes the day and what is under way, and finds a moved meeting anew", async () => {
  const start = Date.now();
  const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
  const event = (id: string, minutes: number, extra: object = {}) => ({ id, iCalUID: `${id}@google.com`, start: { dateTime: at(minutes) }, end: { dateTime: at(minutes + 30) }, ...extra });
  let moved = 25;
  const { sent, meetings } = setup((request) => {
    if (request.includes("/calendarList")) return { items: [{ id: "alex@example.com", primary: true, selected: true }, { id: "team", summary: "Team", selected: true }, { id: "off", selected: false }] };
    if (request.includes("/calendars/team/")) return { items: [event("e1", 10), event("e7", moved)] };
    return {
      items: [
        event("e1", 10, { attendees: [{ email: "alex@example.com", self: true, responseStatus: "accepted" }] }),
        event("e3", 20, { attendees: [{ email: "alex@example.com", self: true, responseStatus: "declined" }] }),
        { id: "e4", start: { date: at(0).slice(0, 10) }, end: { date: at(24 * 60).slice(0, 10) } },
        event("e5", -5),
      ],
    };
  });
  const first = await meetings(30);
  assert.deepEqual(first.fresh, ["id e1 on calendar alex@example.com", "id e7 on calendar team"]);
  assert.equal(first.check.account, "alex@example.com");
  assert.ok(!sent.some(([request]) => request.includes("/calendars/off/")));
  const looked = new URL(sent.at(-1)![0].replace(/^GET /, "")).searchParams;
  assert.equal(Date.parse(looked.get("timeMax")!) - Date.parse(looked.get("timeMin")!), 30 * 60_000 + 1000);
  const second = await meetings(30, first.check);
  assert.deepEqual(second.fresh, []);
  moved = 28;
  assert.deepEqual((await meetings(30, second.check)).fresh, ["id e7 on calendar team"]);
  await assert.rejects(() => meetings(30, { ...first.check, account: "other@example.com" }), /no longer connected/);
});

test("a meeting at the end of the window is found despite Google's exclusive upper bound", async () => {
  const { meetings } = setup((request) => {
    if (request.includes("/calendarList")) return { items: [{ id: "primary", selected: true }] };
    const query = new URL(request.slice(4)).searchParams;
    const start = Date.parse(query.get("timeMin")!) + 15 * 60_000;
    const before = Date.parse(query.get("timeMax")!);
    return { items: [start, start + 500].filter((at) => at < before).map((at) => ({ id: at === start ? "due" : "later", start: { dateTime: new Date(at).toISOString() } })) };
  });
  assert.deepEqual((await meetings(15)).fresh, ["id due on calendar primary"]);
});

const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;

test("a check for meetings that ended tells each once, from where the last check stopped, over days with no check, and again after a calendar it couldn't read", async (t) => {
  const start = new Date(2026, 10, 16, 9, 0).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const event = (id: string, ended: number, extra: object = {}) => ({ id, iCalUID: `${id}@google.com`, start: { dateTime: new Date(ended - 30 * MINUTE).toISOString() }, end: { dateTime: new Date(ended).toISOString() }, ...extra });
  const all: { id: string; start: { date?: string; dateTime?: string }; end: { date?: string; dateTime?: string } }[] = [
    event("before", start - 5 * MINUTE),
    event("standup", start + 10 * MINUTE),
    event("declined", start + 10 * MINUTE, { attendees: [{ email: "alex@example.com", self: true, responseStatus: "declined" }] }),
    event("late", start + 20 * MINUTE),
    { id: "holiday", start: { date: "2026-11-16" }, end: { date: "2026-11-17" } },
    event("weekend", start + 3 * DAY_MS),
  ];
  let down = false;
  const { sent, ended } = setup((request) => {
    if (request.includes("/calendarList")) return { items: [{ id: "alex@example.com", primary: true, selected: true }, { id: "team", summary: "Team", selected: true }] };
    if (request.includes("/calendars/team/")) return down ? new Response("{}", { status: 503 }) : { items: [event("review", start + 4 * DAY_MS)].filter(() => Date.now() > start + 4 * DAY_MS) };
    const query = new URL(request.slice(4)).searchParams;
    return { items: all.filter((each) => Date.parse((each.end.dateTime ?? `${each.end.date}T00:00`)!) > Date.parse(query.get("timeMin")!) && Date.parse((each.start.dateTime ?? `${each.start.date}T00:00`)!) < Date.parse(query.get("timeMax")!)) };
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
  const second = await ended(10, first.check);
  assert.deepEqual(second.fresh, ["id late on calendar alex@example.com", "id weekend on calendar alex@example.com"]);
  assert.equal(second.check.at, first.check.at);
  assert.equal(second.check.ids.length, 2);
  assert.equal(sent.filter(([request]) => request.includes("/calendars/team/")).length, 5);
  down = false;
  const third = await ended(10, second.check);
  assert.deepEqual(third, { check: { account: "alex@example.com", at: start + 5 * DAY_MS - 10 * MINUTE, ids: [] }, fresh: ["id review on calendar team"] });
  // A job that was off for months looks back a week and no further.
  t.mock.timers.setTime(start + 60 * DAY_MS);
  sent.length = 0;
  await ended(10, third.check);
  assert.equal(sent.filter(([request]) => request.includes("/calendars/team/")).length, 7);
  await assert.rejects(() => ended(10, { ...pinned, account: "other@example.com" }), /no longer connected/);
});

test("a check for mail with no answer finds the last mail of each thread the person sent someone that long ago, and takes an automatic reply for no answer", async (t) => {
  const start = new Date(2026, 10, 16, 9, 0).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const mail = (id: string, days: number, sent: boolean, headers: Record<string, string> = {}, labels: string[] = []) => ({
    id,
    internalDate: String(start - days * DAY_MS),
    labelIds: [...(sent ? ["SENT"] : ["INBOX"]), ...labels],
    payload: { headers: Object.entries({ To: sent ? "Anna <anna@example.com>" : "alex@example.com", ...headers }).map(([name, value]) => ({ name, value })) },
  });
  const threads: Record<string, object[] | undefined> = {
    quiet: [mail("q1", 4, true)],
    answered: [mail("a1", 4, true), mail("a2", 1, false)],
    away: [mail("w1", 4, true), mail("w2", 4, false, { "Auto-Submitted": "auto-replied" })],
    chased: [mail("c1", 5, true), mail("c2", 1, true)],
    draft: [mail("d1", 4, true), mail("d2", 1, true, {}, ["DRAFT"])],
    self: [mail("s1", 4, true, { To: "Alex <Alex@example.com>" })],
    old: [mail("o1", 11, true)],
    deleted: undefined,
  };
  const { sent, unanswered } = setup((request) => {
    const thread = request.match(/threads\/(\w+)\?/)?.[1];
    if (thread) return threads[thread] ? { messages: threads[thread] } : Response.json({ error: { message: "Not found" } }, { status: 404 });
    return { messages: Object.keys(threads).flatMap((threadId) => [{ id: `${threadId}-1`, threadId }, { id: `${threadId}-2`, threadId }]) };
  });
  const first = await unanswered(3);
  assert.deepEqual(first, { check: { account: "alex@example.com", at: start - 3 * DAY_MS, ids: [] }, fresh: ["q1", "w1", "d1"] });
  const search = new URL(sent[0][0].slice(4)).searchParams.get("q")!;
  assert.equal(search, `in:sent after:${(start - 10 * DAY_MS) / 1000 - 1} before:${(start - 3 * DAY_MS) / 1000 + 1}`);
  assert.equal(sent.length, 1 + Object.keys(threads).length);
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
    assert.equal(new URL(String(url)).pathname, "/drive/v3/files");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer new");
    if (status === "disabled") return Response.json({ error: { details: [{ reason: "SERVICE_DISABLED", metadata: { consumer: "projects/12345" } }] } }, { status: 403 });
    if (status === "cancel") connections.remove(id, "drive");
    return Response.json({ files: [] });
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
    if (reason && new Headers(init?.headers).get("Authorization") === "Bearer one") return Response.json({ error: { errors: [{ reason }] } }, { status: 403 });
    return Response.json({ files: [] });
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
  const connections = createConnections(store, {}, async (url, init) => {
    if (String(url).endsWith("/token")) return Response.json({ access_token: "one", scope: EVERYTHING });
    if (String(url).includes("/drive/v3/")) return Response.json(file);
    if (init?.method === "POST") {
      assert.equal(String(url), "https://sheets.googleapis.com/v4/spreadsheets/d1:batchUpdate");
      writes.push(JSON.parse(String(init.body)));
      return Response.json({});
    }
    assert.equal(new URL(String(url)).searchParams.get("ranges"), "'Jan''s'!B3");
    const userEnteredValue = saved && writes.length > 1 ? { stringValue: "=literal" } : { numberValue: 12 };
    return Response.json({ sheets: [{ properties: { title: input.sheet, sheetId: 0 }, data: [{ startRow: 2, startColumn: 1, rowData: [{ values: [{ userEnteredValue }] }] }] }] });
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
  assert.equal(writes.length, 0);
  assert.match(await edit(), /Could not confirm/);
  saved = true;
  assert.match(await edit(), /Saved and verified/);
  assert.deepEqual(writes[1], { requests: [{ updateCells: { start: { sheetId: 0, rowIndex: 2, columnIndex: 1 }, rows: [{ values: [{ userEnteredValue: { stringValue: "=literal" } }] }], fields: "userEnteredValue" } }] });
  const legacy = setup(undefined, EVERYTHING.replace(" https://www.googleapis.com/auth/drive.file", ""));
  assert.match(await legacy.use("drive_edit_sheet", input), /Reconnect/);
  assert.equal(legacy.sent.length, 0);
});

test("a Drive probe flags a rejected token, renews on retry and ignores a late 401 for an older token", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-drive-")));
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  store.setConnection(id, "drive", { account: "me", token: "refresh" });
  const pending = Promise.withResolvers<Response>();
  const probing = Promise.withResolvers<void>();
  let now = 0;
  let renewals = 0;
  const connections = createConnections(store, {}, async (url, init) => {
    if (String(url).endsWith("/token")) return Response.json({ access_token: String(++renewals), scope: EVERYTHING, expires_in: 3600 });
    const auth = new Headers(init?.headers).get("Authorization");
    if (auth === "Bearer 1") return new Response(null, { status: 401 });
    if (auth === "Bearer 2" && new URL(String(url)).searchParams.get("pageSize") === "1") {
      probing.resolve();
      return pending.promise;
    }
    return Response.json({ files: [] });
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
  assert.equal(await connections.use(id, "drive_search", {}), "No files match.");
  pending.resolve(new Response(null, { status: 401 }));
  await check;
  assert.equal(issue(), undefined);
  assert.equal(await connections.use(id, "drive_search", {}), "No files match.");
  assert.equal(renewals, 3);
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
    if (String(url).includes("/drive/v3/")) return Response.json({ id: "test", mimeType: "application/vnd.google-apps.spreadsheet", isAppAuthorized: true, capabilities: { canEdit: true }, version: "1" });
    if (init?.method === "POST") writes++;
    const fields = new URL(String(url)).searchParams.get("fields")!;
    for (const field of ["effectiveValue", "pivotTable", "dataSourceTable", "dataSourceFormula"]) assert.ok(fields.includes(field));
    return Response.json({ sheets: [{ properties: { sheetId: 0, title: "Tab" }, data: [{ rowData: [{ values: [cell] }] }] }] });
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

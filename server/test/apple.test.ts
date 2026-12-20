import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApi } from "../src/api.ts";
import { appleQuestion, extractPdfText } from "../src/apple.ts";
import { CONNECTION_TOOLS, createConnections } from "../src/connections.ts";
import { extractZipEntry, listZipEntries, whatsAppTranscript } from "../src/zip.ts";
import { makeZip } from "./zip.ts";
import { CONTRACT_HEADER, CONTRACT_VERSION } from "../src/contract.ts";
import { createQueue, runtimeInstructions, type Drivers, type Turn } from "../src/runner.ts";
import { openStore } from "../src/store.ts";

function makeTempStore() {
  const dir = mkdtempSync(join(tmpdir(), "sidebots-apple-test-"));
  const store = openStore(dir);
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: join(dir, ".claude") });
  return { dir, store, person, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("local macOS connections toggle on/off, run Apple Reminders, Notes and Contacts safely, resolve reminder approval titles, and refuse on non-Mac", async () => {
  const { store, person, cleanup } = makeTempStore();
  try {
    const runJxa = async (script: string, args: string[]) => {
      if (script.includes("function run() { return String(")) {
        return "1";
      }
      if (script.includes('Application("Reminders")') && script.includes("incomplete")) {
        return JSON.stringify([{ id: "l1", name: "Personal", account: "iCloud", incomplete: 2 }]);
      }
      if (script.includes('Application("Reminders")') && script.includes("due_before")) {
        return JSON.stringify({ items: [{ id: "r1", list: "Personal", title: "Buy milk", notes: "Oat", due: "2026-12-20T09:00:00.000Z", completed: false, priority: 1 }] });
      }
      if (script.includes("app.Reminder(props)")) {
        const opts = JSON.parse(args[0]);
        if (opts.list === "Ambiguous") return JSON.stringify({ error: 'Multiple reminder lists match "Ambiguous": iCloud / Ambiguous (id l1), Work / Ambiguous (id l2). Pass account or the list id.' });
        return JSON.stringify({ id: "r2", list: opts.list || "Personal", account: opts.account || "", title: opts.title, dueAllDay: opts.dueAllDay });
      }
      if (script.includes("r.container().name()")) {
        return JSON.stringify({ found: true, id: "r1", title: "Buy milk", list: "Personal", completed: false });
      }
      if (script.includes("r.completed =")) {
        const opts = JSON.parse(args[0]);
        return JSON.stringify({ id: opts.id, title: "Buy milk", completed: opts.completed });
      }
      if (script.includes('Application("Notes")') && script.includes("Recently Deleted")) {
        return JSON.stringify({ items: [{ id: "n1", folder: "Notes", title: "Melbourne checklist", modified: "2026-12-17T08:00:00.000Z", snippet: "Check suburbs" }] });
      }
      if (script.includes('Application("Notes")') && script.includes("plaintext")) {
        return JSON.stringify({ id: "n1", title: "Melbourne checklist", modified: "2026-12-17T08:00:00.000Z", text: "1. Brunswick\n2. Fitzroy" });
      }
      if (script.includes("app.Note({ body: html })")) {
        const opts = JSON.parse(args[0]);
        return JSON.stringify({ id: "n2", title: opts.title, folder: opts.folder || "Notes" });
      }
      if (script.includes('Application("Contacts")')) {
        return JSON.stringify({ items: [{ id: "c1", name: "Neha", organization: "Studio", emails: ["neha@example.com"], phones: ["+61400000000"], birthday: "1996-05-10", note: "" }] });
      }
      throw new Error("Unexpected JXA script");
    };

    const connections = createConnections(store, {}, fetch, Date.now, { runJxa, isMac: () => true });
    assert.match(await connections.use(person.id, "reminders_lists", {}), /isn't turned on yet/);

    const enabled = await connections.setLocal(person.id, "reminders", true);
    assert.equal(enabled.account, "On this Mac");
    assert.equal(enabled.kind, "local");
    assert.equal(enabled.available, true);

    assert.equal(await connections.use(person.id, "reminders_lists", {}), "Personal [iCloud] (id l1, 2 open)");
    assert.match(await connections.use(person.id, "reminders_list", { list: "Personal" }), /Buy milk[\s\S]*high priority/);
    assert.match(await connections.use(person.id, "reminders_list", { due_before: "not-a-date" }), /due_before must be a date/);
    assert.equal(await connections.use(person.id, "reminders_add", { title: "Call dentist", priority: "high", due: "2026-12-25" }), 'Added "Call dentist" to Personal (id r2).');
    assert.match(await connections.use(person.id, "reminders_add", { title: "Secret", list: "Ambiguous" }), /Multiple reminder lists match/);
    assert.equal(await connections.use(person.id, "reminders_complete", { id: "r1", completed: true }), 'Completed "Buy milk".');

    const completeQ = await connections.appleQuestion(person.id, "reminders_complete", { id: "r1", completed: true }, AbortSignal.timeout(5000));
    assert.equal(completeQ?.what, "Complete “Buy milk”?");
    assert.deepEqual(completeQ?.facts, [["List", "Personal"]]);

    await connections.setLocal(person.id, "notes", true);
    assert.match(await connections.use(person.id, "notes_search", { query: "Melbourne" }), /Melbourne checklist/);
    assert.match(await connections.use(person.id, "notes_read", { id: "n1" }), /Fitzroy/);
    assert.equal(await connections.use(person.id, "notes_create", { title: "Packing", body: "Passport" }), 'Created note "Packing" in Notes (id n2).');

    await connections.setLocal(person.id, "contacts", true);
    assert.match(await connections.use(person.id, "contacts_search", { query: "Neha" }), /neha@example\.com/);

    // Permission denial from macOS probe leaves the local app disconnected.
    const deniedConnections = createConnections(store, {}, fetch, Date.now, {
      runJxa: async () => {
        throw new Error("macOS denied Automation permission.");
      },
      isMac: () => true,
    });
    await deniedConnections.setLocal(person.id, "reminders", false);
    await assert.rejects(() => deniedConnections.setLocal(person.id, "reminders", true), /denied Automation permission/);
    assert.equal(deniedConnections.account(person.id, "reminders"), null);

    const q = await appleQuestion("reminders_add", { title: "Pay rent", list: "Finance", due: "2026-12-25T09:00", priority: "high" }, runJxa);
    assert.equal(q?.title, "Apple Reminders");
    assert.equal(q?.what, "Add reminder “Pay rent”?");
    const accOnlyQ = await appleQuestion("reminders_add", { title: "Work task", account: "Work" }, runJxa);
    assert.deepEqual(accOnlyQ?.facts, [["Account", "Work"]]);
    const noteAccQ = await appleQuestion("notes_create", { title: "Spec", body: "Hi", account: "Work" }, runJxa);
    assert.deepEqual(noteAccQ?.facts, [["Account", "Work"]]);

    const linuxConnections = createConnections(store, {}, fetch, Date.now, { runJxa, isMac: () => false });
    await assert.rejects(() => linuxConnections.setLocal(person.id, "reminders", true), /only available on a Mac/);
    assert.match(await linuxConnections.use(person.id, "reminders_lists", {}), /only available on a Mac/);
  } finally {
    store.close();
    cleanup();
  }
});

test("extractPdfText passes offset into JXA PDFKit runner for pagination and cleans up temp files", async () => {
  const seenArgs: string[][] = [];
  const result = await extractPdfText(
    new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    40_000,
    undefined,
    async (_script, args) => {
      seenArgs.push(args);
      return JSON.stringify({ pages: 12, text: "[Page 9]\nContinuation", hasMore: true, nextFrom: 80_000 });
    },
    () => true,
  );
  assert.equal(seenArgs[0][1], "40000");
  assert.deepEqual(result, { pages: 12, text: "[Page 9]\nContinuation", hasMore: true, nextFrom: 80_000 });
  assert.equal(await extractPdfText(new Uint8Array([1, 2]), 0, undefined, async () => "", () => false), null);
});

test("listZipEntries and extractZipEntry lazily extract only the requested tab and enforce expanded-size limits", () => {
  const zip = makeZip([
    { name: "Summary.html", content: "<table><tr><th>1</th><td>Total</td><td>120</td></tr><tr><th>2</th><td></td><td></td></tr></table>" },
    { name: "Big.html", content: "x".repeat(50_000) },
  ]);
  const entries = listZipEntries(zip);
  assert.deepEqual(entries.map((e) => e.name), ["Summary.html", "Big.html"]);
  assert.match(extractZipEntry(zip, entries[0], 10_000) ?? "", /Total/);
  // Enforces expanded-size budget against ZIP bombs.
  assert.equal(extractZipEntry(zip, entries[1], 1024), null);
});

test("WhatsApp ZIPs accept one stored or deflated transcript and refuse unsafe, ambiguous or corrupt exports", () => {
  const chat = { name: "_chat.txt", content: "[20/12/26, 11:11] Sam: café ☕" };
  const android = { name: "WhatsApp Chat with Lee.txt", content: "20/12/26, 11:11 - Lee: Yes", stored: true };
  assert.equal(whatsAppTranscript(makeZip([android])), android.content);
  assert.equal(whatsAppTranscript(makeZip([chat, { ...chat, name: "__MACOSX/_chat.txt" }])), chat.content);
  assert.equal(whatsAppTranscript(makeZip([chat, android])), null);
  for (const name of ["../_chat.txt", "/_chat.txt", "x\\_chat.txt", "other.txt"]) {
    assert.equal(whatsAppTranscript(makeZip([{ ...chat, name }])), null);
  }
  const damaged = makeZip([android]);
  damaged[30 + android.name.length] ^= 1;
  assert.equal(whatsAppTranscript(damaged), null);
  const encrypted = makeZip([chat]);
  encrypted[6] = 1;
  assert.equal(whatsAppTranscript(encrypted), null);
  assert.equal(whatsAppTranscript(makeZip([{ ...chat, content: "x".repeat(10 * 1024 * 1024 + 1) }])), null);
  assert.equal(whatsAppTranscript(makeZip([chat, ...Array(4096).fill({ name: "a", content: "", stored: true })])), null);
});

test("multi-account connections, Gmail drafts/triage/attachments, Drive PDF/multi-tab/download/create, scope hints, and symlink guards work end-to-end", async () => {
  const { dir, store, person, cleanup } = makeTempStore();
  try {
    const agent = store.createAgent(person, "Ruby", "cog", "claude");
    const agentHome = store.agentHome(agent.id);

    writeFileSync(
      join(dir, "connections.json"),
      JSON.stringify({
        [person.id]: {
          gmail: { account: "personal@example.com", token: "ref-personal" },
          drive: { account: "personal@example.com", token: "ref-drive" },
        },
      }),
    );
    store.setConnection(person.id, "gmail", { account: "work@company.com", token: "ref-work" });
    assert.deepEqual(store.connectionAccounts(person.id, "gmail").map((a) => a.account), ["personal@example.com", "work@company.com"]);

    const sheetZip = makeZip([
      { name: "Overview.html", content: "<table><tr><th>1</th><td>Month</td><td>Address</td></tr><tr><th>2</th><td>Dec</td><td>12 High St<br>Leeds</td></tr><tr><th>3</th><td></td><td></td></tr></table>" },
      { name: "All.html", content: "<table><tr><th>1</th><td>Route</td><td>Price</td></tr><tr><th>2</th><td>BLR-MEL</td><td>650</td></tr></table>" },
    ]);

    const seenAuth: string[] = [];
    const seenUploads: string[] = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://oauth2.googleapis.com/token") {
        const body = String(init?.body ?? "");
        const isWork = body.includes("ref-work");
        const isDrive = body.includes("ref-drive");
        return new Response(
          JSON.stringify({
            access_token: isWork ? "tok-work" : isDrive ? "tok-drive" : "tok-personal",
            expires_in: 3600,
            scope: isDrive
              ? "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file"
              : "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send",
          }),
          { status: 200 },
        );
      }
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? "";
      seenAuth.push(`${auth} ${url}`);

      if (url.includes("/gmail/v1/users/me/drafts")) return new Response(JSON.stringify({ id: "draft-1" }), { status: 200 });
      if (url.includes("/gmail/v1/users/me/labels")) return new Response(JSON.stringify({ labels: [{ id: "Label_9", name: "Receipts" }] }), { status: 200 });
      if (url.includes("/gmail/v1/users/me/messages/batchModify")) return new Response(null, { status: 204 });
      if (url.includes("/gmail/v1/users/me/messages/m1/trash")) return new Response(JSON.stringify({ id: "m1" }), { status: 200 });
      if (url.includes("/gmail/v1/users/me/messages/m2/trash")) return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
      if (url.includes("/gmail/v1/users/me/messages/m1?format=metadata")) {
        return new Response(JSON.stringify({ id: "m1", threadId: "t1", payload: { headers: [{ name: "From", value: "Billing <bill@co.com>" }, { name: "Subject", value: "Invoice #9" }] } }), { status: 200 });
      }
      if (url.includes("/gmail/v1/users/me/messages/m-fail?format=metadata")) {
        return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
      }
      if (/\/gmail\/v1\/users\/me\/messages\/b\d+\?format=metadata/.test(url)) {
        const id = url.match(/messages\/(b\d+)/)![1];
        return new Response(JSON.stringify({ id, threadId: id, payload: { headers: [{ name: "From", value: `${id}@co.com` }, { name: "Subject", value: `Bulk ${id}` }] } }), { status: 200 });
      }
      if (url.includes("/gmail/v1/users/me/messages/m1/attachments/att1")) {
        return new Response(JSON.stringify({ data: Buffer.from("receipt,42\n").toString("base64url"), size: 11 }), { status: 200 });
      }
      if (url.includes("/drive/v3/files/pdf1?fields=")) {
        return new Response(JSON.stringify({ id: "pdf1", name: "Lease.pdf", mimeType: "application/pdf", webViewLink: "https://drive/pdf1" }), { status: 200 });
      }
      if (url.includes("/drive/v3/files/pdf1?alt=media")) return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 });
      if (url.includes("/drive/v3/files/sheet1?fields=")) {
        return new Response(JSON.stringify({ id: "sheet1", name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet" }), { status: 200 });
      }
      if (url.includes("/drive/v3/files/sheet1/export?mimeType=application%2Fzip")) return new Response(Buffer.from(sheetZip), { status: 200 });
      if (url.includes("/upload/drive/v3/files") && String(init?.body ?? "").includes("readonly-folder")) {
        return new Response(JSON.stringify({ error: { message: "The user does not have sufficient permissions for this file.", errors: [{ reason: "forbidden" }] } }), { status: 403 });
      }
      if (url.includes("/upload/drive/v3/files") && String(init?.body ?? "").includes("need-scope")) {
        return new Response(JSON.stringify({ error: { message: "Request had insufficient authentication scopes.", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } }), { status: 403 });
      }
      if (url.includes("/upload/drive/v3/files")) {
        seenUploads.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ id: "new1", name: "Notes", mimeType: "application/vnd.google-apps.document", webViewLink: "https://drive/new1" }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { message: `Unhandled ${url}` } }), { status: 404 });
    }) as typeof fetch;

    const connections = createConnections(store, { google: "client-id" }, fakeFetch, Date.now, {
      isMac: () => true,
      extractPdf: async (_bytes, from = 0) => ({ pages: 3, text: from ? "Page 3 end" : "Monthly rent: $2,400", hasMore: from === 0, nextFrom: 40_000 }),
    });

    const draftReply = await connections.use(person.id, "gmail_draft", {
      to: ["boss@company.com"],
      subject: "Q4 update",
      body: "All green.",
      account: "work@company.com",
    });
    assert.match(draftReply, /Saved draft draft-1/);
    assert.ok(seenAuth.some((entry) => entry.startsWith("Bearer tok-work")));

    // Rejects combining trash with archive/labels.
    assert.match(await connections.use(person.id, "gmail_modify", { ids: ["m1"], trash: true, archive: true }), /Don't combine trash/);
    // Reports partial trash failure accurately.
    assert.match(await connections.use(person.id, "gmail_modify", { ids: ["m1", "m2"], trash: true }), /Moved 1 of 2 emails to Trash\. Failed: m2/);

    // Readable Gmail send approval keeps all long recipients + sender + resolved reply subject in detail, and pins account.
    const longTo = Array.from({ length: 6 }, (_, i) => `recipient${i}@verylongdomain.example.com`);
    const body = "Thanks!\n\nI'll pay the invoice on Friday.";
    const { question: sendQ, account: sendAccount } = await connections.gmailQuestion(person.id, "gmail_send", { to: longTo, cc: ["billing@company.com"], answers: "m1", body }, AbortSignal.timeout(5000));
    assert.equal(sendAccount, "personal@example.com");
    assert.equal(sendQ.what, "Send “Re: Invoice #9”?");
    assert.deepEqual(sendQ.facts, [["From", "personal@example.com"], ["To", longTo.join(", ")], ["Cc", "billing@company.com"]]);
    assert.equal(sendQ.text, body);
    assert.ok(sendQ.detail.endsWith(`\n\n${body}`));
    for (const addr of longTo) assert.ok(sendQ.detail.includes(addr));
    assert.ok(sendQ.detail.includes("From: personal@example.com"));
    assert.ok(sendQ.detail.includes("Cc: billing@company.com"));
    assert.ok(sendQ.detail.includes("Subject: Re: Invoice #9"));

    // Failed reply metadata lookup fails closed instead of falling back to supplied subject or "Reply".
    await assert.rejects(() => connections.gmailQuestion(person.id, "gmail_send", { to: ["a@b.com"], answers: "m-fail", subject: "Fake", body: "Hi" }, AbortSignal.timeout(5000)));

    // Bulk Gmail modify approval lists EVERY message (beyond 5) in detail.
    const bulkIds = ["b1", "b2", "b3", "b4", "b5", "b6", "b7"];
    const { question: modQ } = await connections.gmailQuestion(person.id, "gmail_modify", { ids: bulkIds, trash: true }, AbortSignal.timeout(5000));
    for (const id of bulkIds) assert.match(modQ.detail, new RegExp(`Bulk ${id} — ${id}@co\\.com \\(${id}\\)`));
    assert.doesNotMatch(modQ.detail, /and \d+ more/);

    // Readable draft approval card.
    const { question: draftQ } = await connections.gmailQuestion(person.id, "gmail_draft", { to: ["a@b.com"], subject: "Draft test", body: "Hi" }, AbortSignal.timeout(5000));
    assert.equal(draftQ.what, "Save draft “Draft test”?");
    assert.ok(draftQ.detail.includes("To: a@b.com"));
    assert.equal(draftQ.text, "Hi");

    const attReply = await connections.use(person.id, "gmail_attachment", { id: "m1", attachment_id: "att1", filename: "october.csv" }, { agentHome });
    assert.match(attReply, /attachments\/october\.csv/);

    // PDF pagination works past first 40,000 characters.
    const pdfFirst = await connections.use(person.id, "drive_read", { id: "pdf1" });
    assert.match(pdfFirst, /Read on with from 40000/);
    const pdfSecond = await connections.use(person.id, "drive_read", { id: "pdf1", from: 40_000 });
    assert.match(pdfSecond, /Page 3 end/);

    // Multi-tab Sheet strips Google row-number <th> cells, preserves <br> as space, separates list_tabs from sheet: "All".
    const overviewTab = await connections.use(person.id, "drive_read", { id: "sheet1", sheet: "Overview" });
    assert.match(overviewTab, /Month\tAddress\nDec\t12 High St Leeds/);
    assert.doesNotMatch(overviewTab, /\n3\b/);
    const listedTabs = await connections.use(person.id, "drive_read", { id: "sheet1", list_tabs: true });
    assert.match(listedTabs, /Tabs \(2\): Overview, All/);
    const allTab = await connections.use(person.id, "drive_read", { id: "sheet1", sheet: "All" });
    assert.match(allTab, /BLR-MEL\t650/);

    // Google Doc creation uploads as text/markdown so Drive converts headings/formatting.
    await connections.use(person.id, "drive_create", { name: "Notes", content: "# Heading\n**Bold**", kind: "doc" });
    assert.match(seenUploads.at(-1) ?? "", /Content-Type: text\/markdown; charset=UTF-8/);

    const table = { name: "Invoices", content: "Name,Total", kind: "sheet" };
    assert.match(connections.driveQuestion(person.id, "drive_create", table).question.detail, /Type: Google Sheet/);
    await connections.use(person.id, "drive_create", table);
    assert.ok(seenUploads.at(-1)?.includes("application/vnd.google-apps.spreadsheet"));
    assert.ok(seenUploads.at(-1)?.includes("Content-Type: text/csv"));

    // Non-scope 403 does NOT trigger a bogus reconnect hint; real scope 403 DOES include reconnect: true.
    const folderErr = await connections.use(person.id, "drive_create", { name: "Test", content: "hi", folder: "readonly-folder" });
    assert.doesNotMatch(folderErr, /reconnect/);
    const scopeErr = await connections.use(person.id, "drive_create", { name: "need-scope", content: "hi" });
    assert.match(scopeErr, /reconnect: true/);

    // Scheduled matchingMail refuses to silently switch accounts if the previously pinned account disappears.
    await assert.rejects(
      () => connections.matchingMail(person.id, "is:unread", { account: "gone@example.com", at: Date.now(), ids: [] }, AbortSignal.timeout(5000)),
      /no longer connected/,
    );

    // Symlink escape guard on attachments folder.
    const escapedAgent = store.createAgent(person, "Escaped", "cog", "claude");
    const escapedHome = store.agentHome(escapedAgent.id);
    rmSync(join(escapedHome, "attachments"), { recursive: true, force: true });
    symlinkSync(tmpdir(), join(escapedHome, "attachments"));
    const symReply = await connections.use(person.id, "gmail_attachment", { id: "m1", attachment_id: "att1", filename: "evil.txt" }, { agentHome: escapedHome });
    assert.match(symReply, /attachments folder is unavailable/);

    const afterRemove = connections.remove(person.id, "gmail", "work@company.com");
    assert.equal(afterRemove.account, "personal@example.com");
    assert.deepEqual(afterRemove.accounts, [{ account: "personal@example.com" }]);
  } finally {
    store.close();
    cleanup();
  }
});

test("HTTP routes and runner enforce per-agent allowed_connections before approvals and on live mid-turn revocation", async () => {
  const { store, person, cleanup } = makeTempStore();
  try {
    const { code } = store.addPairing(person.id);
    const { key: deviceKey } = store.pair(code, "Test Mac", "desktop")!;
    const agent = store.createAgent(person, "Coder", "cog", "claude");
    const auth = { Authorization: `Bearer ${deviceKey}`, [CONTRACT_HEADER]: String(CONTRACT_VERSION) };
    store.setConnection(person.id, "calendar", { account: "alex@example.com", token: "cal-tok" });
    store.setConnection(person.id, "gmail", { account: "alex@example.com", token: "gmail-tok" });

    let calendarFetched = false;
    const fakeFetch = (async (url: string | URL | Request) => {
      if (String(url).includes("calendar")) calendarFetched = true;
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly" }), { status: 200 });
    }) as typeof fetch;

    const seen: { blockedCalAsk?: string; blockedMail?: string; blockedOutlook?: string; allowed?: string; midTurnBlocked?: string; done?: boolean } = {};
    const driver = {
      runTurn: async (turn: Turn) => {
        // Calendar is NOT allowed: askTool must refuse BEFORE touching Google Calendar!
        const calAns = await turn.askTool("calendar_add_event", { title: "Secret", start: "2026-12-20T10:00", end: "2026-12-20T11:00" }, turn.stop.signal);
        assert.equal(calAns.allowed, false);
        seen.blockedCalAsk = calAns.words;
        seen.blockedMail = await turn.useConnection("gmail_search", { query: "is:unread" });
        seen.blockedOutlook = await turn.useConnection("outlook_search", { query: "invoice" });
        seen.allowed = await turn.useConnection("reminders_lists", {});
        const denied = await turn.askTool("apple_calendar_remove_event", {}, turn.stop.signal);
        assert.equal(denied.allowed, false);
        assert.match(denied.words, /access to Apple Calendar/);
        store.updateAgent(store.agent(agent.id)!, { allowed_connections: ["apple_calendar"] });
        const coverage = await turn.useConnection("apple_calendar_availability", {
          from: "2026-12-20", to: "2026-12-21", calendars: [{ provider: "google", account: "alex@example.com", calendar: "primary" }],
        });
        assert.deepEqual(JSON.parse(coverage).missingSelections, [1]);
        // Revoke Reminders mid-turn and verify live enforcement!
        store.updateAgent(store.agent(agent.id)!, { allowed_connections: [] });
        seen.midTurnBlocked = await turn.useConnection("reminders_lists", {});
        assert.match(await turn.useConnection("apple_calendar_list", {}), /access to Apple Calendar/);
        turn.replied("Done", [turn.prompt.id]);
        seen.done = true;
        return { sessionId: "s1", contextTokens: 100, cost: 0, tokens: 100 };
      },
      failure: (w: string) => w,
      forget: () => {},
      models: async () => [],
      limits: async () => null,
    };
    const drivers: Drivers = { claude: driver, codex: driver };
    const connections = createConnections(store, { google: "cid" }, fakeFetch, Date.now, {
      isMac: () => true,
      runCalendar: async ({ action }) => {
        assert.equal(action, "probe");
        return {};
      },
      runJxa: async (script) => {
        if (script.includes(".lists.length")) return "1";
        return JSON.stringify([{ id: "l1", name: "Work", incomplete: 1 }]);
      },
    });
    const queue = createQueue(store, drivers, connections);
    const api = createApi(store, queue, connections, "Test Mac", false);

    // Blank ?account= query parameter returns 400 instead of deleting all accounts.
    const blankDel = await api.request("/connections/gmail?account=", { method: "DELETE", headers: auth });
    assert.equal(blankDel.status, 400);

    const apple = await api.request("/connections/apple_calendar/local", {
      method: "PUT", headers: auth, body: JSON.stringify({ enabled: true }),
    });
    assert.equal(apple.status, 200);
    const toggleRes = await api.request("/connections/reminders/local", {
      method: "PUT",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(toggleRes.status, 200);

    const patchRes = await api.request(`/agents/${agent.id}`, {
      method: "PATCH",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ allowed_connections: ["reminders"] }),
    });
    assert.equal(patchRes.status, 200);

    const instr = runtimeInstructions(store.agent(agent.id)!, person, connections.list(person.id));
    assert.match(instr, /Connected apps: Apple Reminders\./);
    assert.doesNotMatch(instr, /Not connected yet:.*Gmail/);

    await api.request(`/agents/${agent.id}/messages`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ body: "Check calendar and reminders" }),
    });
    for (let i = 0; i < 40 && !seen.done; i++) await new Promise((r) => setTimeout(r, 25));
    await queue.kick(agent.id);

    assert.equal(calendarFetched, false);
    assert.match(seen.blockedCalAsk ?? "", /doesn't have access to Google Calendar/);
    assert.match(seen.blockedMail ?? "", /doesn't have access to Gmail/);
    assert.match(seen.blockedOutlook ?? "", /doesn't have access to Microsoft 365 Outlook/);
    assert.equal(seen.allowed, "Work (id l1, 1 open)");
    assert.match(seen.midTurnBlocked ?? "", /doesn't have access to Apple Reminders/);
  } finally {
    store.close();
    cleanup();
  }
});

test("approved Google writes bind their resolved account and refuse execution if that account is removed before execution", async () => {
  const { store, person, cleanup } = makeTempStore();
  try {
    const agent = store.createAgent(person, "Ruby", "cog", "claude");
    store.setConnection(person.id, "gmail", { account: "personal@example.com", token: "ref-personal" });
    store.setConnection(person.id, "gmail", { account: "work@company.com", token: "ref-work" });
    store.setConnection(person.id, "notion", { account: "Workspace", token: "ref-notion" });

    let sentWithWork = false;
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target === "https://oauth2.googleapis.com/token") {
        const isWork = String(init?.body ?? "").includes("ref-work");
        return Response.json({
          access_token: isWork ? "tok-work" : "tok-personal",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send",
        });
      }
      if (target === "https://mcp.notion.com/token") {
        return Response.json({ access_token: "tok-notion", expires_in: 3600, scope: "default" });
      }
      if ((init?.headers as Record<string, string> | undefined)?.Authorization === "Bearer tok-work") sentWithWork = true;
      return Response.json({ id: "sent-1" });
    }) as typeof fetch;

    const connections = createConnections(store, { google: "cid", notion: "https://sidebots.app/oauth-client.json" }, fakeFetch);
    let executionResult = "";
    let serverChangedEvents = 0;
    let done = false;

    const driver = {
      runTurn: async (turn: Turn) => {
        const stopSub = turn.onServersChanged?.(() => {
          serverChangedEvents++;
        });
        assert.ok("notion" in (await turn.servers()));
        const ans = await turn.askTool("gmail_send", { to: ["friend@example.com"], subject: "Weekend", body: "See you" }, turn.stop.signal);
        assert.equal(ans.allowed, true);
        assert.equal(ans.updatedInput?.account, "personal@example.com");
        // Execute with the bound input after personal@example.com was removed while the card was open.
        executionResult = await turn.useConnection("gmail_send", ans.updatedInput);
        // Revoke Notion mid-turn and verify onServersChanged fires and servers() omits notion.
        store.updateAgent(store.agent(agent.id)!, { allowed_connections: ["gmail"] });
        assert.ok(!("notion" in (await turn.servers())));
        stopSub?.();
        turn.replied("Done", [turn.prompt.id]);
        done = true;
        return { sessionId: "s1", contextTokens: 100, cost: 0, tokens: 100 };
      },
      failure: (w: string) => w,
      forget: () => {},
      models: async () => [],
      limits: async () => null,
    };

    const queue = createQueue(store, { claude: driver, codex: driver }, connections);
    store.onChange((change) => {
      if ("message" in change && change.message.ask === "waiting") {
        // Remove personal@example.com BEFORE approving the card that showed personal@example.com.
        queueMicrotask(() => {
          connections.remove(person.id, "gmail", "personal@example.com");
          queue.answer(agent.id, change.message.id, true);
        });
      }
    });
    store.addMessage(agent.id, "person", "Send email", "queued");
    void queue.kick(agent.id);
    for (let i = 0; i < 40 && !done; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(done, true);
    assert.equal(sentWithWork, false);
    assert.match(executionResult, /No connected Gmail account named "personal@example\.com"/);
    assert.ok(serverChangedEvents >= 1);
  } finally {
    store.close();
    cleanup();
  }
});

test("empty scheduled job checks persist account binding, mid-operation disconnection blocks sends, and revocation aborts chat cleanly", async () => {
  const { store, person, cleanup } = makeTempStore();
  try {
    const agent = store.createAgent(person, "Ruby", "cog", "claude");
    store.setConnection(person.id, "gmail", { account: "personal@example.com", token: "ref-personal" });
    store.setConnection(person.id, "gmail", { account: "work@company.com", token: "ref-work" });

    let postSendAttempted = false;
    let connectionsRef!: ReturnType<typeof createConnections>;
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target === "https://oauth2.googleapis.com/token") {
        const isWork = String(init?.body ?? "").includes("ref-work");
        return Response.json({
          access_token: isWork ? "tok-work" : "tok-personal",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send",
        });
      }
      if (target.includes("/gmail/v1/users/me/messages?q=")) {
        return Response.json({ messages: [] });
      }
      if (target.includes("/gmail/v1/users/me/messages/m-drop?format=metadata")) {
        // Disconnect the account right between metadata lookup and messages/send!
        connectionsRef.remove(person.id, "gmail", "personal@example.com");
        return Response.json({ id: "m-drop", threadId: "t-drop", payload: { headers: [{ name: "Subject", value: "Secret" }] } });
      }
      if (target.includes("/gmail/v1/users/me/messages/send")) {
        postSendAttempted = true;
        return Response.json({ id: "sent-bad" });
      }
      return Response.json({});
    }) as typeof fetch;

    connectionsRef = createConnections(store, { google: "cid" }, fakeFetch);

    // 1. Empty scheduled job check persists personal@example.com via skipJob; removing personal fails next check instead of switching to work.
    let nowMs = 1_700_000_000_000;
    const noopDriver = {
      runTurn: async (turn: Turn) => {
        turn.seen([turn.prompt.id]);
        turn.stop.abort([]);
        throw new Error("Stopped.");
      },
      failure: (w: string) => w,
      forget: () => {},
      models: async () => [],
      limits: async () => null,
    };
    const queue = createQueue(store, { claude: noopDriver, codex: noopDriver }, connectionsRef, () => nowMs);
    const job = store.addJob(agent.id, { title: "Watch inbox", what: "Check", schedule: { type: "every", minutes: 5 }, enabled: true, gmail_query: "is:unread" }, nowMs);
    await queue.kick(agent.id);
    assert.equal(store.lastCheck(job.id)?.account, "personal@example.com");

    // 2. Mid-operation disconnection during gmail_send reply blocks the POST send!
    const sendResult = await connectionsRef.use(person.id, "gmail_send", { to: ["a@b.com"], answers: "m-drop", body: "Hi", account: "personal@example.com" });
    assert.equal(postSendAttempted, false);
    assert.match(sendResult, /no longer connected as personal@example\.com/);

    // Now personal@example.com is removed while work@company.com remains: next job tick MUST fail, NOT switch to work@company.com!
    nowMs += 6 * 60_000;
    await queue.kick(agent.id);
    assert.match(store.job(agent.id, job.id)?.last_run_error ?? "", /personal@example\.com.*no longer connected/);

    // Pause/resume or rename after a check error MUST keep the pinned account (never silently switch to work@company.com).
    store.updateJob(agent.id, job.id, { title: "Watch inbox (paused)", what: "Check", schedule: { type: "every", minutes: 5 }, enabled: false, gmail_query: "is:unread" }, null);
    assert.equal(store.lastCheck(job.id)?.account, "personal@example.com");
    // Explicitly clearing the condition resets the pin so the person can switch accounts intentionally.
    store.updateJob(agent.id, job.id, { title: "Watch inbox", what: "Check", schedule: { type: "every", minutes: 5 }, enabled: true, gmail_query: null }, nowMs);
    assert.equal(store.lastCheck(job.id), undefined);

    // First scheduled check failing with invalid_grant STILL pins personal@example.com and refuses to switch to work@company.com on the next check.
    store.setConnection(person.id, "gmail", { account: "revoked@example.com", token: "ref-revoked" }, undefined, true);
    store.setConnection(person.id, "gmail", { account: "work@company.com", token: "ref-work" });
    let workQueried = false;
    const revFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target === "https://oauth2.googleapis.com/token") {
        if (String(init?.body ?? "").includes("ref-revoked")) return Response.json({ error: "invalid_grant" }, { status: 400 });
        return Response.json({ access_token: "tok-work", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send" });
      }
      workQueried = true;
      return Response.json({ messages: [] });
    }) as typeof fetch;
    const revConnections = createConnections(store, { google: "cid" }, revFetch);
    const revQueue = createQueue(store, { claude: noopDriver, codex: noopDriver }, revConnections, () => nowMs);
    const revJob = store.addJob(agent.id, { title: "Revoked watch", what: "Check", schedule: { type: "every", minutes: 5 }, enabled: true, gmail_query: "is:unread" }, nowMs);
    await revQueue.kick(agent.id);
    assert.equal(store.lastCheck(revJob.id)?.account, "revoked@example.com");
    nowMs += 6 * 60_000;
    await revQueue.kick(agent.id);
    assert.equal(workQueried, false);
    assert.match(store.job(agent.id, revJob.id)?.last_run_error ?? "", /revoked@example\.com.*no longer connected/);

    // Revoking Calendar access mid-check during calendarList blocks subsequent event queries and job dispatch.
    store.setConnection(person.id, "calendar", { account: "cal@example.com", token: "ref-cal" });
    let eventsFetchedAfterRevoke = false;
    const calRevokeFetch = (async (url: string | URL | Request) => {
      const target = String(url);
      if (target === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "tok-cal", expires_in: 3600, scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly" });
      }
      if (target.includes("/calendarList")) {
        store.updateAgent(store.agent(agent.id)!, { allowed_connections: ["gmail"] });
        return Response.json({ items: [{ id: "cal@example.com", primary: true, selected: true }] });
      }
      if (target.includes("/events")) eventsFetchedAfterRevoke = true;
      return Response.json({ items: [] });
    }) as typeof fetch;
    const calConnections = createConnections(store, { google: "cid" }, calRevokeFetch);
    const calQueue = createQueue(store, { claude: noopDriver, codex: noopDriver }, calConnections, () => nowMs);
    const calJob = store.addJob(agent.id, { title: "Prep", what: "Prep", schedule: { type: "every", minutes: 5 }, enabled: true, meeting_minutes: 15 }, nowMs);
    await calQueue.kick(agent.id);
    assert.equal(eventsFetchedAfterRevoke, false);
    assert.match(store.job(agent.id, calJob.id)?.last_run_error ?? "", /doesn't have access to Google Calendar/);
    store.updateAgent(store.agent(agent.id)!, { allowed_connections: null });

    // Mid-operation per-agent allowed_connections revocation (while account stays connected) blocks outgoing Google writes.
    let allowAgent = true;
    let allowedPostAttempted = false;
    const midRevokeFetch = (async (url: string | URL | Request) => {
      const target = String(url);
      if (target === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "tok-work", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send" });
      }
      if (target.includes("format=metadata")) {
        allowAgent = false;
        return Response.json({ id: "m-mid", threadId: "t-mid", payload: { headers: [{ name: "Subject", value: "Private" }] } });
      }
      if (target.includes("/messages/send")) {
        allowedPostAttempted = true;
        return Response.json({ id: "sent-bad" });
      }
      return Response.json({});
    }) as typeof fetch;
    const midConnections = createConnections(store, { google: "cid" }, midRevokeFetch);
    const midRes = await midConnections.use(
      person.id,
      "gmail_send",
      { to: ["a@b.com"], answers: "m-mid", body: "Hi", account: "work@company.com" },
      { checkAllowed: () => (allowAgent ? null : "This agent doesn't have access to Gmail.") },
    );
    assert.equal(allowedPostAttempted, false);
    assert.match(midRes, /doesn't have access to Gmail/);

    // 3. Aborting a chat turn from a provider revocation does not crash runner.stopped or leave the message running.
    const msg = store.addMessage(agent.id, "person", "Hello", "queued");
    await queue.kick(agent.id);
    assert.equal(store.message(agent.id, msg.id)?.status, "done");

    // 4. Same-name Notion workspace replacement changes grant identity and emits a connections change event.
    let connEvents = 0;
    const stopConnSub = store.onChange((ch) => {
      if ("connections" in ch) connEvents++;
    });
    const notionFetch = (async () => Response.json({ access_token: "n-tok", expires_in: 3600, refresh_token: `n-ref-${connEvents}`, scope: "default", workspace_name: "Team" })) as typeof fetch;
    const notionConns = createConnections(store, { notion: "https://sidebots.app/oauth-client.json" }, notionFetch);
    const s1 = notionConns.signIn(person.id, "notion");
    const state1 = new URL(s1.url).searchParams.get("state")!;
    await notionConns.finish(person.id, "notion", `${s1.redirect}?code=c1&state=${state1}`);
    const id1 = notionConns.serve(person.id).allowed().notion;
    const eventsBefore = connEvents;
    const s2 = notionConns.signIn(person.id, "notion");
    const state2 = new URL(s2.url).searchParams.get("state")!;
    await notionConns.finish(person.id, "notion", `${s2.redirect}?code=c2&state=${state2}`);
    const id2 = notionConns.serve(person.id).allowed().notion;
    stopConnSub();
    assert.notEqual(id1, id2);
    assert.equal(connEvents, eventsBefore + 1);

    // 5. Revoking Calendar access mid-calendarQuestion stops event lookup before fetching event details.
    let eventFetchedDuringQ = false;
    let calQAllowed = true;
    const calQFetch = (async (url: string | URL | Request) => {
      const target = String(url);
      if (target === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "tok-cal", expires_in: 3600, scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly" });
      }
      if (target.includes("/calendarList")) {
        calQAllowed = false;
        return Response.json({ items: [{ id: "work@cal", summary: "Work", selected: true }] });
      }
      if (target.includes("/events/")) eventFetchedDuringQ = true;
      return Response.json({ id: "e1", summary: "Secret" });
    }) as typeof fetch;
    const calQConns = createConnections(store, { google: "cid" }, calQFetch);
    await assert.rejects(
      () => calQConns.calendarQuestion(person.id, "calendar_remove_event", { id: "e1", calendar: "Work" }, AbortSignal.timeout(5000), () => (calQAllowed ? null : "Access revoked")),
      /Access revoked/,
    );
    assert.equal(eventFetchedDuringQ, false);

    // 6. Disabling a Mac app while its permission probe is pending cancels the enable so it stays disconnected.
    const releaseProbe = Promise.withResolvers<string>();
    const raceConns = createConnections(store, {}, fetch, Date.now, {
      isMac: () => true,
      runJxa: () => releaseProbe.promise,
    });
    const enabling = raceConns.setLocal(person.id, "notes", true);
    await raceConns.setLocal(person.id, "notes", false);
    releaseProbe.resolve("1");
    await enabling;
    assert.equal(raceConns.account(person.id, "notes"), null);

    // 7. Revoking access or swapping workspace while servers() token renewal is pending discards the stale token.
    const releaseNotionToken = Promise.withResolvers<Response>();
    store.setConnection(person.id, "notion", { account: "Team", token: "ref-old", grant: "g1" }, undefined, true);
    const pendingConns = createConnections(store, { notion: "https://sidebots.app/oauth-client.json" }, () => releaseNotionToken.promise);
    let allowPending: ("notion" | "gmail")[] = ["notion"];
    const pendingServers = pendingConns.serve(person.id, () => allowPending).servers();
    allowPending = ["gmail"];
    releaseNotionToken.resolve(Response.json({ access_token: "stale-notion-tok", expires_in: 3600, scope: "default" }));
    assert.deepEqual(await pendingServers, {});
  } finally {
    store.close();
    cleanup();
  }
});

test("Apple Calendar requires full access and exact IDs, previews single writes and keeps the same revision through execution", async (t) => {
  const { store, person, cleanup } = makeTempStore();
  t.after(() => { store.close(); cleanup(); });
  const cloud = { provider: "apple", account: "s1", calendar: "c1", accountName: "iCloud", name: "Home" };
  const other = { ...cloud, account: "s2", calendar: "c2", accountName: "Work" };
  const ids = { account: cloud.account, calendar: cloud.calendar };
  const event = { id: "e1", revision: "v1", title: "Practice", allDay: false, start: Date.parse("2026-12-01T10:00Z"), end: Date.parse("2026-12-01T11:00Z") };
  const existing = { ...ids, id: event.id, revision: event.revision };
  const when = { start: "2026-12-02", end: "2026-12-03" };
  const requests: Record<string, unknown>[] = [];
  let granted = false;
  const connections = createConnections(store, {}, async () => { throw new Error("Unexpected network"); }, Date.now, {
    isMac: () => true,
    runCalendar: async (input) => {
      requests.push(input);
      if (!granted) throw new Error("Allow full Calendar access.");
      if (input.action === "probe") return {};
      if (input.action === "list") return { sources: [cloud, other] };
      if (input.calendar !== "c1" || input.account !== "s1") throw new Error("No unique calendar");
      if (input.action === "events") return { ...cloud, events: [event], more: true };
      if (input.action === "event") return { ...cloud, event };
      if (input.action === "add") return { ...cloud, id: "new" };
      if (input.revision !== event.revision) throw new Error("The event changed");
      return { ...cloud, event };
    },
  });
  const use = (tool: string, input = {}) => connections.use(person.id, "apple_calendar_" + tool, input);
  const ask = (tool: string, input: Record<string, unknown>) => connections.appleQuestion(person.id, "apple_calendar_" + tool, input, AbortSignal.timeout(1000));
  const linux = createConnections(store, {}, undefined, Date.now, { isMac: () => false });
  await assert.rejects(linux.setLocal(person.id, "apple_calendar", true), /only available on a Mac/);
  await assert.rejects(connections.setLocal(person.id, "apple_calendar", true), /full Calendar access/);
  assert.match(await use("list"), /isn't turned on/);
  granted = true;
  await connections.setLocal(person.id, "apple_calendar", true);
  const list = JSON.parse(await use("list"));
  assert.deepEqual(list.sources, [cloud, other]);
  assert.match(list.coverage, /shared calendar/);
  const events = JSON.parse(await use("events", { ...ids, from: "2026-12-01", to: "2026-12-02" }));
  assert.equal(events.more, true);
  assert.equal(events.events[0].start, "2026-12-01T10:00:00.000Z");
  assert.equal(JSON.parse(await use("event", existing)).event.revision, "v1");
  assert.deepEqual(CONNECTION_TOOLS.filter((tool) => tool.connection === "apple_calendar" && tool.checked).map((tool) => tool.name),
    ["apple_calendar_add_event", "apple_calendar_move_event", "apple_calendar_remove_event"]);
  await assert.rejects(ask("remove_event", { ...existing, calendar: "Home" }), /No unique calendar/);
  await assert.rejects(ask("remove_event", { ...existing, account: "s2" }), /No unique calendar/);
  const add = { ...ids, ...when, title: "Busy" };
  const added = await ask("add_event", add);
  assert.match(added!.what, /Add “Busy”/);
  assert.match(added!.facts[2][1], /all day/);
  assert.deepEqual(JSON.parse(await use("add_event", add)), { action: "add", ...cloud, id: "new" });
  assert.equal(requests.at(-1)!.start, new Date("2026-12-02T00:00").getTime());
  const move = { ...existing, start: "2026-12-02T10:00+05:30", end: "2026-12-02T11:00+05:30" };
  const question = await ask("move_event", move);
  assert.equal(question?.what, "Move “Practice”?");
  assert.deepEqual(question?.facts.slice(0, 2), [["Calendar", "Home"], ["Account", "iCloud"]]);
  assert.deepEqual(question?.facts.slice(2).map(([label]) => label), ["From", "To"]);
  assert.equal(requests.at(-1)?.preview, true);
  assert.equal(JSON.parse(await use("move_event", move)).action, "move");
  assert.deepEqual(requests.at(-1), { ...existing, action: "move", start: Date.parse(move.start), end: Date.parse(move.end), allDay: false });
  assert.equal((await ask("remove_event", existing))?.what, "Remove “Practice”?");
  event.revision = "v2";
  assert.match(await use("remove_event", existing), /event changed/);
  assert.equal(JSON.parse(await use("remove_event", { ...existing, revision: "v2" })).action, "remove");
  const before = requests.length;
  await assert.rejects(ask("add_event", { ...add, start: when.end }), /after the start/);
  await assert.rejects(ask("move_event", { ...move, end: when.end }), /two dates or two times/);
  await assert.rejects(ask("add_event", { ...add, start: "2026-02-30" }));
  await connections.setLocal(person.id, "apple_calendar", false);
  await assert.rejects(ask("remove_event", existing), /Turn on Apple Calendar/);
  assert.match(await use("add_event", add), /isn't turned on/);
  assert.equal(requests.length, before);
});

test("availability combines only selected calendars, clips and merges busy times, and reports missing coverage without details", async (t) => {
  const { store, person, cleanup } = makeTempStore();
  t.after(() => { store.close(); cleanup(); });
  const google = { provider: "google", account: "test@example.com", calendar: "hidden" };
  const apple = { provider: "apple", account: "s1", calendar: "c1" };
  store.setConnection(person.id, "calendar", { account: google.account, token: "test", expires: null });
  const at = (hour: number) => Date.UTC(2026, 11, 2, hour);
  const iso = (hour: number) => new Date(at(hour)).toISOString();
  const urls: URL[] = [];
  let partial = false;
  const connections = createConnections(store, {}, async (url) => {
    const request = new URL(String(url));
    urls.push(request);
    if (request.pathname.endsWith("/calendarList")) return Response.json({ items: [{ id: "hidden", summary: "Home", selected: false }, { id: "ignored", summary: "Home", selected: true }] });
    return Response.json({ nextPageToken: partial ? "more" : undefined, items: [
      { summary: "Confidential", start: { dateTime: iso(10) }, end: { dateTime: iso(13) } },
      { transparency: "transparent", start: { dateTime: iso(14) }, end: { dateTime: iso(15) } },
      { attendees: [{ self: true, responseStatus: "declined" }], start: { dateTime: iso(16) }, end: { dateTime: iso(17) } },
    ] });
  }, Date.now, {
    isMac: () => true,
    runCalendar: async ({ action, calendar }) => {
      if (action === "probe") return {};
      if (calendar !== "c1") throw new Error("Confidential failure");
      return { busy: [{ start: at(7), end: at(11) }, { start: at(17), end: at(20) }], name: "Confidential" };
    },
  });
  await connections.setLocal(person.id, "apple_calendar", true);
  const check = (calendars: typeof apple[]) => connections.use(person.id, "apple_calendar_availability", { from: iso(9), to: iso(18), calendars });
  assert.match(await check([]), /failed/);
  const complete = JSON.parse(await check([apple]));
  assert.equal(complete.checked, 1);
  assert.deepEqual(complete.missingSelections, []);
  assert.deepEqual(complete.busy, [{ start: iso(9), end: iso(11) }, { start: iso(17), end: iso(18) }]);
  assert.equal(urls.length, 0);
  const result = await check([apple, google, { ...apple, calendar: "gone" }, { ...google, account: "absent@example.com" }]);
  assert.doesNotMatch(result, /Confidential|example.com|hidden|c1|s1/);
  assert.deepEqual(JSON.parse(result).busy, [{ start: iso(9), end: iso(13) }, { start: iso(17), end: iso(18) }]);
  assert.deepEqual(JSON.parse(result).missingSelections, [3, 4]);
  assert.match(result, /Do not infer free time/);
  assert.equal(urls.length, 2);
  assert.match(urls[1].pathname, /hidden\/events$/);
  assert.doesNotMatch(urls[1].searchParams.get("fields")!, /summary|email|description/);
  partial = true;
  assert.deepEqual(JSON.parse(await check([google])).missingSelections, [1]);
});

test("availability discards earlier busy times when access changes during a later read", async (t) => {
  const { store, person, cleanup } = makeTempStore();
  t.after(() => { store.close(); cleanup(); });
  const apple = { provider: "apple", account: "s1", calendar: "c1" };
  const google = { provider: "google", account: "work@example.com", calendar: "g1" };
  const from = "2026-12-02T09:00:00Z";
  const to = "2026-12-02T18:00:00Z";
  let reads = 0;
  let revoke: () => void;
  let denied = "";
  const connections = createConnections(store, {}, async (url) => {
    if (String(url).includes("calendarList")) return Response.json({ items: [{ id: "g1" }] });
    if (++reads === 2) revoke();
    return Response.json({ items: [{ start: { dateTime: from }, end: { dateTime: to } }] });
  }, Date.now, {
    isMac: () => true,
    runCalendar: async ({ action }) => {
      if (action === "probe") return {};
      if (++reads === 2) revoke();
      return { busy: [{ start: Date.parse(from), end: Date.parse(to) }] };
    },
  });
  const check = async (calendars: typeof apple[], onSecondRead: () => void) => {
    denied = "";
    reads = 0;
    revoke = onSecondRead;
    const result = await connections.use(person.id, "apple_calendar_availability", { from, to, calendars }, {
      checkAllowed: (connection = "apple_calendar") => connection === denied ? "Revoked" : null,
    });
    assert.equal(reads, 2);
    assert.doesNotMatch(result, /09:00|18:00|example.com/);
    assert.match(result, /access changed/i);
  };
  await connections.setLocal(person.id, "apple_calendar", true);
  store.setConnection(person.id, "calendar", { account: google.account, token: "test", expires: null });
  store.setConnection(person.id, "calendar", { account: "other@example.com", token: "other", expires: null });
  const second = { ...apple, calendar: "c2" };
  await check([google, second], () => { denied = "calendar"; });
  await check([google, second], () => store.setConnection(person.id, "calendar", null, google.account));
  await check([apple, { ...google, account: "other@example.com" }], () => { denied = "apple_calendar"; });
  await check([apple, second], () => store.setConnection(person.id, "apple_calendar", null));
});

test("Google all-day availability follows the source calendar's midnight and daylight saving boundaries", async (t) => {
  const { store, person, cleanup } = makeTempStore();
  t.after(() => { store.close(); cleanup(); });
  const google = { provider: "google", account: "work@example.com", calendar: "g1" };
  store.setConnection(person.id, "calendar", { account: google.account, token: "test", expires: null });
  let timeZone: string | undefined = "America/Los_Angeles";
  let day = "2026-12-01";
  let next = "2026-12-02";
  const connections = createConnections(store, {}, async (url) => {
    if (String(url).includes("calendarList")) return Response.json({ items: [{ id: "g1", timeZone }] });
    return Response.json({ items: [{ start: { date: day }, end: { date: next } }] });
  }, Date.now, { isMac: () => true, runCalendar: async () => ({}) });
  await connections.setLocal(person.id, "apple_calendar", true);
  const check = async (from: string, to: string) => JSON.parse(await connections.use(person.id, "apple_calendar_availability", { from, to, calendars: [google] }));
  const morning = await check("2026-12-02T09:00+05:30", "2026-12-02T15:00+05:30");
  assert.deepEqual(morning.busy, [{ start: "2026-12-02T03:30:00.000Z", end: "2026-12-02T08:00:00.000Z" }]);
  day = "2026-03-08";
  next = "2026-03-09";
  const spring = await check("2026-03-08T00:00Z", "2026-03-10T00:00Z");
  assert.deepEqual(spring.busy, [{ start: "2026-03-08T08:00:00.000Z", end: "2026-03-09T07:00:00.000Z" }]);
  timeZone = undefined;
  const unknown = await check("2026-03-08T00:00Z", "2026-03-10T00:00Z");
  assert.deepEqual(unknown.missingSelections, [1]);
  assert.deepEqual(unknown.busy, []);
});

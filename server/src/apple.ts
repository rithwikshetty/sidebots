import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { CALENDAR_TOOLS, type CalendarRunner, type GoogleBusy } from "./apple-calendar.ts";
import { CONNECTIONS, type Question } from "./contract.ts";

const execFileAsync = promisify(execFile);
const JXA_TIMEOUT_MS = 30_000;
const JXA_MAX_BUFFER = 8 * 1024 * 1024;
const TEXT_LIMIT = 40_000;

type AutomationConnection = "reminders" | "notes" | "contacts";
export type LocalConnection = AutomationConnection | "apple_calendar";
export type JxaRunner = (script: string, args: string[], signal?: AbortSignal) => Promise<string>;

export type AppleTool<Input extends z.ZodRawShape = z.ZodRawShape> = {
  connection: LocalConnection;
  name: string;
  description: string;
  checked?: "acts";
  input: Input;
  run(input: z.infer<z.ZodObject<Input>>, local: { runJxa: JxaRunner; runCalendar: CalendarRunner; googleBusy: GoogleBusy }, signal?: AbortSignal): Promise<string>;
};

const define = <Input extends z.ZodRawShape>(tool: AppleTool<Input>): AppleTool => tool as AppleTool;

export const isMac = () => process.platform === "darwin";

export async function runOsascript(script: string, args: string[], signal?: AbortSignal): Promise<string> {
  const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(JXA_TIMEOUT_MS)]) : AbortSignal.timeout(JXA_TIMEOUT_MS);
  try {
    const { stdout } = await execFileAsync("osascript", ["-l", "JavaScript", "-e", script, "--", ...args], {
      maxBuffer: JXA_MAX_BUFFER,
      signal: combined,
    });
    return stdout.trim();
  } catch (error) {
    const detail = error instanceof Error && "stderr" in error && typeof error.stderr === "string" && error.stderr.trim()
      ? error.stderr.trim()
      : error instanceof Error ? error.message : String(error);
    if (/not authorized|not permitted|-1743|assistive|permission/i.test(detail)) {
      throw new Error("macOS denied Automation permission. Allow Sidebots under System Settings → Privacy & Security → Automation (and Reminders/Contacts).");
    }
    throw new Error(detail);
  }
}

const NEIGHBORS = `
ObjC.import("NaturalLanguage");
function run() {
  var model = $.NLEmbedding.wordEmbeddingForLanguage("en");
  var word = $.NSProcessInfo.processInfo.environment.objectForKey("SIDEBOTS_QUERY");
  return JSON.stringify(ObjC.deepUnwrap(model.neighborsForStringMaximumCountDistanceType(word, 4, 0)));
}`;

const related = new Map<string, string[]>();

export async function relatedWords(text: string, signal?: AbortSignal): Promise<string[]> {
  if (!isMac() || !/^[a-z]{4,40}$/i.test(text)) return [];
  const query = text.toLowerCase();
  const known = related.get(query);
  if (known) return known;
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", NEIGHBORS], {
      env: { SIDEBOTS_QUERY: query },
      timeout: 1500,
      signal,
    });
    const words = z.array(z.string()).parse(JSON.parse(stdout));
    if (related.size >= 100) related.delete(related.keys().next().value!);
    related.set(query, words);
    return words;
  } catch {
    return [];
  }
}

const PDF_EXTRACT_SCRIPT = `
ObjC.import("Foundation");
ObjC.import("PDFKit");
function run(argv) {
  var path = argv[0];
  var from = Math.max(0, Math.floor(Number(argv[1]) || 0));
  var maxChars = Math.max(1, Math.floor(Number(argv[2]) || 40000));
  var url = $.NSURL.fileURLWithPath(path);
  var doc = $.PDFDocument.alloc.initWithURL(url);
  if (!doc || doc.isNil()) return JSON.stringify({ error: "unreadable" });
  var pages = Number(doc.pageCount);
  var out = "";
  var pos = 0;
  var hasMore = false;
  for (var i = 0; i < pages; i++) {
    var page = doc.pageAtIndex(i);
    if (!page || page.isNil()) continue;
    var text = (ObjC.unwrap(page.string) || "").trim();
    if (!text) continue;
    var prefix = pos > 0 ? "\\n\\n" : "";
    var block = prefix + (pages > 1 ? "[Page " + (i + 1) + "]\\n" : "") + text;
    var end = pos + block.length;
    if (end > from && out.length < maxChars) {
      var startInBlock = Math.max(0, from - pos);
      var need = maxChars - out.length;
      out += block.slice(startInBlock, startInBlock + need);
    }
    if (end > from + maxChars) {
      hasMore = true;
      break;
    }
    pos = end;
  }
  return JSON.stringify({ pages: pages, text: out, hasMore: hasMore, nextFrom: from + out.length });
}
`;

export async function extractPdfText(
  bytes: Uint8Array,
  from = 0,
  signal?: AbortSignal,
  runner: JxaRunner = runOsascript,
  onMac: () => boolean = isMac,
): Promise<{ text: string; pages: number; hasMore: boolean; nextFrom: number } | null> {
  if (!onMac()) return null;
  const dir = mkdtempSync(join(tmpdir(), "sidebots-pdf-"));
  const file = join(dir, "document.pdf");
  try {
    writeFileSync(file, bytes, { mode: 0o600 });
    const raw = await runner(PDF_EXTRACT_SCRIPT, [file, String(Math.max(0, Math.trunc(from))), String(TEXT_LIMIT)], signal);
    const parsed = JSON.parse(raw) as { text?: string; pages?: number; hasMore?: boolean; nextFrom?: number; error?: string };
    if (parsed.error) return null;
    const text = parsed.text ?? "";
    return { text, pages: parsed.pages ?? 0, hasMore: Boolean(parsed.hasMore), nextFrom: parsed.nextFrom ?? from + text.length };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PROBE_SCRIPTS: Record<AutomationConnection, string> = {
  reminders: 'function run() { return String(Application("Reminders").lists.length); }',
  notes: 'function run() { return String(Application("Notes").folders.length); }',
  contacts: 'function run() { return String(Application("Contacts").people.length); }',
};

/** Lightweight read-only probe triggered when enabling a local Mac app so macOS prompts for Automation permission right away and surfaces denial before saving. */
export async function probeLocalAccess(connection: AutomationConnection, runner: JxaRunner = runOsascript, onMac: () => boolean = isMac): Promise<void> {
  if (!onMac()) throw new Error(`${CONNECTIONS[connection].name} is only available on a Mac.`);
  await runner(PROBE_SCRIPTS[connection], []);
}

const REMINDERS_LISTS_SCRIPT = `
function allLists(app) {
  var out = [];
  try {
    var accounts = app.accounts();
    for (var a = 0; a < accounts.length; a++) {
      var accName = String(accounts[a].name() || "");
      var lists = accounts[a].lists();
      var ids = accounts[a].lists.id();
      var names = accounts[a].lists.name();
      for (var i = 0; i < lists.length; i++) {
        out.push({ ref: lists[i], id: String(ids[i]), name: String(names[i]), account: accName });
      }
    }
  } catch (e) {}
  if (!out.length) {
    var lists = app.lists();
    var ids = app.lists.id();
    var names = app.lists.name();
    for (var i = 0; i < lists.length; i++) {
      out.push({ ref: lists[i], id: String(ids[i]), name: String(names[i]), account: "" });
    }
  }
  return out;
}
function run() {
  var app = Application("Reminders");
  var lists = allLists(app);
  var out = [];
  for (var i = 0; i < lists.length; i++) {
    var incomplete = lists[i].ref.reminders.whose({ completed: false }).length;
    out.push({ id: lists[i].id, name: lists[i].name, account: lists[i].account, incomplete: incomplete });
  }
  return JSON.stringify(out);
}
`;

const REMINDERS_LIST_SCRIPT = `
function run(argv) {
  var opts = JSON.parse(argv[0]);
  var app = Application("Reminders");
  var lists = opts.list ? app.lists.whose({ name: opts.list })() : app.lists();
  if (opts.list && lists.length === 0) {
    var all = app.lists.name().map(String);
    return JSON.stringify({ error: "No reminder list called " + opts.list + ". Lists: " + (all.join(", ") || "none") + "." });
  }
  var dueBefore = opts.due_before ? Date.parse(opts.due_before) : NaN;
  var query = opts.search ? opts.search.toLowerCase() : "";
  var limit = Math.min(Math.max(Number(opts.limit) || 30, 1), 100);
  var items = [];
  for (var i = 0; i < lists.length; i++) {
    var l = lists[i];
    var listName = String(l.name());
    var scope = opts.include_completed ? l.reminders : l.reminders.whose({ completed: false });
    var count = scope.length;
    if (!count) continue;
    var ids = scope.id();
    var names = scope.name();
    var bodies = scope.body();
    var dues = scope.dueDate();
    var dones = scope.completed();
    var prios = scope.priority();
    for (var j = 0; j < count; j++) {
      var name = String(names[j] || "");
      var body = String(bodies[j] || "");
      if (query && name.toLowerCase().indexOf(query) === -1 && body.toLowerCase().indexOf(query) === -1) continue;
      var due = dues[j];
      var dueMs = due ? due.getTime() : Infinity;
      if (!isNaN(dueBefore) && (!due || dueMs > dueBefore)) continue;
      items.push({
        id: String(ids[j]),
        list: listName,
        title: name,
        notes: body ? body.slice(0, 300) : "",
        due: due ? due.toISOString() : null,
        dueMs: dueMs,
        completed: Boolean(dones[j]),
        priority: Number(prios[j] || 0),
      });
    }
  }
  items.sort(function (a, b) {
    if (a.dueMs !== b.dueMs) return a.dueMs - b.dueMs;
    return (a.priority || 99) - (b.priority || 99);
  });
  return JSON.stringify({ items: items.slice(0, limit).map(function (it) { delete it.dueMs; return it; }) });
}
`;

const REMINDERS_ADD_SCRIPT = `
function allLists(app) {
  var out = [];
  try {
    var accounts = app.accounts();
    for (var a = 0; a < accounts.length; a++) {
      var accName = String(accounts[a].name() || "");
      var lists = accounts[a].lists();
      var ids = accounts[a].lists.id();
      var names = accounts[a].lists.name();
      for (var i = 0; i < lists.length; i++) {
        out.push({ ref: lists[i], id: String(ids[i]), name: String(names[i]), account: accName });
      }
    }
  } catch (e) {}
  if (!out.length) {
    var lists = app.lists();
    var ids = app.lists.id();
    var names = app.lists.name();
    for (var i = 0; i < lists.length; i++) {
      out.push({ ref: lists[i], id: String(ids[i]), name: String(names[i]), account: "" });
    }
  }
  return out;
}
function run(argv) {
  var opts = JSON.parse(argv[0]);
  var app = Application("Reminders");
  var list = null;
  var listAccount = "";
  if (opts.list) {
    var all = allLists(app);
    var wanted = String(opts.list);
    var accFilter = opts.account ? String(opts.account).toLowerCase() : "";
    var byId = all.filter(function (l) { return l.id === wanted; });
    if (byId.length && accFilter && byId[0].account.toLowerCase() !== accFilter) {
      return JSON.stringify({ error: "Reminder list id " + wanted + " belongs to account \\"" + byId[0].account + "\\", not \\"" + opts.account + "\\"." });
    }
    var matches = byId.length ? byId : all.filter(function (l) {
      if (l.name.toLowerCase() !== wanted.toLowerCase()) return false;
      if (accFilter && l.account.toLowerCase() !== accFilter) return false;
      return true;
    });
    if (matches.length === 0) {
      var labels = all.map(function (l) { return (l.account ? l.account + " / " : "") + l.name + " (id " + l.id + ")"; });
      return JSON.stringify({ error: "No reminder list called " + opts.list + ". Lists: " + (labels.join(", ") || "none") + "." });
    }
    if (matches.length > 1) {
      var dupes = matches.map(function (l) { return (l.account ? l.account + " / " : "") + l.name + " (id " + l.id + ")"; });
      return JSON.stringify({ error: "Multiple reminder lists match \\"" + opts.list + "\\": " + dupes.join(", ") + ". Pass account or the list id." });
    }
    list = matches[0].ref;
    listAccount = matches[0].account;
  } else if (opts.account) {
    var allForAcc = allLists(app).filter(function (l) { return l.account.toLowerCase() === String(opts.account).toLowerCase(); });
    if (!allForAcc.length) {
      return JSON.stringify({ error: "No Reminders account called " + opts.account + "." });
    }
    var defList = null;
    try { defList = app.defaultList(); } catch (e) {}
    var defId = defList ? String(defList.id()) : "";
    var chosen = (defId && allForAcc.filter(function (l) { return l.id === defId; })[0]) || allForAcc[0];
    list = chosen.ref;
    listAccount = chosen.account;
  } else {
    list = app.defaultList();
  }
  var props = { name: opts.title };
  if (opts.notes) props.body = opts.notes;
  if (opts.dueAllDay) {
    var parts = String(opts.dueAllDay).split("-").map(Number);
    props.alldayDueDate = new Date(parts[0], parts[1] - 1, parts[2]);
  } else if (opts.due) {
    props.dueDate = new Date(opts.due);
  }
  if (typeof opts.priority === "number") props.priority = opts.priority;
  var created = app.Reminder(props);
  list.reminders.push(created);
  return JSON.stringify({ id: String(created.id()), list: String(list.name()), account: listAccount, title: String(created.name()) });
}
`;

const REMINDERS_LOOKUP_SCRIPT = `
function run(argv) {
  var opts = JSON.parse(argv[0]);
  var app = Application("Reminders");
  var matches = app.reminders.whose({ id: opts.id })();
  if (!matches.length) return JSON.stringify({ found: false });
  var r = matches[0];
  var listName = "";
  try { listName = String(r.container().name() || ""); } catch (e) {}
  return JSON.stringify({ found: true, id: String(r.id()), title: String(r.name() || ""), list: listName, completed: Boolean(r.completed()) });
}
`;

const REMINDERS_COMPLETE_SCRIPT = `
function run(argv) {
  var opts = JSON.parse(argv[0]);
  var app = Application("Reminders");
  var matches = app.reminders.whose({ id: opts.id })();
  if (!matches.length) return JSON.stringify({ error: "No reminder found with that id." });
  var r = matches[0];
  r.completed = Boolean(opts.completed);
  return JSON.stringify({ id: String(r.id()), title: String(r.name()), completed: Boolean(r.completed()) });
}
`;

const NOTES_SEARCH_SCRIPT = `
function allFolders(app) {
  var out = [];
  try {
    var accounts = app.accounts();
    for (var a = 0; a < accounts.length; a++) {
      var accName = String(accounts[a].name() || "");
      var folders = accounts[a].folders();
      var ids = accounts[a].folders.id();
      var names = accounts[a].folders.name();
      for (var i = 0; i < folders.length; i++) {
        out.push({ ref: folders[i], id: String(ids[i]), name: String(names[i]), account: accName });
      }
    }
  } catch (e) {}
  if (!out.length) {
    var folders = app.folders();
    var ids = app.folders.id();
    var names = app.folders.name();
    for (var i = 0; i < folders.length; i++) {
      out.push({ ref: folders[i], id: String(ids[i]), name: String(names[i]), account: "" });
    }
  }
  return out;
}
function run(argv) {
  var opts = JSON.parse(argv[0]);
  var app = Application("Notes");
  var all = allFolders(app);
  var folders = opts.folder
    ? all.filter(function (f) { return f.id === opts.folder || f.name.toLowerCase() === String(opts.folder).toLowerCase(); })
    : all;
  if (opts.folder && !folders.length) {
    var names = all.map(function (f) { return (f.account ? f.account + " / " : "") + f.name + " (id " + f.id + ")"; });
    return JSON.stringify({ error: "No Notes folder called " + opts.folder + ". Folders: " + (names.join(", ") || "none") + "." });
  }
  var query = opts.query ? opts.query.toLowerCase() : "";
  var limit = Math.min(Math.max(Number(opts.limit) || 15, 1), 50);
  var candidates = [];
  for (var i = 0; i < folders.length; i++) {
    var f = folders[i];
    if (f.name === "Recently Deleted") continue;
    var count = 0;
    try { count = f.ref.notes.length; } catch (e) { continue; }
    if (!count) continue;
    var ids, titles, mods;
    try {
      ids = f.ref.notes.id();
      titles = f.ref.notes.name();
      mods = f.ref.notes.modificationDate();
    } catch (e) {
      continue;
    }
    var bodies = null;
    if (query) {
      try { bodies = f.ref.notes.plaintext(); } catch (e) { bodies = null; }
    }
    for (var j = 0; j < count; j++) {
      var mod = mods[j];
      var title = String(titles[j] || "");
      var body = bodies ? String(bodies[j] || "") : null;
      if (query && title.toLowerCase().indexOf(query) === -1 && body !== null && body.toLowerCase().indexOf(query) === -1) continue;
      candidates.push({
        folderRef: f.ref,
        index: j,
        id: String(ids[j]),
        folder: f.account ? f.account + " / " + f.name : f.name,
        title: title,
        body: body,
        modified: mod ? mod.toISOString() : null,
        modMs: mod ? mod.getTime() : 0,
      });
    }
  }
  candidates.sort(function (a, b) { return b.modMs - a.modMs; });
  var found = [];
  for (var k = 0; k < candidates.length && found.length < limit; k++) {
    var c = candidates[k];
    var titleHit = !query || c.title.toLowerCase().indexOf(query) !== -1;
    var text = c.body;
    if (text === null) {
      try { text = String(c.folderRef.notes[c.index].plaintext() || ""); } catch (e) { text = ""; }
    }
    if (!titleHit && text.toLowerCase().indexOf(query) === -1) continue;
    found.push({
      id: c.id,
      folder: c.folder,
      title: c.title,
      modified: c.modified,
      snippet: text.replace(/\\s+/g, " ").trim().slice(0, 180),
    });
  }
  return JSON.stringify({ items: found });
}
`;

const NOTES_READ_SCRIPT = `
function run(argv) {
  var opts = JSON.parse(argv[0]);
  var app = Application("Notes");
  var matches = app.notes.whose({ id: opts.id })();
  if (!matches.length) return JSON.stringify({ error: "No note found with that id." });
  var n = matches[0];
  var mod = n.modificationDate();
  return JSON.stringify({
    id: String(n.id()),
    title: String(n.name() || ""),
    modified: mod ? mod.toISOString() : null,
    text: String(n.plaintext() || ""),
  });
}
`;

const NOTES_CREATE_SCRIPT = `
function allFolders(app) {
  var out = [];
  try {
    var accounts = app.accounts();
    for (var a = 0; a < accounts.length; a++) {
      var accName = String(accounts[a].name() || "");
      var folders = accounts[a].folders();
      var ids = accounts[a].folders.id();
      var names = accounts[a].folders.name();
      for (var i = 0; i < folders.length; i++) {
        out.push({ ref: folders[i], id: String(ids[i]), name: String(names[i]), account: accName });
      }
    }
  } catch (e) {}
  if (!out.length) {
    var folders = app.folders();
    var ids = app.folders.id();
    var names = app.folders.name();
    for (var i = 0; i < folders.length; i++) {
      out.push({ ref: folders[i], id: String(ids[i]), name: String(names[i]), account: "" });
    }
  }
  return out;
}
function run(argv) {
  var opts = JSON.parse(argv[0]);
  var app = Application("Notes");
  var folder = null;
  var folderAccount = "";
  if (opts.folder) {
    var all = allFolders(app);
    var wanted = String(opts.folder);
    var accFilter = opts.account ? String(opts.account).toLowerCase() : "";
    var byId = all.filter(function (f) { return f.id === wanted; });
    if (byId.length && accFilter && byId[0].account.toLowerCase() !== accFilter) {
      return JSON.stringify({ error: "Notes folder id " + wanted + " belongs to account \\"" + byId[0].account + "\\", not \\"" + opts.account + "\\"." });
    }
    var matches = byId.length ? byId : all.filter(function (f) {
      if (f.name.toLowerCase() !== wanted.toLowerCase()) return false;
      if (accFilter && f.account.toLowerCase() !== accFilter) return false;
      return true;
    });
    if (matches.length === 0) {
      var labels = all.map(function (f) { return (f.account ? f.account + " / " : "") + f.name + " (id " + f.id + ")"; });
      return JSON.stringify({ error: "No Notes folder called " + opts.folder + ". Folders: " + (labels.join(", ") || "none") + "." });
    }
    if (matches.length > 1) {
      var dupes = matches.map(function (f) { return (f.account ? f.account + " / " : "") + f.name + " (id " + f.id + ")"; });
      return JSON.stringify({ error: "Multiple Notes folders match \\"" + opts.folder + "\\": " + dupes.join(", ") + ". Pass account or the folder id." });
    }
    folder = matches[0].ref;
    folderAccount = matches[0].account;
  } else if (opts.account) {
    var accs = [];
    try { accs = app.accounts(); } catch (e) {}
    var accMatch = null;
    for (var ai = 0; ai < accs.length; ai++) {
      if (String(accs[ai].name() || "").toLowerCase() === String(opts.account).toLowerCase()) { accMatch = accs[ai]; break; }
    }
    if (!accMatch) {
      return JSON.stringify({ error: "No Notes account called " + opts.account + "." });
    }
    folder = accMatch.defaultFolder();
    folderAccount = String(accMatch.name() || "");
  } else {
    folder = app.defaultAccount().defaultFolder();
  }
  var escape = function (s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\\n/g, "<br>");
  };
  var html = "<h1>" + escape(opts.title) + "</h1><div>" + escape(opts.body) + "</div>";
  var note = app.Note({ body: html });
  folder.notes.push(note);
  return JSON.stringify({ id: String(note.id()), title: String(note.name() || opts.title), folder: String(folder.name()), account: folderAccount });
}
`;

const CONTACTS_SEARCH_SCRIPT = `
function run(argv) {
  var opts = JSON.parse(argv[0]);
  var app = Application("Contacts");
  var q = String(opts.query || "").toLowerCase().trim();
  var limit = Math.min(Math.max(Number(opts.limit) || 15, 1), 30);
  var count = app.people.length;
  if (!count) return JSON.stringify({ items: [] });
  var ids = app.people.id();
  var names = app.people.name();
  var orgs = app.people.organization();
  var emailLists = app.people.emails.value();
  var phoneLists = app.people.phones.value();
  var results = [];
  for (var i = 0; i < count && results.length < limit; i++) {
    var name = String(names[i] || "");
    var org = String(orgs[i] || "");
    var emails = (emailLists[i] || []).map(String).filter(Boolean);
    var phones = (phoneLists[i] || []).map(String).filter(Boolean);
    var haystack = [name, org].concat(emails, phones).join(" ").toLowerCase();
    if (q && haystack.indexOf(q) === -1) continue;
    var p = app.people[i];
    var bday = p.birthDate();
    var note = String(p.note() || "");
    results.push({
      id: String(ids[i]),
      name: name,
      organization: org,
      emails: emails,
      phones: phones,
      birthday: bday ? bday.toISOString().slice(0, 10) : null,
      note: note ? note.slice(0, 200) : "",
    });
  }
  return JSON.stringify({ items: results });
}
`;

function parseJson<T>(raw: string): T {
  const parsed = JSON.parse(raw) as T & { error?: string };
  if (parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string") {
    throw new Error(parsed.error);
  }
  return parsed;
}

const PRIORITY_WORDS: Record<number, string> = { 1: "high", 5: "medium", 9: "low" };

export const APPLE_TOOLS: AppleTool[] = [
  ...CALENDAR_TOOLS,
  define({
    connection: "reminders",
    name: "reminders_lists",
    description: "List the person's Apple Reminders lists on this Mac, with account, id and how many incomplete reminders each holds.",
    input: {},
    run: async (_, { runJxa }, signal) => {
      const lists = parseJson<{ id: string; name: string; account?: string; incomplete: number }[]>(await runJxa(REMINDERS_LISTS_SCRIPT, [], signal));
      return lists.map((l) => `${l.name}${l.account ? ` [${l.account}]` : ""} (id ${l.id}, ${l.incomplete} open)`).join("\n") || "No reminder lists.";
    },
  }),
  define({
    connection: "reminders",
    name: "reminders_list",
    description: "List reminders from Apple Reminders on this Mac, sorted soonest due first. By default returns incomplete reminders across all lists.",
    input: {
      list: z.string().optional().describe("Name of one list to look in. Leave out for all lists."),
      include_completed: z.boolean().optional().describe("Include completed reminders too."),
      due_before: z.string().optional().describe("Only reminders due before this ISO time, such as 2026-12-20T23:59"),
      search: z.string().optional().describe("Words to match in the title or notes"),
      limit: z.number().optional().describe("Maximum reminders to return, up to 100. Default 30."),
    },
    run: async (input, { runJxa }, signal) => {
      let dueBeforeIso: string | undefined;
      if (input.due_before) {
        const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(input.due_before) ? `${input.due_before}T23:59:59` : input.due_before);
        if (Number.isNaN(parsed.getTime())) return "due_before must be a date or time such as 2026-12-20T23:59.";
        dueBeforeIso = parsed.toISOString();
      }
      const { items } = parseJson<{ items: { id: string; list: string; title: string; notes: string; due: string | null; completed: boolean; priority: number }[] }>(
        await runJxa(REMINDERS_LIST_SCRIPT, [JSON.stringify({ ...input, due_before: dueBeforeIso })], signal),
      );
      if (!items.length) return "No reminders match.";
      return items
        .map((r) => [
          `id ${r.id}`,
          `${r.completed ? "[done] " : ""}${r.title}`,
          `List: ${r.list}${r.due ? ` · Due ${r.due}` : ""}${PRIORITY_WORDS[r.priority] ? ` · ${PRIORITY_WORDS[r.priority]} priority` : ""}`,
          r.notes && r.notes,
        ].filter(Boolean).join("\n"))
        .join("\n\n");
    },
  }),
  define({
    connection: "reminders",
    name: "reminders_add",
    description: "Add a reminder to Apple Reminders on this Mac.",
    checked: "acts",
    input: {
      title: z.string().trim().min(1).describe("What to be reminded about"),
      list: z.string().optional().describe("Name or id of the reminder list. Leave out for the default list."),
      account: z.string().optional().describe("Optional account name (such as iCloud) to disambiguate duplicate list names."),
      due: z.string().optional().describe("Due date (YYYY-MM-DD for an all-day reminder) or date/time (YYYY-MM-DDTHH:MM by this machine's clock)"),
      notes: z.string().optional().describe("Optional notes on the reminder"),
      priority: z.enum(["none", "low", "medium", "high"]).optional().describe("Optional priority"),
    },
    run: async ({ title, list, account, due, notes, priority }, { runJxa }, signal) => {
      let dueIso: string | undefined;
      let dueAllDay: string | undefined;
      if (due) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(due)) {
          const [y, m, d] = due.split("-").map(Number);
          const check = new Date(y, m - 1, d);
          if (Number.isNaN(check.getTime()) || check.getFullYear() !== y || check.getMonth() !== m - 1 || check.getDate() !== d) {
            return "due must be a valid date or time such as 2026-12-20 or 2026-12-20T09:00.";
          }
          dueAllDay = due;
        } else {
          const parsed = new Date(due);
          if (Number.isNaN(parsed.getTime())) return "due must be a valid date or time such as 2026-12-20 or 2026-12-20T09:00.";
          dueIso = parsed.toISOString();
        }
      }
      const prio = priority === "high" ? 1 : priority === "medium" ? 5 : priority === "low" ? 9 : 0;
      const created = parseJson<{ id: string; list: string; account?: string; title: string }>(
        await runJxa(REMINDERS_ADD_SCRIPT, [JSON.stringify({ title, list, account, due: dueIso, dueAllDay, notes, priority: prio })], signal),
      );
      return `Added "${created.title}" to ${created.account ? `${created.account} / ` : ""}${created.list} (id ${created.id}).`;
    },
  }),
  define({
    connection: "reminders",
    name: "reminders_complete",
    description: "Mark an Apple Reminder on this Mac as completed or incomplete.",
    checked: "acts",
    input: {
      id: z.string().trim().min(1).describe("The reminder's id, as reminders_list gives it"),
      completed: z.boolean().optional().describe("True to mark complete (default), false to reopen"),
    },
    run: async ({ id, completed = true }, { runJxa }, signal) => {
      const updated = parseJson<{ id: string; title: string; completed: boolean }>(
        await runJxa(REMINDERS_COMPLETE_SCRIPT, [JSON.stringify({ id, completed })], signal),
      );
      return updated.completed ? `Completed "${updated.title}".` : `Reopened "${updated.title}".`;
    },
  }),
  define({
    connection: "notes",
    name: "notes_search",
    description: "Search Apple Notes on this Mac by text or folder, sorted most recently modified first. Returns matching notes with id, title, folder, modified date and snippet. Read one in full with notes_read.",
    input: {
      query: z.string().optional().describe("Words to match in note title or text. Leave out for recent notes."),
      folder: z.string().optional().describe("Folder name to look inside"),
      limit: z.number().optional().describe("Maximum notes to return, up to 50. Default 15."),
    },
    run: async (input, { runJxa }, signal) => {
      const { items } = parseJson<{ items: { id: string; folder: string; title: string; modified: string | null; snippet: string }[] }>(
        await runJxa(NOTES_SEARCH_SCRIPT, [JSON.stringify(input)], signal),
      );
      if (!items.length) return "No notes match.";
      return items
        .map((n) => [`id ${n.id}`, `${n.title || "(Untitled)"} (${n.folder})`, n.modified && `Modified ${n.modified}`, n.snippet].filter(Boolean).join("\n"))
        .join("\n\n");
    },
  }),
  define({
    connection: "notes",
    name: "notes_read",
    description: "Read one Apple Note on this Mac in full by its id.",
    input: {
      id: z.string().trim().min(1).describe("The note's id, as notes_search gives it"),
    },
    run: async ({ id }, { runJxa }, signal) => {
      const note = parseJson<{ id: string; title: string; modified: string | null; text: string }>(
        await runJxa(NOTES_READ_SCRIPT, [JSON.stringify({ id })], signal),
      );
      const body = note.text.length > TEXT_LIMIT ? `${note.text.slice(0, TEXT_LIMIT)}\n\nThe note goes on past here.` : note.text;
      return [note.title || "(Untitled)", note.modified && `Modified ${note.modified}`, "", body].filter((line) => line !== null && line !== undefined).join("\n");
    },
  }),
  define({
    connection: "notes",
    name: "notes_create",
    description: "Create a new note in Apple Notes on this Mac.",
    checked: "acts",
    input: {
      title: z.string().trim().min(1).describe("The note's title"),
      body: z.string().describe("Plain-text body of the note"),
      folder: z.string().optional().describe("Folder name or id. Leave out for the default Notes folder."),
      account: z.string().optional().describe("Optional account name (such as iCloud) to disambiguate duplicate folder names."),
    },
    run: async (input, { runJxa }, signal) => {
      const created = parseJson<{ id: string; title: string; folder: string; account?: string }>(
        await runJxa(NOTES_CREATE_SCRIPT, [JSON.stringify(input)], signal),
      );
      return `Created note "${created.title}" in ${created.account ? `${created.account} / ` : ""}${created.folder} (id ${created.id}).`;
    },
  }),
  define({
    connection: "contacts",
    name: "contacts_search",
    description: "Search Apple Contacts on this Mac by name, email, phone number or company.",
    input: {
      query: z.string().trim().min(1).describe("Name, email, phone or company to search for"),
      limit: z.number().optional().describe("Maximum contacts to return, up to 30. Default 15."),
    },
    run: async (input, { runJxa }, signal) => {
      const { items } = parseJson<{ items: { id: string; name: string; organization: string; emails: string[]; phones: string[]; birthday: string | null; note: string }[] }>(
        await runJxa(CONTACTS_SEARCH_SCRIPT, [JSON.stringify(input)], signal),
      );
      if (!items.length) return "No contacts match.";
      return items
        .map((c) => [
          c.name || "(No name)",
          c.organization && `Org: ${c.organization}`,
          c.emails.length && `Email: ${c.emails.join(", ")}`,
          c.phones.length && `Phone: ${c.phones.join(", ")}`,
          c.birthday && `Birthday: ${c.birthday}`,
          c.note && `Note: ${c.note}`,
        ].filter(Boolean).join("\n"))
        .join("\n\n");
    },
  }),
];

export async function appleQuestion(
  tool: string,
  input: Record<string, unknown>,
  runJxa: JxaRunner = runOsascript,
  signal?: AbortSignal,
): Promise<Question | null> {
  if (tool === "reminders_add") {
    const facts: Question["facts"] = [];
    if (typeof input.list === "string" && input.list) facts.push(["List", typeof input.account === "string" && input.account ? `${input.account} / ${input.list}` : input.list]);
    else if (typeof input.account === "string" && input.account) facts.push(["Account", input.account]);
    if (typeof input.due === "string" && input.due) facts.push(["Due", input.due]);
    if (typeof input.priority === "string" && input.priority !== "none") facts.push(["Priority", input.priority]);
    if (typeof input.notes === "string" && input.notes) facts.push(["Notes", input.notes.length > 80 ? "See details" : input.notes]);
    return { kind: "tool", title: CONNECTIONS.reminders.name, what: `Add reminder “${String(input.title || "")}”?`, facts, detail: JSON.stringify(input, null, 2) };
  }
  if (tool === "reminders_complete") {
    const complete = input.completed !== false;
    const id = typeof input.id === "string" ? input.id : "";
    let found: { found?: boolean; title?: string; list?: string } | null = null;
    if (id) {
      try {
        found = JSON.parse(await runJxa(REMINDERS_LOOKUP_SCRIPT, [JSON.stringify({ id })], signal)) as { found?: boolean; title?: string; list?: string };
      } catch {
        found = null;
      }
    }
    const facts: Question["facts"] = [];
    if (found?.list) facts.push(["List", found.list]);
    if (!found?.found && id) facts.push(["Reminder ID", id]);
    const what = found?.found && found.title ? `${complete ? "Complete" : "Reopen"} “${found.title}”?` : complete ? "Complete reminder?" : "Reopen reminder?";
    return { kind: "tool", title: CONNECTIONS.reminders.name, what, facts, detail: JSON.stringify(input, null, 2) };
  }
  if (tool === "notes_create") {
    const facts: Question["facts"] = [];
    if (typeof input.folder === "string" && input.folder) facts.push(["Folder", typeof input.account === "string" && input.account ? `${input.account} / ${input.folder}` : input.folder]);
    else if (typeof input.account === "string" && input.account) facts.push(["Account", input.account]);
    return { kind: "tool", title: CONNECTIONS.notes.name, what: `Create note “${String(input.title || "")}”?`, facts, detail: typeof input.body === "string" ? input.body : JSON.stringify(input, null, 2) };
  }
  return null;
}

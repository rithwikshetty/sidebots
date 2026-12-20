import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fsyncSync, existsSync, fstatSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix } from "node:path";
import { crc32 } from "node:zlib";
import { DOMParser, onWarningStopParsing, XMLSerializer, type Element } from "@xmldom/xmldom";
import { zipSync } from "fflate";
import { z } from "zod";
import type { JxaRunner } from "./apple.ts";
import type { Question } from "./contract.ts";
import { listZipEntries, zipBytes } from "./zip.ts";

export type Ask = (question: Question) => Promise<{ allowed: true } | { allowed: false; words: string }>;
const address = z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/).refine((a) => column(a) <= 16384 && row(a) <= 1048576);
export const column = (a: string) => [...a.match(/^[A-Z]+/)![0]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
export const row = (a: string) => Number(a.replace(/^[A-Z]+/, ""));
const value = z.union([z.string().min(1).max(1000).regex(/^[^\p{Cc}\p{Cf}\p{Cs}]*$/u), z.number(), z.boolean()]);
export const editCells = {
  sheet: z.string().min(1),
  changes: z.array(z.object({ cell: address, expected: value.nullable().describe("Current literal value or null for blank"), value })).min(1).max(25)
    .refine((changes) => new Set(changes.map((c) => c.cell)).size === changes.length, "Give each cell once."),
};
type Edit = z.infer<z.ZodObject<typeof editCells>>;
const read = { sheet: z.string().optional(), cells: z.array(address).min(1).max(100).optional() };
const edit = { ...editCells, version: z.string().min(1) };
export const WORKBOOK_TOOLS = [
  { connection: "workbook", name: "workbook_read", description: "List tabs and version of the Excel workbook selected in Settings on this Mac. Give a sheet and up to 100 A1 cell addresses to read raw values and formulas.", input: read },
  { connection: "workbook", name: "workbook_edit", description: "Ask the person to edit literal cells in existing rows of their selected local .xlsx, including Drive synced files. Use version and current values from workbook_read. No formulas. Verifies the local file only.", input: edit },
] as const;

export function cellQuestion(title: string, file: string, { sheet, changes }: Edit, facts: Question["facts"]): Question {
  const lines = changes.map(({ cell, expected, value }) => `${cell}   ${expected === null ? "blank" : JSON.stringify(expected)} → ${JSON.stringify(value)}`);
  return { kind: "tool", title, what: `Edit “${file}” in place?`, facts: [...facts, ["Tab", sheet], ["Changes", lines.length === 1 ? lines[0] : `${lines.length} cells · See details`]], detail: lines.join("\n") };
}

const MB = 1024 * 1024;
const changed = "Workbook changed. Read it again before editing.";
function snapshot(path: string) {
  if (!isAbsolute(path) || !/\.xlsx$/i.test(path) || realpathSync(path) !== path) throw new Error("Select a regular .xlsx file, without links.");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const { size, nlink, ino, dev, mode } = stat;
    if (!stat.isFile() || nlink !== 1 || size > 25 * MB) throw new Error("Select a regular .xlsx file up to 25 MB without links.");
    const data = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const count = readSync(fd, data, offset, size - offset, null);
      if (!count) throw new Error(changed);
      offset += count;
    }
    if (fstatSync(fd).size !== size) throw new Error(changed);
    return { data, mode, version: createHash("sha256").update(JSON.stringify([path, dev, ino])).update(data).digest("hex") };
  } finally {
    closeSync(fd);
  }
}

export async function chooseWorkbook(run: JxaRunner) {
  const path = JSON.parse(await run(`function run() {
    var app = Application.currentApplication();
    app.includeStandardAdditions = true;
    return JSON.stringify(app.chooseFile({withPrompt: "Choose an Excel workbook Sidebots agents may read and ask to edit", ofType: ["xlsx"]}).toString());
  }`, []));
  workbook(snapshot(path).data);
  return path as string;
}

function workbook(data: Buffer) {
  const entries = listZipEntries(data);
  const parts: Record<string, Buffer> = Object.create(null);
  let remaining = 50 * MB;
  if (!entries.length || entries.length > 2000) throw new Error("Invalid or oversized workbook.");
  for (const entry of entries) {
    const { name, uncompressedSize } = entry;
    if (name in parts || /(^\/|\\|(^|\/)\.\.(\/|$)|^_xmlsignatures\/|vbaProject\.bin$|^__proto__$)/i.test(name) || uncompressedSize > remaining) throw new Error("Unsupported workbook archive.");
    const bytes = zipBytes(data, entry, Math.max(1, uncompressedSize));
    if (!bytes || bytes.length !== uncompressedSize || crc32(bytes) !== entry.crc) throw new Error("Invalid workbook archive.");
    remaining -= bytes.length;
    parts[name] = bytes;
  }
  function xml(name: string) {
    const bytes = parts[name];
    if (!bytes || bytes.length > 8 * MB) throw new Error("Missing or oversized workbook part.");
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (/<!DOCTYPE/i.test(source)) throw new Error("Unsupported XML.");
    return new DOMParser({ onError: onWarningStopParsing }).parseFromString(source, "application/xml");
  }
  const book = xml("xl/workbook.xml");
  const sheets = Array.from(book.getElementsByTagName("sheet"));
  const tabs = sheets.map((s) => s.getAttribute("name"));
  if (!tabs.length || tabs.includes(null) || new Set(tabs).size !== tabs.length) throw new Error("Invalid workbook tabs.");
  function tab(sheet: string) {
    const id = sheets[tabs.indexOf(sheet)]?.getAttribute("r:id");
    const rels = Array.from(xml("xl/_rels/workbook.xml.rels").getElementsByTagName("Relationship"));
    const target = rels.find((r) => id && r.getAttribute("Id") === id && r.getAttribute("Type")?.endsWith("/worksheet"))?.getAttribute("Target");
    if (!target) throw new Error("Choose an existing worksheet by its exact name.");
    const part = posix.resolve("/xl", target).slice(1);
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(part)) throw new Error("Unsupported worksheet.");
    const doc = xml(part);
    const root = doc.documentElement!;
    const grid = doc.getElementsByTagName("sheetData")[0];
    if (root.tagName !== "worksheet" || !grid) throw new Error("Unsupported worksheet.");
    const strings = parts["xl/sharedStrings.xml"] ? xml("xl/sharedStrings.xml").getElementsByTagName("si") : [];
    const rows = new Map(Array.from(grid.children, (r) => [Number(r.getAttribute("r")), r]));
    if (rows.size !== grid.children.length || rows.has(0)) throw new Error("Unsupported worksheet rows.");
    function find(a: string) {
      const cells = Array.from(rows.get(row(a))?.children ?? []);
      const matches = cells.filter((c) => c.getAttribute("r") === a);
      if (matches.length > 1) throw new Error("Duplicate cell address.");
      return matches[0];
    }
    function current(a: string, editing = false) {
      const c = find(a);
      if (!c) return null;
      const f = c.getElementsByTagName("f")[0];
      if (f) return { formula: f.textContent };
      const v = c.getElementsByTagName("v")[0]?.textContent;
      switch (c.getAttribute("t")) {
        case "inlineStr": case "s": {
          const text = c.getAttribute("t") === "s" ? strings[Number(v)] : c.getElementsByTagName("is")[0];
          if (editing && (!text || Array.from(text.children).some((e) => e.tagName !== "t"))) throw new Error(`${a} has rich text, phonetic formatting or unsupported text.`);
          return text?.textContent ?? null;
        }
        case "b": return v === "1";
        case "n": case null: return v ? Number(v) : null;
        default: return { type: c.getAttribute("t"), raw: v };
      }
    }
    function update({ changes }: Edit) {
      if (doc.getElementsByTagName("sheetProtection").length) throw new Error("The sheet is protected.");
      const dimension = doc.getElementsByTagName("dimension")[0]?.getAttribute("ref");
      function contains(range: string, a: string) {
        const [start, end = start] = range.split(":");
        return row(start) <= row(a) && row(a) <= row(end) && column(start) <= column(a) && column(a) <= column(end);
      }
      const ranges = [...Array.from(doc.getElementsByTagName("mergeCell")), ...Array.from(doc.getElementsByTagName("f"))].flatMap((e) => e.getAttribute("ref") ?? []);
      for (const { cell: a, expected, value } of changes) {
        if (typeof value === "string" && /_x[0-9a-f]{4}_/i.test(value)) throw new Error("Excel escape sequences are unsupported.");
        if (current(a, true) !== expected) throw new Error(`${a} changed or contains a formula or unsupported value. Read it again.`);
        if (dimension && !contains(dimension, a)) throw new Error(`${a} is outside the worksheet's declared dimensions.`);
        if (ranges.some((range) => contains(range, a))) throw new Error(`${a} is merged or part of a formula range.`);
        const line = rows.get(row(a));
        if (!line) throw new Error(`${a} needs a new row. Only existing rows can be edited.`);
        const make = (name: string): Element => doc.createElementNS(root.namespaceURI, name);
        let c = find(a);
        if (!c) {
          c = make("c");
          c.setAttribute("r", a);
          line.insertBefore(c, Array.from(line.children).find((next) => next.tagName !== "c" || column(next.getAttribute("r")!) > column(a)) ?? null);
        }
        if (c.hasAttribute("cm") || c.hasAttribute("vm") || Array.from(c.children).some((e) => !["v", "is"].includes(e.tagName))) throw new Error(`Unsupported cell ${a}.`);
        while (c.firstChild) c.removeChild(c.firstChild);
        if (typeof value === "string") {
          c.setAttribute("t", "inlineStr");
          const text = make("t");
          text.setAttribute("xml:space", "preserve");
          text.textContent = value;
          c.appendChild(make("is")).appendChild(text);
        } else {
          c.setAttribute("t", typeof value === "boolean" ? "b" : "n");
          c.appendChild(make("v")).textContent = String(Number(value));
        }
      }
      const workbookRoot = book.documentElement!;
      let calc = book.getElementsByTagName("calcPr")[0];
      if (!calc) {
        calc = book.createElementNS(workbookRoot.namespaceURI, "calcPr");
        const afterCalc = ["oleSize", "customWorkbookViews", "pivotCaches", "smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst"];
        workbookRoot.insertBefore(calc, Array.from(workbookRoot.children).find((e) => afterCalc.includes(e.tagName)) ?? null);
      }
      if (!["1", "true"].includes(calc.getAttribute("fullCalcOnLoad") ?? "")) {
        calc.setAttribute("fullCalcOnLoad", "1");
        parts["xl/workbook.xml"] = Buffer.from(new XMLSerializer().serializeToString(book));
      }
      parts[part] = Buffer.from(new XMLSerializer().serializeToString(doc));
      return Buffer.from(zipSync(parts, { level: 3 }));
    }
    return { current, update };
  }
  return { tabs, tab };
}

export async function useWorkbook(path: string, tool: string, input: unknown, allowed: () => void, ask?: Ask) {
  const before = snapshot(path);
  const book = workbook(before.data);
  const file = basename(path);
  if (tool === "workbook_read") {
    const { sheet, cells } = z.strictObject(read).parse(input);
    if (cells && !sheet) return "Name a tab to read cells.";
    const tab = sheet && cells ? book.tab(sheet) : undefined;
    const values = tab && cells ? Object.fromEntries(cells.map((a) => [a, tab.current(a)])) : undefined;
    const result = JSON.stringify({ file, version: before.version, tabs: book.tabs, sheet, values });
    return result.length > 40000 ? "Read fewer cells at once." : result;
  }
  const request = z.strictObject(edit).parse(input);
  if (request.version !== before.version) throw new Error(changed);
  const output = book.tab(request.sheet).update(request);
  if (!ask) throw new Error("Approval is required.");
  const answer = await ask(cellQuestion("Excel workbook", file, request, [["On this Mac", path]]));
  if (!answer.allowed) return answer.words;
  allowed();
  const temp = join(dirname(path), `.sidebots-${randomUUID()}.xlsx`);
  const verify = (bytes: Buffer) => {
    if (!bytes.equals(output)) throw new Error("Could not verify the saved workbook. Check it before retrying.");
    const tab = workbook(bytes).tab(request.sheet);
    if (request.changes.some(({ cell, value }) => tab.current(cell) !== value)) throw new Error("Cell verification failed. Check the workbook.");
  };
  let pending = false;
  try {
    const fd = openSync(temp, "wx", before.mode & 0o777);
    pending = true;
    try {
      writeFileSync(fd, output);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    verify(snapshot(temp).data);
    allowed();
    if (existsSync(join(dirname(path), "~$" + file))) throw new Error("Close Excel before editing this workbook.");
    if (snapshot(path).version !== before.version) throw new Error(changed);
    renameSync(temp, path);
    pending = false;
    try {
      verify(snapshot(path).data);
    } catch {
      throw new Error("Replaced the local file but could not verify it. Check the workbook before retrying.");
    }
    return `Saved and verified ${file}, ${request.sheet}: ${request.changes.map((c) => c.cell).join(", ")} on this Mac. Recalculation requested on open. Formula results and cloud sync are unverified.`;
  } finally {
    if (pending) unlinkSync(temp);
  }
}

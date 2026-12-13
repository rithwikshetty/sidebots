import { MAX_BYTES, SIZE_LIMIT_NOTICE } from "./files.ts";

export const PREVIEW_MAX_BYTES = 256 * 1024;
export const PREVIEW_TOO_BIG = "This file is too big to show here. Open or share it instead.";
export const PREVIEW_NOT_TEXT = "This file isn't plain text, so it can't be shown here. Open or share it instead.";
export const TABLE_ROWS = 500;
export const TABLE_COLUMNS = 40;
export const MAX_SCAN_PAGES = 24;
export const SCAN_LIMIT_NOTICE = `A scan can hold up to ${MAX_SCAN_PAGES} pages.`;

export type TextFormat = "markdown" | "csv" | "tsv" | "text";

const FORMATS: [RegExp, TextFormat][] = [
  [/\.(md|markdown)$/i, "markdown"],
  [/\.csv$/i, "csv"],
  [/\.tsv$/i, "tsv"],
  [/\.(txt|text|log|json|ya?ml|xml|ini|toml)$/i, "text"],
];

export function textFormat(name: string): TextFormat | null {
  return FORMATS.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

export function looksLikeText(text: string): boolean {
  if (text.includes("\u0000")) return false;
  let unreadable = 0;
  for (const character of text) if (character === "�") unreadable++;
  return unreadable <= Math.max(2, text.length / 100);
}

export type Table = { rows: string[][]; more: boolean };

export function parseTable(text: string, format: "csv" | "tsv", limits = { rows: TABLE_ROWS, columns: TABLE_COLUMNS }): Table {
  const separator = format === "tsv" ? "\t" : ",";
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let more = false;
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let started = false;
  const endCell = () => {
    if (row.length < limits.columns) row.push(cell);
    else more = true;
    cell = "";
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
    started = false;
  };
  for (let index = 0; index < body.length; index++) {
    const character = body[index];
    if (quoted) {
      if (character !== '"') cell += character;
      else if (body[index + 1] === '"') {
        cell += '"';
        index++;
      } else quoted = false;
      continue;
    }
    if (character === '"' && cell === "") {
      quoted = true;
      started = true;
    } else if (character === separator) {
      endCell();
      started = true;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && body[index + 1] === "\n") index++;
      endRow();
      if (rows.length >= limits.rows) {
        more = body.slice(index + 1).trim().length > 0;
        return { rows, more };
      }
    } else {
      cell += character;
      started = true;
    }
  }
  if (started || cell !== "" || row.length) endRow();
  return { rows, more };
}

export function columnWidths(rows: string[][]): number[] {
  const columns = rows.reduce((most, row) => Math.max(most, row.length), 0);
  const sampled = rows.slice(0, 100);
  return Array.from({ length: columns }, (_, column) => {
    const longest = sampled.reduce((most, row) => Math.max(most, Math.min(30, (row[column] ?? "").length)), 0);
    return Math.min(220, Math.max(64, longest * 8 + 24));
  });
}

export function editedName(name: string): string {
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  return /-edited$/i.test(stem) ? name : `${stem}-edited${extension}`;
}

export function textType(name: string): string {
  const format = textFormat(name);
  if (format === "markdown") return "text/markdown";
  if (format === "csv") return "text/csv";
  if (format === "tsv") return "text/tab-separated-values";
  if (/\.json$/i.test(name)) return "application/json";
  return "text/plain";
}

export function scanName(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `Scan ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} at ${two(at.getHours())}.${two(at.getMinutes())}.pdf`;
}

export function jpegInfo(bytes: Uint8Array): { width: number; height: number; channels: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 >= bytes.length) return null;
      return { height: (bytes[at + 5] << 8) | bytes[at + 6], width: (bytes[at + 7] << 8) | bytes[at + 8], channels: bytes[at + 9] };
    }
    at += 2 + length;
  }
  return null;
}

const PAGE_WIDTH = 595;

export async function photosPdf(
  count: number,
  photo: (index: number) => Promise<Uint8Array>,
  write: (part: Uint8Array) => Promise<void> | void,
  limit = MAX_BYTES,
): Promise<number> {
  if (count === 0) throw new Error("A PDF needs at least one page.");
  const offsets: number[] = [];
  let length = 0;
  let words = "";
  const grow = (size: number) => {
    if (length + size > limit) throw new Error(SIZE_LIMIT_NOTICE);
    length += size;
  };
  const add = (text: string) => {
    grow(text.length);
    words += text;
  };
  const flush = async () => {
    if (words) await write(ascii(words));
    words = "";
  };
  const object = (number: number, body: string) => {
    offsets[number] = length;
    add(`${number} 0 obj\n${body}\nendobj\n`);
  };
  add("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");
  const pages = Array.from({ length: count }, (_, index) => 3 + index * 3);
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Kids [${pages.map((page) => `${page} 0 R`).join(" ")}] /Count ${count} >>`);
  for (const [index, page] of pages.entries()) {
    const bytes = await photo(index);
    const info = jpegInfo(bytes);
    if (!info || (info.channels !== 1 && info.channels !== 3)) throw new Error(`Page ${index + 1} isn't a photo a PDF can hold.`);
    const height = Math.round((PAGE_WIDTH * info.height) / info.width);
    const draw = `q ${PAGE_WIDTH} 0 0 ${height} 0 0 cm /Scan Do Q`;
    object(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${height}] /Resources << /XObject << /Scan ${page + 1} 0 R >> >> /Contents ${page + 2} 0 R >>`);
    offsets[page + 1] = length;
    add(`${page + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} /ColorSpace /${info.channels === 1 ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`);
    grow(bytes.length);
    await flush();
    await write(bytes);
    add("\nendstream\nendobj\n");
    object(page + 2, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  }
  const objects = 3 + count * 3;
  const table = length;
  add(`xref\n0 ${objects}\n0000000000 65535 f \n`);
  for (let number = 1; number < objects; number++) add(`${String(offsets[number]).padStart(10, "0")} 00000 n \n`);
  add(`trailer\n<< /Size ${objects} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);
  await flush();
  return length;
}

function ascii(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index) & 0xff;
  return bytes;
}

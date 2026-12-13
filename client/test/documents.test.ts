import { test } from "node:test";
import assert from "node:assert/strict";
import { columnWidths, editedName, jpegInfo, looksLikeText, parseTable, photosPdf, scanName, textFormat, textType } from "../documents.ts";
import { MAX_BYTES, remainingBytes, SIZE_LIMIT_NOTICE } from "../files.ts";

function jpeg(width: number, height: number, channels = 3): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, channels,
    0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9,
  ]);
}

async function pdfOf(photos: Uint8Array[], limit?: number) {
  const steps: string[] = [];
  const parts: Uint8Array[] = [];
  const size = await photosPdf(
    photos.length,
    async (index) => {
      steps.push(`read ${index}`);
      return photos[index];
    },
    (part) => {
      const photo = photos.indexOf(part);
      steps.push(photo < 0 ? "words" : `photo ${photo}`);
      parts.push(part);
    },
    limit,
  );
  const pdf = Buffer.concat(parts);
  assert.equal(size, pdf.length);
  return { pdf, steps };
}

test("a file reads as Markdown, a table or plain text by its name, and nothing else is shown as text", () => {
  assert.equal(textFormat("Notes.MD"), "markdown");
  assert.equal(textFormat("costs.csv"), "csv");
  assert.equal(textFormat("costs.tsv"), "tsv");
  assert.equal(textFormat("data.json"), "text");
  assert.equal(textFormat("page.html"), null);
  assert.equal(textFormat("report.pdf"), null);
  assert.equal(textType("costs.csv"), "text/csv");
  assert.equal(textType("a.md"), "text/markdown");
  assert.equal(textType("data.json"), "application/json");
});

test("text with NULs or many unreadable characters isn't words", () => {
  assert.equal(looksLikeText("Plain words, and ünïcode ✓"), true);
  assert.equal(looksLikeText("PK\u0003\u0004\u0000\u0000"), false);
  assert.equal(looksLikeText("�".repeat(10) + "a".repeat(20)), false);
});

test("a CSV reads with quoted separators, line breaks and quotes, and a byte order mark is no cell", () => {
  const { rows, more } = parseTable('﻿name,note\r\n"Smith, J","said ""hi""\nthen left"\nlast,\n', "csv");
  assert.deepEqual(rows, [
    ["name", "note"],
    ["Smith, J", 'said "hi"\nthen left'],
    ["last", ""],
  ]);
  assert.equal(more, false);
  assert.deepEqual(parseTable("a\tb\n1\t2", "tsv").rows, [["a", "b"], ["1", "2"]]);
});

test("a table stops at its limits and says the file holds more", () => {
  const long = Array.from({ length: 10 }, (_, n) => `${n},x,y`).join("\n");
  const cut = parseTable(long, "csv", { rows: 3, columns: 2 });
  assert.deepEqual(cut.rows, [["0", "x"], ["1", "x"], ["2", "x"]]);
  assert.equal(cut.more, true);
  assert.equal(parseTable("a,b\n", "csv", { rows: 1, columns: 5 }).more, false);
});

test("an edited copy never takes the original's name", () => {
  assert.equal(editedName("notes.md"), "notes-edited.md");
  assert.equal(editedName("notes-edited.md"), "notes-edited.md");
  assert.equal(editedName("README"), "README-edited");
  assert.equal(editedName(".env"), ".env-edited");
});

test("a scan is named for when it was made", () => {
  assert.equal(scanName(new Date(2026, 11, 3, 9, 5)), "Scan 2026-12-03 at 09.05.pdf");
});

test("a JPEG's size and channels come from its frame header", () => {
  assert.deepEqual(jpegInfo(jpeg(640, 480)), { width: 640, height: 480, channels: 3 });
  assert.deepEqual(jpegInfo(jpeg(300, 900, 1)), { width: 300, height: 900, channels: 1 });
  assert.equal(jpegInfo(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null);
});

test("photos become one PDF, a page each in their order, with a cross-reference table that points at each object", async () => {
  const first = jpeg(1000, 2000);
  const second = jpeg(800, 600, 1);
  const { pdf } = await pdfOf([first, second]);
  const text = pdf.toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"));
  assert.ok(text.endsWith("%%EOF\n"));
  assert.match(text, /\/Kids \[3 0 R 6 0 R\] \/Count 2/);
  assert.match(text, /\/MediaBox \[0 0 595 1190\]/);
  assert.match(text, /\/MediaBox \[0 0 595 446\]/);
  assert.match(text, /\/ColorSpace \/DeviceGray/);
  const start = Number(/startxref\n(\d+)/.exec(text)![1]);
  assert.ok(text.slice(start).startsWith("xref\n0 9\n"));
  const offsets = text.slice(start).split("\n").slice(3, 11).map((line) => Number(line.slice(0, 10)));
  offsets.forEach((offset, index) => assert.ok(text.slice(offset).startsWith(`${index + 1} 0 obj`), `object ${index + 1}`));
  assert.ok(pdf.includes(Buffer.from(first)));
});

test("a PDF reads each photo only once the one before it is written", async () => {
  const { steps } = await pdfOf([jpeg(10, 10), jpeg(20, 10), jpeg(10, 20)]);
  assert.deepEqual(steps, ["read 0", "words", "photo 0", "read 1", "words", "photo 1", "read 2", "words", "photo 2", "words"]);
});

test("a scan fits exactly beside a draft attachment and stops one byte over", async () => {
  const pages = [jpeg(10, 10), jpeg(20, 20)];
  const { pdf } = await pdfOf(pages);
  const draft = [{ size: MAX_BYTES - pdf.length }];
  assert.deepEqual((await pdfOf(pages, remainingBytes(draft))).pdf, pdf);
  await assert.rejects(pdfOf(pages, remainingBytes([...draft, { size: 1 }])), { message: SIZE_LIMIT_NOTICE });
});

test("a PDF that would pass its limit stops before the part that passes it", async () => {
  const photos = [jpeg(10, 10), jpeg(10, 10)];
  const { pdf } = await pdfOf(photos);
  for (const limit of [pdf.length - 1, 600, 10]) {
    const written: Uint8Array[] = [];
    await assert.rejects(photosPdf(2, async (index) => photos[index], (part) => void written.push(part), limit), { message: SIZE_LIMIT_NOTICE });
    assert.ok(Buffer.concat(written).length <= limit);
  }
  assert.equal((await pdfOf(photos, pdf.length)).pdf.length, pdf.length);
});

test("a PDF refuses no pages and a page that isn't a JPEG", async () => {
  await assert.rejects(pdfOf([]));
  await assert.rejects(pdfOf([new Uint8Array([1, 2, 3])]), /Page 1/);
  await assert.rejects(pdfOf([jpeg(10, 10), jpeg(10, 10, 4)]), /Page 2/);
});

test("a table's columns are as wide as their longest early cell, within bounds", () => {
  assert.deepEqual(columnWidths([["id", "a long description of the thing that goes on"], ["1"]]), [64, 220]);
  assert.deepEqual(columnWidths([["abcdefghij"]]), [104]);
  assert.deepEqual(columnWidths([]), []);
  const late = [...Array.from({ length: 100 }, () => ["x"]), ["a cell after the first hundred rows"]];
  assert.deepEqual(columnWidths(late), [64]);
});

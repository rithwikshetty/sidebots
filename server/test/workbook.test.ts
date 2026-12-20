import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { createConnections } from "../src/connections.ts";
import { openStore } from "../src/store.ts";
import type { Ask } from "../src/workbook.ts";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const sheet = "Plan & costs";
const part = "xl/worksheets/sheet7.xml";
const original = zipSync({
  "xl/workbook.xml": Buffer.from(`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Plan &amp; costs" r:id="rId3"/><sheet name="Other" r:id="rId1"/></sheets></workbook>`),
  "xl/_rels/workbook.xml.rels": Buffer.from(`<Relationships><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId3" Type="${rel}/worksheet" Target="/xl/worksheets/sheet7.xml"/></Relationships>`),
  "xl/worksheets/sheet1.xml": Buffer.from(`<worksheet xmlns="${ns}"><sheetData/></worksheet>`),
  "xl/sharedStrings.xml": Buffer.from(`<sst xmlns="${ns}"><si><t>Paid</t></si></sst>`),
  "xl/media/image1.png": Uint8Array.of(255, 10, 80, 0),
  [part]: Buffer.from(`<worksheet xmlns="${ns}"><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" s="8"><v>12</v></c><c r="D2"><f>B2*2</f><v>24</v></c></row></sheetData><mergeCells><mergeCell ref="E2:F2"/></mergeCells></worksheet>`),
});
const yes: Ask = async () => ({ allowed: true });

async function setup(bytes = original) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sidebots-workbook-")));
  const store = openStore(join(dir, "store"));
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  const path = join(dir, "Budget.xlsx");
  writeFileSync(path, bytes);
  const connections = createConnections(store, {}, async () => { throw new Error("Unexpected network"); }, Date.now, {
    isMac: () => true, runJxa: async () => JSON.stringify(path),
  });
  const select = (enabled: boolean) => connections.setLocal(id, "workbook", enabled);
  const read = (input: object = {}) => connections.use(id, "workbook_read", { sheet, cells: ["A2", "B2", "C2", "D2"], ...input });
  assert.match(await read(), /Settings/);
  assert.equal((await select(true)).account, "Budget.xlsx");
  const before = JSON.parse(await read());
  const edit = (input: object, ask?: Ask) => connections.use(id, "workbook_edit", { version: before.version, sheet, changes: [{ cell: "B2", expected: 12, value: 42 }], ...input }, { ask });
  return { dir, path, select, read, before, edit };
}

test("a selected Excel file is edited and read back in place preserving tab relationships, formulas, formatting and binary parts", async () => {
  const { path, read, before, edit } = await setup();
  assert.deepEqual(before.tabs, [sheet, "Other"]);
  assert.deepEqual(before.values, { A2: "Paid", B2: 12, C2: null, D2: { formula: "B2*2" } });
  const answer = await edit({ changes: [
    { cell: "B2", expected: 12, value: 42 },
    { cell: "C2", expected: null, value: true },
    { cell: "A2", expected: "Paid", value: "=A&B <pending>" },
  ] }, async (q) => {
    assert.equal(q.kind, "tool");
    assert.equal(q.facts[0][1], path);
    assert.match(q.detail, /B2 +12 → 42/);
    return { allowed: true };
  });
  assert.match(answer, /Saved and verified.*Formula results and cloud sync are unverified/);
  const after = JSON.parse(await read());
  assert.notEqual(before.version, after.version);
  assert.deepEqual(after.values, { A2: "=A&B <pending>", B2: 42, C2: true, D2: { formula: "B2*2" } });
  const parts = unzipSync(readFileSync(path));
  for (const [name, data] of Object.entries(unzipSync(original))) if (name !== part && name !== "xl/workbook.xml") assert.deepEqual(parts[name], data);
  assert.match(Buffer.from(parts["xl/workbook.xml"]).toString(), /<calcPr fullCalcOnLoad="1"/);
  assert.match(Buffer.from(parts[part]).toString(), /r="B2" s="8".*<v>42<\/v>.*<mergeCell ref="E2:F2"/);
  assert.match(await edit({}, yes), /changed/);
});

test("Excel refuses paths, missing approval, stale cells, merged cells, formula overwrites and revoked access", async () => {
  const { path, read, edit, select } = await setup();
  assert.match(await read({ path: "/unselected.xlsx" }), /Unrecognized/);
  assert.match(await edit({ path: "/unselected.xlsx" }, yes), /Unrecognized/);
  assert.match(await edit({}), /Approval is required/);
  assert.equal(await edit({}, async () => ({ allowed: false, words: "No" })), "No");
  for (const cell of ["B2", "D2", "F2"]) assert.match(await edit({ changes: [{ cell, expected: null, value: 0 }] }, yes), /changed|merged/);
  assert.match(await edit({}, async () => {
    await select(false);
    return { allowed: true };
  }), /selection changed/);
  assert.match(await read(), /Settings/);
  assert.deepEqual(new Uint8Array(readFileSync(path)), original);
});

test("a sync change during approval or a symlink substitution cannot redirect an Excel edit", async () => {
  const { dir, path, edit, select } = await setup();
  assert.match(await edit({}, async () => {
    writeFileSync(path, "changed");
    return { allowed: true };
  }), /changed/);
  assert.equal(readFileSync(path, "utf8"), "changed");
  assert.ok(!readdirSync(dir).some((file) => file.startsWith(".sidebots")));
  const other = join(dir, "other.xlsx");
  writeFileSync(other, original);
  renameSync(path, join(dir, "moved.xlsx"));
  symlinkSync(other, path);
  await assert.rejects(select(true), /without links/);
  assert.match(await edit({}, yes), /without links/);
  assert.deepEqual(new Uint8Array(readFileSync(other)), original);
});

test("shared and inline rich text or phonetics are never flattened by editing", async () => {
  let asks = 0;
  for (const text of ['<r><rPr><b/></rPr><t>Paid</t></r>', '<t>Paid</t><rPh sb="0" eb="4"><t>Read</t></rPh>', '<t>Paid</t><phoneticPr fontId="1"/>']) {
    const parts = unzipSync(original);
    parts["xl/sharedStrings.xml"] = Buffer.from(`<sst xmlns="${ns}"><si>${text}</si></sst>`);
    parts[part] = Buffer.from(Buffer.from(parts[part]).toString().replace('<c r="D2">', `<c r="C2" t="inlineStr"><is>${text}</is></c><c r="D2">`));
    const bytes = zipSync(parts);
    const { edit, before, path } = await setup(bytes);
    for (const cell of ["A2", "C2"]) {
      assert.match(await edit({ changes: [{ cell, expected: before.values[cell], value: "Other" }] }, async () => {
        asks++;
        return { allowed: true };
      }), /rich text/);
    }
    assert.deepEqual(new Uint8Array(readFileSync(path)), bytes);
  }
  assert.equal(asks, 0);
});

test("Excel keeps insertions within declared dimensions and requests a full recalculation without changing manual settings", async () => {
  const parts = unzipSync(original);
  parts[part] = Buffer.from(Buffer.from(parts[part]).toString().replace("<sheetData>", '<dimension ref="A2:D2"/><sheetData>'));
  parts["xl/workbook.xml"] = Buffer.from(Buffer.from(parts["xl/workbook.xml"]).toString().replace("</workbook>", '<calcPr calcMode="manual" fullCalcOnLoad="0"/></workbook>'));
  const { edit, path } = await setup(zipSync(parts));
  let asks = 0;
  const insert = (cell: string) => edit({ changes: [{ cell, expected: null, value: 1 }] }, async () => {
    asks++;
    return { allowed: true };
  });
  assert.match(await insert("G2"), /outside the worksheet/);
  assert.equal(asks, 0);
  assert.match(await insert("C2"), /Saved and verified/);
  const saved = unzipSync(readFileSync(path));
  assert.match(Buffer.from(saved[part]).toString(), /dimension ref="A2:D2"/);
  assert.match(Buffer.from(saved["xl/workbook.xml"]).toString(), /calcMode="manual" fullCalcOnLoad="1"/);
});

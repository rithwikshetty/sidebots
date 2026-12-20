import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { subscriptionInput, subscriptionPack, type SubscriptionInput } from "../src/subscriptions.ts";

const month = "2027-01";
const payment = {
  vendor: "Studio", reference: "A", date: "2027-01-10", kind: "payment", currency: "USD", amount: "19.99",
  source: "Gmail message 1", evidence: "original", file: "attachments/receipt.pdf",
} as const;
const input = z.object(subscriptionInput);
const read = (name: string) => ({ name, bytes: Buffer.from(name) });
const pack = (entries: SubscriptionInput["entries"]) => subscriptionPack(input.parse({ month, entries }), 5000, read);

test("monthly review reconciles duplicate evidence, refunds and prior claims in exact currency units", () => {
  const result = pack([
    { ...payment, evidence: "bank_alert", source: "Bank", file: undefined, claimed: "3.10" },
    payment,
    { ...payment, reference: "B", source: "Work mail 2", file: "second.pdf", claimed: "19.99" },
    { ...payment, kind: "refund", amount: "1.90", file: "credit.pdf" },
    { ...payment, reference: "C", file: "another.pdf" },
    { ...payment, reference: "D", currency: "JPY", amount: "2500", file: "yen.png" },
    { ...payment, reference: "E", currency: "KWD", amount: "0.003", kind: "refund", evidence: "missing", file: undefined },
  ]);
  assert.ok(typeof result !== "string");
  assert.match(result.summary, /Gmail message 1.*duplicate.*3.10 already claimed.*2027-01-payment-1.pdf/);
  assert.match(result.summary, /Paid 59.97 · refunds 1.90 · already claimed 23.09 · awaiting receipts 0.00/);
  assert.match(result.summary, /Balance for review USD 34.98/);
  assert.match(result.summary, /Balance for review JPY 2500\n/);
  assert.match(result.summary, /Balance for review KWD -0.003/);
  assert.match(result.summary, /Find the credit note/);
  assert.doesNotMatch(result.summary, /bank alert only/);
  assert.deepEqual(result.files.slice(1).map((f) => f.bytes.toString()), [payment.file, "credit.pdf", "another.pdf", "yen.png"]);
  for (const file of result.files.slice(1)) assert.ok(result.summary.includes(file.name));
});

test("invalid or contradictory evidence and oversized packs yield no files", () => {
  for (const patch of [{ date: "2027-02-30" }, { amount: "-1" }, { amount: "1e3" }, { reference: "A\nB" }]) {
    assert.equal(input.safeParse({ month, entries: [{ ...payment, ...patch }] }).success, false);
  }
  for (const patch of [{ date: "2027-02-01" }, { currency: "ZZZ" }, { amount: "0.001" }, { claimed: "20" }, { kind: "refund", claimed: "1" }, { evidence: "bank_alert" }] as const) {
    assert.equal(typeof pack([{ ...payment, ...patch }]), "string");
  }
  assert.match(String(pack([payment, { ...payment, amount: "100" }])), /conflicting/);
  assert.match(String(pack([payment, { ...payment, reference: "other", claimed: payment.amount }])), /same original/);
  assert.match(String(subscriptionPack({ month, entries: [payment] }, 100, read)), /message limit/);
  assert.match(String(subscriptionPack({ month, entries: [payment] }, 100, () => "too big")), /message limit/);
});

test("a moved or unreadable copy does not hide another original or turn a gap into a payment", () => {
  const result = subscriptionPack({
    month,
    entries: [{ ...payment, file: "stale.pdf", source: "Drive" }, { ...payment, source: "Downloads" }],
    gaps: ["Check whether the other plan renewed"],
  }, 5000, (path) => {
    if (path === "stale.pdf") throw new Error("Unavailable");
    return read(path);
  });
  assert.ok(typeof result !== "string");
  assert.equal(result.files.length, 2);
  assert.match(result.summary, /Downloads.*duplicate excluded/);
  assert.match(result.summary, /Balance for review USD 19.99/);
  assert.match(result.summary, /Check whether the other plan renewed/);
});

test("all readable originals belong to one transaction even when only the first is attached", () => {
  const other = { ...payment, file: "second.pdf" };
  const copies = [payment, other, { ...payment, source: "Downloads" }];
  const result = pack(copies);
  assert.ok(typeof result !== "string");
  assert.deepEqual(result.files.slice(1).map((f) => f.bytes.toString()), [payment.file]);
  const reused = { ...other, reference: "B" };
  assert.match(String(pack([...copies, reused])), /same original/);
  assert.match(String(pack([reused, ...copies])), /same original/);
  assert.match(String(pack([payment, { ...other, claimed: payment.amount }, reused])), /same original/);
});

test("claimed receipts and extra copies are checked without spending attachment space", () => {
  const claimed = { ...payment, reference: "B", file: "claimed.pdf", claimed: payment.amount };
  const entries = [claimed, payment, { ...payment, file: "copy.pdf" }];
  const result = subscriptionPack({ month, entries }, 1000, (name, limit) => {
    const size = name === payment.file ? 50 : 1500;
    return size > limit ? "too big" : { name, bytes: Buffer.alloc(size, name) };
  });
  assert.ok(typeof result !== "string");
  assert.equal(result.files.length, 2);
  assert.equal(result.files[1].bytes.length, 50);
  assert.match(result.summary, /Balance for review USD 19.99/);
});

test("a fully refunded payment without a receipt leaves no amount or receipt to chase", () => {
  const result = pack([
    { ...payment, evidence: "bank_alert", file: undefined },
    { ...payment, kind: "refund", file: "credit.pdf" },
  ]);
  assert.ok(typeof result !== "string");
  assert.match(result.summary, /awaiting receipts 0.00\nBalance for review USD 0.00/);
  assert.doesNotMatch(result.summary, /Find the receipt/);
});

test("only linked refunds reduce the unclaimed amount awaiting a receipt", () => {
  const missing = { ...payment, claimed: "4.99", evidence: "missing", file: undefined } as const;
  const refund = { ...payment, reference: "R1", payment_reference: "A", kind: "refund", file: "credit.pdf", amount: "5.00" } as const;
  const result = pack([
    refund,
    { ...refund, reference: "R2", file: "credit2.pdf", amount: "2.00" },
    missing,
    { ...payment, vendor: "Other", kind: "refund", file: "prior.pdf", amount: "3.00" },
  ]);
  assert.ok(typeof result !== "string");
  assert.match(result.summary, /standalone refund/);
  assert.match(result.summary, /awaiting receipts 8.00\nBalance for review USD -3.00/);
  assert.match(result.summary, /Find the receipt/);
  assert.match(String(pack([missing, refund, { ...refund, payment_reference: "B" }])), /conflicting/);
  assert.match(String(pack([missing, { ...refund, amount: "20" }])), /exceed/);
});

test("an oversized extra copy identifies the source to omit", () => {
  const extra = { ...payment, source: "Archive", file: "archive.pdf" };
  const result = subscriptionPack({ month, entries: [payment, extra] }, 5000, (path) => path === extra.file ? "too big" : read(path));
  assert.match(String(result), /Archive for Studio · A exceeds the message limit. Omit that copy/);
});

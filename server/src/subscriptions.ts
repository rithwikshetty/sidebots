import { createHash } from "node:crypto";
import { extname } from "node:path";
import { z } from "zod";
import { MESSAGE_BYTES } from "./contract.ts";
import type { Upload } from "./store.ts";

export const subscriptionInstructions =
  "For monthly paid subscriptions and receipt packs use prepare_subscription_pack. Check list_facts and search_history for expected subscriptions, confirmed prior claims and source changes. Remember ongoing plans and source preferences with remember_fact. Use only explicitly approved folders and accounts. If receipts move, follow the person's latest directions and update the affected job via list_jobs and schedule_job by id. Even when a source fails, finish with the other approved sources and flag gaps. Never email or submit the pack. Only record claims the person confirms.";

const JOB_HEADER = "Prepare a monthly subscription review with prepare_subscription_pack. Check each approved source independently. If a source is unavailable or empty, continue with the rest and report gaps. A missing source is no reason to pause this job. Return the pack in chat for review only.\nApproved sources: ";

export function subscriptionJob(sources: string, what: string) {
  what = what.trim();
  while (what.startsWith(JOB_HEADER)) {
    const end = what.indexOf("\n", JOB_HEADER.length);
    what = end < 0 ? "" : what.slice(end + 1).trimStart();
  }
  return `${JOB_HEADER}${sources.replace(/[\r\n]+/g, ", ")}\n${what}`;
}

const label = z.string().trim().min(1).max(160).regex(/^[^\p{Cc}\u2028\u2029]+$/u);
const amount = z.string().regex(/^\d{1,12}(?:\.\d{1,4})?$/);
const entry = z.strictObject({
  vendor: label,
  reference: label.describe("Stable payment or refund ID. Use the same reference across accounts, receipts and alerts for the same transaction."),
  date: z.iso.date().describe("Date paid or refunded, not invoice due date"),
  kind: z.enum(["payment", "refund"]),
  payment_reference: label.optional().describe("For refunds tied to a payment in this pack, give that payment's reference. A matching reference for the same vendor and currency links automatically. Leave out for standalone refunds."),
  currency: z.string().regex(/^[A-Z]{3}$/),
  amount: amount.describe("Positive decimal in the original currency, including for refunds"),
  claimed: amount.optional().describe("Amount of this payment already claimed, only when confirmed. Preparing a pack does not count."),
  source: label.describe("Short evidence locator, such as a file name or mail account and message ID. Omit sensitive details."),
  evidence: z.enum(["original", "bank_alert", "missing"]),
  file: z.string().trim().min(1).optional().describe("Only for original vendor receipts or credit notes. Path to an inspected PDF, image, text or EML copy in your home folder."),
});

export const subscriptionInput = {
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  entries: z.array(entry).max(200).describe("Settled subscriptions and refunds in the month, including confirmed payments missing originals. Omit estimates, renewals due and unpaid invoices."),
  gaps: z.array(label).max(50).optional().describe("Expected subscriptions without proof of payment, uncertain matches or approved sources that could not be checked"),
};
export type SubscriptionInput = z.infer<z.ZodObject<typeof subscriptionInput>>;

const currencies = new Set(Intl.supportedValuesOf("currency"));
const TOO_BIG = "The pack exceeds the message limit. Prepare smaller groups of receipts.";

export function subscriptionPack(
  { month, entries, gaps = [] }: SubscriptionInput,
  room: number,
  read: (path: string, room: number) => Upload | "too big" | undefined,
) {
  const followUps = [...gaps];
  const receipts: Upload[] = [];
  const hashes = new Map<string, SubscriptionInput["entries"][number]>();
  const lines = [`Subscription review · ${month}`, "For review only. No claim submitted."];
  const transactions = Map.groupBy(entries, (e) => JSON.stringify([e.vendor.toLowerCase(), e.kind, e.reference]));
  const unique = [];
  for (const copies of transactions.values()) {
    const row = copies.find((e) => e.evidence === "bank_alert") ?? copies[0];
    if (!currencies.has(row.currency)) return `Check the currency for ${row.vendor} ${row.reference}.`;
    if (copies.some((e) => !e.date.startsWith(month))) return `Include only payments and refunds dated in ${month}.`;
    if (copies.some((e) => e.file && e.evidence !== "original")) return "Only attach original vendor documents. Leave the file off bank alerts and missing receipts.";
    const digits = new Intl.NumberFormat("en", { style: "currency", currency: row.currency }).resolvedOptions().maximumFractionDigits!;
    const units = (value: string) => {
      const [whole, fraction = ""] = value.split(".");
      return fraction.length > digits ? -1n : BigInt(whole + fraction.padEnd(digits, "0"));
    };
    const paid = units(row.amount);
    const claimed = units(copies.find((e) => e.claimed !== undefined)?.claimed ?? "0");
    if (paid <= 0n || claimed < 0n || claimed > paid || (row.kind === "refund" && claimed)) return `Check the ${row.currency} amount and prior claim for ${row.vendor} ${row.reference}.`;
    const paymentReference = copies.find((e) => e.payment_reference)?.payment_reference;
    if (row.kind === "payment" && paymentReference) return "Only refunds can link to a payment.";
    if (copies.some((e) => e.currency !== row.currency || units(e.amount) !== paid || (e.claimed !== undefined && units(e.claimed) !== claimed) || (e.payment_reference && e.payment_reference !== paymentReference))) {
      return `Resolve conflicting evidence for ${row.vendor} ${row.reference} before preparing the pack.`;
    }
    let evidence = row;
    let receipt: Upload | undefined;
    for (const copy of copies) {
      if (!copy.file) continue;
      if (!/\.(pdf|png|jpe?g|webp|heic|tiff?|txt|eml)$/i.test(copy.file)) return "Use PDF, PNG, JPEG, WebP, HEIC, TIFF, TXT or EML for an original.";
      let file;
      try {
        file = read(copy.file, MESSAGE_BYTES);
      } catch {
        continue;
      }
      if (file === "too big") return `The original from ${copy.source} for ${copy.vendor} · ${copy.reference} exceeds the message limit. Omit that copy or use a smaller original.`;
      if (!file?.bytes.length) continue;
      const hash = createHash("sha256").update(file.bytes).digest("hex");
      const owner = hashes.get(hash);
      if (owner && owner !== row) return `The same original appears under ${owner.vendor} · ${owner.reference} and ${row.vendor} · ${row.reference}. Resolve the duplicate before preparing the pack.`;
      hashes.set(hash, row);
      if (receipt || claimed === paid) continue;
      if (file.bytes.length > room) return TOO_BIG;
      evidence = copy;
      room -= file.bytes.length;
      receipt = file;
    }
    unique.push({ ...evidence, receipt, paid, claimed, digits, paymentReference, refunded: 0n, duplicates: copies.length - 1 });
  }

  for (const [currency, rows] of Map.groupBy(unique, (e) => e.currency)) {
    const digits = rows[0].digits;
    const money = (value: bigint): string => {
      if (value < 0n) return "-" + money(-value);
      const s = String(value).padStart(digits + 1, "0");
      return digits ? s.slice(0, -digits) + "." + s.slice(-digits) : s;
    };
    let payments = 0n;
    let refunds = 0n;
    let prior = 0n;
    let missing = 0n;
    for (const refund of rows) {
      if (refund.kind !== "refund") continue;
      const ref = refund.paymentReference ?? refund.reference;
      const payment = rows.find((e) => e.kind === "payment" && e.reference === ref && e.vendor.toLowerCase() === refund.vendor.toLowerCase());
      if (payment) {
        payment.refunded += refund.paid;
        if (payment.refunded > payment.paid) return `Refunds exceed the payment for ${payment.vendor} · ${ref}.`;
        refund.paymentReference = ref;
      } else if (refund.paymentReference) {
        return `No matching ${currency} payment for ${refund.vendor} · ${ref} in this pack. Check the refund link.`;
      }
    }
    lines.push("", currency);
    for (const row of rows) {
      const { vendor, reference, kind, date, paid, claimed } = row;
      const title = `${vendor} · ${reference}`;
      if (kind === "refund") refunds += paid;
      else payments += paid;
      prior += claimed;
      const details = [`${date} · ${title} · ${kind} ${money(paid)}`, row.source];
      if (kind === "refund") details.push(row.paymentReference ? `for payment ${row.paymentReference}` : "standalone refund");
      if (row.duplicates) details.push(`${row.duplicates} duplicate${row.duplicates === 1 ? "" : "s"} excluded`);
      if (claimed) details.push(`${money(claimed)} already claimed`);
      if (claimed < paid) {
        const file = row.receipt;
        if (file) {
          const name = `${month}-${kind}-${receipts.length + 1}${extname(file.name)}`;
          receipts.push({ name, bytes: file.bytes });
          details.push(name);
        } else if (paid > claimed + row.refunded) {
          if (kind === "payment") missing += paid - claimed - row.refunded;
          const reason = row.evidence === "bank_alert" ? "bank alert only" : "original missing or unreadable";
          details.push(reason);
          followUps.push(`Find the ${kind === "refund" ? "credit note" : "receipt"} for ${title} (${reason})`);
        }
      }
      lines.push(details.join(" · "));
    }
    lines.push(
      `Paid ${money(payments)} · refunds ${money(refunds)} · already claimed ${money(prior)} · awaiting receipts ${money(missing)}`,
      `Balance for review ${currency} ${money(payments - refunds - prior - missing)}`,
    );
  }
  if (!entries.length) lines.push("No confirmed transactions found.");
  if (followUps.length) lines.push("", "Follow up", ...followUps.map((item) => `- ${item}`));
  const summary = lines.join("\n");
  const bytes = Buffer.from(summary);
  if (bytes.length > room) return TOO_BIG;
  return { summary, files: [{ name: `Subscriptions-${month}.txt`, bytes }, ...receipts] };
}

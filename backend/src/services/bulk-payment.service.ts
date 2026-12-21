/**
 * Customer bulk payments (AR): one receipt from a party, allocated across that party's
 * outstanding invoices. Used for every customer and, for Amazon, as the settlement workflow
 * (Amazon Settlement and Bulk Payment Workflow): Finance checks the settlement in Seller
 * Central, waits for the bank credit, then records one payment under "Amazon India" here and
 * allocates it across the selected IN- invoices.
 *
 * - Fully paid invoices move to "paid", partly paid ones to "partially_paid"; the rest of their
 *   balance stays outstanding.
 * - Each invoice keeps a reference to every payment applied to it, and the payment record lists
 *   the invoices it paid, so the party ledger can be traced both ways.
 * - A marketplace invoice is payable only after Finance has finalized it.
 */
import * as db from "../dynamodb.js";
import * as Invoice from "../models/invoice.js";
import * as PurchaseInvoice from "../models/purchase-invoice.js";
import * as CDNote from "../models/credit-debit-note.js";
import { auditWrite } from "../models/audit-log.js";
import { allocatedNote } from "./customer-credit.service.js";
import * as BulkPayment from "../models/bulk-payment.js";
import { round2 } from "../lib/gst.js";
import { applyInvoicePayment } from "./marketplace-invoice.service.js";

export class BulkPaymentError extends Error {}

/** Sales invoices bulk payments may touch — mirrors the funding queue. */
export const AR_ELIGIBLE = new Set(["issued", "pending", "approved", "funded", "advanced", "overdue", "partially_paid"]);

/** True when an invoice can receive a customer payment. Marketplace (IN-) invoices need Finance's finalization first. */
export function isPayableSalesInvoice(inv: Invoice.Invoice): boolean {
  if (inv.marketplace) {
    return inv.marketplace.verification === "finalized" && ["pending", "overdue", "partially_paid"].includes(inv.status);
  }
  return AR_ELIGIBLE.has(inv.status) && Invoice.balanceOutstanding(inv) > 0;
}

export function computeLateDays(dueDate: string | null, closeDate: string): number {
  if (!dueDate) return 0;
  return Math.max(0, Math.round((new Date(closeDate).getTime() - new Date(dueDate).getTime()) / 86400000));
}

export type PaymentMode = "manual" | "fifo" | "two_pass_fifo";

export interface CustomerPaymentInput {
  clientId: string;
  /** List scope of the caller (undefined = shared portfolio). */
  scope?: string;
  debtorId: string;
  paymentDate: string;
  amount: number;
  useBalance?: boolean;
  mode: PaymentMode;
  selectedInvoiceIds?: string[];
  /** Manual mode: the amount the employee allocates to each selected invoice. */
  allocations?: { invoiceId: string; amount: number }[];
  settleCreditNoteIds?: string[];
  /** Bank UTR or other reference of the receipt. */
  reference?: string | null;
  actor: string;
}

type Closed = { id: string; invoiceNumber: string; amount: number; latePaymentDays: number };
type PartlyPaid = { id: string; invoiceNumber: string; amountPaid: number; remaining: number };
type Skipped = { id: string; invoiceNumber: string; reason: string };

/** Invoice fields after the rest of its balance is received. */
function closedInvoicePatch(inv: Invoice.Invoice, closeDate: string): Partial<Invoice.Invoice> {
  const balance = Invoice.balanceOutstanding(inv);
  return {
    status: "paid",
    amountReceived: round2((Number(inv.amountReceived) || 0) + balance),
    paidDate: closeDate,
    receiptDate: closeDate,
    lateDays: computeLateDays(inv.dueDate, closeDate),
  };
}

/** Invoice fields after part of its balance is received. */
function partlyPaidInvoicePatch(inv: Invoice.Invoice, amount: number, date: string): Partial<Invoice.Invoice> {
  return {
    status: "partially_paid",
    amountReceived: round2((Number(inv.amountReceived) || 0) + amount),
    receiptDate: date,
  };
}

/** DynamoDB allows at most 100 records in one transaction. */
const MAX_TRANSACTION_ITEMS = 100;

/** Read the manual allocations: one positive amount per selected invoice, never above its outstanding balance. */
function readAllocations(input: CustomerPaymentInput, open: Invoice.Invoice[], available: number) {
  const byId = new Map(open.map((inv) => [inv.id, inv]));
  const seen = new Set<string>();
  const rows = (input.allocations ?? []).map((row) => {
    const inv = byId.get(String(row?.invoiceId));
    const amount = round2(Number(row?.amount));
    if (!inv) throw new BulkPaymentError("An allocated invoice is not an outstanding invoice of this party");
    if (seen.has(inv.id)) throw new BulkPaymentError(`Invoice ${inv.invoiceNumber} is allocated twice`);
    seen.add(inv.id);
    const balance = round2(Invoice.balanceOutstanding(inv));
    if (!Number.isFinite(amount) || amount <= 0) throw new BulkPaymentError(`Enter a positive amount for invoice ${inv.invoiceNumber}`);
    if (amount > balance + 0.005) {
      throw new BulkPaymentError(`Invoice ${inv.invoiceNumber}: ₹${amount.toFixed(2)} is more than its outstanding ₹${balance.toFixed(2)}`);
    }
    return { inv, amount: Math.min(amount, balance), balance };
  });
  const total = round2(rows.reduce((sum, row) => sum + row.amount, 0));
  if (total > round2(available) + 0.005) {
    throw new BulkPaymentError(`Allocated ₹${total.toFixed(2)} is more than the ₹${round2(available).toFixed(2)} available`);
  }
  return rows.sort((a, b) => (a.inv.dueDate ?? "9999-12-31").localeCompare(b.inv.dueDate ?? "9999-12-31"));
}

/** Record one customer receipt and allocate it across the party's outstanding invoices. */
export async function processCustomerPayment(input: CustomerPaymentInput) {
  if (!(input.amount > 0)) throw new BulkPaymentError("Enter the amount received");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.paymentDate)) throw new BulkPaymentError("Enter the payment date");
  const reference = typeof input.reference === "string" && input.reference.trim() ? input.reference.trim().slice(0, 64) : null;

  // ── 0. One payment per bank reference (UTR) and party ──
  if (reference) {
    const ref = BulkPayment.normalizeReference(reference);
    const earlier = (await BulkPayment.list(input.scope)).find((p) =>
      p.debtorId === input.debtorId && p.reference && BulkPayment.normalizeReference(p.reference) === ref);
    if (earlier || await db.getItem(BulkPayment.referenceKey(input.debtorId, reference), undefined, true)) {
      throw new BulkPaymentError(`A payment with reference ${reference} is already recorded for this party` +
        (earlier ? ` (${earlier.paymentDate}, ₹${round2(Number(earlier.amount)).toFixed(2)})` : "") +
        ". Reverse that payment first if it was wrong.");
    }
  }

  // ── 1. Available amount (fresh cash + carried-forward leftovers) ──
  let availableAmount = input.amount;
  const consumedOld: BulkPayment.BulkPayment[] = [];
  if (input.useBalance) {
    const prev = (await BulkPayment.list(input.scope)).filter((p) => p.debtorId === input.debtorId && !p.proofId && Number(p.remaining) > 0);
    consumedOld.push(...prev);
    availableAmount += prev.reduce((s, p) => s + Number(p.remaining), 0);
  }

  // Resolve the debtor by ID. A credit never becomes a carried cash balance.
  const credits: { note: CDNote.CreditDebitNote; left: number; allocations: CDNote.CreditAllocation[] }[] = [];
  const noteIds = input.settleCreditNoteIds ?? [];
  if (new Set(noteIds).size !== noteIds.length) throw new BulkPaymentError("Duplicate credit note");
  for (const noteId of noteIds) {
    const note = await CDNote.get(noteId);
    const debtorId = note?.debtorId || (note?.invoiceId && (await Invoice.get(note.invoiceId))?.debtorId);
    if (!note || debtorId !== input.debtorId || !CDNote.availableCredit(note)) {
      throw new BulkPaymentError("Use available customer credit for this party only");
    }
    const left = CDNote.availableCredit(note);
    availableAmount += left;
    credits.push({ note, left, allocations: [] });
  }
  availableAmount = round2(availableAmount);

  // ── 2. Outstanding invoices of this party, oldest due first ──
  const openInvoices = (await Invoice.list(input.scope))
    .filter((i) => i.debtorId === input.debtorId && isPayableSalesInvoice(i))
    .sort((a, b) => (a.dueDate ?? "9999-12-31").localeCompare(b.dueDate ?? "9999-12-31"));

  const closed: Closed[] = [];
  const partiallyPaid: PartlyPaid[] = [];
  const skipped: Skipped[] = [];
  let remaining = availableAmount;
  const selectedIds = new Set(input.selectedInvoiceIds ?? []);

  // Nothing is written while allocating: each invoice's new fields are collected and saved at the end.
  const invoicePatches = new Map<string, { inv: Invoice.Invoice; patch: Partial<Invoice.Invoice>; amount: number }>();
  const fullClose = async (inv: Invoice.Invoice, closeDate: string) => {
    const balance = round2(Invoice.balanceOutstanding(inv));
    invoicePatches.set(inv.id, { inv, patch: closedInvoicePatch(inv, closeDate), amount: balance });
    closed.push({ id: inv.id, invoiceNumber: inv.invoiceNumber, amount: balance, latePaymentDays: computeLateDays(inv.dueDate, closeDate) });
    remaining = round2(remaining - balance);
  };
  const partPay = async (inv: Invoice.Invoice, amount: number, balance: number) => {
    invoicePatches.set(inv.id, { inv, patch: partlyPaidInvoicePatch(inv, amount, input.paymentDate), amount });
    partiallyPaid.push({ id: inv.id, invoiceNumber: inv.invoiceNumber, amountPaid: amount, remaining: round2(balance - amount) });
    remaining = round2(remaining - amount);
  };

  // ── 3. Allocate ──
  if (input.mode === "manual" && input.allocations?.length) {
    // The employee allocates the receipt across the invoices they selected.
    for (const row of readAllocations(input, openInvoices, availableAmount)) {
      if (row.amount >= row.balance - 0.005) await fullClose(row.inv, input.paymentDate);
      else await partPay(row.inv, row.amount, row.balance);
      selectedIds.add(row.inv.id);
    }
    for (const inv of openInvoices) {
      if (!selectedIds.has(inv.id)) skipped.push({ id: inv.id, invoiceNumber: inv.invoiceNumber, reason: "Not selected" });
    }
  } else if (input.mode === "manual") {
    for (const inv of openInvoices.filter((i) => selectedIds.has(i.id))) {
      if (remaining <= 0) break;
      const balance = round2(Invoice.balanceOutstanding(inv));
      if (remaining >= balance) await fullClose(inv, input.paymentDate);
      else await partPay(inv, remaining, balance);
    }
    for (const inv of openInvoices) {
      if (!selectedIds.has(inv.id)) skipped.push({ id: inv.id, invoiceNumber: inv.invoiceNumber, reason: "Not selected" });
    }
  } else {
    const passes = input.mode === "two_pass_fifo"
      ? [openInvoices.filter((inv) => inv.dueDate != null && inv.dueDate <= input.paymentDate),
        openInvoices.filter((inv) => inv.dueDate == null || inv.dueDate > input.paymentDate)]
      : [openInvoices];
    for (let p = 0; p < passes.length; p++) {
      for (const inv of passes[p]) {
        if (remaining <= 0) break;
        const balance = round2(Invoice.balanceOutstanding(inv));
        if (remaining >= balance) {
          // Future invoices pre-close on their due date → late days stay 0.
          const closeDate = input.mode === "two_pass_fifo" && p === 1 ? (inv.dueDate ?? input.paymentDate) : input.paymentDate;
          await fullClose(inv, closeDate);
        } else {
          skipped.push({ id: inv.id, invoiceNumber: inv.invoiceNumber,
            reason: input.mode === "fifo" ? "Insufficient funds (FIFO strict)" : `Insufficient funds (Pass ${p + 1})` });
        }
      }
    }
  }

  // Split each approved allocation into credit and cash. Only fresh money and
  // previous cash are eligible for carry-forward, not unused credit notes.
  const now = db.nowISO();
  const creditErrors: Array<{ id: string; error: string }> = [];
  const record = BulkPayment.build({
    clientId: input.clientId, debtorId: input.debtorId, amount: input.amount, paymentDate: input.paymentDate,
    remaining: 0, invoicesClosed: closed.length, closedInvoices: [], partialInvoices: [],
    creditNoteIds: [], mode: input.mode, reference, source: "bulk_payment",
  }, now);
  for (const entry of invoicePatches.values()) {
    const { inv, patch } = entry;
    let cash = entry.amount;
    for (const credit of credits) {
      const amount = round2(Math.min(cash, credit.left));
      if (amount <= 0) continue;
      credit.allocations.push({ invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, amount,
        appliedBy: input.clientId, appliedAt: now, paymentId: record.id });
      credit.left = round2(credit.left - amount);
      cash = round2(cash - amount);
    }
    if (cash < entry.amount) {
      patch.creditApplied = round2((inv.creditApplied || 0) + entry.amount - cash);
      patch.amountReceived = cash ? round2((inv.amountReceived || 0) + cash) : inv.amountReceived;
      if (!cash) patch.receiptDate = inv.receiptDate;
      entry.amount = cash;
    }
    if (!cash) continue;
    if (patch.status === "paid") record.closedInvoices.push({ id: inv.id, invoiceNumber: inv.invoiceNumber, amount: cash });
    else record.partialInvoices.push({ id: inv.id, invoiceNumber: inv.invoiceNumber, amountPaid: cash });
  }
  record.remaining = round2(Math.max(0, remaining - credits.reduce((s, c) => s + c.left, 0)));
  const usedCredits = credits.filter((credit) => credit.allocations.length);
  const settledCredits = record.creditNoteIds = usedCredits.map(({ note }) => note.id);
  if (usedCredits.length) record.creditAllocations = usedCredits.flatMap(({ note, allocations }) =>
    allocations.map(({ invoiceId, amount }) => ({ noteId: note.id, invoiceId, amount })));
  const writes: Parameters<typeof db.transactReplacements>[0] = [{ item: record, expected: null }];
  if (reference) {
    writes.push({ item: { pk: BulkPayment.referenceKey(input.debtorId, reference), sk: BulkPayment.referenceKey(input.debtorId, reference),
      paymentId: record.id, debtorId: input.debtorId, reference, createdAt: now }, expected: null });
  }
  for (const { inv, patch, amount } of invoicePatches.values()) {
    // Re-read the invoice so the saved record is complete and unchanged since it was allocated.
    const current = await db.getItem(`INVOICE#${inv.id}`, undefined, true) as Invoice.Invoice | null;
    if (!current || current.updatedAt !== inv.updatedAt) {
      throw new BulkPaymentError(`Invoice ${inv.invoiceNumber} changed while this payment was being recorded. Nothing was saved; refresh and try again.`);
    }
    writes.push({ expected: db.versionOf(current), item: {
      ...current, ...patch, updatedAt: db.nextVersion(current.updatedAt),
      ...(amount > 0 && { paymentRefs: [...(current.paymentRefs ?? []), { paymentId: record.id, date: input.paymentDate, amount, reference }] }),
    } });
  }
  for (const old of consumedOld) {
    writes.push({ expected: { updatedAt: old.updatedAt }, item: { ...old, remaining: 0, updatedAt: now } });
  }
  for (const { note, allocations } of usedCredits) {
    const item = allocatedNote(note, allocations, db.nextVersion(note.updatedAt));
    writes.push({ item, expected: db.versionOf(note) }, auditWrite({ userId: input.clientId, email: input.actor },
      "credit_note.applied", note.id, { entityRef: note.noteNumber, paymentId: record.id, allocations, appliedAmount: item.appliedAmount }, now));
  }
  if (writes.length > MAX_TRANSACTION_ITEMS) {
    throw new BulkPaymentError(`This payment touches ${writes.length} records; record it in parts of at most ${MAX_TRANSACTION_ITEMS - 10} invoices.`);
  }
  if (!await db.transactReplacements(writes)) {
    throw new BulkPaymentError("Another change to these invoices, balances or credit notes was saved at the same time. Nothing was saved; refresh and try again.");
  }

  // ── 6. Marketplace orders follow their invoice (paid → order closed). Re-running this is safe. ──
  const orderErrors: Array<{ invoiceId: string; error: string }> = [];
  for (const { inv } of invoicePatches.values()) {
    if (!inv.marketplace) continue;
    try {
      await applyInvoicePayment(inv.id, { paymentId: record.id, date: input.paymentDate }, input.actor);
    } catch (err: any) {
      orderErrors.push({ invoiceId: inv.id, error: err?.message ?? "Order not updated" });
    }
  }

  return { paymentId: record.id, amount: input.amount, remaining: record.remaining, reference, closed, partiallyPaid, skipped,
    settledCredits, creditErrors, orderErrors };
}

/** Undo a bulk payment: invoices return to their earlier balance, credit notes become available again. */
export async function reverseBulkPayment(paymentId: string, actor: string) {
  const payment = await BulkPayment.get(paymentId);
  if (!payment || payment.entityType !== "BulkPayment") throw new BulkPaymentError("Payment record not found");
  if (payment.proofId) throw new BulkPaymentError("This receipt is linked to verified proof. It cannot be removed from payment history.");
  const isSupplierPayment = payment.debtorId.startsWith("supplier_") || payment.debtorId.startsWith("vendor_");
  const today = db.todayDate();
  const reversedInvoices: string[] = [];
  const reversalErrors: Array<{ id: string; error: string }> = [];
  const restoredCreditNotes: string[] = [];
  const creditNoteErrors: Array<{ id: string; error: string }> = [];

  // Mixed settlements have independent cash and credit histories. Restore only
  // this payment's own allocations in one commit, leaving later credits intact.
  if (payment.creditAllocations?.length) {
    const writes: Parameters<typeof db.transactReplacements>[0] = [];
    const cash = new Map([...(payment.closedInvoices ?? []).map((i) => [i.id, i.amount] as const),
      ...(payment.partialInvoices ?? []).map((i) => [i.id, i.amountPaid] as const)]);
    const credits = new Map<string, number>();
    for (const line of payment.creditAllocations) {
      credits.set(line.invoiceId, round2((credits.get(line.invoiceId) || 0) + line.amount));
    }
    for (const id of new Set([...cash.keys(), ...credits.keys()])) {
      const inv = await Invoice.get(id);
      if (!inv) throw new BulkPaymentError("Linked invoice no longer exists");
      const received = round2((inv.amountReceived || 0) - (cash.get(id) || 0));
      const creditApplied = round2((inv.creditApplied || 0) - (credits.get(id) || 0));
      if (received < 0 || creditApplied < 0) throw new BulkPaymentError("Allocation history no longer matches the invoice");
      const status = received || creditApplied ? "partially_paid" : inv.dueDate < today ? "overdue" : inv.marketplace ? "pending" : "approved";
      writes.push({ item: { ...inv, amountReceived: received || null, creditApplied, status, paidDate: null,
        paymentRefs: (inv.paymentRefs ?? []).filter((ref) => ref.paymentId !== payment.id), updatedAt: db.nextVersion(inv.updatedAt) },
        expected: db.versionOf(inv) });
      reversedInvoices.push(id);
    }
    for (const id of payment.creditNoteIds) {
      const note = await CDNote.get(id);
      if (!note || note.status !== "applied") throw new BulkPaymentError("Review subsequent credit activity before reversing this payment");
      const allocations = (note.allocations ?? []).filter((a) => a.paymentId !== payment.id);
      const last = allocations.at(-1);
      const appliedAmount = round2(allocations.reduce((sum, a) => sum + a.amount, 0));
      writes.push({ item: { ...note, allocations, appliedAmount, status: appliedAmount ? "applied" : "approved",
        appliedInvoiceId: last?.invoiceId ?? null, appliedInvoiceNumber: last?.invoiceNumber ?? null,
        appliedAt: last?.appliedAt ?? null, updatedAt: db.nextVersion(note.updatedAt) }, expected: db.versionOf(note) });
      restoredCreditNotes.push(id);
    }
    // Move the retained payment out of both active indexes as well as the entity scan.
    writes.push({ item: { ...payment, entityType: "ReversedBulkPayment", gsi2pk: "ReversedBulkPayment",
      gsi1sk: `ReversedBulkPayment#${payment.createdAt}`, reversedBy: actor, updatedAt: db.nextVersion(payment.updatedAt) },
      expected: { updatedAt: payment.updatedAt, entityType: "BulkPayment" } },
      auditWrite({ userId: actor }, "credit_note.allocation_reversed", payment.id, { restoredCreditNotes, reversedInvoices }));
    if (!await db.transactReplacements(writes)) throw new BulkPaymentError("Settlement changed. Refresh before reversing.");
    if (payment.reference) await db.deleteItem(BulkPayment.referenceKey(payment.debtorId, payment.reference));
    return { success: true, paymentId, reversedInvoices, reversalErrors, restoredCreditNotes, creditNoteErrors };
  }

  const reverseOne = async (id: string, paidAmount: number): Promise<{ ok: boolean; error?: string }> => {
    if (isSupplierPayment) {
      const inv = await PurchaseInvoice.get(id);
      if (!inv) return { ok: false, error: "Purchase invoice not found" };
      const left = Math.max(0, (Number(inv.amountPaid) || 0) - paidAmount);
      if (left <= 0) await PurchaseInvoice.update(id, { amountPaid: 0, status: "approved_for_payment", paidDate: null });
      else await PurchaseInvoice.update(id, { amountPaid: left });
      return { ok: true };
    }
    const inv = await Invoice.get(id);
    if (!inv) return { ok: false, error: "Invoice not found" };
    const left = round2(Math.max(0, (Number(inv.amountReceived) || 0) - paidAmount));
    const paymentRefs = (inv.paymentRefs ?? []).filter((ref) => ref.paymentId !== payment.id);
    if (left <= 0) {
      const overdue = inv.dueDate != null && inv.dueDate < today;
      // A finalized marketplace invoice returns to Issued; other invoices to their funding-queue status.
      const status = inv.creditApplied ? "partially_paid" : overdue ? "overdue" : inv.marketplace ? "pending" : "approved";
      await Invoice.update(id, { status, amountReceived: null, paidDate: null, receiptDate: null, lateDays: null, paymentRefs });
    } else {
      await Invoice.update(id, { status: "partially_paid", amountReceived: left, paidDate: null, paymentRefs });
    }
    if (inv.marketplace) await applyInvoicePayment(id, { paymentId: payment.id, date: today, reversed: true }, actor);
    return { ok: true };
  };

  for (const ci of payment.closedInvoices ?? []) {
    const r = await reverseOne(ci.id, ci.amount);
    if (r.ok) reversedInvoices.push(ci.id);
    else reversalErrors.push({ id: ci.id, error: r.error ?? "Unknown error" });
  }
  for (const pi of payment.partialInvoices ?? []) {
    const r = await reverseOne(pi.id, pi.amountPaid);
    if (r.ok) reversedInvoices.push(pi.id);
    else reversalErrors.push({ id: pi.id, error: r.error ?? "Unknown error" });
  }
  for (const noteId of payment.creditNoteIds ?? []) {
    const note = await CDNote.get(noteId);
    if (!note) {
      creditNoteErrors.push({ id: noteId, error: "Credit note not found" });
      continue;
    }
    await CDNote.update(noteId, { status: "approved" });
    restoredCreditNotes.push(noteId);
  }
  await BulkPayment.remove(payment.id);
  // The bank reference can be used again once its payment is reversed.
  if (payment.reference) await db.deleteItem(BulkPayment.referenceKey(payment.debtorId, payment.reference));
  return { success: true, paymentId: payment.id, reversedInvoices, reversalErrors, restoredCreditNotes, creditNoteErrors };
}

const LEDGER_INVOICE_STATES = new Set(["issued", "pending", "approved", "funded", "advanced", "overdue", "partially_paid", "paid"]);

/**
 * Party ledger of a customer: invoices raised (debit), receipts and credit notes (credit) and the
 * running balance, each receipt with the invoices it paid.
 */
export async function partyLedger(debtorId: string, scope?: string) {
  const [invoices, payments, notes] = await Promise.all([Invoice.list(scope), BulkPayment.list(scope), CDNote.list(scope)]);
  const own = invoices.filter((inv) => inv.debtorId === debtorId && LEDGER_INVOICE_STATES.has(inv.status) &&
    (!inv.marketplace || inv.marketplace.verification === "finalized"));
  const ownIds = new Set(own.map((inv) => inv.id));
  type Entry = { date: string; type: "invoice" | "payment" | "receipt" | "credit_note" | "refund"; reference: string; detail: string;
    debit: number; credit: number; documentId: string; allocations?: { invoiceNumber: string; amount: number }[] };
  const entries: Entry[] = [];
  const bulkByInvoice = new Map<string, number>();
  for (const inv of own) {
    entries.push({ date: inv.issueDate, type: "invoice", reference: inv.invoiceNumber, documentId: inv.id,
      detail: `Invoice${inv.marketplace ? ` · Amazon order ${inv.marketplace.orderId}` : ""} · due ${inv.dueDate ?? "—"}`,
      debit: round2(Number(inv.amount) || 0), credit: 0 });
  }
  for (const p of payments.filter((pay) => pay.debtorId === debtorId && pay.source !== "proforma_advance")) {
    const allocations = [...(p.closedInvoices ?? []).map((c) => ({ invoiceNumber: c.invoiceNumber, amount: c.amount, id: c.id })),
      ...(p.partialInvoices ?? []).map((c) => ({ invoiceNumber: c.invoiceNumber, amount: c.amountPaid, id: c.id }))];
    for (const a of allocations) bulkByInvoice.set(a.id, round2((bulkByInvoice.get(a.id) ?? 0) + a.amount));
    entries.push({ date: p.paymentDate, type: "payment", reference: p.reference || `Payment ${p.id.slice(0, 8)}`, documentId: p.id,
      detail: allocations.length ? `Allocated to ${allocations.map((a) => a.invoiceNumber).join(", ")}` +
        (Number(p.remaining) > 0 ? ` · ₹${round2(Number(p.remaining)).toFixed(2)} unapplied` : "") : "Unapplied receipt",
      debit: 0, credit: round2(Number(p.amount) || 0), allocations: allocations.map(({ invoiceNumber, amount }) => ({ invoiceNumber, amount })) });
  }
  // Receipts recorded on a single invoice outside Bulk Payments.
  for (const inv of own) {
    const other = round2((Number(inv.amountReceived) || 0) - (bulkByInvoice.get(inv.id) ?? 0));
    if (other > 0.005) {
      entries.push({ date: inv.receiptDate ?? inv.paidDate ?? inv.issueDate, type: "receipt", reference: inv.invoiceNumber, documentId: inv.id,
        detail: "Receipt recorded on the invoice", debit: 0, credit: other, allocations: [{ invoiceNumber: inv.invoiceNumber, amount: other }] });
    }
  }
  for (const note of notes.filter((n) => n.kind === "credit" && (n.debtorId === debtorId || (!n.debtorId && n.invoiceId && ownIds.has(n.invoiceId))) &&
    ["approved", "applied", "refunded"].includes(n.status))) {
    entries.push({ date: note.approvedAt?.slice(0, 10) || note.noteDate, type: "credit_note", reference: note.noteNumber, documentId: note.id,
      detail: note.reason ?? "Credit note", debit: 0, credit: round2(Number(note.amount) || 0),
      allocations: note.allocations?.map(({ invoiceNumber, amount }) => ({ invoiceNumber, amount })) });
    if (note.status === "refunded" && (note.refund || note.marketplaceLinks?.refundReference)) {
      entries.push({ date: note.refund?.refundedAt.slice(0, 10) ?? note.updatedAt.slice(0, 10), type: "refund",
        reference: note.refund?.reference ?? note.marketplaceLinks!.refundReference, documentId: note.id,
        detail: `Refund of ${note.noteNumber}`, debit: note.refund?.amount ?? note.amount, credit: 0 });
    }
  }
  const order = { invoice: 0, credit_note: 1, receipt: 2, payment: 3, refund: 4 };
  entries.sort((a, b) => a.date.localeCompare(b.date) || order[a.type] - order[b.type]);
  let balance = 0;
  const rows = entries.map((entry) => {
    balance = round2(balance + entry.debit - entry.credit);
    return { ...entry, balance };
  });
  const outstanding = own.filter((inv) => inv.status !== "paid").map((inv) => ({ id: inv.id, invoiceNumber: inv.invoiceNumber,
    dueDate: inv.dueDate, status: inv.status, outstanding: round2(Invoice.balanceOutstanding(inv)) }));
  return {
    debtorId, entries: rows,
    totals: {
      invoiced: round2(rows.filter((r) => r.type === "invoice").reduce((s, r) => s + r.debit, 0)),
      refunds: round2(rows.filter((r) => r.type === "refund").reduce((s, r) => s + r.debit, 0)),
      received: round2(rows.filter((r) => r.type !== "credit_note").reduce((s, r) => s + r.credit, 0)),
      creditNotes: round2(rows.filter((r) => r.type === "credit_note").reduce((s, r) => s + r.credit, 0)),
      balance,
      outstandingOnInvoices: round2(outstanding.reduce((s, r) => s + r.outstanding, 0)),
      overdueInvoices: outstanding.filter((r) => r.dueDate && r.dueDate < db.todayDate()).length,
      unappliedPayments: round2(payments.filter((p) => p.debtorId === debtorId).reduce((s, p) => s + (Number(p.remaining) || 0), 0)),
    },
    outstanding,
  };
}

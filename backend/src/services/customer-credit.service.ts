/** A customer's credit is posted once at approval. Allocation only moves that
 * credit onto receivables. Neither operation is a payment or a cash refund. */
import { randomUUID } from "node:crypto";
import * as db from "../dynamodb.js";
import * as Invoice from "../models/invoice.js";
import * as Notes from "../models/credit-debit-note.js";
import { auditWrite, type WorkflowActor } from "../models/audit-log.js";
import { round2 } from "../lib/gst.js";

type Note = Notes.CreditDebitNote;
type Actor = WorkflowActor & { userId: string };
type Writes = Parameters<typeof db.transactReplacements>[0];

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

function admin(actor: Actor) {
  return actor.roles?.some((role) => ["factor_admin", "super_admin"].includes(role));
}

export function isCreator(note: Note, actor: Actor) {
  const creator = (note.createdBy || note.clientId).toLowerCase();
  return [actor.userId, actor.email].some((value) => value?.toLowerCase() === creator);
}

async function customer(note: Pick<Note, "invoiceId" | "debtorId" | "purchaseInvoiceId">) {
  const invoice = note.invoiceId
    ? await db.getItem(`INVOICE#${note.invoiceId}`, undefined, true) as Invoice.Invoice | null : null;
  if (note.invoiceId && (!invoice || ["draft", "cancelled", "rejected"].includes(invoice.status) ||
      (invoice.marketplace && invoice.marketplace.verification !== "finalized"))) {
    fail("Link the credit note to an issued invoice");
  }
  if (note.debtorId && invoice && invoice.debtorId !== note.debtorId) fail("Invoice belongs to a different customer");
  const id = invoice?.debtorId ?? note.debtorId;
  if (!id || note.purchaseInvoiceId || (!invoice && !await db.getItem(`DEBTOR#${id}`, undefined, true))) {
    fail("Select a customer or an issued sales invoice for this credit note");
  }
  return id;
}

export async function create(body: Partial<Note>, actor: Actor) {
  if (body.kind !== "credit" && body.kind !== "debit") fail("Choose a credit or debit note");
  const number = String(body.noteNumber ?? "").trim();
  const reason = String(body.reason ?? "").trim();
  if (!number) fail("Enter the note number");
  if (body.kind === "credit" && !reason) fail("Enter the reason for the credit");
  const status = body.status ?? "pending";
  if (!["draft", "pending"].includes(status)) fail("New notes must be drafts or pending approval");
  const debtorId = body.kind === "credit" ? await customer({
    debtorId: body.debtorId, invoiceId: body.invoiceId || null, purchaseInvoiceId: body.purchaseInvoiceId || null,
  }) : null;
  // No client-supplied approval, application, refund or marketplace metadata.
  return Notes.create({
    kind: body.kind, noteNumber: number, noteDate: body.noteDate, status, amount: Invoice.money(body.amount),
    reason, createdBy: actor.userId, clientId: actor.userId, debtorId,
    invoiceId: body.invoiceId, purchaseInvoiceId: body.purchaseInvoiceId, supplierId: body.supplierId,
    counterparty: body.counterparty, documents: body.documents, lineItems: body.lineItems,
    notes: body.notes, subtotal: body.subtotal, taxRate: body.taxRate, taxAmount: body.taxAmount,
    source: body.source === "generated" ? "generated" : "manual",
  }, actor);
}

async function save(original: Note, item: Note, actor: Actor, event: string, other: Writes = []) {
  const ok = await db.transactReplacements([
    ...other,
    { item, expected: db.versionOf(original) },
    auditWrite(actor, `${item.kind}_note.${event}`, item.id, {
      entityType: "credit_debit_note", entityRef: item.noteNumber, prevStatus: original.status,
      status: item.status, amount: item.amount, invoiceId: item.invoiceId, debtorId: item.debtorId,
      reason: item.rejectionReason || item.reason, createdBy: item.createdBy || item.clientId,
      approvedBy: item.approvedBy, approvedAt: item.approvedAt,
      allocations: item.allocations, refundId: item.refund?.id,
    }, item.updatedAt),
  ]);
  if (!ok) fail("The note or an invoice changed. Refresh before retrying.", 409);
  return item;
}

export async function decide(note: Note, status: string, actor: Actor, reason = "") {
  if (note.purchaseReturnId) fail("Review the linked purchase return instead", 409);
  const pending = ["pending", "issued"].includes(note.status);
  const at = db.nextVersion(note.updatedAt);
  const item = { ...note, createdBy: note.createdBy || note.clientId, updatedAt: at, status };
  if (status === "pending" || status === "cancelled") {
    if (!isCreator(note, actor) && !admin(actor)) fail("Only the creator or an admin may do this", 403);
    if (note.status !== "draft" && !(status === "cancelled" && pending)) fail("This note cannot be changed", 409);
    if (status === "cancelled") Object.assign(item, { cancelledBy: actor.userId, cancelledAt: at });
    return save(note, item, actor, status === "pending" ? "submitted" : "cancelled");
  }
  if (status !== "approved" && status !== "rejected") fail("Use the approval, allocation or refund action");
  if (!admin(actor) && !actor.roles?.includes("checker")) fail("A checker or administrator must review this note", 403);
  if (!pending) fail("This note is not pending approval", 409);
  if (status === "approved" && note.kind === "credit" && isCreator(note, actor)) {
    fail("You cannot approve a credit note you created. Ask another checker or administrator.", 403);
  }
  if (status === "rejected") {
    Object.assign(item, { rejectedBy: actor.userId, rejectedAt: at, rejectionReason: reason || "Rejected at review" });
  } else {
    if (note.kind === "credit") {
      item.debtorId = await customer(note);
      if (!item.reason?.trim()) item.reason = reason || fail("Enter a reason before approval");
      Invoice.money(item.amount);
    }
    Object.assign(item, { approvedBy: actor.userId, approvedAt: at, approvedByName: actor.email || actor.userId });
  }
  return save(note, item, actor, status);
}

export function allocatedNote(note: Note, rows: Notes.CreditAllocation[], at: string): Note {
  const total = round2(rows.reduce((sum, row) => sum + row.amount, 0));
  if (total <= 0 || total > Notes.availableCredit(note)) fail("Insufficient unapplied credit", 409);
  const allocations = [...(note.allocations ?? []), ...rows];
  return {
    ...note, status: "applied", allocations, appliedAmount: round2((note.appliedAmount || 0) + total),
    appliedInvoiceId: allocations.length === 1 ? rows[0].invoiceId : null,
    appliedInvoiceNumber: allocations.length === 1 ? rows[0].invoiceNumber : null,
    appliedAt: at, updatedAt: at,
  };
}

export async function apply(note: Note, input: { invoiceIds?: string[]; allocations?: Invoice.Allocation[] }, actor: Actor) {
  const available = Notes.availableCredit(note);
  if (!available) fail("No approved credit remains on this note", 409);
  const debtorId = await customer(note);
  const { rows } = await Invoice.planAllocation(debtorId, available, input);
  const at = db.nextVersion(note.updatedAt);
  const writes: Writes = [];
  const allocations = rows.map(({ invoice, amount }) => {
    const item = { ...invoice, creditApplied: round2((invoice.creditApplied || 0) + amount), updatedAt: db.nextVersion(invoice.updatedAt) };
    item.status = Invoice.paymentStatus(item);
    if (item.status === "paid") item.paidDate = at.slice(0, 10);
    writes.push({ item, expected: db.versionOf(invoice) });
    return { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, amount, appliedAt: at, appliedBy: actor.userId };
  });
  return save(note, { ...allocatedNote(note, allocations, at), debtorId }, actor, "applied", writes);
}

/** Record evidence of a completed external refund. Never initiate a money transfer. */
export async function recordRefund(note: Note, reference: string, actor: Actor) {
  if (note.marketplaceLinks) fail("Use the linked marketplace refund record");
  if (!reference || reference.length > 100) fail("Enter the completed refund transaction reference");
  const amount = Notes.availableCredit(note);
  if (amount <= 0 || note.refund) fail("There is no refundable credit on this note", 409);
  const debtorId = await customer(note);
  const at = db.nextVersion(note.updatedAt);
  const refund = { id: randomUUID(), reference, amount, refundedAt: at, recordedBy: actor.userId };
  const key = `CUSTOMER_REFUND#${debtorId}#${reference.toUpperCase()}`;
  return save(note, { ...note, debtorId, status: "refunded", refund, updatedAt: at }, actor, "refunded", [{
    item: { pk: key, sk: key, entityType: "CustomerRefund", ...refund, debtorId, noteId: note.id, createdAt: at },
    expected: null,
  }]);
}

/** Subtract only unallocated credit from open invoice balances. Applied credit
 * has already reduced those balances, and refunded credit is no longer owed. */
export function creditsByCustomer(invoices: Invoice.Invoice[], notes: Note[]) {
  const byInvoice = new Map(invoices.map((invoice) => [invoice.id, invoice.debtorId]));
  const totals = new Map<string, number>();
  for (const note of notes) {
    const id = note.debtorId || (note.invoiceId && byInvoice.get(note.invoiceId));
    const credit = Notes.availableCredit(note);
    if (id && credit) totals.set(id, round2((totals.get(id) || 0) + credit));
  }
  return totals;
}

export async function exposure(debtorId: string, excludeInvoice?: string) {
  const [invoices, notes] = await Promise.all([Invoice.list(), Notes.list()]);
  const open = invoices.filter((i) => i.debtorId === debtorId && i.id !== excludeInvoice &&
    !["paid", "cancelled", "rejected"].includes(i.status));
  const unapplied = creditsByCustomer(invoices, notes).get(debtorId) ?? 0;
  return round2(open.reduce((sum, inv) => sum + Invoice.balanceOutstanding(inv), 0) - unapplied);
}

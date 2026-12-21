/** One verification posts the receipt, payment, selected invoice allocations and
 * audit evidence together. The proof row is the idempotency key, including when
 * no bank reference was supplied. Later allocations update the same payment. */
import * as db from "../dynamodb.js";
import * as Receipt from "../models/payment-receipt.js";
import * as Invoice from "../models/invoice.js";
import * as Proforma from "../models/purchase-order.js";
import * as Payment from "../models/bulk-payment.js";
import { auditWrite, type WorkflowActor } from "../models/audit-log.js";
import { round2 } from "../lib/gst.js";
import { applyInvoicePayment } from "./marketplace-invoice.service.js";

interface Input {
  amountMode?: "full" | "other";
  otherAmount?: number | string;
  receiptDate?: string;
  paymentMode?: string;
  collectionAccount?: string;
  invoiceIds?: string[];
  allocations?: Invoice.Allocation[];
  unallocated?: boolean;
  version?: string;
}

type Actor = WorkflowActor & { userId: string };

function conflict(message: string): never {
  throw Object.assign(new Error(message), { status: 409 });
}

function replay(item: Receipt.PaymentReceipt) {
  return { item, replay: true };
}

export async function post(id: string, input: Input, actor: Actor, allocateOnly = false) {
  const proof = await Receipt.get(id);
  if (!proof) throw Object.assign(new Error("Payment proof not found"), { status: 404 });
  if (allocateOnly) {
    if (proof.status !== "verified" || !proof.paymentId || !proof.remaining || input.version !== proof.updatedAt) {
      conflict("This exception is no longer current. Refresh before allocating.");
    }
  } else if (proof.status !== "submitted") {
    if (proof.status === "verified" && proof.paymentId) return replay(proof);
    conflict("This proof has already been decided");
  }
  const mode = input.amountMode ?? "full";
  if (mode !== "full" && mode !== "other") throw new Error("Choose Full amount or Other amount");
  const amount = allocateOnly ? proof.recordedAmount! : Invoice.money(mode === "full" ? proof.amount : input.otherAmount);
  if (amount > proof.amount) throw new Error("The received amount cannot exceed the proof amount");
  const date = allocateOnly ? proof.receiptDate! : input.receiptDate ?? db.todayDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error("Choose a valid receipt date");
  }

  const invoice = proof.invoiceId ? await db.getItem(`INVOICE#${proof.invoiceId}`, undefined, true) as Invoice.Invoice | null : null;
  const advance = proof.proformaId && !proof.invoiceId ? await Proforma.get(proof.proformaId) : null;
  const debtorId = invoice?.debtorId || advance?.debtorId;
  if (!debtorId || (proof.debtorId && proof.debtorId !== debtorId) || (advance && advance.side !== "sales")) {
    throw new Error("The linked customer invoice or sales proforma could not be confirmed");
  }
  if (advance && (input.invoiceIds?.length || input.allocations?.length || input.unallocated)) {
    throw new Error("Proforma advances are reserved for the linked sales order");
  }
  if (input.unallocated && (allocateOnly || input.allocations?.length || input.invoiceIds?.length)) {
    throw new Error("Choose invoices or explicitly leave the payment unallocated");
  }
  const available = allocateOnly ? proof.remaining! : amount;
  const plan = advance || input.unallocated === true
    ? { rows: [], remaining: advance ? 0 : available }
    : await Invoice.planAllocation(debtorId, available, input);
  const status = plan.remaining === amount ? "unallocated" : plan.remaining ? "partially_allocated" : "fully_allocated";
  const at = db.nextVersion(proof.updatedAt);
  const reference = proof.utr?.trim() || null;
  const previous = allocateOnly
    ? await db.getItem(`BULK_PAYMENT#${proof.paymentId}`, undefined, true) as Payment.BulkPayment | null : null;
  if (allocateOnly && (!previous || previous.proofId !== proof.id || previous.remaining !== available || previous.debtorId !== debtorId)) {
    conflict("Payment allocation changed. Refresh before applying.");
  }
  const record = previous ?? Payment.build({
    clientId: proof.clientId, debtorId, amount, paymentDate: date, reference, mode: "manual",
    source: advance ? "proforma_advance" : "payment_proof", remaining: plan.remaining,
    invoicesClosed: 0, closedInvoices: [], partialInvoices: [], creditNoteIds: [],
  }, at);
  const writes: Parameters<typeof db.transactReplacements>[0] = [];
  if (!previous && reference) {
    const pk = Payment.referenceKey(debtorId, reference);
    writes.push({ item: { pk, sk: pk, paymentId: record.id, debtorId, reference, createdAt: at }, expected: null });
  }
  const allocations = [...(proof.allocations ?? [])];
  const delta = plan.rows.map(({ invoice: current, amount: paid }) => {
    const item = {
      ...current, amountReceived: round2((current.amountReceived ?? 0) + paid), receiptDate: date,
      paymentRefs: [...(current.paymentRefs ?? []), { paymentId: record.id, date, amount: paid, reference }],
      updatedAt: db.nextVersion(current.updatedAt),
    };
    item.status = Invoice.paymentStatus(item);
    if (item.status === "paid") {
      item.paidDate = date;
      if (item.dueDate) item.lateDays = Math.max(0, Math.round((Date.parse(date) - Date.parse(item.dueDate)) / 86_400_000));
      record.closedInvoices.push({ id: item.id, invoiceNumber: item.invoiceNumber, amount: paid });
    } else {
      record.partialInvoices.push({ id: item.id, invoiceNumber: item.invoiceNumber, amountPaid: paid });
    }
    writes.push({ item, expected: db.versionOf(current) });
    return { invoiceId: current.id, invoiceNumber: current.invoiceNumber, amount: paid };
  });
  allocations.push(...delta);
  const item: Receipt.PaymentReceipt = {
    ...proof, debtorId, status: "verified", recordedAmount: amount, paymentId: record.id, paymentStatus: "recorded",
    allocationStatus: status, allocations, remaining: plan.remaining, receiptDate: date, updatedAt: at,
    ...(!previous && {
      collectionAccount: input.collectionAccount?.trim() || null, paymentMode: input.paymentMode?.trim() || proof.paymentMode,
      verifiedBy: actor.email ?? actor.userId, verifiedAt: at,
    }),
  };
  if (!previous) {
    writes.push(
      auditWrite(actor, "payment.proof_verified", id, { proofAmount: proof.amount, amount, mode, paymentId: record.id }, at),
      auditWrite(actor, "payment.recorded", record.id, { amount, proofId: id, debtorId, receiptDate: date }, at),
    );
  }
  writes.push(
    { item, expected: db.versionOf(proof) },
    { item: { ...record, proofId: id, allocationStatus: status, invoicesClosed: record.closedInvoices.length,
      remaining: plan.remaining, updatedAt: at }, expected: previous ? { updatedAt: previous.updatedAt } : null },
    auditWrite(actor, "payment.allocation", record.id, { proofId: id, status, allocations: delta,
      proformaId: advance?.id, remaining: plan.remaining }, at),
  );
  if (!await db.transactReplacements(writes)) {
    const saved = await Receipt.get(id);
    if (!allocateOnly && saved?.status === "verified" && saved.paymentId) return replay(saved);
    conflict("This payment reference was already used or an invoice changed. Refresh before retrying.");
  }
  // External projections must not turn a committed payment into a second posting.
  for (const { invoice: source, amount: paid } of plan.rows) {
    try {
      if (source.marketplace) await applyInvoicePayment(source.id, { paymentId: record.id, date }, actor.email ?? actor.userId);
      const { syncInvoicePaymentToInflow } = await import("./cash-flow-sync.js");
      const updated = writes.find((w) => w.item.pk === source.pk)!.item;
      await syncInvoicePaymentToInflow(updated, paid);
    } catch {
      console.warn("Receipt projection needs reconciliation", record.id, source.id);
    }
  }
  return { item, replay: false };
}

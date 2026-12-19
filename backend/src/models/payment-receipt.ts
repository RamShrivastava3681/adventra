import { v4 as uuid } from "uuid";
import * as db from "../dynamodb.js";
import { auditWrite, type WorkflowActor } from "./audit-log.js";
import { money } from "./invoice.js";

/**
 * PaymentReceipt — Sales submits payment proof + UTR; Treasury verifies.
 * Sales can never mark money received (PDF-2 §6). One receipt links a
 * Proforma or Invoice (+ Sales Order) to a single verification decision.
 */

export type ReceiptStatus = "submitted" | "verified" | "rejected";

export interface PaymentReceipt {
  pk: string;
  sk: string;
  gsi1pk: string;
  gsi1sk: string;
  entityType: "PaymentReceipt";
  id: string;
  clientId: string;
  salesOrderId: string | null;
  salesOrderNumber: string | null;
  proformaId: string | null;
  proformaNumber: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  /** Submitted amount is evidence, not necessarily the money received. */
  amount: number;
  debtorId?: string | null;
  recordedAmount?: number;
  paymentId?: string;
  paymentStatus?: "recorded";
  allocationStatus?: "unallocated" | "partially_allocated" | "fully_allocated";
  allocations?: { invoiceId: string; invoiceNumber: string; amount: number }[];
  remaining?: number;
  utr: string | null;
  paymentMode: string | null;
  proofName: string | null;
  proofUrl: string | null;
  submittedBy: string | null;
  submittedAt: string;
  status: ReceiptStatus;
  receiptDate: string | null;
  collectionAccount: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  rejectReason: string | null;
  createdAt: string;
  updatedAt: string;
}

function key(id: string) {
  return { pk: `PAYRECEIPT#${id}`, sk: `PAYRECEIPT#${id}` };
}

export async function list(clientId?: string): Promise<PaymentReceipt[]> {
  if (clientId) {
    const { items } = await db.queryByGSI1(clientId, { entityType: "PaymentReceipt", limit: 500, reverse: true });
    return items as PaymentReceipt[];
  }
  return db.scanByType("PaymentReceipt", { limit: 2000 }) as Promise<PaymentReceipt[]>;
}

export async function get(id: string): Promise<PaymentReceipt | null> {
  const { pk, sk } = key(id);
  return db.getItem(pk, sk, true) as Promise<PaymentReceipt | null>;
}

export async function submit(data: {
  clientId: string;
  salesOrderId?: string | null;
  salesOrderNumber?: string | null;
  proformaId?: string | null;
  proformaNumber?: string | null;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  amount: number;
  utr?: string | null;
  paymentMode?: string | null;
  proofName?: string | null;
  proofUrl?: string | null;
  submittedBy: string;
  debtorId?: string | null;
}, actor?: WorkflowActor): Promise<PaymentReceipt> {
  if (data.proformaId && data.invoiceId) throw new Error("Link one proforma or one source invoice, not both");
  if (!data.proformaId && !data.invoiceId)
    throw new Error("Link the receipt to a Proforma or an Invoice");
  const id = uuid();
  const now = db.nowISO();
  const { pk, sk } = key(id);
  const item: PaymentReceipt = {
    pk,
    sk,
    gsi1pk: `CLIENT#${data.clientId}`,
    gsi1sk: `PaymentReceipt#${now}`,
    entityType: "PaymentReceipt",
    id,
    clientId: data.clientId,
    salesOrderId: data.salesOrderId || null,
    salesOrderNumber: data.salesOrderNumber || null,
    proformaId: data.proformaId || null,
    proformaNumber: data.proformaNumber || null,
    invoiceId: data.invoiceId || null,
    invoiceNumber: data.invoiceNumber || null,
    amount: money(data.amount),
    debtorId: data.debtorId ?? null,
    utr: data.utr?.trim() || null,
    paymentMode: data.paymentMode?.trim() || null,
    proofName: data.proofName || null,
    proofUrl: data.proofUrl || null,
    submittedBy: data.submittedBy,
    submittedAt: now,
    status: "submitted",
    receiptDate: null,
    collectionAccount: null,
    verifiedBy: null,
    verifiedAt: null,
    rejectReason: null,
    createdAt: now,
    updatedAt: now,
  };
  const saved = await db.transactReplacements([
    { item, expected: null },
    auditWrite(actor ?? { userId: data.clientId }, "payment.proof_submitted", id, {
      amount: item.amount, invoiceId: item.invoiceId, proformaId: item.proformaId,
    }, now),
  ]);
  if (!saved) throw new Error("Could not submit payment proof");
  return item;
}

export async function reject(id: string, reason: string, actor: WorkflowActor): Promise<PaymentReceipt> {
  const current = await get(id);
  if (!current) throw new Error("Receipt not found");
  if (current.status !== "submitted") throw new Error("Receipt is already decided");
  if (!reason?.trim()) throw new Error("A reason is required to reject payment proof");
  const at = db.nextVersion(current.updatedAt);
  const item: PaymentReceipt = {
    ...current, status: "rejected", rejectReason: reason.trim(),
    verifiedBy: actor.email ?? actor.userId ?? null, verifiedAt: at, updatedAt: at,
  };
  if (!await db.transactReplacements([
    { item, expected: db.versionOf(current) },
    auditWrite(actor, "payment.proof_rejected", id, { reason: item.rejectReason }, at),
  ])) throw new Error("Receipt is already decided");
  return item;
}

/** Total Treasury-verified amount linked to a proforma (never double-counts). */
export async function verifiedTotalForProforma(proformaId: string): Promise<number> {
  const items = await db.scanByType("PaymentReceipt", { limit: 2000 });
  return (items as PaymentReceipt[])
    .filter((r) => r.proformaId === proformaId && r.status === "verified")
    .reduce((s, r) => s + (Number(r.recordedAmount ?? r.amount) || 0), 0);
}

/** Total Treasury-verified amount linked to an invoice. */
export async function verifiedTotalForInvoice(invoiceId: string): Promise<number> {
  const items = await db.scanByType("PaymentReceipt", { limit: 2000 });
  return (items as PaymentReceipt[])
    .filter((r) => r.status === "verified")
    .reduce((s, r) => {
      if (!r.allocations) return s + (r.invoiceId === invoiceId ? Number(r.amount) || 0 : 0);
      return s + r.allocations.filter((a) => a.invoiceId === invoiceId).reduce((sum, a) => sum + a.amount, 0);
    }, 0);
}

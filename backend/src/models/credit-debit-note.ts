import { v4 as uuid } from "uuid";
import * as db from "../dynamodb.js";
import { auditWrite, type WorkflowActor } from "./audit-log.js";

export interface CreditDebitNote {
  pk: string; sk: string; gsi1pk: string; gsi1sk: string;
  entityType: "CreditDebitNote";
  id: string; clientId: string;
  kind: "credit" | "debit";
  createdBy?: string;
  debtorId?: string | null;
  allocations?: CreditAllocation[];
  refund?: { id: string; reference: string; amount: number; refundedAt: string; recordedBy: string };
  cancelledBy?: string;
  cancelledAt?: string;
  noteNumber: string; noteDate: string;
  amount: number; reason: string | null;
  status: string;
  invoiceId: string | null; purchaseInvoiceId: string | null;
  counterparty: string | null;
  /** Party id the note belongs to (supplier/vendor for purchase-side notes). */
  supplierId: string | null;
  /** Purchase return that raised this note (if any). */
  purchaseReturnId: string | null;
  purchaseReturnNumber: string | null;
  /** How much of this note has been applied to an invoice. */
  appliedAmount: number;
  appliedInvoiceId: string | null;
  appliedInvoiceNumber: string | null;
  appliedAt: string | null;
  lineItems: any[]; subtotal: number | null;
  taxRate: number; taxAmount: number;
  notes: string | null; documents: any[];
  source: string;
  createdAt: string; updatedAt: string;
  rejectedBy: string | null; rejectedAt: string | null; rejectionReason: string | null;
  approvedBy: string | null; approvedAt: string | null; approvedByName: string | null;
  /** Marketplace links (order, SO, invoice record, return, accepted qty, refund ref) for marketplace returns. */
  marketplaceLinks?: Record<string, any> | null;
}

export interface CreditAllocation {
  invoiceId: string;
  invoiceNumber: string;
  amount: number;
  appliedBy: string;
  appliedAt: string;
  paymentId?: string;
}

/** Legacy applied notes without a breakdown were applied in full. */
export function availableCredit(note: CreditDebitNote) {
  if (note.kind !== "credit" || !["approved", "applied"].includes(note.status)) return 0;
  if (note.status === "applied" && !note.appliedAmount) return 0;
  return Math.max(0, Math.round((Number(note.amount) - (Number(note.appliedAmount) || 0)) * 100) / 100);
}

export async function list(clientId?: string) {
  if (clientId) {
    const { items } = await db.queryByGSI1(clientId, { entityType: "CreditDebitNote", limit: 500, reverse: true });
    return items as CreditDebitNote[];
  }
  return db.scanByType("CreditDebitNote", { limit: 2000 }) as Promise<CreditDebitNote[]>;
}

export async function get(id: string) { return db.getItem(`CD_NOTE#${id}`, undefined, true) as Promise<CreditDebitNote | null>; }

type NoteInput = Partial<CreditDebitNote> & { clientId: string; kind: "credit" | "debit"; noteNumber: string; amount: number };

/** Build a note without writing it, so it can be committed in one transaction with its guards. */
export function buildNote(data: NoteInput, id: string, now: string): CreditDebitNote {
  const item: CreditDebitNote = {
    pk: `CD_NOTE#${id}`, sk: `CD_NOTE#${id}`,
    gsi1pk: `CLIENT#${data.clientId}`, gsi1sk: `CreditDebitNote#${now}`,
    entityType: "CreditDebitNote", id, clientId: data.clientId,
    createdBy: data.createdBy ?? data.clientId, debtorId: data.debtorId ?? null,
    kind: data.kind, noteNumber: data.noteNumber, noteDate: data.noteDate || db.todayDate(),
    amount: data.amount, reason: data.reason || null,
    status: data.status || "pending",
    invoiceId: data.invoiceId || null, purchaseInvoiceId: data.purchaseInvoiceId || null,
    counterparty: data.counterparty || null,
    supplierId: data.supplierId || null,
    purchaseReturnId: data.purchaseReturnId || null,
    purchaseReturnNumber: data.purchaseReturnNumber || null,
    appliedAmount: Number(data.appliedAmount) || 0,
    appliedInvoiceId: data.appliedInvoiceId || null,
    appliedInvoiceNumber: data.appliedInvoiceNumber || null,
    appliedAt: data.appliedAt || null,
    lineItems: data.lineItems || [], subtotal: data.subtotal || null,
    taxRate: data.taxRate || 0, taxAmount: data.taxAmount || 0,
    notes: data.notes || null, documents: data.documents || [],
    source: data.source || "manual",
    rejectedBy: null, rejectedAt: null, rejectionReason: null,
    approvedBy: null, approvedAt: null, approvedByName: null,
    marketplaceLinks: data.marketplaceLinks || null,
    createdAt: now, updatedAt: now,
  };
  return item;
}

export async function create(data: NoteInput, actor?: WorkflowActor) {
  const item = buildNote(data, uuid(), db.nowISO());
  const ok = await db.transactReplacements([
    { item, expected: null },
    auditWrite(actor ?? { userId: item.createdBy }, `${item.kind}_note.created`, item.id, {
      entityType: "credit_debit_note", entityRef: item.noteNumber, status: item.status, amount: item.amount,
      invoiceId: item.invoiceId, debtorId: item.debtorId, createdBy: item.createdBy, reason: item.reason,
    }, item.createdAt),
  ]);
  if (!ok) throw new Error("The note was not saved. Please retry.");
  return item;
}

export async function update(id: string, updates: Partial<CreditDebitNote>) {
  const patch: Record<string, any> = { updatedAt: db.nowISO() };
  const allowed = ["kind","noteNumber","noteDate","amount","reason","status","invoiceId","purchaseInvoiceId","counterparty","lineItems","subtotal","taxRate","taxAmount","notes","documents","supplierId","purchaseReturnId","purchaseReturnNumber","appliedAmount","appliedInvoiceId","appliedInvoiceNumber","appliedAt","rejectedBy","rejectedAt","rejectionReason","approvedBy","approvedAt","approvedByName","marketplaceLinks"];
  for (const k of allowed) { if ((updates as any)[k] !== undefined) patch[k] = (updates as any)[k]; }
  return db.updateItem(`CD_NOTE#${id}`, `CD_NOTE#${id}`, patch);
}

export async function remove(id: string) { return db.deleteItem(`CD_NOTE#${id}`); }

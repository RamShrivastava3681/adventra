/**
 * "Generate credit note" on the Returns tabs (Amazon and Flipkart).
 *
 * The employee enters how many units came back good and how many damaged; both are credited.
 *
 * - Order dispatched through WhizUnik: the entry completes its Return Request (receive + inspect).
 *   Good units go back to stock, damaged units to quarantine, and the Credit Note is raised
 *   against the WhizUnik invoice.
 * - Order shipped outside WhizUnik (it has no invoice and never left our stock): only a Credit Note
 *   is raised, on the marketplace's party. No stock moves.
 *
 * Every Credit Note is pending until a checker or admin other than its creator approves it.
 */
import { randomUUID } from "node:crypto";
import * as db from "../dynamodb.js";
import * as CreditDebitNote from "../models/credit-debit-note.js";
import * as Product from "../models/product.js";
import * as Returns from "../models/marketplace-return-request.js";
import { auditWrite } from "../models/audit-log.js";
import { amazonSellerSku, type GoodsSalesOrder } from "../models/goods-sales-order.js";
import { round2, splitGstInclusive } from "../lib/gst.js";
import { MarketplaceConflict, orderTimeline } from "./marketplace-order-store.js";
import { closeDocTasks, openDocTask } from "./marketplace-action-center.js";
import { CREDIT_NOTE_SOURCE, marketplaceParty } from "./marketplace-invoice.service.js";
import { inspectReturn, openReturnRequest, receiveReturn } from "./amazon-return-workflow.service.js";
import { amazonOrderLines } from "./marketplace-sales-orders.service.js";
import * as CustomerCredit from "./customer-credit.service.js";

type Channel = "Amazon" | "Flipkart";
const GST_RATES = [0, 5, 12, 18, 28, 40];
/** Return Requests the warehouse has not finished yet. */
const OPEN_REQUEST = ["RETURN_INITIATED", "WAREHOUSE_TASK_CREATED", "RETURN_IN_TRANSIT", "RECEIVED_AT_WAREHOUSE", "INSPECTION_PENDING"];
/** Amazon Easy Ship says the parcel is coming back, or has come back. */
const COMING_BACK = ["ReturningToSeller", "ReturnedToSeller"];
const counterKey = { pk: "DOC_COUNTER#MARKETPLACE_RETURNS", sk: "CNR" };
const ledgerPk = "MARKETPLACE_ORDER_CREDIT";

export interface ReturnRef { channel: Channel; orderId: string; orderItemId?: string | null }
export interface ReturnCreditLine { lineNo: number; goodQty: number; damagedQty: number; gstRate?: number | null }

export interface ReturnCreditPreview {
  channel: Channel;
  orderId: string;
  soNumber: string | null;
  invoiceNumber: string | null;
  /** The entry also puts good units back in stock and damaged units in quarantine. */
  movesStock: boolean;
  /** Why no Credit Note can be generated; null when it can. */
  blocked: string | null;
  /** Something the employee must check first. */
  warning: string | null;
  creditNotes: { id: string; noteNumber: string; amount: number; status: string }[];
  lines: { lineNo: number; sku: string; name: string; orderedQty: number; maxQty: number; unitPrice: number; gstRate: number | null }[];
}

export function parseReturnRef(input: any): ReturnRef {
  const channel = input?.channel;
  const orderId = String(input?.orderId ?? "").trim();
  if (channel !== "Amazon" && channel !== "Flipkart") throw new MarketplaceConflict("Choose an Amazon or Flipkart return");
  if (!orderId || orderId.length > 80) throw new MarketplaceConflict("The return has no order id");
  return { channel, orderId, orderItemId: String(input?.orderItemId ?? "").trim() || null };
}

/** The Sales Order of a return. A Flipkart order split into shipments has one per shipment ("-1", "-2", ...). */
async function findOrder({ channel, orderId, orderItemId }: ReturnRef): Promise<{ so: GoodsSalesOrder; ref: Record<string, any> } | null> {
  const read = async (key: string) => {
    const ref = await db.getItem(`MARKETPLACE_SO_REF#${channel}`, key, true);
    const so = ref?.salesOrderId ? ((await db.getItem(`GOODS_SO#${ref.salesOrderId}`, undefined, true)) as GoodsSalesOrder | null) : null;
    return ref && so && so.channel === channel && so.demo !== true ? { so, ref } : null;
  };
  const whole = await read(orderId);
  const isIts = (so: GoodsSalesOrder) => !orderItemId || !so.flipkart?.itemIds?.length || so.flipkart.itemIds.includes(orderItemId);
  if (channel === "Amazon" || (whole && isIts(whole.so))) return whole;
  for (let part = 1; part <= 20; part++) {
    const shipment = await read(`${orderId}-${part}`);
    if (!shipment) break;
    // Without its item ids a split shipment cannot be told apart, so it is not guessed.
    if (orderItemId && shipment.so.flipkart?.itemIds?.includes(orderItemId)) return shipment;
  }
  return null;
}

/** GST rate behind the tax Amazon reported on a GST-inclusive amount. */
function rateFromTax(amount: number, tax: number): number | null {
  if (!(tax > 0) || !(amount > tax)) return null;
  return GST_RATES.find((rate) => rate > 0 && Math.abs(tax - ((amount - tax) * rate) / 100) <= 0.06) ?? null;
}

/** What the customer paid per unit of each line (GST included, after discount) and its GST rate. */
async function pricedLines(so: GoodsSalesOrder) {
  // Amazon orders copied before 22 Dec 2026 hold prices without GST, so the item records come first.
  const items = so.channel === "Amazon" ? await amazonOrderLines(so.externalOrderId!) : [];
  return Promise.all(so.lines.map(async (line, index) => {
    const sku = amazonSellerSku(line) || line.sku || "";
    const orderedQty = Number(line.orderedQty) || 0;
    const at = items.findIndex((item) => item.sku === sku && item.quantity === orderedQty);
    const item = at < 0 ? null : items.splice(at, 1)[0];
    const paid = item && item.unitPrice > 0 ? round2(item.unitPrice * item.quantity - (item.discount ?? 0)) : round2(Number(line.lineTotal) || 0);
    const product = line.productId ? await Product.get(line.productId).catch(() => null) : null;
    const known = [item ? rateFromTax(paid, Number(item.tax) || 0) : null, line.gstRate, product?.gstRate]
      .find((rate) => rate !== null && rate !== undefined);
    return { lineNo: index + 1, productId: line.productId, sku, name: line.name, unit: line.unit, orderedQty, paid,
      hsnCode: (line as any).hsnCode ?? product?.hsnCode ?? null, gstRate: known === undefined ? null : Number(known) };
  }));
}

const isActive = (note: CreditDebitNote.CreditDebitNote) => !["rejected", "cancelled"].includes(note.status);

/** Credit Notes of an order without a WhizUnik invoice. A rejected or cancelled one frees its units again. */
async function orderLedger(soId: string) {
  const ledger = await db.getItem(ledgerPk, soId, true);
  const notes = (await Promise.all(((ledger?.noteIds ?? []) as string[]).map((id) => CreditDebitNote.get(id))))
    .filter((note): note is CreditDebitNote.CreditDebitNote => Boolean(note && isActive(note)));
  const credited = new Map<number, number>();
  for (const note of notes) for (const line of note.lineItems) credited.set(line.lineNo, (credited.get(line.lineNo) ?? 0) + Number(line.quantity));
  return { ledger, notes, credited };
}

const dispatchedHere = (so: GoodsSalesOrder) => so.marketplaceHold === "consumed" && Boolean(so.marketplaceDispatch);

async function returnState(ref: ReturnRef) {
  const found = await findOrder(ref);
  const preview: ReturnCreditPreview = { channel: ref.channel, orderId: ref.orderId, soNumber: null, invoiceNumber: null,
    movesStock: false, blocked: null, warning: null, creditNotes: [], lines: [] };
  if (!found) {
    preview.blocked = `This ${ref.channel} order is not in WhizUnik, so its price and items are not known. Raise the credit note in Finance.`;
    return { preview, so: null, priced: [], request: null, returnCount: 0 };
  }
  const { so, ref: record } = found;
  const priced = await pricedLines(so);
  preview.soNumber = so.soNumber;
  const own = ref.orderItemId && so.flipkart?.itemIds?.length ? so.flipkart.itemIds.indexOf(ref.orderItemId) + 1 : 0;
  const inScope = (lineNo: number) => !own || lineNo === own;
  let request: Returns.MarketplaceReturnRequest | null = null;
  let returnCount = 0;
  let remaining: (lineNo: number, orderedQty: number) => number;

  if (dispatchedHere(so)) {
    preview.movesStock = true;
    preview.invoiceNumber = so.marketplaceInvoice && so.marketplaceInvoice.status !== "cancelled" ? so.marketplaceInvoice.number : null;
    const requests = (await Returns.list(so.clientId)).filter((ret) => ret.salesOrderId === so.id);
    // A Flipkart return is one order item, so returns of the other items do not count.
    returnCount = requests.filter((ret) => ret.lines.some((line) => inScope(line.lineNo))).length;
    request = requests.find((ret) => OPEN_REQUEST.includes(ret.status) && ret.lines.some((line) => inScope(line.lineNo))) ?? null;
    preview.creditNotes = requests.filter((ret) => ret.creditNoteId).map((ret) => ({ id: ret.creditNoteId!, noteNumber: ret.creditNoteNumber!,
      amount: ret.creditNoteAmount ?? 0, status: ret.status === "COMPLETED" ? "approved" : "pending" }));
    const back = new Map<number, number>();
    for (const ret of requests) for (const line of ret.lines) back.set(line.lineNo, (back.get(line.lineNo) ?? 0) + line.acceptedQty + line.damagedQty);
    const open = request;
    remaining = (lineNo) => open ? open.lines.find((line) => line.lineNo === lineNo)?.quantity ?? 0
      : Math.max(0, (so.lines[lineNo - 1]?.dispatchedQty ?? 0) - (back.get(lineNo) ?? 0));
    if (!preview.invoiceNumber) preview.blocked = "This order has no WhizUnik invoice yet. Generate the invoice first.";
  } else {
    const { notes, credited } = await orderLedger(so.id);
    preview.creditNotes = notes.map(({ id, noteNumber, amount, status }) => ({ id, noteNumber, amount, status }));
    remaining = (lineNo, orderedQty) => Math.max(0, orderedQty - (credited.get(lineNo) ?? 0));
    if (so.status !== "fully_dispatched") {
      preview.blocked = so.status === "cancelled" ? "This order was cancelled, so there is nothing to credit."
        : "This order has not been shipped yet, so there is no return to credit.";
    }
  }
  preview.lines = priced.filter((line) => inScope(line.lineNo) && (!request || request.lines.some((row) => row.lineNo === line.lineNo)))
    .map((line) => ({ lineNo: line.lineNo, sku: line.sku, name: line.name, orderedQty: line.orderedQty,
      maxQty: remaining(line.lineNo, line.orderedQty), unitPrice: line.orderedQty ? round2(line.paid / line.orderedQty) : 0, gstRate: line.gstRate }));
  if (!preview.blocked && !preview.lines.some((line) => line.maxQty > 0)) {
    preview.blocked = "Every unit of this order already has a credit note or has been returned.";
  }
  if (!preview.blocked && !preview.movesStock && !preview.lines.some((line) => line.maxQty > 0 && line.unitPrice > 0)) {
    preview.blocked = `${ref.channel} has not sent the price of this order, so the amount cannot be calculated.`;
  }
  if (ref.channel === "Amazon" && !request && !COMING_BACK.includes(record.easyShipStatus ?? "")) {
    preview.warning = "Amazon has not confirmed this return. Generate the credit note only if the goods have come back.";
  }
  return { preview, so, priced, request, returnCount };
}

/** What the Credit Note form shows for a return. Reads only. */
export async function previewReturnCredit(ref: ReturnRef): Promise<ReturnCreditPreview> {
  return (await returnState(ref)).preview;
}

export async function generateReturnCreditNote(
  ref: ReturnRef, input: { lines?: ReturnCreditLine[]; reason?: string | null }, actor: string,
): Promise<{ noteNumber: string; amount: number; movedStock: boolean }> {
  const { preview, so, priced, request, returnCount } = await returnState(ref);
  if (preview.blocked || !so) throw new MarketplaceConflict(preview.blocked ?? "The order was not found");
  const seen = new Set<number>();
  const wanted = (Array.isArray(input.lines) ? input.lines : []).map((row) => {
    const line = preview.lines.find((candidate) => candidate.lineNo === Number(row?.lineNo));
    const goodQty = Number(row?.goodQty ?? 0);
    const damagedQty = Number(row?.damagedQty ?? 0);
    if (!line || seen.has(line.lineNo)) throw new MarketplaceConflict("Enter the returned quantity of the lines of this order only");
    if (![goodQty, damagedQty].every((qty) => Number.isSafeInteger(qty) && qty >= 0)) throw new MarketplaceConflict("Enter whole quantities");
    if (goodQty + damagedQty > line.maxQty) throw new MarketplaceConflict(`${line.sku}: at most ${line.maxQty} unit(s) can be credited`);
    seen.add(line.lineNo);
    return { ...line, goodQty, damagedQty, gstRate: line.gstRate ?? (row.gstRate ?? null) };
  }).filter((line) => line.goodQty + line.damagedQty > 0);
  if (!wanted.length) throw new MarketplaceConflict("Enter the good or damaged quantity that came back");
  const reason = String(input.reason ?? "").trim().slice(0, 200) || `${ref.channel} return`;

  if (preview.movesStock) {
    // The entry is the warehouse's receipt and inspection of the Return Request.
    let ret = request;
    if (!ret) {
      const opened = await openReturnRequest({ clientId: so.clientId, channel: ref.channel, amazonOrderId: so.externalOrderId!,
        // Same key as the Flipkart sync, so its later run finds this request instead of opening a second one.
        // The number keeps a repeated click on one request, and a later partial return on its own.
        sourceKey: `${ref.channel === "Flipkart" && ref.orderItemId ? `item-${ref.orderItemId}` : "returns-tab"}${returnCount ? `-${returnCount + 1}` : ""}`,
        source: "returns_tab", reason, items: wanted.map((line) => ({ sellerSku: line.sku, quantity: line.goodQty + line.damagedQty })) });
      ret = opened.request;
      if (!ret) throw new MarketplaceConflict(`The return could not be opened: ${opened.skipped}`);
      if (!OPEN_REQUEST.includes(ret.status)) throw new MarketplaceConflict(`Return ${ret.returnNumber} is already finished`);
    }
    if (!ret.receivedAt) await receiveReturn(ret.id, { note: reason }, actor);
    const pool = new Map<string, { good: number; damaged: number }>();
    for (const line of wanted) {
      const row = pool.get(line.sku) ?? { good: 0, damaged: 0 };
      pool.set(line.sku, { good: row.good + line.goodQty, damaged: row.damaged + line.damagedQty });
    }
    const lines = ret.lines.map((line) => {
      const left = pool.get(line.marketplaceSku) ?? { good: 0, damaged: 0 };
      const acceptedQty = Math.min(left.good, line.quantity);
      const damagedQty = Math.min(left.damaged, line.quantity - acceptedQty);
      left.good -= acceptedQty;
      left.damaged -= damagedQty;
      // Units of the request that did not come back get neither stock nor credit.
      return { lineNo: line.lineNo, acceptedQty, damagedQty, rejectedQty: line.quantity - acceptedQty - damagedQty };
    });
    const { request: done } = await inspectReturn(ret.id, { lines, note: reason, creditDamaged: true }, actor);
    if (!done.creditNoteNumber) throw new MarketplaceConflict(done.creditNoteSkipped ?? "The return was saved but no credit note was generated");
    return { noteNumber: done.creditNoteNumber, amount: done.creditNoteAmount ?? 0, movedStock: true };
  }

  const missing = wanted.find((line) => line.gstRate === null || !GST_RATES.includes(Number(line.gstRate)));
  if (missing) throw new MarketplaceConflict(`Choose the GST rate of ${missing.sku}`);
  const unpriced = wanted.find((line) => !(line.unitPrice > 0));
  if (unpriced) throw new MarketplaceConflict(`${unpriced.sku} has no price, so it cannot be credited`);
  const party = await marketplaceParty(ref.channel);
  for (let attempt = 0; attempt < 6; attempt++) {
    const [{ ledger, credited }, counter] = await Promise.all([orderLedger(so.id), db.getItem(counterKey.pk, counterKey.sk, true)]);
    const lineItems = wanted.map((line) => {
      const source = priced.find((row) => row.lineNo === line.lineNo)!;
      const quantity = line.goodQty + line.damagedQty;
      const left = line.orderedQty - (credited.get(line.lineNo) ?? 0);
      if (quantity > left) throw new MarketplaceConflict(`${line.sku}: at most ${left} unit(s) can be credited`);
      const amount = round2((source.paid * quantity) / line.orderedQty);
      const split = splitGstInclusive(amount, line.gstRate);
      return { lineNo: line.lineNo, productId: source.productId, sku: line.sku, name: line.name, unit: source.unit, hsnCode: source.hsnCode,
        quantity, goodQty: line.goodQty, damagedQty: line.damagedQty, unitPrice: line.unitPrice, gstRate: Number(line.gstRate),
        taxableValue: split.taxableValue, gstAmount: split.gstAmount, amount };
    });
    const sum = (key: "amount" | "taxableValue" | "gstAmount") => round2(lineItems.reduce((total, line) => total + line[key], 0));
    const amount = sum("amount");
    const rates = new Set(lineItems.map((line) => line.gstRate));
    const sequence = (Number(counter?.last) || 0) + 1;
    const now = db.nowISO();
    const id = randomUUID();
    const good = lineItems.reduce((total, line) => total + line.goodQty, 0);
    const damaged = lineItems.reduce((total, line) => total + line.damagedQty, 0);
    const note = CreditDebitNote.buildNote({
      clientId: so.clientId, createdBy: actor, kind: "credit", noteNumber: `CNR-${sequence}`, amount, status: "pending",
      reason: `${reason}: ${good} good, ${damaged} damaged`, debtorId: party.id, counterparty: party.name,
      lineItems, subtotal: sum("taxableValue"), taxRate: rates.size === 1 ? [...rates][0] : 0, taxAmount: sum("gstAmount"),
      notes: `${ref.channel} order ${so.externalOrderId} · Sales Order ${so.soNumber} · shipped outside WhizUnik: no WhizUnik invoice, no stock movement`,
      source: CREDIT_NOTE_SOURCE,
      marketplaceLinks: { channel: ref.channel, kind: "return", standalone: true, amazonOrderId: so.externalOrderId, 
        orderItemIds: so.flipkart?.itemIds?.length ? wanted.map((line) => so.flipkart!.itemIds[line.lineNo - 1]).filter(Boolean) : null,
        salesOrderId: so.id, salesOrderNumber: so.soNumber, invoiceId: null, returnId: null },
    }, id, now);
    const committed = await db.transactReplacements([
      { item: { ...counterKey, entityType: "DocumentCounter", series: "CNR", last: sequence, revision: String(sequence), updatedAt: now },
        expected: counter ? { revision: String(counter.revision) } : null },
      { item: { pk: ledgerPk, sk: so.id, entityType: "MarketplaceOrderCreditLedger", clientId: so.clientId,
        noteIds: [...((ledger?.noteIds ?? []) as string[]), id], revision: randomUUID(), updatedAt: now },
        expected: ledger ? { revision: String(ledger.revision) } : null },
      { item: note, expected: null },
      auditWrite({ userId: actor }, "credit_note.created", id, { entityType: "credit_debit_note", entityRef: note.noteNumber,
        reason: note.reason, createdBy: actor, amount, status: note.status }, now),
      orderTimeline(so, now, `Credit Note ${note.noteNumber} for ₹${amount.toFixed(2)} generated from the Returns tab (${note.reason}). Sent for checker or admin review.`, { actor }),
    ]);
    if (!committed) continue;
    await openDocTask({ clientId: so.clientId, docType: "marketplace_credit_note", docId: id, docNumber: note.noteNumber,
      orderId: so.externalOrderId!, stage: "review_credit_note", ownerRole: "checker", status: "pending", amount,
      action: `Review Credit Note ${note.noteNumber} for ${ref.channel} order ${so.externalOrderId}`,
      linkedDocs: [{ type: "sales_order", id: so.id, number: so.soNumber }] }, actor);
    return { noteNumber: note.noteNumber, amount, movedStock: false };
  }
  throw new MarketplaceConflict("The credit note could not be saved because the order changed. Retry.");
}

/** Reject a Credit Note that has no Return Request behind it; its units can then be credited again. */
export async function rejectStandaloneNote(note: CreditDebitNote.CreditDebitNote, actor: Parameters<typeof CustomerCredit.decide>[2], reason: string) {
  const rejected = await CustomerCredit.decide(note, "rejected", actor, reason);
  await closeDocTasks("marketplace_credit_note", note.id, "Credit Note rejected", actor.email ?? actor.userId);
  return rejected;
}

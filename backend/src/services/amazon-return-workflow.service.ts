/**
 * Amazon return workflow (plan v1.3 §11).
 *
 *   RETURN_INITIATED → WAREHOUSE_TASK_CREATED → RETURN_IN_TRANSIT → RECEIVED_AT_WAREHOUSE →
 *   INSPECTION_PENDING → ACCEPTED / REJECTED → CREDIT_NOTE_GENERATED → COMPLETED
 *
 * - A return is detected from Amazon (returns report, an Easy Ship parcel returning to the
 *   seller, or a cancellation after dispatch) and becomes one Return Request per Amazon return,
 *   linked to the Amazon Order ID, the Sales Order and the WhizUnik invoice.
 * - The warehouse receives and inspects it. Only inspected, accepted units go back to
 *   available stock; damaged units go to the quarantine location; rejected units move no stock.
 * - The Credit Note is generated only after that inspection, for the accepted quantity,
 *   against the original invoice.
 * - Stock movements use IDs derived from the return and its line, and a per-order ledger
 *   caps what can come back at what was dispatched, so neither a retry nor a second return
 *   can credit inventory or raise a Credit Note twice.
 */
import { randomUUID } from "node:crypto";
import * as db from "../dynamodb.js";
import { config } from "../config.js";
import * as Locations from "../models/stock-location.js";
import { buildMovement } from "../models/stock-movement.js";
import { amazonSellerSku, type GoodsSalesOrder } from "../models/goods-sales-order.js";
import { queueChannelUpdates } from "../models/inventory-channel-update.js";
import * as Returns from "../models/marketplace-return-request.js";
import type { MarketplaceReturnRequest, ReturnLine, ReturnSource, ReturnWorkflowStatus } from "../models/marketplace-return-request.js";
import { parseAmazonReportTable } from "../lib/amazon-report-parser.js";
import { amazonSpApi } from "./amazon-spapi.service.js";
import { MarketplaceConflict, nextTimestamp, orderTimeline, type OrderWrite } from "./marketplace-order-store.js";
import { closeDocTasks, openDocTask } from "./marketplace-action-center.js";
import { clearOrderException, raiseOrderException } from "./marketplace-exceptions.js";
import { createMarketplaceCreditNote, reviewMarketplaceCreditNote } from "./marketplace-invoice.service.js";

const RETURNS_REPORT = "GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE";
const guardPk = (clientId: string) => `MARKETPLACE_RETURN_KEY#${clientId}`;
const ledgerPk = (clientId: string) => `MARKETPLACE_RETURN_LEDGER#${clientId}`;

type Step = { status: ReturnWorkflowStatus; note: string | null };

function withSteps(ret: MarketplaceReturnRequest, now: string, by: string, steps: Step[]): Pick<MarketplaceReturnRequest, "status" | "history"> {
  return {
    status: steps[steps.length - 1].status,
    history: [...ret.history, ...steps.map((step) => ({ status: step.status, at: now, by, note: step.note }))],
  };
}

type ReturnChange = { patch: Partial<MarketplaceReturnRequest>; writes?: OrderWrite[] } | null;

async function mutateReturn(
  id: string,
  change: (ret: MarketplaceReturnRequest, now: string) => ReturnChange | Promise<ReturnChange>,
): Promise<{ request: MarketplaceReturnRequest; changed: boolean }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const ret = await Returns.get(id, true);
    if (!ret) throw new MarketplaceConflict("Return request not found");
    const now = nextTimestamp(ret.updatedAt);
    const result = await change(ret, now);
    if (!result) return { request: ret, changed: false };
    const request: MarketplaceReturnRequest = { ...ret, ...result.patch, updatedAt: now };
    if (await db.transactReplacements([{ item: request, expected: { updatedAt: ret.updatedAt } }, ...(result.writes ?? [])])) {
      return { request, changed: true };
    }
  }
  throw new MarketplaceConflict("The return changed while saving. Refresh and retry.");
}

/** Location for damaged or defective returned units. It is separate from every sellable warehouse. */
export async function quarantineLocation(clientId: string): Promise<{ id: string; name: string }> {
  const locations = await Locations.list(clientId);
  const found = locations.find((l) => l.clientId === clientId && l.status === "active" && /quarantine|damaged|inspection/i.test(l.name));
  if (found) return { id: found.id, name: found.name };
  const created = await Locations.create({ clientId, name: "Returns Quarantine (damaged, not sellable)", locationType: "other_warehouse" });
  return { id: created.id, name: created.name };
}

async function orderFor(clientId: string, amazonOrderId: string, channel: "Amazon" | "Flipkart" = "Amazon"): Promise<GoodsSalesOrder | null> {
  const ref = await db.getItem(`MARKETPLACE_SO_REF#${channel}`, amazonOrderId, true);
  const so = ref?.salesOrderId ? ((await db.getItem(`GOODS_SO#${ref.salesOrderId}`, undefined, true)) as GoodsSalesOrder | null) : null;
  return so && so.clientId === clientId && so.channel === channel && so.demo !== true ? so : null;
}

const returnTimeline = (ret: Pick<MarketplaceReturnRequest, "salesOrderId" | "clientId" | "soNumber">, now: string, text: string, actor?: string | null) =>
  orderTimeline({ id: ret.salesOrderId, clientId: ret.clientId, soNumber: ret.soNumber }, now, text, { actor });

export interface ReturnDetection {
  clientId: string;
  /** Marketplace of the order (default Amazon). For Flipkart, amazonOrderId is the Sales Order's Flipkart shipment key. */
  channel?: "Amazon" | "Flipkart";
  amazonOrderId: string;
  /** Identifies the Amazon return: its RMA ID, "rto" for a parcel returning to the seller, "cancel" for a cancellation after dispatch. */
  sourceKey: string;
  source: ReturnSource;
  amazonReturnId?: string | null;
  reason?: string | null;
  amazonStatus?: string | null;
  trackingId?: string | null;
  carrier?: string | null;
  /** Returned units by Amazon seller SKU. Omitted = the whole order is coming back. */
  items?: { sellerSku: string; quantity: number }[];
  /** Amazon reports the parcel is already on its way back. */
  inTransit?: boolean;
}

/** Units of the order that the detection says are coming back, by Sales Order line. */
function returnLines(so: GoodsSalesOrder, items: ReturnDetection["items"]): ReturnLine[] {
  const line = (index: number, quantity: number): ReturnLine => ({
    lineNo: index + 1, productId: so.lines[index].productId, sku: so.lines[index].sku,
    marketplaceSku: amazonSellerSku(so.lines[index]), name: so.lines[index].name, unit: so.lines[index].unit,
    quantity, acceptedQty: 0, damagedQty: 0, rejectedQty: 0, condition: null, note: null,
  });
  if (!items) return so.lines.map((_, index) => line(index, so.lines[index].dispatchedQty)).filter((row) => row.quantity > 0);
  const remaining = so.lines.map((row) => row.dispatchedQty);
  const taken = so.lines.map(() => 0);
  for (const item of items) {
    let quantity = Math.floor(Number(item.quantity) || 0);
    so.lines.forEach((row, index) => {
      if (quantity <= 0 || amazonSellerSku(row) !== item.sellerSku) return;
      const take = Math.min(quantity, remaining[index]);
      remaining[index] -= take;
      taken[index] += take;
      quantity -= take;
    });
  }
  return taken.map((quantity, index) => line(index, quantity)).filter((row) => row.quantity > 0);
}

/**
 * Create the Return Request for a return Amazon reported, or refresh the one that already
 * exists for it. The warehouse task is created with it.
 */
export async function openReturnRequest(detection: ReturnDetection): Promise<{ request: MarketplaceReturnRequest | null; created: boolean; skipped?: string }> {
  const { clientId, amazonOrderId } = detection;
  const market = detection.channel ?? "Amazon";
  const guardSk = market === "Amazon" ? `${amazonOrderId}#${detection.sourceKey}` : `${market}#${amazonOrderId}#${detection.sourceKey}`;
  const known = await db.getItem(guardPk(clientId), guardSk, true);
  if (known?.returnId) {
    const request = await refreshFromAmazon(known.returnId, detection);
    return { request, created: false };
  }
  const so = await orderFor(clientId, amazonOrderId, market);
  const skip = async (message: string) => {
    await raiseOrderException({ clientId, order: amazonOrderId, reason: "ReturnException",
      message: `${market} return ${detection.amazonReturnId ?? detection.sourceKey}: ${message}`, owner: "Ecommerce" });
    return { request: null, created: false, skipped: message };
  };
  if (!so) return skip(`no WhizUnik Sales Order exists for this ${market} order`);
  if (so.marketplaceHold !== "consumed" || !so.marketplaceDispatch || !so.dispatchLocation) {
    return skip("the order was not dispatched through WhizUnik, so the return must be handled manually");
  }
  const lines = returnLines(so, detection.items);
  if (!lines.length) return skip("the returned SKUs do not match the dispatched order lines");
  const location = await Locations.get(so.dispatchLocation);
  for (let attempt = 0; attempt < 4; attempt++) {
    const ledger = await db.getItem(ledgerPk(clientId), so.id, true);
    const sequence = (Number(ledger?.count) || 0) + 1;
    const id = randomUUID();
    const now = db.nowISO();
    const request: MarketplaceReturnRequest = {
      ...Returns.returnKey(id), gsi1pk: `CLIENT#${clientId}`, gsi1sk: `MarketplaceReturnRequest#${now}`,
      entityType: "MarketplaceReturnRequest", id, clientId, channel: market,
      returnNumber: `RET-${amazonOrderId}-${sequence}`, source: detection.source,
      amazonReturnId: detection.amazonReturnId ?? null, amazonOrderId, salesOrderId: so.id, soNumber: so.soNumber,
      invoiceId: so.marketplaceInvoice && so.marketplaceInvoice.status !== "cancelled" ? so.marketplaceInvoice.id : null,
      invoiceNumber: so.marketplaceInvoice && so.marketplaceInvoice.status !== "cancelled" ? so.marketplaceInvoice.number : null,
      dispatchId: so.marketplaceDispatch.id, locationId: so.dispatchLocation, locationName: location?.name ?? so.dispatchLocation,
      status: "RETURN_INITIATED", reason: detection.reason ?? null, amazonStatus: detection.amazonStatus ?? null,
      trackingId: detection.trackingId ?? null, carrier: detection.carrier ?? null, lines,
      receivedAt: null, receivedBy: null, inspectedAt: null, inspectedBy: null, inspectionNote: null,
      creditNoteId: null, creditNoteNumber: null, creditNoteAmount: null, creditNoteSkipped: null,
      movementIds: [], completedAt: null,
      history: [{ status: "RETURN_INITIATED", at: now, by: `${market} sync`, note: `Detected from ${market} (${detection.source.replace(/_/g, " ")})` }],
      createdAt: now, updatedAt: now,
    };
    const committed = await db.transactReplacements([
      { item: { pk: guardPk(clientId), sk: guardSk, entityType: "MarketplaceReturnRef", clientId, returnId: id, createdAt: now }, expected: null },
      { item: { pk: ledgerPk(clientId), sk: so.id, entityType: "MarketplaceReturnLedger", clientId, salesOrderId: so.id,
        count: sequence, returned: ledger?.returned ?? {}, revision: randomUUID(), updatedAt: now },
        expected: ledger ? { revision: String(ledger.revision) } : null },
      { item: request, expected: null },
      returnTimeline(request, now, `Return Request ${request.returnNumber} created from ${market} for ${lines.reduce((sum, row) => sum + row.quantity, 0)} unit(s)` +
        `${request.invoiceNumber ? `, against invoice ${request.invoiceNumber}` : ""}. Reason: ${request.reason ?? `not supplied by ${market}`}.`),
    ]);
    if (!committed) {
      // Lost to a concurrent detection of the same return: use that request.
      const raced = await db.getItem(guardPk(clientId), guardSk, true);
      if (raced?.returnId) return { request: await Returns.get(raced.returnId, true), created: false };
      continue;
    }
    return { request: await ensureWarehouseTask(request.id, detection.inTransit === true), created: true };
  }
  throw new MarketplaceConflict("The return could not be recorded because the order changed. Retry.");
}

/** Create the warehouse task and move the request forward. Repeatable after an interrupted run. */
async function ensureWarehouseTask(returnId: string, inTransit: boolean): Promise<MarketplaceReturnRequest> {
  const current = await Returns.get(returnId, true);
  if (!current) throw new MarketplaceConflict("Return request not found");
  if (["RETURN_INITIATED", "WAREHOUSE_TASK_CREATED", "RETURN_IN_TRANSIT"].includes(current.status)) {
    await openDocTask({ clientId: current.clientId, docType: "marketplace_return", docId: current.id, docNumber: current.returnNumber,
      orderId: current.amazonOrderId, stage: "receive_return", ownerRole: "warehouse", status: current.status,
      action: `Track return ${current.returnNumber} and confirm when it reaches the warehouse`,
      linkedDocs: [{ type: "sales_order", id: current.salesOrderId, number: current.soNumber }] });
  }
  const { request } = await mutateReturn(returnId, (ret, now) => {
    const steps: Step[] = [];
    if (ret.status === "RETURN_INITIATED") steps.push({ status: "WAREHOUSE_TASK_CREATED", note: "Warehouse return task created" });
    if (inTransit && ["RETURN_INITIATED", "WAREHOUSE_TASK_CREATED"].includes(ret.status)) {
      steps.push({ status: "RETURN_IN_TRANSIT", note: `${ret.channel ?? "Amazon"} reports the return is on its way to the warehouse` });
    }
    return steps.length ? { patch: withSteps(ret, now, `${ret.channel ?? "Amazon"} sync`, steps) } : null;
  });
  return request;
}

/** A later Amazon update for a known return: tracking details and the in-transit step. */
async function refreshFromAmazon(returnId: string, detection: ReturnDetection): Promise<MarketplaceReturnRequest> {
  await ensureWarehouseTask(returnId, false);
  const { request } = await mutateReturn(returnId, (ret, now) => {
    const patch: Partial<MarketplaceReturnRequest> = {};
    if (detection.trackingId && detection.trackingId !== ret.trackingId) patch.trackingId = detection.trackingId;
    if (detection.carrier && detection.carrier !== ret.carrier) patch.carrier = detection.carrier;
    if (detection.amazonStatus && detection.amazonStatus !== ret.amazonStatus) patch.amazonStatus = detection.amazonStatus;
    if (detection.inTransit && ret.status === "WAREHOUSE_TASK_CREATED") {
      Object.assign(patch, withSteps(ret, now, `${ret.channel ?? "Amazon"} sync`, [{ status: "RETURN_IN_TRANSIT", note: `${ret.channel ?? "Amazon"} reports the return is on its way to the warehouse` }]));
    }
    return Object.keys(patch).length ? { patch } : null;
  });
  return request;
}

const text = (value: unknown, limit = 300) => (typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : null);

/** Warehouse records that the return is on its way (tracking the physical return). */
export async function markReturnInTransit(returnId: string, input: { trackingId?: string | null; carrier?: string | null; note?: string | null }, actor: string) {
  await ensureWarehouseTask(returnId, false);
  return mutateReturn(returnId, (ret, now) => {
    if (!["WAREHOUSE_TASK_CREATED", "RETURN_IN_TRANSIT"].includes(ret.status)) {
      throw new MarketplaceConflict(`Return ${ret.returnNumber} is already ${ret.status}`);
    }
    const patch: Partial<MarketplaceReturnRequest> = {
      trackingId: text(input.trackingId, 100) ?? ret.trackingId, carrier: text(input.carrier, 100) ?? ret.carrier };
    if (ret.status === "WAREHOUSE_TASK_CREATED") {
      Object.assign(patch, withSteps(ret, now, actor, [{ status: "RETURN_IN_TRANSIT", note: text(input.note) ?? "Return in transit to the warehouse" }]));
    } else if (patch.trackingId === ret.trackingId && patch.carrier === ret.carrier) {
      return null;
    }
    return { patch, writes: [returnTimeline(ret, now, `Return ${ret.returnNumber} in transit to the warehouse` +
      `${patch.trackingId ? ` (${patch.carrier ?? "carrier"} ${patch.trackingId})` : ""}.`, actor)] };
  });
}

/** Warehouse confirms the product has reached the warehouse; inspection is now pending. */
export async function receiveReturn(returnId: string, input: { note?: string | null }, actor: string) {
  await ensureWarehouseTask(returnId, false);
  const result = await mutateReturn(returnId, (ret, now) => {
    if (ret.receivedAt) return null;
    if (!["WAREHOUSE_TASK_CREATED", "RETURN_IN_TRANSIT"].includes(ret.status)) {
      throw new MarketplaceConflict(`Return ${ret.returnNumber} cannot be received in status ${ret.status}`);
    }
    return {
      patch: { receivedAt: now, receivedBy: actor, ...withSteps(ret, now, actor, [
        { status: "RECEIVED_AT_WAREHOUSE", note: text(input.note) ?? `Received at ${ret.locationName}` },
        { status: "INSPECTION_PENDING", note: "Awaiting condition check" },
      ]) },
      writes: [returnTimeline(ret, now, `Return ${ret.returnNumber} received at ${ret.locationName}. Inspection pending; no stock has been credited yet.`, actor)],
    };
  });
  if (result.changed) {
    const ret = result.request;
    await openDocTask({ clientId: ret.clientId, docType: "marketplace_return", docId: ret.id, docNumber: ret.returnNumber,
      orderId: ret.amazonOrderId, stage: "inspect_return", ownerRole: "warehouse", status: ret.status,
      action: `Inspect return ${ret.returnNumber} and record the condition of each unit`,
      linkedDocs: [{ type: "sales_order", id: ret.salesOrderId, number: ret.soNumber }] }, actor);
  }
  return result;
}

export interface InspectionLine { lineNo: number; acceptedQty: number; damagedQty: number; rejectedQty: number; condition?: string | null; note?: string | null }

/**
 * Warehouse inspection. Accepted units are credited to the warehouse the order shipped from,
 * damaged units to quarantine, rejected units nowhere. An accepted return then gets its
 * Credit Note; a return with no accepted unit is closed without one.
 */
export async function inspectReturn(returnId: string, input: { lines: InspectionLine[]; note?: string | null; creditDamaged?: boolean }, actor: string) {
  const first = await Returns.get(returnId, true);
  if (!first) throw new MarketplaceConflict("Return request not found");
  if (first.inspectedAt) return { request: await settleReturn(returnId, actor), changed: false };
  const quarantine = await quarantineLocation(first.clientId);
  let committed = false;
  for (let attempt = 0; attempt < 4 && !committed; attempt++) {
    const ret = await Returns.get(returnId, true);
    if (!ret) throw new MarketplaceConflict("Return request not found");
    if (ret.inspectedAt) break;
    if (ret.status !== "INSPECTION_PENDING") throw new MarketplaceConflict("Confirm that the return has reached the warehouse before inspecting it");
    const so = (await db.getItem(`GOODS_SO#${ret.salesOrderId}`, undefined, true)) as GoodsSalesOrder | null;
    if (!so) throw new MarketplaceConflict("The Sales Order of this return no longer exists");
    if (!Array.isArray(input.lines) || input.lines.length !== ret.lines.length) throw new MarketplaceConflict("Record the inspection result of every returned line");
    const results = new Map<number, InspectionLine>();
    for (const row of input.lines) {
      const line = ret.lines.find((candidate) => candidate.lineNo === Number(row?.lineNo));
      const parts = [row?.acceptedQty, row?.damagedQty, row?.rejectedQty].map((qty) => Number(qty ?? 0));
      if (!line || results.has(line.lineNo) || parts.some((qty) => !Number.isSafeInteger(qty) || qty < 0) ||
          parts[0] + parts[1] + parts[2] !== line.quantity) {
        throw new MarketplaceConflict(`Accepted + damaged + rejected must equal the returned quantity of each line${line ? ` (line ${line.lineNo}: ${line.quantity})` : ""}`);
      }
      results.set(line.lineNo, { lineNo: line.lineNo, acceptedQty: parts[0], damagedQty: parts[1], rejectedQty: parts[2],
        condition: text(row.condition, 100), note: text(row.note) });
    }
    const ledger = await db.getItem(ledgerPk(ret.clientId), ret.salesOrderId, true);
    const returned: Record<string, number> = { ...(ledger?.returned ?? {}) };
    const now = nextTimestamp(ret.updatedAt);
    const movements: ReturnType<typeof buildMovement>[] = [];
    const lines = ret.lines.map((line) => {
      const result = results.get(line.lineNo)!;
      const physical = result.acceptedQty + result.damagedQty;
      const dispatched = so.lines[line.lineNo - 1]?.dispatchedQty ?? 0;
      if ((returned[line.lineNo] ?? 0) + physical > dispatched) {
        throw new MarketplaceConflict(`Line ${line.lineNo}: only ${dispatched - (returned[line.lineNo] ?? 0)} of the ${dispatched} dispatched unit(s) have not already been returned`);
      }
      returned[line.lineNo] = (returned[line.lineNo] ?? 0) + physical;
      const base = { clientId: ret.clientId, productId: line.productId, sku: line.sku, itemName: line.name, unit: line.unit,
        direction: "in" as const, status: "confirmed" as const, channel: ret.channel ?? "Amazon", dispatchType: "customer_return",
        linkedDocumentType: "Return", linkedDocumentNumber: ret.returnNumber, salesOrderId: ret.salesOrderId, goodsDispatchId: ret.dispatchId,
        customerName: `${ret.channel ?? "Amazon"} order ${ret.amazonOrderId}`, createdById: actor, confirmedById: actor, confirmedAt: now };
      // The movement ID is fixed by the return and its line: the same units can never be credited twice.
      if (result.acceptedQty > 0) movements.push(buildMovement({ ...base, quantity: result.acceptedQty, warehouse: ret.locationName,
        destinationLocationId: ret.locationId, reason: "Customer return",
        notes: `${ret.returnNumber}: inspected and accepted, back to available stock` }, `ret-${ret.id}-line-${line.lineNo}-ok`, now));
      if (result.damagedQty > 0) movements.push(buildMovement({ ...base, quantity: result.damagedQty, warehouse: quarantine.name,
        destinationLocationId: quarantine.id, reason: "Customer return: damaged, quarantine (not sellable)",
        notes: `${ret.returnNumber}: damaged or defective, held in ${quarantine.name}` }, `ret-${ret.id}-line-${line.lineNo}-dmg`, now));
      return { ...line, acceptedQty: result.acceptedQty, damagedQty: result.damagedQty, rejectedQty: result.rejectedQty,
        condition: result.condition ?? null, note: result.note ?? null };
    });
    const accepted = lines.reduce((sum, line) => sum + line.acceptedQty, 0);
    const damaged = lines.reduce((sum, line) => sum + line.damagedQty, 0);
    const rejected = lines.reduce((sum, line) => sum + line.rejectedQty, 0);
    const summary = `${accepted} accepted to ${ret.locationName}, ${damaged} damaged to ${quarantine.name}, ${rejected} rejected`;
    const creditDamaged = input.creditDamaged === true;
    const credits = accepted > 0 || (creditDamaged && damaged > 0);
    const steps: Step[] = credits
      ? [{ status: "ACCEPTED", note: summary }]
      : [{ status: "REJECTED", note: `${summary}. No inventory credit and no Credit Note.` }, { status: "COMPLETED", note: "Closed without a Credit Note" }];
    const request: MarketplaceReturnRequest = { ...ret, lines, updatedAt: now, inspectedAt: now, inspectedBy: actor,
      inspectionNote: text(input.note), ...(creditDamaged ? { creditDamaged } : {}), movementIds: movements.map((movement) => movement.id),
      completedAt: credits ? null : now, ...withSteps(ret, now, actor, steps) };
    committed = await db.transactReplacements([
      { item: request, expected: { updatedAt: ret.updatedAt } },
      { item: { pk: ledgerPk(ret.clientId), sk: ret.salesOrderId, entityType: "MarketplaceReturnLedger", clientId: ret.clientId,
        salesOrderId: ret.salesOrderId, count: Number(ledger?.count) || 1, returned, revision: randomUUID(), updatedAt: now },
        expected: ledger ? { revision: String(ledger.revision) } : null },
      ...movements.map((item) => ({ item, expected: null })),
      returnTimeline(ret, now, `Return ${ret.returnNumber} inspected: ${summary}.`, actor),
    ]);
    if (!committed) continue;
    await queueChannelUpdates({ clientId: ret.clientId, originChannel: ret.channel ?? "Amazon", event: "returned", sourceType: "marketplace_return",
      sourceId: ret.id, sourceNumber: ret.returnNumber, lines: lines.map((line) => ({ productId: line.productId, sku: line.sku, quantity: line.acceptedQty })) });
    await queueChannelUpdates({ clientId: ret.clientId, originChannel: ret.channel ?? "Amazon", event: "damaged", sourceType: "marketplace_return",
      sourceId: ret.id, sourceNumber: ret.returnNumber, lines: lines.map((line) => ({ productId: line.productId, sku: line.sku, quantity: line.damagedQty })) });
    await closeDocTasks("marketplace_return", ret.id, `Inspected: ${summary}`, actor);
    await clearOrderException(ret.clientId, ret.amazonOrderId, ["ReturnException"], `Return ${ret.returnNumber} inspected`, actor);
  }
  if (!committed && !(await Returns.get(returnId, true))?.inspectedAt) {
    throw new MarketplaceConflict("The return changed during inspection. Refresh and retry.");
  }
  return { request: await settleReturn(returnId, actor), changed: committed };
}

/**
 * Generate the Credit Note of an inspected, accepted return. Runs right after the inspection
 * and can be repeated: the Credit Note is keyed by the return, so it is created only once.
 */
export async function settleReturn(returnId: string, actor: string): Promise<MarketplaceReturnRequest> {
  const ret = await Returns.get(returnId, true);
  if (!ret) throw new MarketplaceConflict("Return request not found");
  if (ret.status !== "ACCEPTED") return ret;
  const lines = ret.lines.map((line) => ({ lineNo: line.lineNo, quantity: line.acceptedQty + (ret.creditDamaged ? line.damagedQty : 0) }))
    .filter((line) => line.quantity > 0);
  const result = await createMarketplaceCreditNote({ salesOrderId: ret.salesOrderId, sourceKey: `return:${ret.id}`, kind: "return",
    reason: `Return ${ret.returnNumber} received and accepted after inspection`, lines, returnId: ret.id, returnNumber: ret.returnNumber, actor });
  if (!result.note) {
    // Nothing to credit against: Finance decides. The stock side of the return is complete.
    await raiseOrderException({ clientId: ret.clientId, order: ret.amazonOrderId, reason: "InvalidInvoiceInformation",
      message: `Return ${ret.returnNumber} was accepted but no Credit Note was generated: ${result.skipped}`, owner: "Finance" });
    const { request } = await mutateReturn(returnId, (current, now) => current.status !== "ACCEPTED" ? null : {
      patch: { creditNoteSkipped: result.skipped, completedAt: now,
        ...withSteps(current, now, actor, [{ status: "COMPLETED", note: `No Credit Note: ${result.skipped}` }]) } });
    return request;
  }
  const note = result.note;
  const { request } = await mutateReturn(returnId, (current, now) => current.status !== "ACCEPTED" ? null : {
    patch: { creditNoteId: note.id, creditNoteNumber: note.noteNumber, creditNoteAmount: note.amount,
      ...withSteps(current, now, actor, [{ status: "CREDIT_NOTE_GENERATED", note: `${note.noteNumber} for ₹${note.amount.toFixed(2)} against invoice ${current.invoiceNumber ?? ""}`.trim() }]) } });
  return request;
}

/** Finance reviews the Credit Note; a return it belongs to is then complete. */
export async function reviewCreditNote(
  noteId: string, actor: string,
  reviewer: Parameters<typeof reviewMarketplaceCreditNote>[2],
) {
  const note = await reviewMarketplaceCreditNote(noteId, actor, reviewer);
  const returnId = note.marketplaceLinks?.returnId as string | undefined;
  let request: MarketplaceReturnRequest | null = null;
  if (returnId) {
    ({ request } = await mutateReturn(returnId, (ret, now) => ret.status !== "CREDIT_NOTE_GENERATED" ? null : {
      patch: { completedAt: now, ...withSteps(ret, now, actor, [{ status: "COMPLETED", note: `Credit Note ${note.noteNumber} reviewed by Finance` }]) },
      writes: [returnTimeline(ret, now, `Finance reviewed Credit Note ${note.noteNumber}; return ${ret.returnNumber} completed.`, actor)],
    }));
  }
  return { note, request };
}

export async function listReturnRequests(clientId: string) {
  return Returns.list(clientId);
}

/** Finish returns that were accepted but whose Credit Note step was interrupted. */
export async function resumeAcceptedReturns(clientId: string): Promise<number> {
  let resumed = 0;
  for (const ret of await Returns.list(clientId)) {
    if (ret.status === "RETURN_INITIATED") {
      await ensureWarehouseTask(ret.id, false);
      resumed += 1;
    } else if (ret.status === "ACCEPTED") {
      await settleReturn(ret.id, "system");
      resumed += 1;
    }
  }
  return resumed;
}

// ── Detection from Amazon's seller-fulfilled returns report ──────────────────

export interface ReportedReturn {
  amazonOrderId: string;
  amazonReturnId: string;
  status: string | null;
  reason: string | null;
  trackingId: string | null;
  carrier: string | null;
  items: { sellerSku: string; quantity: number }[];
}

/** Rows of the flat-file returns report, grouped into one entry per Amazon return (RMA ID). */
export function parseReturnsReport(content: string): ReportedReturn[] {
  const rows = parseAmazonReportTable(content).map((row) =>
    Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase().replace(/[^a-z0-9]/g, ""), String(value ?? "").trim()])));
  if (!rows.length) return [];
  const sample = rows[0];
  if (!("orderid" in sample) || !("amazonrmaid" in sample) || !("merchantsku" in sample) || !("returnquantity" in sample)) {
    throw new MarketplaceConflict("Unrecognised returns report: Order ID, Amazon RMA ID, Merchant SKU and Return quantity columns are required");
  }
  const grouped = new Map<string, ReportedReturn>();
  for (const row of rows) {
    const quantity = Math.floor(Number(row.returnquantity) || 0);
    if (!row.orderid || !row.amazonrmaid || !row.merchantsku || quantity < 1) continue;
    const key = `${row.orderid}#${row.amazonrmaid}`;
    const entry = grouped.get(key) ?? { amazonOrderId: row.orderid, amazonReturnId: row.amazonrmaid, status: row.returnrequeststatus || null,
      reason: row.returnreason || null, trackingId: row.trackingid || null, carrier: row.returncarrier || null, items: [] };
    entry.items.push({ sellerSku: row.merchantsku, quantity });
    grouped.set(key, entry);
  }
  return [...grouped.values()];
}

type ReturnsReader = (clientId: string, from: string, to: string) => Promise<string>;
const fetchReturnsReport: ReturnsReader = async (clientId, from, to) => {
  const report = await amazonSpApi.fetchReportContent({ reportType: RETURNS_REPORT, dataStartTime: from, dataEndTime: to,
    clientId, sellerId: config.amazon.sellerId });
  return report.content;
};

/**
 * Read Amazon's returns report (read-only, opt-in) and create or refresh the Return
 * Requests. A return Amazon closed without approving is not turned into a warehouse task.
 */
export async function syncAmazonReturns(clientId: string, read: ReturnsReader = fetchReturnsReport) {
  const result = { enabled: false, seen: 0, created: 0, refreshed: 0, skipped: 0, errors: [] as string[] };
  if (!config.amazon.returnSyncEnabled || (config.amazon.sharedClientId && config.amazon.sharedClientId !== clientId)) return result;
  result.enabled = true;
  const to = new Date(Date.now() - 2 * 60_000).toISOString();
  const from = new Date(Date.now() - Math.min(Math.max(1, config.amazon.syncLookbackDays || 30), 60) * 86_400_000).toISOString();
  const reported = parseReturnsReport(await read(clientId, from, to));
  result.seen = reported.length;
  for (const entry of reported) {
    if (/denied|closed|rejected|cancel/i.test(entry.status ?? "")) {
      result.skipped += 1;
      continue;
    }
    try {
      const outcome = await openReturnRequest({ clientId, amazonOrderId: entry.amazonOrderId, sourceKey: entry.amazonReturnId,
        source: "amazon_return_report", amazonReturnId: entry.amazonReturnId, reason: entry.reason, amazonStatus: entry.status,
        trackingId: entry.trackingId, carrier: entry.carrier, items: entry.items, inTransit: Boolean(entry.trackingId) });
      if (outcome.created) result.created += 1;
      else if (outcome.request) result.refreshed += 1;
      else result.skipped += 1;
    } catch (err: any) {
      if (result.errors.length < 20) result.errors.push(`${entry.amazonOrderId} ${entry.amazonReturnId}: ${err?.message ?? err}`);
    }
  }
  await resumeAcceptedReturns(clientId);
  return result;
}

import { randomUUID } from "node:crypto";
import * as db from "../dynamodb.js";
import * as AmazonOrder from "../models/marketplace-amazon-order.js";
import * as Locations from "../models/stock-location.js";
import { buildDispatch } from "../models/goods-dispatch.js";
import { buildMovement } from "../models/stock-movement.js";
import { buildShipmentJob } from "./amazon-shipment-confirmation.service.js";
import { amazonSellerSku, computeLineTotals, computeTotals, type GoodsSalesOrder, type GoodsSalesOrderLine } from "../models/goods-sales-order.js";
import { availableStockByProduct, marketplaceHoldsPk } from "./stock-availability.js";

export class WarehouseConflict extends Error {}

/** Channels a labelled demo order may use. Real orders stay Amazon-only. */
export const DEMO_CHANNELS = ["Amazon", "Flipkart", "Myntra", "AJIO", "Shopify"] as const;
export const DEMO_CHANNEL_CODES: Record<string, string> = { Amazon: "AMZ", Flipkart: "FK", Myntra: "MYN", AJIO: "AJIO", Shopify: "SHOP" };

/** A seeded demo order: there is no marketplace source record, so every marketplace check is simulated. */
export function isDemoOrder(so: Pick<GoodsSalesOrder, "demo" | "channel"> | null | undefined): boolean {
  return so?.demo === true && (DEMO_CHANNELS as readonly string[]).includes(so.channel ?? "");
}

async function readOrder(id: string): Promise<GoodsSalesOrder> {
  const so = await db.getItem(`GOODS_SO#${id}`, undefined, true) as GoodsSalesOrder | null;
  if (so && isDemoOrder(so) && so.externalOrderId) return so;
  if (!so || so.channel !== "Amazon" || !so.externalOrderId) {
    throw new WarehouseConflict("An imported Amazon sales order is required");
  }
  return so;
}

const expectedOrder = (so: GoodsSalesOrder) => ({ status: so.status, updatedAt: so.updatedAt });
const nextTimestamp = (previous: string) => new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();

interface ReservedLine {
  productId: string;
  sku: string | null;
  marketplaceSku: string;
  quantity: number;
  pickedBy?: string;
  pickedAt?: string;
}

interface WarehouseHold {
  pk: string;
  sk: string;
  state: string;
  clientId: string;
  externalOrderId: string;
  salesOrderId: string;
  locationId: string;
  locationName?: string;
  reservedAt: string;
  updatedAt: string;
  packedBy?: string;
  packedAt?: string;
  lines: ReservedLine[];
}

async function assertAmazonItemsMatch(so: GoodsSalesOrder, lines: ReservedLine[]) {
  const items = await db.queryAllByPk(`MARKETPLACE_AMAZON_ORDER_ITEM#${so.externalOrderId}`, { consistentRead: true });
  const keyed = items.filter((item) => item.orderItemId && (!item.clientId || item.clientId === so.clientId));
  const ordered = new Map<string, number>();
  for (const line of lines) {
    ordered.set(line.marketplaceSku, (ordered.get(line.marketplaceSku) ?? 0) + line.quantity);
  }
  for (const item of keyed) {
    const qty = Number(item.quantity);
    if (!item.sellerSku || !Number.isSafeInteger(qty) || qty < 1) throw new WarehouseConflict("Incomplete Amazon item data");
    ordered.set(item.sellerSku, (ordered.get(item.sellerSku) ?? 0) - qty);
  }
  if (!keyed.length || [...ordered.values()].some((qty) => qty !== 0)) {
    throw new WarehouseConflict("Amazon item details are missing or differ from the sales order. Reconcile the items before continuing.");
  }
  if (new Set(keyed.map((item) => String(item.orderItemId))).size !== keyed.length) throw new WarehouseConflict("Duplicate Amazon item IDs; reconcile the order before dispatch");
  return keyed.map((item) => ({ orderItemId: String(item.orderItemId), quantity: Number(item.quantity) }));
}

/** A hold reduces availability, not on-hand. The location version serializes competing
 * marketplace approvals. The hold, its audit data and the SO advance together or not at all. */
export async function approveMarketplaceOrder(id: string, locationId: string, actor: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readOrder(id);
    if (so.marketplaceHold === "held") {
      if (so.workflowStatus !== "stock_reserved" || so.dispatchLocation !== locationId) {
        throw new WarehouseConflict("This order already holds stock; it cannot be reserved again or moved");
      }
      return { order: so, changed: false, shortages: [] };
    }
    if (so.status !== "warehouse_pending" || so.lines.length === 0 || so.marketplaceHold === "released") {
      throw new WarehouseConflict("Only an open order awaiting warehouse approval can be reserved");
    }
    const lines = so.lines.map((line) => {
      if (!line.productId) throw new WarehouseConflict(`SKU mapping required: ${line.marketplaceSku ?? line.sku}`);
      if (!Number.isSafeInteger(line.orderedQty) || line.orderedQty <= 0 || line.dispatchedQty !== 0) {
        throw new WarehouseConflict("Cannot reserve an invalid or partially dispatched line");
      }
      return { productId: line.productId, sku: line.sku, marketplaceSku: amazonSellerSku(line),
        quantity: line.orderedQty };
    });
    const demo = isDemoOrder(so);
    const [location, source] = await Promise.all([
      Locations.get(locationId), demo ? null : AmazonOrder.findByAmazonOrderId(so.clientId, so.externalOrderId!),
    ]);
    if (!location || location.clientId !== so.clientId || location.status !== "active" || location.locationType === "transit") {
      throw new WarehouseConflict("Select an active stock location belonging to this order's account");
    }
    if (!demo) {
      if (!source || source.amazonOrderStatus !== "Pending" || !["SellerFlex", "EasyShip", "SelfShip", "FBM"].includes(source.fulfilmentType)) {
        throw new WarehouseConflict("Only open, seller-fulfilled Amazon orders can reserve local warehouse stock");
      }
      // A header-only import is not proof of a complete order. Compare the actual
      // item records (by seller SKU, including repeat lines) before reserving.
      await assertAmazonItemsMatch(so, lines);
    }
    const pk = marketplaceHoldsPk(so.clientId, locationId);
    const version = await db.getItem(pk, "VERSION", true);
    const { available } = await availableStockByProduct(so.clientId, locationId, so.id);
    const demand = new Map<string, number>();
    for (const line of lines) demand.set(line.productId, (demand.get(line.productId) ?? 0) + line.quantity);
    const shortages = [...demand].filter(([pid, qty]) => qty > (available.get(pid) ?? 0)).map(([productId, required]) => ({
      productId, sku: lines.find((line) => line.productId === productId)!.sku,
      required, available: available.get(productId) ?? 0,
    }));
    const now = nextTimestamp(so.updatedAt);
    if (shortages.length) {
      const notes = shortages.map((s) => `${s.sku}: need ${s.required}, available ${s.available}`).join("; ");
      const order: GoodsSalesOrder = { ...so, workflowStatus: "awaiting_stock", dispatchLocation: locationId,
        warehouseNotes: notes, warehouseStatus: "pending", nextRequiredAction: "Receive stock or select another warehouse, then retry",
        updatedAt: now };
      if (!await db.transactReplacements([{ item: order, expected: expectedOrder(so) }])) continue;
      return { order, changed: true, shortages };
    }
    const order: GoodsSalesOrder = { ...so, status: "warehouse_approved", manualStatus: "warehouse_approved",
      workflowStatus: "stock_reserved", stockStatus: "reserved", marketplaceHold: "held", dispatchLocation: locationId,
      warehouseStatus: "approved", warehouseApprovedBy: actor, warehouseApprovedAt: now,
      reservedBy: actor, reservedAt: now, warehouseNotes: `Stock reserved at ${location.name}`,
      currentOwnerRole: "warehouse", nextRequiredAction: "Pick and pack", updatedAt: now };
    const committed = await db.transactReplacements([
      { item: { pk, sk: "VERSION", revision: randomUUID() }, expected: version ? { revision: version.revision } : null },
      { item: { pk, sk: so.id, entityType: "MarketplaceWarehouseHold", clientId: so.clientId, salesOrderId: so.id,
        channel: so.channel, externalOrderId: so.externalOrderId, locationId, locationName: location.name, state: "held", lines,
        reservedBy: actor, reservedAt: now, updatedAt: now }, expected: null },
      { item: order, expected: expectedOrder(so) },
    ]);
    if (committed) return { order, changed: true, shortages: [] };
  }
  throw new WarehouseConflict("Stock or order changed during approval. Refresh and retry.");
}

export type PickPackAction =
  | { action: "pick"; reservedAt: string; lineNo: number; quantity: number }
  | { action: "pack"; reservedAt: string };

async function readPickContext(id: string) {
  const so = await readOrder(id);
  if (so.marketplaceHold !== "held" || so.stockStatus !== "reserved" || !so.dispatchLocation ||
      so.status !== "warehouse_approved" || !["stock_reserved", "packed"].includes(so.workflowStatus ?? "")) {
    throw new WarehouseConflict("Pick and pack requires an active stock reservation on an unshipped order");
  }
  const pk = marketplaceHoldsPk(so.clientId, so.dispatchLocation);
  const hold = await db.getItem(pk, so.id, true) as WarehouseHold | null;
  if (!hold || hold.state !== "held" || hold.clientId !== so.clientId || hold.salesOrderId !== id ||
      hold.externalOrderId !== so.externalOrderId || hold.locationId !== so.dispatchLocation ||
      hold.reservedAt !== so.reservedAt || !Array.isArray(hold.lines) || !hold.lines.length ||
      hold.lines.length !== so.lines.length || hold.lines.some((line, index) => {
        const orderLine = so.lines[index];
        return !line.productId || line.productId !== orderLine.productId || line.marketplaceSku !== amazonSellerSku(orderLine) ||
          !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity !== orderLine.orderedQty || orderLine.dispatchedQty !== 0;
      })) {
    throw new WarehouseConflict("The reservation no longer matches this order. Ask the warehouse supervisor to reconcile it.");
  }
  if ((so.workflowStatus === "packed") !== Boolean(hold.packedAt)) throw new WarehouseConflict("Packing record needs reconciliation");
  const warehouse = hold.locationName ?? (await Locations.get(hold.locationId))?.name ?? hold.locationId;
  return { so, hold, warehouse };
}

function pickListView(so: GoodsSalesOrder, hold: WarehouseHold, warehouse: string) {
  return {
    orderId: so.id, orderNumber: so.soNumber, externalOrderId: hold.externalOrderId, warehouse,
    channel: so.channel ?? null, demo: isDemoOrder(so),
    reservedAt: hold.reservedAt, packedAt: hold.packedAt ?? null, packedBy: hold.packedBy ?? null,
    lines: hold.lines.map((line, index) => ({ lineNo: index + 1, name: so.lines[index].name,
      sku: line.sku, marketplaceSku: line.marketplaceSku, quantity: line.quantity,
      pickedBy: line.pickedBy ?? null, pickedAt: line.pickedAt ?? null })),
  };
}

export async function marketplacePickList(id: string) {
  const { so, hold, warehouse } = await readPickContext(id);
  return pickListView(so, hold, warehouse);
}

/** The line number is stable within the immutable reservation, even for repeated SKUs.
 * Pick and pack attestations live on that hold, never on the physical stock ledger. */
export async function confirmMarketplaceWork(id: string, command: PickPackAction, actor: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { so, hold, warehouse } = await readPickContext(id);
    if (command.reservedAt !== hold.reservedAt) throw new WarehouseConflict("This pick list is stale. Reopen it before continuing.");
    const now = nextTimestamp(hold.updatedAt > so.updatedAt ? hold.updatedAt : so.updatedAt);
    const nextHold = { ...hold, updatedAt: now };
    const nextOrder = { ...so, updatedAt: now };
    if (command.action === "pick") {
      const line = hold.lines[command.lineNo - 1];
      if (!Number.isSafeInteger(command.lineNo) || !line || command.quantity !== line.quantity) {
        throw new WarehouseConflict("Confirm the full reserved quantity for the selected line");
      }
      if (line.pickedAt) return { list: pickListView(so, hold, warehouse), changed: false };
      if (hold.packedAt) throw new WarehouseConflict("Packed orders cannot be picked again");
      nextHold.lines = hold.lines.map((row, index) => index === command.lineNo - 1
        ? { ...row, pickedBy: actor, pickedAt: now } : row);
      nextOrder.nextRequiredAction = nextHold.lines.every((row) => row.pickedAt) ? "Pack and confirm the parcel" : "Pick remaining lines";
    } else if (command.action === "pack") {
      if (hold.packedAt) return { list: pickListView(so, hold, warehouse), changed: false };
      if (!hold.lines.every((line) => line.pickedAt && line.pickedBy)) throw new WarehouseConflict("Pick every reserved line before confirming the parcel is packed");
      nextHold.packedAt = now;
      nextHold.packedBy = actor;
      nextOrder.workflowStatus = "packed";
      nextOrder.nextRequiredAction = "Prepare marketplace dispatch note with courier and AWB";
    } else {
      throw new WarehouseConflict("Unknown pick/pack action");
    }
    // The source order may receive a cancellation/shipment before SO sync catches up.
    // A demo order has no source record; its hold and SO are still version-checked.
    const checks: Parameters<typeof db.transactReplacements>[1] = [];
    if (!isDemoOrder(so)) {
      const source = await AmazonOrder.findByAmazonOrderId(so.clientId, hold.externalOrderId);
      if (!source || source.amazonOrderStatus !== "Pending" || !["SellerFlex", "EasyShip", "SelfShip", "FBM"].includes(source.fulfilmentType)) {
        throw new WarehouseConflict("Amazon no longer shows an open seller-fulfilled order. Refresh before continuing.");
      }
      if (command.action === "pack") await assertAmazonItemsMatch(so, hold.lines);
      checks.push({ pk: source.pk, sk: source.sk, expected: { clientId: so.clientId, amazonOrderStatus: "Pending",
        fulfilmentType: source.fulfilmentType, updatedAt: source.updatedAt } });
    }
    const committed = await db.transactReplacements([
      { item: nextHold, expected: { state: "held", updatedAt: hold.updatedAt } },
      { item: nextOrder, expected: expectedOrder(so) },
    ], checks);
    if (committed) return { list: pickListView(nextOrder, nextHold, warehouse), changed: true };
  }
  throw new WarehouseConflict("Pick list or Amazon order changed. Refresh and retry.");
}

export interface DispatchRequest {
  independentShipping?: boolean;
  carrierCode?: string;
  reservedAt: string;
  packedAt: string;
  courier: string;
  awb: string;
}

function shippingField(value: unknown, name: string, limit: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new WarehouseConflict(`Enter a valid ${name} (up to ${limit} characters)`);
  }
  return value.trim();
}

/** Local handoff only. A note, its line-level stock-outs and the consumed hold
 * are committed together. No invoice, external shipment or delivery is implied. */
export async function requestMarketplaceDispatch(id: string, command: DispatchRequest, actor: string) {
  const courier = shippingField(command.courier, "courier", 100);
  const awb = shippingField(command.awb, "AWB / tracking number", 100);
  if (!command.packedAt || !command.reservedAt) throw new WarehouseConflict("Open the current packed parcel before dispatch");
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await readOrder(id);
    if (current.marketplaceDispatch) {
      const saved = current.marketplaceDispatch;
      if (current.workflowStatus !== "dispatch_requested" || current.marketplaceHold !== "consumed" ||
          current.reservedAt !== command.reservedAt || saved.courier !== courier || saved.awb !== awb) {
        throw new WarehouseConflict("This order already has a dispatch note. Do not create another or change its tracking here.");
      }
      const savedHold = await db.getItem(marketplaceHoldsPk(current.clientId, current.dispatchLocation!), id, true);
      if (savedHold?.packedAt !== command.packedAt || savedHold?.state !== "consumed" || savedHold.dispatchId !== saved.id) {
        throw new WarehouseConflict("The dispatch does not match this packing record");
      }
      return { dispatch: saved, changed: false };
    }
    // Always validate a fresh order+hold pair. A second identical request can
    // commit between these reads; re-enter the replay path rather than duplicating it.
    let context: Awaited<ReturnType<typeof readPickContext>>;
    try {
      context = await readPickContext(id);
    } catch (err) {
      if (err instanceof WarehouseConflict && (await readOrder(id)).marketplaceDispatch) continue;
      throw err;
    }
    const { so, hold, warehouse } = context;
    if (so.dispatchHold) throw new WarehouseConflict(`Dispatch is on hold: ${so.dispatchHoldReason || "warehouse review required"}`);
    if (so.workflowStatus !== "packed" || !hold.packedAt || hold.packedAt !== command.packedAt ||
        hold.reservedAt !== command.reservedAt || !hold.lines.every((line) => line.pickedAt && line.pickedBy)) {
      throw new WarehouseConflict("Only the current, fully packed parcel can be dispatched");
    }
    // Five writes including the confirmation job, plus one source condition.
    if (hold.lines.length > 94) throw new WarehouseConflict("This order exceeds the atomic dispatch limit (94 lines). No stock was deducted.");
    const demo = isDemoOrder(so);
    const source = demo ? null : await AmazonOrder.findByAmazonOrderId(so.clientId, hold.externalOrderId);
    if (!demo && (!source || source.amazonOrderStatus !== "Pending" || !["SellerFlex", "EasyShip", "SelfShip", "FBM"].includes(source.fulfilmentType))) {
      throw new WarehouseConflict("Amazon is not showing an open, seller-fulfilled order; stock was not deducted");
    }
    const orderItems = demo ? [] : await assertAmazonItemsMatch(so, hold.lines);
    const version = await db.getItem(hold.pk, "VERSION", true);
    if (!version?.revision) throw new WarehouseConflict("Warehouse reservation version is missing");
    const { available } = await availableStockByProduct(so.clientId, hold.locationId, id);
    const demand = new Map<string, number>();
    for (const line of hold.lines) demand.set(line.productId, (demand.get(line.productId) ?? 0) + line.quantity);
    for (const [pid, qty] of demand) {
      if ((available.get(pid) ?? 0) < qty) throw new WarehouseConflict("Warehouse stock no longer covers this parcel. Reconcile the shortage before dispatch.");
    }
    const now = nextTimestamp(hold.updatedAt > so.updatedAt ? hold.updatedAt : so.updatedAt);
    // Demo notes of other channels use the mkt- prefix, which the B2B dispatch routes also refuse to mutate.
    const channel = demo ? so.channel! : "Amazon";
    const dispatchId = channel === "Amazon" ? `amz-${so.id}` : `mkt-${so.id}`;
    const note = { ...buildDispatch({ clientId: so.clientId, goodsSalesOrderId: id,
      dispatchNumber: `DSP-${DEMO_CHANNEL_CODES[channel]}-${hold.externalOrderId}`, soNumber: so.soNumber, customerName: so.customerName,
      deliveryAddress: so.deliveryAddress, warehouse, sourceLocationId: hold.locationId,
      ...(demo ? { deliveryCity: so.city, deliveryState: so.state } : {}),
      channel, dispatchType: "marketplace_sale", transporterName: courier, trackingNumber: awb,
      status: "confirmed", stockDebited: true, debitedAt: now, debitedBy: actor, actualDispatchedAt: now,
      dispatchedById: actor, dispatchedBy: actor, shippingStatus: "packed",
      shippingNotes: demo ? `DEMO order: awaiting simulated ${channel} shipment confirmation` : "Awaiting Amazon shipment confirmation",
      lines: so.lines.map((line) => ({ ...line, packedQty: line.orderedQty, dispatchedQty: line.orderedQty,
        deliveredQty: 0, returnedQty: 0, lineValue: line.lineTotal })),
    }, dispatchId, now), marketplaceConfirmationStatus: "pending" as const, externalOrderId: hold.externalOrderId,
      ...(demo ? { demo: true } : {}) };
    const movements = hold.lines.map((line, index) => ({ ...buildMovement({
      clientId: so.clientId, productId: line.productId, sku: line.sku, itemName: so.lines[index].name,
      unit: so.lines[index].unit, quantity: line.quantity, direction: "out", status: "confirmed", warehouse,
      sourceLocationId: hold.locationId, channel, dispatchType: "marketplace_sale", reason: "Dispatch",
      goodsDispatchId: dispatchId, salesOrderId: id, linkedDocumentType: "Dispatch", linkedDocumentNumber: note.dispatchNumber,
      createdById: actor, confirmedById: actor, confirmedAt: now,
    }, `${dispatchId}-line-${index + 1}`, now), externalOrderId: hold.externalOrderId, marketplaceSku: line.marketplaceSku }));
    const dispatch = { id: dispatchId, number: note.dispatchNumber, courier, awb, requestedAt: now, requestedBy: actor };
    const carrierCode = command.carrierCode ? shippingField(command.carrierCode, "carrier code", 100) : "";
    // A demo order never gets an SP-API shipment job, so no queue drain can ever send it.
    const job = source ? buildShipmentJob(so.clientId, so.id, source, dispatch, orderItems, command.independentShipping === true, carrierCode) : null;
    const next: GoodsSalesOrder = { ...so, updatedAt: now, marketplaceDispatch: dispatch, marketplaceHold: "consumed",
      stockStatus: null, workflowStatus: "dispatch_requested", currentOwnerRole: "operations",
      nextRequiredAction: demo ? `Send the simulated ${channel} shipment confirmation` : "Await marketplace shipment confirmation", lines: so.lines.map((line) => ({ ...line, dispatchedQty: line.orderedQty })) };
    const committed = await db.transactReplacements([
      { item: { ...version, revision: randomUUID() }, expected: { revision: version.revision } },
      { item: next, expected: expectedOrder(so) },
      { item: { ...hold, state: "consumed", dispatchId, consumedBy: actor, consumedAt: now, updatedAt: now,
        lines: hold.lines.map((line, index) => ({ ...line, movementId: movements[index].id })) }, expected: { state: "held", updatedAt: hold.updatedAt } },
      { item: note, expected: null }, ...(job ? [{ item: job, expected: null }] : []), ...movements.map((item) => ({ item, expected: null })),
    ], source ? [{ pk: source.pk, sk: source.sk, expected: { amazonOrderStatus: "Pending", updatedAt: source.updatedAt,
      clientId: so.clientId, fulfilmentType: source.fulfilmentType } }] : []);
    if (committed) return { dispatch, changed: true };
  }
  throw new WarehouseConflict("Order or warehouse changed during dispatch. Refresh and retry.");
}

/** Close the race between Amazon status sync and warehouse approval. Never infer
 * a local stock-out from an external shipment, or release shipped goods as sellable. */
export async function applyAmazonTerminalState(id: string, state: "shipped" | "cancelled", clientId: string, incoming?: GoodsSalesOrderLine[]) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readOrder(id);
    if (so.clientId !== clientId) throw new WarehouseConflict("Amazon order belongs to another account");
    const now = nextTimestamp(so.updatedAt);
    const held = so.marketplaceHold === "held";
    if (so.marketplaceHold === "consumed") {
      // A generic Shipped/Delivered feed cannot acknowledge this particular AWB.
      // Post-handoff cancellation belongs to returns; it never reverses a stock-out here.
      if (state === "shipped" || so.workflowStatus === "return_review_required") return so;
      const flagged: GoodsSalesOrder = { ...so, updatedAt: now, workflowStatus: "return_review_required",
        currentOwnerRole: "warehouse", nextRequiredAction: "Inspect the post-dispatch return before restocking" };
      if (await db.transactReplacements([{ item: flagged, expected: expectedOrder(so) }])) return flagged;
      continue;
    }
    const postDispatch = so.lines.some((line) => line.dispatchedQty > 0);
    const lines = !held && incoming?.length ? computeLineTotals(incoming) : so.lines;
    if (state === "cancelled" && held && postDispatch) {
      throw new WarehouseConflict("Post-shipment cancellation requires return inspection; stock was not released");
    }
    const next: GoodsSalesOrder = { ...so, updatedAt: now,
      status: state === "shipped" ? "fully_dispatched" : "cancelled",
      manualStatus: state === "shipped" ? "confirmed" : "cancelled",
      stockStatus: state === "shipped" && held ? "reserved" : null,
      workflowStatus: state === "cancelled" ? "cancelled" : held ? "stock_reconciliation_required" : "closed",
      currentOwnerRole: state === "shipped" && held ? "warehouse" : null,
      nextRequiredAction: state === "shipped" && held ? "Reconcile the Amazon shipment against local stock-out" : null,
      ...computeTotals(lines, so.freight),
      lines: state === "shipped" ? lines.map((line) => ({ ...line, dispatchedQty: line.orderedQty })) : lines,
      ...(state === "cancelled" ? { warehouseStatus: null } : {}),
    };
    const writes: Parameters<typeof db.transactReplacements>[0] = [{ item: next, expected: expectedOrder(so) }];
    if (held && state === "cancelled") {
      const hold = await db.getItem(marketplaceHoldsPk(clientId, so.dispatchLocation!), id, true);
      if (hold?.state !== "held") throw new WarehouseConflict("Reservation ledger is inconsistent; stock was not released");
      next.marketplaceHold = "released";
      writes.push({ item: { ...hold, state: "released", releasedAt: now, releasedBy: "Amazon sync",
        releaseReason: "Cancelled before dispatch", updatedAt: now }, expected: { state: "held", updatedAt: hold.updatedAt } });
    }
    if (await db.transactReplacements(writes)) return next;
  }
  throw new WarehouseConflict("Order changed during status sync; retry");
}

import { randomUUID } from "node:crypto";
import * as db from "../dynamodb.js";
import * as AmazonOrder from "../models/marketplace-amazon-order.js";
import * as Locations from "../models/stock-location.js";
import { buildDispatch } from "../models/goods-dispatch.js";
import { buildMovement } from "../models/stock-movement.js";
import { buildShipmentJob } from "./amazon-shipment-confirmation.service.js";
import { amazonSellerSku, computeLineTotals, computeTotals, easyShipRank, PACKED_WORKFLOW_STATES,
  type GoodsSalesOrder, type GoodsSalesOrderLine } from "../models/goods-sales-order.js";
import { buildEntry } from "../models/doc-timeline.js";
import { queueChannelUpdates, type ChannelUpdateEvent } from "../models/inventory-channel-update.js";
import { availableStockByProduct, marketplaceHoldsPk } from "./stock-availability.js";
import { clearOrderException, raiseOrderException } from "./marketplace-exceptions.js";
import { syncOrderTasks } from "./marketplace-action-center.js";
import { assertFlipkartOpen, FLIPKART_SHIPPED_STATES, flipkartItems, FlipkartSourceConflict } from "./flipkart-order-source.js";

export class WarehouseConflict extends Error {}

/** Channels a labelled demo order may use. Real orders: Amazon and Flipkart. */
export const DEMO_CHANNELS = ["Amazon", "Flipkart", "Myntra", "AJIO", "Shopify"] as const;
export const DEMO_CHANNEL_CODES: Record<string, string> = { Amazon: "AMZ", Flipkart: "FK", Myntra: "MYN", AJIO: "AJIO", Shopify: "SHOP" };

/** A seeded demo order: there is no marketplace source record, so every marketplace check is simulated. */
export function isDemoOrder(so: Pick<GoodsSalesOrder, "demo" | "channel"> | null | undefined): boolean {
  return so?.demo === true && (DEMO_CHANNELS as readonly string[]).includes(so.channel ?? "");
}

async function readOrder(id: string): Promise<GoodsSalesOrder> {
  const so = await db.getItem(`GOODS_SO#${id}`, undefined, true) as GoodsSalesOrder | null;
  if (so && isDemoOrder(so) && so.externalOrderId) return so;
  if (!so || !["Amazon", "Flipkart"].includes(so.channel ?? "") || !so.externalOrderId) {
    throw new WarehouseConflict("An imported Amazon or Flipkart sales order is required");
  }
  if (so.channel === "Flipkart" && !so.flipkart) throw new WarehouseConflict("This Flipkart order has no Flipkart shipment link. Run a Flipkart sync.");
  return so;
}

const isFlipkart = (so: Pick<GoodsSalesOrder, "channel" | "demo">) => so.channel === "Flipkart" && so.demo !== true;

/** Flipkart source checks report as warehouse conflicts (HTTP 409). */
async function flipkartOpenChecks(so: GoodsSalesOrder, lines: { marketplaceSku: string; quantity: number }[]) {
  try {
    return await assertFlipkartOpen(so, lines);
  } catch (err) {
    if (err instanceof FlipkartSourceConflict) throw new WarehouseConflict(err.message);
    throw err;
  }
}

const expectedOrder = (so: GoodsSalesOrder) => ({ status: so.status, updatedAt: so.updatedAt });
const nextTimestamp = (previous: string) => new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();

/** Amazon Easy Ship order: Amazon's carrier collects the parcel, so no courier dispatch or shipment confirmation applies. */
export function isEasyShipSource(source: Pick<AmazonOrder.MarketplaceAmazonOrder, "fulfilmentType" | "shipmentSource" | "easyShipStatus"> | null | undefined): boolean {
  return Boolean(source && (source.fulfilmentType === "EasyShip" || source.shipmentSource?.easyShip === true || source.easyShipStatus));
}

/** Follow-ups of a committed stock change (exception queue, channel queue, Action Centre). They never undo it. */
async function afterCommit(so: GoodsSalesOrder, actor: string | null, work: () => Promise<unknown>) {
  if (isDemoOrder(so)) return;
  try {
    await work();
  } catch (err) {
    console.error(`[marketplace-warehouse] ${so.soNumber}: follow-up failed`, err);
  }
  await syncOrderTasks(so, actor);
}

const queueInventory = (so: GoodsSalesOrder, event: ChannelUpdateEvent, lines: { productId: string; sku: string | null; quantity: number }[]) =>
  queueChannelUpdates({ clientId: so.clientId, originChannel: so.channel === "Flipkart" ? "Flipkart" : "Amazon", event, sourceType: "sales_order",
    sourceId: so.id, sourceNumber: so.soNumber, lines });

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
  /** Amazon Easy Ship order (set at reservation): Amazon collects the parcel, so no courier dispatch applies. */
  easyShip?: boolean;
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
    const flipkart = isFlipkart(so);
    const [location, source] = await Promise.all([
      Locations.get(locationId), demo || flipkart ? null : AmazonOrder.findByAmazonOrderId(so.clientId, so.externalOrderId!),
    ]);
    if (!location || location.clientId !== so.clientId || location.status !== "active" || location.locationType === "transit") {
      throw new WarehouseConflict("Select an active stock location belonging to this order's account");
    }
    // Flipkart: every item of the shipment must still be open on Flipkart; checked again at commit.
    const sourceChecks = flipkart ? await flipkartOpenChecks(so, lines) : [];
    if (!demo && !flipkart) {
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
      // Stock unavailable: the order moves to the exception queue until stock arrives.
      await afterCommit(order, actor, () => raiseOrderException({ clientId: so.clientId, order: so.externalOrderId!,
        reason: "StockShortage", message: `${so.soNumber} at ${location.name}: ${notes}`,
        item: shortages.map((s) => s.sku).join(", "), owner: "Warehouse" }));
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
        easyShip: isEasyShipSource(source), reservedBy: actor, reservedAt: now, updatedAt: now }, expected: null },
      { item: order, expected: expectedOrder(so) },
    ], sourceChecks);
    if (committed) {
      await afterCommit(order, actor, async () => {
        await clearOrderException(so.clientId, so.externalOrderId!, ["StockShortage"], `Stock reserved at ${location.name}`, actor);
        await queueInventory(order, "reserved", lines);
      });
      return { order, changed: true, shortages: [] };
    }
  }
  throw new WarehouseConflict("Stock or order changed during approval. Refresh and retry.");
}

export interface PickPackLineResult { lineNo: number; pickedQty: number; damagedQty?: number; note?: string | null }
export interface PackageDetails { packages: number; weightGrams: number; lengthCm: number; widthCm: number; heightCm: number; note?: string | null }

export type PickPackAction =
  | { action: "pick"; reservedAt: string; lineNo: number; quantity: number }
  | { action: "pack"; reservedAt: string }
  /** Combined picking and packing (plan v1.3 §5): one task for the pick, the SKU and quantity check and the package details. */
  | { action: "complete"; reservedAt: string; lines: PickPackLineResult[]; package: PackageDetails };

async function readPickContext(id: string) {
  const so = await readOrder(id);
  const status = so.workflowStatus ?? "";
  if (so.marketplaceHold !== "held" || so.stockStatus !== "reserved" || !so.dispatchLocation ||
      so.status !== "warehouse_approved" || !["stock_reserved", "pick_pack_exception", ...PACKED_WORKFLOW_STATES].includes(status)) {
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
  if (PACKED_WORKFLOW_STATES.includes(status) !== Boolean(hold.packedAt)) throw new WarehouseConflict("Packing record needs reconciliation");
  const warehouse = hold.locationName ?? (await Locations.get(hold.locationId))?.name ?? hold.locationId;
  return { so, hold, warehouse };
}

function pickListView(so: GoodsSalesOrder, hold: WarehouseHold, warehouse: string) {
  return {
    orderId: so.id, orderNumber: so.soNumber, externalOrderId: hold.externalOrderId, warehouse,
    channel: so.channel ?? null, demo: isDemoOrder(so),
    reservedAt: hold.reservedAt, packedAt: hold.packedAt ?? null, packedBy: hold.packedBy ?? null,
    workflowStatus: so.workflowStatus ?? null, packageDetails: so.pickPack ?? null, discrepancy: so.pickPackDiscrepancy ?? null,
    // Easy Ship parcels are collected by Amazon: the screen offers the pickup steps instead of a courier dispatch.
    easyShip: hold.easyShip === true,
    lines: hold.lines.map((line, index) => ({ lineNo: index + 1, name: so.lines[index].name,
      sku: line.sku, marketplaceSku: line.marketplaceSku, quantity: line.quantity,
      pickedBy: line.pickedBy ?? null, pickedAt: line.pickedAt ?? null })),
  };
}

export async function marketplacePickList(id: string) {
  const { so, hold, warehouse } = await readPickContext(id);
  const view = pickListView(so, hold, warehouse);
  // Reservations made before the Easy Ship flag was stored on the hold: read it from the Amazon order.
  if (hold.easyShip === undefined && !isDemoOrder(so)) {
    view.easyShip = isEasyShipSource(await AmazonOrder.findByAmazonOrderId(so.clientId, hold.externalOrderId));
  }
  return view;
}

/** Every reserved line is confirmed once: good units picked, and any units found damaged. */
function readPickResults(lines: unknown, hold: WarehouseHold) {
  if (!Array.isArray(lines) || lines.length !== hold.lines.length) throw new WarehouseConflict("Confirm every line of the pick list");
  const seen = new Set<number>();
  return lines.map((raw: any) => {
    const lineNo = Number(raw?.lineNo);
    const reserved = hold.lines[lineNo - 1];
    if (!Number.isSafeInteger(lineNo) || !reserved || seen.has(lineNo)) throw new WarehouseConflict("Each pick list line must be confirmed exactly once");
    seen.add(lineNo);
    const picked = Number(raw?.pickedQty);
    const damaged = Number(raw?.damagedQty ?? 0);
    if (![picked, damaged].every((qty) => Number.isSafeInteger(qty) && qty >= 0 && qty <= reserved.quantity)) {
      throw new WarehouseConflict(`Line ${lineNo}: picked and damaged quantities must be whole numbers from 0 to ${reserved.quantity}`);
    }
    const note = typeof raw?.note === "string" && raw.note.trim() ? raw.note.trim().slice(0, 300) : null;
    return { lineNo, sku: reserved.sku, expected: reserved.quantity, picked, damaged, note };
  }).sort((a, b) => a.lineNo - b.lineNo);
}

function readPackageDetails(raw: any) {
  const packages = Number(raw?.packages);
  if (!Number.isSafeInteger(packages) || packages < 1 || packages > 99) throw new WarehouseConflict("Enter the number of packages (1 to 99)");
  const [weightGrams, lengthCm, widthCm, heightCm] = ["weightGrams", "lengthCm", "widthCm", "heightCm"].map((key) => Number(raw?.[key]));
  if ([weightGrams, lengthCm, widthCm, heightCm].some((value) => !Number.isFinite(value) || value <= 0 || value > 1_000_000)) {
    throw new WarehouseConflict("Enter the package weight in grams and its length, width and height in cm");
  }
  const note = typeof raw?.note === "string" && raw.note.trim() ? raw.note.trim().slice(0, 300) : null;
  return { packages, weightGrams, lengthCm, widthCm, heightCm, note };
}

/** The line number is stable within the immutable reservation, even for repeated SKUs.
 * Pick and pack attestations live on that hold, never on the physical stock ledger. */
export async function confirmMarketplaceWork(id: string, command: PickPackAction, actor: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { so, hold, warehouse } = await readPickContext(id);
    if (command.reservedAt !== hold.reservedAt) throw new WarehouseConflict("This pick list is stale. Reopen it before continuing.");
    const now = nextTimestamp(hold.updatedAt > so.updatedAt ? hold.updatedAt : so.updatedAt);
    const nextHold = { ...hold, updatedAt: now };
    const nextOrder: GoodsSalesOrder = { ...so, updatedAt: now };
    let short: ReturnType<typeof readPickResults> = [];
    let damaged: ReturnType<typeof readPickResults> = [];
    let audit: string | null = null;
    if (command.action === "pick") {
      const line = hold.lines[command.lineNo - 1];
      if (!Number.isSafeInteger(command.lineNo) || !line || command.quantity !== line.quantity) {
        throw new WarehouseConflict("Confirm the full reserved quantity for the selected line");
      }
      if (line.pickedAt) return { list: pickListView(so, hold, warehouse), changed: false, discrepancy: false };
      if (hold.packedAt) throw new WarehouseConflict("Packed orders cannot be picked again");
      nextHold.lines = hold.lines.map((row, index) => index === command.lineNo - 1
        ? { ...row, pickedBy: actor, pickedAt: now } : row);
      nextOrder.nextRequiredAction = nextHold.lines.every((row) => row.pickedAt) ? "Pack and confirm the parcel" : "Pick remaining lines";
    } else if (command.action === "pack") {
      if (hold.packedAt) return { list: pickListView(so, hold, warehouse), changed: false, discrepancy: false };
      if (!hold.lines.every((line) => line.pickedAt && line.pickedBy)) throw new WarehouseConflict("Pick every reserved line before confirming the parcel is packed");
      nextHold.packedAt = now;
      nextHold.packedBy = actor;
      nextOrder.workflowStatus = "packed";
      nextOrder.pickPackDiscrepancy = null;
      nextOrder.nextRequiredAction = "Prepare marketplace dispatch note with courier and AWB";
    } else if (command.action === "complete") {
      if (hold.packedAt) return { list: pickListView(so, hold, warehouse), changed: false, discrepancy: false };
      const results = readPickResults(command.lines, hold);
      short = results.filter((row) => row.picked !== row.expected);
      damaged = results.filter((row) => row.damaged > 0);
      const describe = (rows: typeof results) => rows.map((row) =>
        `line ${row.lineNo} ${row.sku ?? ""}: expected ${row.expected}, picked ${row.picked}, damaged ${row.damaged}${row.note ? ` (${row.note})` : ""}`).join("; ");
      if (short.length) {
        // The verified quantity is short: the task stays open as an exception until it is resolved.
        nextOrder.pickPackDiscrepancy = { recordedAt: now, recordedBy: actor,
          lines: results.filter((row) => row.picked !== row.expected || row.damaged > 0) };
        nextOrder.workflowStatus = "pick_pack_exception";
        nextOrder.nextRequiredAction = "Resolve the short or damaged units, then complete pick and pack";
        audit = `Pick and pack discrepancy recorded at ${warehouse}: ${describe(nextOrder.pickPackDiscrepancy.lines)}. Stock remains reserved.`;
      } else {
        const parcel = readPackageDetails(command.package);
        nextHold.lines = hold.lines.map((row) => row.pickedAt ? row : { ...row, pickedBy: actor, pickedAt: now });
        nextHold.packedAt = now;
        nextHold.packedBy = actor;
        nextOrder.workflowStatus = "packed";
        nextOrder.pickPackDiscrepancy = null;
        nextOrder.pickPack = { completedAt: now, completedBy: actor, ...parcel,
          damaged: damaged.map((row) => ({ lineNo: row.lineNo, sku: row.sku, quantity: row.damaged, note: row.note })) };
        nextOrder.nextRequiredAction = isDemoOrder(so) ? "Prepare marketplace dispatch note with courier and AWB"
          : isFlipkart(so) ? "Generate the Flipkart label, upload the packing slip, mark Ready to Dispatch and hand the parcel to Flipkart's courier"
          : "Packing slip upload and invoice, then the Easy Ship pickup";
        audit = `Picked and packed at ${warehouse}: SKUs and quantities verified, ${parcel.packages} package(s), ${parcel.weightGrams} g, ` +
          `${parcel.lengthCm} x ${parcel.widthCm} x ${parcel.heightCm} cm. Stock remains reserved.` +
          (damaged.length ? ` Damaged units recorded: ${describe(damaged)}.` : "");
      }
    } else {
      throw new WarehouseConflict("Unknown pick/pack action");
    }
    // The source order may receive a cancellation/shipment before SO sync catches up.
    // A demo order has no source record; its hold and SO are still version-checked.
    const checks: Parameters<typeof db.transactReplacements>[1] = [];
    if (isFlipkart(so)) {
      checks.push(...await flipkartOpenChecks(so, hold.lines));
    } else if (!isDemoOrder(so)) {
      const source = await AmazonOrder.findByAmazonOrderId(so.clientId, hold.externalOrderId);
      if (!source || source.amazonOrderStatus !== "Pending" || !["SellerFlex", "EasyShip", "SelfShip", "FBM"].includes(source.fulfilmentType)) {
        throw new WarehouseConflict("Amazon no longer shows an open seller-fulfilled order. Refresh before continuing.");
      }
      if (command.action !== "pick") await assertAmazonItemsMatch(so, hold.lines);
      checks.push({ pk: source.pk, sk: source.sk, expected: { clientId: so.clientId, amazonOrderStatus: "Pending",
        fulfilmentType: source.fulfilmentType, updatedAt: source.updatedAt } });
    }
    const writes: Parameters<typeof db.transactReplacements>[0] = [
      { item: nextHold, expected: { state: "held", updatedAt: hold.updatedAt } },
      { item: nextOrder, expected: expectedOrder(so) },
    ];
    if (audit) writes.push({ item: buildEntry({ clientId: so.clientId, docType: "sales_order", docId: so.id, docNumber: so.soNumber,
      kind: "status_change", actorId: actor, prevStatus: so.workflowStatus, newStatus: nextOrder.workflowStatus, text: audit }, randomUUID(), now), expected: null });
    const committed = await db.transactReplacements(writes, checks);
    if (!committed) continue;
    if (command.action !== "pick") {
      const issues = [...short, ...damaged.filter((row) => !short.includes(row))];
      await afterCommit(nextOrder, actor, () => issues.length
        ? raiseOrderException({ clientId: so.clientId, order: hold.externalOrderId, reason: "PickPackDiscrepancy",
            message: `${so.soNumber}: ${audit ?? "pick and pack discrepancy"}`, item: issues.map((row) => row.sku).join(", "), owner: "Warehouse" })
        : clearOrderException(so.clientId, hold.externalOrderId, ["PickPackDiscrepancy"], "Pick and pack completed", actor));
    }
    return { list: pickListView(nextOrder, nextHold, warehouse), changed: true, discrepancy: short.length > 0 };
  }
  throw new WarehouseConflict("Pick list or marketplace order changed. Refresh and retry.");
}

export interface DispatchRequest {
  independentShipping?: boolean;
  carrierCode?: string;
  reservedAt: string;
  packedAt: string;
  courier: string;
  awb: string;
  /** Easy Ship pickup: Amazon's carrier collects the parcel, so no shipment confirmation is sent to Amazon. */
  easyShipPickup?: boolean;
  /**
   * Flipkart handover confirmed by Dispatch (like the Easy Ship pickup): Flipkart's courier collected the packed
   * parcel of a shipment marked Ready to Dispatch. WhizUnik records the dispatch and deducts stock.
   */
  marketplaceShipped?: boolean;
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
      const expectedState = command.easyShipPickup ? Boolean(current.easyShip?.pickupConfirmedAt)
        : command.marketplaceShipped ? current.status === "fully_dispatched" : current.workflowStatus === "dispatch_requested";
      if (!expectedState || current.marketplaceHold !== "consumed" ||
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
    const easyShip = command.easyShipPickup === true;
    const flipkart = isFlipkart(so);
    if (flipkart !== (command.marketplaceShipped === true)) {
      throw new WarehouseConflict(flipkart
        ? "Flipkart orders are dispatched by confirming the handover to Flipkart's courier in the Flipkart order flow"
        : "Only a Flipkart shipment can be dispatched from Flipkart's status");
    }
    if (flipkart) {
      const items = await flipkartItems(so);
      const handedOver = ["READY_TO_DISPATCH", ...FLIPKART_SHIPPED_STATES];
      if (!items.length || items.some((item) => !handedOver.includes(String(item.flipkartStatus ?? "").toUpperCase()))) {
        throw new WarehouseConflict("Flipkart does not show this shipment Ready to Dispatch yet; stock was not deducted");
      }
    }
    if (easyShip ? !so.easyShip || so.easyShip.status === "ready_for_pickup" : Boolean(so.easyShip)) {
      throw new WarehouseConflict(easyShip ? "Schedule the Easy Ship pickup before confirming it"
        : "This order is in the Easy Ship task: confirm the Easy Ship pickup instead of a courier dispatch");
    }
    if ((!easyShip && so.workflowStatus !== "packed") || !hold.packedAt || hold.packedAt !== command.packedAt ||
        hold.reservedAt !== command.reservedAt || !hold.lines.every((line) => line.pickedAt && line.pickedBy)) {
      throw new WarehouseConflict("Only the current, fully packed parcel can be dispatched");
    }
    // Five writes including the confirmation job, plus one source condition.
    if (hold.lines.length > 94) throw new WarehouseConflict("This order exceeds the atomic dispatch limit (94 lines). No stock was deducted.");
    const demo = isDemoOrder(so);
    const source = demo || flipkart ? null : await AmazonOrder.findByAmazonOrderId(so.clientId, hold.externalOrderId);
    // Amazon marks an Easy Ship order Shipped when its carrier scans the parcel, which can precede this confirmation.
    const openStates = easyShip ? ["Pending", "PartiallyShipped", "Shipped", "Delivered"] : ["Pending"];
    if (!demo && !flipkart && (!source || !openStates.includes(source.amazonOrderStatus) || !["SellerFlex", "EasyShip", "SelfShip", "FBM"].includes(source.fulfilmentType))) {
      throw new WarehouseConflict("Amazon is not showing an open, seller-fulfilled order; stock was not deducted");
    }
    if (!demo && !flipkart && !easyShip && isEasyShipSource(source)) {
      throw new WarehouseConflict("Easy Ship order: Amazon collects the parcel. Upload the packing slip, generate the invoice and schedule the pickup instead of a courier dispatch.");
    }
    const orderItems = demo || flipkart ? [] : await assertAmazonItemsMatch(so, hold.lines);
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
    const channel = demo || flipkart ? so.channel! : "Amazon";
    const dispatchId = channel === "Amazon" ? `amz-${so.id}` : `mkt-${so.id}`;
    const note = { ...buildDispatch({ clientId: so.clientId, goodsSalesOrderId: id,
      dispatchNumber: `DSP-${DEMO_CHANNEL_CODES[channel]}-${hold.externalOrderId}`, soNumber: so.soNumber, customerName: so.customerName,
      deliveryAddress: so.deliveryAddress, warehouse, sourceLocationId: hold.locationId,
      ...(demo ? { deliveryCity: so.city, deliveryState: so.state } : {}),
      channel, dispatchType: "marketplace_sale", transporterName: courier, trackingNumber: awb,
      status: "confirmed", stockDebited: true, debitedAt: now, debitedBy: actor, actualDispatchedAt: now,
      dispatchedById: actor, dispatchedBy: actor, shippingStatus: easyShip || flipkart ? "dispatched" : "packed",
      shippingNotes: easyShip ? "Handed to Amazon Easy Ship; tracking follows Amazon"
        : flipkart ? "Handed to Flipkart's courier (handover confirmed in WhizUnik); tracking follows Flipkart"
        : demo ? `DEMO order: awaiting simulated ${channel} shipment confirmation` : "Awaiting Amazon shipment confirmation",
      lines: so.lines.map((line) => ({ ...line, packedQty: line.orderedQty, dispatchedQty: line.orderedQty,
        deliveredQty: 0, returnedQty: 0, lineValue: line.lineTotal })),
    }, dispatchId, now), ...(easyShip ? { easyShip: true } : flipkart ? { marketplaceConfirmationStatus: "accepted" as const }
      : { marketplaceConfirmationStatus: "pending" as const }),
      externalOrderId: hold.externalOrderId, ...(demo ? { demo: true } : {}) };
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
    // An Easy Ship parcel is tracked by Amazon itself: no shipment confirmation job is queued.
    const job = source && !easyShip ? buildShipmentJob(so.clientId, so.id, source, dispatch, orderItems, command.independentShipping === true, carrierCode) : null;
    const tracking = easyShip ? so.easyShip! : null;
    // Amazon may already be past the pickup scan; keep its later tracking step.
    const trackingStatus = tracking && (easyShipRank(tracking.status) > easyShipRank("picked_up") || tracking.status === "delivery_exception")
      ? tracking.status : "picked_up";
    const next: GoodsSalesOrder = { ...so, updatedAt: now, marketplaceDispatch: dispatch, marketplaceHold: "consumed",
      stockStatus: null, lines: so.lines.map((line) => ({ ...line, dispatchedQty: line.orderedQty })),
      ...(tracking ? { status: "fully_dispatched" as const, workflowStatus: trackingStatus, currentOwnerRole: "dispatch",
          nextRequiredAction: "Track the Easy Ship shipment until delivery",
          easyShip: { ...tracking, status: trackingStatus, trackingId: awb, carrier: courier, pickupConfirmedAt: now, pickupConfirmedBy: actor,
            events: [...tracking.events, { status: "picked_up" as const, at: now, source: "dispatch",
              detail: `Pickup confirmed by ${actor}; ${dispatch.number} issued and stock deducted` }] } }
        : flipkart ? { status: "fully_dispatched" as const, workflowStatus: "in_transit", currentOwnerRole: "dispatch",
          nextRequiredAction: "Flipkart's courier is delivering the parcel; WhizUnik follows Flipkart's status" }
        : { workflowStatus: "dispatch_requested", currentOwnerRole: "operations",
          nextRequiredAction: demo ? `Send the simulated ${channel} shipment confirmation` : "Await marketplace shipment confirmation" }) };
    const committed = await db.transactReplacements([
      { item: { ...version, revision: randomUUID() }, expected: { revision: version.revision } },
      { item: next, expected: expectedOrder(so) },
      { item: { ...hold, state: "consumed", dispatchId, consumedBy: actor, consumedAt: now, updatedAt: now,
        lines: hold.lines.map((line, index) => ({ ...line, movementId: movements[index].id })) }, expected: { state: "held", updatedAt: hold.updatedAt } },
      { item: note, expected: null }, ...(job ? [{ item: job, expected: null }] : []), ...movements.map((item) => ({ item, expected: null })),
    ], source ? [{ pk: source.pk, sk: source.sk, expected: { amazonOrderStatus: source.amazonOrderStatus, updatedAt: source.updatedAt,
      clientId: so.clientId, fulfilmentType: source.fulfilmentType } }] : []);
    if (committed) {
      await afterCommit(next, actor, () => queueInventory(next, "dispatched", hold.lines));
      return { dispatch, changed: true };
    }
  }
  throw new WarehouseConflict("Order or warehouse changed during dispatch. Refresh and retry.");
}

/** Close the race between Amazon status sync and warehouse approval. Never infer
 * a local stock-out from an external shipment, or release shipped goods as sellable. */
export async function applyAmazonTerminalState(id: string, state: "shipped" | "cancelled", clientId: string,
  incoming?: GoodsSalesOrderLine[], reason?: string | null) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readOrder(id);
    const market = so.channel ?? "Amazon";
    const cancelReason = String(reason ?? "").trim().slice(0, 300) || `Cancelled on ${market} (${market} supplied no reason)`;
    if (so.clientId !== clientId) throw new WarehouseConflict(`${market} order belongs to another account`);
    const now = nextTimestamp(so.updatedAt);
    const held = so.marketplaceHold === "held";
    const cancellation = (stage: string, reversal: "not_required" | "pending"): NonNullable<GoodsSalesOrder["cancellation"]> => ({
      reason: cancelReason, cancelledAt: now, recordedBy: `${market} sync`, stage, reversal, reversalBy: null, reversalAt: null, creditNoteId: null });
    const audit = (text: string, newStatus: string) => ({ item: buildEntry({ clientId: so.clientId, docType: "sales_order", docId: so.id,
      docNumber: so.soNumber, kind: "status_change" as const, prevStatus: so.workflowStatus, newStatus, text }, randomUUID(), now), expected: null });
    if (so.marketplaceHold === "consumed") {
      // A generic Shipped/Delivered feed cannot acknowledge this particular AWB.
      // Post-handoff cancellation belongs to returns; it never reverses a stock-out here.
      if (state === "shipped" || so.workflowStatus === "return_review_required") return so;
      const flagged: GoodsSalesOrder = { ...so, updatedAt: now, workflowStatus: "return_review_required",
        currentOwnerRole: "warehouse", nextRequiredAction: "Inspect the post-dispatch return before restocking",
        cancellation: cancellation("after_dispatch", "not_required") };
      if (await db.transactReplacements([{ item: flagged, expected: expectedOrder(so) },
        audit(`${market} cancelled the order after dispatch (${cancelReason}). Stock is credited only after the goods return and are inspected.`, "return_review_required")])) {
        await afterCommit(flagged, null, async () => undefined);
        return flagged;
      }
      continue;
    }
    // Amazon marks an Easy Ship order Shipped at its carrier's pickup scan. The Easy Ship task records
    // that scan and asks Dispatch to confirm the pickup; only that confirmation deducts stock.
    if (state === "shipped" && held && so.easyShip) return so;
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
      nextRequiredAction: state === "shipped" && held ? `Reconcile the ${market} shipment against local stock-out` : null,
      ...computeTotals(lines, so.freight),
      lines: state === "shipped" ? lines.map((line) => ({ ...line, dispatchedQty: line.orderedQty })) : lines,
      ...(state === "cancelled" ? { warehouseStatus: null } : {}),
    };
    const writes: Parameters<typeof db.transactReplacements>[0] = [{ item: next, expected: expectedOrder(so) }];
    let released: ReservedLine[] = [];
    if (held && state === "cancelled") {
      const hold = await db.getItem(marketplaceHoldsPk(clientId, so.dispatchLocation!), id, true) as WarehouseHold | null;
      if (hold?.state !== "held") throw new WarehouseConflict("Reservation ledger is inconsistent; stock was not released");
      const started = Boolean(hold.packedAt) || hold.lines.some((line) => line.pickedAt);
      if (started) {
        // Goods have left the shelf. The reservation stays until the warehouse verifies they are back.
        Object.assign(next, { workflowStatus: "cancel_reversal_pending", stockStatus: "reserved", currentOwnerRole: "warehouse",
          nextRequiredAction: "Verify the picked goods and return them to available stock",
          cancellation: cancellation(hold.packedAt ? "packed" : "picking_started", "pending") });
        writes.push(audit(`${market} cancelled the order after picking started (${cancelReason}). Warehouse reversal task created; stock stays reserved until verified.`, "cancel_reversal_pending"));
      } else {
        next.marketplaceHold = "released";
        next.cancellation = cancellation("reserved", "not_required");
        released = hold.lines;
        writes.push({ item: { ...hold, state: "released", releasedAt: now, releasedBy: `${market} sync`,
          releaseReason: "Cancelled before dispatch", updatedAt: now }, expected: { state: "held", updatedAt: hold.updatedAt } },
          audit(`${market} cancelled the order (${cancelReason}). The stock reservation was released.`, "cancelled"));
      }
    } else if (state === "cancelled") {
      next.cancellation = cancellation("before_reservation", "not_required");
      writes.push(audit(`${market} cancelled the order (${cancelReason}). No stock was reserved.`, "cancelled"));
    }
    if (await db.transactReplacements(writes)) {
      await afterCommit(next, null, async () => {
        if (released.length) await queueInventory(next, "released", released);
        if (state === "cancelled") await clearOrderException(clientId, so.externalOrderId!, ["StockShortage", "PickPackDiscrepancy"], `Order cancelled on ${market}`, `${market} sync`);
      });
      return next;
    }
  }
  throw new WarehouseConflict("Order changed during status sync; retry");
}

export interface CancelReversal {
  /** Units found damaged while verifying the picked goods; they go to quarantine, not back to available stock. */
  lines?: { lineNo: number; damagedQty: number }[];
  note?: string | null;
  quarantine?: { id: string; name: string } | null;
}

/** Warehouse reversal of an order cancelled after picking started: verify the goods, then release the reservation. */
export async function completeCancelReversal(id: string, command: CancelReversal, actor: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readOrder(id);
    if (so.cancellation?.reversal === "verified" && so.marketplaceHold === "released") return { order: so, changed: false };
    if (so.status !== "cancelled" || so.workflowStatus !== "cancel_reversal_pending" || so.marketplaceHold !== "held" || !so.dispatchLocation) {
      throw new WarehouseConflict("No cancellation reversal is pending for this order");
    }
    const pk = marketplaceHoldsPk(so.clientId, so.dispatchLocation);
    const [hold, version] = await Promise.all([db.getItem(pk, id, true) as Promise<WarehouseHold | null>, db.getItem(pk, "VERSION", true)]);
    if (hold?.state !== "held" || !version?.revision) throw new WarehouseConflict("Reservation ledger is inconsistent; stock was not released");
    const damagedByLine = new Map<number, number>();
    for (const raw of command.lines ?? []) {
      const lineNo = Number(raw?.lineNo);
      const qty = Number(raw?.damagedQty);
      const line = hold.lines[lineNo - 1];
      if (!Number.isSafeInteger(lineNo) || !line || damagedByLine.has(lineNo) || !Number.isSafeInteger(qty) || qty < 0 || qty > line.quantity) {
        throw new WarehouseConflict("Damaged quantity must be a whole number from 0 to the reserved quantity of its line");
      }
      if (qty > 0) damagedByLine.set(lineNo, qty);
    }
    if (damagedByLine.size && !command.quarantine) throw new WarehouseConflict("A quarantine location is required for damaged units");
    const now = nextTimestamp(hold.updatedAt > so.updatedAt ? hold.updatedAt : so.updatedAt);
    const warehouse = hold.locationName ?? hold.locationId;
    const movements = hold.lines.flatMap((line, index) => {
      const quantity = damagedByLine.get(index + 1) ?? 0;
      if (!quantity) return [];
      const base = { clientId: so.clientId, productId: line.productId, sku: line.sku, itemName: so.lines[index].name,
        unit: so.lines[index].unit, quantity, status: "confirmed" as const, channel: so.channel ?? "Amazon", salesOrderId: id,
        linkedDocumentType: "Sales Order", linkedDocumentNumber: so.soNumber, createdById: actor, confirmedById: actor, confirmedAt: now,
        notes: `Found damaged while reversing cancelled ${so.channel} order ${so.externalOrderId}` };
      // Damaged units leave the sellable location and enter quarantine; both movements name this order.
      return [
        buildMovement({ ...base, direction: "out", warehouse, sourceLocationId: hold.locationId, reason: "Damage",
          dispatchType: "damage_sample_adjustment" }, `cancel-${id}-line-${index + 1}-out`, now),
        buildMovement({ ...base, direction: "in", warehouse: command.quarantine!.name, destinationLocationId: command.quarantine!.id,
          reason: "Damage: quarantine (not sellable)" }, `cancel-${id}-line-${index + 1}-in`, now),
      ];
    });
    const damagedTotal = [...damagedByLine.values()].reduce((sum, qty) => sum + qty, 0);
    const note = typeof command.note === "string" && command.note.trim() ? command.note.trim().slice(0, 300) : null;
    const base = so.cancellation ?? { reason: `Cancelled on ${so.channel}`, cancelledAt: so.updatedAt, recordedBy: `${so.channel} sync`,
      stage: "picking_started", reversal: "pending" as const, reversalBy: null, reversalAt: null, creditNoteId: null };
    const next: GoodsSalesOrder = { ...so, updatedAt: now, workflowStatus: "cancelled", marketplaceHold: "released", stockStatus: null,
      currentOwnerRole: null, nextRequiredAction: null, cancellation: { ...base, reversal: "verified", reversalBy: actor, reversalAt: now } };
    const committed = await db.transactReplacements([
      { item: { ...version, revision: randomUUID() }, expected: { revision: version.revision } },
      { item: next, expected: expectedOrder(so) },
      { item: { ...hold, state: "released", releasedAt: now, releasedBy: actor, releaseReason: "Cancelled after picking; goods verified back to stock",
        updatedAt: now }, expected: { state: "held", updatedAt: hold.updatedAt } },
      ...movements.map((item) => ({ item, expected: null })),
      { item: buildEntry({ clientId: so.clientId, docType: "sales_order", docId: so.id, docNumber: so.soNumber, kind: "status_change", actorId: actor,
        prevStatus: "cancel_reversal_pending", newStatus: "cancelled",
        text: `Warehouse verified the cancelled order's goods at ${warehouse}; reservation released.` +
          (damagedTotal ? ` ${damagedTotal} damaged unit(s) moved to ${command.quarantine!.name}.` : "") + (note ? ` Note: ${note}` : "") },
        randomUUID(), now), expected: null },
    ]);
    if (!committed) continue;
    await afterCommit(next, actor, async () => {
      await queueInventory(next, "released", hold.lines.map((line, index) => ({ ...line, quantity: line.quantity - (damagedByLine.get(index + 1) ?? 0) })));
      if (damagedTotal) await queueInventory(next, "damaged", hold.lines.map((line, index) => ({ ...line, quantity: damagedByLine.get(index + 1) ?? 0 })));
    });
    return { order: next, changed: true };
  }
  throw new WarehouseConflict("Order or warehouse changed during the reversal. Refresh and retry.");
}

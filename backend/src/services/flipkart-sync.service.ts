/**
 * Import Flipkart orders from the Flipkart Seller API into MarketplaceFlipkartOrder records
 * (one record per order item, keyed by Flipkart's orderItemId, so a sync never duplicates).
 *
 * Each sync reads:
 * - every open shipment (preDispatch: approved → ready to dispatch), with its delivery city/state/PIN;
 * - shipped, delivered and returned shipments, and cancelled ones, ordered in the last FLIPKART_SYNC_DAYS days.
 *
 * Read-only towards Flipkart. Buyer names, street address and phone numbers are not stored.
 */
import { config } from "../config.js";
import * as db from "../dynamodb.js";
import * as FlipkartOrder from "../models/marketplace-flipkart-order.js";
import {
  listShipments, shipmentDetails, shipmentsByOrderItems,
  type FlipkartOrderItem, type FlipkartShipment, type ShipmentFilter,
} from "./flipkart-api.service.js";

export const PRE_DISPATCH_STATES = ["APPROVED", "PACKING_IN_PROGRESS", "PACKED", "FORM_FAILED", "READY_TO_DISPATCH"];

/** Flipkart order item status → the dashboard's order status. */
export function dashboardStatus(status: string): FlipkartOrder.MarketplaceFlipkartOrder["orderStatus"] {
  switch (String(status).toUpperCase()) {
    case "APPROVED": return "APPROVED";
    case "PACKING_IN_PROGRESS": return "PACKING";
    case "PACKED": case "FORM_FAILED": return "PACKED";
    case "READY_TO_DISPATCH": return "READY_TO_DISPATCH";
    case "SHIPPED": case "PICKUP_COMPLETE": return "DISPATCHED";
    case "DELIVERED": return "DELIVERED";
    case "CANCELLED": return "CANCELLED";
    case "RETURN_REQUESTED": case "RETURNED": return "RETURNED";
    default: return "APPROVED";
  }
}

function fulfilment(profile: string | undefined): FlipkartOrder.MarketplaceFlipkartOrder["fulfilmentType"] {
  const p = String(profile ?? "").toUpperCase();
  if (p.includes("FBF")) return "FBF";
  if (p.includes("SMART")) return "Smart";
  return "Non-Smart";
}

function amount(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export interface FlipkartSyncResult {
  ok: boolean;
  /** followed: shipments read directly by order item id (items under return, or no longer found by the search). */
  shipments: { open: number; shipped: number; pickedUp?: number; cancelled: number; followed?: number };
  orderItems: number;
  created: number;
  updated: number;
  unchanged: number;
  errors: string[];
  startedAt: string;
  finishedAt: string;
}

export function orderItemRecord(
  clientId: string,
  shipment: FlipkartShipment,
  item: FlipkartOrderItem,
  address: FlipkartOrder.MarketplaceFlipkartOrder["deliveryAddress"] | null,
): FlipkartOrder.FlipkartOrderSync {
  const quantity = Math.max(1, Number(item.quantity) || 1);
  const price = item.priceComponents ?? ({} as FlipkartOrderItem["priceComponents"]);
  // Flipkart's prices are for the whole order item (all units, GST included).
  const lineTotal = amount(price.sellingPrice);
  return {
    clientId,
    source: "flipkart_api",
    flipkartOrderId: item.orderId,
    orderItemId: item.orderItemId,
    orderDate: item.orderDate,
    fsn: item.fsn,
    sku: item.sku,
    title: item.title || item.sku,
    quantity,
    sellingPrice: amount(lineTotal / quantity),
    totalPrice: amount(price.totalPrice ?? lineTotal),
    customerPrice: amount(price.customerPrice),
    shippingCharge: amount(price.shippingCharge),
    flipkartDiscount: amount(price.flipkartDiscount),
    // GST included in the line at 18% unless Flipkart reports otherwise (it does not report tax here).
    taxAmount: amount(lineTotal - lineTotal / 1.18),
    fulfilmentType: fulfilment(item.serviceProfile),
    orderStatus: dashboardStatus(item.status),
    flipkartStatus: item.status,
    paymentType: String(item.paymentType).toUpperCase() === "COD" ? "COD" : "PREPAID",
    deliveryAddress: address ?? { city: "", state: "", postalCode: "" },
    shipmentId: shipment.shipmentId,
    dispatchByDate: shipment.dispatchByDate ?? null,
    locationId: shipment.locationId ?? null,
    hsn: item.hsn ?? null,
    onHold: shipment.hold === true,
  };
}

/** Item statuses after which Flipkart does not move an order item any further. */
const FINAL_ITEM_STATES = ["CANCELLED", "RETURNED"];
/** How long an item under return is followed to its end (Flipkart keeps about 90 days of returns). */
const FOLLOW_DAYS = 90;

/**
 * Pull Flipkart orders into WhizUnik. Safe to run repeatedly.
 *
 * Flipkart's state search finds open, shipped/delivered/picked-up and cancelled shipments, but not
 * items under return. So, after the search, items WhizUnik already has that the search no longer
 * returns (and are not final), plus the items of Flipkart returns (`returnItemIds`) not imported yet,
 * are read directly by order item id. An item older than the order window found only through a
 * return is not imported as an order.
 */
export async function syncFlipkartOrders(clientId: string, options: { returnItemIds?: string[]; days?: number } = {}): Promise<FlipkartSyncResult> {
  const startedAt = db.nowISO();
  const result: FlipkartSyncResult = { ok: false, shipments: { open: 0, shipped: 0, cancelled: 0 }, orderItems: 0,
    created: 0, updated: 0, unchanged: 0, errors: [], startedAt, finishedAt: startedAt };
  const to = new Date();
  const from = new Date(to.getTime() - (options.days ?? config.flipkart.syncDays) * 86_400_000);
  // Unfinished items already imported are followed over the full order window, also in a quick run.
  const followWindowStart = to.getTime() - config.flipkart.syncDays * 86_400_000;
  const window = { from: from.toISOString(), to: to.toISOString() };
  const filters: [keyof FlipkartSyncResult["shipments"], ShipmentFilter][] = [
    ["open", { type: "preDispatch", states: PRE_DISPATCH_STATES }],
    ["shipped", { type: "postDispatch", states: ["SHIPPED", "DELIVERED"], orderDate: window }],
    // A search of PICKUP_COMPLETE together with other states returns almost nothing: it is asked on its own.
    ["pickedUp", { type: "postDispatch", states: ["PICKUP_COMPLETE"], orderDate: window }],
    ["cancelled", { type: "cancelled", states: ["CANCELLED"], orderDate: window }],
  ];

  const shipments: FlipkartShipment[] = [];
  const openIds = new Set<string>();
  for (const [kind, filter] of filters) {
    try {
      const rows = await listShipments(filter);
      result.shipments[kind] = rows.length;
      shipments.push(...rows);
      if (kind === "open") rows.forEach((s) => openIds.add(s.shipmentId));
    } catch (err: any) {
      result.errors.push(`${kind}: ${err?.message ?? err}`);
    }
  }
  if (result.errors.length === filters.length) {
    result.finishedAt = db.nowISO();
    return result;
  }

  const existing = new Map((await FlipkartOrder.listAll(clientId))
    .filter((r) => r.source === "flipkart_api")
    .map((r) => [r.orderItemId, r]));

  // Items the search cannot find: under return, or moved on after leaving the search's states.
  const found = new Set(shipments.flatMap((s) => (s.orderItems ?? []).map((i) => i.orderItemId)));
  const followFrom = to.getTime() - FOLLOW_DAYS * 86_400_000;
  // Inside the order window every unfinished item is followed; older ones only while under return (a new
  // return on an older delivered item arrives through `returnItemIds`).
  const follow = [...existing.values()]
    .filter((r) => {
      const status = String(r.flipkartStatus ?? "").toUpperCase();
      if (found.has(r.orderItemId) || FINAL_ITEM_STATES.includes(status)) return false;
      const ordered = Date.parse(r.orderDate);
      return ordered >= followWindowStart || (status.startsWith("RETURN") && ordered >= followFrom);
    })
    .map((r) => r.orderItemId);
  const fromReturns = (options.returnItemIds ?? []).filter((id) => !found.has(id) && !existing.has(id));
  if (follow.length || fromReturns.length) {
    try {
      const direct = await shipmentsByOrderItems([...follow, ...fromReturns]);
      const wanted = new Set([...follow, ...fromReturns]);
      for (const shipment of direct) {
        const items = (shipment.orderItems ?? []).filter((item) => wanted.has(item.orderItemId)
          && (existing.has(item.orderItemId) || Date.parse(item.orderDate) >= followWindowStart));
        if (items.length) shipments.push({ ...shipment, orderItems: items });
      }
      result.shipments.followed = direct.length;
    } catch (err: any) {
      result.errors.push(`followed items: ${err?.message ?? err}`);
    }
  }

  // Delivery city/state/PIN: read for open shipments whose items have none yet.
  const needAddress = [...openIds].filter((id) => {
    const s = shipments.find((x) => x.shipmentId === id);
    return s?.orderItems.some((i) => !existing.get(i.orderItemId)?.deliveryAddress?.postalCode);
  });
  const addresses = new Map<string, FlipkartOrder.MarketplaceFlipkartOrder["deliveryAddress"]>();
  if (needAddress.length) {
    try {
      for (const d of await shipmentDetails(needAddress)) {
        const a = d.deliveryAddress;
        if (a) addresses.set(d.shipmentId, { city: a.city ?? "", state: a.state ?? "", postalCode: a.pinCode ?? "" });
      }
    } catch (err: any) {
      result.errors.push(`addresses: ${err?.message ?? err}`);
    }
  }

  const now = db.nowISO();
  const seen = new Set<string>();
  for (const shipment of shipments) {
    for (const item of shipment.orderItems ?? []) {
      if (!item?.orderItemId || !item.orderId || seen.has(item.orderItemId)) continue;
      seen.add(item.orderItemId);
      try {
        const record = orderItemRecord(clientId, shipment, item, addresses.get(shipment.shipmentId) ?? null);
        result[await FlipkartOrder.upsertFromApi(record, existing.get(item.orderItemId) ?? null, now)] += 1;
      } catch (err: any) {
        result.errors.push(`order item ${item.orderItemId}: ${err?.message ?? err}`);
      }
    }
  }
  result.orderItems = seen.size;
  result.ok = result.errors.length === 0;
  result.finishedAt = db.nowISO();
  return result;
}

export interface FlipkartRunResult {
  /** quick: new and open orders and recent status changes (every few minutes); full: also 90-day follow-up, returns and listings. */
  mode?: "quick" | "full";
  result: FlipkartSyncResult;
  /** Sales Order mirror of the Flipkart orders (null when Flipkart is not in MARKETPLACE_SO_CHANNELS). */
  salesOrders: import("./marketplace-sales-orders.service.js").SalesOrderSyncResult | null;
  /** Listings (price, status, stock) and returns read in the same run. */
  catalogue: import("./flipkart-catalog-sync.service.js").FlipkartCatalogResult | null;
}

let running: Promise<FlipkartRunResult> | null = null;
let lastRun: FlipkartRunResult | null = null;
let lastFullAt = 0;

/** The latest finished Flipkart sync (manual or scheduled). */
export const lastFlipkartRun = () => lastRun;

/** How far back a quick run searches shipped and cancelled orders (open orders are always read in full). */
export const QUICK_SYNC_DAYS = 3;

/**
 * Import Flipkart orders, then mirror them into Sales Orders and follow each shipment (invoice,
 * dispatch, delivery, returns). One run at a time: a request while a run is going gets that run.
 *
 * A quick run (the 5-minute schedule, like Amazon) reads open orders, orders shipped or cancelled in the
 * last few days and every unfinished order already imported. A full run (manual, and every 30 minutes)
 * also reads all customer and courier returns and the listings (price, status, stock).
 */
export function runFlipkartSync(clientId: string, mode: "quick" | "full" = "full"): Promise<FlipkartRunResult> {
  if (running) return running;
  running = (async () => {
    const { syncMarketplaceSalesOrders, enabledChannels } = await import("./marketplace-sales-orders.service.js");
    const { readFlipkartReturns, syncFlipkartCatalog } = await import("./flipkart-catalog-sync.service.js");
    const { liveFlipkartReader } = await import("./flipkart-order-flow.service.js");
    const full = mode === "full";
    // Returns are read once, first: their items are followed by the order import, and the same list
    // serves the Returns tab and the order flow (Return Requests).
    let returns: Awaited<ReturnType<typeof readFlipkartReturns>> | null = null;
    let returnsError: string | null = null;
    if (full) {
      try { returns = await readFlipkartReturns(); } catch (err: any) { returnsError = err?.message ?? String(err); }
    }
    // Only returns raised inside the order window can belong to an order inside it (a return comes after
    // its order); older ones are left to the Returns tab, which reads their item once.
    const windowStart = Date.now() - config.flipkart.syncDays * 86_400_000;
    const returnItemIds = (returns ?? []).filter((r) => !r.createdDate || Date.parse(r.createdDate) >= windowStart).map((r) => r.orderItemId);
    const result = await syncFlipkartOrders(clientId, { returnItemIds, ...(full ? {} : { days: QUICK_SYNC_DAYS }) });
    const salesOrders = result.orderItems > 0 && enabledChannels().includes("Flipkart")
      ? (await syncMarketplaceSalesOrders(clientId, ["Flipkart"], { flipkartReader: liveFlipkartReader(returns ?? undefined) }))[0] ?? null
      : null;
    // A quick run keeps the listings and returns of the last full run.
    const catalogue = full ? (result.ok ? await syncFlipkartCatalog(clientId, returns, returnsError) : null) : lastRun?.catalogue ?? null;
    if (full) lastFullAt = Date.now();
    lastRun = { mode, result, salesOrders, catalogue };
    return lastRun;
  })().finally(() => { running = null; });
  return running;
}

/** Scheduled Flipkart sync for the shared seller account (read-only towards Flipkart). */
export function startFlipkartScheduledSync(intervalMinutes = config.flipkart.syncIntervalMinutes,
  fullEveryMinutes = config.flipkart.fullSyncIntervalMinutes) {
  const clientId = config.flipkart.sharedClientId;
  if (!config.flipkart.isConfigured || !intervalMinutes) return;
  if (!clientId) {
    console.warn("[flipkart-sync] Scheduled sync off: set FLIPKART_SHARED_CLIENT_ID (or AMAZON_SHARED_CLIENT_ID) to the seller's client id");
    return;
  }
  setInterval(() => {
    // A run still going (a full run can take several minutes) is not started again.
    if (running) return;
    const mode = Date.now() - lastFullAt >= fullEveryMinutes * 60_000 ? "full" : "quick";
    runFlipkartSync(clientId, mode)
      .then(({ result, salesOrders }) => {
        if (!result.ok || (salesOrders?.errors.length ?? 0) > 0) {
          console.error(`[flipkart-sync] scheduled ${mode} run finished with errors:`, [...result.errors, ...(salesOrders?.errors ?? [])].slice(0, 5));
        }
      })
      .catch((err) => console.error("[flipkart-sync] scheduled run failed:", err));
  }, intervalMinutes * 60_000).unref?.();
}

/**
 * Marketplace orders → WhizUnik Sales Orders.
 *
 * Every order synced from a marketplace (Amazon, and optionally Flipkart and
 * Myntra) is also saved as a Sales Order, so it shows in the ordinary Sales
 * Order list. One Sales Order per marketplace order, never two:
 *
 *   - A lookup record per (channel, marketplace order id) is claimed with a
 *     conditional write before the Sales Order is created, so two sync runs
 *     cannot both create it.
 *   - Later runs only update the Sales Order when the marketplace status or
 *     lines change.
 *
 * Status mapping (the marketplace is the source of truth for these orders):
 *   open      → "warehouse_pending" (to be picked, packed and dispatched)
 *   shipped   → "fully_dispatched"  (already shipped; dispatched qty = ordered)
 *   cancelled → "cancelled"
 *
 * Nothing here reserves or moves stock and nothing goes to Tally: marketplace
 * invoices follow the month-end export, not the ordinary sales queue. An order
 * already cancelled when first seen never became a sale, so it gets no Sales
 * Order.
 */
import { createHash } from "crypto";
import * as db from "../dynamodb.js";
import * as GoodsSO from "../models/goods-sales-order.js";
import * as AmazonOrder from "../models/marketplace-amazon-order.js";
import * as AmazonSkuMapping from "../models/marketplace-amazon-sku-mapping.js";
import * as FlipkartOrder from "../models/marketplace-flipkart-order.js";
import * as Myntra from "../models/marketplace-myntra.js";
import * as Product from "../models/product.js";
import { applyAmazonTerminalState } from "./marketplace-warehouse.service.js";
import { applyEasyShipStatus, flagCancellationRequest, handleAmazonCancellation } from "./amazon-easy-ship.service.js";
import { syncOrderTasks } from "./marketplace-action-center.js";
import { nextTimestamp, orderTimeline } from "./marketplace-order-store.js";
import { sharedAmazonClientId } from "../lib/amazon-client.js";
import { clearOrderException, raiseOrderException } from "./marketplace-exceptions.js";
import { followFlipkartShipment, liveFlipkartReader, shipmentStatus,
  type FlipkartReader, type FlipkartShipmentState } from "./flipkart-order-flow.service.js";

export type MarketplaceChannel = "Amazon" | "Flipkart" | "Myntra";
export type ChannelOrderState = "open" | "shipped" | "cancelled";

export interface ChannelOrderLine {
  sku: string;
  name: string;
  quantity: number;
  /** Price per unit as charged by the marketplace (GST included). */
  unitPrice: number;
  /** Promotion discount on the whole line, as reported by the marketplace. */
  discount?: number;
  /** Shipping charged to the buyer for this line, and any shipping discount. */
  shipping?: number;
  shippingDiscount?: number;
  /** Item and shipping tax amounts reported by the marketplace (already inside the prices). */
  tax?: number;
  shippingTax?: number;
}

export interface ChannelOrder {
  /** Flipkart: the shipment this Sales Order follows (one Sales Order per Flipkart shipment). */
  flipkart?: FlipkartShipmentState | null;
  itemsSyncedAt?: string | null;
  /** Amazon EasyShipShipmentStatus, when the order is an Easy Ship order. */
  easyShipStatus?: string | null;
  /** The buyer asked Amazon to cancel an order that is still open. */
  cancelRequest?: { reason: string | null } | null;
  channel: MarketplaceChannel;
  externalOrderId: string;
  orderDate: string | null;
  state: ChannelOrderState;
  fulfilment: string | null;
  address: string | null;
  city: string | null;
  stateName: string | null;
  lines: ChannelOrderLine[];
  /** Amazon: lines come from the item records, not from the order header (which carries no tax). */
  itemLines?: boolean;
}

export interface SalesOrderSyncResult {
  channel: MarketplaceChannel;
  seen: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  errors: string[];
}

const SO_PREFIX: Record<MarketplaceChannel, string> = { Amazon: "AMZ", Flipkart: "FK", Myntra: "MYN" };

/** Channels whose open orders run the WhizUnik flow: SKU mapping, warehouse approval, tasks, cancellation handling. */
const LIVE_FLOW: MarketplaceChannel[] = ["Amazon", "Flipkart"];
const isLive = (channel: MarketplaceChannel) => LIVE_FLOW.includes(channel);

// ── Lookup records: one per (channel, marketplace order id) ──────────────────

interface SalesOrderRef {
  /** Flipkart: the order entered WhizUnik while open, so its Flipkart status is followed (invoice, dispatch, delivery, returns). */
  flow?: boolean;
  flipkartStatus?: string | null;
  /** Flipkart: a follow-up step could not finish (e.g. no invoice on Flipkart yet); the next sync retries it. */
  followPending?: boolean;
  itemsSyncedAt?: string | null;
  /** Price rules the Sales Order was last checked against (see PRICING_VERSION). */
  pricing?: number;
  /** The marketplace address is on the Sales Order. */
  addressSaved?: boolean;
  easyShipStatus?: string | null;
  cancelRequested?: boolean;
  /** Account the Sales Order is known to belong to (set once all Amazon data is under one shared account). */
  account?: string;
  pk: string;
  sk: string;
  entityType: "MarketplaceSalesOrderRef";
  channel: MarketplaceChannel;
  externalOrderId: string;
  salesOrderId: string | null;
  state: ChannelOrderState;
  contentHash: string;
  /** Snapshot for pending Amazon orders; absent on refs created before the mapping gate. */
  skuLinks?: { sku: string; productId: string }[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Raise this to have the next sync check the prices of every mirrored order once.
 * 2: Amazon prices include GST; orders saved at 0 between 21 and 22 Dec 2026 are repaired.
 */
const PRICING_VERSION = 2;

const refPk = (channel: MarketplaceChannel) => `MARKETPLACE_SO_REF#${channel}`;

async function loadRefs(channel: MarketplaceChannel): Promise<Map<string, SalesOrderRef>> {
  const refs = new Map<string, SalesOrderRef>();
  let startKey: Record<string, any> | undefined;
  do {
    const page = await db.queryByPk(refPk(channel), { limit: 1000, exclusiveStartKey: startKey });
    for (const r of page.items as SalesOrderRef[]) refs.set(r.externalOrderId, r);
    startKey = page.lastKey;
  } while (startKey);
  return refs;
}

// ── Pure helpers (exported for tests) ────────────────────────────────────────

export function soStatusFor(state: ChannelOrderState): GoodsSO.GoodsSalesOrderStatus {
  if (state === "shipped") return "fully_dispatched";
  if (state === "cancelled") return "cancelled";
  return "warehouse_pending";
}

export function linesHash(order: Pick<ChannelOrder, "lines">): string {
  const canonical = order.lines
    .map((l) => {
      const charges = [l.discount, l.shipping, l.shippingDiscount].map((n) => Math.round((Number(n) || 0) * 100));
      // Orders without discounts or shipping keep their earlier hash.
      return `${l.sku}|${l.quantity}|${Math.round(l.unitPrice * 100)}${charges.some(Boolean) ? `|${charges.join("|")}` : ""}`;
    })
    .sort()
    .join(";");
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const GST_SLABS = [5, 12, 18, 28, 40];

/**
 * What to multiply an Amazon amount by to include its GST. Amazon India reports ItemPrice without
 * GST and the tax separately (2202.54 + 396.46 = 2599.00). 1 when the tax is not on top of the amount.
 */
export function gstOnTopFactor(amount: number, tax: number): number {
  if (!(amount > 0) || !(tax > 0)) return 1;
  return GST_SLABS.some((rate) => Math.abs(tax - (amount * rate) / 100) <= 0.05) ? 1 + tax / amount : 1;
}

/** Order-level charges reported by the marketplace; freight is shipping net of its discount. */
export function orderCharges(lines: ChannelOrderLine[]) {
  const sum = (pick: (l: ChannelOrderLine) => number | undefined) => round2(lines.reduce((s, l) => s + (Number(pick(l)) || 0), 0));
  const charges = { promotionDiscount: sum((l) => l.discount), shippingCharge: sum((l) => l.shipping),
    shippingDiscount: sum((l) => l.shippingDiscount), itemTax: sum((l) => l.tax), shippingTax: sum((l) => l.shippingTax) };
  return { charges, freight: Math.max(0, round2(charges.shippingCharge - charges.shippingDiscount)) };
}

export interface ProductIndex {
  bySku: Map<string, { id: string; sku: string | null; name: string; unit: string; hsnCode: string | null; gstRate?: number | null; mrp: number | null; color: string | null; size: string | null; model: string | null }>;
  /** Marketplace SKU → WhizUnik SKU (Amazon SKU mappings). */
  mapped: Map<string, string>;
}

function resolveProduct(channel: MarketplaceChannel, sku: string, products: ProductIndex) {
  const key = sku.trim().toUpperCase();
  // Seller SKU mappings (the SKU mapping table) apply to Amazon and Flipkart seller SKUs alike.
  const target = isLive(channel) ? products.mapped.get(key) ?? key : key;
  return products.bySku.get(target.trim().toUpperCase());
}

export function buildSoLines(order: ChannelOrder, products: ProductIndex): GoodsSO.GoodsSalesOrderLine[] {
  const shipped = order.state === "shipped";
  return order.lines.map((l) => {
    const p = resolveProduct(order.channel, l.sku, products);
    const qty = Math.max(0, Number(l.quantity) || 0);
    const unitPrice = Math.round((Number(l.unitPrice) || 0) * 100) / 100;
    const gross = qty * unitPrice;
    const discount = Math.min(gross, Math.max(0, Number(l.discount) || 0));
    return {
      marketplaceSku: l.sku,
      productId: p?.id ?? "",
      sku: p?.sku ?? l.sku,
      name: p?.name ?? l.name ?? l.sku,
      unit: p?.unit ?? "piece",
      orderedQty: qty,
      dispatchedQty: shipped ? qty : 0,
      unitPrice,
      // The marketplace reports the promotion discount as an amount on the line.
      discountPct: discount > 0 && gross > 0 ? (discount / gross) * 100 : null,
      // Marketplace prices already include GST. The catalogue rate only splits the
      // tax out of that price, so the order total stays what the marketplace charged.
      gstRate: p?.gstRate ?? null,
      color: p?.color ?? null,
      size: p?.size ?? null,
      productCode: p?.model ?? p?.sku ?? l.sku,
      mrp: p?.mrp ?? null,
      hsnCode: p?.hsnCode ?? null,
      lineTotal: 0,
      notes: p
        ? `${order.channel} SKU ${l.sku}`
        : `${order.channel} SKU ${l.sku} (not mapped to a WhizUnik product)`,
    };
  });
}

function warehouseHandoff(lines: GoodsSO.GoodsSalesOrderLine[]) {
  const blocked = lines.some((line) => !line.productId);
  return {
    workflowStatus: blocked ? "sku_mapping_required" : "warehouse_pending",
    currentOwnerRole: blocked ? "operations" : "warehouse",
    nextRequiredAction: blocked ? "Link marketplace SKUs to catalogue products" : "Check stock for warehouse approval",
  };
}

function soFields(order: ChannelOrder, products: ProductIndex) {
  const status = soStatusFor(order.state);
  const open = order.state === "open";
  const lines = buildSoLines(order, products);
  return {
    status,
    lines,
    stockStatus: null as any,
    currentOwnerRole: open ? "warehouse" : null,
    nextRequiredAction: open ? "Pick, pack and dispatch" : null,
    workflowStatus: open ? "warehouse_pending" : order.state === "shipped" ? "closed" : "cancelled",
    ...(open && isLive(order.channel) ? warehouseHandoff(lines) : {}),
  };
}

function skuLinks(lines: GoodsSO.GoodsSalesOrderLine[]) {
  return lines.map((line) => ({ sku: GoodsSO.amazonSellerSku(line), productId: line.productId }));
}

/** Refresh just catalogue fields. Never reconstruct a multi-line order from its header. */
export async function refreshAmazonLinks(so: GoodsSO.GoodsSalesOrder, products: ProductIndex) {
  const market = (so.channel === "Flipkart" ? "Flipkart" : "Amazon") as MarketplaceChannel;
  if (so.status !== "warehouse_pending" || so.warehouseStatus === "approved" || so.stockStatus === "reserved") {
    return { changed: false, links: [] };
  }
  const lines = so.lines.map((line) => {
    const sku = GoodsSO.amazonSellerSku(line);
    const product = resolveProduct(market, sku, products);
    if (line.productId === (product?.id ?? "")) return line;
    return {
      ...line, marketplaceSku: sku, productId: product?.id ?? "", sku: product?.sku ?? sku,
      name: product?.name ?? sku, unit: product?.unit ?? "piece", hsnCode: product?.hsnCode ?? null, gstRate: product?.gstRate ?? null,
      mrp: product?.mrp ?? null, color: product?.color ?? null, size: product?.size ?? null,
      productCode: product?.model ?? product?.sku ?? sku,
      notes: product ? `${market} SKU ${sku}` : `${market} SKU ${sku} (not mapped to a WhizUnik product)`,
    };
  });
  const handoff = warehouseHandoff(lines);
  const changed = lines.some((line, i) => line !== so.lines[i]) ||
    so.workflowStatus !== handoff.workflowStatus || so.nextRequiredAction !== handoff.nextRequiredAction;
  if (changed) {
    // If the order was worked on after our read, do not replace its lines or advance the ref.
    await db.updateItemIf(so.pk, so.sk, { lines, ...handoff, updatedAt: db.nowISO() },
      "#status = :pending AND updatedAt = :seen", { ":pending": "warehouse_pending", ":seen": so.updatedAt },
      false, { "#status": "status" });
  }
  return { changed, links: skuLinks(lines) };
}

/**
 * Put the marketplace price on an order saved without a value. Only prices and totals change:
 * status, stock and dispatched quantities stay. An order with a value or an invoice is left alone.
 */
async function repairZeroValue(so: GoodsSO.GoodsSalesOrder, fresh: GoodsSO.GoodsSalesOrderLine[], freight?: number): Promise<boolean> {
  if (Number(so.grandTotal) > 0 || so.marketplaceInvoice) return false;
  const left = [...fresh];
  const lines = so.lines.map((line) => {
    const sku = GoodsSO.amazonSellerSku(line);
    const at = left.findIndex((f) => f.marketplaceSku === sku && f.orderedQty === Number(line.orderedQty));
    if (at < 0) return line;
    const [match] = left.splice(at, 1);
    return { ...line, unitPrice: match.unitPrice, enteredPrice: match.unitPrice, priceMode: "INCLUSIVE" as const, discountPct: match.discountPct };
  });
  const totals = GoodsSO.computeTotals(lines, freight ?? so.freight);
  if (!(totals.grandTotal > 0)) return false;
  const saved = await db.updateItemIf(so.pk, so.sk, { lines: GoodsSO.computeLineTotals(lines), ...totals, updatedAt: db.nowISO() },
    "updatedAt = :seen", { ":seen": so.updatedAt });
  if (!saved) throw new Error("Order changed during sync; retry");
  return true;
}

/** Fill the address of a Sales Order that has none; one entered in WhizUnik is never replaced. */
async function fillAddress(salesOrderId: string, order: ChannelOrder): Promise<boolean> {
  const so = await GoodsSO.get(salesOrderId);
  if (!so) return false;
  const patch: Record<string, unknown> = {};
  if (!so.deliveryAddress && order.address) patch.deliveryAddress = order.address;
  if (!so.billingAddress && order.address) patch.billingAddress = order.address;
  if (!so.city && order.city) patch.city = order.city;
  if (!so.state && order.stateName) patch.state = order.stateName;
  if (!Object.keys(patch).length) return false;
  const saved = await db.updateItemIf(so.pk, so.sk, { ...patch, updatedAt: db.nowISO() }, "updatedAt = :seen", { ":seen": so.updatedAt });
  if (!saved) throw new Error("Order changed during sync; retry");
  return true;
}

/**
 * With one shared Amazon account, an order that an earlier per-user sync saved under another user's
 * account moves to the shared one, where the warehouses and stock are. An order that already has
 * reserved or dispatched stock, or an invoice, stays where those records are. Returns false then.
 */
async function moveToSharedAccount(salesOrderId: string, clientId: string): Promise<boolean> {
  const so = await GoodsSO.get(salesOrderId);
  if (!so || so.clientId === clientId) return true;
  if (so.marketplaceHold || so.marketplaceDispatch || so.marketplaceInvoice || so.demo) return false;
  const at = nextTimestamp(so.updatedAt);
  // A warehouse chosen earlier belongs to the old account.
  const moved: GoodsSO.GoodsSalesOrder = { ...so, clientId, gsi1pk: `CLIENT#${clientId}`, dispatchLocation: null, updatedAt: at };
  // The saved Amazon item records must name the same account, or the warehouse check refuses them.
  const items = (await db.queryAllByPk(`MARKETPLACE_AMAZON_ORDER_ITEM#${so.externalOrderId}`, { consistentRead: true }))
    .filter((item) => item.clientId && item.clientId !== clientId);
  for (const item of items) await db.updateItem(item.pk, item.sk, { clientId, gsi1pk: `CLIENT#${clientId}` });
  const saved = await db.transactReplacements([
    { item: moved, expected: { clientId: so.clientId, updatedAt: so.updatedAt } },
    orderTimeline(moved, at, "Moved to the shared Amazon account, so it uses that account's warehouses and stock."),
  ]);
  if (!saved) throw new Error("Order changed during sync; retry");
  if (moved.status === "warehouse_pending") await syncOrderTasks(moved);
  return true;
}

// ── Core: sync one channel's orders into Sales Orders ────────────────────────

export async function syncChannelOrders(
  clientId: string,
  channel: MarketplaceChannel,
  orders: ChannelOrder[],
  products?: ProductIndex,
  options: { flipkartReader?: FlipkartReader } = {},
): Promise<SalesOrderSyncResult> {
  const result: SalesOrderSyncResult = { channel, seen: orders.length, created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, errors: [] };
  if (!orders.length) return result;
  const index = products ?? (await loadProductIndex(clientId));
  const refs = await loadRefs(channel);
  const now = () => db.nowISO();
  const touchedIds = new Set<string>();
  const failedIds = new Set<string>();

  for (const order of orders) {
    const id = String(order.externalOrderId || "").trim();
    if (!id) {
      result.skipped += 1;
      continue;
    }
    const usableLines = order.lines.filter((l) => l.sku && Number(l.quantity) > 0);
    const hash = linesHash({ lines: usableLines });
    const ref = refs.get(id);
    const money = channel === "Amazon" ? orderCharges(usableLines) : null;

    if (channel === "Amazon" && ref?.salesOrderId && sharedAmazonClientId() === clientId && ref.account !== clientId) {
      try {
        if (await moveToSharedAccount(ref.salesOrderId, clientId)) {
          await db.updateItem(refPk(channel), id, { account: clientId });
          ref.account = clientId;
        }
      } catch (err: any) {
        if (result.errors.length < 20) result.errors.push(`${channel} ${id} account: ${err?.message || err}`);
      }
    }

    // Marketplaces often send the address after the order itself.
    if (ref?.salesOrderId && order.address && !ref.addressSaved) {
      try {
        const filled = await fillAddress(ref.salesOrderId, order);
        await db.updateItem(refPk(channel), id, { addressSaved: true });
        ref.addressSaved = true;
        if (filled) result.updated += 1;
      } catch (err: any) {
        if (result.errors.length < 20) result.errors.push(`${channel} ${id} address: ${err?.message || err}`);
      }
    }

    // Easy Ship shipment tracking follows Amazon's own shipment status. It runs before the
    // order-status handling so a pickup reported by Amazon is never mistaken for a stock-out.
    if (channel === "Amazon" && ref?.salesOrderId && order.easyShipStatus && ref.easyShipStatus !== order.easyShipStatus) {
      try {
        await applyEasyShipStatus(ref.salesOrderId, order.easyShipStatus, clientId);
        await db.updateItem(refPk(channel), id, { easyShipStatus: order.easyShipStatus });
        ref.easyShipStatus = order.easyShipStatus;
      } catch (err: any) {
        if (result.errors.length < 20) result.errors.push(`${channel} ${id} tracking: ${err?.message || err}`);
      }
    }

    // A buyer's cancellation request on an open order holds dispatch until Ecommerce decides.
    if (channel === "Amazon" && ref?.salesOrderId && order.state === "open" && order.cancelRequest && !ref.cancelRequested) {
      try {
        await flagCancellationRequest(ref.salesOrderId, clientId, order.cancelRequest.reason);
        await db.updateItem(refPk(channel), id, { cancelRequested: true });
        ref.cancelRequested = true;
      } catch (err: any) {
        if (result.errors.length < 20) result.errors.push(`${channel} ${id} cancellation request: ${err?.message || err}`);
      }
    }

    try {
      if (!ref || !ref.salesOrderId) {
        // Never became a sale, or the marketplace has not sent its items yet.
        if (order.state === "cancelled" || !usableLines.length) {
          result.skipped += 1;
          continue;
        }
        const claimed = await db.putItemIfAbsent({
          pk: refPk(channel),
          sk: id,
          entityType: "MarketplaceSalesOrderRef",
          channel,
          externalOrderId: id,
          salesOrderId: null,
          state: order.state,
          contentHash: hash,
          createdAt: now(),
          updatedAt: now(),
        });
        if (!claimed) {
          // Someone else holds this order. Take it over only when an earlier
          // attempt left a claim without a Sales Order more than 10 minutes ago;
          // otherwise another run is creating it right now.
          const stale =
            !!ref && !ref.salesOrderId && Date.now() - Date.parse(ref.updatedAt || "") > 10 * 60_000;
          if (!stale) {
            result.unchanged += 1;
            continue;
          }
          await db.updateItem(refPk(channel), id, { updatedAt: now() });
        }
        let fields: ReturnType<typeof soFields>;
        let so: GoodsSO.GoodsSalesOrder;
        try {
          fields = soFields({ ...order, lines: usableLines }, index);
          so = await GoodsSO.create({
            clientId,
            soNumber: `SO-${SO_PREFIX[channel]}-${id}`,
            orderDate: (order.orderDate || db.todayDate()).slice(0, 10),
            customerId: null,
            customerName: channel,
            customerType: "Others",
            billingAddress: order.address,
            deliveryAddress: order.address,
            state: order.stateName,
            city: order.city,
            buyerOrderNo: id,
            referenceNo: `${channel}${order.fulfilment ? ` · ${order.fulfilment}` : ""}`,
            paymentTerms: channel === "Flipkart"
              ? "Collected by Flipkart; paid by Flipkart India (Net 30) against Flipkart's invoice"
              : `Collected by ${channel}; paid in the marketplace settlement`,
            notes: channel === "Amazon"
              ? `Amazon order ${id}. Prices include GST as charged by Amazon; WhizUnik issues the invoice (IN- series) on Amazon India.`
              : channel === "Flipkart" && order.flipkart
                ? `Flipkart order ${order.flipkart.orderId}, shipment ${order.flipkart.shipmentId}. Prices include GST as charged by Flipkart; ` +
                  `Flipkart issues the tax invoice and WhizUnik records it on Flipkart India.`
                : `${channel} order ${id}. Prices include GST as charged by ${channel}; the tax invoice is issued by ${channel}.`,
            channel,
            externalOrderId: id,
            ...(money ? { freight: money.freight, marketplaceCharges: money.charges } : {}),
            ...(order.flipkart ? { flipkart: { orderId: order.flipkart.orderId, shipmentId: order.flipkart.shipmentId,
              status: order.flipkart.status, statusAt: now(), itemIds: usableLines.map((l) => String((l as any).itemId ?? "")),
              trackingId: null, courier: null, dispatchByDate: order.flipkart.dispatchByDate } } : {}),
            ...fields,
          } as any);
        } catch (err) {
          // Release the claim (ours, or the stale one we took over) so the next run or a Retry imports it.
          await db.deleteItem(refPk(channel), id).catch(() => undefined);
          refs.delete(id);
          throw err;
        }
        if (order.state !== "open") {
          // create() fills workflow pointers with sales defaults; a shipped or
          // cancelled marketplace order has no next action.
          await GoodsSO.update(so.id, {
            stockStatus: null as any,
            currentOwnerRole: null,
            nextRequiredAction: null,
            workflowStatus: fields.workflowStatus,
          });
        }
        const links: Partial<SalesOrderRef> = isLive(channel) && order.state === "open" ? { skuLinks: skuLinks(so.lines) } : {};
        Object.assign(links, { pricing: PRICING_VERSION, addressSaved: !!order.address });
        if (order.itemsSyncedAt) Object.assign(links, { itemsSyncedAt: order.itemsSyncedAt });
        // A Flipkart order that enters WhizUnik while open is followed through Flipkart's statuses from now on.
        if (order.flipkart) Object.assign(links, { flow: order.state === "open", flipkartStatus: order.flipkart.status });
        await db.updateItem(refPk(channel), id, { salesOrderId: so.id, state: order.state, contentHash: hash, updatedAt: now(), ...links });
        refs.set(id, { ...(ref as SalesOrderRef), externalOrderId: id, salesOrderId: so.id, state: order.state, contentHash: hash, ...links } as SalesOrderRef);
        // A new open order enters the warehouse approval queue of the Action Centre.
        if (isLive(channel) && order.state === "open") await syncOrderTasks(so, null, { created: true });
        result.created += 1;
        touchedIds.add(id);
        continue;
      }

      // Existing Sales Order: follow the marketplace when its status or lines change.
      const stateChanged = ref.state !== order.state;
      let linesChanged = usableLines.length > 0 && ref.contentHash !== hash;
      if (ref.pricing !== PRICING_VERSION) {
        const priced = usableLines.some((l) => Number(l.unitPrice) > 0) && (channel !== "Amazon" || !!order.itemLines);
        const so = priced ? await GoodsSO.get(ref.salesOrderId) : null;
        if (so && ["draft", "warehouse_pending"].includes(so.status) && order.state === "open") {
          // Nobody has worked on it: rebuild the lines below, unless the value is already right.
          const total = GoodsSO.computeTotals(buildSoLines({ ...order, lines: usableLines }, index), money?.freight ?? so.freight).grandTotal;
          if (Number(so.grandTotal) !== total) linesChanged = true;
        } else if (so && await repairZeroValue(so, buildSoLines({ ...order, lines: usableLines }, index), money?.freight)) {
          result.updated += 1;
        }
        // An open order still to be rebuilt is marked only once that is saved.
        if (!linesChanged) await db.updateItem(refPk(channel), id, { pricing: PRICING_VERSION });
      }
      if (!stateChanged && !linesChanged) {
        if (order.itemsSyncedAt && usableLines.length && ref.itemsSyncedAt !== order.itemsSyncedAt) {
          await db.updateItem(refPk(channel), id, { itemsSyncedAt: order.itemsSyncedAt });
        }
        // A catalogue mapping can change while the marketplace order itself does not.
        if (isLive(channel) && order.state === "open" && (!ref.skuLinks || ref.skuLinks.some(
          (link) => (resolveProduct(channel, link.sku, index)?.id ?? "") !== link.productId,
        ))) {
          const so = await GoodsSO.get(ref.salesOrderId);
          if (!so || so.clientId !== clientId) { result.skipped += 1; continue; }
          const { changed, links } = await refreshAmazonLinks(so, index);
          await db.updateItem(refPk(channel), id, { skuLinks: links, updatedAt: now() });
          ref.skuLinks = links;
          if (changed) {
            const refreshed = await GoodsSO.get(ref.salesOrderId);
            if (refreshed) await syncOrderTasks(refreshed);
            result.updated += 1;
            continue;
          }
        }
        result.unchanged += 1;
        continue;
      }
      const so = await GoodsSO.get(ref.salesOrderId);
      if (!so) {
        // The Sales Order was deleted in WhizUnik: respect that, stop following it.
        await db.updateItem(refPk(channel), id, { state: order.state, contentHash: hash, updatedAt: now() });
        result.skipped += 1;
        continue;
      }
      const fields = soFields({ ...order, lines: usableLines }, index);
      const patch: Partial<GoodsSO.GoodsSalesOrder> = {};
      if (stateChanged) {
        patch.status = fields.status;
        patch.currentOwnerRole = fields.currentOwnerRole;
        patch.nextRequiredAction = fields.nextRequiredAction;
        patch.workflowStatus = fields.workflowStatus;
        if (order.state !== "open") patch.stockStatus = null as any;
      }
      // Lines follow the marketplace only while nobody in WhizUnik has worked
      // on the order yet; a shipped order gets every line marked dispatched.
      const untouched = ["draft", "warehouse_pending"].includes(so.status);
      if (linesChanged && (untouched || stateChanged)) {
        patch.lines = fields.lines;
        if (money && untouched) Object.assign(patch, { freight: money.freight, marketplaceCharges: money.charges });
        if (isLive(channel) && order.state === "open") Object.assign(patch, warehouseHandoff(fields.lines));
      } else if (stateChanged && order.state === "shipped") {
        patch.lines = so.lines.map((l) => ({ ...l, dispatchedQty: l.orderedQty }));
      }
      if (isLive(channel) && stateChanged && order.state === "cancelled") {
        // Cancellation: reservation release or warehouse reversal, invoice reversal, or the return process after dispatch.
        await handleAmazonCancellation(so.id, clientId, linesChanged ? fields.lines : undefined,
          order.cancelRequest ? `Buyer requested cancellation${order.cancelRequest.reason ? `: ${order.cancelRequest.reason}` : ""}` : null);
      } else if (channel === "Amazon" && stateChanged && order.state !== "open") {
        await applyAmazonTerminalState(so.id, order.state, clientId, linesChanged ? fields.lines : undefined);
      } else if (channel === "Flipkart" && stateChanged && order.state === "shipped") {
        // Followed below from Flipkart's status: dispatch note and stock-out, delivery, returns.
        if (!ref.flow) await applyAmazonTerminalState(so.id, "shipped", clientId);
      } else if (isLive(channel) && Object.keys(patch).length) {
        if (so.marketplaceHold) throw new Error("A held or released order cannot be reopened by a sync");
        const lines = patch.lines ? GoodsSO.computeLineTotals(patch.lines) : so.lines;
        const next: GoodsSO.GoodsSalesOrder = { ...so, ...patch, lines,
          ...GoodsSO.computeTotals(lines, patch.freight ?? so.freight),
          manualStatus: (patch.status ?? so.manualStatus) as GoodsSO.GoodsSalesOrder["manualStatus"], updatedAt: now() };
        const saved = await db.transactReplacements([{ item: next, expected: { status: so.status, updatedAt: so.updatedAt } }]);
        if (!saved) throw new Error("Order changed during sync; retry");
        await syncOrderTasks(next);
      } else if (Object.keys(patch).length) await GoodsSO.update(ref.salesOrderId, patch);
      await db.updateItem(refPk(channel), id, {
        state: order.state,
        contentHash: usableLines.length ? hash : ref.contentHash,
        pricing: PRICING_VERSION,
        ...(order.itemsSyncedAt && usableLines.length ? { itemsSyncedAt: order.itemsSyncedAt } : {}),
        ...(isLive(channel) && order.state === "open" ? { skuLinks: skuLinks(patch.lines ?? so.lines) } : {}),
        updatedAt: now(),
      });
      result.updated += 1;
      touchedIds.add(id);
    } catch (err: any) {
      result.failed += 1;
      if (result.errors.length < 20) result.errors.push(`${channel} ${id}: ${err?.message || err}`);
      // A failed Amazon import shows up in Marketplace exceptions, where Retry re-runs it.
      if (channel === "Amazon") {
        await raiseOrderException({ clientId, order: id, reason: "AmazonOrderImportFailure",
          message: `Order import failed: ${String(err?.message || err).slice(0, 300)}`, owner: "Integration (IT)" }).catch(() => undefined);
        failedIds.add(id);
      }
    }
  }
  // Flipkart: follow each shipment that entered WhizUnik while open through Flipkart's statuses.
  if (channel === "Flipkart") {
    const reader = options.flipkartReader ?? liveFlipkartReader();
    for (const order of orders) {
      const ref = refs.get(order.externalOrderId);
      const fk = order.flipkart;
      if (!fk || !ref?.salesOrderId || !ref.flow || order.state === "cancelled") continue;
      if (ref.flipkartStatus === fk.status && !ref.followPending) continue;
      try {
        const followed = await followFlipkartShipment(ref.salesOrderId, fk, reader);
        await db.updateItem(refPk(channel), order.externalOrderId, { flipkartStatus: fk.status, followPending: followed.pending, updatedAt: now() });
        ref.flipkartStatus = fk.status;
        ref.followPending = followed.pending;
      } catch (err: any) {
        result.failed += 1;
        if (result.errors.length < 20) result.errors.push(`Flipkart ${order.externalOrderId} follow-up: ${err?.message || err}`);
        await db.updateItem(refPk(channel), order.externalOrderId, { followPending: true, updatedAt: now() }).catch(() => undefined);
      }
    }
  }
  // Orders that imported now close any import-failure exception left by an earlier run.
  if (channel === "Amazon") {
    for (const id of touchedIds) {
      if (failedIds.has(id)) continue;
      await clearOrderException(clientId, id, ["AmazonOrderImportFailure"], "Imported on a later sync", "Amazon sync").catch(() => undefined);
    }
  }
  return result;
}

/**
 * Re-run the import of one stored Amazon order now (the Retry button of an
 * import-failure exception). Same code path as the scheduled sync.
 */
export async function retryAmazonOrderImport(clientId: string, amazonOrderId: string): Promise<SalesOrderSyncResult> {
  const stored = await AmazonOrder.findByAmazonOrderId(clientId, amazonOrderId);
  if (!stored || (stored as any).isDemoData) throw new Error(`Amazon order ${amazonOrderId} is not stored; run an Amazon sync first`);
  const [order] = await withAmazonLines([toChannelOrder(stored)]);
  return syncChannelOrders(clientId, "Amazon", [order]);
}

export async function loadProductIndex(clientId: string): Promise<ProductIndex> {
  const [products, mappings] = await Promise.all([
    Product.list(),
    AmazonSkuMapping.list(clientId),
  ]);
  const bySku: ProductIndex["bySku"] = new Map();
  for (const p of products as any[]) {
    if (!p?.sku) continue;
    bySku.set(String(p.sku).trim().toUpperCase(), {
      id: p.id,
      sku: p.sku ?? null,
      name: p.name,
      unit: p.unitOfMeasure || "piece",
      hsnCode: p.hsnCode ?? null,
      gstRate: p.gstRate ?? null,
      mrp: p.mrp ?? null,
      color: p.color ?? null,
      size: p.size ?? null,
      model: p.model ?? null,
    });
  }
  const mapped = new Map<string, string>();
  for (const m of mappings as any[]) {
    if (!m?.channelSku) continue;
    const key = String(m.channelSku).trim().toUpperCase();
    // Newest record wins. A pending/error link must not fall through to an accidental direct match.
    if (!mapped.has(key)) mapped.set(key, ["Mapped", "Active"].includes(m.status) ? String(m.whizunikSku ?? "") : "");
  }
  return { bySku, mapped };
}

// ── Channel adapters ─────────────────────────────────────────────────────────

export function amazonState(status: string | null | undefined): ChannelOrderState {
  const s = String(status || "").toLowerCase();
  if (s === "cancelled" || s === "canceled") return "cancelled";
  if (["shipped", "delivered", "returned", "refunded"].includes(s)) return "shipped";
  return "open";
}

function joinAddress(parts: (string | null | undefined)[]): string | null {
  const text = parts.map((p) => String(p ?? "").trim()).filter(Boolean).join(", ");
  return text || null;
}

/** Amazon orders of one client, with their item lines. */
export async function amazonChannelOrders(clientId: string): Promise<ChannelOrder[]> {
  const orders = await AmazonOrder.list(clientId, 20_000);
  const out: ChannelOrder[] = [];
  for (const o of orders as any[]) {
    if (!o?.amazonOrderId || o.isDemoData) continue;
    out.push(toChannelOrder(o));
  }
  return out;
}

function toChannelOrder(o: any): ChannelOrder {
  return {
    channel: "Amazon",
    itemsSyncedAt: o.itemsSyncedAt ?? null,
    easyShipStatus: o.easyShipStatus ?? null,
    cancelRequest: o.cancelRequest ?? null,
    externalOrderId: o.amazonOrderId,
    orderDate: o.orderDate ?? null,
    state: amazonState(o.amazonOrderStatus),
    fulfilment: o.fulfilmentType ?? null,
    address: joinAddress([
      o.deliveryAddress?.addressLine1,
      o.deliveryAddress?.addressLine2,
      o.deliveryAddress?.city,
      o.deliveryAddress?.state,
      o.deliveryAddress?.postalCode,
    ]),
    city: o.deliveryAddress?.city || null,
    stateName: o.deliveryAddress?.state || null,
    // The order carries its first item; real item lines are loaded below
    // only for orders that need creating or updating.
    lines: o.amazonSku
      ? [{ sku: o.amazonSku, name: o.productName || o.amazonSku, quantity: Number(o.quantity) || 0, unitPrice: Number(o.sellingPrice) || 0 }]
      : [],
  };
}

/** All item lines of one Amazon order (current OrderItemId-keyed records win over older copies). */
export async function amazonOrderLines(amazonOrderId: string): Promise<ChannelOrderLine[]> {
  const items = await db.queryAllByPk(`MARKETPLACE_AMAZON_ORDER_ITEM#${amazonOrderId}`, { consistentRead: true });
  const keyed = (items as any[]).filter((i) => i.orderItemId);
  const rows = keyed.length ? keyed : (items as any[]);
  const bySku = new Map<string, ChannelOrderLine>();
  for (const i of rows) {
    const sku = String(i.sellerSku || "").trim();
    const qty = Number(i.quantity) || 0;
    if (!sku || qty <= 0) continue;
    const key = keyed.length ? String(i.orderItemId) : sku;
    const price = Number(i.unitPrice) || 0;
    const discount = Number(i.promotionDiscount) || 0;
    const shipping = Number(i.shippingPrice) || 0;
    const shippingDiscount = Number(i.shippingDiscount) || 0;
    const tax = Number(i.productTax) || 0;
    const shippingTax = Number(i.shippingTax) || 0;
    // Sales Order prices include GST, so add it where Amazon reports it on top.
    const gst = gstOnTopFactor(price * qty - discount, tax);
    const shippingGst = gstOnTopFactor(shipping - shippingDiscount, shippingTax);
    bySku.set(key, { sku, name: i.productName || sku, quantity: qty, unitPrice: round2(price * gst),
      discount: round2(discount * gst), shipping: round2(shipping * shippingGst),
      shippingDiscount: round2(shippingDiscount * shippingGst), tax, shippingTax });
  }
  return [...bySku.values()];
}

export function flipkartState(status: string | null | undefined): ChannelOrderState {
  const s = String(status || "").toUpperCase();
  if (s.includes("CANCEL")) return "cancelled";
  if (["SHIPPED", "DELIVERED", "RETURNED", "RETURN_REQUESTED", "COMPLETED", "PICKUP_COMPLETE"].some((x) => s.includes(x))) return "shipped";
  if (s === "DISPATCHED") return "shipped";
  return "open";
}

/**
 * Flipkart order items → one channel order per Flipkart shipment. Flipkart labels, invoices and
 * ships per shipment, so each shipment is its own Sales Order. An order in one shipment keeps the
 * Flipkart order id as its key; an order split into several shipments gets "-1", "-2", ... in the
 * order of the shipments' first order item id.
 */
export async function flipkartChannelOrders(clientId: string): Promise<ChannelOrder[]> {
  const rows = (await FlipkartOrder.listAll(clientId) as any[])
    // Only orders imported from the Flipkart API; old sample rows are never mirrored.
    .filter((r) => r?.flipkartOrderId && !r.isDemoData && r.source === "flipkart_api");
  const byShipment = new Map<string, any[]>();
  for (const r of rows) {
    const key = r.shipmentId || r.flipkartOrderId;
    const items = byShipment.get(key) ?? [];
    // The same order item may appear more than once; keep one.
    if (!items.some((i) => i.orderItemId === r.orderItemId)) items.push(r);
    byShipment.set(key, items);
  }
  const shipmentsOfOrder = new Map<string, string[]>();
  for (const [shipmentId, items] of byShipment) {
    items.sort((a, b) => String(a.orderItemId).localeCompare(String(b.orderItemId)));
    const list = shipmentsOfOrder.get(items[0].flipkartOrderId) ?? [];
    list.push(shipmentId);
    shipmentsOfOrder.set(items[0].flipkartOrderId, list);
  }
  const out: ChannelOrder[] = [];
  for (const [orderId, shipmentIds] of shipmentsOfOrder) {
    shipmentIds.sort((a, b) => String(byShipment.get(a)![0].orderItemId).localeCompare(String(byShipment.get(b)![0].orderItemId)));
    shipmentIds.forEach((shipmentId, index) => {
      const items = byShipment.get(shipmentId)!;
      const first = items[0];
      const status = shipmentStatus(items.map((i) => i.flipkartStatus ?? i.orderStatus));
      // A cancelled item of an otherwise live shipment is not a line of the Sales Order.
      const live = items.filter((i) => !String(i.flipkartStatus ?? i.orderStatus).toUpperCase().includes("CANCEL"));
      out.push({
        channel: "Flipkart",
        externalOrderId: shipmentIds.length > 1 ? `${orderId}-${index + 1}` : orderId,
        orderDate: first.orderDate ?? null,
        state: flipkartState(status),
        fulfilment: first.fulfilmentType ?? null,
        address: joinAddress([first.deliveryAddress?.city, first.deliveryAddress?.state, first.deliveryAddress?.postalCode]),
        city: first.deliveryAddress?.city || null,
        stateName: first.deliveryAddress?.state || null,
        lines: live.map((i) => ({ sku: i.sku, name: i.title || i.sku, quantity: Number(i.quantity) || 0,
          unitPrice: Number(i.sellingPrice) || 0, itemId: i.orderItemId }) as ChannelOrderLine),
        flipkart: {
          orderId, shipmentId: first.shipmentId || orderId, status, dispatchByDate: first.dispatchByDate ?? null,
          items: items.map((i) => ({ orderItemId: String(i.orderItemId), sku: i.sku, quantity: Number(i.quantity) || 0,
            status: String(i.flipkartStatus ?? i.orderStatus ?? "").toUpperCase() })),
        },
      });
    });
  }
  return out;
}

export function myntraState(status: string | null | undefined): ChannelOrderState {
  const s = String(status || "").toUpperCase();
  if (s.includes("CANCEL") || s === "LOST") return "cancelled";
  if (["SHIPPED", "DELIVERED", "RTO", "RETURN"].some((x) => s.includes(x))) return "shipped";
  return "open";
}

export async function myntraChannelOrders(): Promise<ChannelOrder[]> {
  const orders = await Myntra.listOrders();
  return (orders as any[])
    .filter((o) => o?.sellerOrderId && !o.isDemoData)
    .map((o) => ({
      channel: "Myntra" as const,
      externalOrderId: o.sellerOrderId,
      orderDate: o.orderDate ?? null,
      state: myntraState(o.status),
      fulfilment: o.warehouse ? `Warehouse ${o.warehouse}` : null,
      address: joinAddress([o.receiverCity, o.receiverState, o.receiverZipcode]),
      city: o.receiverCity || null,
      stateName: o.receiverState || null,
      lines: (o.orderLines ?? []).map((l: any) => {
        const qty = Number(l.quantity) || 0;
        const amount = Number(l.lineFinalAmount ?? l.mrp ?? 0) || 0;
        return { sku: l.sku, name: l.sku, quantity: qty, unitPrice: qty > 0 ? amount / qty : amount };
      }),
    }));
}

/**
 * Channels to mirror into Sales Orders, from MARKETPLACE_SO_CHANNELS
 * (comma-separated: amazon, flipkart, myntra). Default: amazon only, since the
 * Flipkart and Myntra connections still carry test orders.
 */
export function enabledChannels(raw = process.env.MARKETPLACE_SO_CHANNELS): MarketplaceChannel[] {
  const names = String(raw ?? "amazon")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const all: Record<string, MarketplaceChannel> = { amazon: "Amazon", flipkart: "Flipkart", myntra: "Myntra" };
  if (names.includes("none") || names.includes("off")) return [];
  return [...new Set(names.map((n) => all[n]).filter(Boolean))];
}

/** Amazon: load full item lines only for orders that will be created or changed. */
async function withAmazonLines(orders: ChannelOrder[]): Promise<ChannelOrder[]> {
  const refs = await loadRefs("Amazon");
  const out: ChannelOrder[] = [];
  for (const o of orders) {
    const ref = refs.get(o.externalOrderId);
    const needsLines =
      (!ref || !ref.salesOrderId) ? o.state !== "cancelled" : ref.state !== o.state || ref.pricing !== PRICING_VERSION ||
        (o.state === "open" && !!o.itemsSyncedAt && o.itemsSyncedAt !== ref.itemsSyncedAt);
    if (needsLines) {
      const lines = await amazonOrderLines(o.externalOrderId);
      out.push(lines.length ? { ...o, lines, itemLines: true } : o);
    } else {
      out.push(ref ? { ...o, lines: [] } : o);
    }
  }
  return out;
}

/** Mirror every enabled channel's orders into Sales Orders. Safe to run on every sync. */
export async function syncMarketplaceSalesOrders(
  clientId: string,
  channels: MarketplaceChannel[] = enabledChannels(),
  options: { flipkartReader?: FlipkartReader } = {},
): Promise<SalesOrderSyncResult[]> {
  const results: SalesOrderSyncResult[] = [];
  if (!channels.length) return results;
  const index = await loadProductIndex(clientId);
  for (const channel of channels) {
    try {
      const orders =
        channel === "Amazon"
          ? await withAmazonLines(await amazonChannelOrders(clientId))
          : channel === "Flipkart"
            ? await flipkartChannelOrders(clientId)
            : await myntraChannelOrders();
      results.push(await syncChannelOrders(clientId, channel, orders, index, options));
    } catch (err: any) {
      results.push({ channel, seen: 0, created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 1, errors: [String(err?.message || err)] });
    }
  }
  return results;
}

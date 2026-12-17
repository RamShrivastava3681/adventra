/**
 * Flipkart order-to-cash in WhizUnik (one Sales Order per Flipkart shipment).
 *
 *   Flipkart APPROVED ─► Sales Order (SKU mapping) ─► warehouse reserves stock ─► pick & pack in WhizUnik
 *   ─► label + Ready to Dispatch on Flipkart Seller Hub (Flipkart issues the GST invoice)
 *   ─► WhizUnik imports Flipkart's invoice on "Flipkart India" (Net 30) ─► Finance verifies it
 *   ─► Flipkart SHIPPED: dispatch note issued and stock deducted ─► DELIVERED: awaiting payment
 *   ─► Flipkart's payment recorded in Bulk Payments (Flipkart India) ─► order closed.
 *   Cancellation releases the reservation (or the warehouse verifies picked goods back); returns
 *   become Return Requests (receive, inspect, restock or quarantine, Credit Note).
 *
 * Everything here reads Flipkart; nothing is ever written to Flipkart.
 */
import * as db from "../dynamodb.js";
import { PACKED_WORKFLOW_STATES, type GoodsSalesOrder } from "../models/goods-sales-order.js";
import type { GoodsDispatch } from "../models/goods-dispatch.js";
import { marketplaceHoldsPk } from "./stock-availability.js";
import { MarketplaceConflict, mutateOrder, nextTimestamp, orderTimeline, readAmazonOrder } from "./marketplace-order-store.js";
import { syncOrderTasks } from "./marketplace-action-center.js";
import { importFlipkartInvoice, FLIPKART_PARTY } from "./marketplace-invoice.service.js";
import { applyAmazonTerminalState, requestMarketplaceDispatch, WarehouseConflict } from "./marketplace-warehouse.service.js";
import { openReturnRequest } from "./amazon-return-workflow.service.js";
import * as FlipkartApi from "./flipkart-api.service.js";
import { FLIPKART_INVOICED_STATES, FLIPKART_SHIPPED_STATES } from "./flipkart-order-source.js";

/** The Flipkart reads this flow needs; replaced in tests. */
export interface FlipkartReader {
  invoice: (shipmentId: string) => ReturnType<typeof FlipkartApi.shipmentInvoice>;
  tracking: (shipmentId: string) => ReturnType<typeof FlipkartApi.shipmentTracking>;
  returns: () => Promise<FlipkartApi.FlipkartReturn[]>;
}

/**
 * Live reader. The returns list is read at most once per sync run; a run that has already read it
 * passes it in.
 */
export function liveFlipkartReader(preloadedReturns?: FlipkartApi.FlipkartReturn[]): FlipkartReader {
  let returns: Promise<FlipkartApi.FlipkartReturn[]> | null = preloadedReturns ? Promise.resolve(preloadedReturns) : null;
  return {
    invoice: (id) => FlipkartApi.shipmentInvoice(id),
    tracking: (id) => FlipkartApi.shipmentTracking(id),
    // Flipkart keeps about 90 days of returns; courier returns alone can pass 1,000 (40 pages of 25).
    returns: () => (returns ??= Promise.all([FlipkartApi.listReturns("customer_return", 80), FlipkartApi.listReturns("courier_return", 80)])
      .then(([customer, courier]) => [...customer, ...courier])),
  };
}

export interface FlipkartShipmentState {
  orderId: string;
  shipmentId: string;
  /** Shipment status: the furthest status of its live (not cancelled) items. */
  status: string;
  dispatchByDate: string | null;
  items: { orderItemId: string; sku: string; quantity: number; status: string }[];
}

const RANK = ["APPROVED", "PACKING_IN_PROGRESS", "FORM_FAILED", "PACKED", "READY_TO_DISPATCH", "PICKUP_COMPLETE", "SHIPPED",
  "DELIVERED", "RETURN_REQUESTED", "RETURNED"];

/** One status for a shipment: cancelled only when every item is; otherwise the furthest status of its live items. */
export function shipmentStatus(statuses: string[]): string {
  const upper = statuses.map((s) => String(s ?? "").toUpperCase());
  const live = upper.filter((s) => !s.includes("CANCEL"));
  if (!live.length) return "CANCELLED";
  return live.reduce((best, s) => (RANK.indexOf(s) > RANK.indexOf(best) ? s : best), live[0]);
}

const RETURNING = (status: string) => status.startsWith("RETURN");

/** Flipkart's current status and the shipment link, kept on the Sales Order. */
async function recordStatus(soId: string, fk: FlipkartShipmentState): Promise<GoodsSalesOrder> {
  const { order } = await mutateOrder(soId, (so, now) => {
    const current = so.flipkart;
    if (current && current.status === fk.status && current.dispatchByDate === fk.dispatchByDate) return null;
    const flipkart = { orderId: fk.orderId, shipmentId: fk.shipmentId, status: fk.status, statusAt: now,
      itemIds: current?.itemIds ?? fk.items.filter((item) => !item.status.toUpperCase().includes("CANCEL")).map((item) => item.orderItemId),
      trackingId: current?.trackingId ?? null, courier: current?.courier ?? null, dispatchByDate: fk.dispatchByDate };
    return {
      patch: { flipkart },
      writes: current && current.status !== fk.status
        ? [orderTimeline(so, now, `Flipkart status: ${current.status} → ${fk.status}.`, { actor: "Flipkart sync" })] : [],
    };
  });
  return order;
}

export interface FollowResult {
  /** Something could not be done yet (e.g. Flipkart has no invoice for the shipment yet); the next sync retries. */
  pending: boolean;
  notes: string[];
}

/**
 * Apply Flipkart's status of one shipment to its Sales Order: import Flipkart's invoice, record
 * the dispatch when Flipkart's courier has the parcel, the delivery, and returns. Safe to repeat.
 * Cancellations are handled by the Sales Order sync (reservation release and invoice reversal).
 */
export async function followFlipkartShipment(soId: string, fk: FlipkartShipmentState, reader: FlipkartReader,
  actor = "Flipkart sync"): Promise<FollowResult> {
  const result: FollowResult = { pending: false, notes: [] };
  let so = await recordStatus(soId, fk);
  if (so.status === "cancelled" || fk.status === "CANCELLED") return result;
  const reserved = ["held", "consumed"].includes(so.marketplaceHold ?? "");

  // 1. Flipkart's invoice: exists once the label was generated on Seller Hub.
  if (reserved && !so.marketplaceInvoice && FLIPKART_INVOICED_STATES.includes(fk.status)) {
    try {
      const invoice = await reader.invoice(fk.shipmentId);
      if (invoice) {
        const imported = await importFlipkartInvoice(so.id, invoice, actor);
        result.notes.push(`invoice ${imported.invoiceNumber} imported`);
      } else {
        result.pending = true;
        result.notes.push("Flipkart has no invoice for this shipment yet");
      }
    } catch (err: any) {
      result.pending = true;
      result.notes.push(`invoice: ${err?.message ?? err}`);
    }
    so = await readAmazonOrder(soId);
  }

  // 2. Shipped. Like the Easy Ship pickup, Dispatch confirms the handover in WhizUnik (dispatch note and stock
  // deduction). When Flipkart shows the parcel gone first, its tracking is kept and an urgent task asks Dispatch to confirm.
  if (FLIPKART_SHIPPED_STATES.includes(fk.status) && so.marketplaceHold !== "consumed") {
    if (so.marketplaceHold === "held" && PACKED_WORKFLOW_STATES.includes(so.workflowStatus ?? "")) {
      if (!so.flipkart?.trackingId) {
        const tracking = await reader.tracking(fk.shipmentId).catch(() => ({ trackingId: null, courier: null }));
        if (tracking.trackingId) {
          await mutateOrder(so.id, (current, now) => current.flipkart && !current.flipkart.trackingId ? {
            patch: { flipkart: { ...current.flipkart, trackingId: tracking.trackingId, courier: tracking.courier } },
            writes: [orderTimeline(current, now, `Flipkart reports the parcel shipped (${tracking.courier ?? "Flipkart courier"}, ` +
              `tracking ${tracking.trackingId}). Confirm the handover in WhizUnik to issue the dispatch note and deduct stock.`, { actor })],
          } : null);
        }
      }
      result.notes.push("shipped on Flipkart: handover to be confirmed in WhizUnik");
    } else {
      // Not packed in WhizUnik (stock reconciliation needed), or never reserved here (shipped before WhizUnik).
      await applyAmazonTerminalState(so.id, "shipped", so.clientId);
    }
    so = await readAmazonOrder(soId);
  }

  // 3. Delivered (a customer return also means the parcel was delivered first).
  // A return the buyer cancelled on Flipkart is not a return.
  const read = fk.items.some((item) => RETURNING(item.status.toUpperCase())) ? await reader.returns().catch(() => null) : [];
  const returns = read === null ? null : read.filter((r) => r.status.toLowerCase() !== "cancelled");
  const customerReturn = (returns ?? []).some((r) => r.source === "customer_return" && fk.items.some((item) => item.orderItemId === r.orderItemId));
  if ((fk.status === "DELIVERED" || customerReturn) && so.marketplaceHold === "consumed" && so.marketplaceDispatch && !so.marketplaceDelivery) {
    so = (await finalizeDelivery(so.id)) ?? so;
    result.notes.push("delivered");
  }

  // 4. Returns of goods that WhizUnik dispatched become Return Requests for the warehouse.
  if (so.marketplaceHold === "consumed") {
    if (returns === null) result.pending = true;
    for (const item of fk.items.filter((row) => RETURNING(row.status.toUpperCase()))) {
      const found = (returns ?? []).find((r) => r.orderItemId === item.orderItemId);
      const courierReturn = found ? found.source === "courier_return" : !customerReturn && !so.marketplaceDelivery;
      const opened = await openReturnRequest({ clientId: so.clientId, channel: "Flipkart", amazonOrderId: so.externalOrderId!,
        // One key per Flipkart order item: the same return is never opened twice, whether or not this
        // run found it in Flipkart's returns list.
        sourceKey: `item-${item.orderItemId}`, source: courierReturn ? "flipkart_courier_return" : "flipkart_customer_return",
        amazonReturnId: found?.returnId ?? null,
        reason: found ? [found.reason, found.subReason].filter(Boolean).join(": ") || null
          : courierReturn ? "Not delivered: returning to the seller (RTO)" : null,
        amazonStatus: found?.status ?? item.status, trackingId: found?.trackingId ?? null, carrier: null,
        items: [{ sellerSku: item.sku, quantity: found?.quantity ?? item.quantity }], inTransit: true });
      if (opened.created) result.notes.push(`return ${opened.request?.returnNumber} opened`);
    }
  }
  await syncOrderTasks(await readAmazonOrder(soId));
  return result;
}

/** Flipkart reports the parcel delivered: the dispatch note and the order are marked delivered together. */
async function finalizeDelivery(soId: string): Promise<GoodsSalesOrder | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readAmazonOrder(soId);
    if (so.marketplaceHold !== "consumed" || !so.marketplaceDispatch || so.marketplaceDelivery || !so.flipkart) return so;
    const note = (await db.getItem(`GOODS_DISPATCH#${so.marketplaceDispatch.id}`, undefined, true)) as GoodsDispatch | null;
    if (!note || note.goodsSalesOrderId !== so.id) return so;
    const now = nextTimestamp(so.updatedAt > note.updatedAt ? so.updatedAt : note.updatedAt);
    // Flipkart may already have paid the invoice (recorded in Bulk Payments): then delivery closes the order.
    const paid = so.marketplaceInvoice?.payment?.status === "paid";
    const order: GoodsSalesOrder = { ...so, updatedAt: now,
      ...(paid ? { workflowStatus: "closed", currentOwnerRole: null, nextRequiredAction: null,
          marketplaceInvoice: { ...so.marketplaceInvoice!, payment: { ...so.marketplaceInvoice!.payment!, closedOrder: true } } }
        : { workflowStatus: "delivered", currentOwnerRole: "treasury",
            nextRequiredAction: `Record Flipkart's payment in Bulk Payments (${FLIPKART_PARTY}) once it reaches the bank` }),
      marketplaceDelivery: { observedAt: now, orderId: so.flipkart.orderId, marketplaceId: "Flipkart",
        packageReferenceId: so.flipkart.shipmentId, trackingNumber: so.marketplaceDispatch.awb } };
    const committed = await db.transactReplacements([
      { item: order, expected: { updatedAt: so.updatedAt } },
      { item: { ...note, status: "delivered", shippingStatus: "delivered", shippingStatusAt: now, shippingStatusBy: "Flipkart",
        deliveredAt: now, deliveredBy: "Flipkart", shippingNotes: "Delivery reported by Flipkart; the time is when the status was observed.",
        lines: note.lines.map((line) => ({ ...line, deliveredQty: line.dispatchedQty })), updatedAt: now },
        expected: { updatedAt: note.updatedAt } },
      orderTimeline(so, now, `Flipkart reports the parcel delivered (tracking ${so.marketplaceDispatch.awb}). ` + (paid
        ? `Invoice ${so.marketplaceInvoice!.number} is already paid: order closed.`
        : `The order stays open until Flipkart's payment is recorded against its invoice.`),
        paid ? { prevStatus: so.workflowStatus, newStatus: "closed", actor: "Flipkart sync" } : { prevStatus: so.workflowStatus, newStatus: "delivered", actor: "Flipkart sync" }),
    ]);
    if (committed) return order;
  }
  return null;
}

/**
 * Dispatch hands the parcel to Flipkart's courier: the dispatch note is issued and stock is deducted, once.
 * The Flipkart counterpart of the Easy Ship pickup confirmation: it needs Flipkart's invoice, the packing slip
 * and the shipment Ready to Dispatch on Flipkart. The tracking number is read from Flipkart when it has one.
 */
export async function confirmFlipkartHandover(soId: string, input: { trackingId?: string | null }, actor: string,
  reader: Pick<FlipkartReader, "tracking"> = liveFlipkartReader()) {
  const so = await readAmazonOrder(soId);
  if (so.channel !== "Flipkart" || !so.flipkart) throw new MarketplaceConflict("Only Flipkart orders are handed to Flipkart's courier");
  if (so.marketplaceHold === "consumed" && so.marketplaceDispatch) return so;
  if (so.status === "cancelled") throw new MarketplaceConflict("The order is cancelled");
  if (so.marketplaceHold !== "held" || so.workflowStatus !== "packed") throw new MarketplaceConflict("Complete pick & pack in WhizUnik first");
  if (!so.marketplaceInvoice || so.marketplaceInvoice.status === "cancelled") {
    throw new MarketplaceConflict("Flipkart's invoice is not recorded yet: generate the Flipkart label and fetch the invoice first");
  }
  if (!so.packingSlip || so.packingSlip.verification === "rejected") {
    throw new MarketplaceConflict(so.packingSlip ? "The packing slip was rejected. Upload the correct slip before the parcel leaves." : "Upload the packing slip first");
  }
  const status = String(so.flipkart.status).toUpperCase();
  if (status !== "READY_TO_DISPATCH" && !FLIPKART_SHIPPED_STATES.includes(status)) {
    throw new MarketplaceConflict("Mark the shipment Ready to Dispatch on Flipkart before handing it over");
  }
  const tracking = await reader.tracking(so.flipkart.shipmentId).catch(() => ({ trackingId: null, courier: null }));
  const awb = tracking.trackingId ?? so.flipkart.trackingId ?? (String(input.trackingId ?? "").trim() || null);
  if (!awb) throw new MarketplaceConflict("Enter the tracking ID (AWB) printed on the Flipkart label");
  const courier = tracking.courier ?? so.flipkart.courier ?? "Flipkart courier";
  const hold = so.dispatchLocation ? await db.getItem(marketplaceHoldsPk(so.clientId, so.dispatchLocation), so.id, true) : null;
  if (!hold?.packedAt || !hold.reservedAt) throw new MarketplaceConflict("The packed parcel of this order could not be found");
  let dispatch: NonNullable<GoodsSalesOrder["marketplaceDispatch"]>;
  let changed: boolean;
  try {
    ({ dispatch, changed } = await requestMarketplaceDispatch(so.id, { reservedAt: hold.reservedAt, packedAt: hold.packedAt,
      courier, awb, marketplaceShipped: true }, actor));
  } catch (err: any) {
    if (err instanceof WarehouseConflict) throw new MarketplaceConflict(err.message);
    throw err;
  }
  if (changed) {
    await mutateOrder(so.id, (current, now) => ({
      patch: { flipkart: { ...current.flipkart!, trackingId: awb, courier } },
      writes: [orderTimeline(current, now, `Handover to Flipkart's courier confirmed by ${actor}: ${dispatch.number} issued and stock deducted ` +
        `(${courier}, tracking ${awb}).`, { prevStatus: so.workflowStatus, newStatus: current.workflowStatus, actor })],
    }));
  }
  const after = await readAmazonOrder(soId);
  await syncOrderTasks(after, actor);
  return after;
}

/**
 * After pick & pack (or on request): import Flipkart's invoice now if Flipkart already has one.
 * Returns null when Flipkart has not generated it yet; the sync imports it later.
 */
export async function importFlipkartInvoiceNow(soId: string, actor: string, reader: Pick<FlipkartReader, "invoice"> = liveFlipkartReader()) {
  const so = await readAmazonOrder(soId);
  if (so.channel !== "Flipkart" || !so.flipkart) throw new MarketplaceConflict("Only Flipkart orders take a Flipkart invoice");
  if (so.marketplaceInvoice) return null;
  const invoice = await reader.invoice(so.flipkart.shipmentId);
  return invoice ? importFlipkartInvoice(soId, invoice, actor) : null;
}

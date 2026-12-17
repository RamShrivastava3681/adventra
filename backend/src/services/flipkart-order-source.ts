/**
 * The Flipkart side of a Flipkart Sales Order: its imported order item records
 * (MarketplaceFlipkartOrder, one per Flipkart order item), read to check that Flipkart
 * still shows the shipment open before the warehouse reserves, picks or packs it.
 *
 * Flipkart statuses: APPROVED → PACKING_IN_PROGRESS → PACKED / FORM_FAILED → READY_TO_DISPATCH
 * (all before dispatch; the label and Ready to Dispatch are done on Seller Hub) → SHIPPED /
 * PICKUP_COMPLETE → DELIVERED, or CANCELLED, RETURN_REQUESTED, RETURNED.
 */
import * as db from "../dynamodb.js";
import * as FlipkartOrder from "../models/marketplace-flipkart-order.js";
import { amazonSellerSku, type GoodsSalesOrder } from "../models/goods-sales-order.js";

export const FLIPKART_OPEN_STATES = ["APPROVED", "PACKING_IN_PROGRESS", "PACKED", "FORM_FAILED", "READY_TO_DISPATCH"];
/** Flipkart has generated the label and its invoice (done on Seller Hub). */
export const FLIPKART_INVOICED_STATES = ["PACKED", "READY_TO_DISPATCH", "SHIPPED", "PICKUP_COMPLETE", "DELIVERED", "RETURN_REQUESTED", "RETURNED"];
/** The parcel has left the seller's warehouse with Flipkart's courier. */
export const FLIPKART_SHIPPED_STATES = ["SHIPPED", "PICKUP_COMPLETE", "DELIVERED", "RETURN_REQUESTED", "RETURNED"];

export class FlipkartSourceConflict extends Error {}

const itemRecordId = (orderItemId: string) => FlipkartOrder.apiRecordId(orderItemId);

/** The order item records of this Sales Order's Flipkart shipment, read consistently. */
export async function flipkartItems(so: Pick<GoodsSalesOrder, "clientId" | "flipkart">): Promise<FlipkartOrder.MarketplaceFlipkartOrder[]> {
  const ids = so.flipkart?.itemIds ?? [];
  const rows = await Promise.all(ids.map((id) => {
    const key = `MARKETPLACE_FLIPKART_ORDER#${itemRecordId(id)}`;
    return db.getItem(key, key, true) as Promise<FlipkartOrder.MarketplaceFlipkartOrder | null>;
  }));
  return rows.filter((row): row is FlipkartOrder.MarketplaceFlipkartOrder => Boolean(row && row.clientId === so.clientId));
}

/**
 * Flipkart still shows every item of the shipment open and not on hold, with the SKUs and
 * quantities of the reserved lines. Returns version checks for the same transaction.
 */
export async function assertFlipkartOpen(so: GoodsSalesOrder, lines: { marketplaceSku: string; quantity: number }[]) {
  const items = await flipkartItems(so);
  if (!so.flipkart || !items.length || items.length !== so.flipkart.itemIds.length) {
    throw new FlipkartSourceConflict("The Flipkart order items of this shipment are missing. Run a Flipkart sync before continuing.");
  }
  const closed = items.find((item) => !FLIPKART_OPEN_STATES.includes(String(item.flipkartStatus ?? "").toUpperCase()));
  if (closed) throw new FlipkartSourceConflict(`Flipkart shows this shipment as ${closed.flipkartStatus}; it can no longer be reserved, picked or packed`);
  if (items.some((item) => item.onHold)) throw new FlipkartSourceConflict("Flipkart has put this shipment on hold. Wait until Flipkart releases it.");
  const ordered = new Map<string, number>();
  for (const line of lines) ordered.set(line.marketplaceSku, (ordered.get(line.marketplaceSku) ?? 0) + line.quantity);
  for (const item of items) ordered.set(item.sku, (ordered.get(item.sku) ?? 0) - Number(item.quantity));
  if ([...ordered.values()].some((qty) => qty !== 0)) {
    throw new FlipkartSourceConflict("Flipkart's items differ from the sales order. Run a Flipkart sync and reconcile before continuing.");
  }
  return items.map((item) => ({ pk: item.pk, sk: item.sk,
    expected: { clientId: so.clientId, flipkartStatus: item.flipkartStatus!, updatedAt: item.updatedAt } }));
}

/** Reserved lines of a Sales Order, as the Flipkart check compares them. */
export const orderLinesForCheck = (so: GoodsSalesOrder) =>
  so.lines.map((line) => ({ marketplaceSku: amazonSellerSku(line), quantity: line.orderedQty }));

/**
 * Flipkart listings, stock and returns, read from the Flipkart Seller API (read-only) on every Flipkart
 * sync and kept for the Flipkart dashboard.
 *
 * - Listings: Flipkart has no "all listings" read, so the SKUs come from the Flipkart orders already
 *   imported (every SKU that has sold in Flipkart's order window), read ten at a time. Each listing
 *   carries its price, status and the stock at the seller's Flipkart locations (the Inventory tab).
 * - Returns: customer returns and courier returns (RTO) for Flipkart's window of about 90 days.
 *
 * Records have stable ids (one per SKU, one per return id), so a repeated sync updates them in place.
 */
import * as FlipkartApi from "./flipkart-api.service.js";
import * as FlipkartOrders from "../models/marketplace-flipkart-order.js";
import * as FlipkartListings from "../models/marketplace-flipkart-listing.js";
import * as FlipkartReturns from "../models/marketplace-flipkart-return.js";

export interface FlipkartCatalogResult {
  /** missing: SKUs Flipkart has no listing for; unreadable: SKUs Flipkart's listings API cannot read (e.g. with "/"). */
  listings: { read: number; created: number; updated: number; unchanged: number; missing: number; unreadable: string[] };
  /** itemDetailsError: the SKU/title of returns on older orders could not be read this time (retried next sync). */
  returns: { read: number; created: number; updated: number; unchanged: number; itemDetailsError?: string | null };
  errors: string[];
}

/** Customer and courier returns, read once (used by this sync and by the order flow of the same run). */
export async function readFlipkartReturns(maxPages = 80): Promise<FlipkartApi.FlipkartReturn[]> {
  const [customer, courier] = await Promise.all([
    FlipkartApi.listReturns("customer_return", maxPages),
    FlipkartApi.listReturns("courier_return", maxPages),
  ]);
  return [...customer, ...courier];
}

export async function syncFlipkartListings(clientId: string, orders?: FlipkartOrders.MarketplaceFlipkartOrder[]) {
  const items = orders ?? await FlipkartOrders.listAll(clientId);
  const skus = [...new Set(items.filter((item) => item.source === "flipkart_api").map((item) => String(item.sku ?? "").trim()).filter(Boolean))];
  const { listings, missing, unreadable } = await FlipkartApi.listingsBySku(skus);
  const current = new Map((await FlipkartListings.listFromApi(clientId)).map((row) => [row.id, row]));
  const result = { read: listings.length, created: 0, updated: 0, unchanged: 0, missing: missing.length, unreadable };
  for (const listing of listings) {
    const outcome = await FlipkartListings.upsertFromApi({
      clientId,
      sku: listing.sku,
      fsn: listing.fsn ?? "",
      title: listing.title,
      listingStatus: listing.status,
      mrp: listing.mrp,
      sellingPrice: listing.sellingPrice,
      stockCount: listing.stock,
      procurementType: (listing.procurementType ?? "REGULAR") as FlipkartListings.MarketplaceFlipkartListing["procurementType"],
      flipkartAssured: listing.fulfillmentProfile === "FBF",
      listingId: listing.listingId,
      hsn: listing.hsn,
      taxCode: listing.taxCode,
      fulfillmentProfile: listing.fulfillmentProfile,
      dispatchSla: listing.dispatchSla,
      locations: listing.locations,
    }, current.get(FlipkartListings.apiListingId(listing.sku)) ?? null);
    result[outcome] += 1;
  }
  return result;
}

export async function storeFlipkartReturns(clientId: string, returns: FlipkartApi.FlipkartReturn[],
  orders?: FlipkartOrders.MarketplaceFlipkartOrder[]) {
  type ItemInfo = Pick<FlipkartOrders.MarketplaceFlipkartOrder, "fsn" | "sku" | "title" | "quantity" | "totalPrice">;
  const items = new Map<string, ItemInfo>((orders ?? await FlipkartOrders.listAll(clientId)).map((item) => [item.orderItemId, item]));
  const current = new Map((await FlipkartReturns.listFromApi(clientId)).map((row) => [row.id, row]));
  // Returns of orders older than the order window: read the item (SKU, title, price) from Flipkart once;
  // after that the stored return keeps it.
  const unknown = returns.filter((ret) => !items.has(ret.orderItemId) && !current.get(FlipkartReturns.apiReturnId(ret.returnId))?.sku)
    .map((ret) => ret.orderItemId);
  let enrichError: string | null = null;
  const enriched = unknown.length ? await FlipkartApi.shipmentsByOrderItems(unknown).catch((err) => { enrichError = String(err?.message ?? err); return []; }) : [];
  {
    for (const shipment of enriched) {
      for (const item of shipment.orderItems ?? []) {
        items.set(item.orderItemId, { fsn: item.fsn, sku: item.sku, title: item.title || item.sku, quantity: Math.max(1, Number(item.quantity) || 1),
          totalPrice: Number(item.priceComponents?.totalPrice ?? item.priceComponents?.sellingPrice) || 0 });
      }
    }
  }
  const result = { read: returns.length, created: 0, updated: 0, unchanged: 0, itemDetailsError: null as string | null };
  const seen = new Set<string>();
  for (const ret of returns) {
    if (seen.has(ret.returnId)) continue;
    seen.add(ret.returnId);
    const stored = current.get(FlipkartReturns.apiReturnId(ret.returnId));
    const item = items.get(ret.orderItemId) ?? (stored?.sku
      ? { fsn: stored.fsn, sku: stored.sku, title: stored.title, quantity: stored.quantity ?? 1, totalPrice: stored.refundAmount } : undefined);
    const unitPrice = item && item.quantity ? (Number(item.totalPrice) || 0) / item.quantity : 0;
    const outcome = await FlipkartReturns.upsertFromApi({
      clientId,
      returnId: ret.returnId,
      flipkartOrderId: ret.orderId,
      orderItemId: ret.orderItemId,
      fsn: item?.fsn ?? "",
      sku: item?.sku ?? "",
      title: item?.title ?? "Order item not in the imported Flipkart orders",
      returnType: ret.source === "courier_return" ? "COURIER_RETURN" : "CUSTOMER_RETURN",
      reason: [ret.reason, ret.subReason].filter(Boolean).join(": ") || "—",
      subReason: ret.subReason ?? undefined,
      // Value of the returned units at the order price (GST included); Flipkart's refund to the buyer is its own.
      refundAmount: Math.round(unitPrice * (ret.quantity || 1) * 100) / 100,
      status: ret.status.toUpperCase(),
      trackingNumber: ret.trackingId ?? undefined,
      returnDate: ret.createdDate ?? "",
      courierName: ret.courierName ?? null,
      shipmentStatus: ret.shipmentStatus ?? null,
      quantity: ret.quantity,
    }, stored ?? null);
    result[outcome] += 1;
  }
  result.itemDetailsError = enrichError;
  return result;
}

/**
 * Listings and returns of one sync run. `returns` is the list the run already read (null when that
 * read failed). A failure here is reported and never stops the order sync.
 */
export async function syncFlipkartCatalog(clientId: string, returns: FlipkartApi.FlipkartReturn[] | null,
  returnsError: string | null = null): Promise<FlipkartCatalogResult> {
  const result: FlipkartCatalogResult = {
    listings: { read: 0, created: 0, updated: 0, unchanged: 0, missing: 0, unreadable: [] },
    returns: { read: 0, created: 0, updated: 0, unchanged: 0 },
    errors: returnsError ? [`Returns: ${returnsError}`] : [],
  };
  const orders = await FlipkartOrders.listAll(clientId);
  try {
    result.listings = await syncFlipkartListings(clientId, orders);
  } catch (err: any) {
    result.errors.push(`Listings: ${err?.message ?? err}`);
  }
  if (returns) {
    try {
      result.returns = await storeFlipkartReturns(clientId, returns, orders);
    } catch (err: any) {
      result.errors.push(`Returns: ${err?.message ?? err}`);
    }
  }
  return result;
}

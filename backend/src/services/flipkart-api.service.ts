/**
 * Flipkart Seller API client (read-only): OAuth client-credentials token and the v3 shipment reads
 * used to import orders.
 *
 * - Token: GET {origin}/oauth-service/oauth/token?grant_type=client_credentials&scope=Seller_Api with
 *   the app id and secret (Basic auth). Kept in memory until shortly before it expires.
 * - Shipments: POST /v3/shipments/filter/ (one filter per call), then GET each nextPageUrl.
 * - Shipment details (delivery address): GET /v3/shipments/{ids}.
 */
import { config } from "../config.js";

export class FlipkartApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface FlipkartPriceComponents {
  sellingPrice: number;
  totalPrice: number;
  shippingCharge: number;
  customerPrice: number;
  flipkartDiscount: number;
}

export interface FlipkartOrderItem {
  orderItemId: string;
  orderId: string;
  orderDate: string;
  paymentType: string;
  status: string;
  quantity: number;
  fsn: string;
  sku: string;
  listingId?: string;
  hsn?: string;
  title: string;
  priceComponents: FlipkartPriceComponents;
  serviceProfile?: string;
  is_replacement?: boolean;
}

export interface FlipkartShipment {
  shipmentId: string;
  dispatchByDate?: string | null;
  dispatchAfterDate?: string | null;
  updatedAt?: string | null;
  locationId?: string | null;
  hold?: boolean;
  orderItems: FlipkartOrderItem[];
  shipmentType?: string;
  order_type?: string;
}

export interface FlipkartAddress {
  city?: string | null;
  state?: string | null;
  stateCode?: string | null;
  pinCode?: string | null;
}

export interface FlipkartShipmentDetail {
  shipmentId: string;
  orderId: string;
  deliveryAddress?: FlipkartAddress | null;
  locationId?: string | null;
}

export type ShipmentFilter =
  | { type: "preDispatch"; states: string[] }
  | { type: "postDispatch" | "cancelled"; states: string[]; orderDate?: { from: string; to: string } };

const PAGE_LIMIT = 200;
const DETAIL_BATCH = 25;

let cached: { token: string; expiresAt: number } | null = null;

function apiBase() {
  return config.flipkart.apiEndpoint.replace(/\/+$/, "");
}

function tokenUrl() {
  return `${new URL(apiBase()).origin}/oauth-service/oauth/token?grant_type=client_credentials&scope=Seller_Api`;
}

async function token(force = false): Promise<string> {
  if (!config.flipkart.isConfigured) throw new FlipkartApiError("Flipkart API credentials are not configured", 0);
  if (!force && cached && cached.expiresAt > Date.now()) return cached.token;
  const basic = Buffer.from(`${config.flipkart.appId}:${config.flipkart.appSecret}`).toString("base64");
  const res = await fetch(tokenUrl(), { headers: { Authorization: `Basic ${basic}` } });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new FlipkartApiError(`Flipkart token request failed (${res.status}): ${body.error_description ?? body.error ?? "no token"}`, res.status);
  }
  // Renew an hour early (Flipkart tokens last about 60 days).
  cached = { token: body.access_token, expiresAt: Date.now() + Math.max(60, Number(body.expires_in) - 3600) * 1000 };
  return cached.token;
}

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** One API call; a 401 renews the token once, a 429/5xx is retried with back-off. */
async function call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const url = path.startsWith("http") ? path : `${apiBase()}${path}`;
  let renewed = false;
  for (let attempt = 0; ; attempt++) {
    const bearer = await token(renewed);
    let res: Response;
    try {
      res = await fetch(url, {
        method: init.method ?? "GET",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json", Accept: "application/json" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch (err) {
      // Connection timeouts and resets: retried like a 5xx.
      if (attempt < 3) { await wait(1000 * 2 ** attempt); continue; }
      throw err;
    }
    if (res.status === 401 && !renewed) { renewed = true; continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await wait(1000 * 2 ** attempt); continue; }
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) {
      const detail = json?.errors?.[0]?.description ?? json?.error_description ?? json?.message ?? text.slice(0, 200);
      throw new FlipkartApiError(`Flipkart ${init.method ?? "GET"} ${path.split("?")[0]} failed (${res.status}): ${detail}`, res.status);
    }
    return json as T;
  }
}

/** Every shipment matching one filter, following Flipkart's pages. */
export async function listShipments(filter: ShipmentFilter): Promise<FlipkartShipment[]> {
  const out: FlipkartShipment[] = [];
  let page = await call<{ shipments?: FlipkartShipment[]; hasMore?: boolean; nextPageUrl?: string }>(
    "/v3/shipments/filter/", { method: "POST", body: { filter } });
  for (let n = 1; ; n++) {
    out.push(...(page.shipments ?? []));
    if (!page.hasMore || !page.nextPageUrl) break;
    if (n >= PAGE_LIMIT) throw new FlipkartApiError(`More than ${PAGE_LIMIT} pages of ${filter.type} shipments; shorten FLIPKART_SYNC_DAYS`, 0);
    page = await call(page.nextPageUrl);
  }
  return out;
}

const ITEM_BATCH = 25;

/**
 * Shipments (with their order items and current statuses) of the given order item ids:
 * GET /v3/shipments?orderItemIds=a,b,c. Used for items the state search cannot find, such as items
 * under return (Flipkart's search does not accept the return states).
 */
export async function shipmentsByOrderItems(orderItemIds: string[]): Promise<FlipkartShipment[]> {
  const out: FlipkartShipment[] = [];
  const ids = [...new Set(orderItemIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += ITEM_BATCH) {
    const res = await call<{ shipments?: FlipkartShipment[] }>(`/v3/shipments?orderItemIds=${ids.slice(i, i + ITEM_BATCH).map(encodeURIComponent).join(",")}`);
    out.push(...(res?.shipments ?? []));
  }
  return out;
}

/** Delivery details of shipments (read in batches). */
export async function shipmentDetails(shipmentIds: string[]): Promise<FlipkartShipmentDetail[]> {
  const out: FlipkartShipmentDetail[] = [];
  for (let i = 0; i < shipmentIds.length; i += DETAIL_BATCH) {
    const ids = shipmentIds.slice(i, i + DETAIL_BATCH).map(encodeURIComponent).join(",");
    const res = await call<{ shipments?: FlipkartShipmentDetail[] }>(`/v3/shipments/${ids}`);
    out.push(...(res.shipments ?? []));
  }
  return out;
}

/** Flipkart's GST invoice of a shipment (exists once the label is generated on Seller Hub). Null while there is none. */
export async function shipmentInvoice(shipmentId: string): Promise<{
  invoiceNumber: string; invoiceDate: string;
  items: { orderItemId: string; invoiceAmount: number; taxRate: number | null }[];
} | null> {
  const res = await call<{ invoices?: any[] }>(`/v3/shipments/${encodeURIComponent(shipmentId)}/invoices`);
  const invoice = (res.invoices ?? []).find((row) => row?.invoiceNumber);
  if (!invoice) return null;
  return {
    invoiceNumber: String(invoice.invoiceNumber),
    invoiceDate: String(invoice.invoiceDate ?? ""),
    items: (invoice.orderItems ?? []).map((item: any) => ({
      orderItemId: String(item.orderItemId),
      invoiceAmount: Number(item.invoiceAmount) || 0,
      taxRate: item.taxRate === undefined || item.taxRate === null ? null : Number(item.taxRate),
    })),
  };
}

/** Courier and tracking ID of a shipment once Flipkart has assigned them. */
export async function shipmentTracking(shipmentId: string): Promise<{ trackingId: string | null; courier: string | null }> {
  const [detail] = await call<{ shipments?: any[] }>(`/v3/shipments/${encodeURIComponent(shipmentId)}`).then((res) => res.shipments ?? []);
  const courier = detail?.subShipments?.find((sub: any) => sub?.courierDetails)?.courierDetails;
  const leg = courier?.deliveryDetails?.trackingId ? courier.deliveryDetails : courier?.pickupDetails;
  return { trackingId: leg?.trackingId ? String(leg.trackingId) : null, courier: leg?.vendorName ? String(leg.vendorName) : null };
}

export interface FlipkartReturn {
  returnId: string;
  orderItemId: string;
  orderId: string;
  /** customer_return (buyer sent it back) or courier_return (undelivered, coming back to the seller). */
  source: string;
  status: string;
  reason: string | null;
  subReason: string | null;
  trackingId: string | null;
  quantity: number;
  createdDate: string | null;
  courierName: string | null;
  /** Where the return parcel is (Flipkart's shipmentStatus), e.g. start, in_transit, delivered. */
  shipmentStatus: string | null;
}

/**
 * Flipkart's returns nextUrl is relative to the v2 API ("/returns/search/..."): without the /v2 prefix
 * the call fails with a 500 DEPENDENT_SYSTEM_CALL_FAILED.
 */
export function returnsPageUrl(nextUrl: string) {
  if (nextUrl.startsWith("http")) return nextUrl;
  const path = nextUrl.startsWith("/") ? nextUrl : `/${nextUrl}`;
  return path.startsWith("/v2/") ? path : `/v2${path}`;
}

/** Returns Flipkart reports for the seller, customer and courier returns, newest pages first. */
export async function listReturns(source: "customer_return" | "courier_return", maxPages = 20): Promise<FlipkartReturn[]> {
  const out: FlipkartReturn[] = [];
  let page = await call<{ returnItems?: any[]; hasMore?: boolean; nextUrl?: string }>(`/v2/returns?source=${source}`);
  for (let n = 1; ; n++) {
    for (const row of page.returnItems ?? []) {
      if (!row?.returnId || !row.orderItemId) continue;
      out.push({ returnId: String(row.returnId), orderItemId: String(row.orderItemId), orderId: String(row.orderId ?? ""), source,
        status: String(row.status ?? ""), reason: row.reason ?? null, subReason: row.subReason ?? null,
        trackingId: row.trackingId ?? null, quantity: Number(row.quantity) || 1, createdDate: row.createdDate ?? null,
        courierName: row.courierName ?? null, shipmentStatus: row.shipmentStatus ?? null });
    }
    if (!page.hasMore || !page.nextUrl || n >= maxPages) break;
    page = await call(returnsPageUrl(page.nextUrl));
  }
  return out;
}

export interface FlipkartListing {
  sku: string;
  listingId: string | null;
  /** Flipkart's product id (FSN). */
  fsn: string | null;
  title: string;
  status: string;
  mrp: number;
  sellingPrice: number;
  hsn: string | null;
  taxCode: string | null;
  fulfillmentProfile: string | null;
  procurementType: string | null;
  dispatchSla: number | null;
  /** Stock across the seller's enabled Flipkart locations. */
  stock: number;
  locations: { id: string; status: string; inventory: number }[];
}

const LISTING_BATCH = 10;

/**
 * Current listings (price, status, stock) of the given seller SKUs: GET /listings/v3/{sku,sku,...},
 * ten SKUs a call. Flipkart has no "all listings" read, so the caller names the SKUs. SKUs Flipkart
 * does not know are returned in `missing`.
 */
export async function listingsBySku(skus: string[]): Promise<{ listings: FlipkartListing[]; missing: string[]; unreadable: string[] }> {
  const listings: FlipkartListing[] = [];
  const missing: string[] = [];
  const unique = [...new Set(skus.map((sku) => sku.trim()).filter(Boolean))];
  // The SKUs go in the URL path: Flipkart answers 404 for one with "/" or "," in it (encoded or not).
  const unreadable = unique.filter((sku) => /[\/,]/.test(sku));
  const readable = unique.filter((sku) => !unreadable.includes(sku));
  const read = (batch: string[]) => call<{ available?: Record<string, any>; unavailable?: string[]; invalid?: string[] }>(
    `/listings/v3/${batch.map(encodeURIComponent).join(",")}`);
  for (let i = 0; i < readable.length; i += LISTING_BATCH) {
    const batch = readable.slice(i, i + LISTING_BATCH);
    let available: Record<string, any> = {};
    try {
      available = (await read(batch))?.available ?? {};
    } catch (err) {
      // One SKU Flipkart rejects fails the whole call: read that batch one SKU at a time instead.
      if (!(err instanceof FlipkartApiError) || err.status < 400 || err.status >= 500 || batch.length === 1) throw err;
      for (const sku of batch) {
        try {
          Object.assign(available, (await read([sku]))?.available ?? {});
        } catch (single) {
          if (!(single instanceof FlipkartApiError) || single.status < 400 || single.status >= 500) throw single;
          unreadable.push(sku);
        }
      }
    }
    for (const sku of batch) {
      if (unreadable.includes(sku)) continue;
      const row = available[sku];
      if (!row) { missing.push(sku); continue; }
      const locations = (row.locations ?? []).map((loc: any) => ({ id: String(loc.id ?? ""), status: String(loc.status ?? ""),
        inventory: Number(loc.inventory) || 0 }));
      listings.push({
        sku,
        listingId: row.listing_id ?? null,
        fsn: row.product_id ?? null,
        title: String(row.product_title ?? sku).trim(),
        status: String(row.listing_status ?? "UNKNOWN").toUpperCase(),
        mrp: Number(row.price?.mrp) || 0,
        sellingPrice: Number(row.price?.selling_price) || 0,
        hsn: row.tax?.hsn ?? null,
        taxCode: row.tax?.tax_code ?? null,
        fulfillmentProfile: row.fulfillment_profile ?? null,
        procurementType: row.fulfillment?.procurement_type ?? null,
        dispatchSla: row.fulfillment?.dispatch_sla ?? null,
        stock: locations.filter((loc: { status: string }) => loc.status === "ENABLED").reduce((sum: number, loc: { inventory: number }) => sum + loc.inventory, 0),
        locations,
      });
    }
  }
  return { listings, missing, unreadable };
}

// ── Writes (FLIPKART_ENABLE_WRITES=true only) ────────────────────────────────

export class FlipkartWritesDisabled extends FlipkartApiError {
  constructor() {
    super("Changing orders on Flipkart from WhizUnik is switched off (FLIPKART_ENABLE_WRITES). Do it on Flipkart Seller Hub.", 0);
  }
}

function assertWritesEnabled() {
  if (!config.flipkart.enableWrites) throw new FlipkartWritesDisabled();
}

/** Label generation: needs master switch + FLIPKART_ENABLE_LABEL_WRITE=true. */
export class FlipkartLabelWriteDisabled extends FlipkartApiError {
  constructor() {
    super("Flipkart label generation is switched off (FLIPKART_ENABLE_LABEL_WRITE). Do it on Flipkart Seller Hub.", 0);
  }
}
function assertLabelWriteEnabled() {
  assertWritesEnabled();
  if (!config.flipkart.enableLabelWrite) throw new FlipkartLabelWriteDisabled();
}

/** Ready to Dispatch: needs master switch + FLIPKART_ENABLE_DISPATCH_WRITE=true. */
export class FlipkartDispatchWriteDisabled extends FlipkartApiError {
  constructor() {
    super("Flipkart Ready to Dispatch is switched off (FLIPKART_ENABLE_DISPATCH_WRITE). Do it on Flipkart Seller Hub.", 0);
  }
}
function assertDispatchWriteEnabled() {
  assertWritesEnabled();
  if (!config.flipkart.enableDispatchWrite) throw new FlipkartDispatchWriteDisabled();
}

/** Inventory push: needs master switch + FLIPKART_ENABLE_INVENTORY_WRITE=true. */
export class FlipkartInventoryWriteDisabled extends FlipkartApiError {
  constructor() {
    super("Flipkart inventory updates are switched off (FLIPKART_ENABLE_INVENTORY_WRITE). Do it on Flipkart Seller Hub.", 0);
  }
}
function assertInventoryWriteEnabled() {
  assertWritesEnabled();
  if (!config.flipkart.enableInventoryWrite) throw new FlipkartInventoryWriteDisabled();
}

/** Cancellation push: needs master switch + FLIPKART_ENABLE_CANCEL_WRITE=true. */
export class FlipkartCancelWriteDisabled extends FlipkartApiError {
  constructor() {
    super("Flipkart cancellation updates are switched off (FLIPKART_ENABLE_CANCEL_WRITE). Do it on Flipkart Seller Hub.", 0);
  }
}
function assertCancelWriteEnabled() {
  assertWritesEnabled();
  if (!config.flipkart.enableCancelWrite) throw new FlipkartCancelWriteDisabled();
}

/**
 * Set the stock of one listing at one seller location (POST /listings/v3/update/inventory). The quantity replaces
 * Flipkart's current one, so a retry of the same call is safe. Flipkart answers 200 even when the SKU failed.
 */
export async function updateListingStock(req: { sku: string; fsn: string; locationId: string; quantity: number }): Promise<{ ok: boolean; message: string | null }> {
  assertInventoryWriteEnabled();
  const res = await call<Record<string, any>>("/listings/v3/update/inventory", { method: "POST",
    body: { [req.sku]: { product_id: req.fsn, locations: [{ id: req.locationId, inventory: req.quantity }] } } });
  const row = res?.[req.sku];
  const status = String(row?.status ?? "").toLowerCase();
  const notes = [...(row?.errors ?? []), ...(row?.attribute_errors ?? [])].map((e: any) => e?.description ?? e?.code).filter(Boolean).join("; ");
  const ok = status === "success" || status === "warning";
  return { ok, message: notes || (ok ? null : "Flipkart returned no result for this SKU") };
}

export interface FlipkartShipmentResult { shipmentId: string; ok: boolean; errorCode: string | null; errorMessage: string | null }

function shipmentResults(res: any, shipmentIds: string[]): FlipkartShipmentResult[] {
  const rows: any[] = res?.shipments ?? [];
  return shipmentIds.map((id) => {
    const row = rows.find((r) => r?.shipmentId === id);
    const ok = String(row?.processingStatus ?? "").toUpperCase() === "SUCCESS";
    return { shipmentId: id, ok, errorCode: ok ? null : row?.errorCode ?? "NO_RESULT",
      errorMessage: ok ? null : row?.errorMessage ?? (row ? null : "Flipkart returned no result for this shipment") };
  });
}

/** Sub-shipment ids and the dispatch location of a shipment, as the pack call needs them. */
export async function shipmentPackInfo(shipmentId: string): Promise<{ subShipmentIds: string[]; locationId: string | null }> {
  const [detail] = await call<{ shipments?: any[] }>(`/v3/shipments/${encodeURIComponent(shipmentId)}`).then((res) => res.shipments ?? []);
  const subShipmentIds = (detail?.subShipments ?? []).map((sub: any) => String(sub?.subShipmentId ?? "")).filter(Boolean);
  return { subShipmentIds: subShipmentIds.length ? subShipmentIds : ["SS-1"], locationId: detail?.locationId ?? null };
}

export interface FlipkartPackRequest {
  shipmentId: string;
  orderId: string;
  locationId: string;
  /** Invoice date sent to Flipkart (YYYY-MM-DD); Flipkart numbers the invoice itself (auto-invoicing). */
  invoiceDate: string;
  taxItems: { orderItemId: string; quantity: number; taxRate: number }[];
  subShipments: { subShipmentId: string; lengthCm: number; breadthCm: number; heightCm: number; weightKg: number }[];
}

/**
 * Pack a shipment: Flipkart generates its invoice and the shipping label (POST /v3/shipments/labels).
 * Flipkart works on it in the background: the items move to PACKING_IN_PROGRESS, then PACKED.
 */
export async function packShipment(req: FlipkartPackRequest): Promise<FlipkartShipmentResult> {
  assertLabelWriteEnabled();
  const res = await call<any>("/v3/shipments/labels", { method: "POST", body: { shipments: [{
    shipmentId: req.shipmentId,
    locationId: req.locationId,
    invoices: [{ orderId: req.orderId, invoiceDate: req.invoiceDate }],
    taxItems: req.taxItems.map((item) => ({ orderItemId: item.orderItemId, quantity: item.quantity, taxRate: item.taxRate })),
    subShipments: req.subShipments.map((sub) => ({ subShipmentId: sub.subShipmentId,
      dimensions: { length: sub.lengthCm, breadth: sub.breadthCm, height: sub.heightCm, weight: sub.weightKg } })),
  }] } });
  return shipmentResults(res, [req.shipmentId])[0];
}

/** Mark a packed shipment Ready to Dispatch (POST /v3/shipments/dispatch); Flipkart's courier then picks it up. */
export async function markReadyToDispatch(shipmentId: string, locationId: string): Promise<FlipkartShipmentResult> {
  assertDispatchWriteEnabled();
  const res = await call<any>("/v3/shipments/dispatch", { method: "POST", body: { shipmentIds: [shipmentId], locationId } });
  return shipmentResults(res, [shipmentId])[0];
}

/** The shipping label (with Flipkart's invoice) as a PDF: GET /v3/shipments/{id}/labels. Read-only. */
export async function shipmentLabelPdf(shipmentId: string): Promise<Buffer> {
  const url = `${apiBase()}/v3/shipments/${encodeURIComponent(shipmentId)}/labels`;
  let renewed = false;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${await token(renewed)}`, Accept: "application/pdf" } });
    if (res.status === 401 && !renewed) { renewed = true; continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await wait(1000 * 2 ** attempt); continue; }
    if (!res.ok) {
      const text = await res.text();
      let detail = text.slice(0, 200);
      try { const json = JSON.parse(text); detail = json?.errors?.[0]?.description ?? json?.errors?.[0]?.message ?? detail; } catch { /* not JSON */ }
      throw new FlipkartApiError(`Flipkart GET /v3/shipments/{id}/labels failed (${res.status}): ${detail}`, res.status);
    }
    return Buffer.from(await res.arrayBuffer());
  }
}

/** Test hook: forget the cached token. */
export function resetTokenCache() {
  cached = null;
}

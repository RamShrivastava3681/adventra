/**
 * Flipkart listings, stock and returns read from the Seller API (GET only) and kept for the dashboard.
 * Flipkart is replaced by a fake fetch and DynamoDB by an in-memory table; nothing leaves the process.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));

const fake = await import("./helpers/fake-dynamo.js");
const { config } = await import("../../config.js");
const Api = await import("../flipkart-api.service.js");
const Catalog = await import("../flipkart-catalog-sync.service.js");
const FlipkartOrder = await import("../../models/marketplace-flipkart-order.js");
const Listings = await import("../../models/marketplace-flipkart-listing.js");
const Returns = await import("../../models/marketplace-flipkart-return.js");

const CLIENT = "client-1";
const settings = { ...config.flipkart };

const listing = (sku: string, price: number, stock: number, status = "ACTIVE") => ({
  listing_id: `LST-${sku}`, product_id: `FSN-${sku}`, product_title: `Product ${sku} `, price: { mrp: 1999, selling_price: price, currency: "INR" },
  tax: { hsn: "6201", tax_code: "GST_APPAREL" }, listing_status: status, fulfillment_profile: "NON_FBF",
  fulfillment: { dispatch_sla: 2, procurement_type: "EXPRESS" },
  locations: [{ id: "LOC1", status: "ENABLED", inventory: stock }, { id: "LOC2", status: "DISABLED", inventory: 50 }],
});
const ret = (returnId: string, orderItemId: string, status: string, type = "customer_return") => ({
  returnId, orderItemId, orderId: `OD-${orderItemId}`, quantity: 1, createdDate: "2026-12-14T14:56:52+05:30", status, type,
  reason: "SIZE_ISSUE", subReason: "TOO_SMALL", trackingId: `TRK-${returnId}`, courierName: "Ekart Logistics", shipmentStatus: "start",
});

function fakeFlipkart(state: { listings: Record<string, any>; customer: any[][]; courier: any[][] }, calls: string[]) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init: any = {}) => {
    const url = String(input).replace(/^https:\/\/api\.flipkart\.net\/sellers/, "");
    calls.push(`${init.method ?? "GET"} ${url}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.includes("/oauth-service/oauth/token")) return json({ access_token: "tok", expires_in: 5184000 });
    if (url.startsWith("/listings/v3/")) {
      const skus = decodeURIComponent(url.slice("/listings/v3/".length)).split(",");
      return json({ available: Object.fromEntries(skus.filter((sku) => state.listings[sku]).map((sku) => [sku, state.listings[sku]])),
        unavailable: skus.filter((sku) => !state.listings[sku]), invalid: [] });
    }
    const source = url.includes("courier") ? "courier" : "customer";
    const pages = state[source];
    // Page 1 is /v2/returns?source=...; later pages only answer under /v2/returns/search/ (as Flipkart does).
    if (url.startsWith(`/v2/returns?source=`)) return json({ returnItems: pages[0], hasMore: pages.length > 1, nextUrl: `/returns/search/${source}-2` });
    if (url.startsWith(`/v2/returns/search/${source}-2`)) return json({ returnItems: pages[1] ?? [], hasMore: false });
    if (url.startsWith("/returns/search/")) return json({ errors: [{ code: "DEPENDENT_SYSTEM_CALL_FAILED" }] }, 500);
    return json({ error: "unexpected" }, 404);
  });
}

async function orderItem(orderItemId: string, sku: string, quantity: number, totalPrice: number) {
  await FlipkartOrder.upsertFromApi({
    clientId: CLIENT, flipkartOrderId: `OD-${orderItemId}`, orderItemId, orderDate: "2026-12-10T10:00:00.000Z", fsn: `FSN-${sku}`, sku,
    title: `Product ${sku}`, quantity, sellingPrice: totalPrice, totalPrice, taxAmount: 0, fulfilmentType: "Non-Smart", orderStatus: "DELIVERED",
    paymentType: "PREPAID", deliveryAddress: { city: "Pune", state: "MH", postalCode: "411001" }, source: "flipkart_api", flipkartStatus: "DELIVERED",
  } as any, null);
}

beforeEach(() => {
  fake.table.clear();
  Api.resetTokenCache();
  Object.assign(config.flipkart, { appId: "app", appSecret: "secret", isConfigured: true, apiEndpoint: "https://api.flipkart.net/sellers" });
});
afterEach(() => { Object.assign(config.flipkart, settings); vi.restoreAllMocks(); });

describe("Flipkart returns paging", () => {
  it("reads the next pages under /v2, where Flipkart serves them", async () => {
    expect(Api.returnsPageUrl("/returns/search/abc")).toBe("/v2/returns/search/abc");
    expect(Api.returnsPageUrl("returns/search/abc")).toBe("/v2/returns/search/abc");
    expect(Api.returnsPageUrl("/v2/returns/search/abc")).toBe("/v2/returns/search/abc");
    const calls: string[] = [];
    fakeFlipkart({ listings: {}, customer: [[ret("R1", "I1", "created")], [ret("R2", "I2", "completed")]], courier: [[]] }, calls);
    const rows = await Api.listReturns("customer_return");
    expect(rows.map((r) => r.returnId)).toEqual(["R1", "R2"]);
    expect(rows[0]).toMatchObject({ courierName: "Ekart Logistics", shipmentStatus: "start", status: "created" });
    expect(calls.every((call) => call.startsWith("GET"))).toBe(true);
  });
});

describe("Flipkart listings, stock and returns", () => {
  it("reads listings for the SKUs in Flipkart orders and keeps returns, updating in place on the next sync", async () => {
    await orderItem("I1", "AD-TEE-M", 2, 1800);
    await orderItem("I2", "AD-TEE-M", 1, 900);
    await orderItem("I3", "AD-SHOE-9", 1, 2378);
    await orderItem("I4", "OLD-SKU", 1, 500);
    const state = {
      listings: { "AD-TEE-M": listing("AD-TEE-M", 900, 12), "AD-SHOE-9": listing("AD-SHOE-9", 2378, 0, "INACTIVE") },
      customer: [[ret("R1", "I1", "created")], [ret("R2", "I3", "cancelled")]],
      courier: [[ret("R3", "I2", "completed", "courier_return"), ret("R3", "I2", "completed", "courier_return")]],
    };
    const calls: string[] = [];
    fakeFlipkart(state, calls);

    const returns = await Catalog.readFlipkartReturns();
    const first = await Catalog.syncFlipkartCatalog(CLIENT, returns);
    expect(first.errors).toEqual([]);
    expect(first.listings).toEqual({ read: 2, created: 2, updated: 0, unchanged: 0, missing: 1, unreadable: [] });
    expect(first.returns).toMatchObject({ read: 4, created: 3 });
    // One listing read covers all three SKUs (ten per call); nothing but GETs reached Flipkart.
    expect(calls.filter((call) => call.includes("/listings/v3/"))).toHaveLength(1);
    expect(calls.every((call) => call.startsWith("GET"))).toBe(true);

    const listings = await Listings.listFromApi(CLIENT);
    const tee = listings.find((row) => row.sku === "AD-TEE-M")!;
    expect(tee).toMatchObject({ fsn: "FSN-AD-TEE-M", title: "Product AD-TEE-M", listingStatus: "ACTIVE", mrp: 1999, sellingPrice: 900,
      stockCount: 12, procurementType: "EXPRESS", flipkartAssured: false, source: "flipkart_api", hsn: "6201" });
    expect(listings.find((row) => row.sku === "AD-SHOE-9")).toMatchObject({ listingStatus: "INACTIVE", stockCount: 0 });

    const stored = await Returns.listFromApi(CLIENT);
    const r1 = stored.find((row) => row.returnId === "R1")!;
    expect(r1).toMatchObject({ flipkartOrderId: "OD-I1", sku: "AD-TEE-M", title: "Product AD-TEE-M", returnType: "CUSTOMER_RETURN",
      reason: "SIZE_ISSUE: TOO_SMALL", status: "CREATED", refundAmount: 900, trackingNumber: "TRK-R1", courierName: "Ekart Logistics" });
    expect(stored.find((row) => row.returnId === "R2")).toMatchObject({ status: "CANCELLED" });
    expect(stored.find((row) => row.returnId === "R3")).toMatchObject({ returnType: "COURIER_RETURN", status: "COMPLETED" });

    // Next sync: price, stock and one return status change; everything else is left alone.
    state.listings["AD-TEE-M"] = listing("AD-TEE-M", 850, 9);
    state.customer[0] = [ret("R1", "I1", "completed")];
    const second = await Catalog.syncFlipkartCatalog(CLIENT, await Catalog.readFlipkartReturns());
    expect(second.listings).toMatchObject({ created: 0, updated: 1, unchanged: 1 });
    expect(second.returns).toMatchObject({ created: 0, updated: 1, unchanged: 2 });
    expect(fake.allItems("MarketplaceFlipkartListing")).toHaveLength(2);
    expect(fake.allItems("MarketplaceFlipkartReturn")).toHaveLength(3);
    expect((await Listings.listFromApi(CLIENT)).find((row) => row.sku === "AD-TEE-M")).toMatchObject({ sellingPrice: 850, stockCount: 9 });
  });

  it("skips SKUs with a slash and reads a rejected batch one SKU at a time", async () => {
    const calls: string[] = [];
    fakeFlipkart({ listings: { "A-1": listing("A-1", 100, 3), "B-2": listing("B-2", 200, 4) }, customer: [[]], courier: [[]] }, calls);
    const spy = vi.mocked(globalThis.fetch);
    const original = spy.getMockImplementation()!;
    // Flipkart rejects the whole call when one SKU in it is bad.
    spy.mockImplementation(async (input: any, init?: any) => String(input).includes("BAD%23SKU")
      ? new Response(JSON.stringify({ errors: [{ description: "HTTP 404 Not Found" }] }), { status: 404 })
      : original(input, init));
    const result = await Api.listingsBySku(["A-1", "AD/M/SH/9", "BAD#SKU", "B-2"]);
    expect(result.listings.map((row) => row.sku)).toEqual(["A-1", "B-2"]);
    expect(result.unreadable).toEqual(["AD/M/SH/9", "BAD#SKU"]);
    expect(calls.some((call) => call.includes("AD%2F"))).toBe(false);
  });

  it("reads the item of a return on an order older than the order window once, then keeps it", async () => {
    const calls: string[] = [];
    fakeFlipkart({ listings: {}, customer: [[ret("R1", "OLD1", "completed")]], courier: [[]] }, calls);
    const spy = vi.mocked(globalThis.fetch);
    const original = spy.getMockImplementation()!;
    spy.mockImplementation(async (input: any, init?: any) => String(input).includes("/v3/shipments?orderItemIds=OLD1")
      ? new Response(JSON.stringify({ shipments: [{ shipmentId: "S0", orderItems: [{ orderItemId: "OLD1", orderId: "OD-OLD1", fsn: "FSN-CAP",
        sku: "AD-CAP", title: "Cap", quantity: 2, priceComponents: { sellingPrice: 998, totalPrice: 998 } }] }] }))
      : original(input, init));
    const first = await Catalog.storeFlipkartReturns(CLIENT, await Catalog.readFlipkartReturns(), []);
    expect(first).toMatchObject({ created: 1, itemDetailsError: null });
    expect((await Returns.listFromApi(CLIENT))[0]).toMatchObject({ sku: "AD-CAP", title: "Cap", fsn: "FSN-CAP", refundAmount: 499 });
    calls.length = 0;
    const second = await Catalog.storeFlipkartReturns(CLIENT, await Catalog.readFlipkartReturns(), []);
    expect(second).toMatchObject({ created: 0, unchanged: 1 });
    expect(calls.some((call) => call.includes("orderItemIds"))).toBe(false);
  });

  it("reports a listings failure without losing the returns", async () => {
    await orderItem("I1", "AD-TEE-M", 1, 900);
    vi.spyOn(Api, "listingsBySku").mockRejectedValue(new Error("Flipkart GET /listings/v3 failed (503)"));
    const result = await Catalog.syncFlipkartCatalog(CLIENT, [{ returnId: "R1", orderItemId: "I1", orderId: "OD-I1", source: "customer_return",
      status: "created", reason: "SIZE", subReason: null, trackingId: null, quantity: 1, createdDate: null, courierName: null, shipmentStatus: null }]);
    expect(result.errors).toEqual(["Listings: Flipkart GET /listings/v3 failed (503)"]);
    expect(result.returns.created).toBe(1);
  });
});

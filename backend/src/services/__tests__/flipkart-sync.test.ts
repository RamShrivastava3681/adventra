/**
 * Flipkart order import: Seller API shipments → MarketplaceFlipkartOrder records → Sales Orders.
 * Flipkart is replaced by a fake fetch and DynamoDB by an in-memory table; nothing leaves the process.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));

const fake = await import("./helpers/fake-dynamo.js");
const { config } = await import("../../config.js");
const Api = await import("../flipkart-api.service.js");
const Sync = await import("../flipkart-sync.service.js");
const SO = await import("../marketplace-sales-orders.service.js");
const FlipkartOrder = await import("../../models/marketplace-flipkart-order.js");

const CLIENT = "client-1";
const all = (type: string) => fake.allItems(type) as any[];
const settings = { ...config.flipkart };

function item(orderId: string, orderItemId: string, status: string, sku: string, quantity: number, linePrice: number) {
  return { orderItemId, orderId, orderDate: "2026-12-15T10:00:00.000+05:30", paymentType: "PREPAID", status, quantity, fsn: `FSN-${sku}`,
    sku, hsn: "6402", title: `Product ${sku}`, serviceProfile: "Seller_Fulfilment",
    priceComponents: { sellingPrice: linePrice, totalPrice: linePrice, shippingCharge: 0, customerPrice: linePrice, flipkartDiscount: 0 } };
}
const shipment = (shipmentId: string, items: any[]) => ({ shipmentId, dispatchByDate: "2026-12-17T12:00:00.000+05:30", locationId: "LOC1", hold: false, orderItems: items });

/** Fake Flipkart: token, filter pages (two pages for preDispatch), shipment details. */
function fakeFlipkart(data: { pre: any[][]; post: any[]; cancelled: any[] }, calls: string[] = []) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init: any = {}) => {
    const url = String(input);
    calls.push(`${init.method ?? "GET"} ${url.replace(/^https:\/\/api\.flipkart\.net/, "")}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.includes("/oauth-service/oauth/token")) return json({ access_token: "tok", expires_in: 5184000, scope: "Seller_Api" });
    if (url.endsWith("/v3/shipments/filter/")) {
      const type = JSON.parse(init.body).filter.type;
      if (type === "preDispatch") return json({ shipments: data.pre[0], hasMore: data.pre.length > 1, nextPageUrl: "/v3/shipments/filter?pageId=2" });
      const states = JSON.parse(init.body).filter.states;
      if (type === "postDispatch" && states.includes("PICKUP_COMPLETE")) return json({ shipments: [], hasMore: false });
      return json({ shipments: type === "postDispatch" ? data.post : data.cancelled, hasMore: false });
    }
    if (url.includes("/v3/shipments/filter?pageId=2")) return json({ shipments: data.pre[1], hasMore: false });
    if (url.includes("/v3/shipments/")) {
      const ids = decodeURIComponent(url.split("/v3/shipments/")[1]).split(",");
      return json({ shipments: ids.map((id) => ({ shipmentId: id, orderId: "x", deliveryAddress: { firstName: "Buyer", city: "Pune", state: "Maharashtra", pinCode: "411001", addressLine1: "12 Road", contactNumber: "9999999999" } })) });
    }
    return json({ error: "unexpected" }, 404);
  });
}

beforeEach(() => {
  fake.table.clear();
  Api.resetTokenCache();
  Object.assign(config.flipkart, { appId: "app", appSecret: "secret", isConfigured: true, apiEndpoint: "https://api.flipkart.net/sellers", syncDays: 30 });
});
afterEach(() => { Object.assign(config.flipkart, settings); vi.restoreAllMocks(); });

describe("Flipkart order import", () => {
  const data = {
    pre: [[shipment("S1", [item("OD1", "I1", "APPROVED", "AD-TEE", 3, 2997)])],
      [shipment("S2", [item("OD2", "I2", "READY_TO_DISPATCH", "AD-SHOE", 1, 2378), item("OD2", "I3", "READY_TO_DISPATCH", "AD-SOCK", 2, 398)])]],
    post: [shipment("S3", [item("OD3", "I4", "DELIVERED", "AD-TEE", 1, 999)]), shipment("S4", [item("OD4", "I5", "RETURN_REQUESTED", "AD-TEE", 1, 999)])],
    cancelled: [shipment("S5", [item("OD5", "I6", "CANCELLED", "AD-TEE", 1, 999)])],
  };

  it("reads every page and filter, stores one record per order item, and keeps no buyer name, street or phone", async () => {
    const calls: string[] = [];
    fakeFlipkart(data, calls);
    const r = await Sync.syncFlipkartOrders(CLIENT);
    expect(r).toMatchObject({ ok: true, shipments: { open: 2, shipped: 2, cancelled: 1 }, orderItems: 6, created: 6, updated: 0, unchanged: 0 });
    expect(calls.filter((c) => c.includes("/v3/shipments/filter")).length).toBe(5); // 4 filters + 1 extra page
    const rows = all("MarketplaceFlipkartOrder");
    expect(rows).toHaveLength(6);
    const tee = rows.find((x) => x.orderItemId === "I1");
    // Flipkart's price is for all units: ₹2997 for 3 → ₹999 each.
    expect(tee).toMatchObject({ id: "fk-I1", source: "flipkart_api", flipkartOrderId: "OD1", quantity: 3, sellingPrice: 999, totalPrice: 2997,
      orderStatus: "APPROVED", flipkartStatus: "APPROVED", shipmentId: "S1", fulfilmentType: "Non-Smart",
      deliveryAddress: { city: "Pune", state: "Maharashtra", postalCode: "411001" } });
    expect(JSON.stringify(rows)).not.toMatch(/Buyer|12 Road|9999999999/);
    expect(rows.find((x) => x.orderItemId === "I5")).toMatchObject({ orderStatus: "RETURNED", flipkartStatus: "RETURN_REQUESTED" });
    // Addresses are read only for open shipments.
    expect(calls.filter((c) => /\/v3\/shipments\/S/.test(c))).toEqual(["GET /sellers/v3/shipments/S1,S2"]);
  });

  it("is idempotent: a second sync changes nothing, a status change updates the same record", async () => {
    fakeFlipkart(data);
    await Sync.syncFlipkartOrders(CLIENT);
    vi.restoreAllMocks();
    fakeFlipkart(data);
    expect(await Sync.syncFlipkartOrders(CLIENT)).toMatchObject({ created: 0, updated: 0, unchanged: 6 });
    vi.restoreAllMocks();
    const shipped = { ...data, pre: [[]] as any[][], post: [...data.post, shipment("S1", [item("OD1", "I1", "SHIPPED", "AD-TEE", 3, 2997)])] };
    fakeFlipkart(shipped);
    const r = await Sync.syncFlipkartOrders(CLIENT);
    expect(r).toMatchObject({ created: 0, updated: 1 });
    expect(all("MarketplaceFlipkartOrder")).toHaveLength(6);
    // The address read while the order was open is kept.
    expect(all("MarketplaceFlipkartOrder").find((x) => x.orderItemId === "I1")).toMatchObject({ orderStatus: "DISPATCHED", deliveryAddress: { postalCode: "411001" } });
  });

  it("reports a failed read without throwing, and keeps what the other reads returned", async () => {
    const spy = fakeFlipkart(data);
    const real = spy.getMockImplementation()!;
    spy.mockImplementation(async (input: any, init: any = {}) => {
      if (String(input).endsWith("/v3/shipments/filter/") && JSON.parse(init.body).filter.type === "cancelled") {
        return new Response(JSON.stringify({ errors: [{ description: "bad filter" }] }), { status: 400 });
      }
      return real(input, init);
    });
    const r = await Sync.syncFlipkartOrders(CLIENT);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/cancelled: .*400.*bad filter/);
    expect(r.orderItems).toBe(5);
  });

  it("asks for picked-up shipments too, and follows items the search no longer finds (returns) by order item id", async () => {
    const calls: string[] = [];
    const bodies: any[] = [];
    // Flipkart's direct read by order item id: I4 is now under return; R9 is the item of a return on an
    // order inside the window that the search never listed; OLD1 is a returned item from an old order.
    const direct: Record<string, any> = {
      I4: shipment("S3", [item("OD3", "I4", "RETURN_REQUESTED", "AD-TEE", 1, 999)]),
      R9: shipment("S9", [item("OD9", "R9", "RETURNED", "AD-SHOE", 1, 2378)]),
      OLD1: shipment("S0", [{ ...item("OD0", "OLD1", "RETURNED", "AD-CAP", 1, 499), orderDate: "2026-08-01T10:00:00.000+05:30" }]),
    };
    const spy = fakeFlipkart(data, calls);
    const real = spy.getMockImplementation()!;
    spy.mockImplementation(async (input: any, init: any = {}) => {
      const url = String(input);
      if (url.endsWith("/v3/shipments/filter/")) bodies.push(JSON.parse(init.body).filter);
      if (url.includes("/v3/shipments?orderItemIds=")) {
        const ids = decodeURIComponent(url.split("orderItemIds=")[1]).split(",");
        return new Response(JSON.stringify({ shipments: ids.map((id) => direct[id]).filter(Boolean) }), { status: 200 });
      }
      return real(input, init);
    });
    await Sync.syncFlipkartOrders(CLIENT);
    expect(bodies.filter((f) => f.type === "postDispatch").map((f) => f.states)).toEqual([["SHIPPED", "DELIVERED"], ["PICKUP_COMPLETE"]]);

    // Next run: I4's shipment has left the search (it is under return) and two returns name R9 and OLD1.
    calls.length = 0;
    const moved = { ...data, post: [shipment("S4", [item("OD4", "I5", "RETURN_REQUESTED", "AD-TEE", 1, 999)])] };
    vi.restoreAllMocks();
    const spy2 = fakeFlipkart(moved, calls);
    const real2 = spy2.getMockImplementation()!;
    spy2.mockImplementation(async (input: any, init: any = {}) => String(input).includes("/v3/shipments?orderItemIds=")
      ? (calls.push(`GET ${String(input).replace(/^https:\/\/api\.flipkart\.net/, "")}`), new Response(JSON.stringify({ shipments: decodeURIComponent(String(input).split("orderItemIds=")[1]).split(",").map((id) => direct[id]).filter(Boolean) })))
      : real2(input, init));
    const r = await Sync.syncFlipkartOrders(CLIENT, { returnItemIds: ["R9", "OLD1", "I5"] });
    expect(r.ok).toBe(true);
    // Only items not found by the search and not final are read directly (I5 was found; I6 is cancelled).
    expect(calls.filter((c) => c.includes("orderItemIds="))).toEqual(["GET /sellers/v3/shipments?orderItemIds=I4,R9,OLD1"]);
    const rows = all("MarketplaceFlipkartOrder");
    expect(rows.find((x) => x.orderItemId === "I4")).toMatchObject({ flipkartStatus: "RETURN_REQUESTED", orderStatus: "RETURNED" });
    expect(rows.find((x) => x.orderItemId === "R9")).toMatchObject({ flipkartStatus: "RETURNED", sku: "AD-SHOE" });
    // An order older than the window, seen only through a return, is not imported as an order.
    expect(rows.find((x) => x.orderItemId === "OLD1")).toBeUndefined();
  });

  it("a quick run (every 5 minutes) searches the last few days and reads no returns or listings; a full run reads both", async () => {
    const calls: string[] = [];
    const bodies: any[] = [];
    const spy = fakeFlipkart(data, calls);
    const inner = spy.getMockImplementation()!;
    spy.mockImplementation(async (input: any, init: any = {}) => {
      if (String(input).endsWith("/v3/shipments/filter/")) bodies.push(JSON.parse(init.body).filter);
      if (String(input).includes("/v2/returns")) { calls.push(`GET ${String(input)}`); return new Response(JSON.stringify({ returnItems: [], hasMore: false })); }
      if (String(input).includes("/listings/v3/")) { calls.push(`GET ${String(input)}`); return new Response(JSON.stringify({ available: {}, unavailable: [], invalid: [] })); }
      return inner(input, init);
    });
    await Sync.runFlipkartSync(CLIENT, "quick");
    const window = bodies.find((b) => b.type === "postDispatch").orderDate;
    const days = (Date.parse(window.to) - Date.parse(window.from)) / 86_400_000;
    expect(Math.round(days)).toBe(Sync.QUICK_SYNC_DAYS);
    expect(calls.some((c) => c.includes("/v2/returns") || c.includes("/listings/v3/"))).toBe(false);
    expect(Sync.lastFlipkartRun()).toMatchObject({ mode: "quick", result: { ok: true, orderItems: 6 } });

    calls.length = 0;
    bodies.length = 0;
    await Sync.runFlipkartSync(CLIENT, "full");
    const fullWindow = bodies.find((b) => b.type === "postDispatch").orderDate;
    expect(Math.round((Date.parse(fullWindow.to) - Date.parse(fullWindow.from)) / 86_400_000)).toBe(30);
    expect(calls.some((c) => c.includes("/v2/returns"))).toBe(true);
    expect(calls.some((c) => c.includes("/listings/v3/"))).toBe(true);
    expect(Sync.lastFlipkartRun()?.mode).toBe("full");
  });

  it("renews an expired token once on 401", async () => {
    let tokens = 0; let first = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any) => {
      const url = String(input);
      if (url.includes("oauth")) { tokens++; return new Response(JSON.stringify({ access_token: `t${tokens}`, expires_in: 5184000 })); }
      if (first) { first = false; return new Response("{}", { status: 401 }); }
      return new Response(JSON.stringify({ shipments: [], hasMore: false }));
    });
    expect(await Api.listShipments({ type: "preDispatch", states: ["APPROVED"] })).toEqual([]);
    expect(tokens).toBe(2);
  });
});

describe("Flipkart orders → Sales Orders", () => {
  it("mirrors only API-imported orders, one Sales Order per Flipkart order, with per-unit prices; old sample rows are ignored", async () => {
    await FlipkartOrder.create({ clientId: CLIENT, flipkartOrderId: "OD-SAMPLE", orderItemId: "OI-SAMPLE", fsn: "F", sku: "S", title: "Sample", quantity: 1, sellingPrice: 1 });
    fakeFlipkart({
      pre: [[shipment("S1", [item("OD1", "I1", "APPROVED", "AD-TEE", 3, 2997), item("OD1", "I2", "CANCELLED", "AD-CAP", 1, 499)])]],
      post: [shipment("S3", [item("OD3", "I4", "SHIPPED", "AD-TEE", 1, 999)])],
      cancelled: [shipment("S5", [item("OD5", "I6", "CANCELLED", "AD-TEE", 1, 999)])],
    });
    await Sync.syncFlipkartOrders(CLIENT);
    const orders = await SO.flipkartChannelOrders(CLIENT);
    expect(orders.map((o) => [o.externalOrderId, o.state]).sort()).toEqual([["OD1", "open"], ["OD3", "shipped"], ["OD5", "cancelled"]]);
    const od1 = orders.find((o) => o.externalOrderId === "OD1")!;
    // The cancelled item of a live order is not a line.
    expect(od1.lines).toEqual([expect.objectContaining({ sku: "AD-TEE", quantity: 3, unitPrice: 999 })]);
    expect(od1.address).toBe("Pune, Maharashtra, 411001");
    const r = await SO.syncMarketplaceSalesOrders(CLIENT, ["Flipkart"]);
    expect(r[0]).toMatchObject({ channel: "Flipkart", failed: 0 });
    const sos = all("GoodsSalesOrder").filter((so) => so.channel === "Flipkart" || String(so.soNumber ?? "").includes("FK"));
    expect(sos.map((so) => so.externalOrderId).sort()).toEqual(["OD1", "OD3"]);
  });

  it("treats a dispatched item as shipped", () => {
    expect(SO.flipkartState("DISPATCHED")).toBe("shipped");
    expect(SO.flipkartState("READY_TO_DISPATCH")).toBe("open");
    expect(SO.flipkartState("RETURN_REQUESTED")).toBe("shipped");
  });
});

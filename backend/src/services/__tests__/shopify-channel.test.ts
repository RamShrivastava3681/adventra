/**
 * Shopify sync + shared channel dashboard routes, against an in-memory table.
 * Only the AWS SDK and Shopify's server (global fetch) are replaced.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { createHmac } from "node:crypto";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));
vi.mock("../../middleware/auth.js", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.user = { userId: req.headers["x-test-user"] ?? "u-1", roles: ["operations"] };
    next();
  },
}));

const fake = await import("./helpers/fake-dynamo.js");
const { config } = await import("../../config.js");
const { camelCaseToSnakeCase } = await import("../../middleware/transform.js");
const { default: channelRoutes } = await import("../../routes/marketplace-channels.js");
const Shopify = await import("../shopify-api.service.js");
const ShopifyOAuth = await import("../shopify-oauth.service.js");
const ChannelModel = await import("../../models/marketplace-channel.js");
const ShopifyConnection = await import("../../models/shopify-connection.js");

const shopify = config.shopify as any;
const ajio = config.ajio as any;
let base = "";
let server: any;
const realFetch = globalThis.fetch;

beforeAll(() => {
  const app = express();
  app.use(express.json());
  app.use(camelCaseToSnakeCase);
  app.use("/api", channelRoutes);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(() => server?.close());

beforeEach(() => {
  fake.table.clear();
  shopify.clientId = "shopify-client-id";
  shopify.clientSecret = "shopify-client-secret";
  shopify.scopes = ["read_orders", "read_products", "read_inventory", "read_returns"];
  shopify.oauthConfigured = true;
  ajio.isConfigured = false;
  vi.unstubAllGlobals();
});

async function connectTestShop(clientId = "u-1", shopDomain = "adventra-test.myshopify.com") {
  await ShopifyConnection.saveConnection(clientId, {
    shopDomain,
    accessToken: "shpat_test",
    refreshToken: "shprt_test",
    accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
    refreshTokenExpiresAt: Date.now() + 24 * 60 * 60 * 1000,
    scopes: shopify.scopes,
  });
}

const order = (over: Record<string, unknown> = {}) => ({
  id: "gid://shopify/Order/1001",
  name: "#1001",
  createdAt: "2026-11-10T10:00:00Z",
  cancelledAt: null,
  displayFinancialStatus: "PAID",
  displayFulfillmentStatus: "UNFULFILLED",
  paymentGatewayNames: ["razorpay"],
  currentTotalPriceSet: { shopMoney: { amount: "1499.00", currencyCode: "INR" } },
  totalRefundedSet: { shopMoney: { amount: "0.00" } },
  shippingAddress: { city: "Pune", province: "Maharashtra" },
  lineItems: {
    nodes: [{ sku: "TS-BLK-M", name: "Tee Black / M", quantity: 1, currentQuantity: 1, originalTotalSet: { shopMoney: { amount: "1499.00" } } }],
  },
  fulfillments: [],
  refunds: [],
  ...over,
});

/** A fake Shopify GraphQL endpoint answering by query name. */
function stubShopify(handlers: { orders?: any[]; returns?: any; variants?: any[]; status?: number }) {
  const calls: { url: string; headers: any; body: any }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: any) => {
      if (!String(url).includes("myshopify.com")) return realFetch(url, init);
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, body });
      if (handlers.status) return new Response("{}", { status: handlers.status });
      const page = { hasNextPage: false, endCursor: null };
      let data: any;
      if (body.query.includes("query Orders(")) data = { orders: { pageInfo: page, nodes: handlers.orders ?? [] } };
      else if (body.query.includes("query OrderReturns(")) {
        if (handlers.returns === "deny")
          return new Response(JSON.stringify({ errors: [{ message: "Access denied for returns field." }] }), { status: 200 });
        data = { orders: { pageInfo: page, nodes: handlers.returns ?? [] } };
      } else data = { productVariants: { pageInfo: page, nodes: handlers.variants ?? [] } };
      return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

describe("Shopify order stages", () => {
  it.each([
    [{}, "New"],
    [{ displayFulfillmentStatus: "PARTIALLY_FULFILLED" }, "Processing"],
    [{ displayFulfillmentStatus: "FULFILLED" }, "Shipped"],
    [{ displayFulfillmentStatus: "FULFILLED", fulfillments: [{ displayStatus: "DELIVERED", trackingInfo: [] }] }, "Delivered"],
    [{ cancelledAt: "2026-11-11T00:00:00Z" }, "Cancelled"],
    [{ displayFinancialStatus: "REFUNDED" }, "Returned"],
  ])("%j → %s", (over, stage) => {
    expect(Shopify.shopifyStage(order(over))).toBe(stage);
  });
});

describe("Shopify sync", () => {
  it("stores orders, refunds, returns and stock, sending the access token", async () => {
    const calls = stubShopify({
      orders: [
        order({
          displayFulfillmentStatus: "FULFILLED",
          fulfillments: [{ displayStatus: "IN_TRANSIT", trackingInfo: [{ number: "AWB123", company: "Delhivery" }] }],
          refunds: [{ id: "gid://shopify/Refund/9", createdAt: "2026-11-12T00:00:00Z", note: "Size issue", totalRefundedSet: { shopMoney: { amount: "500.00" } } }],
        }),
      ],
      returns: [{ id: "gid://shopify/Order/1001", name: "#1001", createdAt: "2026-11-10T10:00:00Z", returns: { nodes: [{ id: "gid://shopify/Return/7", name: "#1001-R1", status: "OPEN" }] } }],
      variants: [
        { id: "gid://shopify/ProductVariant/55", sku: "TS-BLK-M", title: "M", displayName: "Tee - Black / M", price: "1499.00", inventoryQuantity: 4, product: { title: "Tee", status: "ACTIVE" } },
      ],
    });

    await connectTestShop();
    const state = await Shopify.syncShopify("u-1");
    expect(state.lastSyncOk).toBe(true);
    expect(state.counts).toEqual({ orders: 1, inventory: 1, returns: 2 });
    expect(calls[0].url).toBe("https://adventra-test.myshopify.com/admin/api/2026-07/graphql.json");
    expect(calls[0].headers["X-Shopify-Access-Token"]).toBe("shpat_test");

    const [o] = await ChannelModel.listOrders("shopify", "u-1");
    expect(o).toMatchObject({ orderId: "1001", orderNumber: "#1001", stage: "Shipped", value: 1499, courier: "Delhivery", trackingNumber: "AWB123", state: "Maharashtra" });
    expect(o.items).toEqual([{ sku: "TS-BLK-M", title: "Tee Black / M", quantity: 1, amount: 1499 }]);

    const returns = await ChannelModel.listReturns("shopify", "u-1");
    expect(returns.map((r) => [r.type, r.status, r.amount])).toEqual(
      expect.arrayContaining([
        ["Refund", "Refunded", 500],
        ["Return", "OPEN", 0],
      ]),
    );
    const [inv] = await ChannelModel.listInventory("shopify", "u-1");
    expect(inv).toMatchObject({ sku: "TS-BLK-M", quantity: 4, price: 1499, active: true });
  });

  it("re-syncing updates records instead of duplicating them", async () => {
    stubShopify({ orders: [order()] });
    await connectTestShop();
    await Shopify.syncShopify("u-1");
    stubShopify({ orders: [order({ displayFulfillmentStatus: "FULFILLED" })] });
    await Shopify.syncShopify("u-1");
    const orders = await ChannelModel.listOrders("shopify", "u-1");
    expect(orders).toHaveLength(1);
    expect(orders[0].stage).toBe("Shipped");
  });

  it("still syncs orders and stock when the app lacks the returns scope", async () => {
    stubShopify({ orders: [order()], returns: "deny", variants: [] });
    await connectTestShop();
    const state = await Shopify.syncShopify("u-1");
    expect(state.lastSyncOk).toBe(true);
    expect(state.lastSyncMessage).toContain("read_returns");
    expect(await ChannelModel.listOrders("shopify", "u-1")).toHaveLength(1);
  });

  it("records a failed sync with Shopify's reason", async () => {
    stubShopify({ status: 401 });
    await connectTestShop();
    const state = await Shopify.syncShopify("u-1");
    expect(state.lastSyncOk).toBe(false);
    expect(state.lastSyncMessage).toMatch(/refused the access token/);
    expect((await ChannelModel.getSyncState("shopify", "u-1")).lastSyncOk).toBe(false);
  });
});

describe("channel dashboard routes", () => {
  it("returns status and synced data for Shopify", async () => {
    stubShopify({ orders: [order()] });
    await connectTestShop();
    await Shopify.syncShopify("u-1");
    const body = await (await fetch(`${base}/channels/shopify/dashboard`)).json();
    expect(body.status).toMatchObject({ connected: true, can_sync: true, last_sync_ok: true });
    expect(body.orders).toHaveLength(1);
    expect(body.orders[0].order_number).toBe("#1001");
    expect(body.orders[0].pk).toBeUndefined();
  });

  it("AJIO shows not connected, has no data and refuses to sync", async () => {
    const body = await (await fetch(`${base}/channels/ajio/dashboard`)).json();
    expect(body.status).toMatchObject({ connected: false, can_sync: false });
    expect(body.status.not_connected_message).toMatch(/AJIO/);
    expect(body.orders).toEqual([]);
    const sync = await fetch(`${base}/channels/ajio/sync`, { method: "POST" });
    expect(sync.status).toBe(400);
  });

  it("refuses Shopify sync when not connected, and unknown channels", async () => {
    expect((await fetch(`${base}/channels/shopify/sync`, { method: "POST" })).status).toBe(400);
    expect((await fetch(`${base}/channels/meesho/dashboard`)).status).toBe(404);
  });

  it("isolates each customer's store, orders and sync state", async () => {
    await connectTestShop("u-1", "first-store.myshopify.com");
    const calls = stubShopify({ orders: [order()] });
    await Shopify.syncShopify("u-1");
    expect(calls[0].url).toContain("first-store.myshopify.com");

    await connectTestShop("u-2", "second-store.myshopify.com");
    const secondDashboard = await (
      await fetch(`${base}/channels/shopify/dashboard`, { headers: { "x-test-user": "u-2" } })
    ).json();
    expect(secondDashboard.status).toMatchObject({ connected: true, account: "second-store.myshopify.com" });
    expect(secondDashboard.orders).toEqual([]);
    expect(secondDashboard.status.last_sync_at).toBeNull();
  });

  it("starts OAuth for an authenticated customer's validated Shopify domain", async () => {
    const response = await fetch(`${base}/shopify/oauth/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shop: "adventra-test.myshopify.com" }),
    });
    const body = await response.json();
    const authorization = new URL(body.authorization_url);
    expect(response.status).toBe(200);
    expect(authorization.origin).toBe("https://adventra-test.myshopify.com");
    expect(authorization.pathname).toBe("/admin/oauth/authorize");
    expect(authorization.searchParams.get("redirect_uri")).toBe(
      new URL("/api/shopify/oauth/callback", config.appUrl).toString(),
    );
    expect(authorization.searchParams.get("scope")).toContain("read_orders");
    expect(authorization.searchParams.get("state")).toBeTruthy();

    const invalid = await fetch(`${base}/shopify/oauth/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shop: "evil.example/admin" }),
    });
    expect(invalid.status).toBe(400);

    await connectTestShop();
    const differentStore = await fetch(`${base}/shopify/oauth/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shop: "another-store.myshopify.com" }),
    });
    expect(differentStore.status).toBe(409);
  });

  it("validates the callback HMAC and consumes OAuth state before saving per-customer tokens", async () => {
    const start = await fetch(`${base}/shopify/oauth/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shop: "adventra-test.myshopify.com" }),
    });
    const authorization = new URL((await start.json()).authorization_url);
    const state = authorization.searchParams.get("state")!;
    const params = new URLSearchParams({
      code: "authorization-code",
      shop: "adventra-test.myshopify.com",
      state,
      timestamp: String(Math.floor(Date.now() / 1000)),
    });
    const message = [...params.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => `${key}=${value}`)
      .join("&");
    params.set("hmac", createHmac("sha256", shopify.clientSecret).update(message).digest("hex"));

    vi.stubGlobal("fetch", vi.fn(async (url: any, init: any) => {
      if (String(url).startsWith(base)) return realFetch(url, init);
      return new Response(JSON.stringify({
        access_token: "customer-access-token",
        expires_in: 3600,
        refresh_token: "customer-refresh-token",
        refresh_token_expires_in: 86400,
        scope: "read_orders,read_products,read_inventory,read_returns",
      }), { status: 200 });
    }));
    const callbackUrl = `${base}/shopify/oauth/callback?${params}`;
    const callback = await fetch(callbackUrl, { redirect: "manual" });
    expect(callback.status).toBe(303);
    expect((await ShopifyConnection.getConnection("u-1"))).toMatchObject({
      shopDomain: "adventra-test.myshopify.com",
      accessToken: "customer-access-token",
      refreshToken: "customer-refresh-token",
    });

    const replay = await fetch(callbackUrl, { redirect: "manual" });
    expect(replay.status).toBe(400);

    const otherCustomer = await ShopifyConnection.getConnection("u-2");
    expect(otherCustomer).toBeNull();
  });

  it("rejects Shopify callbacks with an invalid HMAC", async () => {
    const response = await fetch(
      `${base}/shopify/oauth/callback?shop=adventra-test.myshopify.com&code=nope&state=nope&hmac=${"0".repeat(64)}`,
      { redirect: "manual" },
    );
    expect(response.status).toBe(401);
  });

  it("refreshes an expiring customer token and persists the rotated credentials", async () => {
    await connectTestShop();
    await ShopifyConnection.saveConnection("u-1", {
      shopDomain: "adventra-test.myshopify.com",
      accessToken: "expired-access-token",
      refreshToken: "old-refresh-token",
      accessTokenExpiresAt: Date.now() - 1,
      refreshTokenExpiresAt: Date.now() + 24 * 60 * 60 * 1000,
      scopes: shopify.scopes,
    });

    let requestBody: any;
    vi.stubGlobal("fetch", vi.fn(async (_url: any, init: any) => {
      requestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        access_token: "rotated-access-token",
        expires_in: 3600,
        refresh_token: "rotated-refresh-token",
        refresh_token_expires_in: 86400,
        scope: shopify.scopes.join(","),
      }), { status: 200 });
    }));

    await expect(ShopifyOAuth.getAccessToken("u-1")).resolves.toEqual({
      shopDomain: "adventra-test.myshopify.com",
      accessToken: "rotated-access-token",
    });
    expect(requestBody).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "old-refresh-token",
    });
    expect(await ShopifyConnection.getConnection("u-1")).toMatchObject({
      accessToken: "rotated-access-token",
      refreshToken: "rotated-refresh-token",
    });
  });
});

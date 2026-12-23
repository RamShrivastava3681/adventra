/**
 * Listings, inventory and returns sync must look existing records up once per run
 * (all pages), not query the client's records again for every SKU / order.
 *
 * The old per-record lookup read the newest 1000 listings (or 500 returns) for
 * every single record: that was most of the DynamoDB read bill, and anything past
 * the first page was saved again as a duplicate on every sync.
 *
 * Runs the real sync and models against an in-memory table; only the AWS SDK and
 * the SP-API calls are replaced.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));

const fake = await import("./helpers/fake-dynamo.js");
const { config } = await import("../../config.js");
const { amazonSpApi } = await import("../amazon-spapi.service.js");
const { amazonSync } = await import("../amazon-sync.service.js");
const AmazonOrder = await import("../../models/marketplace-amazon-order.js");
const Return = await import("../../models/marketplace-amazon-return.js");
const Listing = await import("../../models/marketplace-amazon-listing.js");
const CreditNote = await import("../../models/credit-debit-note.js");
const { AmazonReturnService } = await import("../amazon-return.service.js");

const CLIENT = "client-1";
const rows = (type: string) => [...fake.table.values()].filter((i: any) => i.entityType === type);
const queriesDuring = async (fn: () => Promise<unknown>) => {
  const before = fake.sentCommands.length;
  await fn();
  return fake.sentCommands.slice(before).filter((c) => c === "QueryCommand").length;
};

const listings = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    sku: `SKU-${String(i).padStart(5, "0")}`,
    summaries: [{ marketplaceId: "", asin: `B0${i}`, itemName: `Item ${i}`, status: ["BUYABLE"] }],
  }));

/** Orders as the orders sync saves them, with their Easy Ship tracking status. */
async function saveOrder(id: string, status: string, tracking: string | null) {
  const order = await AmazonOrder.create({ clientId: CLIENT, amazonOrderId: id, orderDate: "2026-12-01T00:00:00Z", amazonSku: "SKU-1",
    productName: "Shoe", colour: null, size: null, quantity: 2, sellingPrice: 100, discount: 0, shippingMethod: "Standard",
    fulfilmentType: "EasyShip", easyShipStatus: tracking, deliveryAddress: {} as any });
  await AmazonOrder.update(order.id, { amazonOrderStatus: status as any });
  return order;
}

let listingPage: any[];

beforeEach(() => {
  fake.table.clear();
  fake.sentCommands.length = 0;
  (config.amazon as any).isConfigured = true;
  listingPage = [];
  vi.restoreAllMocks();
  vi.spyOn(amazonSpApi, "getListingsItems").mockImplementation(async () => ({ items: listingPage }) as any);
  vi.spyOn(amazonSpApi, "getOrders").mockImplementation(async () => ({ payload: { Orders: [], NextToken: null } }) as any);
  vi.spyOn(amazonSpApi, "getOrderItems").mockImplementation(async () => ({ payload: { OrderItems: [] } }) as any);
});

describe("listings sync lookups", () => {
  it("keeps one record per SKU across repeated syncs, even past 1000 listings", async () => {
    listingPage = listings(1500);

    await amazonSync.run("listings", CLIENT);
    await amazonSync.run("listings", CLIENT);
    await amazonSync.run("listings", CLIENT);

    const saved = rows("MarketplaceAmazonListing");
    expect(saved).toHaveLength(1500);
    expect(new Set(saved.map((l: any) => l.sellerSku)).size).toBe(1500);
  });

  it("reads existing listings once per run, not once per SKU", async () => {
    listingPage = listings(1500);
    await amazonSync.run("listings", CLIENT);

    const queries = await queriesDuring(() => amazonSync.run("listings", CLIENT));
    // A couple of pages for the listing map plus sync-status reads; the old code
    // ran one query per SKU (1500+).
    expect(queries).toBeLessThan(20);
  });
});

describe("listing counts", () => {
  it("counts a SKU saved twice only once, with its latest record", async () => {
    const save = (sku: string, status: string) => Listing.upsert({ clientId: CLIENT, marketplaceId: "", sellerSku: sku, listingStatus: status as any }, null);
    const old = await save("SKU-1", "Active");
    fake.table.set([...fake.table.keys()].find((k) => (fake.table.get(k) as any).id === old.id)!, { ...old, updatedAt: "2026-11-01T00:00:00.000Z" } as any);
    await save("SKU-1", "Inactive");
    await save("SKU-2", "Active");
    expect(await Listing.aggregate(CLIENT)).toMatchObject({ totalListings: 2, active: 1, inactive: 1 });
  });
});

describe("Amazon returns", () => {
  const listed = async () => (await AmazonReturnService.listReturns(CLIENT)).map((r) => r.amazonOrderId).sort();
  const oldSyncRecord = (id: string) => Return.create({ clientId: CLIENT, amazonOrderId: id, whizunikSalesOrderId: "", amazonReturnId: null,
    returnStatus: "ReturnInitiated", quantityReturned: 1, quantityAccepted: 0, quantityDamaged: 0, quantityMissing: 0, returnReason: null, conditionDescription: null });

  it("saves only orders whose parcel is coming back, once, without calling Amazon", async () => {
    await saveOrder("A-1", "Shipped", "ReturningToSeller");
    await saveOrder("A-2", "Shipped", "RejectedByBuyer");
    await saveOrder("A-3", "Shipped", "Delivered");
    await saveOrder("A-4", "Pending", null);
    await saveOrder("A-5", "Cancelled", "ReturnedToSeller");
    await amazonSync.run("returns", CLIENT);
    await amazonSync.run("returns", CLIENT);
    expect(rows("MarketplaceAmazonReturn").map((r: any) => r.amazonOrderId).sort()).toEqual(["A-1", "A-2"]);
    expect((await AmazonReturnService.listReturns(CLIENT)).find((r) => r.amazonOrderId === "A-1"))
      .toMatchObject({ quantityReturned: 2, sku: "SKU-1", amazonTrackingStatus: "ReturningToSeller" });
    expect(amazonSpApi.getOrders).not.toHaveBeenCalled();
    expect(amazonSpApi.getOrderItems).not.toHaveBeenCalled();
  });

  it("hides records of the old sync, and shows one again when its parcel does come back", async () => {
    const order = await saveOrder("A-1", "Shipped", "PickedUp");
    await oldSyncRecord("A-1");
    await oldSyncRecord("A-2");
    await amazonSync.run("returns", CLIENT);
    expect(await listed()).toEqual([]);
    await AmazonOrder.update(order.id, { easyShipStatus: "ReturnedToSeller" });
    await amazonSync.run("returns", CLIENT);
    expect(await listed()).toEqual(["A-1"]);
    await AmazonOrder.update(order.id, { easyShipStatus: "Delivered" });
    await amazonSync.run("returns", CLIENT);
    expect(await listed()).toEqual([]);
    expect(rows("MarketplaceAmazonReturn")).toHaveLength(2);
  });

  it("keeps returns an employee entered or worked on", async () => {
    const worked = await oldSyncRecord("A-1");
    await Return.update(worked.id, { returnStatus: "Received" });
    const entered = await oldSyncRecord("A-2");
    await Return.update(entered.id, { returnReason: "Wrong size" });
    await amazonSync.run("returns", CLIENT);
    expect(await listed()).toEqual(["A-1", "A-2"]);
  });

  it("shows an order credited from the Returns tab until its credit note is rejected", async () => {
    const note = (noteNumber: string, orderId: string, status: string, channel = "Amazon") => CreditNote.create({
      clientId: CLIENT, kind: "credit", noteNumber, amount: 100, source: "marketplace_easy_ship", status, reason: "Customer return",
      lineItems: [{ lineNo: 1, quantity: 3 }], marketplaceLinks: { amazonOrderId: orderId, channel } } as any);
    await note("CNR-1", "A-1", "pending");
    await note("CNR-2", "A-2", "rejected");
    await note("CNR-3", "F-1", "pending", "Flipkart");
    const list = await AmazonReturnService.listReturns(CLIENT);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ amazonOrderId: "A-1", quantityReturned: 3, returnReason: "Customer return" });
  });

  it("moves a tracked return on once its credit note is approved", async () => {
    await saveOrder("A-1", "Shipped", "ReturnedToSeller");
    await amazonSync.run("returns", CLIENT);
    const saved = await CreditNote.create({ clientId: CLIENT, kind: "credit", noteNumber: "CNR-1", amount: 100, source: "marketplace_easy_ship",
      status: "pending", reason: "Size issue", lineItems: [{ lineNo: 1, quantity: 2 }], marketplaceLinks: { amazonOrderId: "A-1", channel: "Amazon" } } as any);
    expect(await AmazonReturnService.listReturns(CLIENT)).toMatchObject([{ returnStatus: "ReturnInitiated", returnReason: "Size issue" }]);
    await CreditNote.update(saved.id, { status: "approved" } as any);
    expect(await AmazonReturnService.listReturns(CLIENT)).toMatchObject([{ returnStatus: "CreditNoteCreated", amazonTrackingStatus: "ReturnedToSeller" }]);
  });

  it("reads existing returns once per run, not once per order", async () => {
    for (let i = 0; i < 60; i++) await saveOrder(`A-${i}`, "Shipped", "ReturningToSeller");
    await amazonSync.run("returns", CLIENT);
    expect(await queriesDuring(() => amazonSync.run("returns", CLIENT))).toBeLessThan(20);
    expect(rows("MarketplaceAmazonReturn")).toHaveLength(60);
  });
});

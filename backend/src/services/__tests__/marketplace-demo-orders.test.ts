/**
 * Labelled DEMO marketplace orders (Amazon, Flipkart, Myntra, AJIO, Shopify) follow the
 * real warehouse flow and simulated marketplace steps end to end, with no marketplace
 * call. Real Amazon orders keep every existing check. Runs the real services and models
 * against an in-memory table; only the AWS SDK is replaced.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));

const fake = await import("./helpers/fake-dynamo.js");
const db = await import("../../dynamodb.js");
const GoodsSO = await import("../../models/goods-sales-order.js");
const StockLocation = await import("../../models/stock-location.js");
const { approveMarketplaceOrder, marketplacePickList, confirmMarketplaceWork, requestMarketplaceDispatch } = await import("../marketplace-warehouse.service.js");
const { availableStockByProduct } = await import("../stock-availability.js");
const Demo = await import("../marketplace-demo.service.js");
const { runMarketplaceDemoSeed, DEMO_SEED, DEMO_OPENING_QTY } = await import("../marketplace-demo-seed.js");
const { processShipmentConfirmation, checkAmazonDelivery, drainShipmentQueue } = await import("../amazon-shipment-confirmation.service.js");
const { config } = await import("../../config.js");
const { amazonSpApi } = await import("../amazon-spapi.service.js");
const { buildInvoicePdf, buildPackingSlipPdf } = await import("../../lib/document-pdf.js");
const Docs = await import("../../lib/marketplace-documents.js");

const CLIENT = "client-demo";
const CHANNELS = ["Amazon", "Flipkart", "Myntra", "AJIO", "Shopify"] as const;
const quiet = () => undefined;
const seed = (opts: { apply?: boolean; remove?: boolean } = {}) => runMarketplaceDemoSeed({ clientId: CLIENT, log: quiet, ...opts });
const orders = () => fake.allItems("GoodsSalesOrder") as any[];
const byNumber = (soNumber: string) => orders().find((o) => o.soNumber === soNumber);
const isPdf = (buf: Buffer) => buf.subarray(0, 5).toString("latin1") === "%PDF-";

const settings = { ...config.amazon };
let spApi: ReturnType<typeof vi.spyOn>[] = [];

beforeEach(() => {
  fake.table.clear();
  // Live marketplace flags stay off: the demo flow must not depend on them.
  Object.assign(config.amazon, { shipmentWritesEnabled: false, deliveryReadsEnabled: false, settlementReadsEnabled: false,
    sharedClientId: CLIENT, marketplaceId: "A21TJRUUN4KGV" });
  spApi = (["confirmShipment", "getOrderPackages", "getReport", "getReports", "getReportDocument"] as const)
    .filter((name) => typeof (amazonSpApi as any)[name] === "function")
    .map((name) => vi.spyOn(amazonSpApi as any, name).mockRejectedValue(new Error(`unexpected Amazon call ${name}`)));
});
afterEach(() => {
  Object.assign(config.amazon, settings);
  vi.restoreAllMocks();
});

async function location() {
  return (await StockLocation.list(CLIENT)).find((l) => l.locationType === "central_warehouse")!;
}

describe("marketplace demo seed", () => {
  it("dry run writes nothing; apply creates the plan once and a re-run never duplicates", async () => {
    const dry = await seed();
    expect(dry.wouldCreate).toBe(49);
    expect(fake.table.size).toBe(0);

    const first = await seed({ apply: true });
    expect(first.created).toBe(49);
    expect(fake.allItems("Product")).toHaveLength(8);
    expect(fake.allItems("StockMovement")).toHaveLength(8);
    expect(fake.allItems("MarketplaceAmazonSkuMapping").every((m) => m.status === "Active" && m.channelSku.startsWith("DEMO-AMZ-"))).toBe(true);
    expect(fake.allItems("StockLocation")).toHaveLength(1);
    expect(orders()).toHaveLength(25);
    for (const channel of CHANNELS) expect(orders().filter((o) => o.channel === channel)).toHaveLength(5);
    expect(orders().every((o) => o.demo === true && o.demoSeed === DEMO_SEED && o.status === "warehouse_pending" &&
      o.externalOrderId && o.city && o.state && o.lines.length >= 1 && o.lines.length <= 3 && o.ttl === undefined &&
      o.lines.every((l: any) => l.productId && l.sku.startsWith("DEMO-")))).toBe(true);
    expect(byNumber("DEMO-AMZ-001").customerName).toBe("DEMO Amazon");
    // Every SKU used exists in the catalogue.
    const skus = new Set(fake.allItems("Product").map((p) => p.sku));
    expect(orders().flatMap((o) => o.lines).every((l: any) => skus.has(l.sku))).toBe(true);

    const size = fake.table.size;
    const again = await seed({ apply: true });
    expect(again.created).toBe(0);
    expect(again.existing).toBe(49);
    expect(fake.table.size).toBe(size);
  });

  it("does not create a second catalogue product for a demo SKU owned by another record", async () => {
    await db.putItem({ pk: "PRODUCT#someone", sk: "PRODUCT#someone", entityType: "Product", gsi1pk: "CLIENT#x", gsi1sk: "Product#1",
      gsi2pk: "Product", gsi2sk: "Product#someone", id: "someone", clientId: "x", sku: "DEMO-TEE-BLK-M", name: "Existing" });
    const result = await seed({ apply: true });
    expect(result.conflicts).toBe(1);
    expect(fake.allItems("Product").filter((p) => p.sku === "DEMO-TEE-BLK-M")).toHaveLength(1);
  });
});

describe("demo order end to end on every channel", () => {
  async function runOrder(soNumber: string) {
    const loc = await location();
    const so = byNumber(soNumber);
    const before = await availableStockByProduct(CLIENT, loc.id);

    const reserved = await approveMarketplaceOrder(so.id, loc.id, "warehouse");
    expect(reserved.shortages).toEqual([]);
    expect(reserved.order).toMatchObject({ workflowStatus: "stock_reserved", marketplaceHold: "held" });
    let list = await marketplacePickList(so.id);
    expect(list).toMatchObject({ channel: so.channel, demo: true, externalOrderId: so.externalOrderId });
    for (const line of list.lines) {
      ({ list } = await confirmMarketplaceWork(so.id, { action: "pick", reservedAt: list.reservedAt, lineNo: line.lineNo, quantity: line.quantity }, "picker"));
    }
    ({ list } = await confirmMarketplaceWork(so.id, { action: "pack", reservedAt: list.reservedAt }, "packer"));
    expect(byNumber(soNumber).workflowStatus).toBe("packed");

    // Packing list works before dispatch; invoice works at any time.
    const seller = { name: "Adventra Retail", stateName: "Maharashtra", gstin: "27AAAAA0000A1Z5" };
    expect(isPdf(await buildPackingSlipPdf(Docs.salesOrderToPackingListData(byNumber(soNumber), seller, loc.name)))).toBe(true);

    const request = { reservedAt: list.reservedAt, packedAt: list.packedAt!, courier: "Delhivery", awb: `AWB${so.id.slice(-6)}` };
    const [one, two] = await Promise.all([requestMarketplaceDispatch(so.id, request, "dispatcher"), requestMarketplaceDispatch(so.id, request, "dispatcher")]);
    expect([one.changed, two.changed].filter(Boolean)).toHaveLength(1);
    expect((await requestMarketplaceDispatch(so.id, request, "dispatcher")).changed).toBe(false);

    const note = fake.allItems("GoodsDispatch").find((d) => d.goodsSalesOrderId === so.id)!;
    expect(note).toMatchObject({ channel: so.channel, stockDebited: true, demo: true, dispatchType: "marketplace_sale",
      id: so.channel === "Amazon" ? `amz-${so.id}` : `mkt-${so.id}` });
    const outs = fake.allItems("StockMovement").filter((m) => m.salesOrderId === so.id);
    expect(outs).toHaveLength(so.lines.length);
    expect(outs.every((m) => m.direction === "out" && m.channel === so.channel)).toBe(true);
    // Stock goes down by exactly the ordered quantity, once.
    const after = await availableStockByProduct(CLIENT, loc.id);
    for (const line of so.lines as any[]) {
      const qty = (so.lines as any[]).filter((l) => l.productId === line.productId).reduce((s, l) => s + l.orderedQty, 0);
      expect((before.onHand.get(line.productId) ?? 0) - (after.onHand.get(line.productId) ?? 0)).toBe(qty);
      expect(after.reserved.get(line.productId) ?? 0).toBe(0);
    }
    // No SP-API shipment job for a demo order; a drain with live flags on finds nothing to send.
    expect([...fake.table.values()].filter((i: any) => String(i.pk).startsWith("AMAZON_SHIPMENT_QUEUE#"))).toHaveLength(0);
    Object.assign(config.amazon, { shipmentWritesEnabled: true });
    await drainShipmentQueue(CLIENT);
    Object.assign(config.amazon, { shipmentWritesEnabled: false });
    expect(isPdf(await buildPackingSlipPdf(Docs.salesOrderToPackingListData(byNumber(soNumber), seller, loc.name)))).toBe(true);

    expect(await Demo.demoConfirmationStatus(so.id)).toMatchObject({ enabled: true, simulated: true, state: "queued", hasSnapshot: true });
    await expect(Demo.simulateDemoDelivery(so.id, "ops")).rejects.toThrow(/Confirm the shipment/);
    await expect(Demo.closeDemoSettlement(so.id, "finance")).rejects.toThrow(/delivered demo order/);
    const ack = await Demo.simulateDemoShipmentConfirmation(so.id, "ops");
    expect(ack).toMatchObject({ state: "accepted", simulated: true });
    expect(byNumber(soNumber)).toMatchObject({ workflowStatus: "dispatched", status: "fully_dispatched",
      shipmentConfirmation: { state: "accepted", simulated: true } });
    expect(await Demo.simulateDemoShipmentConfirmation(so.id, "ops")).toEqual(ack);

    const delivered = await Demo.simulateDemoDelivery(so.id, "ops");
    expect(delivered.outcome).toBe("delivered");
    expect(byNumber(soNumber)).toMatchObject({ workflowStatus: "delivered", currentOwnerRole: "treasury" });
    expect(fake.allItems("GoodsDispatch").find((d) => d.id === note.id)).toMatchObject({ status: "delivered", shippingStatus: "delivered" });

    const preview = await Demo.previewDemoSettlement(so.id);
    const gross = Math.round(so.grandTotal * 100);
    expect(preview).toMatchObject({ simulated: true, grossPaise: gross, feePaise: Math.round(gross / 10), netPaise: gross - Math.round(gross / 10) });
    expect(preview.settlementId).toMatch(/^DEMO-STL-/);
    const match = await Demo.closeDemoSettlement(so.id, "finance");
    expect(match).toMatchObject({ simulated: true, payoutPaise: preview.netPaise, settlementId: preview.settlementId });
    expect(match.bankReference).toMatch(/^DEMO-UTR-/);
    expect(await Demo.closeDemoSettlement(so.id, "finance")).toEqual(match);
    expect(byNumber(soNumber)).toMatchObject({ workflowStatus: "closed", currentOwnerRole: null });

    // Nothing else moved stock after dispatch, and no invoice/receipt records were posted.
    const final = await availableStockByProduct(CLIENT, loc.id);
    expect([...final.onHand]).toEqual([...after.onHand]);
    expect(fake.allItems("Invoice")).toHaveLength(0);
  }

  for (const [channel, code] of [["Amazon", "AMZ"], ["Flipkart", "FK"], ["Myntra", "MYN"], ["AJIO", "AJIO"], ["Shopify", "SHOP"]]) {
    it(`${channel}: reserve → pick → pack → dispatch → confirmation → delivered → settlement closed`, async () => {
      await seed({ apply: true });
      await runOrder(`DEMO-${code}-003`);
      for (const spy of spApi) expect(spy).not.toHaveBeenCalled();
    });
  }

  it("builds a demo invoice with a DEMO number and the GST split, and a packing list PDF", async () => {
    await seed({ apply: true });
    const so = byNumber("DEMO-AMZ-003");
    expect(Docs.demoInvoiceNumber(so)).toBe("DEMO-INV-AMZ-003");
    const intra = Docs.gstSplit({ ...so, state: "Maharashtra" }, "Maharashtra");
    const inter = Docs.gstSplit(so, "Maharashtra");
    expect(intra.intra).toBe(true);
    expect(inter.intra).toBe(false);
    expect(intra.rows.every((r) => r.igst === 0 && r.cgst === r.sgst)).toBe(true);
    expect(inter.rows.every((r) => r.cgst === 0 && r.igst > 0)).toBe(true);
    expect(inter.rows.map((r) => r.rate)).toEqual([5, 18]);
    expect(Math.abs(inter.totalTax - so.gstTotal)).toBeLessThan(0.05);
    const data = Docs.salesOrderToMarketplaceInvoiceData(so, { name: "Adventra Retail", stateName: "Maharashtra" });
    expect(data).toMatchObject({ number: "DEMO-INV-AMZ-003", soNumber: "DEMO-AMZ-003", grandTotal: so.grandTotal });
    expect(data.notes).toMatch(/DEMO DOCUMENT/);
    expect(data.notes).toMatch(/IGST 18%/);
    expect(isPdf(await buildInvoicePdf(data))).toBe(true);
  });

  it("--remove deletes the seed and every record the demo flow wrote, keeping the location", async () => {
    await seed({ apply: true });
    await runOrder("DEMO-FK-002");
    const loc = await location();
    await approveMarketplaceOrder(byNumber("DEMO-MYN-001").id, loc.id, "warehouse");
    const dryRemove = await seed({ remove: true });
    expect(dryRemove.wouldDelete).toBeGreaterThan(49);
    expect(orders()).toHaveLength(25);
    await seed({ remove: true, apply: true });
    expect(orders()).toHaveLength(0);
    for (const type of ["Product", "StockMovement", "MarketplaceAmazonSkuMapping", "GoodsDispatch", "MarketplaceWarehouseHold", "DocTimeline"]) {
      expect(fake.allItems(type)).toHaveLength(0);
    }
    expect(fake.allItems("StockLocation")).toHaveLength(1);
    expect(await seed({ remove: true, apply: true })).toMatchObject({ deleted: 0 });
  });
});

describe("real (non-demo) orders are unchanged", () => {
  async function realAmazonOrder(extra: Record<string, unknown> = {}) {
    await seed({ apply: true });
    const product = fake.allItems("Product")[0];
    return GoodsSO.create({ clientId: CLIENT, soNumber: "SO-AMZ-REAL", channel: "Amazon", externalOrderId: "408-REAL-1",
      status: "warehouse_pending", workflowStatus: "warehouse_pending",
      lines: [{ productId: product.id, marketplaceSku: "SKU-REAL", sku: product.sku, name: product.name, unit: "piece",
        orderedQty: 1, dispatchedQty: 0, unitPrice: 500, discountPct: null, gstRate: null, color: null, size: null,
        productCode: null, mrp: null, hsnCode: null, lineTotal: 0, notes: null }], ...extra } as any);
  }

  it("a non-demo Amazon SO without its source order is refused exactly as before, with no hold written", async () => {
    const so = await realAmazonOrder();
    expect(so.demo).toBeUndefined();
    await expect(approveMarketplaceOrder(so.id, (await location()).id, "warehouse")).rejects.toThrow(
      "Only open, seller-fulfilled Amazon orders can reserve local warehouse stock");
    expect(fake.allItems("MarketplaceWarehouseHold")).toHaveLength(0);
  });

  it("demo: false or a non-boolean flag does not unlock the demo path", async () => {
    const so = await realAmazonOrder({ demo: "true" });
    await expect(approveMarketplaceOrder(so.id, (await location()).id, "warehouse")).rejects.toThrow(/seller-fulfilled/);
    const flipkart = await GoodsSO.create({ clientId: CLIENT, soNumber: "SO-FK-REAL", channel: "Flipkart", externalOrderId: "OD1",
      status: "warehouse_pending", lines: [] });
    // A Flipkart order is a live order only with its Flipkart shipment link (set by the Flipkart sync).
    await expect(approveMarketplaceOrder(flipkart.id, (await location()).id, "warehouse")).rejects.toThrow("no Flipkart shipment link");
  });

  it("simulated steps refuse a non-demo order and live services still refuse with flags off", async () => {
    const so = await realAmazonOrder();
    for (const step of [Demo.simulateDemoShipmentConfirmation, Demo.simulateDemoDelivery, Demo.closeDemoSettlement]) {
      await expect(step(so.id, "someone")).rejects.toThrow(/only available for DEMO orders/);
    }
    await expect(Demo.previewDemoSettlement(so.id)).rejects.toThrow(/only available for DEMO orders/);
    await expect(Demo.demoConfirmationStatus(so.id)).rejects.toThrow(/only available for DEMO orders/);
    await expect(processShipmentConfirmation(CLIENT, so.id, "ops")).rejects.toThrow(/disabled/);
    await expect(checkAmazonDelivery(CLIENT, so.id, "ops")).rejects.toThrow(/disabled/);
    // A demo order is never routed into the live services either.
    const demo = byNumber("DEMO-AMZ-001");
    await expect(processShipmentConfirmation(CLIENT, demo.id, "ops")).rejects.toThrow(/disabled/);
  });
});

/**
 * Amazon Easy Ship lifecycle, plan v1.3: Sales Order mapping, exception queue, combined
 * pick & pack, packing slip, IN- invoices, Easy Ship pickup and tracking, returns,
 * cancellations, settlement tracking, Action Centre and shared inventory.
 * Runs the real services and models against an in-memory table; nothing reaches AWS or Amazon.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));

const fake = await import("./helpers/fake-dynamo.js");
const db = await import("../../dynamodb.js");
const AmazonOrder = await import("../../models/marketplace-amazon-order.js");
const Product = await import("../../models/product.js");
const Location = await import("../../models/stock-location.js");
const Movement = await import("../../models/stock-movement.js");
const { config } = await import("../../config.js");
const Debtor = await import("../../models/debtor.js");
const Combined = await import("../../models/models-combined.js");
const Tally = await import("../../models/tally.js");
const SO = await import("../marketplace-sales-orders.service.js");
const Warehouse = await import("../marketplace-warehouse.service.js");
const EasyShip = await import("../amazon-easy-ship.service.js");
const Invoices = await import("../marketplace-invoice.service.js");
const Returns = await import("../amazon-return-workflow.service.js");
const ReturnCredit = await import("../marketplace-return-credit.service.js");
const Payments = await import("../bulk-payment.service.js");
const { availableStockByProduct } = await import("../stock-availability.js");
const { sharedInventorySummary } = await import("../marketplace-inventory.service.js");
const { listSelectable } = await import("../tally/engine.js");
const { invoiceToTallyData, panFromGstin } = await import("../../lib/document-pdf.js");

const CLIENT = "client-1";
const INDIA = "A21TJRUUN4KGV";
const all = (type: string) => fake.allItems(type) as any[];
const soFor = (orderId: string) => all("GoodsSalesOrder").find((so) => so.externalOrderId === orderId);
const openTasks = (docType?: string) => all("WorkflowTask").filter((task) => task.status === "open" && (!docType || task.docType === docType));
const timeline = () => all("DocTimeline").map((entry) => String(entry.text));
const sync = () => SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);

interface Item { id: string; sku: string; qty: number; price: number; discount?: number; shipping?: number; shippingDiscount?: number; tax?: number }

async function amazonOrder(orderId: string, items: Item[]) {
  const order = await AmazonOrder.create({
    clientId: CLIENT, amazonOrderId: orderId, orderDate: "2026-12-01T10:00:00Z", amazonSku: items[0].sku,
    productName: `Product ${items[0].sku}`, colour: null, size: null, quantity: items.reduce((sum, item) => sum + item.qty, 0),
    sellingPrice: items[0].price, discount: 0, shippingMethod: "Standard", fulfilmentType: "SellerFlex",
    shipmentSource: { marketplaceId: INDIA, channel: "MFN", status: "Unshipped", easyShip: true }, easyShipStatus: "PendingSchedule",
    deliveryAddress: { addressLine1: "12 MG Road", addressLine2: null, city: "Pune", state: "Maharashtra", postalCode: "411001", country: "IN" } as any,
  });
  await AmazonOrder.update(order.id, { amazonOrderStatus: "Pending" as any });
  for (const item of items) {
    await db.putItem({
      pk: `MARKETPLACE_AMAZON_ORDER_ITEM#${orderId}`, sk: `MARKETPLACE_AMAZON_ORDER_ITEM#${orderId}#${item.id}`,
      entityType: "MarketplaceAmazonOrderItem", amazonOrderId: orderId, orderItemId: item.id, sellerSku: item.sku,
      productName: `Item ${item.sku}`, quantity: item.qty, unitPrice: item.price, promotionDiscount: item.discount ?? 0,
      shippingPrice: item.shipping ?? 0, shippingDiscount: item.shippingDiscount ?? 0, productTax: item.tax ?? 0, shippingTax: 0,
    });
  }
  return order;
}

const stored = new Map<string, { size: number; contentType: string }>();
const deps = {
  renderPdf: async (invoice: any) => Buffer.from(`PDF ${invoice.invoiceNumber}`),
  store: async (key: string, body: Buffer, contentType: string) => { stored.set(key, { size: body.length, contentType }); },
};
const slip = { buffer: Buffer.from("%PDF-1.4 packing slip"), fileName: "packing-slip.pdf", contentType: "application/pdf", size: 21 };
const parcel = { packages: 1, weightGrams: 750, lengthCm: 30, widthCm: 20, heightCm: 10 };

async function warehouse(stock = 10) {
  const location = await Location.create({ clientId: CLIENT, name: "Mumbai" });
  const product = await Product.create({ clientId: CLIENT, name: "Blue shoe", sku: "BLUE", gstRate: 12, hsnCode: "6403" });
  await Movement.create({ clientId: CLIENT, productId: product.id, itemName: product.name, direction: "in", quantity: stock,
    status: "confirmed", destinationLocationId: location.id });
  return { location, product };
}

/** An imported Easy Ship order whose stock is reserved. */
async function reserved(orderId = "ORDER-1", items: Item[] = [{ id: "a", sku: "BLUE", qty: 2, price: 560 }], locationId?: string) {
  const source = await amazonOrder(orderId, items);
  await sync();
  const id = soFor(orderId).id as string;
  const location = locationId ?? all("StockLocation")[0].id;
  const { order } = await Warehouse.approveMarketplaceOrder(id, location, "warehouse@whizunik");
  return { id, source, reservedAt: order.reservedAt! };
}

const completePick = (id: string, reservedAt: string, lines: any[], details: any = parcel) =>
  Warehouse.confirmMarketplaceWork(id, { action: "complete", reservedAt, lines, package: details }, "warehouse@whizunik");

/** Picked and packed, with its invoice generated (the automatic step after packing). */
async function packed(orderId = "ORDER-1", items?: Item[]) {
  const order = await reserved(orderId, items);
  const lines = soFor(orderId).lines.map((line: any, index: number) => ({ lineNo: index + 1, pickedQty: line.orderedQty }));
  await completePick(order.id, order.reservedAt, lines);
  await EasyShip.advanceOrder(order.id, "warehouse@whizunik", deps);
  return order;
}

/** Packed, invoiced and with its packing slip: the Easy Ship dispatch task exists. */
async function readyForPickup(orderId = "ORDER-1", items?: Item[]) {
  const order = await packed(orderId, items);
  await EasyShip.uploadPackingSlip(order.id, slip, "ecommerce@whizunik", deps);
  return order;
}

/** Pickup recorded from Seller Central and confirmed by Dispatch: stock has left. */
async function pickedUp(orderId = "ORDER-1", items?: Item[]) {
  const order = await readyForPickup(orderId, items);
  await EasyShip.recordManualPickup(order.id, { slotStart: "2026-12-02T09:00:00Z", slotEnd: "2026-12-02T12:00:00Z", trackingId: `AWB-${orderId}` }, "ecommerce@whizunik");
  await EasyShip.confirmEasyShipPickup(order.id, {}, "dispatch@whizunik");
  return order;
}

const settings = { ...config.amazon };
beforeEach(async () => {
  fake.table.clear();
  stored.clear();
  Object.assign(config.amazon, { sharedClientId: CLIENT, marketplaceId: INDIA, easyShipSchedulingEnabled: false,
    returnSyncEnabled: false, settlementReadsEnabled: false });
  await Debtor.create({
    name: "Amazon India",
    gstin: "27AAACW0000A1Z5",
    state: "Maharashtra",
    stateCode: "27",
    billingAddress: "Amazon India, Maharashtra",
  } as any);
  await Combined.upsertTemplate({
    clientId: CLIENT,
    companyName: "WhizUnik Legal Name",
    companyAddress: "12 Industrial Area, Maharashtra",
    taxId: "27AAACW0000A1Z5",
    companyState: "Maharashtra",
    companyStateCode: "27",
  }, { userId: CLIENT, email: "finance@whizunik" });
  await Tally.saveConfig(CLIENT, {
    companyName: "WhizUnik Legal Name",
    homeState: "Maharashtra",
    gstin: "27AAACW0000A1Z5",
  });
});
afterEach(() => { Object.assign(config.amazon, settings); vi.restoreAllMocks(); });

describe("§2-§4 order import, Sales Order mapping and reservation", () => {
  it("maps discounts, shipping charges and taxes onto one Sales Order per Amazon Order ID", async () => {
    await warehouse();
    await amazonOrder("ORDER-1", [{ id: "a", sku: "BLUE", qty: 2, price: 500, discount: 100, shipping: 80, shippingDiscount: 30, tax: 96.43 }]);
    await sync();
    await sync();
    expect(all("GoodsSalesOrder")).toHaveLength(1);
    const so = soFor("ORDER-1");
    expect(so).toMatchObject({ soNumber: "SO-AMZ-ORDER-1", status: "warehouse_pending", workflowStatus: "warehouse_pending",
      freight: 50, grandTotal: 950, totalDiscount: 100,
      marketplaceCharges: { promotionDiscount: 100, shippingCharge: 80, shippingDiscount: 30, itemTax: 96.43, shippingTax: 0 } });
    expect(so.lines[0]).toMatchObject({ orderedQty: 2, unitPrice: 500, discountPct: 10, gstRate: 12, lineTotal: 900, hsnCode: "6403" });
    // The Amazon status stays on the Amazon record; the Sales Order has its own workflow status.
    expect(all("MarketplaceAmazonOrder")[0].amazonOrderStatus).toBe("Pending");
    expect(openTasks("marketplace_order")).toMatchObject([{ stage: "warehouse_approval", ownerRole: "warehouse", workflowType: "marketplace" }]);
  });

  it("moves an order without stock to the exception queue and clears it when stock is reserved", async () => {
    const { location, product } = await warehouse(1);
    await amazonOrder("ORDER-1", [{ id: "a", sku: "BLUE", qty: 2, price: 560 }]);
    await sync();
    const id = soFor("ORDER-1").id;
    const short = await Warehouse.approveMarketplaceOrder(id, location.id, "warehouse@whizunik");
    expect(short.shortages).toMatchObject([{ required: 2, available: 1 }]);
    expect(soFor("ORDER-1").workflowStatus).toBe("awaiting_stock");
    expect(all("MarketplaceAmazonException")).toMatchObject([{ errorReason: "StockShortage", currentStatus: "Open", affectedOrder: "ORDER-1" }]);
    expect(openTasks("marketplace_order")).toMatchObject([{ stage: "stock_exception", priority: "high" }]);
    // A second attempt does not add a second exception.
    await Warehouse.approveMarketplaceOrder(id, location.id, "warehouse@whizunik");
    expect(all("MarketplaceAmazonException")).toHaveLength(1);
    await Movement.create({ clientId: CLIENT, productId: product.id, itemName: product.name, direction: "in", quantity: 5,
      status: "confirmed", destinationLocationId: location.id });
    await Warehouse.approveMarketplaceOrder(id, location.id, "warehouse@whizunik");
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "stock_reserved", marketplaceHold: "held" });
    expect(all("MarketplaceAmazonException")[0].currentStatus).toBe("Resolved");
    const stock = await availableStockByProduct(CLIENT, location.id);
    expect([stock.onHand.get(product.id), stock.reserved.get(product.id), stock.available.get(product.id)]).toEqual([6, 2, 4]);
    expect(all("InventoryChannelUpdate")).toMatchObject([{ event: "reserved", availableDelta: -2, sourceId: id, originChannel: "Amazon" }]);
    expect(all("InventoryChannelUpdate")[0].targetChannels).not.toContain("Amazon");
  });
});

describe("§5 combined picking and packing", () => {
  it("is one task: a short or damaged pick becomes an exception, a verified pick records the package", async () => {
    await warehouse();
    const { id, reservedAt } = await reserved();
    await expect(completePick(id, reservedAt, [])).rejects.toThrow(/every line/);
    const short = await completePick(id, reservedAt, [{ lineNo: 1, pickedQty: 1, damagedQty: 1, note: "torn box" }]);
    expect(short.discrepancy).toBe(true);
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "pick_pack_exception", marketplaceHold: "held",
      pickPackDiscrepancy: { recordedBy: "warehouse@whizunik", lines: [{ lineNo: 1, expected: 2, picked: 1, damaged: 1, note: "torn box" }] } });
    expect(all("MarketplaceAmazonException").map((e) => e.errorReason)).toEqual(["PickPackDiscrepancy"]);
    expect(openTasks("marketplace_order")[0].stage).toBe("pick_pack_exception");
    // Package details are part of completing the task.
    await expect(completePick(id, reservedAt, [{ lineNo: 1, pickedQty: 2 }], { packages: 1 })).rejects.toThrow(/weight/);
    const done = await completePick(id, reservedAt, [{ lineNo: 1, pickedQty: 2 }]);
    expect(done).toMatchObject({ changed: true, discrepancy: false });
    expect(done.list.lines.every((line) => line.pickedAt)).toBe(true);
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "packed", pickPackDiscrepancy: null,
      pickPack: { completedBy: "warehouse@whizunik", packages: 1, weightGrams: 750, lengthCm: 30, widthCm: 20, heightCm: 10 } });
    expect(all("MarketplaceAmazonException")[0].currentStatus).toBe("Resolved");
    expect((await completePick(id, reservedAt, [{ lineNo: 1, pickedQty: 2 }])).changed).toBe(false);
    // Picking and packing never moves stock: it is still on hand and reserved.
    expect(all("StockMovement")).toHaveLength(1);
    expect(timeline().some((text) => /discrepancy recorded/.test(text))).toBe(true);
    expect(timeline().some((text) => /Picked and packed/.test(text))).toBe(true);
  });
});

describe("§7 WhizUnik invoices (IN- series)", () => {
  it("numbers IN-1, IN-2, … once per order, also under concurrent requests, and never reuses a number", async () => {
    await warehouse(20);
    const first = await reserved("ORDER-1");
    const second = await reserved("ORDER-2");
    const third = await reserved("ORDER-3");
    for (const order of [first, second, third]) await completePick(order.id, order.reservedAt, [{ lineNo: 1, pickedQty: 2 }]);
    const generate = (id: string) => Invoices.generateMarketplaceInvoice(id, "system", deps);
    const invoices = await Promise.all([generate(first.id), generate(second.id), generate(first.id), generate(second.id)]);
    expect(new Set(invoices.map((inv) => inv.invoiceNumber))).toEqual(new Set(["IN-1", "IN-2"]));
    expect(invoices[0].id).toBe(invoices[2].id);
    expect(all("Invoice")).toHaveLength(2);
    const invoice = all("Invoice").find((inv) => inv.marketplace.orderId === "ORDER-1");
    const party = all("Debtor");
    expect(party).toMatchObject([{ name: "Amazon India" }]);
    expect(invoice).toMatchObject({ debtorId: party[0].id, status: "draft", poNumber: "ORDER-1", goodsSalesOrderId: first.id,
      grandTotal: 1120, subtotalGoods: 1000, gstTotal: 120, placeOfSupply: "Maharashtra", consigneeState: "Maharashtra", consigneeStateCode: "27",
      marketplace: { channel: "Amazon", orderId: "ORDER-1", verification: "pending", tally: "not_ready" } });
    expect(invoice.lines[0]).toMatchObject({ quantity: 2, unitPrice: 560, gstRate: 12, hsnCode: "6403", lineTotal: 1120 });
    expect(invoice.marketplace.pdfKey).toMatch(new RegExp(`^marketplace/${CLIENT}/invoices/${invoice.invoiceNumber}-`));
    expect(stored.get(invoice.marketplace.pdfKey)?.contentType).toBe("application/pdf");
    expect(soFor("ORDER-1").marketplaceInvoice).toMatchObject({ id: invoice.id, number: invoice.invoiceNumber, status: "generated" });
    // Cancelling an invoice that Finance never finalized keeps its number used.
    const cancelledNumber = soFor("ORDER-2").marketplaceInvoice.number;
    await AmazonOrder.update(second.source.id, { amazonOrderStatus: "Cancelled" as any });
    await sync();
    expect(all("Invoice").find((inv) => inv.invoiceNumber === cancelledNumber)).toMatchObject({ status: "cancelled", marketplace: { verification: "cancelled" } });
    expect((await generate(third.id)).invoiceNumber).toBe("IN-3");
    expect(all("MarketplaceInvoiceNumber").map((n) => n.sk).sort()).toEqual(["IN-1", "IN-2", "IN-3"]);
  });

  it("prints the seller's PAN and GSTIN, the taxable value, GST by place of supply and the shipping charge", async () => {
    await warehouse();
    await packed("ORDER-1", [{ id: "a", sku: "BLUE", qty: 2, price: 560, discount: 112, shipping: 40 }]);
    const invoice = all("Invoice")[0];
    expect(invoice).toMatchObject({ grandTotal: 1048, subtotalGoods: 900, gstTotal: 108, freight: 40, totalDiscount: 112 });
    const seller = { name: "Adventra Sports Pvt Ltd", address: "Noida", gstin: "09AAACW0000A1Z5", stateName: "Uttar Pradesh", stateCode: "09", email: "" };
    const print = invoiceToTallyData(invoice, { debtor: all("Debtor")[0], seller });
    expect(print.seller).toMatchObject({ gstin: "09AAACW0000A1Z5", pan: "AAACW0000A" });
    expect(print).toMatchObject({ number: "IN-1", subtotal: 900, grandTotal: 1048, roundOff: 0 });
    // Net of the promotion: 2 x 504 including GST = 2 x 450 taxable.
    expect(print.lines).toMatchObject([{ hsn: "6403", quantity: 2, rateInclTax: 504, rate: 450, amount: 900 }]);
    expect(print.taxRows.map((row) => [row.label, row.amount])).toEqual([["IGST OUTPUT TAX @12%", 108]]);
    expect(print.freight).toBe(40);
    // Delivered inside the seller's own state: CGST + SGST.
    const local = invoiceToTallyData(invoice, { debtor: all("Debtor")[0], seller: { ...seller, gstin: "27AAACW0000A1Z5", stateName: "Maharashtra", stateCode: "27" } });
    expect(local.taxRows.map((row) => [row.label, row.amount])).toEqual([["CGST OUTPUT TAX @6%", 54], ["SGST OUTPUT TAX @6%", 54]]);
    expect(local.freight).toBe(40);
    expect(panFromGstin("not-a-gstin")).toBe("");
  });

  it("is blocked until the place of supply is known", async () => {
    await warehouse();
    const { id, reservedAt } = await reserved();
    await db.updateItem(`GOODS_SO#${id}`, `GOODS_SO#${id}`, { state: null });
    await completePick(id, reservedAt, [{ lineNo: 1, pickedQty: 2 }]);
    await EasyShip.advanceOrder(id, "system", deps);
    expect(all("Invoice")).toHaveLength(0);
    expect(soFor("ORDER-1").marketplaceInvoiceError).toMatch(/delivery state is missing/);
    // Amazon sometimes sends the state as an abbreviation.
    await db.updateItem(`GOODS_SO#${id}`, `GOODS_SO#${id}`, { state: "MH" });
    await EasyShip.advanceOrder(id, "system", deps);
    expect(all("Invoice")).toMatchObject([{ invoiceNumber: "IN-1", placeOfSupply: "Maharashtra", consigneeStateCode: "27" }]);
  });

  it("is blocked, with a Finance task, until the product master has a GST rate and HSN code", async () => {
    const { product } = await warehouse();
    await Product.update(product.id, { hsnCode: null, gstRate: null } as any);
    const { id, reservedAt } = await reserved();
    await completePick(id, reservedAt, [{ lineNo: 1, pickedQty: 2 }]);
    await EasyShip.advanceOrder(id, "system", deps);
    expect(all("Invoice")).toHaveLength(0);
    expect(soFor("ORDER-1").marketplaceInvoiceError).toMatch(/GST rate missing.*HSN code missing/);
    expect(openTasks("marketplace_invoice")).toMatchObject([{ stage: "invoice_blocked", ownerRole: "treasury" }]);
    await Product.update(product.id, { hsnCode: "6403", gstRate: 12 } as any);
    await EasyShip.advanceOrder(id, "system", deps);
    expect(soFor("ORDER-1")).toMatchObject({ marketplaceInvoiceError: null, marketplaceInvoice: { number: "IN-1" } });
    expect(openTasks("marketplace_invoice")).toMatchObject([{ stage: "finalize_invoice", ownerRole: "treasury" }]);
  });

  it("goes to Tally only after Finance verifies and finalizes it", async () => {
    await warehouse();
    const { id } = await packed();
    const invoiceId = soFor("ORDER-1").marketplaceInvoice.id;
    expect((await listSelectable(CLIENT, "sales")).map((row) => row.docNumber)).toEqual([]);
    const finalized = await Invoices.finalizeMarketplaceInvoice(invoiceId, "finance@whizunik");
    expect(finalized).toMatchObject({ status: "pending", marketplace: { verification: "finalized", finalizedBy: "finance@whizunik", tally: "ready" } });
    expect(soFor("ORDER-1").marketplaceInvoice.status).toBe("finalized");
    expect((await listSelectable(CLIENT, "sales")).map((row) => [row.docNumber, row.party])).toEqual([["IN-1", "Amazon India"]]);
    expect(openTasks("marketplace_invoice")).toHaveLength(0);
    expect((await Invoices.finalizeMarketplaceInvoice(invoiceId, "someone-else")).marketplace.finalizedBy).toBe("finance@whizunik");
    expect((await Invoices.listMarketplaceInvoices(CLIENT))[0]).toMatchObject({ invoiceNumber: "IN-1", amazonOrderId: "ORDER-1", soNumber: "SO-AMZ-ORDER-1", hasPdf: true });
    expect(id).toBe(finalized.marketplace.salesOrderId);
  });
});

describe("§6 packing slip and §9 Easy Ship dispatch task", () => {
  it("stores the slip privately with time, employee and verification status, and needs slip + invoice + packing for the dispatch task", async () => {
    await warehouse();
    const { id, reservedAt } = await reserved();
    await expect(EasyShip.uploadPackingSlip(id, { ...slip, contentType: "text/html" }, "ecommerce@whizunik", deps)).rejects.toThrow(/PDF, PNG or JPEG/);
    // Uploaded before packing: recorded, but no dispatch task yet.
    await EasyShip.uploadPackingSlip(id, slip, "ecommerce@whizunik", deps);
    let so = soFor("ORDER-1");
    expect(so.packingSlip).toMatchObject({ fileName: "packing-slip.pdf", uploadedBy: "ecommerce@whizunik", verification: "pending", verifiedBy: null });
    expect(so.packingSlip.key).toMatch(new RegExp(`^marketplace/${CLIENT}/packing-slips/${id}/`));
    expect(Date.parse(so.packingSlip.uploadedAt)).toBeGreaterThan(0);
    expect(stored.has(so.packingSlip.key)).toBe(true);
    expect(so.easyShip ?? null).toBeNull();
    await completePick(id, reservedAt, [{ lineNo: 1, pickedQty: 2 }]);
    await EasyShip.advanceOrder(id, "warehouse@whizunik", deps);
    so = soFor("ORDER-1");
    expect(so).toMatchObject({ workflowStatus: "ready_for_pickup", marketplaceInvoice: { number: "IN-1" },
      easyShip: { status: "ready_for_pickup", scheduling: "manual_required" } });
    // API scheduling is off: the task goes to the Ecommerce employee for Seller Central.
    expect(openTasks("marketplace_dispatch")).toMatchObject([{ stage: "schedule_pickup_manual", ownerRole: "ecommerce" }]);
    expect(openTasks("marketplace_packing_slip")).toMatchObject([{ stage: "verify_packing_slip", ownerRole: "warehouse" }]);
    await EasyShip.verifyPackingSlip(id, "verified", "matches the parcel", "warehouse@whizunik", deps);
    expect(soFor("ORDER-1").packingSlip).toMatchObject({ verification: "verified", verifiedBy: "warehouse@whizunik" });
    expect(openTasks("marketplace_packing_slip")).toHaveLength(0);
  });

  it("does not create the dispatch task without the packing slip, and a rejected slip blocks the pickup", async () => {
    await warehouse();
    const { id } = await packed();
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "packed", marketplaceInvoice: { number: "IN-1" } });
    expect(soFor("ORDER-1").easyShip ?? null).toBeNull();
    expect(openTasks("marketplace_packing_slip")).toMatchObject([{ stage: "upload_packing_slip", ownerRole: "ecommerce" }]);
    await EasyShip.uploadPackingSlip(id, slip, "ecommerce@whizunik", deps);
    await EasyShip.recordManualPickup(id, { slotStart: "2026-12-02T09:00:00Z", trackingId: "AWB1" }, "ecommerce@whizunik");
    await EasyShip.verifyPackingSlip(id, "rejected", "wrong order", "warehouse@whizunik", deps);
    await expect(EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik")).rejects.toThrow(/packing slip was rejected/);
    expect(openTasks("marketplace_packing_slip")).toMatchObject([{ stage: "upload_packing_slip" }]);
  });

  it("schedules the pickup through the Amazon API when it is enabled, and falls back to Ecommerce when it fails", async () => {
    await warehouse();
    const { id } = await readyForPickup();
    expect(soFor("ORDER-1").easyShip.scheduling).toBe("manual_required");
    Object.assign(config.amazon, { easyShipSchedulingEnabled: true });
    const failing = { listSlots: vi.fn(async () => { throw new Error("Access to requested resource is denied"); }), createPackage: vi.fn() };
    await EasyShip.scheduleEasyShipPickup(id, "dispatch@whizunik", failing as any);
    expect(soFor("ORDER-1").easyShip).toMatchObject({ status: "ready_for_pickup", scheduling: "manual_required", apiError: "Access to requested resource is denied" });
    expect(failing.createPackage).not.toHaveBeenCalled();
    expect(all("MarketplaceAmazonException").map((e) => [e.errorReason, e.currentStatus])).toEqual([["PickupSchedulingFailure", "Open"]]);
    const api = {
      listSlots: vi.fn(async () => ({ amazonOrderId: "ORDER-1", timeSlots: [
        { slotId: "late", startTime: "2026-12-03T09:00:00Z", endTime: "2026-12-03T12:00:00Z", handoverMethod: "Pickup" },
        { slotId: "early", startTime: "2026-12-02T09:00:00Z", endTime: "2026-12-02T12:00:00Z", handoverMethod: "Pickup" }] })),
      createPackage: vi.fn(async () => ({ scheduledPackageId: { amazonOrderId: "ORDER-1", packageId: "PKG-1" }, packageStatus: "ReadyForPickup",
        trackingDetails: { trackingId: "AWB-API-1" } })),
    };
    await EasyShip.scheduleEasyShipPickup(id, "dispatch@whizunik", api as any);
    expect(api.listSlots).toHaveBeenCalledWith({ amazonOrderId: "ORDER-1", marketplaceId: INDIA, weightGrams: 750, lengthCm: 30, widthCm: 20, heightCm: 10 }, CLIENT);
    expect((api.createPackage.mock.calls as unknown[][])[0][0]).toMatchObject({ amazonOrderId: "ORDER-1", slot: { slotId: "early" } });
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "pickup_scheduled",
      easyShip: { status: "pickup_scheduled", scheduling: "api", slotId: "early", scheduledPackageId: "PKG-1", trackingId: "AWB-API-1", scheduledBy: "dispatch@whizunik" } });
    expect(all("MarketplaceAmazonException")[0].currentStatus).toBe("Resolved");
    expect(openTasks("marketplace_dispatch")).toMatchObject([{ stage: "confirm_pickup", ownerRole: "dispatch" }]);
    // Already scheduled: a repeat does not call Amazon again.
    await EasyShip.scheduleEasyShipPickup(id, "dispatch@whizunik", api as any);
    expect(api.createPackage).toHaveBeenCalledTimes(1);
  });
});

describe("§9-§10 pickup confirmation and shipment tracking", () => {
  it("records the manual schedule, deducts stock once at pickup and follows Amazon to delivery without settling", async () => {
    const { location, product } = await warehouse();
    const { id, source } = await readyForPickup();
    await expect(EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik")).rejects.toThrow(/Schedule the Easy Ship pickup/);
    await expect(EasyShip.recordManualPickup(id, { slotStart: "soon", trackingId: "AWB1" }, "ecommerce@whizunik")).rejects.toThrow(/valid pickup date/);
    await EasyShip.recordManualPickup(id, { slotStart: "2026-12-02T09:00:00Z", slotEnd: "2026-12-02T12:00:00Z", trackingId: "AWB1" }, "ecommerce@whizunik");
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "pickup_scheduled",
      easyShip: { scheduling: "manual", trackingId: "AWB1", scheduledBy: "ecommerce@whizunik", slotStart: "2026-12-02T09:00:00.000Z" } });
    // A courier dispatch with shipment confirmation is the wrong path for an Easy Ship order.
    const hold = all("MarketplaceWarehouseHold")[0];
    await expect(Warehouse.requestMarketplaceDispatch(id, { reservedAt: hold.reservedAt, packedAt: hold.packedAt, courier: "Blue Dart", awb: "X1" }, "ops"))
      .rejects.toThrow(/Easy Ship/);
    const [first, second] = await Promise.all([EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik"), EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik")]);
    expect(first.dispatch).toEqual(second.dispatch);
    expect(all("GoodsDispatch")).toMatchObject([{ dispatchNumber: "DSP-AMZ-ORDER-1", trackingNumber: "AWB1", transporterName: "Amazon Easy Ship",
      shippingStatus: "dispatched", stockDebited: true, easyShip: true }]);
    expect(all("StockMovement").filter((m) => m.direction === "out")).toMatchObject([{ quantity: 2, reason: "Dispatch", salesOrderId: id, linkedDocumentNumber: "DSP-AMZ-ORDER-1" }]);
    expect((await availableStockByProduct(CLIENT, location.id)).onHand.get(product.id)).toBe(8);
    // Amazon's own carrier tracks the parcel: no shipment confirmation is queued for Amazon.
    expect(all("AmazonShipmentConfirmationJob")).toHaveLength(0);
    expect(soFor("ORDER-1")).toMatchObject({ status: "fully_dispatched", workflowStatus: "picked_up", marketplaceHold: "consumed",
      easyShip: { status: "picked_up", pickupConfirmedBy: "dispatch@whizunik" } });
    for (const [amazon, expected] of [["AtOriginFC", "in_transit"], ["PickedUp", "in_transit"], ["OutForDelivery", "out_for_delivery"], ["Delivered", "delivered"]]) {
      await AmazonOrder.update(source.id, { easyShipStatus: amazon, amazonOrderStatus: "Shipped" as any });
      await sync();
      expect(soFor("ORDER-1").workflowStatus).toBe(expected);
    }
    const so = soFor("ORDER-1");
    expect(so.easyShip.events.map((event: any) => event.status)).toEqual(
      ["ready_for_pickup", "pickup_scheduled", "picked_up", "in_transit", "out_for_delivery", "delivered"]);
    for (const label of ["Easy Ship dispatch task created", "pickup recorded", "pickup confirmed", "In transit", "Out for delivery", "Delivered"]) {
      expect(timeline().some((text) => text.toLowerCase().includes(label.toLowerCase()))).toBe(true);
    }
    expect(all("GoodsDispatch")[0]).toMatchObject({ status: "delivered", shippingStatus: "delivered" });
    expect(so.marketplaceDelivery).toMatchObject({ orderId: "ORDER-1", trackingNumber: "AWB1", marketplaceId: INDIA });
    // Delivered is not settled: the order stays open for Finance.
    expect(so.marketplaceSettlement ?? null).toBeNull();
    expect(so.workflowStatus).toBe("delivered");
    expect(all("InventoryChannelUpdate").map((u) => u.event).sort()).toEqual(["dispatched", "reserved"]);
  });

  it("never deducts stock because Amazon reports a pickup: Dispatch is asked to confirm", async () => {
    const { location, product } = await warehouse();
    const { id, source } = await readyForPickup();
    await AmazonOrder.update(source.id, { easyShipStatus: "PickedUp", amazonOrderStatus: "Shipped" as any });
    await sync();
    let so = soFor("ORDER-1");
    expect(so).toMatchObject({ status: "warehouse_approved", workflowStatus: "picked_up", marketplaceHold: "held",
      easyShip: { status: "picked_up", scheduling: "manual_required", pickupConfirmedAt: null } });
    expect(all("GoodsDispatch")).toHaveLength(0);
    expect((await availableStockByProduct(CLIENT, location.id)).onHand.get(product.id)).toBe(10);
    expect(openTasks("marketplace_dispatch")).toMatchObject([{ stage: "confirm_pickup", ownerRole: "dispatch", priority: "urgent" }]);
    await expect(EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik")).rejects.toThrow(/tracking ID/);
    await EasyShip.confirmEasyShipPickup(id, { trackingId: "AWB9" }, "dispatch@whizunik");
    so = soFor("ORDER-1");
    expect(so).toMatchObject({ workflowStatus: "picked_up", marketplaceHold: "consumed", marketplaceDispatch: { awb: "AWB9" } });
    expect((await availableStockByProduct(CLIENT, location.id)).onHand.get(product.id)).toBe(8);
  });

  it("raises delivery exceptions, reschedules a cancelled label and starts a return when the parcel comes back", async () => {
    await warehouse();
    const { id } = await readyForPickup();
    await EasyShip.recordManualPickup(id, { slotStart: "2026-12-02T09:00:00Z", trackingId: "AWB1" }, "ecommerce@whizunik");
    await EasyShip.applyEasyShipStatus(id, "LabelCanceled", CLIENT);
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "ready_for_pickup", easyShip: { scheduling: "manual_required", trackingId: null } });
    await EasyShip.recordManualPickup(id, { slotStart: "2026-12-03T09:00:00Z", trackingId: "AWB2" }, "ecommerce@whizunik");
    await EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik");
    await EasyShip.applyEasyShipStatus(id, "Undeliverable", CLIENT);
    expect(soFor("ORDER-1").workflowStatus).toBe("delivery_exception");
    expect(all("MarketplaceAmazonException").find((e) => e.errorReason === "DeliveryException")).toMatchObject({ currentStatus: "Open" });
    expect(openTasks("marketplace_dispatch")).toMatchObject([{ stage: "delivery_exception", ownerRole: "ecommerce" }]);
    // The undelivered parcel is on its way back: a Return Request with its warehouse task exists.
    expect(all("MarketplaceReturnRequest")).toMatchObject([{ source: "easy_ship_rto", status: "RETURN_IN_TRANSIT", trackingId: "AWB2" }]);
    await EasyShip.applyEasyShipStatus(id, "ReturnedToSeller", CLIENT);
    expect(all("MarketplaceReturnRequest")).toHaveLength(1);
    // Stock is not credited by the status alone.
    expect(all("StockMovement").filter((m) => m.direction === "in")).toHaveLength(1);
  });
});

describe("§11 return workflow", () => {
  const report = (rows: string[][]) => [["Order ID", "Return request date", "Return request status", "Amazon RMA ID", "Return carrier",
    "Tracking ID", "Merchant SKU", "Return quantity", "Return reason"], ...rows].map((row) => row.join("\t")).join("\n");
  const twoLines: Item[] = [{ id: "a", sku: "BLUE", qty: 3, price: 560 }, { id: "b", sku: "BLUE", qty: 2, price: 560 }];

  it("creates one Return Request per Amazon return with its warehouse task, then credits stock and raises the Credit Note only after inspection", async () => {
    const { location, product } = await warehouse();
    const { id } = await pickedUp("ORDER-1", twoLines);
    await Invoices.finalizeMarketplaceInvoice(soFor("ORDER-1").marketplaceInvoice.id, "finance@whizunik");
    Object.assign(config.amazon, { returnSyncEnabled: true });
    const read = async () => report([["ORDER-1", "2026-12-08", "Approved", "RMA-1", "ATS", "", "BLUE", "4", "Defective"]]);
    expect(await Returns.syncAmazonReturns(CLIENT, read)).toMatchObject({ enabled: true, seen: 1, created: 1 });
    expect(await Returns.syncAmazonReturns(CLIENT, read)).toMatchObject({ created: 0, refreshed: 1 });
    expect(all("MarketplaceReturnRequest")).toHaveLength(1);
    let ret = all("MarketplaceReturnRequest")[0];
    expect(ret).toMatchObject({ returnNumber: "RET-ORDER-1-1", amazonReturnId: "RMA-1", amazonOrderId: "ORDER-1", salesOrderId: id,
      invoiceNumber: "IN-1", status: "WAREHOUSE_TASK_CREATED", reason: "Defective", locationId: location.id });
    expect(ret.lines.map((line: any) => [line.lineNo, line.quantity])).toEqual([[1, 3], [2, 1]]);
    expect(openTasks("marketplace_return")).toMatchObject([{ stage: "receive_return", ownerRole: "warehouse", docId: ret.id }]);
    // Tracking arrives later from Amazon.
    await Returns.syncAmazonReturns(CLIENT, async () => report([["ORDER-1", "2026-12-08", "Approved", "RMA-1", "ATS", "RT-77", "BLUE", "4", "Defective"]]));
    expect(all("MarketplaceReturnRequest")[0]).toMatchObject({ status: "RETURN_IN_TRANSIT", trackingId: "RT-77", carrier: "ATS" });
    // Nothing is credited before the goods are received and inspected.
    await expect(Returns.inspectReturn(ret.id, { lines: [] }, "warehouse@whizunik")).rejects.toThrow(/reached the warehouse/);
    expect(all("CreditDebitNote")).toHaveLength(0);
    await Returns.receiveReturn(ret.id, {}, "warehouse@whizunik");
    expect(all("MarketplaceReturnRequest")[0]).toMatchObject({ status: "INSPECTION_PENDING", receivedBy: "warehouse@whizunik" });
    expect(openTasks("marketplace_return")).toMatchObject([{ stage: "inspect_return" }]);
    expect((await availableStockByProduct(CLIENT, location.id)).onHand.get(product.id)).toBe(5);
    await expect(Returns.inspectReturn(ret.id, { lines: [{ lineNo: 1, acceptedQty: 3, damagedQty: 1, rejectedQty: 0 }, { lineNo: 2, acceptedQty: 1, damagedQty: 0, rejectedQty: 0 }] },
      "warehouse@whizunik")).rejects.toThrow(/must equal the returned quantity/);
    const inspection = { lines: [{ lineNo: 1, acceptedQty: 2, damagedQty: 1, rejectedQty: 0, condition: "1 torn" }, { lineNo: 2, acceptedQty: 0, damagedQty: 0, rejectedQty: 1 }] };
    const [one, two] = await Promise.all([Returns.inspectReturn(ret.id, inspection, "warehouse@whizunik"), Returns.inspectReturn(ret.id, inspection, "warehouse@whizunik")]);
    expect([one.changed, two.changed].filter(Boolean)).toHaveLength(1);
    ret = all("MarketplaceReturnRequest")[0];
    expect(ret).toMatchObject({ status: "CREDIT_NOTE_GENERATED", inspectedBy: "warehouse@whizunik", creditNoteNumber: "CN-IN-1-1", creditNoteAmount: 1120 });
    expect(ret.history.map((step: any) => step.status)).toEqual(["RETURN_INITIATED", "WAREHOUSE_TASK_CREATED", "RETURN_IN_TRANSIT",
      "RECEIVED_AT_WAREHOUSE", "INSPECTION_PENDING", "ACCEPTED", "CREDIT_NOTE_GENERATED"]);
    // Accepted units return to the warehouse they shipped from, the damaged unit to quarantine, the rejected unit nowhere.
    const quarantine = all("StockLocation").find((l) => /Quarantine/.test(l.name));
    const returnsIn = all("StockMovement").filter((m) => m.linkedDocumentNumber === "RET-ORDER-1-1");
    expect(returnsIn.map((m) => [m.destinationLocationId, m.quantity]).sort()).toEqual([[location.id, 2], [quarantine.id, 1]].sort());
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(7);
    // One Credit Note, for the accepted quantity only, against the original invoice and Sales Order.
    const notes = all("CreditDebitNote");
    expect(notes).toMatchObject([{ kind: "credit", noteNumber: "CN-IN-1-1", amount: 1120, status: "pending", counterparty: "Amazon India",
      invoiceId: soFor("ORDER-1").marketplaceInvoice.id, taxAmount: 120, subtotal: 1000,
      marketplaceLinks: { amazonOrderId: "ORDER-1", salesOrderId: id, invoiceNumber: "IN-1", returnNumber: "RET-ORDER-1-1" } }]);
    expect(openTasks("marketplace_credit_note")).toMatchObject([{ stage: "review_credit_note", ownerRole: "checker" }]);
    expect((await listSelectable(CLIENT, "credit-notes")).map((row) => row.docNumber)).toEqual([]);
    const reviewed = await Returns.reviewCreditNote(notes[0].id, "finance@whizunik", { userId: "checker", email: "finance@whizunik", roles: ["checker"] });
    expect(reviewed.request).toMatchObject({ status: "COMPLETED" });
    expect((await listSelectable(CLIENT, "credit-notes")).map((row) => row.docNumber)).toEqual(["CN-IN-1-1"]);
    expect(openTasks("marketplace_credit_note")).toHaveLength(0);
    expect(timeline().filter((text) => /RET-ORDER-1-1/.test(text)).length).toBeGreaterThanOrEqual(4);
    const summary = await sharedInventorySummary(CLIENT);
    expect(summary.products).toMatchObject([{ sku: "BLUE", available: 7, reserved: 0, damaged: 1, returned: 2 }]);
    expect(summary.channelQueue.map((update) => update.event).sort()).toEqual(["damaged", "dispatched", "reserved", "returned"]);
  });

  it("supports partial and repeated returns but never credits more than was dispatched, and a rejected return credits nothing", async () => {
    const { location, product } = await warehouse();
    await pickedUp("ORDER-1", [{ id: "a", sku: "BLUE", qty: 3, price: 560 }]);
    const open = (rma: string, quantity: number) => Returns.openReturnRequest({ clientId: CLIENT, amazonOrderId: "ORDER-1", sourceKey: rma,
      source: "amazon_return_report", amazonReturnId: rma, items: [{ sellerSku: "BLUE", quantity }] });
    const first = (await open("RMA-1", 1)).request!;
    const second = (await open("RMA-2", 2)).request!;
    const third = (await open("RMA-3", 1)).request!;
    expect([first.returnNumber, second.returnNumber, third.returnNumber]).toEqual(["RET-ORDER-1-1", "RET-ORDER-1-2", "RET-ORDER-1-3"]);
    const inspect = async (id: string, accepted: number, rejected = 0) => {
      await Returns.receiveReturn(id, {}, "warehouse@whizunik");
      return Returns.inspectReturn(id, { lines: [{ lineNo: 1, acceptedQty: accepted, damagedQty: 0, rejectedQty: rejected }] }, "warehouse@whizunik");
    };
    expect((await inspect(first.id, 1)).request.creditNoteNumber).toBe("CN-IN-1-1");
    expect((await inspect(second.id, 2)).request.creditNoteNumber).toBe("CN-IN-1-2");
    // All three dispatched units are back: a further return cannot credit stock again.
    await expect(inspect(third.id, 1)).rejects.toThrow(/have not already been returned/);
    expect(all("CreditDebitNote").map((note) => note.amount).sort()).toEqual([1120, 560].sort());
    expect((await availableStockByProduct(CLIENT, location.id)).onHand.get(product.id)).toBe(10);
    // The same return inspected as rejected: no stock, no Credit Note, closed.
    const rejected = await Returns.inspectReturn(third.id, { lines: [{ lineNo: 1, acceptedQty: 0, damagedQty: 0, rejectedQty: 1 }] }, "warehouse@whizunik");
    expect(rejected.request).toMatchObject({ status: "COMPLETED", creditNoteId: null });
    expect(rejected.request.history.map((step) => step.status).slice(-2)).toEqual(["REJECTED", "COMPLETED"]);
    expect(all("CreditDebitNote")).toHaveLength(2);
    expect(all("StockMovement").filter((m) => m.dispatchType === "customer_return")).toHaveLength(2);
  });

  it("does not create a Return Request for an order that never left through WhizUnik", async () => {
    await warehouse();
    await reserved();
    const result = await Returns.openReturnRequest({ clientId: CLIENT, amazonOrderId: "ORDER-1", sourceKey: "RMA-9", source: "amazon_return_report" });
    expect(result).toMatchObject({ request: null, created: false });
    expect(all("MarketplaceAmazonException").map((e) => e.errorReason)).toContain("ReturnException");
  });
});

describe("Returns tab: generate credit note", () => {
  const ref = (orderId: string) => ReturnCredit.parseReturnRef({ channel: "Amazon", orderId });
  const staff = "ops@whizunik";
  const checker = { userId: "checker", email: "checker@whizunik", roles: ["checker"] };
  /** An order that had already shipped on Amazon when it was first copied into WhizUnik. */
  async function shippedOutside(orderId: string, items: Item[]) {
    const order = await amazonOrder(orderId, items);
    await AmazonOrder.update(order.id, { amazonOrderStatus: "Shipped" as any });
    await sync();
  }

  it("order dispatched here: good units to stock, damaged to quarantine, both credited on the invoice", async () => {
    const { location, product } = await warehouse();
    await pickedUp("ORDER-1", [{ id: "a", sku: "BLUE", qty: 3, price: 560 }]);
    const preview = await ReturnCredit.previewReturnCredit(ref("ORDER-1"));
    expect(preview).toMatchObject({ movesStock: true, blocked: null, invoiceNumber: "IN-1", lines: [{ lineNo: 1, maxQty: 3, unitPrice: 560 }] });
    const entry = { reason: "Too small", lines: [{ lineNo: 1, goodQty: 1, damagedQty: 1 }] };
    expect(await ReturnCredit.generateReturnCreditNote(ref("ORDER-1"), entry, staff)).toEqual({ noteNumber: "CN-IN-1-1", amount: 1120, movedStock: true });
    expect((await availableStockByProduct(CLIENT, location.id)).onHand.get(product.id)).toBe(8);
    const quarantine = all("StockLocation").find((l) => /Quarantine/.test(l.name));
    expect(all("StockMovement").filter((m) => m.dispatchType === "customer_return").map((m) => [m.destinationLocationId, m.quantity]).sort())
      .toEqual([[location.id, 1], [quarantine.id, 1]].sort());
    // The third unit can still come back later, and no more than that.
    await expect(ReturnCredit.generateReturnCreditNote(ref("ORDER-1"), { lines: [{ lineNo: 1, goodQty: 2, damagedQty: 0 }] }, staff)).rejects.toThrow(/at most 1/);
    // Only damaged units still get a credit note, and no sellable stock.
    expect(await ReturnCredit.generateReturnCreditNote(ref("ORDER-1"), { lines: [{ lineNo: 1, goodQty: 0, damagedQty: 1 }] }, staff))
      .toMatchObject({ noteNumber: "CN-IN-1-2", amount: 560 });
    expect((await availableStockByProduct(CLIENT, location.id)).onHand.get(product.id)).toBe(8);
    expect((await ReturnCredit.previewReturnCredit(ref("ORDER-1"))).blocked).toMatch(/already/);
  });

  it("completes the Return Request that already exists instead of opening a second one", async () => {
    await warehouse();
    await pickedUp("ORDER-1", [{ id: "a", sku: "BLUE", qty: 3, price: 560 }]);
    await Returns.openReturnRequest({ clientId: CLIENT, amazonOrderId: "ORDER-1", sourceKey: "RMA-1", source: "amazon_return_report", items: [{ sellerSku: "BLUE", quantity: 2 }] });
    expect(await ReturnCredit.previewReturnCredit(ref("ORDER-1"))).toMatchObject({ warning: null, lines: [{ maxQty: 2 }] });
    await ReturnCredit.generateReturnCreditNote(ref("ORDER-1"), { lines: [{ lineNo: 1, goodQty: 1, damagedQty: 0 }] }, staff);
    expect(all("MarketplaceReturnRequest")).toMatchObject([{ status: "CREDIT_NOTE_GENERATED", creditNoteAmount: 560, lines: [{ acceptedQty: 1, rejectedQty: 1 }] }]);
  });

  it("order shipped outside WhizUnik: a credit note with GST and no stock movement", async () => {
    await warehouse();
    await shippedOutside("OLD-1", [{ id: "a", sku: "BLUE", qty: 2, price: 2202.54, tax: 792.91 }]);
    const movements = all("StockMovement").length;
    const preview = await ReturnCredit.previewReturnCredit(ref("OLD-1"));
    expect(preview).toMatchObject({ movesStock: false, blocked: null, warning: expect.stringMatching(/not confirmed/), lines: [{ maxQty: 2, unitPrice: 2599, gstRate: 18 }] });
    const results = await Promise.allSettled([1, 2, 3].map(() => ReturnCredit.generateReturnCreditNote(ref("OLD-1"), { lines: [{ lineNo: 1, goodQty: 0, damagedQty: 1 }] }, staff)));
    // Two units were sold: however often it is clicked, two are credited at most.
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(all("CreditDebitNote").map((n) => [n.noteNumber, n.amount, n.subtotal, n.taxAmount, n.status, n.counterparty]).sort())
      .toEqual([["CNR-1", 2599, 2202.54, 396.46, "pending", "Amazon India"], ["CNR-2", 2599, 2202.54, 396.46, "pending", "Amazon India"]]);
    expect(all("StockMovement")).toHaveLength(movements);
    expect(all("MarketplaceReturnRequest")).toHaveLength(0);
  });

  it("needs another person's approval; a rejected note frees its units", async () => {
    await warehouse();
    // Not in the catalogue and Amazon sent no tax, so the GST rate is not known and must be chosen.
    await shippedOutside("OLD-1", [{ id: "a", sku: "UNMAPPED", qty: 1, price: 560 }]);
    const entry = { lines: [{ lineNo: 1, goodQty: 1, damagedQty: 0 }] };
    await expect(ReturnCredit.generateReturnCreditNote(ref("OLD-1"), entry, staff)).rejects.toThrow(/Choose the GST rate/);
    const withRate = { lines: [{ ...entry.lines[0], gstRate: 12 }] };
    await ReturnCredit.generateReturnCreditNote(ref("OLD-1"), withRate, staff);
    const note = all("CreditDebitNote")[0];
    expect(note).toMatchObject({ amount: 560, subtotal: 500, taxAmount: 60 });
    await expect(Returns.reviewCreditNote(note.id, staff, { userId: "u", email: staff, roles: ["checker"] })).rejects.toThrow(/cannot approve/);
    await ReturnCredit.rejectStandaloneNote(note, checker, "Wrong order");
    expect(openTasks("marketplace_credit_note")).toHaveLength(0);
    expect(await ReturnCredit.generateReturnCreditNote(ref("OLD-1"), withRate, staff)).toMatchObject({ noteNumber: "CNR-2" });
    const second = all("CreditDebitNote").find((n) => n.noteNumber === "CNR-2");
    expect((await Returns.reviewCreditNote(second.id, "checker@whizunik", checker)).note.status).toBe("approved");
  });

  it("refuses orders that did not ship, and orders WhizUnik does not know", async () => {
    await warehouse();
    await amazonOrder("NEW-1", [{ id: "a", sku: "BLUE", qty: 1, price: 560 }]);
    await sync();
    const entry = { lines: [{ lineNo: 1, goodQty: 1, damagedQty: 0 }] };
    await expect(ReturnCredit.generateReturnCreditNote(ref("NEW-1"), entry, staff)).rejects.toThrow(/not been shipped/);
    await expect(ReturnCredit.generateReturnCreditNote(ref("NOPE"), entry, staff)).rejects.toThrow(/not in WhizUnik/);
    expect(all("CreditDebitNote")).toHaveLength(0);
  });
});

describe("§12 cancellation workflow", () => {
  const cancel = async (source: any) => {
    await AmazonOrder.update(source.id, { amazonOrderStatus: "Cancelled" as any });
    await sync();
  };

  it("releases the reservation at once when nothing was picked", async () => {
    const { location, product } = await warehouse();
    const { source } = await reserved();
    await cancel(source);
    expect(soFor("ORDER-1")).toMatchObject({ status: "cancelled", workflowStatus: "cancelled", marketplaceHold: "released",
      cancellation: { stage: "reserved", reversal: "not_required", recordedBy: "Amazon sync" } });
    expect(Date.parse(soFor("ORDER-1").cancellation.cancelledAt)).toBeGreaterThan(0);
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(10);
    expect(openTasks()).toHaveLength(0);
    expect(all("InventoryChannelUpdate").map((u) => u.event).sort()).toEqual(["released", "reserved"]);
    const updated = await EasyShip.recordCancellationReason(soFor("ORDER-1").id, "Buyer ordered by mistake", "ecommerce@whizunik");
    expect(updated.cancellation).toMatchObject({ reason: "Buyer ordered by mistake", recordedBy: "ecommerce@whizunik" });
  });

  it("creates a warehouse reversal task once picking started, cancels an unfinalized invoice and moves damaged units to quarantine", async () => {
    const { location, product } = await warehouse();
    const { id, source } = await readyForPickup();
    await cancel(source);
    expect(soFor("ORDER-1")).toMatchObject({ status: "cancelled", workflowStatus: "cancel_reversal_pending", marketplaceHold: "held",
      cancellation: { stage: "packed", reversal: "pending" }, marketplaceInvoice: { number: "IN-1", status: "cancelled" } });
    expect(all("Invoice")).toMatchObject([{ invoiceNumber: "IN-1", status: "cancelled" }]);
    expect(all("CreditDebitNote")).toHaveLength(0);
    expect(openTasks().map((task) => [task.docType, task.stage, task.ownerRole])).toEqual([["marketplace_order", "cancel_reversal", "warehouse"]]);
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(8);
    await expect(EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik")).rejects.toThrow();
    await EasyShip.reverseCancelledOrder(id, { lines: [{ lineNo: 1, damagedQty: 1 }], note: "one crushed" }, "warehouse@whizunik");
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "cancelled", marketplaceHold: "released",
      cancellation: { reversal: "verified", reversalBy: "warehouse@whizunik" } });
    const stock = await availableStockByProduct(CLIENT, location.id);
    expect([stock.onHand.get(product.id), stock.available.get(product.id)]).toEqual([9, 9]);
    const quarantine = all("StockLocation").find((l) => /Quarantine/.test(l.name));
    expect(all("StockMovement").filter((m) => m.destinationLocationId === quarantine.id)).toMatchObject([{ quantity: 1, salesOrderId: id }]);
    expect(openTasks()).toHaveLength(0);
    expect((await EasyShip.reverseCancelledOrder(id, {}, "warehouse@whizunik")).changed).toBe(false);
  });

  it("keeps a finalized invoice and reverses it with a Credit Note for its full value", async () => {
    await warehouse();
    const { source } = await packed("ORDER-1", [{ id: "a", sku: "BLUE", qty: 2, price: 560, shipping: 40 }]);
    const invoiceId = soFor("ORDER-1").marketplaceInvoice.id;
    await Invoices.finalizeMarketplaceInvoice(invoiceId, "finance@whizunik");
    await cancel(source);
    expect(all("Invoice")).toMatchObject([{ id: invoiceId, status: "pending", marketplace: { verification: "finalized" } }]);
    expect(all("CreditDebitNote")).toMatchObject([{ noteNumber: "CN-IN-1-1", amount: 1160, invoiceId, marketplaceLinks: { kind: "cancellation" } }]);
    expect(soFor("ORDER-1").cancellation.creditNoteId).toBe(all("CreditDebitNote")[0].id);
    // Seeing the cancellation again never raises a second Credit Note.
    await EasyShip.handleAmazonCancellation(soFor("ORDER-1").id, CLIENT);
    expect(all("CreditDebitNote")).toHaveLength(1);
  });

  it("after dispatch starts the return process and credits no stock until the goods are inspected", async () => {
    const { location, product } = await warehouse();
    const { source } = await pickedUp();
    await cancel(source);
    expect(soFor("ORDER-1")).toMatchObject({ status: "fully_dispatched", workflowStatus: "return_review_required", marketplaceHold: "consumed",
      cancellation: { stage: "after_dispatch" }, marketplaceInvoice: { status: "generated" } });
    expect(all("MarketplaceReturnRequest")).toMatchObject([{ source: "cancellation_after_dispatch", status: "WAREHOUSE_TASK_CREATED" }]);
    expect(all("CreditDebitNote")).toHaveLength(0);
    expect((await availableStockByProduct(CLIENT, location.id)).onHand.get(product.id)).toBe(8);
  });

  it("holds dispatch when the buyer requests cancellation until Ecommerce decides", async () => {
    await warehouse();
    const { id, source } = await readyForPickup();
    await EasyShip.recordManualPickup(id, { slotStart: "2026-12-02T09:00:00Z", trackingId: "AWB1" }, "ecommerce@whizunik");
    await AmazonOrder.update(source.id, { cancelRequest: { reason: "Found cheaper elsewhere" } });
    await sync();
    expect(soFor("ORDER-1")).toMatchObject({ dispatchHold: true, cancelRequest: { reason: "Found cheaper elsewhere" } });
    expect(openTasks("marketplace_cancellation")).toMatchObject([{ stage: "cancel_request", ownerRole: "ecommerce" }]);
    await expect(EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik")).rejects.toThrow(/on hold/);
    await EasyShip.releaseCancellationRequest(id, "Buyer confirmed the order", "ecommerce@whizunik");
    expect(openTasks("marketplace_cancellation")).toHaveLength(0);
    expect((await EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik")).changed).toBe(true);
  });
});

describe("Amazon settlement and bulk payment (Net 30, Amazon India)", () => {
  const party = () => all("Debtor").find((d) => d.name === "Amazon India");
  const invoiceOf = (orderId: string) => all("Invoice").find((inv) => inv.marketplace.orderId === orderId);
  const pay = (input: Partial<Parameters<typeof Payments.processCustomerPayment>[0]>) => Payments.processCustomerPayment({
    clientId: CLIENT, debtorId: party().id, paymentDate: "2026-12-20", amount: 0, mode: "manual", actor: "finance@whizunik", ...input } as any);

  it("issues every Amazon invoice on Net 30 Days, due 30 days from the invoice date, outstanding until paid", async () => {
    await warehouse();
    await packed();
    const invoice = invoiceOf("ORDER-1");
    const due = new Date(Date.parse(`${invoice.issueDate}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
    expect(invoice).toMatchObject({ paymentTerms: "Net 30 Days", paymentTermsType: "credit", dueDate: due, amountReceived: null });
    expect(party()).toMatchObject({ paymentTermsType: "credit", paymentTermsDays: 30 });
    expect(soFor("ORDER-1").marketplaceInvoice).toMatchObject({ dueDate: due, payment: { status: "unpaid", received: 0, outstanding: 1120 } });
    // A draft (not finalized) invoice is not yet a receivable.
    await expect(pay({ amount: 1120, allocations: [{ invoiceId: invoice.id, amount: 1120 }] })).rejects.toThrow(/not an outstanding invoice/);
  });

  it("records one payment under Amazon India and allocates it across the selected invoices: PAID, PARTIALLY_PAID, the rest outstanding", async () => {
    await warehouse(20);
    for (const id of ["ORDER-1", "ORDER-2", "ORDER-3"]) {
      await pickedUp(id);
      await Invoices.finalizeMarketplaceInvoice(invoiceOf(id).id, "finance@whizunik");
    }
    await EasyShip.applyEasyShipStatus(soFor("ORDER-1").id, "Delivered", CLIENT);
    await EasyShip.applyEasyShipStatus(soFor("ORDER-2").id, "Delivered", CLIENT);
    const [one, two, three] = ["ORDER-1", "ORDER-2", "ORDER-3"].map(invoiceOf);
    // Over-allocation and allocating more than the amount received are refused, and nothing is written.
    await expect(pay({ amount: 1500, allocations: [{ invoiceId: one.id, amount: 1200 }] })).rejects.toThrow(/more than its outstanding/);
    await expect(pay({ amount: 1000, allocations: [{ invoiceId: one.id, amount: 1120 }] })).rejects.toThrow(/more than the/);
    expect(all("BulkPayment")).toHaveLength(0);

    const result = await pay({ amount: 1500, reference: "UTR-AMZ-0001",
      allocations: [{ invoiceId: one.id, amount: 1120 }, { invoiceId: two.id, amount: 380 }] });
    expect(result).toMatchObject({ remaining: 0, reference: "UTR-AMZ-0001",
      closed: [{ invoiceNumber: one.invoiceNumber, amount: 1120 }], partiallyPaid: [{ invoiceNumber: two.invoiceNumber, amountPaid: 380, remaining: 740 }] });
    expect(invoiceOf("ORDER-1")).toMatchObject({ status: "paid", amountReceived: 1120, paidDate: "2026-12-20",
      paymentRefs: [{ paymentId: result.paymentId, amount: 1120, reference: "UTR-AMZ-0001", date: "2026-12-20" }] });
    expect(invoiceOf("ORDER-2")).toMatchObject({ status: "partially_paid", amountReceived: 380, paymentRefs: [{ paymentId: result.paymentId, amount: 380 }] });
    expect(invoiceOf("ORDER-3")).toMatchObject({ status: "pending", amountReceived: null });
    expect(all("BulkPayment")).toMatchObject([{ id: result.paymentId, debtorId: party().id, amount: 1500, reference: "UTR-AMZ-0001",
      closedInvoices: [{ id: one.id, amount: 1120 }], partialInvoices: [{ id: two.id, amountPaid: 380 }] }]);
    // A delivered order whose invoice is fully paid is closed; a partly paid one stays open.
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "closed", marketplaceInvoice: { payment: { status: "paid", received: 1120, outstanding: 0 } } });
    expect(soFor("ORDER-2")).toMatchObject({ workflowStatus: "delivered", marketplaceInvoice: { payment: { status: "partially_paid", received: 380, outstanding: 740 } } });
    expect(timeline().some((t) => /Amazon India payment recorded.*PAID.*Order closed/.test(t))).toBe(true);
    // An order paid before Amazon reports delivery closes when the delivery arrives.
    await pay({ amount: 1860, allocations: [{ invoiceId: two.id, amount: 740 }, { invoiceId: three.id, amount: 1120 }] });
    expect(soFor("ORDER-2").workflowStatus).toBe("closed");
    expect(soFor("ORDER-3").workflowStatus).toBe("picked_up");
    await EasyShip.applyEasyShipStatus(soFor("ORDER-3").id, "Delivered", CLIENT);
    expect(soFor("ORDER-3").workflowStatus).toBe("closed");

    // Party ledger: invoices debit, receipts credit, each receipt with the invoices it paid.
    const ledger = await Payments.partyLedger(party().id);
    expect(ledger.totals).toMatchObject({ invoiced: 3360, received: 3360, balance: 0, outstandingOnInvoices: 0 });
    expect(ledger.entries.filter((e) => e.type === "payment").map((e) => [e.reference, e.credit, e.allocations!.map((a) => a.invoiceNumber)]))
      .toEqual([["UTR-AMZ-0001", 1500, [one.invoiceNumber, two.invoiceNumber]], [expect.stringMatching(/^Payment /), 1860, [two.invoiceNumber, three.invoiceNumber]]]);
  });

  it("reverses a payment: invoices return to outstanding and the order it closed reopens", async () => {
    await warehouse();
    await pickedUp("ORDER-1");
    const invoice = invoiceOf("ORDER-1");
    await Invoices.finalizeMarketplaceInvoice(invoice.id, "finance@whizunik");
    await EasyShip.applyEasyShipStatus(soFor("ORDER-1").id, "Delivered", CLIENT);
    const result = await pay({ amount: 1120, mode: "fifo" });
    expect(result.closed).toHaveLength(1);
    expect(soFor("ORDER-1").workflowStatus).toBe("closed");
    await Payments.reverseBulkPayment(result.paymentId, "finance@whizunik");
    expect(invoiceOf("ORDER-1")).toMatchObject({ status: "pending", amountReceived: null, paymentRefs: [] });
    expect(soFor("ORDER-1")).toMatchObject({ workflowStatus: "delivered", marketplaceInvoice: { payment: { status: "unpaid", outstanding: 1120 } } });
    expect(all("BulkPayment")).toHaveLength(0);
    expect((await Payments.partyLedger(party().id)).totals).toMatchObject({ invoiced: 1120, received: 0, balance: 1120, outstandingOnInvoices: 1120 });
  });
});

describe("§14 Action Centre departments", () => {
  it("keeps one open task per department step from approval to delivery", async () => {
    await warehouse();
    const stages = () => openTasks().map((task) => `${task.ownerRole}:${task.stage}`).sort();
    const source = await amazonOrder("ORDER-1", [{ id: "a", sku: "BLUE", qty: 2, price: 560 }]);
    await sync();
    const id = soFor("ORDER-1").id;
    expect(stages()).toEqual(["warehouse:warehouse_approval"]);
    const { order } = await Warehouse.approveMarketplaceOrder(id, all("StockLocation")[0].id, "warehouse@whizunik");
    expect(stages()).toEqual(["ecommerce:upload_packing_slip", "warehouse:pick_pack"]);
    await completePick(id, order.reservedAt!, [{ lineNo: 1, pickedQty: 2 }]);
    await EasyShip.advanceOrder(id, "warehouse@whizunik", deps);
    expect(stages()).toEqual(["ecommerce:upload_packing_slip", "treasury:finalize_invoice"]);
    await EasyShip.uploadPackingSlip(id, slip, "ecommerce@whizunik", deps);
    expect(stages()).toEqual(["ecommerce:schedule_pickup_manual", "treasury:finalize_invoice", "warehouse:verify_packing_slip"]);
    await EasyShip.verifyPackingSlip(id, "verified", null, "warehouse@whizunik", deps);
    await EasyShip.recordManualPickup(id, { slotStart: "2026-12-02T09:00:00Z", trackingId: "AWB1" }, "ecommerce@whizunik");
    expect(stages()).toEqual(["dispatch:confirm_pickup", "treasury:finalize_invoice"]);
    await EasyShip.confirmEasyShipPickup(id, {}, "dispatch@whizunik");
    await Invoices.finalizeMarketplaceInvoice(soFor("ORDER-1").marketplaceInvoice.id, "finance@whizunik");
    expect(stages()).toEqual([]);
    await AmazonOrder.update(source.id, { easyShipStatus: "Delivered", amazonOrderStatus: "Shipped" as any });
    await sync();
    expect(stages()).toEqual([]);
    expect(all("WorkflowTask").every((task) => task.workflowType === "marketplace")).toBe(true);
    // Management view: progress, delays, cancellations and exceptions.
    const overview = await EasyShip.easyShipOverview(CLIENT);
    expect(overview).toMatchObject({ totalOrders: 1, openOrders: 0, byStage: [{ stage: "delivered", count: 1 }], awaitingPayment: 1, cancellations: 0, deliveryExceptions: 0 });
    expect((await EasyShip.listEasyShipOrders(CLIENT))[0]).toMatchObject({ amazonOrderId: "ORDER-1", workflowStatus: "delivered", paid: false,
      invoice: { number: "IN-1", status: "finalized" }, packingSlip: { verification: "verified" } });
  });
});

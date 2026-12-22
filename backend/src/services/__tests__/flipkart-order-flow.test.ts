/**
 * Flipkart order-to-cash in WhizUnik: one Sales Order per Flipkart shipment, SKU mapping, stock
 * reservation, pick & pack, Flipkart's own invoice imported on "Flipkart India" (Net 30), dispatch and
 * delivery from Flipkart's status, Bulk Payment closure, cancellations and returns.
 * Runs the real services against an in-memory table; Flipkart is a fake reader. Nothing is written to Flipkart.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));

const fake = await import("./helpers/fake-dynamo.js");
const db = await import("../../dynamodb.js");
const Product = await import("../../models/product.js");
const Location = await import("../../models/stock-location.js");
const Movement = await import("../../models/stock-movement.js");
const SkuMapping = await import("../../models/marketplace-amazon-sku-mapping.js");
const FlipkartOrder = await import("../../models/marketplace-flipkart-order.js");
const { orderItemRecord } = await import("../flipkart-sync.service.js");
const SO = await import("../marketplace-sales-orders.service.js");
const Warehouse = await import("../marketplace-warehouse.service.js");
const EasyShip = await import("../amazon-easy-ship.service.js");
const Invoices = await import("../marketplace-invoice.service.js");
const Returns = await import("../amazon-return-workflow.service.js");
const Payments = await import("../bulk-payment.service.js");
const { availableStockByProduct } = await import("../stock-availability.js");
const { config } = await import("../../config.js");
const Debtor = await import("../../models/debtor.js");
const Combined = await import("../../models/models-combined.js");
const Tally = await import("../../models/tally.js");
const flipkartSettings = { ...config.flipkart };

const CLIENT = "client-1";
const all = (type: string) => fake.allItems(type) as any[];
const soFor = (key: string) => all("GoodsSalesOrder").find((so) => so.externalOrderId === key);
const openTasks = (docType?: string) => all("WorkflowTask").filter((task) => task.status === "open" && (!docType || task.docType === docType));
const timeline = () => all("DocTimeline").map((entry) => String(entry.text));
const flipkartParty = () => all("Debtor").find((d) => d.name === "Flipkart India");

interface Item { id: string; sku: string; qty: number; price: number; status: string }

/** Flipkart as the order import stores it: one record per order item, grouped by shipment. */
async function flipkart(orderId: string, shipmentId: string, items: Item[], hold = false) {
  for (const item of items) {
    const record = orderItemRecord(CLIENT,
      { shipmentId, dispatchByDate: "2026-12-17T15:00:00.000+05:30", locationId: "LOC1", hold, orderItems: [] },
      { orderItemId: item.id, orderId, orderDate: "2026-12-15T10:00:00.000+05:30", paymentType: "PREPAID", status: item.status,
        quantity: item.qty, fsn: `FSN-${item.sku}`, sku: item.sku, hsn: "6403", title: `Shoe ${item.sku}`, serviceProfile: "Seller_Fulfilment",
        priceComponents: { sellingPrice: item.price * item.qty, totalPrice: item.price * item.qty, shippingCharge: 0, customerPrice: item.price * item.qty, flipkartDiscount: 0 } },
      { city: "Pune", state: "Maharashtra", postalCode: "411001" });
    const key = `MARKETPLACE_FLIPKART_ORDER#${FlipkartOrder.apiRecordId(item.id)}`;
    await FlipkartOrder.upsertFromApi(record, await db.getItem(key, key, true) as any);
  }
}

/** Flipkart's reads (invoices, tracking, returns), served from the test. */
const flipkartData = {
  invoices: new Map<string, any>(),
  returns: [] as any[],
  tracking: { trackingId: "FMPP0001", courier: "Ekart Logistics" } as { trackingId: string | null; courier: string | null },
};
const reads: string[] = [];
const reader = {
  invoice: async (shipmentId: string) => { reads.push(`invoice ${shipmentId}`); return flipkartData.invoices.get(shipmentId) ?? null; },
  tracking: async (shipmentId: string) => { reads.push(`tracking ${shipmentId}`); return flipkartData.tracking; },
  returns: async () => { reads.push("returns"); return flipkartData.returns; },
};
const sync = () => SO.syncMarketplaceSalesOrders(CLIENT, ["Flipkart"], { flipkartReader: reader });

async function warehouse(stock = 10) {
  const location = await Location.create({ clientId: CLIENT, name: "Mumbai" });
  const product = await Product.create({ clientId: CLIENT, name: "Blue shoe", sku: "BLUE", gstRate: 12, hsnCode: "6403" });
  await Movement.create({ clientId: CLIENT, productId: product.id, itemName: product.name, direction: "in", quantity: stock,
    status: "confirmed", destinationLocationId: location.id });
  return { location, product };
}

/** Flipkart seller SKU "FK/BLUE/9" linked to catalogue SKU BLUE in the SKU mapping table. */
const mapSku = (channelSku = "FK/BLUE/9") => SkuMapping.create({ clientId: CLIENT, channelSku, listingId: "", whizunikSku: "BLUE", colour: null,
  size: null, productName: "Blue shoe", variant: "", warehouse: "Mumbai", mrp: 0, sellingPrice: 0, hsn: "6403", gstRate: 12, status: "Mapped" } as any);

const blue = (status = "APPROVED", qty = 2): Item => ({ id: "I1", sku: "FK/BLUE/9", qty, price: 560, status });
const parcel = { packages: 1, weightGrams: 750, lengthCm: 30, widthCm: 20, heightCm: 10 };

async function reservedOrder(status = "APPROVED") {
  await flipkart("OD1", "S1", [blue(status)]);
  await sync();
  const so = soFor("OD1");
  const { order } = await Warehouse.approveMarketplaceOrder(so.id, all("StockLocation")[0].id, "warehouse@whizunik");
  return { id: so.id as string, reservedAt: order.reservedAt! };
}

async function packedOrder() {
  const { id, reservedAt } = await reservedOrder();
  await Warehouse.confirmMarketplaceWork(id, { action: "complete", reservedAt, lines: [{ lineNo: 1, pickedQty: 2 }], package: parcel }, "warehouse@whizunik");
  await EasyShip.advanceOrder(id, "warehouse@whizunik");
  return id;
}

/** Packed, labelled (Flipkart's invoice imported), packing slip uploaded and handed to Flipkart's courier: stock deducted. */
async function handedOver() {
  const id = await packedOrder();
  flipkartData.invoices.set("S1", flipkartInvoice());
  await flipkart("OD1", "S1", [blue("READY_TO_DISPATCH")]);
  await sync();
  await EasyShip.uploadPackingSlip(id, { buffer: Buffer.from("%PDF"), fileName: "slip.pdf", contentType: "application/pdf", size: 4 },
    "ecom@whizunik", { store: async () => undefined });
  const { confirmFlipkartHandover } = await import("../flipkart-order-flow.service.js");
  await confirmFlipkartHandover(id, {}, "dispatch@whizunik", reader);
  return id;
}

const flipkartInvoice = (number = "FAAB2600001234") => ({ invoiceNumber: number, invoiceDate: "2026-12-16",
  items: [{ orderItemId: "I1", invoiceAmount: 1120, taxRate: 12 }] });

beforeEach(async () => {
  fake.table.clear();
  // The seller and the Flipkart India party need GST details for Finance to verify an invoice (GST compliance check).
  const party = await Debtor.create({ name: "Flipkart India", gstin: "29AABCF8078M1ZV", state: "Karnataka", stateCode: "29",
    billingAddress: "Flipkart India, Bengaluru, Karnataka", country: "India", paymentTermsType: "credit", paymentTermsDays: 30 } as any);
  await db.putItem({ pk: "MARKETPLACE_PARTY", sk: "Flipkart India", entityType: "MarketplacePartyRef", debtorId: party.id });
  await Combined.upsertTemplate({ clientId: CLIENT, companyName: "WhizUnik Legal Name", companyAddress: "12 Industrial Area, Maharashtra",
    taxId: "27AAACW0000A1Z5", companyState: "Maharashtra", companyStateCode: "27" }, { userId: "test", role: "super_admin" } as any);
  await Tally.saveConfig(CLIENT, { companyName: "WhizUnik Legal Name", homeState: "Maharashtra", gstin: "27AAACW0000A1Z5" });
  reads.length = 0;
  flipkartData.invoices.clear();
  flipkartData.returns = [];
  flipkartData.tracking = { trackingId: "FMPP0001", courier: "Ekart Logistics" };
  // Nothing may reach Flipkart from a test: no credentials, and any network call fails.
  Object.assign(config.flipkart, { isConfigured: false, appId: "", appSecret: "" });
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network disabled in tests"));
});
afterEach(() => { Object.assign(config.flipkart, flipkartSettings); vi.restoreAllMocks(); });

describe("Flipkart orders → Sales Orders (one per shipment)", () => {
  it("creates one Sales Order per Flipkart shipment and waits for SKU mapping before the warehouse", async () => {
    await warehouse();
    await flipkart("OD1", "S1", [blue()]);
    // One order split by Flipkart into two shipments: two Sales Orders.
    await flipkart("OD2", "S2a", [{ id: "I2", sku: "FK/BLUE/9", qty: 1, price: 560, status: "APPROVED" }]);
    await flipkart("OD2", "S2b", [{ id: "I3", sku: "FK/RED/8", qty: 1, price: 700, status: "APPROVED" }]);
    await sync();
    await sync();
    expect(all("GoodsSalesOrder").map((so) => so.externalOrderId).sort()).toEqual(["OD1", "OD2-1", "OD2-2"]);
    expect(soFor("OD1")).toMatchObject({ soNumber: "SO-FK-OD1", channel: "Flipkart", status: "warehouse_pending",
      workflowStatus: "sku_mapping_required", flipkart: { orderId: "OD1", shipmentId: "S1", status: "APPROVED", itemIds: ["I1"] },
      grandTotal: 1120, city: "Pune", state: "Maharashtra" });
    expect(soFor("OD1").lines[0]).toMatchObject({ marketplaceSku: "FK/BLUE/9", productId: "", orderedQty: 2, unitPrice: 560 });
    expect(openTasks("marketplace_order").find((t) => t.docId === soFor("OD1").id))
      .toMatchObject({ stage: "sku_mapping", ownerRole: "ecommerce", requiredAction: "Map the Flipkart SKU to a WhizUnik product" });

    // The seller SKU mapping links the Flipkart SKU; the next sync moves the order to the warehouse.
    await mapSku();
    await sync();
    expect(soFor("OD1")).toMatchObject({ workflowStatus: "warehouse_pending", lines: [{ productId: all("Product")[0].id, sku: "BLUE", gstRate: 12 }] });
    expect(openTasks("marketplace_order").find((t) => t.docId === soFor("OD1").id))
      .toMatchObject({ stage: "warehouse_approval", requiredAction: "Approve the Flipkart order and reserve stock" });
  });

  it("reserves stock only while Flipkart shows the shipment open and not on hold", async () => {
    const { location, product } = await warehouse();
    await mapSku();
    await flipkart("OD1", "S1", [blue()], true);
    await sync();
    const id = soFor("OD1").id;
    await expect(Warehouse.approveMarketplaceOrder(id, location.id, "warehouse@whizunik")).rejects.toThrow(/on hold/);
    await flipkart("OD1", "S1", [blue()], false);
    const { order } = await Warehouse.approveMarketplaceOrder(id, location.id, "warehouse@whizunik");
    expect(order).toMatchObject({ workflowStatus: "stock_reserved", marketplaceHold: "held" });
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(8);
    expect(openTasks("marketplace_order").find((t) => t.docId === id)).toMatchObject({ stage: "pick_pack" });
  });
});

describe("Flipkart order-to-cash", () => {
  it("runs pick & pack, Flipkart's invoice on Flipkart India (Net 30), dispatch and delivery from Flipkart, and payment closure", async () => {
    const { location, product } = await warehouse();
    await mapSku();
    const id = await packedOrder();
    // Flipkart has not generated the label yet: no invoice, and Ecommerce is asked to do it on Seller Hub.
    expect(soFor("OD1")).toMatchObject({ workflowStatus: "packed", marketplaceHold: "held" });
    expect(soFor("OD1").marketplaceInvoice).toBeUndefined();
    expect(all("Invoice")).toHaveLength(0);
    expect(openTasks("marketplace_dispatch")).toMatchObject([{ stage: "flipkart_label", ownerRole: "ecommerce" }]);
    // Like Amazon, the packing slip is uploaded and checked before the parcel leaves.
    expect(openTasks("marketplace_packing_slip")).toMatchObject([{ stage: "upload_packing_slip", ownerRole: "ecommerce" }]);
    // WhizUnik never numbers its own invoice for Flipkart.
    await expect(Invoices.generateMarketplaceInvoice(id, "finance@whizunik")).rejects.toThrow(/Flipkart issues the tax invoice/);

    // Label generated on Seller Hub (Flipkart: READY_TO_DISPATCH): Flipkart's invoice is imported.
    flipkartData.invoices.set("S1", flipkartInvoice());
    await flipkart("OD1", "S1", [blue("READY_TO_DISPATCH")]);
    await sync();
    const invoice = all("Invoice")[0];
    expect(invoice).toMatchObject({ invoiceNumber: "FAAB2600001234", issueDate: "2026-12-16", dueDate: "2027-01-15",
      paymentTerms: "Net 30 Days", source: "flipkart_marketplace", grandTotal: 1120, debtorId: flipkartParty().id,
      marketplace: { channel: "Flipkart", orderId: "OD1", verification: "pending" } });
    expect(invoice.gstTotal).toBeCloseTo(120, 2);
    expect(flipkartParty()).toMatchObject({ paymentTermsType: "credit", paymentTermsDays: 30 });
    expect(soFor("OD1")).toMatchObject({ marketplaceInvoice: { number: "FAAB2600001234", status: "generated", dueDate: "2027-01-15" },
      flipkart: { status: "READY_TO_DISPATCH" } });
    expect(openTasks("marketplace_invoice")).toMatchObject([{ stage: "finalize_invoice", ownerRole: "treasury" }]);
    expect(openTasks("marketplace_dispatch")).toMatchObject([{ stage: "flipkart_handover", ownerRole: "dispatch" }]);
    await Invoices.finalizeMarketplaceInvoice(invoice.id, "finance@whizunik");
    // A plain courier dispatch is refused: Flipkart orders go through the handover confirmation.
    const hold = all("MarketplaceWarehouseHold")[0];
    await expect(Warehouse.requestMarketplaceDispatch(id, { reservedAt: hold.reservedAt, packedAt: hold.packedAt, courier: "X", awb: "Y" }, "dispatch@whizunik"))
      .rejects.toThrow(/confirming the handover/);
    // Like the Easy Ship pickup, the handover needs the packing slip.
    const Flow = await import("../flipkart-order-flow.service.js");
    await expect(Flow.confirmFlipkartHandover(id, {}, "dispatch@whizunik", reader)).rejects.toThrow(/packing slip/);
    await EasyShip.uploadPackingSlip(id, { buffer: Buffer.from("%PDF"), fileName: "slip.pdf", contentType: "application/pdf", size: 4 },
      "ecom@whizunik", { store: async () => undefined });

    // Flipkart shows the parcel shipped before Dispatch confirmed it: no stock is deducted, an urgent task asks to confirm.
    await flipkart("OD1", "S1", [blue("SHIPPED")]);
    await sync();
    expect(soFor("OD1")).toMatchObject({ marketplaceHold: "held", flipkart: { status: "SHIPPED", trackingId: "FMPP0001" } });
    expect(all("GoodsDispatch")).toHaveLength(0);
    expect(openTasks("marketplace_dispatch")).toMatchObject([{ stage: "flipkart_confirm_handover", ownerRole: "dispatch", priority: "urgent" }]);

    // Dispatch confirms the handover: dispatch note, stock out, tracking from Flipkart.
    await Flow.confirmFlipkartHandover(id, {}, "dispatch@whizunik", reader);
    expect(soFor("OD1")).toMatchObject({ status: "fully_dispatched", workflowStatus: "in_transit", marketplaceHold: "consumed",
      marketplaceDispatch: { id: `mkt-${id}`, number: "DSP-FK-OD1", courier: "Ekart Logistics", awb: "FMPP0001" },
      flipkart: { status: "SHIPPED", trackingId: "FMPP0001", courier: "Ekart Logistics" } });
    expect(all("GoodsDispatch")).toMatchObject([{ id: `mkt-${id}`, channel: "Flipkart", status: "confirmed", stockDebited: true }]);
    const out = all("StockMovement").filter((m) => m.direction === "out");
    expect(out).toMatchObject([{ productId: product.id, quantity: 2, channel: "Flipkart", goodsDispatchId: `mkt-${id}` }]);
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(8);
    expect(openTasks("marketplace_dispatch")).toHaveLength(0);
    // A second sync with the same status changes nothing.
    await sync();
    expect(all("GoodsDispatch")).toHaveLength(1);
    expect(all("StockMovement").filter((m) => m.direction === "out")).toHaveLength(1);

    // Delivered: the order waits for Flipkart's payment.
    await flipkart("OD1", "S1", [blue("DELIVERED")]);
    await sync();
    expect(soFor("OD1")).toMatchObject({ workflowStatus: "delivered", currentOwnerRole: "treasury",
      nextRequiredAction: "Record Flipkart's payment in Bulk Payments (Flipkart India) once it reaches the bank",
      marketplaceDelivery: { marketplaceId: "Flipkart", packageReferenceId: "S1", trackingNumber: "FMPP0001" } });
    expect(all("GoodsDispatch")[0]).toMatchObject({ status: "delivered", shippingStatus: "delivered" });

    // Flipkart's settlement reaches the bank: one Bulk Payment on Flipkart India closes the order.
    const result = await Payments.processCustomerPayment({ clientId: CLIENT, debtorId: flipkartParty().id, paymentDate: "2026-12-28",
      amount: 1120, mode: "manual", reference: "UTR-FK-0001", actor: "finance@whizunik",
      allocations: [{ invoiceId: invoice.id, amount: 1120 }] } as any);
    expect(result.closed).toMatchObject([{ invoiceNumber: "FAAB2600001234", amount: 1120 }]);
    expect(soFor("OD1")).toMatchObject({ workflowStatus: "closed", marketplaceInvoice: { payment: { status: "paid", outstanding: 0 } } });
    expect(timeline().some((t) => /Flipkart India payment recorded.*PAID.*Order closed/.test(t))).toBe(true);
    // Flipkart's invoice is read once; after it is recorded it is never read again.
    expect(reads.filter((r) => r.startsWith("invoice"))).toEqual(["invoice S1"]);
  });

  it("retries a Flipkart invoice that was not there yet, and imports it right after packing when it is", async () => {
    await warehouse();
    await mapSku();
    await flipkart("OD1", "S1", [blue()]);
    await sync();
    const id = soFor("OD1").id;
    const { order } = await Warehouse.approveMarketplaceOrder(id, all("StockLocation")[0].id, "warehouse@whizunik");
    // Label already generated on Flipkart before WhizUnik packing: Flipkart has no invoice in its API yet.
    await flipkart("OD1", "S1", [blue("PACKED")]);
    await sync();
    expect(soFor("OD1").marketplaceInvoice).toBeUndefined();
    expect(all("MarketplaceSalesOrderRef")[0]).toMatchObject({ followPending: true, flipkartStatus: "PACKED" });
    flipkartData.invoices.set("S1", flipkartInvoice());
    await sync();
    expect(soFor("OD1").marketplaceInvoice).toMatchObject({ number: "FAAB2600001234" });
    expect(all("MarketplaceSalesOrderRef")[0]).toMatchObject({ followPending: false });
    // Packing afterwards keeps the one invoice.
    await Warehouse.confirmMarketplaceWork(id, { action: "complete", reservedAt: order.reservedAt!, lines: [{ lineNo: 1, pickedQty: 2 }], package: parcel }, "w");
    await EasyShip.advanceOrder(id, "w");
    expect(all("Invoice")).toHaveLength(1);
  });

  it("refuses a Flipkart invoice that does not match the order and asks Finance to look", async () => {
    await warehouse();
    await mapSku();
    await reservedOrder();
    flipkartData.invoices.set("S1", { ...flipkartInvoice(), items: [{ orderItemId: "OTHER", invoiceAmount: 1120, taxRate: 12 }] });
    await flipkart("OD1", "S1", [blue("READY_TO_DISPATCH")]);
    await sync();
    expect(all("Invoice")).toHaveLength(0);
    expect(soFor("OD1").marketplaceInvoiceError).toMatch(/does not match the order/);
    expect(openTasks("marketplace_invoice")).toMatchObject([{ stage: "invoice_blocked", ownerRole: "treasury", priority: "high" }]);
  });
});

describe("Flipkart cancellations and shipments outside WhizUnik", () => {
  it("releases the reservation and cancels the not-yet-finalized Flipkart invoice when Flipkart cancels before dispatch", async () => {
    const { location, product } = await warehouse();
    await mapSku();
    await reservedOrder();
    flipkartData.invoices.set("S1", flipkartInvoice());
    await flipkart("OD1", "S1", [blue("READY_TO_DISPATCH")]);
    await sync();
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(8);
    await flipkart("OD1", "S1", [blue("CANCELLED")]);
    await sync();
    expect(soFor("OD1")).toMatchObject({ status: "cancelled", workflowStatus: "cancelled", marketplaceHold: "released",
      cancellation: { stage: "reserved", recordedBy: "Flipkart sync" }, marketplaceInvoice: { status: "cancelled" } });
    expect(all("Invoice")[0]).toMatchObject({ status: "cancelled", marketplace: { verification: "cancelled" } });
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(10);
    expect(timeline().some((t) => /Flipkart cancelled the order/.test(t))).toBe(true);
    expect(openTasks()).toHaveLength(0);
  });

  it("asks the warehouse to reconcile when Flipkart ships a reserved order that was never packed in WhizUnik, and closes orders never reserved here", async () => {
    await warehouse();
    await mapSku();
    await reservedOrder();
    await flipkart("OD9", "S9", [{ id: "I9", sku: "FK/BLUE/9", qty: 1, price: 560, status: "APPROVED" }]);
    await sync();
    await flipkart("OD1", "S1", [blue("SHIPPED")]);
    await flipkart("OD9", "S9", [{ id: "I9", sku: "FK/BLUE/9", qty: 1, price: 560, status: "SHIPPED" }]);
    await sync();
    expect(soFor("OD1")).toMatchObject({ status: "fully_dispatched", workflowStatus: "stock_reconciliation_required", marketplaceHold: "held" });
    expect(openTasks("marketplace_order").find((t) => t.docId === soFor("OD1").id)).toMatchObject({ stage: "stock_reconciliation" });
    expect(soFor("OD9")).toMatchObject({ status: "fully_dispatched", workflowStatus: "closed" });
    expect(all("GoodsDispatch")).toHaveLength(0);
  });

  it("orders already shipped or cancelled when first seen are history: no warehouse task, no Flipkart reads", async () => {
    await warehouse();
    await mapSku();
    await flipkart("OD3", "S3", [{ id: "I3", sku: "FK/BLUE/9", qty: 1, price: 560, status: "DELIVERED" }]);
    await flipkart("OD4", "S4", [{ id: "I4", sku: "FK/BLUE/9", qty: 1, price: 560, status: "CANCELLED" }]);
    await sync();
    expect(all("GoodsSalesOrder").map((so) => [so.externalOrderId, so.workflowStatus])).toEqual([["OD3", "closed"]]);
    expect(openTasks()).toHaveLength(0);
    expect(reads).toEqual([]);
  });
});

describe("Flipkart returns", () => {
  it("turns a customer return of a delivered order into a Return Request with Flipkart's return id, then restock and Credit Note", async () => {
    const { location, product } = await warehouse();
    await mapSku();
    await handedOver();
    await flipkart("OD1", "S1", [blue("SHIPPED")]);
    await sync();
    await Invoices.finalizeMarketplaceInvoice(all("Invoice")[0].id, "finance@whizunik");
    flipkartData.returns = [{ returnId: "R-55", orderItemId: "I1", orderId: "OD1", source: "customer_return", status: "requested",
      reason: "SIZE_ISSUE", subReason: "Too small", trackingId: "RTN-1", quantity: 1, createdDate: "2026-12-20" }];
    await flipkart("OD1", "S1", [blue("RETURN_REQUESTED")]);
    await sync();
    // A customer return means the parcel was delivered first.
    expect(soFor("OD1")).toMatchObject({ workflowStatus: "delivered", marketplaceDelivery: { packageReferenceId: "S1" } });
    const [ret] = all("MarketplaceReturnRequest");
    expect(ret).toMatchObject({ channel: "Flipkart", source: "flipkart_customer_return", amazonReturnId: "R-55", amazonOrderId: "OD1",
      reason: "SIZE_ISSUE: Too small", trackingId: "RTN-1", invoiceNumber: "FAAB2600001234", status: "RETURN_IN_TRANSIT",
      lines: [{ marketplaceSku: "FK/BLUE/9", quantity: 1 }] });
    await sync();
    expect(all("MarketplaceReturnRequest")).toHaveLength(1);

    await Returns.receiveReturn(ret.id, { note: null }, "warehouse@whizunik");
    await Returns.inspectReturn(ret.id, { lines: [{ lineNo: 1, acceptedQty: 1, damagedQty: 0, rejectedQty: 0 }] }, "warehouse@whizunik");
    const note = all("CreditDebitNote")[0];
    expect(note).toMatchObject({ noteNumber: "CN-FAAB2600001234-1", amount: 560, counterparty: "Flipkart India",
      marketplaceLinks: { channel: "Flipkart", kind: "return", returnId: ret.id } });
    expect(all("StockMovement").filter((m) => m.direction === "in" && m.dispatchType === "customer_return"))
      .toMatchObject([{ productId: product.id, quantity: 1, channel: "Flipkart" }]);
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(9);
  });

  it("skips a return the buyer cancelled on Flipkart and opens the Return Request once, for the live return", async () => {
    await warehouse();
    await mapSku();
    await handedOver();
    await flipkart("OD1", "S1", [blue("DELIVERED")]);
    await sync();
    // The first return was cancelled by the buyer; a second one is live. Flipkart lists both.
    flipkartData.returns = [
      { returnId: "R-OLD", orderItemId: "I1", orderId: "OD1", source: "customer_return", status: "cancelled",
        reason: "CHANGED_MIND", subReason: null, trackingId: null, quantity: 1, createdDate: "2026-12-18" },
      { returnId: "R-NEW", orderItemId: "I1", orderId: "OD1", source: "customer_return", status: "created",
        reason: "DEFECTIVE", subReason: "Sole came off", trackingId: "RTN-9", quantity: 1, createdDate: "2026-12-20" },
    ] as any;
    await flipkart("OD1", "S1", [blue("RETURN_REQUESTED")]);
    await sync();
    await sync();
    expect(all("MarketplaceReturnRequest")).toMatchObject([{ amazonReturnId: "R-NEW", reason: "DEFECTIVE: Sole came off", trackingId: "RTN-9" }]);
  });

  it("an undelivered parcel coming back (courier return) opens a Return Request without marking the order delivered", async () => {
    await warehouse();
    await mapSku();
    await handedOver();
    await flipkart("OD1", "S1", [blue("SHIPPED")]);
    await sync();
    flipkartData.returns = [{ returnId: "R-77", orderItemId: "I1", orderId: "OD1", source: "courier_return", status: "in_transit",
      reason: "UNDELIVERED", subReason: null, trackingId: null, quantity: 2, createdDate: "2026-12-20" }];
    await flipkart("OD1", "S1", [blue("RETURNED")]);
    await sync();
    expect(soFor("OD1").marketplaceDelivery).toBeUndefined();
    expect(all("MarketplaceReturnRequest")).toMatchObject([{ channel: "Flipkart", source: "flipkart_courier_return", amazonReturnId: "R-77",
      lines: [{ quantity: 2 }] }]);
  });
});

describe("Flipkart label and Ready to Dispatch from WhizUnik (like Easy Ship)", () => {
  const Dispatch = () => import("../flipkart-dispatch.service.js");
  const calls: string[] = [];
  let liveStatus = "APPROVED";
  let packResult = { ok: true, errorCode: null as string | null, errorMessage: null as string | null };
  const api = {
    liveItems: async (ids: string[]) => ids.map((orderItemId) => ({ orderItemId, status: liveStatus, quantity: 2, hold: false })),
    packInfo: async () => ({ subShipmentIds: ["SS-1"], locationId: "LOC1" }),
    pack: async (req: any) => { calls.push(`pack ${JSON.stringify(req)}`); return { shipmentId: req.shipmentId, ...packResult }; },
    readyToDispatch: async (shipmentId: string, locationId: string) => {
      calls.push(`rtd ${shipmentId} ${locationId}`); return { shipmentId, ok: true, errorCode: null, errorMessage: null };
    },
    invoice: async (shipmentId: string) => flipkartData.invoices.get(shipmentId) ?? null,
  };
  const slip = { buffer: Buffer.from("%PDF"), fileName: "slip.pdf", contentType: "application/pdf", size: 4 };
  const store = async () => undefined;

  beforeEach(async () => {
    calls.length = 0;
    liveStatus = "APPROVED";
    packResult = { ok: true, errorCode: null, errorMessage: null };
    Object.assign(config.flipkart, { enableWrites: true });
    await warehouse();
    await mapSku();
  });

  it("refuses every change on Flipkart while writes are switched off", async () => {
    Object.assign(config.flipkart, { enableWrites: false });
    const id = await packedOrder();
    const { generateFlipkartLabel, markFlipkartReadyToDispatch } = await Dispatch();
    await expect(generateFlipkartLabel(id, "ops", api)).rejects.toThrow(/switched off/);
    await expect(markFlipkartReadyToDispatch(id, "ops", api)).rejects.toThrow(/switched off/);
    expect(calls).toEqual([]);
    expect(openTasks("marketplace_dispatch")[0].requiredAction).toMatch(/on Flipkart Seller Hub/);
  });

  it("generates the label with the parcel and GST, then needs the packing slip and the invoice before Ready to Dispatch", async () => {
    const id = await packedOrder();
    expect(openTasks("marketplace_dispatch")[0].requiredAction).toBe("Generate the Flipkart label from WhizUnik");
    expect(openTasks("marketplace_packing_slip")[0].requiredAction).toMatch(/Upload the packing slip/);
    const { generateFlipkartLabel, markFlipkartReadyToDispatch } = await Dispatch();

    await generateFlipkartLabel(id, "ops", api);
    const sent = JSON.parse(calls[0].slice(5));
    expect(sent).toMatchObject({ shipmentId: "S1", orderId: "OD1", locationId: "LOC1",
      taxItems: [{ orderItemId: "I1", quantity: 2, taxRate: 12 }],
      subShipments: [{ subShipmentId: "SS-1", lengthCm: 30, breadthCm: 20, heightCm: 10, weightKg: 0.75 }] });
    expect(soFor("OD1").flipkart).toMatchObject({ status: "PACKING_IN_PROGRESS", label: { requestedBy: "ops", error: null } });

    // A second click never asks Flipkart again once the label is on its way.
    liveStatus = "PACKING_IN_PROGRESS";
    await generateFlipkartLabel(id, "ops", api);
    expect(calls.filter((c) => c.startsWith("pack"))).toHaveLength(1);

    // Flipkart finished: packed with its invoice. Ready to Dispatch waits for the packing slip.
    liveStatus = "PACKED";
    flipkartData.invoices.set("S1", flipkartInvoice());
    await expect(markFlipkartReadyToDispatch(id, "ops", api)).rejects.toThrow(/packing slip/);
    await EasyShip.uploadPackingSlip(id, slip, "ecom", { store });
    expect(openTasks("marketplace_packing_slip")[0].stage).toBe("verify_packing_slip");

    await markFlipkartReadyToDispatch(id, "ops", api);
    expect(calls).toContain("rtd S1 LOC1");
    expect(soFor("OD1")).toMatchObject({ marketplaceInvoice: { number: "FAAB2600001234" },
      flipkart: { status: "READY_TO_DISPATCH", readyToDispatch: { error: null } } });
    expect(openTasks("marketplace_dispatch")[0].stage).toBe("flipkart_handover");
    expect(timeline().some((t) => t.includes("Marked Ready to Dispatch on Flipkart from WhizUnik"))).toBe(true);
  });

  it("records Flipkart's refusal on the order and raises it as a task", async () => {
    const id = await packedOrder();
    packResult = { ok: false, errorCode: "INCOMPLETE_SHIPMENT_DIMENSIONS", errorMessage: "Dimensions missing" };
    const { generateFlipkartLabel } = await Dispatch();
    await expect(generateFlipkartLabel(id, "ops", api)).rejects.toThrow(/INCOMPLETE_SHIPMENT_DIMENSIONS/);
    expect(soFor("OD1").flipkart).toMatchObject({ status: "APPROVED", label: { error: "INCOMPLETE_SHIPMENT_DIMENSIONS: Dimensions missing" } });
    expect(openTasks("marketplace_dispatch")[0]).toMatchObject({ stage: "flipkart_label_failed", priority: "high" });
  });

  it("does not request a label Flipkart already generated on Seller Hub", async () => {
    const id = await packedOrder();
    liveStatus = "PACKED";
    const { generateFlipkartLabel } = await Dispatch();
    await generateFlipkartLabel(id, "ops", api);
    expect(calls).toEqual([]);
    expect(soFor("OD1").flipkart.status).toBe("PACKED");
  });
});

describe("Returns tab: generate credit note (Flipkart)", () => {
  const credit = async () => import("../marketplace-return-credit.service.js");
  const ref = (orderItemId: string) => ({ channel: "Flipkart" as const, orderId: "OD1", orderItemId });

  it("credits the Flipkart invoice, and the later returns sync does not open a second Return Request", async () => {
    const { product } = await warehouse();
    await mapSku();
    await handedOver();
    await flipkart("OD1", "S1", [blue("SHIPPED")]);
    await sync();
    const { generateReturnCreditNote, previewReturnCredit } = await credit();
    expect(await generateReturnCreditNote(ref("I1"), { lines: [{ lineNo: 1, goodQty: 1, damagedQty: 1 }] }, "ops"))
      .toMatchObject({ amount: 1120, movedStock: true });
    expect(all("CreditDebitNote")).toMatchObject([{ status: "pending", counterparty: "Flipkart India", marketplaceLinks: { orderItemIds: ["I1"] } }]);
    expect(all("StockMovement").filter((m) => m.dispatchType === "customer_return" && m.productId === product.id)).toHaveLength(2);
    flipkartData.returns = [{ returnId: "R-55", orderItemId: "I1", orderId: "OD1", source: "customer_return", status: "requested",
      reason: "SIZE_ISSUE", subReason: null, trackingId: "RTN-1", quantity: 2, createdDate: "2026-12-20" }];
    await flipkart("OD1", "S1", [blue("RETURN_REQUESTED")]);
    await sync();
    expect(all("MarketplaceReturnRequest")).toHaveLength(1);
    expect((await previewReturnCredit(ref("I1"))).blocked).toMatch(/already/);
  });

  it("credits only the returned item, on the right shipment of a split order", async () => {
    await warehouse();
    await mapSku();
    await flipkart("OD1", "S1", [blue("DELIVERED", 1), { id: "I2", sku: "FK/BLUE/9", qty: 1, price: 700, status: "DELIVERED" }]);
    await flipkart("OD1", "S2", [{ id: "I3", sku: "FK/BLUE/9", qty: 1, price: 900, status: "RETURNED" }]);
    await sync();
    const { generateReturnCreditNote, previewReturnCredit } = await credit();
    const preview = await previewReturnCredit(ref("I3"));
    expect(preview).toMatchObject({ movesStock: false, blocked: null, lines: [{ lineNo: 1, maxQty: 1, unitPrice: 900 }] });
    expect(await generateReturnCreditNote(ref("I3"), { lines: [{ lineNo: 1, goodQty: 1, damagedQty: 0, gstRate: 12 }] }, "ops")).toMatchObject({ amount: 900 });
    const second = await previewReturnCredit(ref("I2"));
    expect(second.lines).toMatchObject([{ lineNo: 2, maxQty: 1, unitPrice: 700 }]);
    await expect(generateReturnCreditNote(ref("I2"), { lines: [{ lineNo: 1, goodQty: 1, damagedQty: 0, gstRate: 12 }] }, "ops")).rejects.toThrow(/lines of this order only/);
    await generateReturnCreditNote(ref("I2"), { lines: [{ lineNo: 2, goodQty: 0, damagedQty: 1, gstRate: 12 }] }, "ops");
    expect(all("CreditDebitNote").map((n) => [n.amount, n.marketplaceLinks.orderItemIds]).sort()).toEqual([[700, ["I2"]], [900, ["I3"]]]);
  });
});

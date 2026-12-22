/**
 * Marketplace orders must also appear as WhizUnik Sales Orders: one per order,
 * never duplicated, following the marketplace status. Runs the real service
 * and models against an in-memory table; only the AWS SDK is replaced.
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
const { approveMarketplaceOrder, marketplacePickList, confirmMarketplaceWork, requestMarketplaceDispatch, completeCancelReversal } = await import("../marketplace-warehouse.service.js");
const { availableStockByProduct } = await import("../stock-availability.js");
const { AmazonSkuMappingService: Mapping } = await import("../amazon-sku-mapping.service.js");
const SO = await import("../marketplace-sales-orders.service.js");
const { processShipmentConfirmation, drainShipmentQueue, checkAmazonDelivery, pollAmazonDeliveries } = await import("../amazon-shipment-confirmation.service.js");
const { config } = await import("../../config.js");
const { previewOrderSettlement, closeOrderSettlement, readSettlementAmounts } = await import("../amazon-settlement.service.js");
const { amazonSpApi } = await import("../amazon-spapi.service.js");
import type { AmazonShipmentPayload } from "../amazon-spapi.service.js";

const CLIENT = "client-1";
const salesOrders = () => [...fake.table.values()].filter((i: any) => i.entityType === "GoodsSalesOrder") as any[];
const soFor = (orderId: string) => salesOrders().find((s) => s.externalOrderId === orderId);

async function amazonOrder(id: string, status: string, sku = "AMZ-SKU-1", price = 500, qty = 1) {
  const o = await AmazonOrder.create({
    clientId: CLIENT,
    amazonOrderId: id,
    orderDate: "2026-12-01T10:00:00Z",
    amazonSku: sku,
    productName: `Product ${sku}`,
    colour: null,
    size: null,
    quantity: qty,
    sellingPrice: price,
    discount: 0,
    shippingMethod: "Standard",
    fulfilmentType: "SellerFlex",
    shipmentSource: { marketplaceId: "A21TJRUUN4KGV", channel: "MFN", status: "Unshipped", easyShip: false },
    deliveryAddress: { addressLine1: "12 MG Road", addressLine2: null, city: "Pune", state: "Maharashtra", postalCode: "411001", country: "IN" } as any,
  });
  await AmazonOrder.update(o.id, { amazonOrderStatus: status as any });
  return o;
}

async function amazonItem(orderId: string, itemId: string, sku: string, qty: number, unitPrice: number) {
  await db.putItem({
    pk: `MARKETPLACE_AMAZON_ORDER_ITEM#${orderId}`,
    sk: `MARKETPLACE_AMAZON_ORDER_ITEM#${orderId}#${itemId}`,
    entityType: "MarketplaceAmazonOrderItem",
    amazonOrderId: orderId,
    orderItemId: itemId,
    sellerSku: sku,
    productName: `Item ${sku}`,
    quantity: qty,
    unitPrice,
  });
}

beforeEach(() => {
  fake.table.clear();
});

function mapSku(channelSku: string, whizunikSku: string, status: "Mapped" | "Pending" | "Error" = "Mapped") {
  return Mapping.createMapping({ clientId: CLIENT, channelSku, whizunikSku, status,
    listingId: "", colour: null, size: null, productName: "", variant: "", warehouse: "Main",
    mrp: 0, sellingPrice: 0, hsn: "", gstRate: 0 });
}

describe("Amazon warehouse approval", () => {
  const sync = () => SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
  const holds = () => fake.allItems("MarketplaceWarehouseHold");

  async function warehouseWithStock(qty: number) {
    const location = await Location.create({ clientId: CLIENT, name: "Mumbai" });
    const product = await Product.create({ clientId: CLIENT, name: "Blue shoe", sku: "BLUE" });
    const receive = (quantity: number) => Movement.create({ clientId: CLIENT, productId: product.id,
      itemName: product.name, direction: "in", quantity, status: "confirmed", destinationLocationId: location.id });
    await receive(qty);
    return { location, product, receive };
  }

  async function reservedParcel() {
    const { location, product } = await warehouseWithStock(5);
    const source = await amazonOrder("PARCEL", "Pending", "BLUE");
    // Same SKU, distinct Amazon line IDs and quantities; picking one cannot tick both.
    await amazonItem("PARCEL", "a", "BLUE", 2, 100);
    await amazonItem("PARCEL", "b", "BLUE", 3, 100);
    await sync();
    const id = soFor("PARCEL").id;
    const { order } = await approveMarketplaceOrder(id, location.id, "approver");
    const reservedAt = order.reservedAt!;
    const pick = (lineNo: number, quantity: number, actor = "picker") =>
      confirmMarketplaceWork(id, { action: "pick", reservedAt, lineNo, quantity }, actor);
    const pack = (actor = "packer") => confirmMarketplaceWork(id, { action: "pack", reservedAt }, actor);
    return { id, source, location, product, pick, pack };
  }

  async function packedParcel() {
    const parcel = await reservedParcel();
    await parcel.pick(1, 2);
    await parcel.pick(2, 3);
    const { list } = await parcel.pack();
    const request = { reservedAt: list.reservedAt, packedAt: list.packedAt!, courier: "Blue Dart", awb: "00012345" };
    const dispatch = (changes: Partial<typeof request> = {}) => requestMarketplaceDispatch(parcel.id, { ...request, ...changes }, "dispatcher");
    return { ...parcel, dispatch };
  }

  describe("Amazon shipment acknowledgement (no network)", () => {
    const settings = { shipmentWritesEnabled: config.amazon.shipmentWritesEnabled, deliveryReadsEnabled: config.amazon.deliveryReadsEnabled,
      sharedClientId: config.amazon.sharedClientId, marketplaceId: config.amazon.marketplaceId };
    const details = { independentShipping: true, courier: "Test courier", carrierCode: "Other", awb: "00012345" };
    beforeEach(() => Object.assign(config.amazon, { shipmentWritesEnabled: true, deliveryReadsEnabled: true, sharedClientId: CLIENT, marketplaceId: "A21TJRUUN4KGV" }));
    afterEach(() => { Object.assign(config.amazon, settings); vi.restoreAllMocks(); });

    async function dispatchedParcel() {
      const parcel = await packedParcel();
      await parcel.dispatch();
      let packageReferenceId = "";
      await processShipmentConfirmation(CLIENT, parcel.id, "operator", details, async (_id, payload) => {
        packageReferenceId = payload.packageDetail.packageReferenceId;
        return { httpStatus: 204, requestId: "ack" };
      });
      const response = { order: { orderId: "PARCEL", salesChannel: { channelName: "AMAZON", marketplaceId: "A21TJRUUN4KGV" },
        packages: [{ packageReferenceId, trackingNumber: details.awb, packageStatus: { status: "DELIVERED" },
          packageItems: [{ orderItemId: "b", quantity: 3 }, { orderItemId: "a", quantity: 2 }] }] } };
      return { ...parcel, response };
    }

    describe("finance matches delivered orders against an INR payout and bank credit", () => {
      const original = config.amazon.settlementReadsEnabled;
      beforeEach(() => { Object.assign(config.amazon, { settlementReadsEnabled: true }); });
      afterEach(() => { Object.assign(config.amazon, { settlementReadsEnabled: original }); });
      const reportText = [
        ["settlement-id", "deposit-date", "total-amount", "currency", "transaction-type", "order-id", "amount-type", "amount-description", "amount"],
        ["S-42", "2025-06-10", "600.01", "INR", "", "", "", "", ""],
        ["S-42", "", "", "", "Order", "PARCEL", "ItemPrice", "Principal", "450.00"],
        ["S-42", "", "", "", "Order", "PARCEL", "ItemPrice", "Tax", "50.00"],
        ["S-42", "", "", "", "Order", "PARCEL", "ItemFees", "Commission", "-49.99"],
        ["S-42", "", "", "", "Order", "SECOND", "ItemPrice", "Principal", "200.00"],
        ["S-42", "", "", "", "ServiceFee", "", "OtherFee", "Account fee", "-50.00"],
      ].map((r) => r.join("\t")).join("\n");
      const report = async () => ({ documentId: "DOC-42", text: reportText });
      const bank = { amount: "600.01", creditedOn: "2025-06-11", reference: "bank001234", bankCreditVerified: true };

      async function delivered() {
        const p = await dispatchedParcel();
        await checkAmazonDelivery(CLIENT, p.id, "operations", async () => p.response);
        return p;
      }

      it("keeps batch adjustments separate and requires exact, balanced report amounts", () => {
        expect(readSettlementAmounts(reportText, "PARCEL")).toMatchObject({ grossPaise: 50000, feesPaise: -4999,
          netPaise: 45001, payoutPaise: 60001, accountAdjustmentsPaise: -5000 });
        expect(() => readSettlementAmounts(reportText.replace("600.01", "600.02"), "PARCEL")).toThrow(/do not balance/);
        expect(() => readSettlementAmounts(reportText.replace("INR", "USD"), "PARCEL")).toThrow(/INR/);
        expect(() => readSettlementAmounts(reportText.replace("-49.99", "-49.999"), "PARCEL")).toThrow(/Invalid INR/);
        expect(() => readSettlementAmounts(reportText.replace("Order\tPARCEL", "Refund\tPARCEL"), "PARCEL")).toThrow(/non-sale/);
        expect(() => readSettlementAmounts(reportText, "NOT-IN-REPORT")).toThrow(/exact order/);
      });

      it("previews without closing, then closes exactly once; settlement creates no stock, invoice, receipt or Tally posting", async () => {
        await delivered();
        const movements = fake.allItems("StockMovement");
        const preview = await previewOrderSettlement(CLIENT, "PARCEL", "REPORT42", report);
        expect(soFor("PARCEL").workflowStatus).toBe("delivered");
        expect((await previewOrderSettlement(CLIENT, "PARCEL", "REPORT42", report)).id).toBe(preview.id);
        const close = () => closeOrderSettlement(CLIENT, "PARCEL", { ...bank, evidenceId: preview.id }, "finance-user");
        const [first, second] = await Promise.all([close(), close()]);
        expect(first).toEqual(second);
        expect(soFor("PARCEL")).toMatchObject({ workflowStatus: "closed", marketplaceSettlement: { matchedBy: "finance-user",
          settlementId: "S-42", bankReference: "BANK001234", orderNetPaise: 45001, payoutPaise: 60001 } });
        expect(fake.allItems("DocTimeline").filter((e) => e.newStatus === "closed")).toHaveLength(1);
        expect(fake.allItems("AmazonMatchedPayout")).toHaveLength(1);
        expect(fake.allItems("StockMovement")).toEqual(movements);
        for (const kind of ["Invoice", "PaymentReceipt", "TallyExportBatch"]) expect(fake.allItems(kind)).toHaveLength(0);
      });

      it("does not close against a short payment, unverified credit, another seller, disputed reference or returned order", async () => {
        const p = await delivered();
        const preview = await previewOrderSettlement(CLIENT, "PARCEL", "REPORT42", report);
        const input = { ...bank, evidenceId: preview.id };
        await expect(closeOrderSettlement(CLIENT, "PARCEL", { ...input, amount: "450.01" }, "finance")).rejects.toThrow(/whole INR payout/);
        await expect(closeOrderSettlement(CLIENT, "PARCEL", { ...input, bankCreditVerified: false }, "finance")).rejects.toThrow(/verify the bank/);
        await expect(closeOrderSettlement("another-client", "PARCEL", input, "finance")).rejects.toThrow(/seller/);
        const dispute = { pk: "DISPUTE", sk: "DISPUTE", gsi1pk: `CLIENT#${CLIENT}`, gsi1sk: "MarketplaceSettlement#test",
          entityType: "MarketplaceSettlement", marketplaceName: "Amazon", settlementReference: "S-42", status: "DISPUTED" };
        await db.putItem(dispute);
        await expect(closeOrderSettlement(CLIENT, "PARCEL", input, "finance")).rejects.toThrow(/disputed/);
        await db.deleteItem(dispute.pk, dispute.sk);
        await AmazonOrder.update(p.source.id, { amazonOrderStatus: "Returned" });
        await expect(closeOrderSettlement(CLIENT, "PARCEL", input, "finance")).rejects.toThrow(/return evidence/);
        expect(soFor("PARCEL").workflowStatus).toBe("delivered");
      });

      it("allows the same credit for two orders in one payout, not for a different payout", async () => {
        await delivered();
        const preview = await previewOrderSettlement(CLIENT, "PARCEL", "REPORT42", report);
        await closeOrderSettlement(CLIENT, "PARCEL", { ...bank, evidenceId: preview.id }, "finance");
        // A second already-delivered order in the same seller account and payout.
        const first = soFor("PARCEL");
        const oldNote = fake.allItems("GoodsDispatch")[0];
        const oldJob = fake.allItems("AmazonShipmentConfirmationJob")[0];
        await db.putItem({ ...first, id: "second-so", soNumber: "SO-AMZ-SECOND", pk: "GOODS_SO#second-so", sk: "GOODS_SO#second-so",
          grandTotal: 200, externalOrderId: "SECOND", workflowStatus: "delivered", marketplaceSettlement: null,
          marketplaceDispatch: { ...first.marketplaceDispatch, id: "second-note" }, marketplaceDelivery: { ...first.marketplaceDelivery, orderId: "SECOND" } });
        await db.putItem({ pk: "MARKETPLACE_SO_REF#Amazon", sk: "SECOND", salesOrderId: "second-so" });
        await db.putItem({ ...oldNote, pk: "GOODS_DISPATCH#second-note", sk: "GOODS_DISPATCH#second-note", id: "second-note", goodsSalesOrderId: "second-so", externalOrderId: "SECOND" });
        await db.putItem({ ...oldJob, sk: "second-so", sourceId: "expired-second", orderId: "SECOND", dispatchId: "second-note", salesOrderId: "second-so" });
        const different = await previewOrderSettlement(CLIENT, "SECOND", "REPORT43", async () => ({ documentId: "DOC43", text: reportText.replaceAll("S-42", "S-43") }));
        await expect(closeOrderSettlement(CLIENT, "SECOND", { ...bank, evidenceId: different.id }, "finance")).rejects.toThrow(/already matched/);
        const correct = await previewOrderSettlement(CLIENT, "SECOND", "REPORT42", report);
        expect((await closeOrderSettlement(CLIENT, "SECOND", { ...bank, evidenceId: correct.id }, "finance")).orderNetPaise).toBe(20000);
        expect(fake.allItems("AmazonMatchedBankCredit")).toHaveLength(1);
        expect(fake.allItems("AmazonMatchedPayout")).toHaveLength(1);
      });

      it("never downloads the report when disabled or before delivery", async () => {
        await packedParcel();
        const read = vi.fn(report);
        await expect(previewOrderSettlement(CLIENT, "PARCEL", "REPORT42", read)).rejects.toThrow(/delivered order/);
        Object.assign(config.amazon, { settlementReadsEnabled: false });
        await expect(previewOrderSettlement(CLIENT, "PARCEL", "REPORT42", read)).rejects.toThrow(/disabled/);
        expect(read).not.toHaveBeenCalled();
      });
    });

    it("records one exact Amazon delivery, quantities and audit, without reducing stock or closing the order", async () => {
      const { id, response } = await dispatchedParcel();
      const read = vi.fn(async () => response);
      const originalMovements = fake.allItems("StockMovement");
      const outcome = await checkAmazonDelivery(CLIENT, id, "warehouse", read);
      expect(outcome.outcome).toBe("delivered");
      expect(await checkAmazonDelivery(CLIENT, id, "other", read)).toEqual(outcome);
      expect(read).toHaveBeenCalledTimes(1);
      expect(soFor("PARCEL")).toMatchObject({ workflowStatus: "delivered", currentOwnerRole: "treasury",
        marketplaceDelivery: { trackingNumber: details.awb, observedAt: outcome.checkedAt } });
      const note = fake.allItems("GoodsDispatch")[0];
      expect(note).toMatchObject({ shippingStatus: "delivered", status: "delivered", deliveryDate: null });
      expect(note.lines.map((line: any) => line.deliveredQty)).toEqual([2, 3]);
      expect(fake.allItems("DocTimeline").filter((entry) => entry.newStatus === "delivered")).toHaveLength(1);
      expect(fake.allItems("StockMovement")).toEqual(originalMovements);
      expect(fake.allItems("Invoice")).toHaveLength(0);
    });

    it("never guesses from order status, transit, a different parcel, partial quantities or conflicting return details", async () => {
      const { id, response } = await dispatchedParcel();
      const original = response.order.packages[0];
      const check = (order: Record<string, unknown>) => checkAmazonDelivery(CLIENT, id, "ops", async () => ({ order }));
      expect((await check({ ...response.order, packages: [], fulfillment: { fulfillmentStatus: "SHIPPED" } })).outcome).toBe("waiting");
      expect((await check({ ...response.order, packages: [{ ...original, packageStatus: { status: "IN_TRANSIT" } }] })).outcome).toBe("waiting");
      for (const packages of [[{ ...original, trackingNumber: "other" }], [{ ...original, packageReferenceId: "other" }],
        [original, original], [{ ...original, packageItems: [{ orderItemId: "a", quantity: 1 }] }],
        [{ ...original, packageStatus: { status: "DELIVERED", detailedStatus: "RETURNED_TO_SELLER" } }]]) {
        expect((await check({ ...response.order, packages })).outcome).toBe("review");
      }
      expect((await check({ ...response.order, orderId: "different" })).outcome).toBe("review");
      expect((await check({ ...response.order, salesChannel: { channelName: "AMAZON", marketplaceId: "different" } })).outcome).toBe("review");
      expect(soFor("PARCEL").workflowStatus).toBe("dispatched");
      expect(fake.allItems("DocTimeline")).toHaveLength(0);
    });

    it("retains permission errors, retries safely, and only polls an accepted shipment when live reads are enabled", async () => {
      const { id, response } = await dispatchedParcel();
      const read = vi.spyOn(amazonSpApi, "getOrderPackages").mockRejectedValueOnce(Object.assign(new Error("denied"),
        { status: 403, amazonRequestId: "request-42" })).mockResolvedValue(response);
      Object.assign(config.amazon, { deliveryReadsEnabled: false });
      await pollAmazonDeliveries(CLIENT);
      Object.assign(config.amazon, { deliveryReadsEnabled: true, shipmentWritesEnabled: false });
      await pollAmazonDeliveries("another-seller");
      expect(read).not.toHaveBeenCalled();
      await pollAmazonDeliveries(CLIENT);
      const job = fake.allItems("AmazonShipmentConfirmationJob")[0];
      expect(job.delivery.message).toContain("HTTP 403");
      expect(job.delivery.message).toContain("request-42");
      expect(soFor("PARCEL").workflowStatus).toBe("dispatched");
      await pollAmazonDeliveries(CLIENT);
      expect(read).toHaveBeenCalledTimes(1);
      expect((await checkAmazonDelivery(CLIENT, id, "operator")).outcome).toBe("delivered");
      await pollAmazonDeliveries(CLIENT);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("does not overwrite a cancellation received during the delivery lookup", async () => {
      const { id, response, source } = await dispatchedParcel();
      const result = await checkAmazonDelivery(CLIENT, id, "operator", async () => {
        await AmazonOrder.update(source.id, { amazonOrderStatus: "Cancelled" });
        await sync();
        return response;
      });
      expect(result.outcome).toBe("review");
      expect(soFor("PARCEL").workflowStatus).toBe("return_review_required");
      expect(fake.allItems("GoodsDispatch")[0].shippingStatus).toBe("dispatched");
      // The cancellation is audited (plan v1.3 §12); the delivery that lost the race is not.
      expect(fake.allItems("DocTimeline").filter((entry) => entry.newStatus === "delivered")).toHaveLength(0);
    });

    it("accepts only the receipt for this parcel, preserves item IDs, and replays without another send", async () => {
      const { id, dispatch } = await packedParcel();
      await dispatch();
      const send = vi.fn(async (_order: string, _body: AmazonShipmentPayload) => ({ httpStatus: 204, requestId: "receipt-01" }));
      const confirm = () => processShipmentConfirmation(CLIENT, id, "ops", details, send);
      const outcomes = await Promise.allSettled([confirm(), confirm()]);
      expect(outcomes.some((result) => result.status === "fulfilled")).toBe(true);
      expect((await confirm()).state).toBe("accepted");
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][1].packageDetail).toMatchObject({ carrierCode: "Other", trackingNumber: "00012345",
        orderItems: [{ orderItemId: "a", quantity: 2 }, { orderItemId: "b", quantity: 3 }] });
      expect(soFor("PARCEL")).toMatchObject({ status: "fully_dispatched", workflowStatus: "dispatched",
        shipmentConfirmation: { state: "accepted", requestId: "receipt-01" } });
      expect(fake.allItems("GoodsDispatch")[0].marketplaceConfirmationStatus).toBe("accepted");
      expect(fake.allItems("StockMovement")).toHaveLength(3);
    });

    it("retains an Amazon rejection, allows corrected tracking and uses the same package and ship date", async () => {
      const { id, dispatch } = await packedParcel();
      await dispatch();
      const bodies: AmazonShipmentPayload[] = [];
      const send = vi.fn(async (_id: string, payload: AmazonShipmentPayload) => {
        bodies.push(payload);
        if (bodies.length === 1) throw Object.assign(new Error("SP-API rejected tracking"), {
          status: 400, amazonRequestId: "bad-01", amazonError: "InvalidInput: unknown tracking number" });
        return { httpStatus: 204, requestId: "ok-02" };
      });
      expect(await processShipmentConfirmation(CLIENT, id, "ops", details, send)).toMatchObject({ state: "failed", error: "InvalidInput: unknown tracking number" });
      expect(soFor("PARCEL").workflowStatus).toBe("dispatch_failed");
      await processShipmentConfirmation(CLIENT, id, "ops", { ...details, awb: "00123456" }, send);
      expect(bodies[1].packageDetail).toEqual({ ...bodies[0].packageDetail, trackingNumber: "00123456" });
      expect(fake.allItems("AmazonShipmentConfirmationAttempt").map((a) => a.state)).toEqual(["failed", "accepted"]);
      expect(fake.allItems("GoodsDispatch")).toHaveLength(1);
      expect(fake.allItems("StockMovement")).toHaveLength(3);
    });

    it("distinguishes unknown outcomes from rejection and forbids changing an uncertain shipment", async () => {
      const { id, dispatch } = await packedParcel();
      await dispatch();
      const send = vi.fn(async () => ({ httpStatus: 200, requestId: null }));
      expect((await processShipmentConfirmation(CLIENT, id, "ops", details, send)).state).toBe("unknown");
      expect(soFor("PARCEL").workflowStatus).toBe("dispatch_requested");
      await expect(processShipmentConfirmation(CLIENT, id, "ops", { ...details, awb: "new" }, send)).rejects.toThrow(/identical package/);
      expect(send).toHaveBeenCalledTimes(1);
      const timedOut = await processShipmentConfirmation(CLIENT, id, "ops", details, async () => { throw new Error("Network timeout"); });
      expect(timedOut).toMatchObject({ state: "unknown", error: "Network timeout" });
      expect(fake.allItems("StockMovement")).toHaveLength(3);
    });

    it("never sends disabled-period jobs automatically and rejects wrong seller, cancelled or Easy Ship sources", async () => {
      const { id, source, dispatch } = await packedParcel();
      Object.assign(config.amazon, { shipmentWritesEnabled: false });
      await dispatch();
      const send = vi.spyOn(amazonSpApi, "confirmShipment").mockResolvedValue({ httpStatus: 204, requestId: null });
      await expect(processShipmentConfirmation(CLIENT, id, "ops", details)).rejects.toThrow(/disabled/);
      Object.assign(config.amazon, { shipmentWritesEnabled: true });
      await drainShipmentQueue(CLIENT);
      await expect(processShipmentConfirmation("other-client", id, "ops", details)).rejects.toThrow(/configured seller/);
      await AmazonOrder.update(source.id, { shipmentSource: { ...source.shipmentSource!, easyShip: true } });
      await expect(processShipmentConfirmation(CLIENT, id, "ops", details)).rejects.toThrow(/Unshipped/);
      await AmazonOrder.update(source.id, { amazonOrderStatus: "Cancelled" });
      await expect(processShipmentConfirmation(CLIENT, id, "ops", details)).rejects.toThrow(/Unshipped/);
      expect(send).not.toHaveBeenCalled();
    });

    it("automatically confirms an explicitly eligible new handoff once; no live Amazon calls", async () => {
      const { id, pick, pack } = await reservedParcel();
      await pick(1, 2);
      await pick(2, 3);
      const { list } = await pack();
      await requestMarketplaceDispatch(id, { reservedAt: list.reservedAt, packedAt: list.packedAt!, ...details }, "warehouse");
      const send = vi.spyOn(amazonSpApi, "confirmShipment").mockResolvedValue({ httpStatus: 204, requestId: "auto-receipt" });
      await drainShipmentQueue(CLIENT);
      await drainShipmentQueue(CLIENT);
      expect(send).toHaveBeenCalledTimes(1);
      expect(soFor("PARCEL").workflowStatus).toBe("dispatched");
    });
  });

  it("atomically dispatches once: courier, AWB, physical stock and order status agree after competing retries", async () => {
    const { dispatch, source, location, product } = await packedParcel();
    const results = await Promise.all([dispatch(), dispatch()]);
    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect(results[0].dispatch).toEqual(results[1].dispatch);
    expect((await dispatch()).changed).toBe(false);
    await expect(dispatch({ awb: "DIFFERENT" })).rejects.toThrow(/already has a dispatch/);
    const notes = fake.allItems("GoodsDispatch");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ dispatchNumber: "DSP-AMZ-PARCEL", trackingNumber: "00012345", transporterName: "Blue Dart",
      sourceLocationId: location.id, stockDebited: true, marketplaceConfirmationStatus: "pending" });
    const debits = fake.allItems("StockMovement").filter((m) => m.direction === "out");
    expect(debits.map((m) => m.quantity)).toEqual([2, 3]);
    expect(debits.every((m) => m.externalOrderId === "PARCEL" && m.marketplaceSku === "BLUE" && m.goodsDispatchId === notes[0].id)).toBe(true);
    const inventory = await availableStockByProduct(CLIENT, location.id);
    expect(inventory.onHand.get(product.id)).toBe(0);
    expect(inventory.reserved.get(product.id) ?? 0).toBe(0);
    expect(inventory.available.get(product.id)).toBe(0);
    expect(soFor("PARCEL")).toMatchObject({ workflowStatus: "dispatch_requested", marketplaceHold: "consumed" });
    expect((await AmazonOrder.get(source.id))?.amazonOrderStatus).toBe("Pending");
    expect(fake.allItems("Invoice")).toHaveLength(0);
    // Even if the movement index lags the transaction, these units do not become available again.
    const list = Movement.list;
    const lag = vi.spyOn(Movement, "list").mockImplementationOnce(async (clientId) =>
      (await list(clientId)).filter((movement) => movement.id !== debits[1].id));
    try {
      expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(0);
    } finally {
      lag.mockRestore();
    }
  });

  it("rejects missing tracking, stale packing, a dispatch hold and a stock shortage without partial writes", async () => {
    const { dispatch, location, product } = await packedParcel();
    await expect(dispatch({ courier: " " })).rejects.toThrow(/courier/);
    await expect(dispatch({ awb: "" })).rejects.toThrow(/AWB/);
    await expect(dispatch({ packedAt: "outdated" })).rejects.toThrow(/fully packed parcel/);
    const so = soFor("PARCEL");
    await db.updateItem(so.pk, so.sk, { dispatchHold: true, dispatchHoldReason: "Damaged carton" });
    await expect(dispatch()).rejects.toThrow(/Damaged carton/);
    await db.updateItem(so.pk, so.sk, { dispatchHold: false });
    await Movement.create({ clientId: CLIENT, direction: "out", sourceLocationId: location.id,
      productId: product.id, itemName: product.name, quantity: 1, reason: "Damage" });
    await expect(dispatch()).rejects.toThrow(/shortage/);
    expect(fake.allItems("GoodsDispatch")).toHaveLength(0);
    expect(fake.allItems("StockMovement").filter((m) => m.goodsDispatchId)).toHaveLength(0);
    expect(holds()[0].state).toBe("held");
    expect(soFor("PARCEL").workflowStatus).toBe("packed");
  });

  it("blocks an unpacked order and rolls back the entire dispatch when Amazon cancels at commit", async () => {
    const parcel = await reservedParcel();
    const list = await marketplacePickList(parcel.id);
    const input = { courier: "Courier", awb: "123", reservedAt: list.reservedAt, packedAt: "not-packed" };
    await expect(requestMarketplaceDispatch(parcel.id, input, "operator")).rejects.toThrow(/fully packed/);
    await parcel.pick(1, 2);
    await parcel.pick(2, 3);
    input.packedAt = (await parcel.pack()).list.packedAt!;
    const commit = db.transactReplacements;
    const spy = vi.spyOn(db, "transactReplacements").mockImplementationOnce(async (writes, checks) => {
      await AmazonOrder.update(parcel.source.id, { amazonOrderStatus: "Cancelled" });
      return commit(writes, checks);
    });
    try {
      await expect(requestMarketplaceDispatch(parcel.id, input, "operator")).rejects.toThrow(/open, seller-fulfilled/);
    } finally { spy.mockRestore(); }
    expect(fake.allItems("GoodsDispatch")).toHaveLength(0);
    expect(fake.allItems("StockMovement")).toHaveLength(1);
    await sync();
    // Picking had started: the goods are verified by the warehouse before the reservation is released (plan v1.3 §12).
    expect(holds()[0].state).toBe("held");
    expect(soFor("PARCEL")).toMatchObject({ status: "cancelled", workflowStatus: "cancel_reversal_pending" });
    await completeCancelReversal(parcel.id, {}, "warehouse");
    expect(holds()[0].state).toBe("released");
    expect(soFor("PARCEL").workflowStatus).toBe("cancelled");
  });

  it("does not treat a generic shipped feed as an AWB acknowledgement or restock a post-dispatch cancellation", async () => {
    const { source, dispatch, product, location } = await packedParcel();
    await dispatch();
    await AmazonOrder.update(source.id, { amazonOrderStatus: "Shipped" });
    expect((await sync())[0].failed).toBe(0);
    expect(soFor("PARCEL").workflowStatus).toBe("dispatch_requested");
    await AmazonOrder.update(source.id, { amazonOrderStatus: "Cancelled" });
    expect((await sync())[0].failed).toBe(0);
    expect(soFor("PARCEL").workflowStatus).toBe("return_review_required");
    expect((await availableStockByProduct(CLIENT, location.id)).onHand.get(product.id)).toBe(0);
    expect(fake.allItems("StockMovement")).toHaveLength(3);
  });

  it("saves picks by reserved line, rejects partial/stale confirmations and blocks early packing", async () => {
    const { id, pick, pack } = await reservedParcel();
    const list = await marketplacePickList(id);
    expect(list.warehouse).toBe("Mumbai");
    expect(list.lines.map((line) => [line.lineNo, line.marketplaceSku, line.quantity, line.pickedAt]))
      .toEqual([[1, "BLUE", 2, null], [2, "BLUE", 3, null]]);
    await expect(pick(1, 1)).rejects.toThrow(/full reserved quantity/);
    await expect(pick(3, 3)).rejects.toThrow(/selected line/);
    await expect(confirmMarketplaceWork(id, { action: "pick", reservedAt: "old", lineNo: 1, quantity: 2 }, "picker")).rejects.toThrow(/stale/);
    const picks = await Promise.all([pick(1, 2, "operator-A"), pick(1, 2, "operator-B")]);
    expect(picks.filter((result) => result.changed)).toHaveLength(1);
    const reloaded = await marketplacePickList(id);
    expect(reloaded.lines[0].pickedBy).toBe(picks.find((r) => r.changed)!.list.lines[0].pickedBy);
    expect(reloaded.lines[1].pickedAt).toBeNull();
    await expect(pack()).rejects.toThrow(/Pick every reserved line/);
    expect(soFor("PARCEL").workflowStatus).toBe("stock_reserved");
  });

  it("preserves concurrent independent picks and packs exactly once without stock-out, shipment or invoice", async () => {
    const { id, source, product, location, pick, pack } = await reservedParcel();
    await Promise.all([pick(1, 2), pick(2, 3)]);
    const results = await Promise.all([pack("packer-1"), pack("packer-2")]);
    expect(results.filter((result) => result.changed)).toHaveLength(1);
    const record = await marketplacePickList(id);
    expect(record.packedBy).toBe(results.find((r) => r.changed)!.list.packedBy);
    expect((await pack("another operator")).list.packedAt).toBe(record.packedAt);
    expect(soFor("PARCEL")).toMatchObject({ workflowStatus: "packed", warehouseStatus: "approved", marketplaceHold: "held" });
    expect(soFor("PARCEL").lines.every((line: any) => line.dispatchedQty === 0)).toBe(true);
    const stock = await availableStockByProduct(CLIENT, location.id);
    expect(stock.onHand.get(product.id)).toBe(5);
    expect(stock.available.get(product.id)).toBe(0);
    expect(fake.allItems("StockMovement")).toHaveLength(1);
    expect(fake.allItems("Invoice")).toHaveLength(0);
    expect(fake.allItems("GoodsDispatch")).toHaveLength(0);
    expect((await AmazonOrder.get(source.id))?.amazonOrderStatus).toBe("Pending");
    await AmazonOrder.update(source.id, { amazonOrderStatus: "Cancelled" });
    await sync();
    // A packed order that Amazon cancels keeps its stock reserved until the warehouse reversal is verified.
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(0);
    await expect(pack()).rejects.toThrow(/active stock reservation/);
    await completeCancelReversal(id, {}, "warehouse");
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(5);
    expect(holds()[0]).toMatchObject({ state: "released", packedBy: record.packedBy });
    await expect(pack()).rejects.toThrow(/active stock reservation/);
  });

  it("refuses a pack when the import changes after validation but before commit", async () => {
    const { source, pick, pack } = await reservedParcel();
    await pick(1, 2);
    await pick(2, 3);
    const commit = db.transactReplacements;
    const spy = vi.spyOn(db, "transactReplacements").mockImplementationOnce(async (writes, checks) => {
      await AmazonOrder.update(source.id, { amazonOrderStatus: "Cancelled" });
      return commit(writes, checks);
    });
    try {
      await expect(pack()).rejects.toThrow(/no longer shows an open/);
    } finally {
      spy.mockRestore();
    }
    expect(holds()[0].packedAt).toBeUndefined();
    expect(soFor("PARCEL").workflowStatus).toBe("stock_reserved");
  });

  it("rejects unreserved orders and does not pack an order whose imported quantities changed", async () => {
    await amazonOrder("NO-HOLD", "Pending", "BLUE");
    await sync();
    await expect(marketplacePickList(soFor("NO-HOLD").id)).rejects.toThrow(/active stock reservation/);
    const { id, pick, pack } = await reservedParcel();
    await pick(1, 2);
    await pick(2, 3);
    await amazonItem("PARCEL", "b", "BLUE", 4, 100);
    await expect(pack()).rejects.toThrow(/differ from the sales order/);
    expect((await marketplacePickList(id)).packedAt).toBeNull();
  });

  it("aggregates duplicate-product demand, reserves nothing on shortage and retries after receipt", async () => {
    const { location, product, receive } = await warehouseWithStock(3);
    await amazonOrder("MULTI", "Pending", "BLUE");
    await amazonItem("MULTI", "a", "BLUE", 2, 20);
    await amazonItem("MULTI", "b", "BLUE", 2, 25);
    await sync();
    const approve = () => approveMarketplaceOrder(soFor("MULTI").id, location.id, "operator");
    const short = await approve();
    expect(short.order.workflowStatus).toBe("awaiting_stock");
    expect(short.shortages).toEqual([{ productId: product.id, sku: "BLUE", required: 4, available: 3 }]);
    expect(holds()).toHaveLength(0);
    await receive(1);
    const results = await Promise.all([approve(), approve()]);
    expect(results.filter((result) => result.changed)).toHaveLength(1);
    expect(results.every((result) => result.order.workflowStatus === "stock_reserved")).toBe(true);
    expect(holds()).toHaveLength(1);
    expect(holds()[0]).toMatchObject({ reservedBy: "operator", externalOrderId: "MULTI", locationId: location.id });
    const stock = await availableStockByProduct(CLIENT, location.id);
    expect(stock.onHand.get(product.id)).toBe(4);
    expect(stock.available.get(product.id)).toBe(0);
    expect(fake.allItems("StockMovement").every((m) => m.direction === "in")).toBe(true);
    expect(fake.allItems("Invoice")).toHaveLength(0);
  });

  it("only one competing order gets the last unit; cancellation releases it exactly once", async () => {
    const { location, product } = await warehouseWithStock(1);
    const a = await amazonOrder("A", "Pending", "BLUE");
    const b = await amazonOrder("B", "Pending", "BLUE");
    await amazonItem("A", "1", "BLUE", 1, 500);
    await amazonItem("B", "1", "BLUE", 1, 500);
    await sync();
    const reserve = (id: string) => approveMarketplaceOrder(soFor(id).id, location.id, "warehouse");
    const results = await Promise.all([reserve("A"), reserve("B")]);
    expect(results.map((r) => r.order.workflowStatus).sort()).toEqual(["awaiting_stock", "stock_reserved"]);
    const winner = holds()[0].externalOrderId;
    await AmazonOrder.update(winner === "A" ? a.id : b.id, { amazonOrderStatus: "Cancelled" });
    expect((await sync())[0].failed).toBe(0);
    expect((await sync())[0].updated).toBe(0);
    expect(soFor(winner)).toMatchObject({ marketplaceHold: "released", workflowStatus: "cancelled" });
    expect(holds()).toHaveLength(1);
    expect(holds()[0].releasedBy).toBe("Amazon sync");
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(1);
    expect((await reserve(winner === "A" ? "B" : "A")).order.workflowStatus).toBe("stock_reserved");
    expect(fake.allItems("StockMovement")).toHaveLength(1);
  });

  it("uses the selected active warehouse and refuses cross-account, unmapped and Amazon-fulfilled orders", async () => {
    const { location } = await warehouseWithStock(5);
    const empty = await Location.create({ clientId: CLIENT, name: "Pune", locationType: "other_warehouse" });
    const foreign = await Location.create({ clientId: "other", name: "Other" });
    const source = await amazonOrder("LOC", "Pending", "BLUE");
    await amazonOrder("UNMAPPED", "Pending", "X");
    await sync();
    const reserve = (loc: string) => approveMarketplaceOrder(soFor("LOC").id, loc, "operator");
    await expect(reserve(foreign.id)).rejects.toThrow(/belonging to this order/);
    await expect(reserve(empty.id)).rejects.toThrow(/item details are missing/);
    await amazonItem("LOC", "1", "BLUE", 1, 500);
    expect((await reserve(empty.id)).shortages[0].available).toBe(0);
    await expect(approveMarketplaceOrder(soFor("UNMAPPED").id, location.id, "operator")).rejects.toThrow(/SKU mapping/);
    await AmazonOrder.update(source.id, { fulfilmentType: "FBA" });
    await expect(reserve(location.id)).rejects.toThrow(/seller-fulfilled/);
    expect(holds()).toHaveLength(0);
  });

  it("does not return shipped items to sellable stock before a local dispatch is reconciled", async () => {
    const { location, product } = await warehouseWithStock(2);
    const a = await amazonOrder("SHIP", "Pending", "BLUE", 100, 2);
    await amazonItem("SHIP", "1", "BLUE", 2, 100);
    await sync();
    await approveMarketplaceOrder(soFor("SHIP").id, location.id, "operator");
    await AmazonOrder.update(a.id, { amazonOrderStatus: "Shipped" });
    expect((await sync())[0].failed).toBe(0);
    expect(soFor("SHIP").workflowStatus).toBe("stock_reconciliation_required");
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(0);
    await AmazonOrder.update(a.id, { amazonOrderStatus: "Cancelled" });
    expect((await sync())[0].errors.join(" ")).toContain("return inspection");
    expect(holds()[0].state).toBe("held");
  });

  it("counts stock already reserved by B2B and refuses a stale header-only quantity", async () => {
    const { location, product } = await warehouseWithStock(5);
    const source = await amazonOrder("LATE", "Pending", "BLUE", 100, 1);
    await sync();
    await amazonItem("LATE", "1", "BLUE", 4, 100);
    const approve = () => approveMarketplaceOrder(soFor("LATE").id, location.id, "operator");
    await expect(approve()).rejects.toThrow(/differ from the sales order/);
    await AmazonOrder.update(source.id, { itemsSyncedAt: db.nowISO() });
    await sync();
    expect(soFor("LATE").lines[0].orderedQty).toBe(4);
    const goods = await import("../../models/goods-sales-order.js");
    await goods.create({ clientId: CLIENT, soNumber: "B2B", status: "confirmed", dispatchLocation: location.id,
      lines: [{ ...soFor("LATE").lines[0], productId: product.id, orderedQty: 2 }] });
    expect((await approve()).shortages[0]).toMatchObject({ required: 4, available: 3 });
    expect(holds()).toHaveLength(0);
  });
});

describe("marketplace order value and address", () => {
  const sync = () => SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
  const itemTax = async (orderId: string, itemId: string, fields: Record<string, number>) =>
    db.updateItem(`MARKETPLACE_AMAZON_ORDER_ITEM#${orderId}`, `MARKETPLACE_AMAZON_ORDER_ITEM#${orderId}#${itemId}`, fields);
  const refOf = (id: string) => [...fake.table.values()].find((i: any) => i.entityType === "MarketplaceSalesOrderRef" && i.externalOrderId === id) as any;
  /** The state left by the pricing bug: priced lines on the ref, zero on the Sales Order. */
  async function zeroOut(id: string) {
    const so = soFor(id);
    await db.updateItem(so.pk, so.sk, { grandTotal: 0, subtotal: 0, lines: so.lines.map((l: any) => ({ ...l, unitPrice: 0, enteredPrice: 0, lineTotal: 0 })) });
    await db.updateItem(refOf(id).pk, id, { pricing: 1 });
  }

  it("adds the GST Amazon reports on top of the price", async () => {
    await amazonOrder("GST", "Pending", "A", 2202.54);
    await amazonItem("GST", "1", "A", 1, 2202.54);
    await itemTax("GST", "1", { productTax: 396.46 });
    await sync();
    expect(soFor("GST").grandTotal).toBe(2599);
    expect(soFor("GST").lines[0].unitPrice).toBe(2599);
  });

  it("knows when the tax is on top and when it is already inside", () => {
    expect(SO.gstOnTopFactor(1899.05, 94.95) * 1899.05).toBeCloseTo(1994, 2);
    expect(SO.gstOnTopFactor(2599, 396.46)).toBe(1); // 18% already inside 2599
    expect(SO.gstOnTopFactor(1994, 94.95)).toBe(1); // 5% already inside 1994
    expect(SO.gstOnTopFactor(500, 0)).toBe(1);
    // Discounted line: tax is charged on the price after the discount.
    expect(SO.gstOnTopFactor(1000 - 100, 162)).toBeCloseTo(1.18, 6);
  });

  it("repairs open and shipped orders saved at zero, once, and keeps their status", async () => {
    for (const [id, status] of [["Z-OPEN", "Pending"], ["Z-SHIP", "Shipped"]]) {
      await amazonOrder(id, status, "A", 500);
      await amazonItem(id, "1", "A", 1, 500);
    }
    await sync();
    await zeroOut("Z-OPEN");
    await zeroOut("Z-SHIP");
    expect((await sync())[0]).toMatchObject({ updated: 2, failed: 0 });
    expect(soFor("Z-OPEN")).toMatchObject({ grandTotal: 500, status: "warehouse_pending" });
    expect(soFor("Z-SHIP")).toMatchObject({ grandTotal: 500, status: "fully_dispatched" });
    expect(soFor("Z-SHIP").lines[0]).toMatchObject({ dispatchedQty: 1, unitPrice: 500, lineTotal: 500 });
    expect((await sync())[0]).toMatchObject({ updated: 0, failed: 0 });
  });

  it("never re-prices an order that has a value or an invoice once work has started", async () => {
    await amazonOrder("WORKED", "Shipped", "A", 500);
    await amazonItem("WORKED", "1", "A", 1, 500);
    await amazonOrder("INVOICED", "Shipped", "A", 500);
    await amazonItem("INVOICED", "1", "A", 1, 500);
    await sync();
    const worked = soFor("WORKED");
    await db.updateItem(worked.pk, worked.sk, { grandTotal: 450 });
    await db.updateItem(refOf("WORKED").pk, "WORKED", { pricing: 1 });
    await zeroOut("INVOICED");
    await db.updateItem(soFor("INVOICED").pk, soFor("INVOICED").sk, { marketplaceInvoice: { id: "i", number: "IN-1", status: "finalized" } });
    expect((await sync())[0]).toMatchObject({ updated: 0, failed: 0 });
    expect(soFor("WORKED").grandTotal).toBe(450);
    expect(soFor("INVOICED").grandTotal).toBe(0);
  });

  it("fills the address when the marketplace sends it later, and keeps one entered by hand", async () => {
    const empty = { addressLine1: "", addressLine2: null, city: "", state: "", postalCode: "", country: "" } as any;
    const full = { ...empty, city: "Pune", state: "Maharashtra", postalCode: "411001" };
    const a = await amazonOrder("ADDR", "Pending");
    const b = await amazonOrder("HAND", "Pending");
    for (const o of [a, b]) await AmazonOrder.update(o.id, { deliveryAddress: empty });
    await sync();
    expect(soFor("ADDR").deliveryAddress).toBeNull();
    await db.updateItem(soFor("HAND").pk, soFor("HAND").sk, { deliveryAddress: "Typed by hand" });
    for (const o of [a, b]) await AmazonOrder.update(o.id, { deliveryAddress: full });
    await sync();
    expect(soFor("ADDR")).toMatchObject({ deliveryAddress: "Pune, Maharashtra, 411001", city: "Pune", state: "Maharashtra" });
    expect(soFor("HAND")).toMatchObject({ deliveryAddress: "Typed by hand", city: "Pune" });
  });
});

describe("marketplace orders → Sales Orders", () => {
  it("creates one Sales Order per Amazon order and none twice", async () => {
    await amazonOrder("402-1111111-0000001", "Pending");
    await amazonOrder("402-1111111-0000002", "Shipped");

    const first = await SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    expect(first[0]).toMatchObject({ created: 2, failed: 0 });

    const again = await SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    expect(again[0]).toMatchObject({ created: 0, updated: 0, failed: 0 });
    expect(salesOrders()).toHaveLength(2);

    const open = soFor("402-1111111-0000001");
    expect(open).toMatchObject({
      soNumber: "SO-AMZ-402-1111111-0000001",
      channel: "Amazon",
      buyerOrderNo: "402-1111111-0000001",
      customerName: "Amazon",
      status: "warehouse_pending",
      city: "Pune",
      state: "Maharashtra",
    });
    expect(open.lines[0]).toMatchObject({ sku: "AMZ-SKU-1", orderedQty: 1, dispatchedQty: 0, unitPrice: 500, gstRate: null });
    expect(open.grandTotal).toBe(500);

    const shipped = soFor("402-1111111-0000002");
    expect(shipped.status).toBe("fully_dispatched");
    expect(shipped.lines[0].dispatchedQty).toBe(1);
    expect(shipped.nextRequiredAction).toBeNull();
  });

  it("uses every item line of a multi-item order", async () => {
    await amazonOrder("402-2222222-0000001", "Pending", "A", 100, 1);
    await amazonItem("402-2222222-0000001", "item-1", "A", 2, 100);
    await amazonItem("402-2222222-0000001", "item-2", "B", 1, 250);

    await SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    const so = soFor("402-2222222-0000001");
    expect(so.lines.map((l: any) => [l.sku, l.orderedQty, l.unitPrice])).toEqual([
      ["A", 2, 100],
      ["B", 1, 250],
    ]);
    expect(so.grandTotal).toBe(450);
  });

  it("skips orders already cancelled when first seen", async () => {
    await amazonOrder("402-3333333-0000001", "Cancelled");
    const [r] = await SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    expect(r).toMatchObject({ created: 0, skipped: 1 });
    expect(salesOrders()).toHaveLength(0);
  });

  it("follows the marketplace when an open order ships or is cancelled", async () => {
    const a = await amazonOrder("402-4444444-0000001", "Pending");
    const b = await amazonOrder("402-4444444-0000002", "Pending");
    await SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);

    await AmazonOrder.update(a.id, { amazonOrderStatus: "Shipped" as any });
    await AmazonOrder.update(b.id, { amazonOrderStatus: "Cancelled" as any });
    const [r] = await SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    expect(r).toMatchObject({ updated: 2, created: 0, failed: 0 });

    const shipped = soFor("402-4444444-0000001");
    expect(shipped.status).toBe("fully_dispatched");
    expect(shipped.lines[0].dispatchedQty).toBe(1);
    expect(soFor("402-4444444-0000002").status).toBe("cancelled");
    expect(salesOrders()).toHaveLength(2);
  });

  it("does not undo work done on the Sales Order in WhizUnik", async () => {
    await amazonOrder("402-5555555-0000001", "Pending", "A", 100, 1);
    await SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    const so = soFor("402-5555555-0000001");
    await db.updateItem(so.pk, so.sk, { status: "warehouse_approved", warehouseStatus: "approved" });

    // Items arrive later with a different quantity; the order is still open.
    await amazonItem("402-5555555-0000001", "item-1", "A", 3, 100);
    await SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    const after = soFor("402-5555555-0000001");
    expect(after.status).toBe("warehouse_approved");
  });

  it("links lines to the WhizUnik product when the SKU matches", async () => {
    const p = await Product.create({ clientId: CLIENT, name: "Running Shoe White 40", sku: "AMZ-SKU-9", unitOfMeasure: "pair" } as any);
    await amazonOrder("402-6666666-0000001", "Pending", "AMZ-SKU-9");
    await SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    const line = soFor("402-6666666-0000001").lines[0];
    expect(line).toMatchObject({ productId: p.id, name: "Running Shoe White 40", unit: "pair" });
  });

  it("resumes the same multi-item SO only when every seller SKU resolves, without moving stock or creating an invoice", async () => {
    const id = "AMZ-MULTI";
    await Product.create({ clientId: CLIENT, name: "Sock", sku: "SOCK" });
    const p = await Product.create({ clientId: CLIENT, name: "Blue shoe", sku: "SHOE-B" });
    await amazonOrder(id, "Pending", "SOCK");
    await amazonItem(id, "1", "SOCK", 2, 75);
    await amazonItem(id, "2", "SELLER-B", 1, 300);
    const sync = () => SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    await sync();
    const original = soFor(id);
    expect(original.workflowStatus).toBe("sku_mapping_required");
    expect(original.lines.map((line: any) => line.marketplaceSku)).toEqual(["SOCK", "SELLER-B"]);

    await mapSku("SELLER-B", "SHOE-B", "Pending");
    expect((await Mapping.validateSku(CLIENT, "SELLER-B")).isMapped).toBe(false);
    expect((await sync())[0].unchanged).toBe(1);
    await mapSku(" seller-b ", "NO-SUCH-PRODUCT");
    expect((await sync())[0].unchanged).toBe(1);

    await mapSku("SELLER-B", "SHOE-B");
    expect((await Mapping.getMappings(CLIENT))).toHaveLength(1);
    // Mapping a SKU re-links pending orders immediately, so the sync finds nothing new.
    expect((await sync())[0]).toMatchObject({ updated: 0, created: 0, failed: 0 });
    const ready = soFor(id);
    expect(ready).toMatchObject({ id: original.id, status: "warehouse_pending", workflowStatus: "warehouse_pending",
      grandTotal: 450, stockStatus: "pending", reservedAt: null });
    expect(ready.lines[1]).toMatchObject({ productId: p.id, marketplaceSku: "SELLER-B", sku: "SHOE-B", lineTotal: 300 });
    expect((await sync())[0]).toMatchObject({ unchanged: 1, created: 0, updated: 0 });
    expect(salesOrders()).toHaveLength(1);
    expect(fake.allItems("InventoryMovement")).toHaveLength(0);
    expect(fake.allItems("Invoice")).toHaveLength(0);

    // A revoked mapping re-blocks a still-pending order, but never reopens a shipped one.
    await mapSku("SELLER-B", "SHOE-B", "Error");
    await sync();
    expect(soFor(id).workflowStatus).toBe("sku_mapping_required");
  });

  it("repairs legacy pending orders but leaves warehouse-approved and shipped orders alone", async () => {
    const p = await Product.create({ clientId: CLIENT, name: "Shoe", sku: "CAT-1" });
    await amazonOrder("OLD", "Pending", "SELL-1");
    await amazonOrder("APPROVED", "Pending", "SELL-1");
    await amazonOrder("SHIPPED", "Shipped", "SELL-1");
    const sync = () => SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
    await sync();
    const old = soFor("OLD");
    // Persist the shape from before seller SKUs and link snapshots were introduced.
    const { marketplaceSku: _unused, ...legacyLine } = old.lines[0];
    await db.updateItem(old.pk, old.sk, { lines: [legacyLine], workflowStatus: "warehouse_pending" });
    const ref = await db.getItem("MARKETPLACE_SO_REF#Amazon", "OLD");
    const { skuLinks: _links, ...legacyRef } = ref!;
    await db.putItem(legacyRef as any);
    const approved = soFor("APPROVED");
    await db.updateItem(approved.pk, approved.sk, { status: "confirmed", warehouseStatus: "approved", stockStatus: "reserved" });
    const shipped = soFor("SHIPPED");
    await mapSku("SELL-1", "CAT-1");
    // Mapping a SKU re-links pending orders immediately, so the sync finds nothing new.
    expect((await sync())[0]).toMatchObject({ updated: 0, failed: 0 });
    expect(soFor("OLD").lines[0]).toMatchObject({ marketplaceSku: "SELL-1", productId: p.id });
    expect(soFor("APPROVED").lines).toEqual(approved.lines);
    expect(soFor("SHIPPED")).toEqual(shipped);
  });

  it("reads mappings past the first 500 without including another account's links", async () => {
    for (let i = 0; i < 503; i++) {
      const owner = i === 502 ? "other" : CLIENT;
      await db.putItem({ pk: `M#${i}`, sk: `M#${i}`, gsi1pk: `CLIENT#${owner}`,
        gsi1sk: `MarketplaceAmazonSkuMapping#${String(i).padStart(4, "0")}`,
        entityType: "MarketplaceAmazonSkuMapping", channelSku: `EXT-${i}`, whizunikSku: `CAT-${i}`, status: "Mapped" });
    }
    const index = await SO.loadProductIndex(CLIENT);
    expect(index.mapped.size).toBe(502);
    expect(index.mapped.get("EXT-0")).toBe("CAT-0");
    expect(index.mapped.has("EXT-502")).toBe(false);
  });

  it("maps marketplace statuses and reads the channel setting", () => {
    expect(SO.amazonState("Pending")).toBe("open");
    expect(SO.amazonState("PartiallyShipped")).toBe("open");
    expect(SO.amazonState("Delivered")).toBe("shipped");
    expect(SO.amazonState("Canceled")).toBe("cancelled");
    expect(SO.myntraState("WORK_IN_PROGRESS")).toBe("open");
    expect(SO.myntraState("DELIVERED")).toBe("shipped");
    expect(SO.flipkartState("CANCELLED")).toBe("cancelled");
    expect(SO.enabledChannels(undefined)).toEqual(["Amazon"]);
    expect(SO.enabledChannels("amazon, myntra")).toEqual(["Amazon", "Myntra"]);
    expect(SO.enabledChannels("none")).toEqual([]);
  });
});

describe("one shared Amazon account", () => {
  const OTHER = "user-2";
  const before = config.amazon.sharedClientId;
  afterEach(() => { Object.assign(config.amazon, { sharedClientId: before }); });
  const sync = () => SO.syncMarketplaceSalesOrders(CLIENT, ["Amazon"]);
  const share = (id: string | null) => Object.assign(config.amazon, { sharedClientId: id });

  /** The main account's Amazon order whose Sales Order was first saved by another user's sync. */
  async function savedByOther(orderId: string, status = "Pending") {
    const order = await amazonOrder(orderId, status, "BLUE");
    await amazonItem(orderId, "1", "BLUE", 1, 500);
    await sync();
    const so = soFor(orderId);
    await db.updateItem(so.pk, so.sk, { clientId: OTHER, gsi1pk: `CLIENT#${OTHER}` });
    await db.updateItem(`MARKETPLACE_AMAZON_ORDER_ITEM#${orderId}`, `MARKETPLACE_AMAZON_ORDER_ITEM#${orderId}#1`, { clientId: OTHER });
    return { id: so.id as string, order };
  }
  async function stock() {
    const location = await Location.create({ clientId: CLIENT, name: "Central" });
    const product = await Product.create({ clientId: CLIENT, name: "Blue shoe", sku: "BLUE" });
    await Movement.create({ clientId: CLIENT, productId: product.id, itemName: product.name, direction: "in", quantity: 5,
      status: "confirmed", destinationLocationId: location.id });
    return { location, product };
  }

  it("moves an order saved under another user, which can then reserve the main warehouse's stock", async () => {
    share(null);
    const { location, product } = await stock();
    const { id } = await savedByOther("AMZ-1");
    await savedByOther("AMZ-2", "Shipped");
    await expect(approveMarketplaceOrder(id, location.id, "ops")).rejects.toThrow(/belonging to this order's account/);
    share(CLIENT);
    expect((await sync())[0].errors).toEqual([]);
    expect(salesOrders()).toHaveLength(2);
    expect(soFor("AMZ-1")).toMatchObject({ id, clientId: CLIENT, gsi1pk: `CLIENT#${CLIENT}`, status: "warehouse_pending", workflowStatus: "warehouse_pending" });
    expect(soFor("AMZ-2")).toMatchObject({ clientId: CLIENT, status: "fully_dispatched" });
    const { order } = await approveMarketplaceOrder(id, location.id, "ops");
    expect(order).toMatchObject({ workflowStatus: "stock_reserved", dispatchLocation: location.id });
    expect((await availableStockByProduct(CLIENT, location.id)).available.get(product.id)).toBe(4);
    // Later syncs leave it alone.
    const saved = { ...soFor("AMZ-1") };
    await sync();
    expect(soFor("AMZ-1")).toEqual(saved);
  });

  it("changes nothing while no shared account is set", async () => {
    share(null);
    await stock();
    await savedByOther("AMZ-1");
    await sync();
    expect(soFor("AMZ-1").clientId).toBe(OTHER);
  });

  it("does not move an order with reserved stock or an invoice", async () => {
    share(null);
    await stock();
    const held = await savedByOther("AMZ-1");
    const invoiced = await savedByOther("AMZ-2");
    const key = (id: string) => { const so = salesOrders().find((row) => row.id === id); return [so.pk, so.sk] as const; };
    await db.updateItem(...key(held.id), { marketplaceHold: "held" });
    await db.updateItem(...key(invoiced.id), { marketplaceInvoice: { id: "i", number: "IN-1", status: "generated" } });
    share(CLIENT);
    await sync();
    expect(["AMZ-1", "AMZ-2"].map((id) => soFor(id).clientId)).toEqual([OTHER, OTHER]);
  });

  it("follows a cancellation of an order that was saved under another user", async () => {
    share(null);
    await stock();
    const { order } = await savedByOther("AMZ-1");
    await AmazonOrder.update(order.id, { amazonOrderStatus: "Cancelled" as any });
    share(CLIENT);
    expect((await sync())[0]).toMatchObject({ failed: 0, errors: [] });
    expect(soFor("AMZ-1")).toMatchObject({ clientId: CLIENT, status: "cancelled" });
  });
});

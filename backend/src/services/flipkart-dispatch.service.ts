/**
 * Flipkart label and Ready to Dispatch from WhizUnik, the Flipkart counterpart of Amazon Easy Ship:
 *
 *   packed in WhizUnik ─► Generate label (Flipkart pack call: Flipkart issues its invoice and the label)
 *   ─► Flipkart's invoice imported ─► packing slip uploaded ─► Mark Ready to Dispatch ─► Flipkart's courier
 *   picks up ─► Flipkart shows it shipped ─► dispatch note and stock deduction (flipkart-order-flow).
 *
 * Both calls change the order on Flipkart, so they run only when FLIPKART_ENABLE_WRITES=true and only
 * when a user asks. Before each call the shipment's live status is read from Flipkart, so a label
 * already generated (here or on Seller Hub) is never requested twice.
 */
import { config } from "../config.js";
import { PACKED_WORKFLOW_STATES, type GoodsSalesOrder } from "../models/goods-sales-order.js";
import { MarketplaceConflict, mutateOrder, orderTimeline, readAmazonOrder } from "./marketplace-order-store.js";
import { syncOrderTasks } from "./marketplace-action-center.js";
import * as FlipkartApi from "./flipkart-api.service.js";
import { importFlipkartInvoiceNow, liveFlipkartReader, shipmentStatus } from "./flipkart-order-flow.service.js";

export interface FlipkartDispatchApi {
  liveItems: (orderItemIds: string[]) => Promise<{ orderItemId: string; status: string; quantity: number; hold: boolean }[]>;
  packInfo: typeof FlipkartApi.shipmentPackInfo;
  pack: typeof FlipkartApi.packShipment;
  readyToDispatch: typeof FlipkartApi.markReadyToDispatch;
  invoice: typeof FlipkartApi.shipmentInvoice;
}

export const liveDispatchApi: FlipkartDispatchApi = {
  liveItems: async (ids) => (await FlipkartApi.shipmentsByOrderItems(ids)).flatMap((shipment) => (shipment.orderItems ?? [])
    .filter((item) => ids.includes(item.orderItemId))
    .map((item) => ({ orderItemId: item.orderItemId, status: String(item.status).toUpperCase(), quantity: Number(item.quantity) || 1,
      hold: shipment.hold === true }))),
  packInfo: FlipkartApi.shipmentPackInfo,
  pack: FlipkartApi.packShipment,
  readyToDispatch: FlipkartApi.markReadyToDispatch,
  invoice: FlipkartApi.shipmentInvoice,
};

const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

function assertLiveFlipkart(so: GoodsSalesOrder) {
  if (so.channel !== "Flipkart" || !so.flipkart || so.demo) throw new MarketplaceConflict("Only live Flipkart orders are packed on Flipkart");
  if (!config.flipkart.enableWrites) throw new MarketplaceConflict("Changing orders on Flipkart from WhizUnik is switched off: do it on Flipkart Seller Hub");
  if (so.status === "cancelled") throw new MarketplaceConflict("The order is cancelled");
  if (so.marketplaceHold !== "held" || !PACKED_WORKFLOW_STATES.includes(so.workflowStatus ?? "")) {
    throw new MarketplaceConflict("Complete pick & pack in WhizUnik first");
  }
}

/** Flipkart's current status of the shipment; also stored on the order when it moved. */
async function liveStatus(so: GoodsSalesOrder, api: FlipkartDispatchApi) {
  const items = await api.liveItems(so.flipkart!.itemIds);
  if (!items.length) throw new MarketplaceConflict("Flipkart did not return this shipment; run a Flipkart sync and try again");
  if (items.some((item) => item.hold)) throw new MarketplaceConflict("Flipkart has put this shipment on hold");
  const status = shipmentStatus(items.map((item) => item.status));
  if (status === "CANCELLED") throw new MarketplaceConflict("Flipkart shows this shipment cancelled");
  return { status, items };
}

async function storeFlipkart(soId: string, change: Partial<NonNullable<GoodsSalesOrder["flipkart"]>>, note: string, actor: string) {
  await mutateOrder(soId, (current, now) => current.flipkart ? {
    patch: { flipkart: { ...current.flipkart, ...change, statusAt: change.status && change.status !== current.flipkart.status ? now : current.flipkart.statusAt } },
    writes: [orderTimeline(current, now, note, { actor })],
  } : null);
}

/**
 * Generate the Flipkart label for a packed order: one pack call with the parcel size and weight from
 * pick & pack and the GST rate of every line. Flipkart issues its invoice with the label.
 */
export async function generateFlipkartLabel(soId: string, actor: string, api: FlipkartDispatchApi = liveDispatchApi): Promise<GoodsSalesOrder> {
  const so = await readAmazonOrder(soId);
  assertLiveFlipkart(so);
  const fk = so.flipkart!;
  const { status, items } = await liveStatus(so, api);
  if (status !== "APPROVED") {
    // Already generated (here or on Seller Hub): record what Flipkart shows instead of asking again.
    if (status !== fk.status) await storeFlipkart(soId, { status }, `Flipkart already shows the shipment ${status}; no new label requested.`, actor);
    const after = await readAmazonOrder(soId);
    await syncOrderTasks(after, actor);
    return after;
  }
  const parcel = so.pickPack;
  if (!parcel?.weightGrams || !parcel.lengthCm || !parcel.widthCm || !parcel.heightCm) {
    throw new MarketplaceConflict("The parcel's weight and size from pick & pack are needed for the Flipkart label");
  }
  const taxItems = so.lines.map((line, index) => {
    const orderItemId = fk.itemIds[index];
    if (!orderItemId) throw new MarketplaceConflict(`Line ${index + 1} is not linked to a Flipkart order item; run a Flipkart sync`);
    if (line.gstRate === null || line.gstRate === undefined) {
      throw new MarketplaceConflict(`GST rate missing for ${line.sku ?? `line ${index + 1}`}: set it on the catalogue product first`);
    }
    return { orderItemId, quantity: items.find((item) => item.orderItemId === orderItemId)?.quantity ?? line.orderedQty, taxRate: Number(line.gstRate) };
  });
  const info = await api.packInfo(fk.shipmentId);
  const locationId = info.locationId ?? config.flipkart.locationId;
  if (!locationId) throw new MarketplaceConflict("Flipkart did not give the shipment's dispatch location");
  // A multi-parcel shipment uses the largest parcel's size for every sub-shipment, as Flipkart asks.
  const subShipments = info.subShipmentIds.map((subShipmentId) => ({ subShipmentId, lengthCm: parcel.lengthCm!, breadthCm: parcel.widthCm!,
    heightCm: parcel.heightCm!, weightKg: Math.round((parcel.weightGrams! / Math.max(1, info.subShipmentIds.length)) / 10) / 100 }));

  let result: FlipkartApi.FlipkartShipmentResult;
  try {
    result = await api.pack({ shipmentId: fk.shipmentId, orderId: fk.orderId, locationId, invoiceDate: todayIst(), taxItems, subShipments });
  } catch (err: any) {
    result = { shipmentId: fk.shipmentId, ok: false, errorCode: "REQUEST_FAILED", errorMessage: err?.message ?? String(err) };
  }
  const now = new Date().toISOString();
  const error = result.ok ? null : [result.errorCode, result.errorMessage].filter(Boolean).join(": ");
  await storeFlipkart(soId, { label: { requestedAt: now, requestedBy: actor, error }, ...(result.ok ? { status: "PACKING_IN_PROGRESS" } : {}) },
    result.ok
      ? `Flipkart label requested from WhizUnik (${parcel.weightGrams} g, ${parcel.lengthCm}×${parcel.widthCm}×${parcel.heightCm} cm). ` +
        "Flipkart is generating the label and its invoice."
      : `Flipkart refused the label: ${error}.`, actor);
  const after = await readAmazonOrder(soId);
  await syncOrderTasks(after, actor);
  if (!result.ok) throw new MarketplaceConflict(`Flipkart refused the label: ${error}`);
  return after;
}

/**
 * Mark a labelled order Ready to Dispatch on Flipkart. Like the Easy Ship pickup, it needs the invoice
 * and the packing slip first.
 */
export async function markFlipkartReadyToDispatch(soId: string, actor: string, api: FlipkartDispatchApi = liveDispatchApi): Promise<GoodsSalesOrder> {
  let so = await readAmazonOrder(soId);
  assertLiveFlipkart(so);
  const fk = so.flipkart!;
  if (!so.packingSlip || so.packingSlip.verification === "rejected") throw new MarketplaceConflict("Upload the packing slip first");
  const { status } = await liveStatus(so, api);
  if (status !== fk.status) await storeFlipkart(soId, { status }, `Flipkart status: ${fk.status} → ${status}.`, actor);
  if (status === "READY_TO_DISPATCH" || ["SHIPPED", "PICKUP_COMPLETE", "DELIVERED"].includes(status)) {
    so = await readAmazonOrder(soId);
    await syncOrderTasks(so, actor);
    return so;
  }
  if (status !== "PACKED") throw new MarketplaceConflict(`Flipkart shows the shipment ${status}: generate the label and wait until Flipkart shows it packed`);
  if (!so.marketplaceInvoice) {
    await importFlipkartInvoiceNow(soId, actor, { invoice: api.invoice });
    so = await readAmazonOrder(soId);
    if (!so.marketplaceInvoice) throw new MarketplaceConflict("Flipkart's invoice is not available yet; try again in a few minutes");
  }
  const info = await api.packInfo(fk.shipmentId);
  const locationId = info.locationId ?? config.flipkart.locationId;
  if (!locationId) throw new MarketplaceConflict("Flipkart did not give the shipment's dispatch location");
  let result: FlipkartApi.FlipkartShipmentResult;
  try {
    result = await api.readyToDispatch(fk.shipmentId, locationId);
  } catch (err: any) {
    result = { shipmentId: fk.shipmentId, ok: false, errorCode: "REQUEST_FAILED", errorMessage: err?.message ?? String(err) };
  }
  const now = new Date().toISOString();
  const error = result.ok ? null : [result.errorCode, result.errorMessage].filter(Boolean).join(": ");
  await storeFlipkart(soId, { readyToDispatch: { requestedAt: now, requestedBy: actor, error }, ...(result.ok ? { status: "READY_TO_DISPATCH" } : {}) },
    result.ok ? "Marked Ready to Dispatch on Flipkart from WhizUnik. Flipkart's courier will pick the parcel up."
      : `Flipkart refused Ready to Dispatch: ${error}.`, actor);
  so = await readAmazonOrder(soId);
  await syncOrderTasks(so, actor);
  if (!result.ok) throw new MarketplaceConflict(`Flipkart refused Ready to Dispatch: ${error}`);
  return so;
}

/** The Flipkart label (with Flipkart's invoice) of a labelled order, as a PDF. Read-only. */
export async function flipkartLabelPdf(soId: string, read: (shipmentId: string) => Promise<Buffer> = FlipkartApi.shipmentLabelPdf) {
  const so = await readAmazonOrder(soId);
  if (so.channel !== "Flipkart" || !so.flipkart) throw new MarketplaceConflict("Only Flipkart orders have a Flipkart label");
  if (["APPROVED", "PACKING_IN_PROGRESS", "CANCELLED", ""].includes(String(so.flipkart.status).toUpperCase())) {
    throw new MarketplaceConflict("Flipkart has not generated the label yet");
  }
  return { pdf: await read(so.flipkart.shipmentId), fileName: `Flipkart-label-${so.externalOrderId ?? so.soNumber}.pdf` };
}

export { liveFlipkartReader };

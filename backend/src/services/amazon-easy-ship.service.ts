/**
 * Amazon Easy Ship lifecycle after the warehouse has reserved and packed an order
 * (plan v1.3 §6, §9, §10, §12).
 *
 *   packing slip (Ecommerce) ─┐
 *   invoice IN-n (automatic) ─┼→ Easy Ship dispatch task → pickup scheduled (API, else manual in
 *   picked & packed ──────────┘   Seller Central) → pickup confirmed (stock-out) → tracking → delivered
 *
 * - The Easy Ship dispatch task is created only when the warehouse work and both documents exist.
 * - Pickup scheduling is tried through the Amazon API when it is enabled; otherwise, or when the
 *   API fails, the task goes to the Ecommerce employee for manual scheduling in Seller Central.
 * - Stock leaves the books when Dispatch confirms the pickup, never because Amazon reports a
 *   status. If Amazon is ahead, Dispatch is asked to confirm.
 * - Shipment tracking follows Amazon's EasyShipShipmentStatus and is written to the order timeline.
 */
import * as db from "../dynamodb.js";
import { config } from "../config.js";
import * as AmazonOrder from "../models/marketplace-amazon-order.js";
import { addEntry } from "../models/doc-timeline.js";
import {
  easyShipRank, PACKED_WORKFLOW_STATES,
  type EasyShipState, type EasyShipTrackingStatus, type GoodsSalesOrder, type GoodsSalesOrderLine,
} from "../models/goods-sales-order.js";
import type { GoodsDispatch } from "../models/goods-dispatch.js";
import { marketplaceHoldsPk } from "./stock-availability.js";
import { amazonSpApi, spApiBody } from "./amazon-spapi.service.js";
import {
  applyAmazonTerminalState, completeCancelReversal, isDemoOrder, isEasyShipSource, requestMarketplaceDispatch, WarehouseConflict,
} from "./marketplace-warehouse.service.js";
import { MarketplaceConflict, mutateOrder, nextTimestamp, orderTimeline, readAmazonOrder } from "./marketplace-order-store.js";
import { syncOrderTasks } from "./marketplace-action-center.js";
import { clearOrderException, raiseOrderException } from "./marketplace-exceptions.js";
import { generateMarketplaceInvoice, reverseInvoiceForCancellation, type InvoiceDeps } from "./marketplace-invoice.service.js";
import { openReturnRequest, quarantineLocation } from "./amazon-return-workflow.service.js";
import { importFlipkartInvoiceNow } from "./flipkart-order-flow.service.js";

export const TRACKING_LABEL: Record<EasyShipTrackingStatus, string> = {
  ready_for_pickup: "Ready for pickup", pickup_scheduled: "Pickup scheduled", picked_up: "Picked up",
  in_transit: "In transit", out_for_delivery: "Out for delivery", delivered: "Delivered", delivery_exception: "Delivery exception",
};

/** Amazon's EasyShipShipmentStatus (Orders API) mapped to the tracking steps of the plan. */
export const AMAZON_TRACKING_STATUS: Record<string, EasyShipTrackingStatus> = {
  PendingSchedule: "ready_for_pickup",
  PendingPickUp: "pickup_scheduled", PendingDropOff: "pickup_scheduled",
  PickedUp: "picked_up", DroppedOff: "picked_up",
  AtOriginFC: "in_transit", AtDestinationFC: "in_transit",
  OutForDelivery: "out_for_delivery",
  Delivered: "delivered",
  RejectedByBuyer: "delivery_exception", Undeliverable: "delivery_exception", ReturningToSeller: "delivery_exception",
  ReturnedToSeller: "delivery_exception", Lost: "delivery_exception", Damaged: "delivery_exception",
};
/** Statuses that mean the parcel is coming back to the seller: they start the return workflow. */
const RETURNING_TO_SELLER = new Set(["RejectedByBuyer", "Undeliverable", "ReturningToSeller", "ReturnedToSeller"]);

export interface DocumentStore { store?: (key: string, body: Buffer, contentType: string) => Promise<unknown> }
export type EasyShipDeps = InvoiceDeps & DocumentStore;

const cleanText = (value: unknown, limit = 300) => (typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : null);

/** Pickup slot time as the warehouse reads it (India time). */
function slotTime(value: string | null | undefined): string {
  const time = Date.parse(String(value ?? ""));
  if (!Number.isFinite(time)) return "time not given";
  return `${new Date(time).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })} IST`;
}

// ── Packing slip (plan §6) ───────────────────────────────────────────────────

export interface PackingSlipFile { buffer: Buffer; fileName: string; contentType: string; size: number }
const SLIP_TYPES = new Set(["application/pdf", "image/png", "image/jpeg"]);

function assertSlipAllowed(so: GoodsSalesOrder) {
  if (so.channel !== "Amazon" && so.channel !== "Flipkart") throw new MarketplaceConflict(`${so.channel} orders have no packing slip step`);
  if (so.status === "cancelled") throw new MarketplaceConflict("The order is cancelled");
  if (so.marketplaceHold === "consumed" || so.marketplaceHold === "released") {
    throw new MarketplaceConflict("The parcel has already left the warehouse; its packing slip can no longer be changed");
  }
}

/** The Ecommerce employee uploads the Amazon packing slip against the Sales Order. The file goes to private S3. */
export async function uploadPackingSlip(soId: string, file: PackingSlipFile, actor: string, deps: EasyShipDeps): Promise<GoodsSalesOrder> {
  if (!SLIP_TYPES.has(file.contentType)) throw new MarketplaceConflict("Upload the packing slip as a PDF, PNG or JPEG file");
  if (!file.size || file.size > 10 * 1024 * 1024) throw new MarketplaceConflict("The packing slip must be between 1 byte and 10 MB");
  if (!deps.store) throw new Error("Document storage is not configured");
  const so = await readAmazonOrder(soId);
  assertSlipAllowed(so);
  const safeName = file.fileName.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80) || "packing-slip";
  const key = `marketplace/${so.clientId}/packing-slips/${so.id}/${Date.now()}-${safeName}`;
  await deps.store(key, file.buffer, file.contentType);
  await mutateOrder(soId, (current, now) => {
    assertSlipAllowed(current);
    return {
      patch: { packingSlip: { key, fileName: file.fileName.slice(0, 120), contentType: file.contentType, size: file.size,
        uploadedAt: now, uploadedBy: actor, verification: "pending", verifiedAt: null, verifiedBy: null, note: null } },
      writes: [orderTimeline(current, now, `${current.channel} packing slip "${file.fileName.slice(0, 120)}" uploaded to private storage` +
        `${current.packingSlip ? " (replaces the earlier slip)" : ""}. Verification pending.`, { kind: "attachment", actor })],
    };
  });
  return advanceOrder(soId, actor, deps);
}

/** The packing slip is checked against the parcel: verified or rejected (a rejected slip must be uploaded again). */
export async function verifyPackingSlip(soId: string, decision: "verified" | "rejected", note: string | null, actor: string, deps: EasyShipDeps = {}) {
  if (decision !== "verified" && decision !== "rejected") throw new MarketplaceConflict("Decision must be verified or rejected");
  await mutateOrder(soId, (so, now) => {
    if (!so.packingSlip) throw new MarketplaceConflict("No packing slip has been uploaded for this order");
    assertSlipAllowed(so);
    if (so.packingSlip.verification === decision) return null;
    return {
      patch: { packingSlip: { ...so.packingSlip, verification: decision, verifiedAt: now, verifiedBy: actor, note: cleanText(note) } },
      writes: [orderTimeline(so, now, `Packing slip ${decision} by ${actor}${cleanText(note) ? `: ${cleanText(note)}` : ""}.`, { actor })],
    };
  });
  return advanceOrder(soId, actor, deps);
}

export async function packingSlipFile(soId: string) {
  const so = await readAmazonOrder(soId);
  if (!so.packingSlip) throw new MarketplaceConflict("No packing slip has been uploaded for this order");
  return { key: so.packingSlip.key, fileName: so.packingSlip.fileName, contentType: so.packingSlip.contentType };
}

// ── Easy Ship dispatch task (plan §9) ────────────────────────────────────────

/**
 * Move the order to its next automatic step. Safe to call after every change:
 * the invoice is generated once the order is packed, and the Easy Ship dispatch task is
 * created once the order is packed, invoiced and has its packing slip.
 */
export async function advanceOrder(soId: string, actor: string, deps: EasyShipDeps = {}, api: SchedulingApi = liveSchedulingApi): Promise<GoodsSalesOrder> {
  let so = await readAmazonOrder(soId);
  if (so.channel === "Flipkart") {
    // Flipkart issues the invoice when the label is generated on Seller Hub; import it if it is already there.
    if (so.status !== "cancelled" && PACKED_WORKFLOW_STATES.includes(so.workflowStatus ?? "") && !so.marketplaceInvoice) {
      try {
        await importFlipkartInvoiceNow(soId, actor);
      } catch (err) {
        console.error(`[flipkart] ${so.soNumber}: invoice import after packing failed`, err);
      }
      so = await readAmazonOrder(soId);
    }
    await syncOrderTasks(so, actor);
    return so;
  }
  if (so.status !== "cancelled" && PACKED_WORKFLOW_STATES.includes(so.workflowStatus ?? "") && !so.marketplaceInvoice) {
    try {
      await generateMarketplaceInvoice(soId, actor, deps);
    } catch (err) {
      // An incomplete product master is recorded on the order and shown to Finance; it must not hide the rest.
      if (!(err instanceof MarketplaceConflict)) throw err;
    }
    so = await readAmazonOrder(soId);
  }
  const documentsComplete = so.marketplaceInvoice && so.marketplaceInvoice.status !== "cancelled" &&
    so.packingSlip && so.packingSlip.verification !== "rejected";
  if (so.status !== "cancelled" && so.workflowStatus === "packed" && so.marketplaceHold === "held" && !so.easyShip && documentsComplete) {
    const source = await AmazonOrder.findByAmazonOrderId(so.clientId, so.externalOrderId!);
    if (isEasyShipSource(source)) {
      await mutateOrder(soId, (current, now) => {
        if (current.easyShip || current.workflowStatus !== "packed" || current.marketplaceHold !== "held") return null;
        const easyShip: EasyShipState = {
          taskCreatedAt: now, status: "ready_for_pickup", scheduling: "pending", apiError: null, slotId: null, slotStart: null, slotEnd: null,
          scheduledPackageId: null, trackingId: null, carrier: null, scheduledAt: null, scheduledBy: null,
          pickupConfirmedAt: null, pickupConfirmedBy: null, amazonStatus: null, amazonStatusAt: null,
          events: [{ status: "ready_for_pickup", at: now, source: "whizunik", detail: "Warehouse processing and documents complete" }],
        };
        return {
          patch: { easyShip, workflowStatus: "ready_for_pickup", currentOwnerRole: "dispatch", nextRequiredAction: "Schedule the Easy Ship pickup" },
          writes: [orderTimeline(current, now, "Easy Ship dispatch task created: order packed, packing slip uploaded and invoice generated. Ready for pickup.",
            { prevStatus: "packed", newStatus: "ready_for_pickup", actor })],
        };
      });
      so = await scheduleEasyShipPickup(soId, actor, api);
      // The pickup may already have been scheduled, or even collected, directly on Amazon.
      if (source?.easyShipStatus) so = (await applyEasyShipStatus(soId, source.easyShipStatus, so.clientId)) ?? so;
    }
  }
  await syncOrderTasks(so, actor);
  return so;
}

export interface SchedulingApi {
  listSlots: typeof amazonSpApi.listEasyShipSlots;
  createPackage: typeof amazonSpApi.createEasyShipPackage;
}
const liveSchedulingApi: SchedulingApi = {
  listSlots: (input, clientId) => amazonSpApi.listEasyShipSlots(input, clientId),
  createPackage: (input, clientId) => amazonSpApi.createEasyShipPackage(input, clientId),
};

/**
 * Try to schedule the pickup through the Amazon Easy Ship API. When the API is not enabled,
 * offers no slot or fails, the task is assigned to the Ecommerce employee for manual
 * scheduling in Seller Central.
 */
export async function scheduleEasyShipPickup(soId: string, actor: string, api: SchedulingApi = liveSchedulingApi): Promise<GoodsSalesOrder> {
  const so = await readAmazonOrder(soId);
  if (!so.easyShip || so.easyShip.status !== "ready_for_pickup") return so;
  const assignManually = async (reason: string, failed: boolean) => {
    const { order } = await mutateOrder(soId, (current, now) => {
      const state = current.easyShip;
      if (!state || state.status !== "ready_for_pickup") return null;
      if (state.scheduling === "manual_required" && state.apiError === reason) return null;
      return {
        patch: { easyShip: { ...state, scheduling: "manual_required", apiError: reason }, currentOwnerRole: "ecommerce",
          nextRequiredAction: "Schedule the Easy Ship pickup in Seller Central and record it in WhizUnik" },
        writes: [orderTimeline(current, now, `Easy Ship pickup was not scheduled through the Amazon API (${reason}). ` +
          "Assigned to the Ecommerce employee for manual scheduling in Seller Central.", { actor })],
      };
    });
    if (failed) {
      await raiseOrderException({ clientId: so.clientId, order: so.externalOrderId!, reason: "PickupSchedulingFailure",
        message: `${so.soNumber}: ${reason}`, owner: "Ecommerce" });
    }
    await syncOrderTasks(order, actor);
    return order;
  };
  if (!config.amazon.easyShipSchedulingEnabled || config.amazon.sharedClientId !== so.clientId) {
    return assignManually("API scheduling is not enabled for this seller account", false);
  }
  const parcel = so.pickPack;
  if (!parcel?.weightGrams || !parcel.lengthCm || !parcel.widthCm || !parcel.heightCm) {
    return assignManually("package weight and dimensions were not recorded at packing", false);
  }
  const source = await AmazonOrder.findByAmazonOrderId(so.clientId, so.externalOrderId!);
  const marketplaceId = source?.shipmentSource?.marketplaceId || config.amazon.marketplaceId;
  let scheduled: { slotId: string; start: string | null; end: string | null; packageId: string | null; trackingId: string | null };
  try {
    const slots = spApiBody(await api.listSlots({ amazonOrderId: so.externalOrderId!, marketplaceId,
      weightGrams: parcel.weightGrams, lengthCm: parcel.lengthCm, widthCm: parcel.widthCm, heightCm: parcel.heightCm }, so.clientId));
    const offered = (Array.isArray(slots.timeSlots) ? slots.timeSlots : [])
      .filter((slot: any) => slot?.slotId)
      .sort((a: any, b: any) => String(a.startTime ?? "").localeCompare(String(b.startTime ?? "")));
    if (!offered.length) return assignManually("Amazon offered no pickup slot", true);
    const slot = offered[0];
    const created = spApiBody(await api.createPackage({ amazonOrderId: so.externalOrderId!, marketplaceId,
      slot: { slotId: String(slot.slotId), startTime: slot.startTime, endTime: slot.endTime, handoverMethod: slot.handoverMethod } }, so.clientId));
    const confirmed = created.packageTimeSlot ?? slot;
    scheduled = { slotId: String(confirmed.slotId ?? slot.slotId), start: confirmed.startTime ?? slot.startTime ?? null,
      end: confirmed.endTime ?? slot.endTime ?? null, packageId: created.scheduledPackageId?.packageId ?? null,
      trackingId: created.trackingDetails?.trackingId ?? null };
  } catch (err: any) {
    return assignManually(String(err?.message ?? err).slice(0, 200), true);
  }
  const { order } = await mutateOrder(soId, (current, now) => {
    const state = current.easyShip;
    if (!state || state.status !== "ready_for_pickup") return null;
    const detail = `Slot ${slotTime(scheduled.start)} to ${slotTime(scheduled.end)}${scheduled.trackingId ? `, tracking ${scheduled.trackingId}` : ""}`;
    return {
      patch: { workflowStatus: "pickup_scheduled", currentOwnerRole: "dispatch", nextRequiredAction: "Hand the parcel to Amazon and confirm the Easy Ship pickup",
        easyShip: { ...state, status: "pickup_scheduled", scheduling: "api", apiError: null, slotId: scheduled.slotId, slotStart: scheduled.start,
          slotEnd: scheduled.end, scheduledPackageId: scheduled.packageId, trackingId: scheduled.trackingId, carrier: "Amazon Easy Ship",
          scheduledAt: now, scheduledBy: actor, events: [...state.events, { status: "pickup_scheduled", at: now, source: "amazon_api", detail }] } },
      writes: [orderTimeline(current, now, `Easy Ship pickup scheduled through the Amazon API. ${detail}.`,
        { prevStatus: "ready_for_pickup", newStatus: "pickup_scheduled", actor })],
    };
  });
  await clearOrderException(so.clientId, so.externalOrderId!, ["PickupSchedulingFailure"], "Pickup scheduled through the Amazon API", actor);
  await syncOrderTasks(order, actor);
  return order;
}

export interface ManualPickup { slotStart: string; slotEnd?: string | null; trackingId: string; carrier?: string | null; note?: string | null }

function isoTime(value: unknown, label: string): string {
  const time = Date.parse(String(value ?? ""));
  if (!Number.isFinite(time)) throw new MarketplaceConflict(`Enter a valid ${label}`);
  return new Date(time).toISOString();
}

/** The Ecommerce employee records the pickup that was scheduled in Seller Central. */
export async function recordManualPickup(soId: string, input: ManualPickup, actor: string): Promise<GoodsSalesOrder> {
  const slotStart = isoTime(input.slotStart, "pickup date and time");
  const slotEnd = input.slotEnd ? isoTime(input.slotEnd, "pickup slot end time") : null;
  if (slotEnd && slotEnd < slotStart) throw new MarketplaceConflict("The pickup slot cannot end before it starts");
  const trackingId = cleanText(input.trackingId, 100);
  if (!trackingId || /[\u0000-\u001f\u007f]/.test(trackingId)) throw new MarketplaceConflict("Enter the Easy Ship tracking ID (AWB) shown in Seller Central");
  const carrier = cleanText(input.carrier, 100) ?? "Amazon Easy Ship";
  const { order } = await mutateOrder(soId, (so, now) => {
    const state = so.easyShip;
    if (!state) throw new MarketplaceConflict("The Easy Ship dispatch task is created after packing, the packing slip and the invoice");
    if (state.pickupConfirmedAt) throw new MarketplaceConflict("The pickup is already confirmed");
    const advance = state.status === "ready_for_pickup";
    const detail = `Scheduled in Seller Central for ${slotTime(slotStart)}${slotEnd ? ` to ${slotTime(slotEnd)}` : ""}, ${carrier} ${trackingId}` +
      `${cleanText(input.note) ? ` (${cleanText(input.note)})` : ""}`;
    return {
      patch: { ...(advance ? { workflowStatus: "pickup_scheduled", currentOwnerRole: "dispatch",
          nextRequiredAction: "Hand the parcel to Amazon and confirm the Easy Ship pickup" } : {}),
        easyShip: { ...state, status: advance ? "pickup_scheduled" : state.status, scheduling: "manual", slotStart, slotEnd, trackingId, carrier,
          scheduledAt: now, scheduledBy: actor, events: [...state.events, { status: "pickup_scheduled", at: now, source: "seller_central", detail }] } },
      writes: [orderTimeline(so, now, `Easy Ship pickup recorded by ${actor}. ${detail}.`,
        advance ? { prevStatus: "ready_for_pickup", newStatus: "pickup_scheduled", actor } : { actor })],
    };
  });
  await clearOrderException(order.clientId, order.externalOrderId!, ["PickupSchedulingFailure"], "Pickup scheduled manually in Seller Central", actor);
  await syncOrderTasks(order, actor);
  return order;
}

/** Dispatch hands the parcel to Amazon: the dispatch note is issued and stock is deducted, once. */
export async function confirmEasyShipPickup(soId: string, input: { trackingId?: string | null }, actor: string) {
  const so = await readAmazonOrder(soId);
  const state = so.easyShip;
  if (!state) throw new MarketplaceConflict("The Easy Ship dispatch task is created after packing, the packing slip and the invoice");
  if (state.pickupConfirmedAt && so.marketplaceDispatch) return { order: so, dispatch: so.marketplaceDispatch, changed: false };
  if (state.status === "ready_for_pickup") throw new MarketplaceConflict("Schedule the Easy Ship pickup before confirming it");
  if (so.packingSlip?.verification === "rejected") throw new MarketplaceConflict("The packing slip was rejected. Upload the correct slip before the parcel leaves.");
  const trackingId = cleanText(input.trackingId, 100) ?? state.trackingId;
  if (!trackingId) throw new MarketplaceConflict("Enter the Easy Ship tracking ID (AWB) shown in Seller Central");
  const hold = so.dispatchLocation ? await db.getItem(marketplaceHoldsPk(so.clientId, so.dispatchLocation), so.id, true) : null;
  if (!hold?.packedAt || !hold.reservedAt) throw new MarketplaceConflict("The packed parcel of this order could not be found");
  let dispatch: NonNullable<GoodsSalesOrder["marketplaceDispatch"]>;
  let changed: boolean;
  try {
    ({ dispatch, changed } = await requestMarketplaceDispatch(soId, { reservedAt: hold.reservedAt, packedAt: hold.packedAt,
      courier: state.carrier ?? "Amazon Easy Ship", awb: trackingId, easyShipPickup: true }, actor));
  } catch (err) {
    if (err instanceof WarehouseConflict) throw new MarketplaceConflict(err.message);
    throw err;
  }
  let order = await readAmazonOrder(soId);
  if (changed) {
    await addEntry({ clientId: order.clientId, docType: "sales_order", docId: order.id, docNumber: order.soNumber, kind: "status_change",
      actorId: actor, prevStatus: so.workflowStatus, newStatus: order.workflowStatus,
      text: `Easy Ship pickup confirmed by ${actor}: ${dispatch.number} issued, stock deducted, tracking ${trackingId}.` });
  }
  order = await followTracking(order);
  await syncOrderTasks(order, actor);
  return { order, dispatch, changed };
}

// ── Shipment tracking (plan §10) ─────────────────────────────────────────────

/**
 * Apply Amazon's Easy Ship shipment status to the order. Tracking only moves forward; a
 * delivery exception can be raised at any step and is cleared when the shipment moves on.
 */
export async function applyEasyShipStatus(soId: string, amazonStatus: string, clientId: string): Promise<GoodsSalesOrder | null> {
  const found = (await db.getItem(`GOODS_SO#${soId}`, undefined, true)) as GoodsSalesOrder | null;
  if (!found || found.clientId !== clientId || found.channel !== "Amazon" || isDemoOrder(found)) return null;
  const { order, changed } = await mutateOrder(soId, (so, now) => {
    const state = so.easyShip;
    // Before the Easy Ship task exists there is nothing to track; the status is read again when the task is created.
    if (!state || so.status === "cancelled" || so.workflowStatus === "closed" || state.amazonStatus === amazonStatus) return null;
    const seen: EasyShipState = { ...state, amazonStatus, amazonStatusAt: now };
    if (amazonStatus === "LabelCanceled") {
      if (state.pickupConfirmedAt || state.status !== "pickup_scheduled") return { patch: { easyShip: seen } };
      return {
        patch: { workflowStatus: "ready_for_pickup", currentOwnerRole: "ecommerce",
          nextRequiredAction: "The pickup label was cancelled on Amazon: schedule the Easy Ship pickup again",
          easyShip: { ...seen, status: "ready_for_pickup", scheduling: "manual_required", apiError: "Amazon cancelled the pickup label",
            slotId: null, slotStart: null, slotEnd: null, scheduledPackageId: null, trackingId: null, scheduledAt: null, scheduledBy: null,
            events: [...state.events, { status: "ready_for_pickup", at: now, source: "amazon", detail: "Pickup label cancelled on Amazon" }] } },
        writes: [orderTimeline(so, now, "Amazon cancelled the Easy Ship pickup label. The pickup must be scheduled again.",
          { prevStatus: so.workflowStatus, newStatus: "ready_for_pickup" })],
      };
    }
    const mapped = AMAZON_TRACKING_STATUS[amazonStatus];
    const exception = mapped === "delivery_exception";
    const forward = mapped && (exception ? state.status !== "delivery_exception" : easyShipRank(mapped) > easyShipRank(state.status));
    if (!mapped || !forward) return { patch: { easyShip: seen } };
    const next: EasyShipState = { ...seen, status: mapped,
      events: [...state.events, { status: mapped, at: now, source: "amazon", detail: `Amazon Easy Ship status ${amazonStatus}` }] };
    // A pickup scheduled directly on Amazon counts as scheduled manually in Seller Central.
    if (mapped === "pickup_scheduled" && state.scheduling !== "api" && state.scheduling !== "manual") {
      Object.assign(next, { scheduling: "manual", apiError: null, scheduledAt: now, scheduledBy: "Seller Central (reported by Amazon)" });
    }
    const left = easyShipRank(mapped) >= easyShipRank("picked_up") || exception;
    const awaitingPickup = !state.pickupConfirmedAt && so.marketplaceHold === "held" && left;
    return {
      patch: { easyShip: next, workflowStatus: mapped,
        currentOwnerRole: awaitingPickup ? "dispatch" : exception ? "ecommerce" : mapped === "delivered" ? "treasury" : "dispatch",
        nextRequiredAction: awaitingPickup ? "Amazon reports the parcel has left the warehouse: confirm the Easy Ship pickup to deduct stock"
          : exception ? "Delivery exception: check the shipment with Amazon"
          : mapped === "delivered" ? "Record Amazon's payment in Bulk Payments (Amazon India) once it reaches the bank"
          : mapped === "ready_for_pickup" ? "Schedule the Easy Ship pickup"
          : mapped === "pickup_scheduled" ? "Hand the parcel to Amazon and confirm the Easy Ship pickup"
          : "Track the Easy Ship shipment until delivery" },
      writes: [orderTimeline(so, now, `Shipment tracking: ${TRACKING_LABEL[mapped]} (Amazon Easy Ship status ${amazonStatus}).`,
        { prevStatus: so.workflowStatus, newStatus: mapped, actor: "Amazon Easy Ship (tracking sync)" })],
    };
  });
  if (!changed) return order;
  const followed = await followTracking(order);
  await syncOrderTasks(followed);
  return followed;
}

/** Consequences of the current tracking step: delivery evidence, the exception queue and returns to the seller. */
async function followTracking(order: GoodsSalesOrder): Promise<GoodsSalesOrder> {
  const state = order.easyShip;
  if (!state) return order;
  if (state.status === "delivered") order = (await finalizeEasyShipDelivery(order.id)) ?? order;
  if (state.status === "delivery_exception") {
    await raiseOrderException({ clientId: order.clientId, order: order.externalOrderId!, reason: "DeliveryException",
      message: `${order.soNumber}: Amazon Easy Ship status ${state.amazonStatus ?? "unknown"}`, owner: "Ecommerce" });
    if (RETURNING_TO_SELLER.has(state.amazonStatus ?? "") && order.marketplaceHold === "consumed") {
      await openReturnRequest({ clientId: order.clientId, amazonOrderId: order.externalOrderId!, sourceKey: "rto", source: "easy_ship_rto",
        reason: `Parcel returning to the seller (${state.amazonStatus})`, amazonStatus: state.amazonStatus, trackingId: state.trackingId,
        carrier: state.carrier, inTransit: true });
    }
  } else {
    await clearOrderException(order.clientId, order.externalOrderId!, ["DeliveryException"], `Shipment ${TRACKING_LABEL[state.status]}`, "Amazon sync");
  }
  return order;
}

/** Delivery evidence for a parcel that WhizUnik handed over: the dispatch note and the order are marked delivered together. */
async function finalizeEasyShipDelivery(soId: string): Promise<GoodsSalesOrder | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readAmazonOrder(soId);
    const state = so.easyShip;
    if (!state || state.status !== "delivered" || so.marketplaceHold !== "consumed" || !so.marketplaceDispatch || so.marketplaceDelivery) return so;
    const note = (await db.getItem(`GOODS_DISPATCH#${so.marketplaceDispatch.id}`, undefined, true)) as GoodsDispatch | null;
    if (!note || note.goodsSalesOrderId !== so.id) return so;
    const source = await AmazonOrder.findByAmazonOrderId(so.clientId, so.externalOrderId!);
    const now = nextTimestamp(so.updatedAt > note.updatedAt ? so.updatedAt : note.updatedAt);
    // Amazon may already have paid the invoice (recorded in Bulk Payments): then delivery closes the order.
    const paid = so.marketplaceInvoice?.payment?.status === "paid";
    const order: GoodsSalesOrder = { ...so, updatedAt: now,
      ...(paid ? { workflowStatus: "closed", currentOwnerRole: null, nextRequiredAction: null,
          marketplaceInvoice: { ...so.marketplaceInvoice!, payment: { ...so.marketplaceInvoice!.payment!, closedOrder: true } } }
        : { currentOwnerRole: "treasury", nextRequiredAction: "Record Amazon's payment in Bulk Payments (Amazon India) once it reaches the bank" }),
      marketplaceDelivery: { observedAt: now, orderId: so.externalOrderId!, marketplaceId: source?.shipmentSource?.marketplaceId || config.amazon.marketplaceId,
        packageReferenceId: state.scheduledPackageId ?? "", trackingNumber: so.marketplaceDispatch.awb } };
    const committed = await db.transactReplacements([
      { item: order, expected: { updatedAt: so.updatedAt } },
      { item: { ...note, status: "delivered", shippingStatus: "delivered", shippingStatusAt: now, shippingStatusBy: "Amazon Easy Ship",
        deliveredAt: now, deliveredBy: "Amazon Easy Ship", shippingNotes: "Delivery reported by Amazon Easy Ship; the time is when the status was observed.",
        lines: note.lines.map((line) => ({ ...line, deliveredQty: line.dispatchedQty })), updatedAt: now },
        expected: { updatedAt: note.updatedAt } },
      orderTimeline(so, now, `Amazon reports the parcel delivered (tracking ${so.marketplaceDispatch.awb}). ` + (paid
        ? `Invoice ${so.marketplaceInvoice!.number} is already paid: order closed.`
        : "The order stays open until Amazon's payment is recorded against its invoice."), paid ? { prevStatus: "delivered", newStatus: "closed", actor: "Amazon Easy Ship (tracking sync)" } : { actor: "Amazon Easy Ship (tracking sync)" }),
    ]);
    if (committed) return order;
  }
  return null;
}

// ── Cancellations (plan §12) ─────────────────────────────────────────────────

/**
 * A cancellation synchronized from Amazon. Before dispatch the Sales Order is cancelled and its
 * reservation released (after a warehouse reversal when picking had started), and its invoice is
 * cancelled or reversed with a Credit Note. After dispatch nothing is credited: the return
 * process starts and stock comes back only through inspection.
 */
export async function handleAmazonCancellation(soId: string, clientId: string, incoming?: GoodsSalesOrderLine[], reason?: string | null): Promise<GoodsSalesOrder> {
  const order = await applyAmazonTerminalState(soId, "cancelled", clientId, incoming, reason);
  if (isDemoOrder(order)) return order;
  try {
    if (order.workflowStatus === "return_review_required") {
      const market = order.channel === "Flipkart" ? "Flipkart" : "Amazon";
      await openReturnRequest({ clientId, channel: market, amazonOrderId: order.externalOrderId!, sourceKey: "cancel", source: "cancellation_after_dispatch",
        reason: order.cancellation?.reason ?? `Cancelled on ${market} after dispatch`,
        trackingId: order.easyShip?.trackingId ?? order.flipkart?.trackingId ?? null,
        carrier: order.easyShip?.carrier ?? order.flipkart?.courier ?? null });
    } else {
      await reverseInvoiceForCancellation(soId, `${order.channel} sync`);
    }
  } catch (err: any) {
    await raiseOrderException({ clientId, order: order.externalOrderId!, reason: "CancellationReview",
      message: `${order.soNumber}: the cancellation was recorded but a follow-up failed: ${err?.message ?? err}`, owner: "Finance" });
  }
  const latest = await readAmazonOrder(soId);
  await syncOrderTasks(latest);
  return latest;
}

/** Record why the order was cancelled and which employee confirmed it (Amazon's order feed carries no reason). */
export async function recordCancellationReason(soId: string, reason: string, actor: string): Promise<GoodsSalesOrder> {
  const text = cleanText(reason);
  if (!text) throw new MarketplaceConflict("Enter the cancellation reason");
  const { order } = await mutateOrder(soId, (so, now) => {
    if (!so.cancellation) throw new MarketplaceConflict("This order has not been cancelled on Amazon");
    return {
      patch: { cancellation: { ...so.cancellation, reason: text, recordedBy: actor } },
      writes: [orderTimeline(so, now, `Cancellation reason recorded by ${actor}: ${text}.`, { actor })],
    };
  });
  return order;
}

/** Warehouse reversal of an order cancelled after picking started (damaged units go to quarantine). */
export async function reverseCancelledOrder(soId: string, input: { lines?: { lineNo: number; damagedQty: number }[]; note?: string | null }, actor: string) {
  const so = await readAmazonOrder(soId);
  const damaged = (input.lines ?? []).some((line) => Number(line?.damagedQty) > 0);
  try {
    return await completeCancelReversal(soId, { lines: input.lines, note: input.note,
      quarantine: damaged ? await quarantineLocation(so.clientId) : null }, actor);
  } catch (err) {
    if (err instanceof WarehouseConflict) throw new MarketplaceConflict(err.message);
    throw err;
  }
}

/** Amazon reports that the buyer asked to cancel an order that is still open: hold dispatch and tell Ecommerce. */
export async function flagCancellationRequest(soId: string, clientId: string, reason: string | null): Promise<GoodsSalesOrder | null> {
  const found = (await db.getItem(`GOODS_SO#${soId}`, undefined, true)) as GoodsSalesOrder | null;
  if (!found || found.clientId !== clientId || found.channel !== "Amazon" || isDemoOrder(found)) return null;
  const { order, changed } = await mutateOrder(soId, (so, now) => {
    if (so.cancelRequest || so.status === "cancelled" || so.marketplaceHold === "consumed" || so.marketplaceHold === "released") return null;
    const text = `Buyer requested cancellation on Amazon${cleanText(reason) ? `: ${cleanText(reason)}` : ""}`;
    return {
      patch: { cancelRequest: { reason: cleanText(reason), detectedAt: now }, dispatchHold: true, dispatchHoldReason: text },
      writes: [orderTimeline(so, now, `${text}. Dispatch is on hold until Ecommerce cancels the order in Seller Central or releases the hold.`)],
    };
  });
  if (changed) await syncOrderTasks(order);
  return order;
}

/** Ecommerce decided to ship the order after all: the buyer's cancellation request no longer holds dispatch. */
export async function releaseCancellationRequest(soId: string, note: string | null, actor: string): Promise<GoodsSalesOrder> {
  const { order } = await mutateOrder(soId, (so, now) => {
    if (!so.cancelRequest) return null;
    return {
      patch: { cancelRequest: null, dispatchHold: false, dispatchHoldReason: null },
      writes: [orderTimeline(so, now, `Buyer cancellation request reviewed by ${actor}; dispatch hold released` +
        `${cleanText(note) ? `: ${cleanText(note)}` : ""}.`, { actor })],
    };
  });
  await syncOrderTasks(order, actor);
  return order;
}

// ── Views ────────────────────────────────────────────────────────────────────

async function liveAmazonOrders(clientId: string, channel = "Amazon"): Promise<GoodsSalesOrder[]> {
  const orders: GoodsSalesOrder[] = [];
  let cursor: Record<string, any> | undefined;
  do {
    const page = await db.queryByGSI1(clientId, { entityType: "GoodsSalesOrder", limit: 500, reverse: true, exclusiveStartKey: cursor });
    orders.push(...(page.items as GoodsSalesOrder[]).filter((so) => so.channel === channel && so.demo !== true));
    cursor = page.lastKey;
  } while (cursor && orders.length < 2000);
  return orders;
}

const HOURS = 3_600_000;
/** Hours a stage may take before Management sees the order as delayed. */
const STAGE_LIMIT_HOURS: Record<string, number> = {
  sku_mapping_required: 24, warehouse_pending: 12, awaiting_stock: 24, stock_reserved: 12, pick_pack_exception: 12,
  packed: 12, ready_for_pickup: 12, pickup_scheduled: 24, picked_up: 48, in_transit: 120, out_for_delivery: 48,
  delivery_exception: 24, cancel_reversal_pending: 24, return_review_required: 72,
};

function orderRow(so: GoodsSalesOrder) {
  const hours = Math.max(0, Math.round((Date.now() - Date.parse(so.updatedAt)) / HOURS));
  const limit = STAGE_LIMIT_HOURS[so.workflowStatus ?? ""];
  return {
    id: so.id, soNumber: so.soNumber, amazonOrderId: so.externalOrderId ?? null, channel: so.channel ?? null, orderDate: so.orderDate, status: so.status,
    flipkart: so.flipkart ? { orderId: so.flipkart.orderId, shipmentId: so.flipkart.shipmentId, status: so.flipkart.status,
      trackingId: so.flipkart.trackingId, courier: so.flipkart.courier, dispatchByDate: so.flipkart.dispatchByDate,
      label: so.flipkart.label ?? null, readyToDispatch: so.flipkart.readyToDispatch ?? null } : null,
    workflowStatus: so.workflowStatus, nextRequiredAction: so.nextRequiredAction, currentOwnerRole: so.currentOwnerRole,
    grandTotal: so.grandTotal, totalQty: so.totalQty, freight: so.freight, charges: so.marketplaceCharges ?? null,
    lines: so.lines.map((line, index) => ({ lineNo: index + 1, sku: line.sku, name: line.name, quantity: line.orderedQty })),
    hold: so.marketplaceHold ?? null, dispatchHold: so.dispatchHold === true, dispatchHoldReason: so.dispatchHoldReason ?? null,
    pickPack: so.pickPack ?? null, discrepancy: so.pickPackDiscrepancy ?? null,
    packingSlip: so.packingSlip ? { fileName: so.packingSlip.fileName, uploadedAt: so.packingSlip.uploadedAt, uploadedBy: so.packingSlip.uploadedBy,
      verification: so.packingSlip.verification, verifiedAt: so.packingSlip.verifiedAt, verifiedBy: so.packingSlip.verifiedBy, note: so.packingSlip.note } : null,
    invoice: so.marketplaceInvoice ?? null, invoiceError: so.marketplaceInvoiceError ?? null,
    easyShip: so.easyShip ?? null, dispatch: so.marketplaceDispatch ?? null, delivery: so.marketplaceDelivery ?? null,
    cancellation: so.cancellation ?? null, cancelRequest: so.cancelRequest ?? null,
    payment: so.marketplaceInvoice?.payment ?? null, paid: so.marketplaceInvoice?.payment?.status === "paid" || Boolean(so.marketplaceSettlement),
    stageHours: hours, delayed: limit !== undefined && hours > limit, updatedAt: so.updatedAt,
  };
}

type OrderRow = ReturnType<typeof orderRow>;

/** Orders in the Easy Ship lifecycle: everything still open, plus orders that changed in the last 30 days. */
function recentRows(rows: OrderRow[]) {
  const recent = Date.now() - 30 * 24 * HOURS;
  return rows.filter((row) => !["closed", "cancelled"].includes(row.workflowStatus ?? "") || Date.parse(row.updatedAt) >= recent);
}

/**
 * Stage shown on the board. Amazon orders that had already shipped when they were first copied into
 * WhizUnik were saved as closed history records: they never had a WhizUnik invoice or payment, so they
 * are counted apart from orders closed by a recorded payment.
 */
function boardStage(row: OrderRow) {
  if (row.workflowStatus === "closed" && !row.paid) return "shipped_before_whizunik";
  return row.workflowStatus ?? "unknown";
}

/** Management view (plan §14): order progress, delays, cancellations and delivery exceptions. */
function overviewOf(rows: OrderRow[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const stage = boardStage(row);
    counts.set(stage, (counts.get(stage) ?? 0) + 1);
  }
  // A list, not an object keyed by status: API responses re-case object keys.
  const byStage = [...counts].map(([stage, count]) => ({ stage, count }));
  const open = rows.filter((row) => !["closed", "cancelled", "delivered"].includes(row.workflowStatus ?? ""));
  return {
    totalOrders: rows.length, openOrders: open.length, byStage,
    delayed: open.filter((row) => row.delayed).sort((a, b) => b.stageHours - a.stageHours).slice(0, 50)
      .map((row) => ({ id: row.id, soNumber: row.soNumber, amazonOrderId: row.amazonOrderId, workflowStatus: row.workflowStatus,
        stageHours: row.stageHours, owner: row.currentOwnerRole, nextRequiredAction: row.nextRequiredAction })),
    cancellations: rows.filter((row) => row.cancellation).length,
    cancelReversalsPending: rows.filter((row) => row.workflowStatus === "cancel_reversal_pending").length,
    cancelRequests: rows.filter((row) => row.cancelRequest).length,
    deliveryExceptions: rows.filter((row) => row.workflowStatus === "delivery_exception").length,
    // Delivered is not paid: these wait for Amazon's payment to be recorded in Bulk Payments.
    awaitingPayment: rows.filter((row) => row.workflowStatus === "delivered" && !row.paid).length,
  };
}

/** The order pipeline and the management view from a single read of the Amazon Sales Orders. */
export async function easyShipBoard(clientId: string, channel = "Amazon") {
  const rows = (await liveAmazonOrders(clientId, channel)).map(orderRow);
  return { orders: recentRows(rows), overview: overviewOf(rows) };
}

export async function listEasyShipOrders(clientId: string) {
  return (await easyShipBoard(clientId)).orders;
}

export async function easyShipOrder(soId: string) {
  return orderRow(await readAmazonOrder(soId));
}

export async function easyShipOverview(clientId: string) {
  return (await easyShipBoard(clientId)).overview;
}

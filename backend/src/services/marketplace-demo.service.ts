/**
 * Simulated marketplace steps for labelled DEMO sales orders (seeded by
 * scripts/seed-marketplace-demo.ts). After the real warehouse flow has reserved,
 * picked, packed and dispatched a demo order, these stand in for the marketplace:
 * shipment acknowledgement, delivery and settlement. Nothing here calls Amazon or
 * any other marketplace, and every function refuses an order that is not `demo: true`.
 */
import * as db from "../dynamodb.js";
import { buildEntry } from "../models/doc-timeline.js";
import type { GoodsDispatch } from "../models/goods-dispatch.js";
import type { GoodsSalesOrder } from "../models/goods-sales-order.js";
import { DEMO_CHANNEL_CODES, isDemoOrder } from "./marketplace-warehouse.service.js";

export class DemoFlowConflict extends Error {}

/** Marketplace fee deducted from a simulated payout: 10% of the order total. */
export const DEMO_FEE_PCT = 10;

const nextDate = (previous: string) => new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();
const code = (so: GoodsSalesOrder) => DEMO_CHANNEL_CODES[so.channel ?? ""] ?? "MKT";
const refOf = (so: GoodsSalesOrder) => String(so.externalOrderId ?? so.id).replace(/[^A-Za-z0-9-]/g, "").toUpperCase();

async function readDemo(id: string): Promise<GoodsSalesOrder> {
  const so = await db.getItem(`GOODS_SO#${id}`, undefined, true) as GoodsSalesOrder | null;
  if (!so || !isDemoOrder(so)) throw new DemoFlowConflict("Simulated marketplace steps are only available for DEMO orders");
  return so;
}

async function readNote(so: GoodsSalesOrder): Promise<GoodsDispatch> {
  const note = so.marketplaceDispatch
    ? await db.getItem(`GOODS_DISPATCH#${so.marketplaceDispatch.id}`, undefined, true) as GoodsDispatch | null : null;
  if (!note || note.clientId !== so.clientId || note.goodsSalesOrderId !== so.id || !note.stockDebited || note.status === "cancelled") {
    throw new DemoFlowConflict("The dispatch note for this demo order is missing or does not match");
  }
  return note;
}

function timeline(so: GoodsSalesOrder, actor: string, prevStatus: string, newStatus: string, text: string, key: string, now: string) {
  return buildEntry({ clientId: so.clientId, docType: "sales_order", docId: so.id, docNumber: so.soNumber,
    kind: "status_change", prevStatus, newStatus, actorId: actor, text }, `${key}-${so.id}`, now);
}

/** Same shape as shipmentConfirmationStatus so the existing dialog can render it. */
export async function demoConfirmationStatus(id: string) {
  const so = await readDemo(id);
  const confirmation = so.shipmentConfirmation;
  return {
    enabled: true, simulated: true, channel: so.channel, hasSnapshot: !!so.marketplaceDispatch,
    state: confirmation?.state ?? (so.marketplaceDispatch ? "queued" : null),
    deliveryEnabled: true,
    delivery: so.marketplaceDelivery ? { outcome: "delivered", checkedAt: so.marketplaceDelivery.observedAt,
      message: `Simulated ${so.channel} delivery recorded (DEMO). Awaiting settlement match.`, packageStatus: "DELIVERED" } : null,
    courier: so.marketplaceDispatch?.courier ?? "", awb: so.marketplaceDispatch?.awb ?? "", carrierCode: "",
    error: null, requestId: confirmation?.requestId ?? null, attempts: confirmation?.state === "accepted" ? 1 : 0,
  };
}

/** Dispatch requested → dispatched (fully_dispatched). Replays return the saved acknowledgement. */
export async function simulateDemoShipmentConfirmation(id: string, actor: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readDemo(id);
    if (so.shipmentConfirmation?.state === "accepted") {
      return { state: "accepted" as const, error: null, requestId: so.shipmentConfirmation.requestId, simulated: true };
    }
    if (so.marketplaceHold !== "consumed" || !so.marketplaceDispatch ||
        !["dispatch_requested", "dispatch_failed"].includes(so.workflowStatus ?? "")) {
      throw new DemoFlowConflict("Dispatch the packed parcel from the warehouse before confirming the shipment");
    }
    const note = await readNote(so);
    const now = nextDate(so.updatedAt > note.updatedAt ? so.updatedAt : note.updatedAt);
    const requestId = `DEMO-ACK-${code(so)}-${refOf(so)}`;
    const channel = so.channel!;
    const next: GoodsSalesOrder = { ...so, updatedAt: now, workflowStatus: "dispatched", status: "fully_dispatched",
      shipmentConfirmation: { state: "accepted", requestId, error: null, simulated: true },
      currentOwnerRole: "operations", nextRequiredAction: `Record the simulated ${channel} delivery` };
    const saved = await db.transactReplacements([
      { item: next, expected: { status: so.status, updatedAt: so.updatedAt } },
      { item: { ...note, updatedAt: now, marketplaceConfirmationStatus: "accepted", shippingStatus: "dispatched",
        shippingStatusAt: now, shippingStatusBy: `${channel} (simulated)`,
        shippingNotes: `DEMO: shipment confirmation simulated; nothing was sent to ${channel}.` },
        expected: { updatedAt: note.updatedAt } },
      { item: timeline(so, actor, so.workflowStatus ?? "dispatch_requested", "dispatched",
        `DEMO: simulated ${channel} shipment confirmation ${requestId} for AWB ${so.marketplaceDispatch.awb}. Nothing was sent to ${channel}.`,
        "demo-shipment", now), expected: null },
    ]);
    if (saved) return { state: "accepted" as const, error: null, requestId, simulated: true };
  }
  throw new DemoFlowConflict("Order changed while confirming the shipment. Refresh and retry.");
}

/** Dispatched → delivered. Same evidence fields as a real delivery, marked simulated. */
export async function simulateDemoDelivery(id: string, actor: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readDemo(id);
    const channel = so.channel!;
    if (so.marketplaceDelivery && ["delivered", "closed"].includes(so.workflowStatus ?? "")) {
      return { outcome: "delivered", checkedAt: so.marketplaceDelivery.observedAt, packageStatus: "DELIVERED",
        message: `Simulated ${channel} delivery already recorded.` };
    }
    if (so.workflowStatus !== "dispatched" || so.shipmentConfirmation?.state !== "accepted" || !so.marketplaceDispatch) {
      throw new DemoFlowConflict("Confirm the shipment before recording delivery");
    }
    const note = await readNote(so);
    const now = nextDate(so.updatedAt > note.updatedAt ? so.updatedAt : note.updatedAt);
    const delivery = { observedAt: now, orderId: so.externalOrderId!, marketplaceId: `DEMO-${code(so)}`,
      packageReferenceId: `DEMO-PKG-${refOf(so)}`, trackingNumber: so.marketplaceDispatch.awb };
    const saved = await db.transactReplacements([
      { item: { ...so, updatedAt: now, workflowStatus: "delivered", marketplaceDelivery: delivery, currentOwnerRole: "treasury",
        nextRequiredAction: "Match the marketplace settlement" }, expected: { workflowStatus: "dispatched", updatedAt: so.updatedAt } },
      { item: { ...note, updatedAt: now, status: "delivered", shippingStatus: "delivered", shippingStatusAt: now,
        shippingStatusBy: `${channel} (simulated)`, deliveredAt: now, deliveredBy: `${channel} (simulated)`,
        shippingNotes: "DEMO: delivery simulated; no marketplace was contacted.",
        lines: note.lines.map((line) => ({ ...line, deliveredQty: line.dispatchedQty })) },
        expected: { updatedAt: note.updatedAt } },
      { item: timeline(so, actor, "dispatched", "delivered",
        `DEMO: simulated ${channel} delivery of AWB ${so.marketplaceDispatch.awb}. Awaiting finance settlement match.`, "demo-delivery", now),
        expected: null },
    ]);
    if (saved) {
      return { outcome: "delivered", checkedAt: now, packageStatus: "DELIVERED",
        message: `Simulated ${channel} delivery recorded (DEMO). Awaiting settlement match.` };
    }
  }
  throw new DemoFlowConflict("Order changed while recording delivery. Refresh and retry.");
}

function settlementFigures(so: GoodsSalesOrder) {
  const grossPaise = Math.round((Number(so.grandTotal) || 0) * 100);
  const feePaise = Math.round(grossPaise * DEMO_FEE_PCT / 100);
  const ref = refOf(so);
  return { grossPaise, feePaise, netPaise: grossPaise - feePaise, feePct: DEMO_FEE_PCT,
    settlementId: `DEMO-STL-${code(so)}-${ref}`, bankReference: `DEMO-UTR-${code(so)}-${ref}`.slice(0, 64) };
}

/** What finance will see before closing: order total, the stated demo fee and the net payout. */
export async function previewDemoSettlement(id: string) {
  const so = await readDemo(id);
  if (!["delivered", "closed"].includes(so.workflowStatus ?? "") || !so.marketplaceDelivery) {
    throw new DemoFlowConflict("Only a delivered demo order can be matched to a settlement");
  }
  return { salesOrderId: so.id, soNumber: so.soNumber, channel: so.channel, externalOrderId: so.externalOrderId,
    simulated: true, closed: so.workflowStatus === "closed", ...settlementFigures(so),
    feeDescription: `${so.channel} commission and fees (DEMO flat ${DEMO_FEE_PCT}%)` };
}

/** Delivered → closed with a simulated payout. Writes no invoice, receipt, bank entry or Tally posting. */
export async function closeDemoSettlement(id: string, actor: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readDemo(id);
    if (so.workflowStatus === "closed" && so.marketplaceSettlement?.simulated) return so.marketplaceSettlement;
    if (so.workflowStatus !== "delivered" || !so.marketplaceDelivery) {
      throw new DemoFlowConflict("Only a delivered demo order can be matched to a settlement");
    }
    const figures = settlementFigures(so);
    const now = nextDate(so.updatedAt);
    const match: NonNullable<GoodsSalesOrder["marketplaceSettlement"]> = { evidenceId: `demo-${so.id}`, reportId: "DEMO",
      settlementId: figures.settlementId, currency: "INR", orderNetPaise: figures.netPaise, payoutPaise: figures.netPaise,
      bankReference: figures.bankReference, creditedOn: now.slice(0, 10), matchedAt: now, matchedBy: actor,
      simulated: true, feePaise: figures.feePaise };
    const saved = await db.transactReplacements([
      { item: { ...so, updatedAt: now, workflowStatus: "closed", marketplaceSettlement: match, currentOwnerRole: null, nextRequiredAction: null },
        expected: { workflowStatus: "delivered", updatedAt: so.updatedAt } },
      { item: timeline(so, actor, "delivered", "closed",
        `DEMO: matched simulated ${so.channel} settlement ${figures.settlementId} (net Rs. ${(figures.netPaise / 100).toFixed(2)} after ${DEMO_FEE_PCT}% fee) to bank reference ${figures.bankReference}.`,
        "demo-settlement", now), expected: null },
    ]);
    if (saved) return match;
  }
  throw new DemoFlowConflict("Order changed while matching the settlement. Refresh and retry.");
}

/**
 * Action Centre tasks for the Amazon Easy Ship lifecycle (plan v1.3 §14).
 *
 * Department      Tasks
 * ecommerce       SKU mapping, packing slip upload, manual Seller Central pickup scheduling,
 *                 delivery exceptions, buyer cancellation requests
 * warehouse       order approval, combined pick & pack, cancellation reversal, return receipt and inspection
 * dispatch        Easy Ship pickup scheduling and confirmation
 * checker         independent credit note review
 * treasury        invoice verification (Finance). Amazon's payment is recorded in Bulk Payments.
 *
 * Each document type carries at most one open task, so tasks of different departments for
 * the same order use different document types and can stay open side by side.
 */
import { config } from "../config.js";
import * as WorkflowTask from "../models/workflow-task.js";
import { easyShipRank, PACKED_WORKFLOW_STATES, type GoodsSalesOrder } from "../models/goods-sales-order.js";

export type Department = "ecommerce" | "warehouse" | "dispatch" | "treasury" | "checker";

interface WantedTask {
  stage: string;
  ownerRole: Department;
  action: string;
  priority?: "normal" | "high" | "urgent";
}

const ORDER_DOCS = [
  "marketplace_order", "marketplace_packing_slip", "marketplace_invoice", "marketplace_dispatch", "marketplace_cancellation",
] as const;
type OrderDoc = (typeof ORDER_DOCS)[number];

const ORDER_STAGE: Record<string, WantedTask> = {
  sku_mapping_required: { stage: "sku_mapping", ownerRole: "ecommerce", action: "Map the Amazon SKU to a WhizUnik product" },
  warehouse_pending: { stage: "warehouse_approval", ownerRole: "warehouse", action: "Approve the Amazon order and reserve stock" },
  awaiting_stock: { stage: "stock_exception", ownerRole: "warehouse", priority: "high",
    action: "Stock unavailable: receive stock or choose another warehouse, then approve again" },
  stock_reserved: { stage: "pick_pack", ownerRole: "warehouse", action: "Pick and pack the order (one combined task)" },
  pick_pack_exception: { stage: "pick_pack_exception", ownerRole: "warehouse", priority: "high",
    action: "Resolve the pick and pack discrepancy, then complete the task" },
  stock_reconciliation_required: { stage: "stock_reconciliation", ownerRole: "warehouse", priority: "high",
    action: "Reconcile the Amazon shipment against the local stock-out" },
};

/** Which task each department should have open for this order right now. */
export function wantedOrderTasks(so: GoodsSalesOrder): Record<OrderDoc, WantedTask | null> {
  const wanted: Record<OrderDoc, WantedTask | null> = {
    marketplace_order: null, marketplace_packing_slip: null, marketplace_invoice: null,
    marketplace_dispatch: null, marketplace_cancellation: null,
  };
  if (!LIVE_CHANNELS.includes(so.channel ?? "") || so.demo === true) return wanted;
  const status = so.workflowStatus ?? "";
  const cancelled = so.status === "cancelled";
  const market = so.channel!;

  if (status === "cancel_reversal_pending") {
    wanted.marketplace_order = { stage: "cancel_reversal", ownerRole: "warehouse", priority: "high",
      action: "Order cancelled after picking started: verify the goods and return them to available stock" };
  } else if (!cancelled) {
    const stage = ORDER_STAGE[status];
    wanted.marketplace_order = stage ? { ...stage, action: stage.action.replace(/Amazon/g, market) } : null;
  }
  if (cancelled) return wanted;

  if (market === "Flipkart") return flipkartTasks(so, wanted);

  wanted.marketplace_packing_slip = packingSlipTask(so, "Amazon");

  const invoice = so.marketplaceInvoice;
  if (invoice?.status === "generated") {
    wanted.marketplace_invoice = { stage: "finalize_invoice", ownerRole: "treasury",
      action: `Verify and finalize invoice ${invoice.number}` };
  } else if (!invoice && so.marketplaceInvoiceError && PACKED_WORKFLOW_STATES.includes(status)) {
    wanted.marketplace_invoice = { stage: "invoice_blocked", ownerRole: "treasury", priority: "high",
      action: `Invoice not generated: ${so.marketplaceInvoiceError}`.slice(0, 240) };
  }

  const ship = so.easyShip;
  if (ship) {
    const left = easyShipRank(ship.status) >= easyShipRank("picked_up") || ship.status === "delivery_exception";
    if (!ship.pickupConfirmedAt && so.marketplaceHold === "held" && left) {
      wanted.marketplace_dispatch = { stage: "confirm_pickup", ownerRole: "dispatch", priority: "urgent",
        action: "Amazon reports the parcel has left the warehouse: confirm the Easy Ship pickup to deduct stock" };
    } else if (ship.status === "delivery_exception") {
      wanted.marketplace_dispatch = { stage: "delivery_exception", ownerRole: "ecommerce", priority: "high",
        action: "Delivery exception: check the shipment with Amazon" };
    } else if (ship.status === "ready_for_pickup") {
      wanted.marketplace_dispatch = ship.scheduling === "manual_required"
        ? { stage: "schedule_pickup_manual", ownerRole: "ecommerce",
            action: "Schedule the Easy Ship pickup in Seller Central and record it in WhizUnik" }
        : { stage: "schedule_pickup", ownerRole: "dispatch", action: "Schedule the Easy Ship pickup" };
    } else if (ship.status === "pickup_scheduled") {
      wanted.marketplace_dispatch = { stage: "confirm_pickup", ownerRole: "dispatch",
        action: "Hand the parcel to Amazon and confirm the Easy Ship pickup" };
    }
  }

  if (so.cancelRequest) {
    wanted.marketplace_cancellation = { stage: "cancel_request", ownerRole: "ecommerce", priority: "high",
      action: "Buyer requested cancellation on Amazon: cancel the order in Seller Central or release the hold" };
  }
  return wanted;
}

/** Marketplaces whose live orders get Action Centre tasks. */
const LIVE_CHANNELS = ["Amazon", "Flipkart"];

/** The packing slip step, the same for Amazon and Flipkart (upload, then check it against the parcel). */
function packingSlipTask(so: GoodsSalesOrder, market: string): WantedTask | null {
  const slip = so.packingSlip;
  if (so.marketplaceHold !== "held") return null;
  if (!slip || slip.verification === "rejected") {
    return { stage: "upload_packing_slip", ownerRole: "ecommerce",
      action: slip ? `Packing slip rejected: upload the correct ${market} packing slip`
        : market === "Flipkart" ? "Upload the packing slip (print it with the Flipkart label)" : "Upload the Amazon packing slip from Seller Central" };
  }
  if (slip.verification === "pending") {
    return { stage: "verify_packing_slip", ownerRole: "warehouse", action: "Check the uploaded packing slip against the parcel" };
  }
  return null;
}

/**
 * Flipkart, like Amazon: after packing, Ecommerce generates the label (Flipkart issues its invoice with
 * it), the packing slip is uploaded and checked, and the shipment is marked Ready to Dispatch; Dispatch
 * hands the parcel to Flipkart's courier and Finance verifies Flipkart's invoice. The label and Ready to
 * Dispatch are done from WhizUnik when Flipkart writes are switched on, otherwise on Seller Hub.
 */
function flipkartTasks(so: GoodsSalesOrder, wanted: Record<OrderDoc, WantedTask | null>) {
  const flipkartStatus = String(so.flipkart?.status ?? "").toUpperCase();
  const packed = so.marketplaceHold === "held" && PACKED_WORKFLOW_STATES.includes(so.workflowStatus ?? "");
  const where = config.flipkart.enableWrites ? "from WhizUnik" : "on Flipkart Seller Hub";
  const label = so.flipkart?.label;
  const rtd = so.flipkart?.readyToDispatch;
  wanted.marketplace_packing_slip = packed ? packingSlipTask(so, "Flipkart") : null;
  if (packed && flipkartStatus === "FORM_FAILED") {
    wanted.marketplace_dispatch = { stage: "flipkart_form_failed", ownerRole: "ecommerce", priority: "high",
      action: "Flipkart could not generate the label (form failed): fix it on Flipkart Seller Hub" };
  } else if (packed && ["APPROVED", ""].includes(flipkartStatus)) {
    wanted.marketplace_dispatch = label?.error
      ? { stage: "flipkart_label_failed", ownerRole: "ecommerce", priority: "high", action: `Flipkart label not generated: ${label.error}`.slice(0, 240) }
      : { stage: "flipkart_label", ownerRole: "ecommerce", action: `Generate the Flipkart label ${where}` };
  } else if (packed && flipkartStatus === "PACKING_IN_PROGRESS") {
    wanted.marketplace_dispatch = { stage: "flipkart_label_in_progress", ownerRole: "ecommerce",
      action: "Flipkart is generating the label and invoice; it appears after the next Flipkart sync" };
  } else if (packed && flipkartStatus === "PACKED") {
    const slipReady = so.packingSlip && so.packingSlip.verification !== "rejected";
    wanted.marketplace_dispatch = !slipReady ? null : rtd?.error
      ? { stage: "flipkart_ready_to_dispatch_failed", ownerRole: "dispatch", priority: "high", action: `Ready to Dispatch failed: ${rtd.error}`.slice(0, 240) }
      : { stage: "flipkart_ready_to_dispatch", ownerRole: "dispatch", action: `Mark the shipment Ready to Dispatch ${where}` };
  } else if (packed && flipkartStatus === "READY_TO_DISPATCH") {
    wanted.marketplace_dispatch = { stage: "flipkart_handover", ownerRole: "dispatch",
      action: "Hand the parcel to Flipkart's courier and confirm the handover in WhizUnik (dispatch note and stock deduction)" };
  } else if (packed && ["SHIPPED", "PICKUP_COMPLETE", "DELIVERED", "RETURN_REQUESTED", "RETURNED"].includes(flipkartStatus)) {
    // Same as Amazon: the courier has the parcel but WhizUnik has not deducted the stock yet.
    wanted.marketplace_dispatch = { stage: "flipkart_confirm_handover", ownerRole: "dispatch", priority: "urgent",
      action: "Flipkart reports the parcel has left the warehouse: confirm the handover to deduct stock" };
  }
  const invoice = so.marketplaceInvoice;
  if (invoice?.status === "generated") {
    wanted.marketplace_invoice = { stage: "finalize_invoice", ownerRole: "treasury",
      action: `Verify Flipkart invoice ${invoice.number} and finalize it` };
  } else if (!invoice && so.marketplaceInvoiceError && ["held", "consumed"].includes(so.marketplaceHold ?? "")) {
    wanted.marketplace_invoice = { stage: "invoice_blocked", ownerRole: "treasury", priority: "high",
      action: `Flipkart invoice not recorded: ${so.marketplaceInvoiceError}`.slice(0, 240) };
  }
  return wanted;
}

const system = (actor?: string | null) => ({ userId: actor ?? "system", email: actor ?? "system" });

/**
 * Bring the open tasks of every department in line with the order. Safe to repeat.
 * A Sales Order that was just created has no earlier tasks, so nothing needs closing for it.
 */
export async function refreshOrderTasks(so: GoodsSalesOrder, actor?: string | null, options: { created?: boolean } = {}): Promise<void> {
  if (!LIVE_CHANNELS.includes(so.channel ?? "") || so.demo === true) return;
  const wanted = wantedOrderTasks(so);
  for (const docType of ORDER_DOCS) {
    const task = wanted[docType];
    if (!task) {
      if (!options.created) await WorkflowTask.closeTasksForDoc(docType, so.id, system(actor), "Step completed or no longer required");
      continue;
    }
    await WorkflowTask.openTask({
      clientId: so.clientId, workflowType: "marketplace", stage: task.stage, docType, docId: so.id,
      docNumber: so.soNumber, counterparty: `${so.channel} ${so.externalOrderId}`, docStatus: so.workflowStatus,
      ownerRole: task.ownerRole, requiredAction: task.action, priority: task.priority ?? "normal",
      amount: so.grandTotal, linkedDocs: [{ type: "sales_order", id: so.id, number: so.soNumber }],
    }, system(actor));
  }
}

/** Task upkeep must never undo or block the order change that triggered it. */
export async function syncOrderTasks(so: GoodsSalesOrder, actor?: string | null, options: { created?: boolean } = {}): Promise<void> {
  try {
    await refreshOrderTasks(so, actor, options);
  } catch (err) {
    console.error(`[marketplace-tasks] ${so.soNumber}: task refresh failed`, err);
  }
}

interface DocTask {
  clientId: string;
  docType: "marketplace_return" | "marketplace_credit_note";
  docId: string;
  docNumber: string;
  orderId: string;
  stage: string;
  ownerRole: Department;
  action: string;
  status?: string | null;
  amount?: number | null;
  priority?: "normal" | "high" | "urgent";
  linkedDocs?: { type: string; id: string; number: string | null }[];
}

/** Open (or keep) the single task of a return, Credit Note or settlement line. */
export async function openDocTask(task: DocTask, actor?: string | null): Promise<void> {
  try {
    await WorkflowTask.openTask({
      clientId: task.clientId, workflowType: "marketplace", stage: task.stage, docType: task.docType, docId: task.docId,
      docNumber: task.docNumber, counterparty: `Amazon ${task.orderId}`, docStatus: task.status ?? null,
      ownerRole: task.ownerRole, requiredAction: task.action, priority: task.priority ?? "normal",
      amount: task.amount ?? null, linkedDocs: task.linkedDocs ?? [],
    }, system(actor));
  } catch (err) {
    console.error(`[marketplace-tasks] ${task.docNumber}: task open failed`, err);
  }
}

export async function closeDocTasks(docType: DocTask["docType"], docId: string, note: string, actor?: string | null): Promise<void> {
  try {
    await WorkflowTask.closeTasksForDoc(docType, docId, system(actor), note);
  } catch (err) {
    console.error(`[marketplace-tasks] ${docType} ${docId}: task close failed`, err);
  }
}

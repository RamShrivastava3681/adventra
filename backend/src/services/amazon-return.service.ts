import {
  findByAmazonOrderId,
  create as createReturnRecord,
  update as updateReturnRecord,
  get as getReturn,
  listAll as listReturnRecords,
  isWorkedOn,
} from "../models/marketplace-amazon-return.js";
import type { MarketplaceAmazonReturn, ReturnStatus } from "../models/marketplace-amazon-return.js";
import * as ReturnRequests from "../models/marketplace-return-request.js";
import { listMarketplaceCreditNotes } from "./marketplace-invoice.service.js";
import {
  create as createRefundRecord,
  update as updateRefundRecord,
  list as listRefunds,
} from "../models/marketplace-amazon-refund.js";

/** Easy Ship statuses of a parcel that is coming back, or has come back, to the seller. */
export const COMING_BACK_STATUSES = ["RejectedByBuyer", "Undeliverable", "ReturningToSeller", "ReturnedToSeller"];

const REQUEST_STATUS: Record<ReturnRequests.ReturnWorkflowStatus, ReturnStatus> = {
  RETURN_INITIATED: "ReturnInitiated", WAREHOUSE_TASK_CREATED: "ReturnInitiated", RETURN_IN_TRANSIT: "InTransit",
  RECEIVED_AT_WAREHOUSE: "Received", INSPECTION_PENDING: "UnderInspection", ACCEPTED: "Accepted", REJECTED: "Rejected",
  CREDIT_NOTE_GENERATED: "CreditNoteCreated", COMPLETED: "Closed",
};

/**
 * A real return: Amazon's tracking says the parcel is coming back, or someone entered or worked on it.
 * Until Dec 2026 the sync also saved every cancelled, unshipped and pending order as a return; those
 * records stay in the database but are not returns.
 */
const isRealReturn = (r: MarketplaceAmazonReturn) => Boolean(r.amazonTrackingStatus) || isWorkedOn(r);

export class AmazonReturnService {

  /** Real returns only: return records, WhizUnik Return Requests and orders credited from the Returns tab. */
  static async listReturns(clientId: string) {
    const [records, requests, notes] = await Promise.all([
      listReturnRecords(clientId), ReturnRequests.list(clientId), listMarketplaceCreditNotes(clientId),
    ]);
    const rows = new Map<string, any>();
    for (const r of records) {
      if (isRealReturn(r)) rows.set(r.id, { ...r, createdAt: r.returnSeenAt ?? r.createdAt });
    }
    const byOrder = new Map([...rows.values()].reverse().map((row) => [row.amazonOrderId as string, row]));

    // The warehouse works on the Return Request, so its status and quantities win.
    for (const request of [...requests].reverse()) {
      if (request.channel !== "Amazon") continue;
      const sum = (key: "quantity" | "acceptedQty" | "damagedQty") => request.lines.reduce((n, line) => n + (Number(line[key]) || 0), 0);
      const known = byOrder.get(request.amazonOrderId);
      const row = {
        ...(known ?? { id: request.id, clientId, amazonOrderId: request.amazonOrderId, refundStatus: "Pending", createdAt: request.createdAt }),
        returnStatus: REQUEST_STATUS[request.status], returnNumber: request.returnNumber, amazonReturnId: request.amazonReturnId,
        returnReason: request.reason ?? known?.returnReason ?? null, sku: known?.sku ?? request.lines[0]?.marketplaceSku ?? null,
        quantityReturned: sum("quantity"), quantityAccepted: sum("acceptedQty"), quantityDamaged: sum("damagedQty"),
      };
      rows.set(row.id, row);
      byOrder.set(row.amazonOrderId, row);
    }

    // Orders returned after delivery: Amazon's tracking stays "Delivered", so only the credit note shows them.
    // On a return already listed, an approved credit note moves it on from "ReturnInitiated".
    for (const note of notes) {
      const orderId = note.marketplaceLinks?.amazonOrderId;
      if (!orderId || (note.marketplaceLinks?.channel ?? "Amazon") !== "Amazon" || ["rejected", "cancelled"].includes(note.status)) continue;
      const returnStatus: ReturnStatus = note.status === "pending" ? "ReturnInitiated" : "CreditNoteCreated";
      const listed = byOrder.get(orderId);
      if (listed) {
        if (listed.returnStatus === "ReturnInitiated") listed.returnStatus = returnStatus;
        listed.returnReason ??= note.reason ?? null;
        continue;
      }
      const row = {
        id: `credit-note-${note.id}`, clientId, amazonOrderId: orderId, refundStatus: "Pending", createdAt: note.createdAt,
        returnStatus, returnReason: note.reason ?? null, sku: null,
        quantityReturned: note.lineItems.reduce((n, line) => n + (Number(line.quantity) || 0), 0), quantityAccepted: 0, quantityDamaged: 0,
      };
      rows.set(row.id, row);
      byOrder.set(orderId, row);
    }
    return [...rows.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  static async createReturn(data: {
    clientId: string;
    amazonOrderId: string;
    whizunikSalesOrderId: string;
    amazonReturnId: string | null;
    returnStatus: string | null;
    quantityReturned: number;
    quantityAccepted: number;
    quantityDamaged: number;
    quantityMissing: number;
    returnReason: string | null;
    conditionDescription: string | null;
  }) {
    // Check if return already exists for this order
    const existing = await findByAmazonOrderId(data.clientId, data.amazonOrderId);
    if (existing) {
      return await updateReturnRecord(existing.id, {
        returnStatus: (data.returnStatus ?? existing.returnStatus) as ReturnStatus,
        quantityReturned: data.quantityReturned,
        quantityAccepted: data.quantityAccepted,
        quantityDamaged: data.quantityDamaged,
        quantityMissing: data.quantityMissing,
        returnReason: data.returnReason,
        conditionDescription: data.conditionDescription,
      });
    }

    return await createReturnRecord({
      clientId: data.clientId,
      amazonOrderId: data.amazonOrderId,
      whizunikSalesOrderId: data.whizunikSalesOrderId,
      amazonReturnId: data.amazonReturnId,
      returnStatus: (data.returnStatus ?? "ReturnInitiated") as ReturnStatus,
      quantityReturned: data.quantityReturned,
      quantityAccepted: data.quantityAccepted,
      quantityDamaged: data.quantityDamaged,
      quantityMissing: data.quantityMissing,
      returnReason: data.returnReason,
      conditionDescription: data.conditionDescription,
    });
  }

  static async updateReturnStatus(returnId: string, status: ReturnStatus, quantityAccepted: number, quantityDamaged: number): Promise<any> {
    const ret = await getReturn(returnId);
    if (!ret) throw new Error("Return not found");

    // Update return status
    const updated = await updateReturnRecord(returnId, {
      returnStatus: status,
      quantityAccepted,
      quantityDamaged,
    });

    // If return is accepted and credit note should be created
    if (status === "Accepted" && quantityAccepted > 0) {
      // Check if credit note already exists
      const alreadyHasCredit = (await listRefunds(ret.clientId)).some(
        (r) => r.linkedReturnId === returnId
      );
      if (!alreadyHasCredit) {
        // Create credit note (refund record)
        const refund = await createRefundRecord({
          clientId: ret.clientId,
          amazonOrderId: ret.amazonOrderId,
          whizunikSalesOrderId: ret.whizunikSalesOrderId,
          amazonRefundId: null,
          refundReference: `CRT-${returnId}-${Date.now()}`,
          amount: 0, // Will be calculated based on accepted quantity
          currency: "INR",
          refundStatus: "Pending",
          refundDate: new Date().toISOString(),
          linkedReturnId: returnId,
          linkedReturnItemId: null,
        });

        // Update return with credit note ID
        await updateReturnRecord(returnId, {
          creditNoteId: refund.id,
        });

        return { return: updated, refund };
      }
    }

    return { return: updated };
  }

  static async finalizeReturn(returnId: string, data: {
    quantityAccepted: number;
    quantityDamaged: number;
    refundReference: string;
    checkerId: string;
    checkerName: string;
  }) {
    const ret = await getReturn(returnId);
    if (!ret) throw new Error("Return not found");

    // Update return with final quantities
    const updated = await updateReturnRecord(returnId, {
      quantityAccepted: data.quantityAccepted,
      quantityDamaged: data.quantityDamaged,
      returnStatus: data.quantityDamaged > 0 ? "PartiallyAccepted" : "Accepted",
      checkerId: data.checkerId,
      checkerName: data.checkerName,
      checkerApprovedAt: new Date().toISOString(),
    });

    // If there are damaged goods, they should not enter available stock
    // Update refund status
    if (data.refundReference) {
      const refunds = await listRefunds(ret.clientId);
      const associatedRefund = refunds.find((r) => r.linkedReturnId === returnId);
      if (associatedRefund) {
        await updateRefundRecord(associatedRefund.id, {
          refundStatus: "Processed",
          refundReference: data.refundReference,
        });
      }
    }

    return updated;
  }
}

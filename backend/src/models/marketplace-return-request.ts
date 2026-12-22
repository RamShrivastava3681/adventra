import * as db from "../dynamodb.js";

/**
 * Return Request of an Amazon order (plan v1.3 §11): linked to the Amazon Order ID,
 * the Sales Order and the WhizUnik invoice, and worked by the warehouse.
 */
export const RETURN_STATUSES = [
  "RETURN_INITIATED", "WAREHOUSE_TASK_CREATED", "RETURN_IN_TRANSIT", "RECEIVED_AT_WAREHOUSE",
  "INSPECTION_PENDING", "ACCEPTED", "REJECTED", "CREDIT_NOTE_GENERATED", "COMPLETED",
] as const;
export type ReturnWorkflowStatus = (typeof RETURN_STATUSES)[number];

/** What told WhizUnik about the return. */
export type ReturnSource = "amazon_return_report" | "easy_ship_rto" | "cancellation_after_dispatch" | "flipkart_customer_return" | "flipkart_courier_return"
  /** Entered by an employee with "Generate credit note" on the Returns tab. */
  | "returns_tab";

export interface ReturnLine {
  /** Line number on the Sales Order and its invoice (1-based). */
  lineNo: number;
  productId: string;
  sku: string | null;
  marketplaceSku: string;
  name: string;
  unit: string;
  /** Units Amazon reports as coming back. */
  quantity: number;
  /** Inspection result: good units (back to available stock), damaged units (quarantine), rejected units (no stock, no credit). */
  acceptedQty: number;
  damagedQty: number;
  rejectedQty: number;
  condition: string | null;
  note: string | null;
}

export interface MarketplaceReturnRequest {
  pk: string;
  sk: string;
  gsi1pk: string;
  gsi1sk: string;
  entityType: "MarketplaceReturnRequest";
  id: string;
  clientId: string;
  channel: "Amazon" | "Flipkart";
  returnNumber: string;
  source: ReturnSource;
  /** Amazon's return identifier (RMA ID) when the return came from the returns report. */
  amazonReturnId: string | null;
  amazonOrderId: string;
  salesOrderId: string;
  soNumber: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  dispatchId: string | null;
  /** Warehouse the order was dispatched from; accepted units return to it. */
  locationId: string;
  locationName: string;
  status: ReturnWorkflowStatus;
  reason: string | null;
  amazonStatus: string | null;
  trackingId: string | null;
  carrier: string | null;
  lines: ReturnLine[];
  receivedAt: string | null;
  receivedBy: string | null;
  inspectedAt: string | null;
  inspectedBy: string | null;
  inspectionNote: string | null;
  /** The Credit Note also covers damaged units (entered on the Returns tab). */
  creditDamaged?: boolean;
  creditNoteId: string | null;
  creditNoteNumber: string | null;
  creditNoteAmount: number | null;
  /** Why no Credit Note was generated for an accepted return (e.g. the order has no WhizUnik invoice). */
  creditNoteSkipped: string | null;
  /** Stock movements written by the inspection, for the audit trail. */
  movementIds: string[];
  completedAt: string | null;
  history: { status: ReturnWorkflowStatus; at: string; by: string; note: string | null }[];
  createdAt: string;
  updatedAt: string;
}

export const returnKey = (id: string) => ({ pk: `MARKETPLACE_RETURN_REQUEST#${id}`, sk: `MARKETPLACE_RETURN_REQUEST#${id}` });

export async function get(id: string, consistent = false): Promise<MarketplaceReturnRequest | null> {
  const { pk, sk } = returnKey(id);
  return (await db.getItem(pk, sk, consistent)) as MarketplaceReturnRequest | null;
}

/** Every Return Request of the seller, newest first. */
export async function list(clientId: string): Promise<MarketplaceReturnRequest[]> {
  const all: MarketplaceReturnRequest[] = [];
  let cursor: Record<string, any> | undefined;
  do {
    const page = await db.queryByGSI1(clientId, { entityType: "MarketplaceReturnRequest", limit: 500, reverse: true, exclusiveStartKey: cursor });
    all.push(...(page.items as MarketplaceReturnRequest[]));
    cursor = page.lastKey;
  } while (cursor);
  return all;
}

import { v4 as uuid } from "uuid";
import * as db from "../dynamodb.js";

export interface MarketplaceFlipkartReturn {
  pk: string;
  sk: string;
  gsi1pk: string;
  gsi1sk: string;
  entityType: "MarketplaceFlipkartReturn";
  id: string;
  clientId: string;
  returnId: string;
  flipkartOrderId: string;
  orderItemId: string;
  fsn: string;
  sku: string;
  title: string;
  returnType: "CUSTOMER_RETURN" | "COURIER_RETURN"; // COURIER_RETURN is RTO (Undelivered)
  reason: string;
  subReason?: string;
  refundAmount: number;
  /** Sample rows use REQUESTED…COMPLETED; returns read from Flipkart keep Flipkart's status (CREATED, COMPLETED, CANCELLED). */
  status: "REQUESTED" | "APPROVED" | "IN_TRANSIT" | "RECEIVED" | "REJECTED" | "COMPLETED" | string;
  /** "flipkart_api" for returns read from the Flipkart Seller API; absent on old sample rows. */
  source?: "flipkart_api";
  courierName?: string | null;
  shipmentStatus?: string | null;
  quantity?: number;
  lastSyncedAt?: string;
  trackingNumber?: string;
  returnDate: string;
  createdAt: string;
  updatedAt: string;
}

function key(id: string) {
  return { pk: `MARKETPLACE_FLIPKART_RETURN#${id}`, sk: `MARKETPLACE_FLIPKART_RETURN#${id}` };
}

export async function list(clientId?: string): Promise<MarketplaceFlipkartReturn[]> {
  if (clientId) {
    const { items } = await db.queryByGSI1(clientId, {
      entityType: "MarketplaceFlipkartReturn",
      limit: 500,
      reverse: true,
    });
    return items as MarketplaceFlipkartReturn[];
  }
  return db.scanByType("MarketplaceFlipkartReturn", { limit: 1000 }) as Promise<MarketplaceFlipkartReturn[]>;
}

export async function create(
  data: Partial<MarketplaceFlipkartReturn> & {
    clientId: string;
    returnId: string;
    flipkartOrderId: string;
    orderItemId: string;
    fsn: string;
    sku: string;
    title: string;
    returnType: "CUSTOMER_RETURN" | "COURIER_RETURN";
    reason: string;
    refundAmount: number;
  }
): Promise<MarketplaceFlipkartReturn> {
  const id = uuid();
  const now = db.nowISO();

  const item: MarketplaceFlipkartReturn = {
    ...key(id),
    gsi1pk: `CLIENT#${data.clientId}`,
    gsi1sk: `MarketplaceFlipkartReturn#${now}`,
    entityType: "MarketplaceFlipkartReturn",
    id,
    clientId: data.clientId,
    returnId: data.returnId,
    flipkartOrderId: data.flipkartOrderId,
    orderItemId: data.orderItemId,
    fsn: data.fsn,
    sku: data.sku,
    title: data.title,
    returnType: data.returnType,
    reason: data.reason,
    subReason: data.subReason,
    refundAmount: Number(data.refundAmount),
    status: data.status || "COMPLETED",
    trackingNumber: data.trackingNumber,
    returnDate: data.returnDate || db.todayDate(),
    createdAt: now,
    updatedAt: now,
  };

  await db.putItem(item);
  return item;
}


/** Record id of a return read from the Flipkart API: one record per Flipkart return id. */
export const apiReturnId = (returnId: string) => `fk-${returnId}`;

/** Every return record read from the Flipkart API (sample rows left out), following GSI1 pages. */
export async function listFromApi(clientId: string, max = 20000): Promise<MarketplaceFlipkartReturn[]> {
  const out: MarketplaceFlipkartReturn[] = [];
  let start: Record<string, any> | undefined;
  do {
    const { items, lastKey } = await db.queryByGSI1(clientId, { entityType: "MarketplaceFlipkartReturn", limit: 1000, reverse: true, exclusiveStartKey: start });
    out.push(...(items as MarketplaceFlipkartReturn[]).filter((item) => item.source === "flipkart_api"));
    start = lastKey;
  } while (start && out.length < max);
  return out;
}

const RETURN_TRACKED = ["status", "reason", "subReason", "trackingNumber", "courierName", "shipmentStatus", "quantity", "sku", "title",
  "fsn", "refundAmount"] as const;

/** Create or update the record of one Flipkart return; an unchanged return is not rewritten. */
export async function upsertFromApi(
  data: Pick<MarketplaceFlipkartReturn, "clientId" | "returnId" | "flipkartOrderId" | "orderItemId" | "fsn" | "sku" | "title" | "returnType"
    | "reason" | "subReason" | "refundAmount" | "status" | "trackingNumber" | "returnDate" | "courierName" | "shipmentStatus" | "quantity">,
  current: MarketplaceFlipkartReturn | null,
  now = db.nowISO(),
): Promise<"created" | "updated" | "unchanged"> {
  if (current && RETURN_TRACKED.every((k) => JSON.stringify((current as any)[k] ?? null) === JSON.stringify((data as any)[k] ?? null))) return "unchanged";
  const id = apiReturnId(data.returnId);
  const item: MarketplaceFlipkartReturn = {
    ...(current ?? {}),
    ...data,
    ...key(id),
    gsi1pk: `CLIENT#${data.clientId}`,
    gsi1sk: current?.gsi1sk ?? `MarketplaceFlipkartReturn#${data.returnDate || now}`,
    entityType: "MarketplaceFlipkartReturn",
    id,
    source: "flipkart_api",
    lastSyncedAt: now,
    createdAt: current?.createdAt ?? now,
    updatedAt: now,
  } as MarketplaceFlipkartReturn;
  await db.putItem(item);
  return current ? "updated" : "created";
}

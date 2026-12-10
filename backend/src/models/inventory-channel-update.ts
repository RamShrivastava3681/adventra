import * as db from "../dynamodb.js";

/**
 * Queue of inventory changes that the other connected sales channels must be told
 * about (plan v1.3 §15). Every entry names the transaction that caused it. Entries
 * are only queued here; pushing a quantity to a channel belongs to that channel's
 * own integration.
 */
export type ChannelUpdateEvent = "reserved" | "released" | "dispatched" | "returned" | "damaged";

export interface InventoryChannelUpdate {
  pk: string;
  sk: string;
  gsi1pk: string;
  gsi1sk: string;
  entityType: "InventoryChannelUpdate";
  clientId: string;
  originChannel: string;
  targetChannels: string[];
  event: ChannelUpdateEvent;
  productId: string;
  sku: string | null;
  /** Change in sellable (available) quantity caused by the event. */
  availableDelta: number;
  quantity: number;
  sourceType: "sales_order" | "marketplace_return";
  sourceId: string;
  sourceNumber: string | null;
  status: "queued";
  createdAt: string;
}

export const SALES_CHANNELS = ["Amazon", "Flipkart", "Myntra", "AJIO", "Shopify"] as const;

const AVAILABLE_SIGN: Record<ChannelUpdateEvent, number> = { reserved: -1, released: 1, dispatched: 0, returned: 1, damaged: 0 };

/** Idempotent per event, source and product: a retry never queues the same change twice. */
export async function queueChannelUpdates(input: {
  clientId: string;
  originChannel: string;
  event: ChannelUpdateEvent;
  sourceType: InventoryChannelUpdate["sourceType"];
  sourceId: string;
  sourceNumber?: string | null;
  lines: { productId: string; sku: string | null; quantity: number }[];
}): Promise<number> {
  const totals = new Map<string, { sku: string | null; quantity: number }>();
  for (const line of input.lines) {
    if (!line.productId || !(line.quantity > 0)) continue;
    const current = totals.get(line.productId);
    totals.set(line.productId, { sku: line.sku, quantity: (current?.quantity ?? 0) + line.quantity });
  }
  const now = db.nowISO();
  let queued = 0;
  for (const [productId, { sku, quantity }] of totals) {
    const item: InventoryChannelUpdate = {
      pk: `INVENTORY_CHANNEL_UPDATE#${input.clientId}`,
      sk: `${input.event}#${input.sourceType}#${input.sourceId}#${productId}`,
      gsi1pk: `CLIENT#${input.clientId}`,
      gsi1sk: `InventoryChannelUpdate#${now}`,
      entityType: "InventoryChannelUpdate",
      clientId: input.clientId,
      originChannel: input.originChannel,
      targetChannels: SALES_CHANNELS.filter((channel) => channel !== input.originChannel),
      event: input.event, productId, sku,
      availableDelta: AVAILABLE_SIGN[input.event] * quantity, quantity,
      sourceType: input.sourceType, sourceId: input.sourceId, sourceNumber: input.sourceNumber ?? null,
      status: "queued", createdAt: now,
    };
    if (await db.putItemIfAbsent(item)) queued += 1;
  }
  return queued;
}

export async function listChannelUpdates(clientId: string, limit = 100): Promise<InventoryChannelUpdate[]> {
  const { items } = await db.queryByGSI1(clientId, { entityType: "InventoryChannelUpdate", limit, reverse: true });
  return items as InventoryChannelUpdate[];
}

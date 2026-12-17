/**
 * Shared, versioned access to a live Amazon Sales Order for the Easy Ship lifecycle
 * (plan v1.3). Every change replaces the whole order under its updatedAt version, so
 * a sync and an employee can never overwrite each other.
 */
import { randomUUID } from "node:crypto";
import * as db from "../dynamodb.js";
import { buildEntry, type TimelineKind } from "../models/doc-timeline.js";
import type { GoodsSalesOrder } from "../models/goods-sales-order.js";

/** A request that cannot be applied to the order in its current state (HTTP 409). */
export class MarketplaceConflict extends Error {}

export type OrderWrite = Parameters<typeof db.transactReplacements>[0][number];
export type OrderCheck = NonNullable<Parameters<typeof db.transactReplacements>[1]>[number];

export const nextTimestamp = (previous: string) =>
  new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();

/** Marketplaces whose live orders run the full WhizUnik order-to-cash flow (reserve, pick & pack, invoice, payment). */
export const LIVE_FLOW_CHANNELS = ["Amazon", "Flipkart"] as const;

export function isLiveFlowOrder(so: Pick<GoodsSalesOrder, "channel" | "externalOrderId" | "demo"> | null | undefined): boolean {
  return Boolean(so && so.externalOrderId && so.demo !== true && (LIVE_FLOW_CHANNELS as readonly string[]).includes(so.channel ?? ""));
}

/** A live (never a labelled demo) Amazon or Flipkart Sales Order, read consistently. */
export async function readAmazonOrder(id: string): Promise<GoodsSalesOrder> {
  const so = (await db.getItem(`GOODS_SO#${id}`, undefined, true)) as GoodsSalesOrder | null;
  if (!so || !isLiveFlowOrder(so)) {
    throw new MarketplaceConflict("A live Amazon or Flipkart sales order is required");
  }
  return so;
}

/** Timeline entry for the order, written in the same transaction as the change it describes. */
export function orderTimeline(
  so: Pick<GoodsSalesOrder, "id" | "clientId" | "soNumber">,
  now: string,
  text: string,
  options: { kind?: TimelineKind; prevStatus?: string | null; newStatus?: string | null; actor?: string | null } = {},
): OrderWrite {
  return {
    item: buildEntry({
      clientId: so.clientId, docType: "sales_order", docId: so.id, docNumber: so.soNumber,
      kind: options.kind ?? (options.newStatus ? "status_change" : "system"),
      actorId: options.actor ?? null, text,
      prevStatus: options.prevStatus ?? null, newStatus: options.newStatus ?? null,
    }, randomUUID(), now),
    expected: null,
  };
}

type Change = { patch: Partial<GoodsSalesOrder>; writes?: OrderWrite[]; checks?: OrderCheck[] } | null;

/** Apply a change to the order under its version, retrying when a sync or another user got there first. */
export async function mutateOrder(
  id: string,
  change: (so: GoodsSalesOrder, now: string) => Change | Promise<Change>,
): Promise<{ order: GoodsSalesOrder; changed: boolean }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readAmazonOrder(id);
    const now = nextTimestamp(so.updatedAt);
    const result = await change(so, now);
    if (!result) return { order: so, changed: false };
    const order: GoodsSalesOrder = { ...so, ...result.patch, updatedAt: now };
    const committed = await db.transactReplacements(
      [{ item: order, expected: { updatedAt: so.updatedAt } }, ...(result.writes ?? [])],
      result.checks ?? [],
    );
    if (committed) return { order, changed: true };
  }
  throw new MarketplaceConflict("The order changed while saving. Refresh and retry.");
}

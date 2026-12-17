import { v4 as uuid } from "uuid";
import * as db from "../dynamodb.js";

export interface MarketplaceFlipkartListing {
  pk: string;
  sk: string;
  gsi1pk: string;
  gsi1sk: string;
  entityType: "MarketplaceFlipkartListing";
  id: string;
  clientId: string;
  fsn: string;
  sku: string;
  title: string;
  listingStatus: "ACTIVE" | "INACTIVE" | "BLOCKED" | string;
  mrp: number;
  sellingPrice: number;
  stockCount: number;
  flipkartAssured: boolean;
  procurementType: "REGULAR" | "EXPRESS" | "DOMESTIC";
  rating?: number;
  /** "flipkart_api" for listings read from the Flipkart Seller API; absent on old sample rows. */
  source?: "flipkart_api";
  listingId?: string | null;
  hsn?: string | null;
  taxCode?: string | null;
  fulfillmentProfile?: string | null;
  dispatchSla?: number | null;
  locations?: { id: string; status: string; inventory: number }[];
  lastSyncedAt?: string;
  createdAt: string;
  updatedAt: string;
}

function key(id: string) {
  return { pk: `MARKETPLACE_FLIPKART_LISTING#${id}`, sk: `MARKETPLACE_FLIPKART_LISTING#${id}` };
}

export async function list(clientId?: string): Promise<MarketplaceFlipkartListing[]> {
  if (clientId) {
    const { items } = await db.queryByGSI1(clientId, {
      entityType: "MarketplaceFlipkartListing",
      limit: 1000,
    });
    return items as MarketplaceFlipkartListing[];
  }
  return db.scanByType("MarketplaceFlipkartListing", { limit: 1000 }) as Promise<MarketplaceFlipkartListing[]>;
}

export async function aggregate(clientId?: string) {
  const items = await list(clientId);
  let active = 0;
  let inactive = 0;
  let blocked = 0;
  let assuredCount = 0;

  for (const item of items) {
    if (item.listingStatus === "ACTIVE") active++;
    else if (item.listingStatus === "INACTIVE") inactive++;
    else if (item.listingStatus === "BLOCKED") blocked++;
    if (item.flipkartAssured) assuredCount++;
  }

  return {
    total: items.length,
    active,
    inactive,
    blocked,
    assuredCount,
  };
}

export async function create(
  data: Partial<MarketplaceFlipkartListing> & {
    clientId: string;
    fsn: string;
    sku: string;
    title: string;
    mrp: number;
    sellingPrice: number;
  }
): Promise<MarketplaceFlipkartListing> {
  const id = uuid();
  const now = db.nowISO();

  const item: MarketplaceFlipkartListing = {
    ...key(id),
    gsi1pk: `CLIENT#${data.clientId}`,
    gsi1sk: `MarketplaceFlipkartListing#${now}`,
    entityType: "MarketplaceFlipkartListing",
    id,
    clientId: data.clientId,
    fsn: data.fsn,
    sku: data.sku,
    title: data.title,
    listingStatus: data.listingStatus || "ACTIVE",
    mrp: Number(data.mrp),
    sellingPrice: Number(data.sellingPrice),
    stockCount: Number(data.stockCount || 50),
    flipkartAssured: data.flipkartAssured ?? true,
    procurementType: data.procurementType || "REGULAR",
    rating: data.rating || 4.4,
    createdAt: now,
    updatedAt: now,
  };

  await db.putItem(item);
  return item;
}


/** Record id of a listing read from the Flipkart API: one record per seller SKU. */
export const apiListingId = (sku: string) => `fk-${sku.trim().toUpperCase()}`;

/** Every listing record read from the Flipkart API (sample rows left out), following GSI1 pages. */
export async function listFromApi(clientId: string, max = 20000): Promise<MarketplaceFlipkartListing[]> {
  const out: MarketplaceFlipkartListing[] = [];
  let start: Record<string, any> | undefined;
  do {
    const { items, lastKey } = await db.queryByGSI1(clientId, { entityType: "MarketplaceFlipkartListing", limit: 1000, exclusiveStartKey: start });
    out.push(...(items as MarketplaceFlipkartListing[]).filter((item) => item.source === "flipkart_api"));
    start = lastKey;
  } while (start && out.length < max);
  return out;
}

const LISTING_TRACKED = ["fsn", "title", "listingStatus", "mrp", "sellingPrice", "stockCount", "procurementType", "listingId", "hsn",
  "taxCode", "fulfillmentProfile", "dispatchSla", "locations"] as const;

/** Create or update the listing record of one SKU; an unchanged listing is not rewritten. */
export async function upsertFromApi(
  data: Pick<MarketplaceFlipkartListing, "clientId" | "sku" | "fsn" | "title" | "listingStatus" | "mrp" | "sellingPrice" | "stockCount"
    | "procurementType" | "flipkartAssured" | "listingId" | "hsn" | "taxCode" | "fulfillmentProfile" | "dispatchSla" | "locations">,
  current: MarketplaceFlipkartListing | null,
  now = db.nowISO(),
): Promise<"created" | "updated" | "unchanged"> {
  if (current && LISTING_TRACKED.every((k) => JSON.stringify((current as any)[k] ?? null) === JSON.stringify((data as any)[k] ?? null))) return "unchanged";
  const id = apiListingId(data.sku);
  const item: MarketplaceFlipkartListing = {
    ...(current ?? {}),
    ...data,
    ...key(id),
    gsi1pk: `CLIENT#${data.clientId}`,
    gsi1sk: current?.gsi1sk ?? `MarketplaceFlipkartListing#${now}`,
    entityType: "MarketplaceFlipkartListing",
    id,
    source: "flipkart_api",
    lastSyncedAt: now,
    createdAt: current?.createdAt ?? now,
    updatedAt: now,
  } as MarketplaceFlipkartListing;
  await db.putItem(item);
  return current ? "updated" : "created";
}

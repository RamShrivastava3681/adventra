import { createHash } from "node:crypto";
import * as db from "../dynamodb.js";

export interface ShopifyConnection {
  clientId: string;
  shopDomain: string;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
  scopes: string[];
  connectedAt: string;
  updatedAt: string;
}

export interface ShopifyOAuthState {
  clientId: string;
  shopDomain: string;
  expiresAt: number;
}

const connectionKey = (clientId: string) => `SHOPIFY_CONNECTION#${clientId}`;
const stateKey = (state: string) =>
  `SHOPIFY_OAUTH_STATE#${createHash("sha256").update(state).digest("hex")}`;

export async function getConnection(clientId: string): Promise<ShopifyConnection | null> {
  return (await db.getItem(connectionKey(clientId))) as ShopifyConnection | null;
}

export async function saveConnection(
  clientId: string,
  connection: Omit<ShopifyConnection, "clientId" | "connectedAt" | "updatedAt">,
): Promise<void> {
  const key = connectionKey(clientId);
  const now = db.nowISO();
  const item = {
    pk: key,
    sk: key,
    gsi1pk: `CLIENT#${clientId}`,
    gsi1sk: `ShopifyConnection#${connection.shopDomain}`,
    entityType: "ShopifyConnection",
    clientId,
    ...connection,
    connectedAt: now,
    updatedAt: now,
  };
  if (await db.putItemIfAbsent(item)) return;

  const previous = await getConnection(clientId);
  if (!previous || previous.shopDomain !== connection.shopDomain) {
    throw new Error("A different Shopify store is already connected for this customer.");
  }
  const updated = await db.updateItemIf(
    key,
    key,
    {
      ...connection,
      connectedAt: previous.connectedAt,
      updatedAt: now,
    },
    "#domain = :domain",
    { ":domain": connection.shopDomain },
    true,
    { "#domain": "shopDomain" },
  );
  if (!updated) throw new Error("Shopify connection changed before the update completed.");
}

export async function saveOAuthState(state: string, value: ShopifyOAuthState): Promise<void> {
  const key = stateKey(state);
  await db.putItem({
    pk: key,
    sk: key,
    entityType: "ShopifyOAuthState",
    ...value,
    ttl: value.expiresAt,
  });
}

export async function getOAuthState(state: string): Promise<ShopifyOAuthState | null> {
  const item = (await db.getItem(stateKey(state))) as (ShopifyOAuthState & { consumedAt?: number }) | null;
  if (!item || item.consumedAt || item.expiresAt <= Math.floor(Date.now() / 1000)) return null;
  return item;
}

export async function consumeOAuthState(state: string): Promise<ShopifyOAuthState | null> {
  const key = stateKey(state);
  const item = (await db.getItem(key)) as (ShopifyOAuthState & { consumedAt?: number }) | null;
  if (!item || item.consumedAt || item.expiresAt <= Math.floor(Date.now() / 1000)) return null;

  const consumed = await db.updateItemIf(
    key,
    key,
    { consumedAt: Math.floor(Date.now() / 1000) },
    "attribute_not_exists(consumedAt) AND expiresAt = :expiresAt",
    { ":expiresAt": item.expiresAt },
  );
  return consumed ? item : null;
}

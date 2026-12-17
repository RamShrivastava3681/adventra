import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import * as ShopifyConnection from "../models/shopify-connection.js";

const OAUTH_STATE_TTL_SECONDS = 10 * 60;
const TOKEN_TIMEOUT_MS = 15_000;
const REFRESH_WINDOW_MS = 60_000;
const refreshes = new Map<string, Promise<ShopifyConnection.ShopifyConnection>>();

export class ShopifyOAuthError extends Error {}

export function normalizeShopDomain(value: unknown): string {
  if (typeof value !== "string") throw new ShopifyOAuthError("Enter your Shopify myshopify.com domain.");
  const shop = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) {
    throw new ShopifyOAuthError("Enter a valid store domain, such as your-store.myshopify.com.");
  }
  return shop;
}

export function callbackUrl(): string {
  return new URL("/api/shopify/oauth/callback", config.appUrl).toString();
}

export async function createAuthorizationUrl(clientId: string, shopDomain: string): Promise<string> {
  if (!config.shopify.oauthConfigured) {
    throw new ShopifyOAuthError("Shopify OAuth is not configured on the server.");
  }

  const state = randomBytes(32).toString("base64url");
  await ShopifyConnection.saveOAuthState(state, {
    clientId,
    shopDomain,
    expiresAt: Math.floor(Date.now() / 1000) + OAUTH_STATE_TTL_SECONDS,
  });

  const url = new URL(`https://${shopDomain}/admin/oauth/authorize`);
  url.searchParams.set("client_id", config.shopify.clientId);
  url.searchParams.set("scope", config.shopify.scopes.join(","));
  url.searchParams.set("redirect_uri", callbackUrl());
  url.searchParams.set("state", state);
  return url.toString();
}

export function verifyCallbackHmac(rawUrl: string, providedHmac: string | null): boolean {
  if (!config.shopify.clientSecret || !providedHmac || !/^[a-f0-9]{64}$/i.test(providedHmac)) return false;
  const query = rawUrl.includes("?") ? rawUrl.slice(rawUrl.indexOf("?") + 1) : "";
  const params = new URLSearchParams(query);
  const grouped = new Map<string, string[]>();
  for (const [key, value] of params) {
    if (key === "hmac" || key === "signature") continue;
    grouped.set(key, [...(grouped.get(key) ?? []), value]);
  }
  const message = [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, values]) => `${key}=${values.join(",")}`)
    .join("&");
  const expected = createHmac("sha256", config.shopify.clientSecret).update(message).digest();
  const actual = Buffer.from(providedHmac, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
}

async function postTokenRequest(shopDomain: string, body: Record<string, string | number>): Promise<TokenResponse> {
  const response = await fetch(`https://${shopDomain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!response.ok) throw new ShopifyOAuthError(`Shopify token request failed (HTTP ${response.status}).`);
  const token = (await response.json()) as TokenResponse;
  if (
    typeof token.access_token !== "string" ||
    typeof token.refresh_token !== "string" ||
    typeof token.expires_in !== "number" ||
    typeof token.refresh_token_expires_in !== "number"
  ) {
    throw new ShopifyOAuthError("Shopify returned an incomplete token response.");
  }
  return token;
}

export async function exchangeAuthorizationCode(shopDomain: string, code: string) {
  const token = await postTokenRequest(shopDomain, {
    client_id: config.shopify.clientId,
    client_secret: config.shopify.clientSecret,
    code,
    expiring: 1,
  });
  return {
    accessToken: token.access_token!,
    refreshToken: token.refresh_token!,
    accessTokenExpiresAt: Date.now() + token.expires_in! * 1000,
    refreshTokenExpiresAt: Date.now() + token.refresh_token_expires_in! * 1000,
    scopes: (token.scope ?? config.shopify.scopes.join(",")).split(",").map((scope) => scope.trim()).filter(Boolean),
  };
}

export async function getAccessToken(clientId: string): Promise<{
  shopDomain: string;
  accessToken: string;
}> {
  const connection = await ShopifyConnection.getConnection(clientId);
  if (!connection) throw new ShopifyOAuthError("Connect a Shopify store before syncing.");
  if (connection.accessTokenExpiresAt > Date.now() + REFRESH_WINDOW_MS) {
    return { shopDomain: connection.shopDomain, accessToken: connection.accessToken };
  }
  if (connection.refreshTokenExpiresAt <= Date.now()) {
    throw new ShopifyOAuthError("Shopify authorization expired. Reconnect your store.");
  }

  let pending = refreshes.get(clientId);
  if (!pending) {
    pending = (async () => {
      const current = await ShopifyConnection.getConnection(clientId);
      if (!current) throw new ShopifyOAuthError("Connect a Shopify store before syncing.");
      if (current.accessTokenExpiresAt > Date.now() + REFRESH_WINDOW_MS) return current;

      const token = await postTokenRequest(current.shopDomain, {
        client_id: config.shopify.clientId,
        client_secret: config.shopify.clientSecret,
        grant_type: "refresh_token",
        refresh_token: current.refreshToken,
      });
      await ShopifyConnection.saveConnection(clientId, {
        shopDomain: current.shopDomain,
        accessToken: token.access_token!,
        refreshToken: token.refresh_token!,
        accessTokenExpiresAt: Date.now() + token.expires_in! * 1000,
        refreshTokenExpiresAt: Date.now() + token.refresh_token_expires_in! * 1000,
        scopes: (token.scope ?? current.scopes.join(",")).split(",").map((scope) => scope.trim()).filter(Boolean),
      });
      const updated = await ShopifyConnection.getConnection(clientId);
      if (!updated) throw new ShopifyOAuthError("Shopify connection could not be saved.");
      return updated;
    })();
    refreshes.set(clientId, pending);
  }

  try {
    const updated = await pending;
    return { shopDomain: updated.shopDomain, accessToken: updated.accessToken };
  } finally {
    if (refreshes.get(clientId) === pending) refreshes.delete(clientId);
  }
}

/**
 * Shared dashboard API for marketplace channels (Shopify, AJIO).
 *
 *   GET  /channels/:channel/dashboard  status + orders + inventory + returns
 *   POST /channels/:channel/sync       start a sync in the background
 *
 * Data comes only from the channel's own API; until a channel is connected
 * the dashboard is empty and says what is missing.
 */
import { Router, Request, Response } from "express";
import { authMiddleware } from "../middleware/auth.js";
import { requireChannelSync } from "../middleware/roles.js";
import { config } from "../config.js";
import * as ChannelModel from "../models/marketplace-channel.js";
import * as ShopifyConnection from "../models/shopify-connection.js";
import { syncShopify } from "../services/shopify-api.service.js";
import {
  callbackUrl,
  createAuthorizationUrl,
  exchangeAuthorizationCode,
  normalizeShopDomain,
  ShopifyOAuthError,
  verifyCallbackHmac,
} from "../services/shopify-oauth.service.js";

const router = Router();

const CHANNELS: ChannelModel.Channel[] = ["shopify", "ajio"];
const running = new Set<string>();

function channelOf(req: Request, res: Response): ChannelModel.Channel | null {
  const ch = String(req.params.channel).toLowerCase() as ChannelModel.Channel;
  if (!CHANNELS.includes(ch)) {
    res.status(404).json({ success: false, error: "Unknown channel" });
    return null;
  }
  return ch;
}

function connection(
  channel: ChannelModel.Channel,
  shopifyConnection?: ShopifyConnection.ShopifyConnection | null,
) {
  if (channel === "shopify") {
    return {
      connected: Boolean(shopifyConnection),
      account: shopifyConnection?.shopDomain ?? null,
      canSync: Boolean(shopifyConnection),
      canConnect: config.shopify.oauthConfigured,
      notConnectedMessage: config.shopify.oauthConfigured
        ? "Connect your Shopify store to sync its orders, inventory and returns."
        : "Shopify OAuth is not configured. Set SHOPIFY_API_KEY and SHOPIFY_API_SECRET on the server.",
    };
  }
  const a = config.ajio;
  return {
    connected: a.isConfigured,
    account: a.sellerId || null,
    canConnect: false,
    // No AJIO API client yet: AJIO shares API access and docs only after OMS approval.
    canSync: false,
    notConnectedMessage:
      "AJIO does not offer a public seller API. Access is given to approved OMS partners; orders, stock and returns will appear here once AJIO shares API access for WhizUnik.",
  };
}

router.post("/shopify/oauth/start", authMiddleware, requireChannelSync, async (req: Request, res: Response) => {
  try {
    const clientId = req.user!.userId;
    const shopDomain = normalizeShopDomain(req.body?.shop);
    const existing = await ShopifyConnection.getConnection(clientId);
    if (existing && existing.shopDomain !== shopDomain) {
      return res.status(409).json({
        success: false,
        error: `This Adventra customer is already connected to ${existing.shopDomain}.`,
      });
    }
    const authorizationUrl = await createAuthorizationUrl(clientId, shopDomain);
    return res.json({ success: true, authorizationUrl });
  } catch (err) {
    if (err instanceof ShopifyOAuthError) {
      const status = err.message.includes("not configured") ? 503 : 400;
      return res.status(status).json({ success: false, error: err.message });
    }
    console.error("[shopify] Could not start OAuth:", err);
    return res.status(500).json({ success: false, error: "Could not start Shopify authorization." });
  }
});

router.get("/shopify/oauth/callback", async (req: Request, res: Response) => {
  try {
    const params = new URLSearchParams(req.originalUrl.split("?")[1] ?? "");
    const hmac = params.get("hmac");
    const shopDomain = normalizeShopDomain(params.get("shop"));
    const code = params.get("code");
    const state = params.get("state");

    if (!verifyCallbackHmac(req.originalUrl, hmac)) {
      return res.status(401).json({ success: false, error: "Shopify authorization signature is invalid." });
    }
    if (!code || !state) {
      return res.status(400).json({ success: false, error: "Shopify authorization response is incomplete." });
    }

    const pending = await ShopifyConnection.getOAuthState(state);
    if (!pending || pending.shopDomain !== shopDomain) {
      return res.status(400).json({ success: false, error: "Shopify authorization state is invalid or expired." });
    }
    const consumed = await ShopifyConnection.consumeOAuthState(state);
    if (!consumed || consumed.clientId !== pending.clientId) {
      return res.status(400).json({ success: false, error: "Shopify authorization state has already been used." });
    }

    const existing = await ShopifyConnection.getConnection(consumed.clientId);
    if (existing && existing.shopDomain !== shopDomain) {
      return res.status(409).json({ success: false, error: "This Adventra customer is already connected to another Shopify store." });
    }

    const tokens = await exchangeAuthorizationCode(shopDomain, code);
    await ShopifyConnection.saveConnection(consumed.clientId, { shopDomain, ...tokens });
    return res.redirect(303, `${config.appUrl}/app/shopify-dashboard?shopify=connected`);
  } catch (err) {
    if (err instanceof ShopifyOAuthError) {
      return res.status(400).json({ success: false, error: err.message });
    }
    console.error("[shopify] OAuth callback failed:", err);
    return res.status(500).json({ success: false, error: "Shopify connection failed. Return to Adventra and try again." });
  }
});

router.get("/channels/:channel/dashboard", authMiddleware, async (req: Request, res: Response) => {
  try {
    const channel = channelOf(req, res);
    if (!channel) return;
    const clientId = req.user!.userId;
    const shopifyConnection =
      channel === "shopify" ? await ShopifyConnection.getConnection(clientId) : null;
    const [orders, inventory, returns, sync] = await Promise.all([
      ChannelModel.listOrders(channel, channel === "shopify" ? clientId : undefined),
      ChannelModel.listInventory(channel, channel === "shopify" ? clientId : undefined),
      ChannelModel.listReturns(channel, channel === "shopify" ? clientId : undefined),
      ChannelModel.getSyncState(channel, channel === "shopify" ? clientId : undefined),
    ]);
    const strip = <T extends Record<string, any>>(
      { pk, sk, gsi1pk, gsi1sk, entityType, clientId: _clientId, ...rest }: T,
    ) => rest;
    res.json({
      success: true,
      status: {
        ...connection(channel, shopifyConnection),
        syncing: running.has(`${channel}:${channel === "shopify" ? clientId : "shared"}`),
        ...sync,
      },
      orders: orders.map(strip),
      inventory: inventory.map(strip),
      returns: returns.map(strip),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/channels/:channel/sync", authMiddleware, requireChannelSync, async (req: Request, res: Response) => {
  const channel = channelOf(req, res);
  if (!channel) return;
  const clientId = req.user!.userId;
  const shopifyConnection =
    channel === "shopify" ? await ShopifyConnection.getConnection(clientId) : null;
  const conn = connection(channel, shopifyConnection);
  if (!conn.canSync) return res.status(400).json({ success: false, error: conn.notConnectedMessage });
  const runningKey = `${channel}:${channel === "shopify" ? clientId : "shared"}`;
  if (running.has(runningKey)) return res.json({ success: true, started: false, message: "A sync is already running" });

  running.add(runningKey);
  const job = channel === "shopify" ? syncShopify(clientId) : Promise.reject(new Error("No sync for this channel"));
  job
    .catch((err) => console.error(`[${channel}] sync failed:`, err?.message))
    .finally(() => running.delete(runningKey));
  res.status(202).json({ success: true, started: true });
});

export default router;

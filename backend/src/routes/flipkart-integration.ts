import { Router, Request, Response } from "express";
import { authMiddleware } from "../middleware/auth.js";
import { requireChannelSync } from "../middleware/roles.js";
import { config } from "../config.js";
import * as FlipkartOrderModel from "../models/marketplace-flipkart-order.js";
import * as FlipkartInventoryModel from "../models/marketplace-flipkart-inventory.js";
import * as FlipkartListingModel from "../models/marketplace-flipkart-listing.js";
import * as FlipkartReturnModel from "../models/marketplace-flipkart-return.js";
import * as AuditLog from "../models/audit-log.js";
import { FlipkartApiError } from "../services/flipkart-api.service.js";
import { FlipkartStockError, updateFlipkartStock } from "../services/flipkart-stock.service.js";
import { lastFlipkartRun, runFlipkartSync } from "../services/flipkart-sync.service.js";
import { easyShipBoard } from "../services/amazon-easy-ship.service.js";

const router = Router();

// ── In-Memory Module Sync State ──────────────────────────────────────────────
interface ModuleSyncState {
  module: string;
  status: "SYNCHRONIZED" | "PENDING_CONFIGURATION" | "SYNCING" | "ERROR";
  lastSync: string | null;
  lastAttemptedAt: string | null;
  records: number;
  message?: string;
}

/**
 * With Flipkart keys configured, orders come from the Flipkart Seller API. Listings, inventory and
 * returns are not read from Flipkart yet, so those tabs stay empty instead of showing sample data.
 */
const LIVE_MODULES = new Set(["orders", "inventory", "listings", "returns"]);

/** Inventory rows from the listings read from Flipkart: the stock at the seller's Flipkart locations. */
function inventoryFromListings(listings: FlipkartListingModel.MarketplaceFlipkartListing[]) {
  return listings.map((listing) => {
    const stock = Number(listing.stockCount) || 0;
    return {
      id: listing.id, clientId: listing.clientId, fsn: listing.fsn, sku: listing.sku, title: listing.title,
      availableStock: stock, reservedStock: 0,
      fulfilmentCenter: listing.fulfillmentProfile === "FBF" ? "Flipkart fulfilment centre" : "Seller warehouse (Flipkart location)",
      status: stock === 0 ? "OUT_OF_STOCK" : stock < 15 ? "LOW_STOCK" : "IN_STOCK",
      mrp: listing.mrp, sellingPrice: listing.sellingPrice, listingStatus: listing.listingStatus,
      // Flipkart keeps the stock of its own fulfilment centres (FBF); only seller locations can be updated.
      locations: listing.fulfillmentProfile === "FBF" ? [] : (listing.locations ?? []).filter((loc) => loc.status === "ENABLED"),
      updatedAt: listing.lastSyncedAt ?? listing.updatedAt, createdAt: listing.createdAt,
    };
  });
}

/** Module status from the latest Flipkart sync run (manual or scheduled). */
function modulesFromRun() {
  const run = lastFlipkartRun();
  if (!run) return null;
  const at = run.result.finishedAt;
  const failed = (text: string) => run.catalogue?.errors.find((error) => error.startsWith(text)) ?? null;
  const listingsError = failed("Listings");
  const returnsError = failed("Returns");
  const listings = run.catalogue?.listings;
  const returns = run.catalogue?.returns;
  const state = (module: string, ok: boolean, records: number, message: string) => ({
    module, status: ok ? "SYNCHRONIZED" : "ERROR", lastSync: ok ? at : null, lastAttemptedAt: at, records, message,
  });
  return [
    state("orders", run.result.ok, run.result.orderItems,
      `${run.result.orderItems} order items read (${run.result.created} new, ${run.result.updated} changed)`),
    state("inventory", !!listings && !listingsError, listings?.read ?? 0,
      listingsError ?? `Stock of ${listings?.read ?? 0} listings at the seller's Flipkart locations`),
    state("listings", !!listings && !listingsError, listings?.read ?? 0, listingsError
      ?? `${listings?.read ?? 0} listings read for the SKUs in Flipkart orders${listings?.missing ? ` · ${listings.missing} SKUs not found on Flipkart` : ""}${
        listings?.unreadable.length ? ` · ${listings.unreadable.length} SKUs Flipkart's listings API cannot read (${listings.unreadable.slice(0, 3).join(", ")})` : ""}`),
    state("returns", !!returns && !returnsError, returns?.read ?? 0, returnsError ?? `${returns?.read ?? 0} customer and courier returns read`),
  ];
}
const NOT_CONNECTED = "Not read from Flipkart yet";

const syncStateMap: Record<string, ModuleSyncState> = {
  orders: {
    module: "orders",
    status: "PENDING_CONFIGURATION",
    lastSync: null,
    lastAttemptedAt: null,
    records: 0,
    message: config.flipkart.isConfigured ? "Not synced yet" : "Waiting for Flipkart API credentials",
  },
  inventory: {
    module: "inventory",
    status: "PENDING_CONFIGURATION",
    lastSync: null,
    lastAttemptedAt: null,
    records: 0,
    message: config.flipkart.isConfigured ? "Not synced yet" : "Waiting for Flipkart API credentials",
  },
  listings: {
    module: "listings",
    status: "PENDING_CONFIGURATION",
    lastSync: null,
    lastAttemptedAt: null,
    records: 0,
    message: config.flipkart.isConfigured ? "Not synced yet" : "Waiting for Flipkart API credentials",
  },
  returns: {
    module: "returns",
    status: "PENDING_CONFIGURATION",
    lastSync: null,
    lastAttemptedAt: null,
    records: 0,
    message: config.flipkart.isConfigured ? "Not synced yet" : "Waiting for Flipkart API credentials",
  },
};

// ── Helper: Initial Seed Data for Instant Preview ────────────────────────────
async function ensureSampleData(clientId: string) {
  const existingOrders = await FlipkartOrderModel.list(clientId);
  if (existingOrders.length > 0) return;

  const now = new Date();
  const todayStr = now.toISOString().split("T")[0];
  const yesterdayStr = new Date(now.getTime() - 86400000).toISOString().split("T")[0];
  const twoDaysAgoStr = new Date(now.getTime() - 172800000).toISOString().split("T")[0];
  const threeDaysAgoStr = new Date(now.getTime() - 259200000).toISOString().split("T")[0];

  // 1. Seed Listings
  const listingsData = [
    {
      fsn: "SHOEGF882910AKD1",
      sku: "ADV-RUN-PRO-BLU-42",
      title: "Adventra Pro Carbon Running Shoes (Electric Blue, Size 9 UK)",
      mrp: 5999,
      sellingPrice: 3899,
      stockCount: 45,
      flipkartAssured: true,
      procurementType: "REGULAR" as const,
      rating: 4.6,
    },
    {
      fsn: "SHOEGF882910AKD2",
      sku: "ADV-RUN-PRO-BLK-42",
      title: "Adventra Pro Carbon Running Shoes (Stealth Black, Size 9 UK)",
      mrp: 5999,
      sellingPrice: 3999,
      stockCount: 12,
      flipkartAssured: true,
      procurementType: "EXPRESS" as const,
      rating: 4.5,
    },
    {
      fsn: "TSHRTK771029BTY4",
      sku: "ADV-DRY-TEE-GRY-L",
      title: "Adventra AeroDry Quick-Dry Training T-Shirt (Heather Grey, L)",
      mrp: 1499,
      sellingPrice: 899,
      stockCount: 88,
      flipkartAssured: true,
      procurementType: "REGULAR" as const,
      rating: 4.3,
    },
    {
      fsn: "TRKPK551982KLD9",
      sku: "ADV-HIKE-PACK-35L",
      title: "Adventra Summit 35L Waterproof Hiking Rucksack (Olive Green)",
      mrp: 4499,
      sellingPrice: 2799,
      stockCount: 20,
      flipkartAssured: true,
      procurementType: "DOMESTIC" as const,
      rating: 4.7,
    },
    {
      fsn: "GLVSP339182KLM8",
      sku: "ADV-GRIP-GLV-XL",
      title: "Adventra Thermal Grip Cycling & Trekking Gloves (Unisex, XL)",
      mrp: 1299,
      sellingPrice: 699,
      stockCount: 5,
      flipkartAssured: false,
      procurementType: "REGULAR" as const,
      rating: 4.2,
    },
  ];

  for (const item of listingsData) {
    await FlipkartListingModel.create({ clientId, ...item });
    await FlipkartInventoryModel.create({
      clientId,
      fsn: item.fsn,
      sku: item.sku,
      title: item.title,
      availableStock: item.stockCount,
      sellingPrice: item.sellingPrice,
      mrp: item.mrp,
    });
  }

  // 2. Seed Orders
  const sampleOrders = [
    {
      flipkartOrderId: "OD131928374659102938",
      orderItemId: "OI9981273645",
      orderDate: todayStr,
      fsn: "SHOEGF882910AKD1",
      sku: "ADV-RUN-PRO-BLU-42",
      title: "Adventra Pro Carbon Running Shoes (Electric Blue, Size 9 UK)",
      quantity: 1,
      sellingPrice: 3899,
      totalPrice: 3899,
      taxAmount: 702,
      fulfilmentType: "FBF" as const,
      orderStatus: "APPROVED" as const,
      paymentType: "PREPAID" as const,
      deliveryAddress: {
        name: "Vikram Sharma",
        city: "Bengaluru",
        state: "Karnataka",
        postalCode: "560034",
      },
    },
    {
      flipkartOrderId: "OD131928374659102939",
      orderItemId: "OI9981273646",
      orderDate: todayStr,
      fsn: "TSHRTK771029BTY4",
      sku: "ADV-DRY-TEE-GRY-L",
      title: "Adventra AeroDry Quick-Dry Training T-Shirt (Heather Grey, L)",
      quantity: 2,
      sellingPrice: 899,
      totalPrice: 1798,
      taxAmount: 324,
      fulfilmentType: "Smart" as const,
      orderStatus: "PACKING" as const,
      paymentType: "PREPAID" as const,
      deliveryAddress: {
        name: "Pooja Hegde",
        city: "Mumbai",
        state: "Maharashtra",
        postalCode: "400050",
      },
    },
    {
      flipkartOrderId: "OD131928374659102940",
      orderItemId: "OI9981273647",
      orderDate: yesterdayStr,
      fsn: "TRKPK551982KLD9",
      sku: "ADV-HIKE-PACK-35L",
      title: "Adventra Summit 35L Waterproof Hiking Rucksack (Olive Green)",
      quantity: 1,
      sellingPrice: 2799,
      totalPrice: 2799,
      taxAmount: 504,
      fulfilmentType: "Non-Smart" as const,
      orderStatus: "READY_TO_DISPATCH" as const,
      paymentType: "COD" as const,
      deliveryAddress: {
        name: "Rahul Nair",
        city: "Kochi",
        state: "Kerala",
        postalCode: "682016",
      },
    },
    {
      flipkartOrderId: "OD131928374659102941",
      orderItemId: "OI9981273648",
      orderDate: yesterdayStr,
      fsn: "SHOEGF882910AKD2",
      sku: "ADV-RUN-PRO-BLK-42",
      title: "Adventra Pro Carbon Running Shoes (Stealth Black, Size 9 UK)",
      quantity: 1,
      sellingPrice: 3999,
      totalPrice: 3999,
      taxAmount: 720,
      fulfilmentType: "FBF" as const,
      orderStatus: "DISPATCHED" as const,
      paymentType: "PREPAID" as const,
      deliveryAddress: {
        name: "Amitav Roy",
        city: "Kolkata",
        state: "West Bengal",
        postalCode: "700029",
      },
      trackingId: "FKDLV881726354",
    },
    {
      flipkartOrderId: "OD131928374659102942",
      orderItemId: "OI9981273649",
      orderDate: twoDaysAgoStr,
      fsn: "SHOEGF882910AKD1",
      sku: "ADV-RUN-PRO-BLU-42",
      title: "Adventra Pro Carbon Running Shoes (Electric Blue, Size 9 UK)",
      quantity: 1,
      sellingPrice: 3899,
      totalPrice: 3899,
      taxAmount: 702,
      fulfilmentType: "FBF" as const,
      orderStatus: "DELIVERED" as const,
      paymentType: "PREPAID" as const,
      deliveryAddress: {
        name: "Deepak Verma",
        city: "New Delhi",
        state: "Delhi",
        postalCode: "110001",
      },
      trackingId: "FKDLV881726300",
      invoiceNumber: "INV-FK-2026-081",
    },
    {
      flipkartOrderId: "OD131928374659102943",
      orderItemId: "OI9981273650",
      orderDate: threeDaysAgoStr,
      fsn: "GLVSP339182KLM8",
      sku: "ADV-GRIP-GLV-XL",
      title: "Adventra Thermal Grip Cycling & Trekking Gloves (Unisex, XL)",
      quantity: 1,
      sellingPrice: 699,
      totalPrice: 699,
      taxAmount: 126,
      fulfilmentType: "Non-Smart" as const,
      orderStatus: "RETURNED" as const,
      paymentType: "COD" as const,
      deliveryAddress: {
        name: "Rohit Khanna",
        city: "Pune",
        state: "Maharashtra",
        postalCode: "411004",
      },
    },
  ];

  for (const order of sampleOrders) {
    await FlipkartOrderModel.create({ clientId, ...order });
  }

  // 3. Seed Return
  await FlipkartReturnModel.create({
    clientId,
    returnId: "FKRET192837465",
    flipkartOrderId: "OD131928374659102943",
    orderItemId: "OI9981273650",
    fsn: "GLVSP339182KLM8",
    sku: "ADV-GRIP-GLV-XL",
    title: "Adventra Thermal Grip Cycling & Trekking Gloves (Unisex, XL)",
    returnType: "CUSTOMER_RETURN",
    reason: "Size too large for palm",
    refundAmount: 699,
    status: "COMPLETED",
    returnDate: yesterdayStr,
  });
}

// ===================== APPLICATION & CONFIG STATUS =====================

/** Client id Flipkart data is stored under: the shared seller client when set, else the user. */
function flipkartClientId(req: Request): string {
  return config.flipkart.sharedClientId ?? (req as any).user.userId;
}

/** Sample preview data is used only while no Flipkart keys are configured. */
async function previewData(clientId: string) {
  if (!config.flipkart.isConfigured) await ensureSampleData(clientId);
}

const lastSyncResult = () => lastFlipkartRun()?.result ?? null;

/**
 * GET /flipkart/application-status
 * Checks if Flipkart Seller API credentials are configured in backend/.env.
 */
router.get("/flipkart/application-status", authMiddleware, async (req: Request, res: Response) => {
  try {
    const isConfigured = config.flipkart.isConfigured;
    const appId = config.flipkart.appId;
    const sellerId = config.flipkart.sellerId;

    res.json({
      success: true,
      isConfigured,
      appId: appId ? `${appId.slice(0, 4)}...${appId.slice(-4)}` : null,
      sellerId: sellerId || null,
      apiEndpoint: config.flipkart.apiEndpoint,
      sandbox: config.flipkart.sandbox,
      status: isConfigured ? "ready" : "credentials_pending",
      message: isConfigured
        ? "Flipkart API credentials configured and active"
        : "Flipkart Seller API credentials pending configuration. Set FLIPKART_APP_ID and FLIPKART_APP_SECRET in backend/.env when provided by your manager.",
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ===================== ORDERS =====================

/**
 * GET /flipkart/orders
 * List Flipkart orders with auto seed preview if empty.
 */
router.get("/flipkart/orders", authMiddleware, async (req: Request, res: Response) => {
  try {
    const clientId = flipkartClientId(req);
    await previewData(clientId);
    const orders = config.flipkart.isConfigured
      ? (await FlipkartOrderModel.listAll(clientId)).filter((o) => o.source === "flipkart_api")
        .sort((a, b) => String(b.orderDate).localeCompare(String(a.orderDate)))
      : await FlipkartOrderModel.list(clientId);
    res.json({ success: true, orders, live: config.flipkart.isConfigured });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /flipkart/orders/:id
 * Get single Flipkart order details.
 */
router.get("/flipkart/orders/:id", authMiddleware, async (req: Request, res: Response) => {
  try {
    const order = await FlipkartOrderModel.get(req.params.id);
    if (!order) return res.status(404).json({ success: false, error: "Order not found" });
    res.json({ success: true, order });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ===================== INVENTORY =====================

/**
 * GET /flipkart/inventory
 * List inventory items.
 */
router.get("/flipkart/inventory", authMiddleware, async (req: Request, res: Response) => {
  try {
    const clientId = flipkartClientId(req);
    await previewData(clientId);
    const items = config.flipkart.isConfigured
      ? inventoryFromListings(await FlipkartListingModel.listFromApi(clientId))
      : await FlipkartInventoryModel.list(clientId);
    res.json({ success: true, items, stockUpdates: config.flipkart.isConfigured && config.flipkart.enableWrites && config.flipkart.enableInventoryWrite });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /flipkart/inventory/update
 * Set the stock of one SKU on Flipkart: { sku, locationId, quantity }. Changes the live listing.
 */
router.post("/flipkart/inventory/update", authMiddleware, requireChannelSync, async (req: Request, res: Response) => {
  const actor = (req as any).user;
  const audit = (action: string, detail: Record<string, unknown>) => void AuditLog.writeWorkflowAction(
    { userId: actor?.userId, email: actor?.email, roles: actor?.roles }, action, String(req.body?.sku ?? ""), detail,
    { ip: req.ip, userAgent: req.headers["user-agent"] });
  try {
    const result = await updateFlipkartStock(flipkartClientId(req), { sku: req.body?.sku, locationId: req.body?.locationId ?? req.body?.location_id, quantity: req.body?.quantity });
    audit("flipkart.stock_updated", { ...result });
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (!(err instanceof FlipkartStockError)) audit("flipkart.stock_update_failed", { quantity: req.body?.quantity, error: err.message });
    // 5xx messages are hidden from the browser, so Flipkart's own reason goes out as a 422.
    res.status(err instanceof FlipkartStockError ? err.status : err instanceof FlipkartApiError ? 422 : 500).json({ success: false, error: err.message });
  }
});

/**
 * GET /flipkart/inventory/aggregate
 * Aggregate stock statistics.
 */
router.get("/flipkart/inventory/aggregate", authMiddleware, async (req: Request, res: Response) => {
  try {
    const clientId = flipkartClientId(req);
    await previewData(clientId);
    let aggregate;
    if (config.flipkart.isConfigured) {
      const rows = inventoryFromListings(await FlipkartListingModel.listFromApi(clientId));
      aggregate = { totalSkus: rows.length, totalStock: rows.reduce((sum, row) => sum + row.availableStock, 0),
        inStockCount: rows.filter((row) => row.status === "IN_STOCK").length, lowStockCount: rows.filter((row) => row.status === "LOW_STOCK").length,
        outOfStockCount: rows.filter((row) => row.status === "OUT_OF_STOCK").length };
    } else {
      aggregate = await FlipkartInventoryModel.aggregate(clientId);
    }
    res.json({ success: true, aggregate });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ===================== LISTINGS =====================

/**
 * GET /flipkart/listings
 * List catalog listings.
 */
router.get("/flipkart/listings", authMiddleware, async (req: Request, res: Response) => {
  try {
    const clientId = flipkartClientId(req);
    await previewData(clientId);
    const items = config.flipkart.isConfigured ? await FlipkartListingModel.listFromApi(clientId) : await FlipkartListingModel.list(clientId);
    res.json({ success: true, items });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /flipkart/listings/aggregate
 * Aggregate listing counts.
 */
router.get("/flipkart/listings/aggregate", authMiddleware, async (req: Request, res: Response) => {
  try {
    const clientId = flipkartClientId(req);
    await previewData(clientId);
    let aggregate;
    if (config.flipkart.isConfigured) {
      const rows = await FlipkartListingModel.listFromApi(clientId);
      aggregate = { total: rows.length, active: rows.filter((row) => row.listingStatus === "ACTIVE").length,
        inactive: rows.filter((row) => row.listingStatus === "INACTIVE").length, blocked: rows.filter((row) => row.listingStatus === "BLOCKED").length,
        assuredCount: rows.filter((row) => row.flipkartAssured).length };
    } else {
      aggregate = await FlipkartListingModel.aggregate(clientId);
    }
    res.json({ success: true, aggregate });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ===================== RETURNS =====================

/**
 * GET /flipkart/returns
 * List returns & RTOs.
 */
router.get("/flipkart/returns", authMiddleware, async (req: Request, res: Response) => {
  try {
    const clientId = flipkartClientId(req);
    await previewData(clientId);
    const returns = config.flipkart.isConfigured ? await FlipkartReturnModel.listFromApi(clientId) : await FlipkartReturnModel.list(clientId);
    res.json({ success: true, returns });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ===================== SYNC & HEALTH =====================

/**
 * GET /flipkart/sync-status
 * Snapshot of module sync status.
 */
router.get("/flipkart/sync-status", authMiddleware, async (_req: Request, res: Response) => {
  try {
    const isConfigured = config.flipkart.isConfigured;
    const fromRun = isConfigured ? modulesFromRun() : null;
    const modules = fromRun ?? Object.values(syncStateMap).map((m) => ({
      ...m,
      ...(!isConfigured ? { status: "PENDING_CONFIGURATION", message: "Awaiting Flipkart API credentials in backend/.env" }
        : !LIVE_MODULES.has(m.module) ? { status: "PENDING_CONFIGURATION", message: NOT_CONNECTED } : {}),
    }));
    res.json({ success: true, syncStatus: modules, lastSync: lastSyncResult() });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /flipkart/sync
 * Trigger manual sync.
 */
/**
 * GET /flipkart/order-flow/board
 * Flipkart Sales Orders in the WhizUnik flow (reserve, pick & pack, Flipkart invoice, dispatch, delivery, payment).
 */
router.get("/flipkart/order-flow/board", authMiddleware, async (req: Request, res: Response) => {
  try {
    // flipkartWrites: whether the label and Ready to Dispatch can be done from WhizUnik.
    res.json({ ...(await easyShipBoard(flipkartClientId(req), "Flipkart")), flipkartWrites: config.flipkart.enableWrites });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/flipkart/sync", authMiddleware, requireChannelSync, async (req: Request, res: Response) => {
  try {
    if (!config.flipkart.isConfigured) {
      return res.status(200).json({
        success: true,
        synchronized: false,
        status: "PENDING_CONFIGURATION",
        message:
          "Flipkart API credentials not configured yet. Set FLIPKART_APP_ID and FLIPKART_APP_SECRET in backend/.env once provided by your manager to enable live sync. Using offline local data.",
      });
    }
    const clientId = flipkartClientId(req);
    const orders = syncStateMap.orders;
    orders.status = "SYNCING";
    orders.lastAttemptedAt = new Date().toISOString();
    // Orders, then (when Flipkart is in MARKETPLACE_SO_CHANNELS) Sales Orders and each shipment's invoice, dispatch, delivery and returns.
    const { result, salesOrders, catalogue } = await runFlipkartSync(clientId);
    orders.status = result.ok ? "SYNCHRONIZED" : result.orderItems > 0 ? "SYNCHRONIZED" : "ERROR";
    orders.records = result.orderItems;
    if (result.orderItems > 0) orders.lastSync = result.finishedAt;
    orders.message = result.ok
      ? `${result.orderItems} order items read (${result.created} new, ${result.updated} changed)`
      : `Read ${result.orderItems} order items with errors: ${result.errors.slice(0, 2).join("; ")}`;
    res.json({
      success: result.ok,
      synchronized: result.orderItems > 0,
      message: orders.message,
      result,
      salesOrders,
      catalogue,
    });
  } catch (err: any) {
    syncStateMap.orders.status = "ERROR";
    syncStateMap.orders.message = err.message;
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /flipkart/demo-seed
 * Re-seed demo data for instant dashboard preview.
 */
router.post("/flipkart/demo-seed", authMiddleware, requireChannelSync, async (req: Request, res: Response) => {
  try {
    if (config.flipkart.isConfigured) {
      return res.status(409).json({ success: false, error: "Flipkart keys are configured: orders come from Flipkart, sample data is not used" });
    }
    const clientId = flipkartClientId(req);
    await ensureSampleData(clientId);
    res.json({ success: true, message: "Flipkart sample preview data initialized" });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;

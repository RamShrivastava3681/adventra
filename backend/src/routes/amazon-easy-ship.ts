/**
 * Amazon Easy Ship lifecycle routes (plan v1.3): combined pick & pack, packing slip, WhizUnik
 * invoices (IN- series), Easy Ship pickup, tracking views, returns, cancellations, settlement
 * tracking and the shared inventory view.
 *
 * Who may act: warehouse and dispatch steps need the operations role, finance steps the
 * treasury role (admins may do both). Ecommerce steps are open to any signed-in employee.
 */
import { Router, type Request, type Response } from "express";
import multer from "multer";
import { authMiddleware } from "../middleware/auth.js";
import { requireRole } from "../middleware/roles.js";
import { detectFileType } from "../middleware/security.js";
import { amazonClientId } from "../lib/amazon-client.js";
import { getSignedDownloadUrl, uploadFile } from "../s3.js";
import type { Invoice } from "../models/invoice.js";
import { MarketplaceConflict } from "../services/marketplace-order-store.js";
import { confirmMarketplaceWork, WarehouseConflict } from "../services/marketplace-warehouse.service.js";
import { SettlementConflict } from "../services/amazon-settlement.service.js";
import * as EasyShip from "../services/amazon-easy-ship.service.js";
import * as Invoices from "../services/marketplace-invoice.service.js";
import * as ReturnFlow from "../services/amazon-return-workflow.service.js";
import * as Settlements from "../services/amazon-settlement-tracking.service.js";
import { sharedInventorySummary } from "../services/marketplace-inventory.service.js";

export interface EasyShipRouteDeps {
  /** Tally-format invoice PDF with the seller's registered name, address, PAN and GSTIN. */
  renderInvoicePdf: (invoice: Invoice) => Promise<Buffer>;
}

const WAREHOUSE = requireRole("operations", "factor_admin", "super_admin");
const FINANCE = requireRole("treasury", "factor_admin", "super_admin");
const slipUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 4, parts: 6 } });

const employee = (req: Request) => req.user!.email || req.user!.userId;

function handle(work: (req: Request) => Promise<unknown>, status = 200) {
  return async (req: Request, res: Response) => {
    try {
      res.status(status).json(await work(req));
    } catch (err: any) {
      const conflict = err instanceof MarketplaceConflict || err instanceof WarehouseConflict || err instanceof SettlementConflict;
      res.status(conflict ? 409 : 500).json({ error: err?.message ?? "Marketplace workflow error" });
    }
  };
}

export function createAmazonEasyShipRouter(routeDeps: EasyShipRouteDeps) {
  const router = Router();
  const deps: EasyShip.EasyShipDeps = {
    renderPdf: routeDeps.renderInvoicePdf,
    store: (key, body, contentType) => uploadFile(key, body, contentType),
  };

  // ── Order pipeline and management view ──
  router.get("/amazon/easy-ship/orders", authMiddleware, handle((req) => EasyShip.listEasyShipOrders(amazonClientId(req))));
  router.get("/amazon/easy-ship/overview", authMiddleware, handle((req) => EasyShip.easyShipOverview(amazonClientId(req))));
  router.get("/amazon/easy-ship/orders/:id", authMiddleware, handle((req) => EasyShip.easyShipOrder(req.params.id)));
  router.get("/amazon/easy-ship/inventory", authMiddleware, handle((req) => sharedInventorySummary(amazonClientId(req))));

  // ── Combined picking and packing (one warehouse task) ──
  router.post("/goods-sales-orders/:id/marketplace-pick-pack", authMiddleware, WAREHOUSE, handle(async (req) => {
    const { reservedAt, lines, package: parcel } = req.body ?? {};
    if (typeof reservedAt !== "string" || !reservedAt) throw new MarketplaceConflict("Open the current pick list before completing it");
    const result = await confirmMarketplaceWork(req.params.id, { action: "complete", reservedAt, lines, package: parcel }, employee(req));
    // A completed live order moves on by itself: invoice, then the Easy Ship task once the packing slip is there.
    const order = result.list.demo || result.discrepancy ? null : await EasyShip.advanceOrder(req.params.id, employee(req), deps);
    return { ...result, workflowStatus: order?.workflowStatus ?? result.list.workflowStatus };
  }));

  // ── Packing slip (private S3) ──
  router.post("/goods-sales-orders/:id/packing-slip", authMiddleware, slipUpload.single("file"), handle(async (req) => {
    const file = req.file;
    if (!file) throw new MarketplaceConflict("Choose the packing slip file to upload");
    // The type comes from the file's own bytes, never from the browser.
    const detected = detectFileType(file.buffer);
    if (!detected) throw new MarketplaceConflict("Upload the packing slip as a PDF, PNG or JPEG file");
    const order = await EasyShip.uploadPackingSlip(req.params.id,
      { buffer: file.buffer, fileName: file.originalname, contentType: detected.mime, size: file.size }, employee(req), deps);
    return EasyShip.easyShipOrder(order.id);
  }, 201));
  router.get("/goods-sales-orders/:id/packing-slip", authMiddleware, handle(async (req) => {
    const slip = await EasyShip.packingSlipFile(req.params.id);
    return { url: await getSignedDownloadUrl(slip.key, 300), fileName: slip.fileName, contentType: slip.contentType };
  }));
  router.post("/goods-sales-orders/:id/packing-slip/verify", authMiddleware, WAREHOUSE, handle(async (req) => {
    const order = await EasyShip.verifyPackingSlip(req.params.id, req.body?.decision, req.body?.note ?? null, employee(req), deps);
    return EasyShip.easyShipOrder(order.id);
  }));

  // ── WhizUnik invoices (IN- series) and Credit Notes ──
  router.post("/goods-sales-orders/:id/marketplace-invoice/generate", authMiddleware, handle(async (req) => {
    await Invoices.generateMarketplaceInvoice(req.params.id, employee(req), deps);
    const order = await EasyShip.advanceOrder(req.params.id, employee(req), deps);
    return EasyShip.easyShipOrder(order.id);
  }, 201));
  router.get("/marketplace-invoices", authMiddleware, handle((req) => Invoices.listMarketplaceInvoices(amazonClientId(req))));
  router.get("/marketplace-invoices/:id/pdf", authMiddleware, handle(async (req) => {
    const { key, number } = await Invoices.invoicePdfKey(req.params.id, deps);
    return { url: await getSignedDownloadUrl(key, 300), fileName: `${number}.pdf` };
  }));
  router.post("/marketplace-invoices/:id/finalize", authMiddleware, FINANCE,
    handle((req) => Invoices.finalizeMarketplaceInvoice(req.params.id, employee(req))));
  router.get("/marketplace-credit-notes", authMiddleware, handle((req) => Invoices.listMarketplaceCreditNotes(amazonClientId(req))));
  router.post("/marketplace-credit-notes/:id/review", authMiddleware, FINANCE,
    handle((req) => ReturnFlow.reviewCreditNote(req.params.id, employee(req))));

  // ── Easy Ship pickup ──
  router.post("/goods-sales-orders/:id/easy-ship/schedule", authMiddleware, WAREHOUSE, handle(async (req) => {
    const order = await EasyShip.scheduleEasyShipPickup(req.params.id, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));
  router.post("/goods-sales-orders/:id/easy-ship/manual-pickup", authMiddleware, handle(async (req) => {
    const order = await EasyShip.recordManualPickup(req.params.id, req.body ?? {}, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));
  router.post("/goods-sales-orders/:id/easy-ship/confirm-pickup", authMiddleware, WAREHOUSE, handle(async (req) => {
    const { order } = await EasyShip.confirmEasyShipPickup(req.params.id, { trackingId: req.body?.trackingId ?? null }, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));

  // ── Cancellations ──
  router.post("/goods-sales-orders/:id/cancellation/reason", authMiddleware, handle(async (req) => {
    const order = await EasyShip.recordCancellationReason(req.params.id, req.body?.reason, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));
  router.post("/goods-sales-orders/:id/cancellation/reversal", authMiddleware, WAREHOUSE, handle(async (req) => {
    const { order } = await EasyShip.reverseCancelledOrder(req.params.id, { lines: req.body?.lines, note: req.body?.note ?? null }, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));
  router.post("/goods-sales-orders/:id/cancellation/release-request", authMiddleware, handle(async (req) => {
    const order = await EasyShip.releaseCancellationRequest(req.params.id, req.body?.note ?? null, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));

  // ── Returns ──
  router.get("/amazon/return-requests", authMiddleware, handle((req) => ReturnFlow.listReturnRequests(amazonClientId(req))));
  router.post("/amazon/return-requests/sync", authMiddleware, handle((req) => ReturnFlow.syncAmazonReturns(amazonClientId(req))));
  router.post("/amazon/return-requests/:id/in-transit", authMiddleware, WAREHOUSE,
    handle(async (req) => (await ReturnFlow.markReturnInTransit(req.params.id, req.body ?? {}, employee(req))).request));
  router.post("/amazon/return-requests/:id/receive", authMiddleware, WAREHOUSE,
    handle(async (req) => (await ReturnFlow.receiveReturn(req.params.id, req.body ?? {}, employee(req))).request));
  router.post("/amazon/return-requests/:id/inspect", authMiddleware, WAREHOUSE,
    handle(async (req) => (await ReturnFlow.inspectReturn(req.params.id, { lines: req.body?.lines, note: req.body?.note ?? null }, employee(req))).request));

  // ── Settlement tracking ──
  router.get("/amazon/settlement-tracking", authMiddleware, handle((req) => Settlements.listSettlementTracking(amazonClientId(req))));
  router.post("/amazon/settlement-tracking/sync", authMiddleware, FINANCE,
    handle((req) => Settlements.syncSettlementTracking(amazonClientId(req))));
  router.post("/amazon/settlement-tracking/review", authMiddleware, FINANCE, handle((req) =>
    Settlements.reviewSettlementLine(amazonClientId(req), String(req.body?.settlementId ?? ""), String(req.body?.orderId ?? ""),
      String(req.body?.note ?? ""), employee(req))));

  return router;
}

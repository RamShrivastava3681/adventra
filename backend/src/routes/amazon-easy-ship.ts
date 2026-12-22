/**
 * Amazon Easy Ship lifecycle routes (plan v1.3): combined pick & pack, packing slip, WhizUnik
 * invoices (IN- series), Easy Ship pickup, tracking views, returns, cancellations and the shared
 * inventory view. Amazon's payment is recorded in Bulk Payments under Amazon India.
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
import { config } from "../config.js";
import { getSignedDownloadUrl, uploadFile } from "../s3.js";
import type { Invoice } from "../models/invoice.js";
import { MarketplaceConflict } from "../services/marketplace-order-store.js";
import { confirmMarketplaceWork, WarehouseConflict } from "../services/marketplace-warehouse.service.js";
import * as EasyShip from "../services/amazon-easy-ship.service.js";
import * as Invoices from "../services/marketplace-invoice.service.js";
import * as ReturnFlow from "../services/amazon-return-workflow.service.js";
import * as ReturnCredit from "../services/marketplace-return-credit.service.js";
import { sharedInventorySummary } from "../services/marketplace-inventory.service.js";
import { confirmFlipkartHandover, importFlipkartInvoiceNow } from "../services/flipkart-order-flow.service.js";
import * as FlipkartDispatch from "../services/flipkart-dispatch.service.js";

export interface EasyShipRouteDeps {
  /** Tally-format invoice PDF with the seller's registered name, address, PAN and GSTIN. */
  renderInvoicePdf: (invoice: Invoice) => Promise<Buffer>;
}

const WAREHOUSE = requireRole("operations", "factor_admin", "super_admin");
const FINANCE = requireRole("treasury", "factor_admin", "super_admin");
// Order handlers (warehouse, sales, finance) may note a cancellation; clients and checkers may not.
const ORDER_STAFF = requireRole("operations", "sales_rep", "reporting_manager", "treasury", "factor_admin", "super_admin");
const WAREHOUSE_OR_FINANCE = requireRole("operations", "treasury", "factor_admin", "super_admin");
const slipUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 4, parts: 6 } });

const employee = (req: Request) => req.user!.email || req.user!.userId;

function handle(work: (req: Request) => Promise<unknown>, status = 200) {
  return async (req: Request, res: Response) => {
    try {
      res.status(status).json(await work(req));
    } catch (err: any) {
      const conflict = err instanceof MarketplaceConflict || err instanceof WarehouseConflict;
      res.status(conflict ? 409 : [400, 403, 409].includes(err.status) ? err.status : 500).json({ error: err?.message ?? "Marketplace workflow error" });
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
  router.get("/amazon/easy-ship/board", authMiddleware, handle((req) => EasyShip.easyShipBoard(amazonClientId(req))));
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
  // Flipkart: record Flipkart's own invoice now (the sync also does this once Flipkart has generated it).
  router.post("/goods-sales-orders/:id/flipkart-invoice/import", authMiddleware, WAREHOUSE_OR_FINANCE, handle(async (req) => {
    const invoice = await importFlipkartInvoiceNow(req.params.id, employee(req));
    if (!invoice && !(await EasyShip.easyShipOrder(req.params.id)).invoice) {
      throw new MarketplaceConflict("Flipkart has no invoice for this shipment yet: generate the Flipkart label first");
    }
    return EasyShip.easyShipOrder(req.params.id);
  }, 201));
  router.get("/marketplace-invoices", authMiddleware, handle((req) => Invoices.listMarketplaceInvoices(amazonClientId(req))));
  router.get("/marketplace-invoices/:id/pdf", authMiddleware, handle(async (req) => {
    const { key, number } = await Invoices.invoicePdfKey(req.params.id, deps);
    return { url: await getSignedDownloadUrl(key, 300), fileName: `${number}.pdf` };
  }));
  router.post("/marketplace-invoices/:id/finalize", authMiddleware, FINANCE,
    handle((req) => Invoices.finalizeMarketplaceInvoice(req.params.id, employee(req))));
  router.get("/marketplace-credit-notes", authMiddleware, handle(async (req) => {
    // Flipkart data can be kept under its own shared account id.
    const clients = new Set([amazonClientId(req), config.flipkart.sharedClientId ?? req.user!.userId]);
    return (await Promise.all([...clients].map((id) => Invoices.listMarketplaceCreditNotes(id)))).flat();
  }));
  router.post("/marketplace-credit-notes/:id/review", authMiddleware, requireRole("checker", "factor_admin", "super_admin"),
    handle((req) => ReturnFlow.reviewCreditNote(req.params.id, employee(req), req.user!)));

  // ── Flipkart label and Ready to Dispatch (change the order on Flipkart; FLIPKART_ENABLE_WRITES only) ──
  router.post("/goods-sales-orders/:id/flipkart/label", authMiddleware, WAREHOUSE, handle(async (req) => {
    const order = await FlipkartDispatch.generateFlipkartLabel(req.params.id, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));
  router.post("/goods-sales-orders/:id/flipkart/ready-to-dispatch", authMiddleware, WAREHOUSE, handle(async (req) => {
    const order = await FlipkartDispatch.markFlipkartReadyToDispatch(req.params.id, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));
  // Dispatch confirms the handover to Flipkart's courier: dispatch note and stock deduction (like the Easy Ship pickup).
  router.post("/goods-sales-orders/:id/flipkart/confirm-handover", authMiddleware, WAREHOUSE, handle(async (req) => {
    const order = await confirmFlipkartHandover(req.params.id, { trackingId: req.body?.trackingId ?? null }, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));
  // The label PDF (with Flipkart's invoice), read from Flipkart.
  router.get("/goods-sales-orders/:id/flipkart/label.pdf", authMiddleware, async (req: Request, res: Response) => {
    try {
      const { pdf, fileName } = await FlipkartDispatch.flipkartLabelPdf(req.params.id);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${fileName.replace(/[^A-Za-z0-9._-]/g, "_")}"`);
      res.send(pdf);
    } catch (err: any) {
      res.status(err instanceof MarketplaceConflict ? 409 : 502).json({ error: err?.message ?? "Could not read the Flipkart label" });
    }
  });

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
  router.post("/goods-sales-orders/:id/cancellation/reason", authMiddleware, ORDER_STAFF, handle(async (req) => {
    const order = await EasyShip.recordCancellationReason(req.params.id, req.body?.reason, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));
  router.post("/goods-sales-orders/:id/cancellation/reversal", authMiddleware, WAREHOUSE, handle(async (req) => {
    const { order } = await EasyShip.reverseCancelledOrder(req.params.id, { lines: req.body?.lines, note: req.body?.note ?? null }, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));
  router.post("/goods-sales-orders/:id/cancellation/release-request", authMiddleware, ORDER_STAFF, handle(async (req) => {
    const order = await EasyShip.releaseCancellationRequest(req.params.id, req.body?.note ?? null, employee(req));
    return EasyShip.easyShipOrder(order.id);
  }));

  // ── Returns ──
  router.get("/amazon/return-requests", authMiddleware, handle((req) => ReturnFlow.listReturnRequests(amazonClientId(req))));
  router.post("/amazon/return-requests/sync", authMiddleware, WAREHOUSE_OR_FINANCE, handle((req) => ReturnFlow.syncAmazonReturns(amazonClientId(req))));
  router.post("/amazon/return-requests/:id/in-transit", authMiddleware, WAREHOUSE,
    handle(async (req) => (await ReturnFlow.markReturnInTransit(req.params.id, req.body ?? {}, employee(req))).request));
  router.post("/amazon/return-requests/:id/receive", authMiddleware, WAREHOUSE,
    handle(async (req) => (await ReturnFlow.receiveReturn(req.params.id, req.body ?? {}, employee(req))).request));
  router.post("/amazon/return-requests/:id/inspect", authMiddleware, WAREHOUSE,
    handle(async (req) => (await ReturnFlow.inspectReturn(req.params.id, { lines: req.body?.lines, note: req.body?.note ?? null }, employee(req))).request));

  // Returns tabs (Amazon, Flipkart): enter the good and damaged quantity and generate the Credit Note.
  router.get("/marketplace-returns/credit-note", authMiddleware, WAREHOUSE_OR_FINANCE,
    handle((req) => ReturnCredit.previewReturnCredit(ReturnCredit.parseReturnRef(req.query))));
  router.post("/marketplace-returns/credit-note", authMiddleware, WAREHOUSE_OR_FINANCE,
    handle((req) => ReturnCredit.generateReturnCreditNote(ReturnCredit.parseReturnRef(req.body), req.body ?? {}, employee(req)), 201));

  return router;
}

import {
  findByReference,
  create as createSettlementRecord,
  update as updateSettlementRecord,
  get as getSettlement,
  list as listSettlements,
} from "../models/marketplace-amazon-settlement.js";
import { findByAmazonOrderId, list as listOrders } from "../models/marketplace-amazon-order.js";
import { list as listInvoices } from "../models/marketplace-amazon-invoice-record.js";
import { list as listRefunds } from "../models/marketplace-amazon-refund.js";
import { list as listReturns } from "../models/marketplace-amazon-return.js";
import { createHash } from "node:crypto";
import * as db from "../dynamodb.js";
import { config } from "../config.js";
import { isDemoMode } from "../lib/demo-context.js";
import { buildEntry } from "../models/doc-timeline.js";
import type { GoodsSalesOrder } from "../models/goods-sales-order.js";
import type { GoodsDispatch } from "../models/goods-dispatch.js";
import { amazonSpApi, spApiBody } from "./amazon-spapi.service.js";

export class AmazonSettlementService {

  static async createSettlement(data: {
    clientId: string;
    marketplaceName: string;
    grossSales: number;
    marketplaceFees: number;
    deductions: number;
    refundsReturns: number;
    expectedSettlementDate: string;
    settlementPeriod: string | null;
    settlementReference: string | null;
  }) {
    // Check for existing settlement with same reference
    if (data.settlementReference) {
      const existing = await findByReference(data.clientId, data.settlementReference);
      if (existing) {
        return await updateSettlementRecord(existing.id, data);
      }
    }

    const item = await createSettlementRecord({
      clientId: data.clientId,
      marketplaceName: data.marketplaceName,
      grossSales: data.grossSales,
      marketplaceFees: data.marketplaceFees,
      deductions: data.deductions,
      refundsReturns: data.refundsReturns,
      expectedSettlementDate: data.expectedSettlementDate,
      settlementPeriod: data.settlementPeriod,
      settlementReference: data.settlementReference,
      status: "EXPECTED",
    });

    return item;
  }

  static async updateSettlementStatus(settlementId: string, status: string): Promise<any> {
    return await updateSettlementRecord(settlementId, {
      status: status as any,
    });
  }

  static async reconcileSettlement(settlementId: string): Promise<any> {
    const settlement = await getSettlement(settlementId);
    if (!settlement) throw new Error("Settlement not found");

    // Get all associated records
    const orders = await listOrders(settlement.clientId);
    const invoices = await listInvoices(settlement.clientId);
    const refunds = await listRefunds(settlement.clientId);
    const returns = await listReturns(settlement.clientId);

    // Calculate reconciliation totals
    // Gross sales from orders with invoice received
    const orderItems = orders.filter((o) => o.invoiceStatus === "InvoiceReceived");
    const grossSales = orderItems.reduce((sum, o) => sum + o.sellingPrice * o.quantity, 0);

    // Marketplace fees (estimated 15% for Amazon)
    const marketplaceFees = orderItems.reduce((sum, o) => sum + (o.sellingPrice * o.quantity * 0.15), 0);

    // Deductions (TCS, other)
    const deductions = invoices.reduce((sum, i) => sum + i.taxAmount, 0);

    // Refunds and returns
    const totalRefunds = refunds.reduce((sum, r) => sum + r.amount, 0);
    const unitsSold = orderItems.reduce((sum, o) => sum + o.quantity, 0);
    const averageUnitPrice = unitsSold > 0 ? grossSales / unitsSold : 0;
    const totalReturns = returns.reduce((sum, r) => sum + r.quantityAccepted * averageUnitPrice, 0);

    const netSettlement = grossSales - marketplaceFees - deductions - totalRefunds - totalReturns;

    // Update settlement with reconciled values
    return await updateSettlementRecord(settlementId, {
      grossSales,
      marketplaceFees,
      deductions,
      refundsReturns: totalRefunds,
      netSettlementExpected: netSettlement > 0 ? netSettlement : 0,
      actualSettlementDate: new Date().toISOString(),
      status: "RECEIVED",
    });
  }

  static async getSettlementSummary(clientId: string) {
    const settlements = await listSettlements(clientId);
    const orders = await listOrders(clientId);
    const invoices = await listInvoices(clientId);
    const refunds = await listRefunds(clientId);
    const returns = await listReturns(clientId);

    const totalGross = settlements.reduce((sum, s) => sum + s.grossSales, 0);
    const totalFees = settlements.reduce((sum, s) => sum + s.marketplaceFees, 0);
    const totalDeductions = settlements.reduce((sum, s) => sum + s.deductions, 0);
    const totalRefunds = settlements.reduce((sum, s) => sum + s.refundsReturns, 0);
    const totalNet = settlements.reduce((sum, s) => sum + s.netSettlementExpected, 0);

    const receivedCount = settlements.filter((s) => s.status === "RECEIVED").length;
    const expectedCount = settlements.filter((s) => s.status === "EXPECTED").length;

    return {
      totalGross,
      totalFees,
      totalDeductions,
      totalRefunds,
      totalNet,
      settlementCount: settlements.length,
      receivedCount,
      expectedCount,
      orderCount: orders.length,
      invoiceCount: invoices.length,
      refundCount: refunds.length,
      returnCount: returns.length,
    };
  }
}

// Delivered → Closed is independent of the legacy portfolio estimates above. The
// evidence is one actual Amazon-issued report and one finance-attested bank credit.
export class SettlementConflict extends Error {}
const V2_SETTLEMENT = "GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE_V2";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const INDIA = "A21TJRUUN4KGV";

function requireFinanceScope(clientId: string) {
  if (isDemoMode() || !config.amazon.settlementReadsEnabled || config.amazon.sharedClientId !== clientId || config.amazon.marketplaceId !== INDIA) {
    throw new SettlementConflict("Settlement review is disabled or the configured India seller account does not match");
  }
}

function paise(raw: string, label: string): number {
  const text = String(raw).trim();
  if (!/^-?\d{1,12}(?:\.\d{1,2})?$/.test(text)) throw new SettlementConflict(`Invalid INR amount in ${label}`);
  const [whole, fraction = ""] = text.replace(/^-/, "").split(".");
  return (Number(whole) * 100 + Number(fraction.padEnd(2, "0"))) * (text.startsWith("-") ? -1 : 1);
}

function dateOnly(raw: string, label: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 10) !== raw) {
    throw new SettlementConflict(`Invalid ${label}; an ISO calendar date is required`);
  }
  return raw;
}

/** Parse the signed amounts for the whole payout, but assign only exact order-ID rows
 * to the selected SO. Non-sale transactions (refunds, claims etc.) need separate review. */
export function readSettlementAmounts(text: string, orderId: string) {
  if (!text || Buffer.byteLength(text) > 32 * 1024 * 1024) throw new SettlementConflict("Empty or oversized settlement report");
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  const headers = (lines.shift() ?? "").split("\t").map((column) => column.trim().toLowerCase());
  const keys = ["settlement-id", "deposit-date", "total-amount", "currency", "transaction-type", "order-id", "amount-type", "amount-description", "amount"];
  if (new Set(headers).size !== headers.length || keys.some((column) => !headers.includes(column))) throw new SettlementConflict("Not a V2 settlement report with the required columns");
  const index = Object.fromEntries(headers.map((column, i) => [column, i]));
  const ids = new Set<string>();
  let total: number | null = null;
  let depositDate = "";
  let sum = 0, gross = 0, net = 0, fees = 0, accountAdjustments = 0, orderRows = 0;
  for (const line of lines) {
    const cells = line.split("\t");
    if (cells.length !== headers.length) throw new SettlementConflict("Malformed or truncated settlement report row");
    const val = (col: string) => cells[index[col]].trim();
    if (val("settlement-id")) ids.add(val("settlement-id"));
    if (val("currency") && val("currency") !== "INR") throw new SettlementConflict("Only single-currency INR payouts can be matched here");
    if (val("total-amount")) {
      if (total !== null || val("currency") !== "INR") throw new SettlementConflict("Missing INR currency or ambiguous payout summary");
      total = paise(val("total-amount"), "payout summary");
      const date = val("deposit-date").split(/[T ]/)[0].replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, "$3-$2-$1");
      depositDate = dateOnly(date, "Amazon deposit date");
    }
    if (!val("amount")) {
      if (val("order-id") || val("transaction-type") || val("amount-type")) throw new SettlementConflict("Transaction is missing its amount");
      continue;
    }
    const amount = paise(val("amount"), "transaction detail");
    sum += amount;
    if (!Number.isSafeInteger(sum)) throw new SettlementConflict("Payout total exceeds the exact currency limit");
    if (!val("order-id")) accountAdjustments += amount;
    if (val("order-id") !== orderId) continue;
    if (val("transaction-type").toLowerCase() !== "order") throw new SettlementConflict("Refund, adjustment or non-sale transaction found for this order; finance review required");
    orderRows++;
    net += amount;
    const type = val("amount-type").toLowerCase();
    if (type === "itemprice" && /^(principal|tax|cgst|sgst|igst|utgst)$/i.test(val("amount-description"))) {
      if (amount < 0) throw new SettlementConflict("Negative merchandise amount; review the order before closure");
      gross += amount;
    } else if (type === "itemfees") fees += amount;
  }
  if (ids.size !== 1 || !depositDate || total === null || total <= 0 || sum !== total) {
    throw new SettlementConflict("Report details do not balance to one positive Amazon payout");
  }
  if (!orderRows || gross <= 0 || net <= 0) throw new SettlementConflict("No positive sale and net proceeds for this exact order in the payout");
  if (![net, gross, fees, accountAdjustments].every(Number.isSafeInteger)) throw new SettlementConflict("Order amounts exceed the exact currency limit");
  return { settlementId: [...ids][0], depositDate, payoutPaise: total, grossPaise: gross, netPaise: net,
    feesPaise: fees, otherOrderAdjustmentsPaise: net - gross - fees, accountAdjustmentsPaise: accountAdjustments, orderRows };
}

type ReportReader = (clientId: string, reportId: string) => Promise<{ documentId: string; text: string }>;
export const fetchOfficialReport: ReportReader = async (clientId, reportId) => {
  const report = spApiBody(await amazonSpApi.getReport({ clientId, reportId }));
  if (report.reportId !== reportId || report.reportType !== V2_SETTLEMENT || report.processingStatus !== "DONE" ||
      !Array.isArray(report.marketplaceIds) || report.marketplaceIds.length !== 1 || report.marketplaceIds[0] !== INDIA || !report.reportDocumentId) {
    throw new SettlementConflict("Select a completed India Flat File V2 settlement report from the configured Amazon seller");
  }
  const doc = spApiBody(await amazonSpApi.getReportDocument({ clientId, documentId: report.reportDocumentId }));
  if (!doc.url || doc.reportDocumentId !== report.reportDocumentId) throw new SettlementConflict("Amazon settlement document is unavailable or does not match the report");
  return { documentId: doc.reportDocumentId, text: await amazonSpApi.getReportDocumentContents({ url: doc.url, compressionAlgorithm: doc.compressionAlgorithm }) };
};

export async function recentOrderSettlementReports(clientId: string) {
  requireFinanceScope(clientId);
  const result = spApiBody(await amazonSpApi.getReports({ clientId, marketplaceIds: [INDIA],
    reportTypes: [V2_SETTLEMENT], processingStatuses: ["DONE"], pageSize: 25 }));
  return (Array.isArray(result.reports) ? result.reports : []).filter((r: any) => r.reportType === V2_SETTLEMENT &&
    r.processingStatus === "DONE" && r.marketplaceIds?.length === 1 && r.marketplaceIds[0] === INDIA)
    .map((r: any) => ({ reportId: String(r.reportId), from: r.dataStartTime ?? null, to: r.dataEndTime ?? null }));
}

type Evidence = ReturnType<typeof readSettlementAmounts> & { id: string; reportId: string; documentId: string; digest: string;
  clientId: string; salesOrderId: string; externalOrderId: string; soNumber: string; preparedAt: string };
const evidencePk = (clientId: string) => `AMZ_SETTLEMENT_EVIDENCE#${clientId}`;

/** An Easy Ship parcel that Dispatch handed over and Amazon reports delivered (no shipment confirmation is sent for these). */
const easyShipDelivered = (so: GoodsSalesOrder) => so.easyShip?.status === "delivered" && Boolean(so.easyShip.pickupConfirmedAt);

/** Item price of the order before promotions and shipping: what the settlement reports as merchandise (principal and tax). */
const merchandisePaise = (so: GoodsSalesOrder) =>
  paise(((Number(so.grandTotal) || 0) - (Number(so.freight) || 0) + (Number(so.totalDiscount) || 0)).toFixed(2), "sales order total");

async function deliveredOrder(clientId: string, orderId: string) {
  const ref = await db.getItem("MARKETPLACE_SO_REF#Amazon", orderId, true);
  const so = ref?.salesOrderId ? await db.getItem(`GOODS_SO#${ref.salesOrderId}`, undefined, true) as GoodsSalesOrder | null : null;
  if (!so || so.clientId !== clientId || so.channel !== "Amazon" || so.externalOrderId !== orderId ||
      !so.marketplaceDelivery || so.marketplaceDelivery.orderId !== orderId || so.marketplaceDelivery.marketplaceId !== INDIA ||
      so.marketplaceHold !== "consumed" || !(so.shipmentConfirmation?.state === "accepted" || easyShipDelivered(so)) || !so.marketplaceDispatch ||
      !["delivered", "closed"].includes(so.workflowStatus ?? "")) throw new SettlementConflict("Only an Amazon-confirmed delivered order for this seller can be matched");
  return so;
}

export async function previewOrderSettlement(clientId: string, orderId: string, reportId: string, read: ReportReader = fetchOfficialReport) {
  requireFinanceScope(clientId);
  if (!/^[\w-]{1,100}$/.test(orderId) || !/^[\w-]{1,100}$/.test(reportId)) throw new SettlementConflict("Enter the Amazon order ID and report ID");
  const so = await deliveredOrder(clientId, orderId);
  if (so.marketplaceSettlement) throw new SettlementConflict(`Already matched to settlement ${so.marketplaceSettlement.settlementId}`);
  const report = await read(clientId, reportId);
  const amounts = readSettlementAmounts(report.text, orderId);
  if (merchandisePaise(so) !== amounts.grossPaise) throw new SettlementConflict("Amazon merchandise and tax do not match the delivered Sales Order total");
  const digest = hash(report.text);
  const id = hash(JSON.stringify([clientId, so.id, reportId, report.documentId, digest]));
  const preview: Evidence = { ...amounts, id, reportId, documentId: report.documentId, digest, clientId,
    salesOrderId: so.id, externalOrderId: orderId, soNumber: so.soNumber, preparedAt: db.nowISO() };
  const pk = evidencePk(clientId);
  if (!await db.putItemIfAbsent({ ...preview, pk, sk: id, entityType: "AmazonOrderSettlementEvidence" })) {
    return await db.getItem(pk, id, true) as Evidence;
  }
  return preview;
}

export interface BankMatch { evidenceId: string; reference: string; amount: string; creditedOn: string; bankCreditVerified: boolean }

async function assertNoDispute(clientId: string, orderId: string, settlementId: string) {
  for (const type of ["MarketplaceAmazonReturn", "MarketplaceReturnRequest", "MarketplaceAmazonRefund", "MarketplaceSettlement", "MarketplaceAmazonSettlement"]) {
    let cursor: Record<string, any> | undefined;
    do {
      const page = await db.queryByGSI1(clientId, { entityType: type, limit: 500, exclusiveStartKey: cursor });
      if (type.endsWith("Settlement")) {
        if (page.items.some((item: any) => item.marketplaceName?.toLowerCase() === "amazon" && item.status === "DISPUTED" &&
            (item.settlementReference === settlementId || item.amazonOrderId === orderId))) throw new SettlementConflict("Settlement is disputed; resolve it before closure");
      } else if (page.items.some((item: any) => item.amazonOrderId === orderId)) throw new SettlementConflict("A return or refund exists for this order; reconcile it separately");
      cursor = page.lastKey;
    } while (cursor);
  }
}

export async function closeOrderSettlement(clientId: string, orderId: string, bank: BankMatch, actor: string) {
  requireFinanceScope(clientId);
  if (bank.bankCreditVerified !== true || !/^[a-f0-9]{64}$/.test(bank.evidenceId ?? "")) throw new SettlementConflict("Review the Amazon report and verify the bank statement credit first");
  const reference = String(bank.reference ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{5,63}$/.test(reference)) throw new SettlementConflict("Enter the bank's UTR / transaction reference (6–64 letters, digits or hyphens)");
  const creditedOn = dateOnly(String(bank.creditedOn ?? ""), "bank credit date");
  const amount = paise(bank.amount, "bank credit");
  const ev = await db.getItem(evidencePk(clientId), bank.evidenceId, true) as Evidence | null;
  if (!ev || ev.clientId !== clientId || ev.externalOrderId !== orderId) throw new SettlementConflict("Preview does not belong to this seller and order");
  if (amount !== ev.payoutPaise || creditedOn < ev.depositDate || creditedOn > new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)) {
    throw new SettlementConflict("Bank credit must equal the whole INR payout and have a valid credit date on or after the deposit date");
  }
  const pk = `AMZ_MATCHED_PAYOUT#${clientId}`;
  const bankPk = `AMZ_MATCHED_BANK_CREDIT#${clientId}`;
  for (let retry = 0; retry < 3; retry++) {
    const so = await deliveredOrder(clientId, orderId);
    if (so.id !== ev.salesOrderId || merchandisePaise(so) !== ev.grossPaise) throw new SettlementConflict("Order changed since preview; review the report again");
    if (so.marketplaceSettlement) {
      const saved = so.marketplaceSettlement;
      if (so.workflowStatus === "closed" && saved.evidenceId === ev.id && saved.bankReference === reference && saved.creditedOn === creditedOn) return saved;
      throw new SettlementConflict("Order already matched with different evidence");
    }
    await assertNoDispute(clientId, orderId, ev.settlementId);
    const note = await db.getItem(`GOODS_DISPATCH#${so.marketplaceDispatch!.id}`, undefined, true) as GoodsDispatch | null;
    // An Easy Ship parcel has no shipment-confirmation job: its delivery evidence is the dispatch note and the tracking state.
    const easyShip = easyShipDelivered(so);
    const job = easyShip ? null : await db.getItem(`AMAZON_SHIPMENT_QUEUE#${clientId}`, so.id, true);
    const source = easyShip ? await findByAmazonOrderId(clientId, orderId)
      : job?.sourceId ? await db.getItem(`MARKETPLACE_AMAZON_ORDER#${job.sourceId}`, undefined, true) : null;
    if (!note || note.clientId !== clientId || note.goodsSalesOrderId !== so.id || note.externalOrderId !== orderId || note.status !== "delivered" ||
        note.shippingStatus !== "delivered" || note.trackingNumber !== so.marketplaceDelivery!.trackingNumber ||
        (!easyShip && (!job || job.delivery?.outcome !== "delivered" || job.orderId !== orderId || job.marketplaceId !== INDIA)) ||
        (source && (source.clientId !== clientId || source.amazonOrderId !== orderId || ["Cancelled", "Returned", "Refunded"].includes(source.amazonOrderStatus)))) {
      throw new SettlementConflict("Delivery, cancellation or return evidence needs review");
    }
    const [payout, credit] = await Promise.all([db.getItem(pk, ev.settlementId, true), db.getItem(bankPk, reference, true)]);
    if (Boolean(payout) !== Boolean(credit) || (payout && (payout.digest !== ev.digest || payout.bankReference !== reference ||
        payout.creditedOn !== creditedOn || payout.payoutPaise !== amount || credit?.settlementId !== ev.settlementId))) {
      throw new SettlementConflict("Bank reference or settlement is already matched to different evidence");
    }
    const now = new Date(Math.max(Date.now(), Date.parse(so.updatedAt) + 1)).toISOString();
    const match: NonNullable<GoodsSalesOrder["marketplaceSettlement"]> = { evidenceId: ev.id, reportId: ev.reportId,
      settlementId: ev.settlementId, currency: "INR", orderNetPaise: ev.netPaise, payoutPaise: amount,
      bankReference: reference, creditedOn, matchedAt: now, matchedBy: actor };
    const writes: Parameters<typeof db.transactReplacements>[0] = [
      { item: { ...so, updatedAt: now, workflowStatus: "closed", marketplaceSettlement: match, currentOwnerRole: null, nextRequiredAction: null },
        expected: { workflowStatus: "delivered", updatedAt: so.updatedAt } },
      { item: buildEntry({ clientId, docId: so.id, docType: "sales_order", docNumber: so.soNumber, actorId: actor,
        kind: "status_change", prevStatus: "delivered", newStatus: "closed", text: `Finance matched Amazon settlement ${ev.settlementId} against bank credit ${reference}.` },
        `settlement-${so.id}`, now), expected: null },
    ];
    if (!payout) writes.push(
      { item: { pk, sk: ev.settlementId, entityType: "AmazonMatchedPayout", clientId, settlementId: ev.settlementId,
        digest: ev.digest, bankReference: reference, payoutPaise: amount, creditedOn, matchedAt: now, matchedBy: actor }, expected: null },
      { item: { pk: bankPk, sk: reference, entityType: "AmazonMatchedBankCredit", clientId, settlementId: ev.settlementId }, expected: null });
    if (await db.transactReplacements(writes, [
      { pk: note.pk, sk: note.sk, expected: { updatedAt: note.updatedAt, shippingStatus: "delivered" } },
      ...(source ? [{ pk: source.pk, sk: source.sk, expected: { amazonOrderStatus: source.amazonOrderStatus } }] : []),
    ])) return match;
  }
  throw new SettlementConflict("Finance or order state changed. Refresh and retry; no duplicate match was recorded.");
}

/**
 * Automated settlement tracking (plan v1.3 §13).
 *
 * Each Amazon V2 settlement report is read once and broken down per order into gross sales,
 * Amazon commissions and marketplace fees, shipping charges, promotions, refunds, withheld
 * tax, other adjustments and the net amount. Every order line is matched with its Sales
 * Order, WhizUnik invoice and Credit Notes; transactions that match nothing and amounts that
 * disagree are flagged for Finance (exception queue + Action Centre task).
 *
 * Tracking never closes an order. A delivered order stays "delivered" until Finance matches
 * the settlement against the bank credit (amazon-settlement.service.ts), so delivery alone
 * is never treated as settlement.
 */
import * as db from "../dynamodb.js";
import { config } from "../config.js";
import type { GoodsSalesOrder } from "../models/goods-sales-order.js";
import type { Invoice } from "../models/invoice.js";
import { fetchOfficialReport, recentOrderSettlementReports } from "./amazon-settlement.service.js";
import { MarketplaceConflict, mutateOrder } from "./marketplace-order-store.js";
import { clearOrderException, raiseOrderException } from "./marketplace-exceptions.js";
import { closeDocTasks, openDocTask } from "./marketplace-action-center.js";

const trackPk = (clientId: string) => `AMZ_SETTLEMENT_TRACK#${clientId}`;
/** Rounding differences up to one rupee are not treated as a discrepancy. */
const TOLERANCE_PAISE = 100;

export const SETTLEMENT_FLAGS: Record<string, string> = {
  unmatched_order: "No WhizUnik Sales Order exists for this Amazon order",
  no_invoice: "Sale settled but the order has no WhizUnik invoice",
  invoice_not_finalized: "Sale settled but Finance has not finalized the invoice",
  gross_mismatch: "Settled sale amount differs from the invoice total",
  cancelled_order_settled: "Sale settled for an order that is cancelled in WhizUnik",
  refund_without_credit_note: "Refund settled but no Credit Note exists for the order",
  refund_credit_mismatch: "Refunded amount differs from the Credit Notes of the order",
  other_adjustments: "Adjustments or other deductions were applied to this order",
};

export interface SettlementOrderAmounts {
  orderId: string;
  /** Item price and tax of sale transactions. */
  grossPaise: number;
  /** Shipping charged to the buyer. */
  shippingPaise: number;
  /** Promotions funded by the seller (negative). */
  promotionPaise: number;
  /** Amazon commissions and marketplace fees (negative). */
  feesPaise: number;
  /** Tax withheld by Amazon (TCS / TDS). */
  withheldTaxPaise: number;
  /** Every row of refund transactions, net of reversed fees. */
  refundPaise: number;
  /** Item price and tax given back to the buyer (negative). */
  refundGrossPaise: number;
  /** Everything else charged or credited on the order. */
  adjustmentPaise: number;
  netPaise: number;
  rows: number;
}

export interface ParsedSettlement {
  settlementId: string;
  depositDate: string | null;
  payoutPaise: number;
  /** False when the detail rows do not add up to the payout Amazon states. */
  balanced: boolean;
  orders: SettlementOrderAmounts[];
  /** Transactions that carry no order ID (reserves, subscription fees, advertising, ...). */
  accountRows: { type: string; description: string; amountPaise: number }[];
}

function toPaise(raw: string): number {
  const text = String(raw).trim().replace(/,/g, "");
  if (!/^-?\d{1,12}(?:\.\d{1,2})?$/.test(text)) throw new MarketplaceConflict(`Invalid amount "${raw}" in the settlement report`);
  const [whole, fraction = ""] = text.replace(/^-/, "").split(".");
  return (Number(whole) * 100 + Number(fraction.padEnd(2, "0"))) * (text.startsWith("-") ? -1 : 1);
}

const MERCHANDISE = /^(principal|tax|product tax|cgst|sgst|igst|utgst)$/;

/** Break a V2 flat-file settlement report down per Amazon order. */
export function parseSettlementReport(text: string): ParsedSettlement {
  if (!text || Buffer.byteLength(text) > 32 * 1024 * 1024) throw new MarketplaceConflict("Empty or oversized settlement report");
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  const headers = (lines.shift() ?? "").split("\t").map((column) => column.trim().toLowerCase());
  const required = ["settlement-id", "deposit-date", "total-amount", "transaction-type", "order-id", "amount-type", "amount-description", "amount"];
  if (required.some((column) => !headers.includes(column))) throw new MarketplaceConflict("Not a V2 settlement report with the required columns");
  const index = Object.fromEntries(headers.map((column, i) => [column, i]));
  const ids = new Set<string>();
  const orders = new Map<string, SettlementOrderAmounts>();
  const accountRows: ParsedSettlement["accountRows"] = [];
  let payout: number | null = null;
  let depositDate: string | null = null;
  let sum = 0;
  for (const line of lines) {
    const cells = line.split("\t");
    const value = (column: string) => (cells[index[column]] ?? "").trim();
    if (value("settlement-id")) ids.add(value("settlement-id"));
    if (value("total-amount")) {
      payout = toPaise(value("total-amount"));
      depositDate = value("deposit-date").split(/[T ]/)[0].replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, "$3-$2-$1") || null;
    }
    if (!value("amount")) continue;
    const amount = toPaise(value("amount"));
    sum += amount;
    const type = value("transaction-type").toLowerCase();
    const kind = value("amount-type").toLowerCase();
    const description = value("amount-description").toLowerCase();
    const orderId = value("order-id");
    if (!orderId) {
      accountRows.push({ type: value("transaction-type") || value("amount-type"), description: value("amount-description"), amountPaise: amount });
      continue;
    }
    const order = orders.get(orderId) ?? { orderId, grossPaise: 0, shippingPaise: 0, promotionPaise: 0, feesPaise: 0, withheldTaxPaise: 0,
      refundPaise: 0, refundGrossPaise: 0, adjustmentPaise: 0, netPaise: 0, rows: 0 };
    order.rows += 1;
    order.netPaise += amount;
    if (type === "refund") {
      order.refundPaise += amount;
      if (kind === "itemprice" && MERCHANDISE.test(description)) order.refundGrossPaise += amount;
    } else if (type !== "order") {
      order.adjustmentPaise += amount;
    } else if (kind === "itemprice" && MERCHANDISE.test(description)) {
      order.grossPaise += amount;
    } else if (kind === "itemprice" && description.startsWith("shipping")) {
      order.shippingPaise += amount;
    } else if (kind === "itemfees") {
      order.feesPaise += amount;
    } else if (kind === "promotion") {
      order.promotionPaise += amount;
    } else if (kind.includes("withheld") || /\b(tcs|tds)\b/.test(description)) {
      order.withheldTaxPaise += amount;
    } else {
      order.adjustmentPaise += amount;
    }
    orders.set(orderId, order);
  }
  if (ids.size !== 1 || payout === null) throw new MarketplaceConflict("The report does not describe exactly one Amazon settlement");
  return { settlementId: [...ids][0], depositDate, payoutPaise: payout, balanced: sum === payout, orders: [...orders.values()], accountRows };
}

export interface SettlementLine extends SettlementOrderAmounts {
  pk: string;
  sk: string;
  entityType: "MarketplaceSettlementLine";
  clientId: string;
  settlementId: string;
  reportId: string;
  depositDate: string | null;
  salesOrderId: string | null;
  soNumber: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoicePaise: number | null;
  creditNotePaise: number;
  flags: string[];
  status: "matched" | "discrepancy" | "reviewed";
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  syncedAt: string;
}

const rupeesToPaise = (value: unknown) => Math.round((Number(value) || 0) * 100);

/** Match one order of the settlement with its Sales Order, invoice and Credit Notes, and flag what disagrees. */
async function matchOrder(clientId: string, amounts: SettlementOrderAmounts) {
  const ref = await db.getItem("MARKETPLACE_SO_REF#Amazon", amounts.orderId, true);
  const found = ref?.salesOrderId ? ((await db.getItem(`GOODS_SO#${ref.salesOrderId}`, undefined, true)) as GoodsSalesOrder | null) : null;
  const so = found && found.clientId === clientId && found.channel === "Amazon" && found.demo !== true ? found : null;
  const pointer = so?.marketplaceInvoice && so.marketplaceInvoice.status !== "cancelled" ? so.marketplaceInvoice : null;
  const invoice = pointer ? ((await db.getItem(`INVOICE#${pointer.id}`, undefined, true)) as Invoice | null) : null;
  const ledger = invoice ? await db.getItem(`MARKETPLACE_INVOICE_CREDIT#${clientId}`, invoice.id, true) : null;
  const creditNotePaise = rupeesToPaise(ledger?.creditedAmount);
  const invoicePaise = invoice ? rupeesToPaise(invoice.grandTotal) : null;
  const flags: string[] = [];
  const sold = amounts.grossPaise > 0;
  if (!so) {
    flags.push("unmatched_order");
  } else {
    if (sold && so.status === "cancelled") flags.push("cancelled_order_settled");
    if (sold && !invoice) flags.push("no_invoice");
    if (sold && invoice && invoice.marketplace?.verification !== "finalized") flags.push("invoice_not_finalized");
    // What the buyer paid: items and shipping, less the promotions Amazon applied.
    const settledSale = amounts.grossPaise + amounts.shippingPaise + amounts.promotionPaise;
    if (sold && invoicePaise !== null && Math.abs(settledSale - invoicePaise) > TOLERANCE_PAISE) flags.push("gross_mismatch");
    if (amounts.refundPaise !== 0 && creditNotePaise === 0) flags.push("refund_without_credit_note");
    if (amounts.refundGrossPaise !== 0 && creditNotePaise > 0 && Math.abs(Math.abs(amounts.refundGrossPaise) - creditNotePaise) > TOLERANCE_PAISE) {
      flags.push("refund_credit_mismatch");
    }
  }
  if (amounts.adjustmentPaise !== 0) flags.push("other_adjustments");
  return { so, invoice, invoicePaise, creditNotePaise, flags };
}

/** Store one settlement report: its per-order lines, the flags for Finance and the settlement totals. */
export async function recordSettlement(clientId: string, reportId: string, text: string) {
  const parsed = parseSettlementReport(text);
  const syncedAt = db.nowISO();
  const totals = { grossPaise: 0, shippingPaise: 0, promotionPaise: 0, feesPaise: 0, withheldTaxPaise: 0, refundPaise: 0, adjustmentPaise: 0, netPaise: 0 };
  let flagged = 0;
  let unmatched = 0;
  for (const amounts of parsed.orders) {
    const { so, invoice, invoicePaise, creditNotePaise, flags } = await matchOrder(clientId, amounts);
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += amounts[key];
    const sk = `LINE#${parsed.settlementId}#${amounts.orderId}`;
    const earlier = (await db.getItem(trackPk(clientId), sk, true)) as SettlementLine | null;
    const reviewed = earlier?.status === "reviewed" && earlier.flags.join() === flags.join();
    const line: SettlementLine = { ...amounts, pk: trackPk(clientId), sk, entityType: "MarketplaceSettlementLine", clientId,
      settlementId: parsed.settlementId, reportId, depositDate: parsed.depositDate, salesOrderId: so?.id ?? null, soNumber: so?.soNumber ?? null,
      invoiceId: invoice?.id ?? null, invoiceNumber: invoice?.invoiceNumber ?? null, invoicePaise, creditNotePaise, flags,
      status: !flags.length ? "matched" : reviewed ? "reviewed" : "discrepancy",
      reviewedBy: reviewed ? earlier.reviewedBy : null, reviewedAt: reviewed ? earlier.reviewedAt : null, reviewNote: reviewed ? earlier.reviewNote : null, syncedAt };
    await db.putItem(line);
    if (so) {
      await mutateOrder(so.id, (current) => ({ patch: { settlementTracking: { settlementId: parsed.settlementId, reportId,
        netPaise: amounts.netPaise, status: line.status, flags, syncedAt } } }));
    }
    if (line.status === "discrepancy") {
      flagged += 1;
      if (!so) unmatched += 1;
      const reasons = flags.map((flag) => SETTLEMENT_FLAGS[flag] ?? flag).join("; ");
      await raiseOrderException({ clientId, order: amounts.orderId, reason: "SettlementDiscrepancy",
        message: `Settlement ${parsed.settlementId}: ${reasons}`, owner: "Finance" });
      await openDocTask({ clientId, docType: "marketplace_settlement", docId: `${parsed.settlementId}:${amounts.orderId}`,
        docNumber: `Settlement ${parsed.settlementId}`, orderId: amounts.orderId, stage: "settlement_review", ownerRole: "treasury",
        priority: "high", status: "discrepancy", amount: amounts.netPaise / 100, action: `Review the settlement of order ${amounts.orderId}: ${reasons}`.slice(0, 240),
        linkedDocs: so ? [{ type: "sales_order", id: so.id, number: so.soNumber }] : [] });
    }
  }
  const accountPaise = parsed.accountRows.reduce((sum, row) => sum + row.amountPaise, 0);
  await db.putItem({ pk: trackPk(clientId), sk: `SETTLEMENT#${parsed.settlementId}`, entityType: "MarketplaceSettlementSummary", clientId,
    settlementId: parsed.settlementId, reportId, depositDate: parsed.depositDate, payoutPaise: parsed.payoutPaise, balanced: parsed.balanced,
    ...totals, accountPaise, accountRows: parsed.accountRows.slice(0, 200), orderCount: parsed.orders.length, flaggedCount: flagged,
    unmatchedCount: unmatched, syncedAt });
  // Written last: an interrupted run is simply read again.
  await db.putItem({ pk: trackPk(clientId), sk: `REPORT#${reportId}`, entityType: "MarketplaceSettlementReport", clientId,
    reportId, settlementId: parsed.settlementId, processedAt: syncedAt });
  return { settlementId: parsed.settlementId, orders: parsed.orders.length, flagged, unmatched, balanced: parsed.balanced };
}

export interface SettlementReader {
  list: (clientId: string) => Promise<{ reportId: string }[]>;
  read: (clientId: string, reportId: string) => Promise<{ text: string }>;
}
const liveReader: SettlementReader = { list: recentOrderSettlementReports, read: fetchOfficialReport };

/** Read the settlement reports Amazon has published that are not tracked yet (read-only, opt-in). */
export async function syncSettlementTracking(clientId: string, reader: SettlementReader = liveReader, limit = 5) {
  const result = { enabled: false, reports: 0, orders: 0, flagged: 0, unmatched: 0, errors: [] as string[] };
  if (!config.amazon.settlementReadsEnabled || config.amazon.sharedClientId !== clientId) return result;
  result.enabled = true;
  for (const report of await reader.list(clientId)) {
    if (result.reports >= limit) break;
    if (await db.getItem(trackPk(clientId), `REPORT#${report.reportId}`, true)) continue;
    try {
      const { text } = await reader.read(clientId, report.reportId);
      const recorded = await recordSettlement(clientId, report.reportId, text);
      result.reports += 1;
      result.orders += recorded.orders;
      result.flagged += recorded.flagged;
      result.unmatched += recorded.unmatched;
    } catch (err: any) {
      if (result.errors.length < 10) result.errors.push(`Report ${report.reportId}: ${err?.message ?? err}`);
    }
  }
  return result;
}

/** Finance has looked into a flagged settlement line and records the outcome. */
export async function reviewSettlementLine(clientId: string, settlementId: string, orderId: string, note: string, actor: string) {
  const text = String(note ?? "").trim().slice(0, 300);
  if (!text) throw new MarketplaceConflict("Record what was found before closing the review");
  const sk = `LINE#${settlementId}#${orderId}`;
  const line = (await db.getItem(trackPk(clientId), sk, true)) as SettlementLine | null;
  if (!line) throw new MarketplaceConflict("Settlement line not found");
  if (line.status === "matched") throw new MarketplaceConflict("This settlement line has no discrepancy to review");
  const reviewedAt = db.nowISO();
  await db.updateItem(trackPk(clientId), sk, { status: "reviewed", reviewedBy: actor, reviewedAt, reviewNote: text });
  if (line.salesOrderId) {
    await mutateOrder(line.salesOrderId, (so) => so.settlementTracking?.settlementId === settlementId
      ? { patch: { settlementTracking: { ...so.settlementTracking, status: "reviewed" } } } : null);
  }
  await clearOrderException(clientId, orderId, ["SettlementDiscrepancy"], `Reviewed by Finance: ${text}`, actor);
  await closeDocTasks("marketplace_settlement", `${settlementId}:${orderId}`, `Reviewed by Finance: ${text}`, actor);
  return { ...line, status: "reviewed" as const, reviewedBy: actor, reviewedAt, reviewNote: text };
}

export async function listSettlementTracking(clientId: string) {
  const items = await db.queryAllByPk(trackPk(clientId), { consistentRead: true });
  const settlements = (items as any[]).filter((item) => item.entityType === "MarketplaceSettlementSummary")
    .sort((a, b) => String(b.depositDate ?? b.syncedAt).localeCompare(String(a.depositDate ?? a.syncedAt)));
  const lines = (items as any[]).filter((item) => item.entityType === "MarketplaceSettlementLine") as SettlementLine[];
  return { enabled: config.amazon.settlementReadsEnabled && config.amazon.sharedClientId === clientId, settlements, lines };
}

/**
 * WhizUnik invoices for Amazon marketplace orders (plan v1.3 §7).
 *
 * - Numbers come from one "IN-" series per seller: IN-1, IN-2, ... The counter, the
 *   number, the one-invoice-per-order guard, the invoice and the Sales Order link are
 *   committed in a single transaction, so two requests can never share a number and a
 *   number that was issued is never issued again (also not after a cancellation).
 * - The party is "Amazon India"; order, product, HSN, taxable value and GST come from
 *   the Sales Order and the product master.
 * - A generated invoice waits for Finance. Only a finalized invoice is offered to Tally.
 * - An invoice is never deleted: a cancelled order reverses it with a Credit Note.
 *
 * Invoices that Amazon itself issues stay separate records (Amazon dashboard, Invoices
 * tab); both carry the same Amazon Order ID and neither overwrites the other.
 */
import { randomUUID } from "node:crypto";
import * as db from "../dynamodb.js";
import * as Invoice from "../models/invoice.js";
import * as Debtor from "../models/debtor.js";
import * as Product from "../models/product.js";
import * as CreditDebitNote from "../models/credit-debit-note.js";
import { auditWrite } from "../models/audit-log.js";
import * as CustomerCredit from "./customer-credit.service.js";
import { round2, splitGstInclusive } from "../lib/gst.js";
import { validateInvoiceCompliance } from "../lib/invoice-compliance.js";
import { STATE_CODES, stateCodeFromName, stateNameFromGstin } from "./tally/states.js";
import * as Combined from "../models/models-combined.js";
import * as Tally from "../models/tally.js";
import { PACKED_WORKFLOW_STATES, type GoodsSalesOrder } from "../models/goods-sales-order.js";
import {
  MarketplaceConflict, mutateOrder, nextTimestamp, orderTimeline, readAmazonOrder,
} from "./marketplace-order-store.js";
import { closeDocTasks, openDocTask, syncOrderTasks } from "./marketplace-action-center.js";

export const INVOICE_PARTY = "Amazon India";
/** Amazon pays its settlements on Net 30 Days terms (Amazon Settlement and Bulk Payment Workflow §1). */
export const PAYMENT_TERMS_DAYS = 30;
/** Flipkart orders: Flipkart issues the GST invoice itself; WhizUnik imports it on "Flipkart India", Net 30 Days (same as Amazon). */
export const FLIPKART_PARTY = "Flipkart India";
export const FLIPKART_TERMS_DAYS = 30;

/** The debtor a marketplace channel's invoices are raised on, and its credit days. */
export function channelParty(channel: string | null | undefined): { name: string; days: number } {
  return channel === "Flipkart" ? { name: FLIPKART_PARTY, days: FLIPKART_TERMS_DAYS } : { name: INVOICE_PARTY, days: PAYMENT_TERMS_DAYS };
}
export const INVOICE_SERIES = "IN";
export const CREDIT_NOTE_SOURCE = "marketplace_easy_ship";

type MarketplaceInvoice = Invoice.Invoice & { marketplace: NonNullable<Invoice.Invoice["marketplace"]> };

export interface InvoiceDeps {
  /** Renders the invoice PDF. The routes layer supplies the Tally-format renderer with the seller's name, address, PAN and GSTIN. */
  renderPdf?: (invoice: Invoice.Invoice) => Promise<Buffer>;
  /** Stores a document in private S3. */
  store?: (key: string, body: Buffer, contentType: string) => Promise<unknown>;
}

const counterKey = (clientId: string) => ({ pk: `DOC_COUNTER#${clientId}`, sk: INVOICE_SERIES });
const numberPk = (clientId: string) => `MARKETPLACE_INVOICE_NO#${clientId}`;
const orderPk = (clientId: string) => `MARKETPLACE_INVOICE_ORDER#${clientId}`;
const creditGuardPk = (clientId: string) => `MARKETPLACE_CREDIT_NOTE#${clientId}`;
const creditLedgerPk = (clientId: string) => `MARKETPLACE_INVOICE_CREDIT#${clientId}`;

const readInvoice = (id: string) => db.getItem(`INVOICE#${id}`, undefined, true) as Promise<Invoice.Invoice | null>;

async function validateMarketplaceInvoice(invoice: MarketplaceInvoice) {
  const [template, tallyConfig, company] = await Promise.all([
    Combined.getTemplate(invoice.clientId).catch(() => null),
    (async () => (await Tally.getConfig("shared")) || (await Tally.getConfig(invoice.clientId)))(),
    db.getItem(`USER#${invoice.clientId}`).catch(() => null),
  ]);
  const t = (template ?? {}) as any;
  const profile = (company ?? {}) as any;
  const gstin = String(t.taxId || invoice.sellerGstin || tallyConfig?.gstin || "").trim();
  const stateFromGstin = stateNameFromGstin(gstin);
  const report = validateInvoiceCompliance({
    supplier: {
      name: t.companyName || profile.companyName || tallyConfig?.companyName,
      address: profile.address || t.companyAddress,
      gstin,
      stateName: t.companyState || tallyConfig?.homeState || stateFromGstin,
      stateCode: t.companyStateCode || stateCodeFromName(tallyConfig?.homeState || ""),
    },
    buyer: {
      name: invoice.buyerState || stateNameFromGstin(invoice.buyerGstin),
      code: invoice.buyerStateCode || stateCodeFromName(stateNameFromGstin(invoice.buyerGstin) || ""),
      gstin: invoice.buyerGstin,
    },
    placeOfSupply: {
      name: invoice.placeOfSupply || invoice.consigneeState,
      code: invoice.consigneeStateCode,
    },
    lines: invoice.lines ?? [],
    freight: invoice.freight,
    bank: {
      ifsc: t.bankIfsc,
    },
  });
  const storedTotalsErrors = [
    ["taxable value", invoice.subtotalGoods, report.subtotal],
    ["GST total", invoice.gstTotal, report.gstTotal],
    ["grand total", invoice.grandTotal, report.grandTotal],
  ]
    .filter(([, stored, calculated]) => Math.abs(Number(stored ?? 0) - Number(calculated ?? 0)) > 0.01)
    .map(([label]) => `Stored ${label} does not match the current product lines.`);
  report.errors.push(...storedTotalsErrors);
  return report;
}

function plusDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The "Amazon India" party every Amazon invoice is raised on. Created once, also under concurrent requests. */
export async function amazonParty(): Promise<Debtor.Debtor> {
  return marketplaceParty("Amazon");
}

/** The marketplace's debtor ("Amazon India", "Flipkart India"). Created once, also under concurrent requests. */
export async function marketplaceParty(channel: string): Promise<Debtor.Debtor> {
  const { name: INVOICE_PARTY, days: PAYMENT_TERMS_DAYS } = channelParty(channel);
  const pk = "MARKETPLACE_PARTY";
  const pointer = await db.getItem(pk, INVOICE_PARTY, true);
  if (pointer?.debtorId) {
    const known = await Debtor.get(pointer.debtorId);
    if (known) return known;
  }
  const existing = (await Debtor.list()).find((d) => String(d.name ?? "").trim().toLowerCase() === INVOICE_PARTY.toLowerCase());
  const debtor = existing ?? (await Debtor.create({ name: INVOICE_PARTY, country: "India",
    paymentTermsType: "credit", paymentTermsDays: PAYMENT_TERMS_DAYS } as Partial<Debtor.Debtor> & { name: string }));
  if (pointer) {
    await db.updateItem(pk, INVOICE_PARTY, { debtorId: debtor.id });
    return debtor;
  }
  if (await db.putItemIfAbsent({ pk, sk: INVOICE_PARTY, entityType: "MarketplacePartyRef", debtorId: debtor.id })) return debtor;
  // Another request registered the party first: use theirs and drop the copy made here.
  const winner = await db.getItem(pk, INVOICE_PARTY, true);
  if (winner?.debtorId && winner.debtorId !== debtor.id) {
    if (!existing) await Debtor.remove(debtor.id);
    return (await Debtor.get(winner.debtorId)) ?? debtor;
  }
  return debtor;
}

/** Invoice lines from the verified order, with HSN and GST rate from the product master. */
async function invoiceLines(so: GoodsSalesOrder): Promise<{ lines: Invoice.InvoiceLine[]; problems: string[] }> {
  const problems: string[] = [];
  const lines: Invoice.InvoiceLine[] = [];
  for (const line of so.lines) {
    const label = line.sku ?? line.marketplaceSku ?? line.name;
    const product = line.productId ? await Product.get(line.productId) : null;
    if (!product) {
      problems.push(`${label}: product not found in the catalogue`);
      continue;
    }
    const gstRate = product.gstRate ?? line.gstRate;
    const hsnCode = product.hsnCode ?? line.hsnCode;
    if (gstRate === null || gstRate === undefined || !Number.isFinite(Number(gstRate))) problems.push(`${label}: GST rate missing on the product`);
    if (!hsnCode) problems.push(`${label}: HSN code missing on the product`);
    lines.push({
      productId: line.productId, sku: line.sku, name: line.name, unit: line.unit, quantity: line.orderedQty,
      unitPrice: line.unitPrice, discountPct: line.discountPct, gstRate: Number(gstRate), hsnCode: hsnCode ?? null,
      rateInclTax: null, lineTotal: 0,
    });
  }
  return { lines, problems };
}

/** First use of the series continues after any IN- numbers that already exist in the register. */
async function highestExistingNumber(clientId: string): Promise<number> {
  const invoices = await Invoice.list(clientId).catch(() => [] as Invoice.Invoice[]);
  let highest = 0;
  for (const inv of invoices) {
    const match = /^IN-(\d+)$/.exec(String(inv.invoiceNumber ?? "").trim());
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest;
}

async function recordInvoiceBlock(so: GoodsSalesOrder, message: string) {
  const { order } = await mutateOrder(so.id, (current) =>
    current.marketplaceInvoice || current.marketplaceInvoiceError === message ? null : { patch: { marketplaceInvoiceError: message } });
  await syncOrderTasks(order);
}

/**
 * Generate the WhizUnik invoice of a picked and packed Amazon order. Repeating the call
 * returns the invoice that already exists: an order never gets a second number.
 */
export async function generateMarketplaceInvoice(soId: string, actor: string, deps: InvoiceDeps = {}): Promise<MarketplaceInvoice> {
  let so = await readAmazonOrder(soId);
  const existing = async (order: GoodsSalesOrder) => {
    const pointer = order.marketplaceInvoice;
    const invoice = pointer ? await readInvoice(pointer.id) : null;
    return invoice?.marketplace ? (invoice as MarketplaceInvoice) : null;
  };
  const already = await existing(so);
  if (already) return already;
  if (so.channel !== "Amazon") {
    throw new MarketplaceConflict(`${so.channel} issues the tax invoice for this order; WhizUnik imports it from ${so.channel} instead of numbering its own`);
  }
  if (so.status === "cancelled" || !PACKED_WORKFLOW_STATES.includes(so.workflowStatus ?? "") ||
      !["held", "consumed"].includes(so.marketplaceHold ?? "")) {
    throw new MarketplaceConflict("The invoice is generated after the warehouse has verified, picked and packed the order");
  }
  const { lines, problems } = await invoiceLines(so);
  // The delivery state is the place of supply: it decides between IGST and CGST + SGST.
  const stateCode = stateCodeFromName(so.state);
  if (!stateCode) problems.push(`delivery state ${so.state ? `"${so.state}" is not recognised` : "is missing on the Amazon order"} (needed for the place of supply)`);
  const supplyState = STATE_CODES[stateCode] ?? null;
  if (problems.length) {
    const message = `Complete the product master before invoicing: ${problems.join("; ")}`.slice(0, 500);
    await recordInvoiceBlock(so, message);
    throw new MarketplaceConflict(message);
  }
  const party = await amazonParty();
  const key = counterKey(so.clientId);
  for (let attempt = 0; attempt < 8; attempt++) {
    so = await readAmazonOrder(soId);
    const raced = await existing(so);
    if (raced) return raced;
    const counter = await db.getItem(key.pk, key.sk, true);
    const last = counter ? Number(counter.last) : await highestExistingNumber(so.clientId);
    const sequence = last + 1;
    const number = `${INVOICE_SERIES}-${sequence}`;
    const now = nextTimestamp(so.updatedAt);
    const issueDate = db.todayDate();
    const dueDate = plusDays(issueDate, PAYMENT_TERMS_DAYS);
    const id = randomUUID();
    const invoice = Invoice.buildInvoice({
      clientId: so.clientId, debtorId: party.id, invoiceNumber: number, amount: so.grandTotal,
      issueDate, dueDate, status: "draft", source: "amazon_marketplace",
      poNumber: so.externalOrderId, poDate: so.orderDate, buyerOrderDate: so.orderDate,
      goodsSalesOrderId: so.id, goodsSalesOrderNumber: so.soNumber,
      billingAddress: party.billingAddress ?? null, deliveryAddress: so.deliveryAddress ?? null,
      buyerGstin: party.gstin ?? null, buyerPan: party.panCardNo ?? null, buyerState: party.state ?? null, buyerStateCode: party.stateCode ?? null,
      consigneeName: `Amazon customer (order ${so.externalOrderId})`, consigneeAddress: so.deliveryAddress ?? null,
      consigneeState: supplyState, consigneeStateCode: stateCode, placeOfSupply: supplyState, destination: so.city ?? null,
      otherReferences: `Amazon Order ID ${so.externalOrderId}`, dispatchDocNumber: so.marketplaceDispatch?.number ?? null,
      paymentTerms: `Net ${PAYMENT_TERMS_DAYS} Days`, paymentTermsType: "credit",
      notes: `Amazon order ${so.externalOrderId} · Sales Order ${so.soNumber}`,
      lines, freight: so.freight,
      marketplace: { channel: "Amazon", orderId: so.externalOrderId!, salesOrderId: so.id, soNumber: so.soNumber,
        verification: "pending", generatedBy: actor, finalizedBy: null, finalizedAt: null, pdfKey: null, tally: "not_ready" },
    }, id, now) as MarketplaceInvoice;
    const order: GoodsSalesOrder = { ...so, updatedAt: now, marketplaceInvoiceError: null,
      marketplaceInvoice: { id, number, status: "generated", generatedAt: now, pdfKey: null, dueDate,
        payment: { status: "unpaid", received: 0, outstanding: invoice.amount, lastPaymentId: null, paidAt: null, updatedAt: now } } };
    const committed = await db.transactReplacements([
      { item: { ...key, entityType: "DocumentCounter", clientId: so.clientId, series: INVOICE_SERIES, last: sequence, revision: String(sequence), updatedAt: now },
        expected: counter ? { revision: String(counter.revision) } : null },
      // A number is written once and never replaced, so it can never be issued again.
      { item: { pk: numberPk(so.clientId), sk: number, entityType: "MarketplaceInvoiceNumber", clientId: so.clientId,
        invoiceId: id, salesOrderId: so.id, orderId: so.externalOrderId, issuedAt: now }, expected: null },
      { item: { pk: orderPk(so.clientId), sk: `Amazon#${so.externalOrderId}`, entityType: "MarketplaceOrderInvoice", clientId: so.clientId,
        invoiceId: id, invoiceNumber: number, salesOrderId: so.id, issuedAt: now }, expected: null },
      { item: invoice, expected: null },
      { item: order, expected: { updatedAt: so.updatedAt } },
      orderTimeline(so, now, `Invoice ${number} generated on ${INVOICE_PARTY} for Amazon order ${so.externalOrderId} ` +
        `(₹${invoice.grandTotal.toFixed(2)}, GST ₹${invoice.gstTotal.toFixed(2)}, Net ${PAYMENT_TERMS_DAYS} Days, due ${dueDate}). Sent to Finance for verification.`, { actor }),
    ]);
    if (!committed) continue;
    await syncOrderTasks(order, actor);
    return (await storeInvoicePdf(invoice, deps)) ?? invoice;
  }
  throw new MarketplaceConflict("Invoice numbering is busy. Retry in a moment.");
}

/** Flipkart's own GST invoice of one shipment, as GET /v3/shipments/{shipmentId}/invoices returns it. */
export interface FlipkartInvoiceData {
  invoiceNumber: string;
  invoiceDate: string;
  items: { orderItemId: string; invoiceAmount: number; taxRate: number | null }[];
}

/**
 * Record Flipkart's invoice of a reserved Flipkart order (one invoice per Flipkart shipment, and one
 * Sales Order per shipment). WhizUnik never numbers its own invoice for Flipkart: the number, date,
 * amounts and GST rates are Flipkart's. The party is "Flipkart India" on Net 30 Days from the
 * invoice date. Finance verifies it like any marketplace invoice; Bulk Payments close it.
 * Repeating the call returns the invoice already recorded.
 */
export async function importFlipkartInvoice(soId: string, data: FlipkartInvoiceData, actor: string): Promise<MarketplaceInvoice> {
  const number = String(data.invoiceNumber ?? "").trim();
  if (!number || number.length > 60) throw new MarketplaceConflict("Flipkart returned an invoice without a valid number");
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readAmazonOrder(soId);
    if (so.channel !== "Flipkart" || !so.flipkart) throw new MarketplaceConflict("Only Flipkart orders take a Flipkart invoice");
    if (so.marketplaceInvoice) {
      const current = (await readInvoice(so.marketplaceInvoice.id)) as MarketplaceInvoice | null;
      if (current?.marketplace) return current;
    }
    if (so.status === "cancelled" || !["held", "consumed"].includes(so.marketplaceHold ?? "")) {
      throw new MarketplaceConflict("A Flipkart invoice is recorded once the warehouse has reserved the order in WhizUnik");
    }
    // Flipkart invoices order items; the Sales Order has one line per item, in the same order.
    const itemIds = so.flipkart.itemIds ?? [];
    const problems: string[] = [];
    const lines: Invoice.InvoiceLine[] = so.lines.map((line, index) => {
      const item = data.items.find((row) => row.orderItemId === itemIds[index]);
      const amount = round2(Number(item?.invoiceAmount));
      if (!item || !(amount > 0)) problems.push(`no invoice amount for ${line.marketplaceSku ?? line.sku}`);
      const gstRate = Number.isFinite(Number(item?.taxRate)) ? Number(item!.taxRate) : Number(line.gstRate);
      if (!Number.isFinite(gstRate)) problems.push(`no GST rate for ${line.marketplaceSku ?? line.sku}`);
      return { productId: line.productId, sku: line.sku, name: line.name, unit: line.unit, quantity: line.orderedQty,
        unitPrice: line.orderedQty > 0 ? round2(amount / line.orderedQty) : amount, discountPct: null, gstRate,
        hsnCode: line.hsnCode ?? null, rateInclTax: null, lineTotal: 0 };
    });
    if (data.items.length !== itemIds.length) problems.push(`Flipkart invoiced ${data.items.length} item(s), the order has ${itemIds.length}`);
    if (problems.length) {
      const message = `Flipkart invoice ${number} does not match the order: ${problems.join("; ")}`.slice(0, 500);
      await recordInvoiceBlock(so, message);
      throw new MarketplaceConflict(message);
    }
    const party = await marketplaceParty("Flipkart");
    const stateCode = stateCodeFromName(so.state);
    const supplyState = STATE_CODES[stateCode] ?? null;
    const issueDate = /^\d{4}-\d{2}-\d{2}/.test(data.invoiceDate ?? "") ? data.invoiceDate.slice(0, 10) : db.todayDate();
    const dueDate = plusDays(issueDate, FLIPKART_TERMS_DAYS);
    const now = nextTimestamp(so.updatedAt);
    const id = randomUUID();
    const invoice = Invoice.buildInvoice({
      clientId: so.clientId, debtorId: party.id, invoiceNumber: number, amount: 0,
      issueDate, dueDate, invoiceDate: issueDate, status: "draft", source: "flipkart_marketplace",
      poNumber: so.flipkart.orderId, poDate: so.orderDate, buyerOrderDate: so.orderDate,
      goodsSalesOrderId: so.id, goodsSalesOrderNumber: so.soNumber,
      billingAddress: party.billingAddress ?? null, deliveryAddress: so.deliveryAddress ?? null,
      buyerGstin: party.gstin ?? null, buyerPan: party.panCardNo ?? null, buyerState: party.state ?? null, buyerStateCode: party.stateCode ?? null,
      consigneeName: `Flipkart customer (order ${so.flipkart.orderId})`, consigneeAddress: so.deliveryAddress ?? null,
      consigneeState: supplyState, consigneeStateCode: stateCode || null, placeOfSupply: supplyState, destination: so.city ?? null,
      otherReferences: `Flipkart Order ID ${so.flipkart.orderId} · shipment ${so.flipkart.shipmentId}`,
      dispatchDocNumber: so.marketplaceDispatch?.number ?? null,
      paymentTerms: `Net ${FLIPKART_TERMS_DAYS} Days`, paymentTermsType: "credit",
      notes: `Tax invoice issued by Flipkart (imported). Flipkart order ${so.flipkart.orderId} · Sales Order ${so.soNumber}`,
      lines, freight: 0,
      marketplace: { channel: "Flipkart", orderId: so.externalOrderId!, salesOrderId: so.id, soNumber: so.soNumber,
        verification: "pending", generatedBy: `Flipkart (imported by ${actor})`, finalizedBy: null, finalizedAt: null, pdfKey: null, tally: "not_ready" },
    } as any, id, now) as MarketplaceInvoice;
    const order: GoodsSalesOrder = { ...so, updatedAt: now, marketplaceInvoiceError: null,
      marketplaceInvoice: { id, number, status: "generated", generatedAt: now, pdfKey: null, dueDate,
        payment: { status: "unpaid", received: 0, outstanding: invoice.amount, lastPaymentId: null, paidAt: null, updatedAt: now } } };
    const committed = await db.transactReplacements([
      // A Flipkart invoice number is recorded once, on one order.
      { item: { pk: numberPk(so.clientId), sk: `Flipkart#${number}`, entityType: "MarketplaceInvoiceNumber", clientId: so.clientId,
        invoiceId: id, salesOrderId: so.id, orderId: so.externalOrderId, issuedAt: now }, expected: null },
      { item: { pk: orderPk(so.clientId), sk: `Flipkart#${so.externalOrderId}`, entityType: "MarketplaceOrderInvoice", clientId: so.clientId,
        invoiceId: id, invoiceNumber: number, salesOrderId: so.id, issuedAt: now }, expected: null },
      { item: invoice, expected: null },
      { item: order, expected: { updatedAt: so.updatedAt } },
      orderTimeline(so, now, `Flipkart invoice ${number} (${issueDate}) recorded on ${FLIPKART_PARTY} for Flipkart order ${so.flipkart.orderId} ` +
        `(₹${invoice.grandTotal.toFixed(2)}, GST ₹${invoice.gstTotal.toFixed(2)}, Net ${FLIPKART_TERMS_DAYS} Days, due ${dueDate}). Sent to Finance for verification.`, { actor }),
    ]);
    if (!committed) {
      const taken = await db.getItem(numberPk(so.clientId), `Flipkart#${number}`, true);
      if (taken && taken.salesOrderId !== so.id) {
        throw new MarketplaceConflict(`Flipkart invoice ${number} is already recorded on another order (${taken.orderId})`);
      }
      continue;
    }
    await syncOrderTasks(order, actor);
    return invoice;
  }
  throw new MarketplaceConflict("The order changed while recording the Flipkart invoice. Retry.");
}

/** Render the PDF and keep it in private S3. A failure leaves the invoice valid; the PDF is produced on the next request. */
async function storeInvoicePdf(invoice: MarketplaceInvoice, deps: InvoiceDeps): Promise<MarketplaceInvoice | null> {
  if (invoice.marketplace.pdfKey || !deps.renderPdf || !deps.store) return null;
  try {
    const pdf = await deps.renderPdf(invoice);
    const pdfKey = `marketplace/${invoice.clientId}/invoices/${invoice.invoiceNumber}-${invoice.id}.pdf`;
    await deps.store(pdfKey, pdf, "application/pdf");
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = (await readInvoice(invoice.id)) as MarketplaceInvoice | null;
      if (!current?.marketplace) return null;
      if (current.marketplace.pdfKey) return current;
      const next = { ...current, updatedAt: nextTimestamp(current.updatedAt), marketplace: { ...current.marketplace, pdfKey } };
      if (await db.transactReplacements([{ item: next, expected: { updatedAt: current.updatedAt } }])) {
        await mutateOrder(invoice.marketplace.salesOrderId, (so) => so.marketplaceInvoice?.id === invoice.id && !so.marketplaceInvoice.pdfKey
          ? { patch: { marketplaceInvoice: { ...so.marketplaceInvoice, pdfKey } } } : null);
        return next;
      }
    }
  } catch (err) {
    console.error(`[marketplace-invoice] ${invoice.invoiceNumber}: PDF could not be stored`, err);
  }
  return null;
}

/** S3 key of the invoice PDF, rendering and storing it first when an earlier attempt failed. */
export async function invoicePdfKey(invoiceId: string, deps: InvoiceDeps): Promise<{ key: string; number: string }> {
  const invoice = (await readInvoice(invoiceId)) as MarketplaceInvoice | null;
  if (!invoice?.marketplace) throw new MarketplaceConflict("This is not a marketplace invoice");
  if (invoice.marketplace.channel === "Flipkart") {
    throw new MarketplaceConflict(`Invoice ${invoice.invoiceNumber} was issued by Flipkart: download its PDF from Flipkart Seller Hub`);
  }
  const stored = invoice.marketplace.pdfKey ? invoice : await storeInvoicePdf(invoice, deps);
  if (!stored?.marketplace.pdfKey) throw new MarketplaceConflict("The invoice PDF could not be produced. Retry shortly.");
  return { key: stored.marketplace.pdfKey, number: invoice.invoiceNumber };
}

/** Finance verification: the invoice becomes Issued and is released to Tally. */
export async function finalizeMarketplaceInvoice(invoiceId: string, actor: string): Promise<MarketplaceInvoice> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const invoice = (await readInvoice(invoiceId)) as MarketplaceInvoice | null;
    if (!invoice?.marketplace) throw new MarketplaceConflict("This is not a marketplace invoice");
    const compliance = await validateMarketplaceInvoice(invoice);
    if (compliance.errors.length) {
      throw new MarketplaceConflict(
        `Invoice compliance check failed: ${compliance.errors.join(" ")}`,
      );
    }
    if (invoice.marketplace.verification === "finalized") return invoice;
    if (invoice.marketplace.verification !== "pending" || invoice.status === "cancelled") {
      throw new MarketplaceConflict("A cancelled invoice cannot be finalized");
    }
    const so = await readAmazonOrder(invoice.marketplace.salesOrderId);
    if (so.status === "cancelled" || so.marketplaceInvoice?.id !== invoice.id) {
      throw new MarketplaceConflict("The order was cancelled or its invoice changed. Review it before finalizing.");
    }
    const now = nextTimestamp(invoice.updatedAt > so.updatedAt ? invoice.updatedAt : so.updatedAt);
    const next: MarketplaceInvoice = { ...invoice, status: "pending", updatedAt: now,
      marketplace: { ...invoice.marketplace, verification: "finalized", finalizedBy: actor, finalizedAt: now, tally: "ready" } };
    const order: GoodsSalesOrder = { ...so, updatedAt: now, marketplaceInvoice: { ...so.marketplaceInvoice, status: "finalized" } };
    const committed = await db.transactReplacements([
      { item: next, expected: { updatedAt: invoice.updatedAt } },
      { item: order, expected: { updatedAt: so.updatedAt } },
      orderTimeline(so, now, `Finance verified and finalized invoice ${invoice.invoiceNumber}. It is ready to post to Tally.`, { actor }),
    ]);
    if (committed) {
      await syncOrderTasks(order, actor);
      return next;
    }
  }
  throw new MarketplaceConflict("The invoice changed while finalizing. Refresh and retry.");
}

export interface CreditRequest {
  salesOrderId: string;
  /** Identifies the event being credited ("return:<id>", "cancel:<so id>"); one Credit Note per key. */
  sourceKey: string;
  kind: "return" | "cancellation";
  reason: string;
  /** Invoice line number (1-based) and the quantity to credit. */
  lines: { lineNo: number; quantity: number }[];
  /** Credit the shipping charge as well (a full cancellation). */
  includeFreight?: boolean;
  returnId?: string | null;
  returnNumber?: string | null;
  actor: string;
}

/**
 * Credit Note against the original invoice. The per-invoice ledger caps the credited
 * quantity of every line at what was invoiced, across partial and repeated returns,
 * and the source key makes a repeat of the same event return the note already issued.
 */
export async function createMarketplaceCreditNote(request: CreditRequest): Promise<
  { note: CreditDebitNote.CreditDebitNote; created: boolean } | { note: null; created: false; skipped: string }> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const so = await readAmazonOrder(request.salesOrderId);
    const guard = await db.getItem(creditGuardPk(so.clientId), request.sourceKey, true);
    if (guard?.noteId) {
      const note = await CreditDebitNote.get(guard.noteId);
      if (note) return { note, created: false };
    }
    const invoice = so.marketplaceInvoice ? ((await readInvoice(so.marketplaceInvoice.id)) as MarketplaceInvoice | null) : null;
    if (!invoice?.marketplace || invoice.marketplace.verification === "cancelled") {
      return { note: null, created: false, skipped: "No WhizUnik invoice exists for this order, so there is nothing to credit" };
    }
    const ledger = await db.getItem(creditLedgerPk(so.clientId), invoice.id, true);
    const credited: Record<string, number> = { ...(ledger?.quantities ?? {}) };
    const lineItems: Record<string, unknown>[] = [];
    let amount = 0;
    let taxable = 0;
    let tax = 0;
    const rates = new Set<number>();
    for (const requested of request.lines) {
      const line = invoice.lines[requested.lineNo - 1];
      const quantity = Number(requested.quantity);
      if (!line || !Number.isSafeInteger(quantity) || quantity < 1) throw new MarketplaceConflict("Credit Note lines must name an invoice line and a whole quantity");
      const remaining = line.quantity - (credited[requested.lineNo] ?? 0);
      if (quantity > remaining) {
        throw new MarketplaceConflict(`Line ${requested.lineNo}: only ${remaining} unit(s) of invoice ${invoice.invoiceNumber} remain uncredited`);
      }
      credited[requested.lineNo] = (credited[requested.lineNo] ?? 0) + quantity;
      const value = round2((line.lineTotal * quantity) / line.quantity);
      const split = splitGstInclusive(value, line.gstRate);
      amount += value;
      taxable += split.taxableValue;
      tax += split.gstAmount;
      rates.add(Number(line.gstRate) || 0);
      lineItems.push({ lineNo: requested.lineNo, productId: line.productId, sku: line.sku, name: line.name, hsnCode: line.hsnCode,
        quantity, unitPrice: round2(line.lineTotal / line.quantity), gstRate: line.gstRate, taxableValue: split.taxableValue,
        gstAmount: split.gstAmount, amount: value });
    }
    const freight = request.includeFreight && !ledger?.freightCredited ? round2(invoice.freight) : 0;
    amount = round2(amount + freight);
    if (!(amount > 0)) throw new MarketplaceConflict("Nothing remains to credit on this invoice");
    const sequence = (Number(ledger?.count) || 0) + 1;
    const now = db.nowISO();
    const id = randomUUID();
    const note = CreditDebitNote.buildNote({
      createdBy: request.actor, debtorId: invoice.debtorId,
      clientId: so.clientId, kind: "credit", noteNumber: `CN-${invoice.invoiceNumber}-${sequence}`, amount,
      reason: request.reason.slice(0, 300), status: "pending", invoiceId: invoice.id, counterparty: channelParty(so.channel).name,
      lineItems, subtotal: round2(taxable + freight), taxRate: rates.size === 1 ? [...rates][0] : 0, taxAmount: round2(tax),
      notes: `Against invoice ${invoice.invoiceNumber} · Sales Order ${so.soNumber} · ${so.channel} order ${so.externalOrderId}` +
        (freight ? ` · includes shipping ₹${freight.toFixed(2)}` : ""),
      source: CREDIT_NOTE_SOURCE,
      marketplaceLinks: { channel: so.channel ?? "Amazon", kind: request.kind, sourceKey: request.sourceKey, amazonOrderId: so.externalOrderId,
        salesOrderId: so.id, salesOrderNumber: so.soNumber, invoiceId: invoice.id, invoiceRecordId: invoice.id,
        invoiceNumber: invoice.invoiceNumber, returnId: request.returnId ?? null, returnNumber: request.returnNumber ?? null,
        // Flipkart lists returns per order item, so the note names the items it credits.
        orderItemIds: so.flipkart?.itemIds?.length ? request.lines.map((line) => so.flipkart!.itemIds[line.lineNo - 1]).filter(Boolean) : null },
    }, id, now);
    const committed = await db.transactReplacements([
      { item: { pk: creditGuardPk(so.clientId), sk: request.sourceKey, entityType: "MarketplaceCreditNoteRef", clientId: so.clientId,
        noteId: id, noteNumber: note.noteNumber, invoiceId: invoice.id, createdAt: now }, expected: null },
      { item: { pk: creditLedgerPk(so.clientId), sk: invoice.id, entityType: "MarketplaceInvoiceCreditLedger", clientId: so.clientId,
        invoiceNumber: invoice.invoiceNumber, count: sequence, quantities: credited, creditedAmount: round2((Number(ledger?.creditedAmount) || 0) + amount),
        freightCredited: Boolean(ledger?.freightCredited) || freight > 0, revision: String(sequence), updatedAt: now },
        expected: ledger ? { revision: String(ledger.revision) } : null },
      { item: note, expected: null },
      auditWrite({ userId: request.actor }, "credit_note.created", id, {
        entityType: "credit_debit_note", entityRef: note.noteNumber, invoiceId: invoice.id,
        reason: note.reason, createdBy: request.actor, amount, status: note.status,
      }, now),
      orderTimeline(so, now, `Credit Note ${note.noteNumber} for ₹${amount.toFixed(2)} generated against invoice ${invoice.invoiceNumber} ` +
        `(${request.reason}). Sent for checker or admin review.`, { actor: request.actor }),
    ]);
    if (!committed) continue;
    await openDocTask({ clientId: so.clientId, docType: "marketplace_credit_note", docId: id, docNumber: note.noteNumber,
      orderId: so.externalOrderId!, stage: "review_credit_note", ownerRole: "checker", status: "pending", amount,
      action: `Review Credit Note ${note.noteNumber} against invoice ${invoice.invoiceNumber}`,
      linkedDocs: [{ type: "sales_order", id: so.id, number: so.soNumber }, { type: "sales_invoice", id: invoice.id, number: invoice.invoiceNumber }] }, request.actor);
    return { note, created: true };
  }
  throw new MarketplaceConflict("The Credit Note could not be saved because the invoice changed. Retry.");
}

/** The review is independent of the employee who generated the credit. */
export async function reviewMarketplaceCreditNote(
  noteId: string, actor: string,
  reviewer: Parameters<typeof CustomerCredit.decide>[2],
): Promise<CreditDebitNote.CreditDebitNote> {
  const current = await CreditDebitNote.get(noteId);
  if (!current || current.source !== CREDIT_NOTE_SOURCE) throw new MarketplaceConflict("This is not a marketplace Credit Note");
  const note = current.status === "approved" ? current : await CustomerCredit.decide(current, "approved", reviewer);
  await closeDocTasks("marketplace_credit_note", noteId, "Credit Note reviewed by Finance", actor);
  return note;
}

/**
 * Cancellation of an invoiced order that has not been dispatched. An invoice that Finance
 * never finalized is marked cancelled (its number stays used); a finalized invoice is kept
 * and reversed with a Credit Note for its full value.
 */
export async function reverseInvoiceForCancellation(soId: string, actor: string): Promise<{ action: "none" | "cancelled" | "credit_note"; creditNoteId?: string }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const so = await readAmazonOrder(soId);
    const pointer = so.marketplaceInvoice;
    if (!pointer || pointer.status === "cancelled") return { action: "none" };
    const invoice = (await readInvoice(pointer.id)) as MarketplaceInvoice | null;
    if (!invoice?.marketplace) return { action: "none" };
    const reason = `Order cancelled on ${so.channel}: ${so.cancellation?.reason ?? "no reason supplied"}`;
    if (invoice.marketplace.verification === "finalized") {
      const result = await createMarketplaceCreditNote({ salesOrderId: so.id, sourceKey: `cancel:${so.id}`, kind: "cancellation", reason,
        lines: invoice.lines.map((line, index) => ({ lineNo: index + 1, quantity: line.quantity })), includeFreight: true, actor });
      if (!result.note) return { action: "none" };
      const noteId = result.note.id;
      await mutateOrder(so.id, (current) => current.cancellation && current.cancellation.creditNoteId !== noteId
        ? { patch: { cancellation: { ...current.cancellation, creditNoteId: noteId } } } : null);
      return { action: "credit_note", creditNoteId: noteId };
    }
    const now = nextTimestamp(invoice.updatedAt > so.updatedAt ? invoice.updatedAt : so.updatedAt);
    const order: GoodsSalesOrder = { ...so, updatedAt: now, marketplaceInvoice: { ...pointer, status: "cancelled" } };
    const committed = await db.transactReplacements([
      { item: { ...invoice, status: "cancelled", updatedAt: now, marketplace: { ...invoice.marketplace, verification: "cancelled", tally: "not_ready" } },
        expected: { updatedAt: invoice.updatedAt } },
      { item: order, expected: { updatedAt: so.updatedAt } },
      orderTimeline(so, now, `Invoice ${invoice.invoiceNumber} cancelled before Finance finalized it (${reason}). Its number is not reused.`, { actor }),
    ]);
    if (committed) {
      await syncOrderTasks(order, actor);
      return { action: "cancelled" };
    }
  }
  throw new MarketplaceConflict("The invoice changed while reversing it. Retry.");
}

/** Payment state of an invoice: what was received, what is still outstanding. */
export function invoicePaymentState(invoice: Pick<Invoice.Invoice, "status" | "amount" | "amountReceived" | "creditApplied">) {
  const received = round2(Number(invoice.amountReceived) || 0);
  const outstanding = Invoice.balanceOutstanding(invoice as Invoice.Invoice);
  const status: "unpaid" | "partially_paid" | "paid" = invoice.status === "paid" || (received > 0 && outstanding <= 0.005)
    ? "paid" : received > 0 || Number(invoice.creditApplied) > 0 ? "partially_paid" : "unpaid";
  return { status, received, outstanding: round2(Math.max(0, outstanding)) };
}

/**
 * After a bulk payment (or its reversal) touched a marketplace invoice: record the payment on its
 * Sales Order and close a delivered order once its invoice is fully paid. Reversing the payment
 * reopens an order that the payment had closed.
 */
export async function applyInvoicePayment(invoiceId: string, payment: { paymentId: string; date: string; reversed?: boolean }, actor: string) {
  const invoice = await readInvoice(invoiceId);
  if (!invoice?.marketplace) return null;
  const state = invoicePaymentState(invoice);
  const { order } = await mutateOrder(invoice.marketplace.salesOrderId, (so, now) => {
    if (so.marketplaceInvoice?.id !== invoice.id) return null;
    const before = so.marketplaceInvoice.payment;
    const closeNow = state.status === "paid" && so.workflowStatus === "delivered";
    const party = channelParty(so.channel).name;
    const reopen = state.status !== "paid" && before?.closedOrder === true && so.workflowStatus === "closed";
    const text = payment.reversed
      ? `Payment ${payment.paymentId} on invoice ${invoice.invoiceNumber} was reversed. Outstanding ₹${state.outstanding.toFixed(2)}.` +
        (reopen ? ` The order is open again until ${so.channel}'s payment is recorded.` : "")
      : `${party} payment recorded on ${payment.date} (bulk payment ${payment.paymentId}): invoice ${invoice.invoiceNumber} is ` +
        `${state.status === "paid" ? "PAID" : `PARTIALLY PAID, ₹${state.outstanding.toFixed(2)} outstanding`}.` + (closeNow ? " Order closed." : "");
    return {
      patch: {
        marketplaceInvoice: { ...so.marketplaceInvoice, payment: { ...state, lastPaymentId: payment.reversed ? before?.lastPaymentId ?? null : payment.paymentId,
          paidAt: state.status === "paid" ? before?.paidAt ?? payment.date : null, updatedAt: now,
          closedOrder: closeNow || (before?.closedOrder === true && !reopen) } },
        ...(closeNow ? { workflowStatus: "closed", currentOwnerRole: null, nextRequiredAction: null } : {}),
        ...(reopen ? { workflowStatus: "delivered", currentOwnerRole: "treasury",
          nextRequiredAction: `Record ${so.channel}'s payment in Bulk Payments (${party})` } : {}),
      },
      writes: [orderTimeline(so, now, text, closeNow || reopen
        ? { prevStatus: so.workflowStatus, newStatus: closeNow ? "closed" : "delivered", actor } : { actor })],
    };
  });
  await syncOrderTasks(order, actor);
  return order;
}

/** Marketplace invoices of the seller with their Finance and Tally state, newest first. */
export async function listMarketplaceInvoices(clientId: string) {
  const invoices = (await Invoice.list(clientId)).filter((inv) => inv.marketplace) as MarketplaceInvoice[];
  return invoices.map((inv) => ({
    id: inv.id, invoiceNumber: inv.invoiceNumber, issueDate: inv.issueDate, status: inv.status,
    party: channelParty(inv.marketplace.channel).name, channel: inv.marketplace.channel, amazonOrderId: inv.marketplace.orderId, salesOrderId: inv.marketplace.salesOrderId,
    soNumber: inv.marketplace.soNumber, taxableValue: inv.subtotalGoods, gstTotal: inv.gstTotal, freight: inv.freight,
    grandTotal: inv.grandTotal, debtorId: inv.debtorId, dueDate: inv.dueDate, paymentTerms: inv.paymentTerms,
    ...(() => { const state = invoicePaymentState(inv); return { paymentStatus: state.status, amountReceived: state.received, outstanding: state.outstanding }; })(),
    paymentRefs: inv.paymentRefs ?? [],
    verification: inv.marketplace.verification, finalizedBy: inv.marketplace.finalizedBy,
    finalizedAt: inv.marketplace.finalizedAt, tally: inv.marketplace.tally, hasPdf: Boolean(inv.marketplace.pdfKey),
  }));
}

/** Credit Notes generated by the Easy Ship lifecycle (returns and cancellations), newest first. */
export async function listMarketplaceCreditNotes(clientId: string) {
  return (await CreditDebitNote.list(clientId)).filter((note) => note.source === CREDIT_NOTE_SOURCE);
}

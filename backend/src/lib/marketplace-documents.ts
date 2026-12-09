/**
 * Documents "attached" to a marketplace Sales Order: a tax invoice (DEMO orders only;
 * a live marketplace issues its own) and a packing list built from the SO lines,
 * usable before dispatch. Both reuse the existing invoice / packing-slip PDF layouts.
 */
import type { GoodsSalesOrder } from "../models/goods-sales-order.js";
import type { InvoicePdfData, PackingSlipPdfData } from "./document-pdf.js";

const CODES: Record<string, string> = { Amazon: "AMZ", Flipkart: "FK", Myntra: "MYN", AJIO: "AJIO", Shopify: "SHOP" };

export interface MarketplaceSeller {
  name: string;
  address?: string | null;
  gstin?: string | null;
  stateName?: string | null;
  email?: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const rs = (n: number) => `Rs. ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** DEMO-AMZ-001 → DEMO-INV-AMZ-001. */
export function demoInvoiceNumber(so: Pick<GoodsSalesOrder, "soNumber" | "channel" | "externalOrderId">): string {
  const code = CODES[so.channel ?? ""] ?? "MKT";
  const seq = so.soNumber?.match(/(\d+)\s*$/)?.[1] ?? String(so.externalOrderId ?? "").replace(/[^A-Za-z0-9-]/g, "");
  return `DEMO-INV-${code}-${seq}`;
}

/**
 * GST is inside the marketplace price. Split it per rate: CGST + SGST when the buyer is
 * in the seller's state, otherwise IGST. Unknown seller state is treated as inter-state.
 */
export function gstSplit(so: Pick<GoodsSalesOrder, "lines" | "state">, sellerState?: string | null) {
  const intra = !!sellerState && !!so.state && sellerState.trim().toLowerCase() === so.state.trim().toLowerCase();
  const byRate = new Map<number, { taxable: number; tax: number }>();
  for (const line of so.lines ?? []) {
    const rate = Number(line.gstRate) || 0;
    const amount = Number(line.lineTotal) || 0;
    const taxable = amount / (1 + rate / 100);
    const bucket = byRate.get(rate) ?? { taxable: 0, tax: 0 };
    bucket.taxable += taxable;
    bucket.tax += amount - taxable;
    byRate.set(rate, bucket);
  }
  const rows = [...byRate].sort(([a], [b]) => a - b).map(([rate, { taxable, tax }]) => intra
    ? { rate, taxable: round2(taxable), cgst: round2(tax / 2), sgst: round2(tax / 2), igst: 0 }
    : { rate, taxable: round2(taxable), cgst: 0, sgst: 0, igst: round2(tax) });
  return { intra, rows, totalTax: round2(rows.reduce((sum, r) => sum + r.cgst + r.sgst + r.igst, 0)) };
}

export function salesOrderToMarketplaceInvoiceData(so: GoodsSalesOrder, seller: MarketplaceSeller): InvoicePdfData {
  const split = gstSplit(so, seller.stateName);
  const taxable = round2(split.rows.reduce((sum, r) => sum + r.taxable, 0));
  const splitText = split.rows.map((r) => split.intra
    ? `${r.rate}%: taxable ${rs(r.taxable)} · CGST ${r.rate / 2}% ${rs(r.cgst)} + SGST ${r.rate / 2}% ${rs(r.sgst)}`
    : `${r.rate}%: taxable ${rs(r.taxable)} · IGST ${r.rate}% ${rs(r.igst)}`);
  const hsn = [...new Set((so.lines ?? []).map((l) => l.hsnCode).filter(Boolean))].join(", ");
  const notes = [
    so.demo ? "DEMO DOCUMENT - simulated marketplace order for a walkthrough. Not a valid tax invoice." : null,
    `Marketplace: ${so.channel ?? "-"} · Marketplace order ${so.externalOrderId ?? "-"} · Sales order ${so.soNumber}`,
    `Place of supply: ${so.state ?? "-"}${seller.stateName ? ` (seller state: ${seller.stateName})` : ""} · ${split.intra ? "Intra-state supply (CGST + SGST)" : "Inter-state supply (IGST)"}`,
    `GST included in prices: ${splitText.join("; ") || "none"}`,
    hsn ? `HSN: ${hsn}` : null,
    `Collected by ${so.channel ?? "the marketplace"}; paid in the marketplace settlement.`,
  ].filter(Boolean).join("\n");
  return {
    number: so.demo ? demoInvoiceNumber(so) : `INV-${so.soNumber}`,
    date: so.orderDate,
    dueDate: null,
    customerName: so.customerName,
    customerContact: so.contactPerson,
    billingAddress: so.billingAddress,
    deliveryAddress: [so.deliveryAddress, so.city, so.state].filter(Boolean).join(", ") || null,
    partyAddress: null,
    partyEmail: null,
    partyPhone: null,
    poNumber: so.externalOrderId ?? null,
    soNumber: so.soNumber,
    lines: (so.lines ?? []).map((l) => ({
      sku: [l.sku, l.marketplaceSku && l.marketplaceSku !== l.sku ? `${so.channel} SKU ${l.marketplaceSku}` : null, l.hsnCode ? `HSN ${l.hsnCode}` : null]
        .filter(Boolean).join(" · ") || null,
      name: l.name, unit: l.unit, color: l.color, size: l.size, quantity: l.orderedQty, unitPrice: l.unitPrice,
      discountPct: l.discountPct, gstRate: l.gstRate, amount: l.lineTotal,
    })),
    subtotal: taxable,
    totalDiscount: Number(so.totalDiscount) || 0,
    gstTotal: split.totalTax,
    freight: Number(so.freight) || 0,
    grandTotal: Number(so.grandTotal) || 0,
    advanceDeducted: 0,
    amountReceived: 0,
    balanceOutstanding: 0,
    notes,
    companyName: seller.name || "Adventra",
    companyContact: [seller.address, seller.gstin ? `GSTIN ${seller.gstin}` : null].filter(Boolean).join(" · ") || null,
  };
}

/** Packing list from the SO lines; after dispatch it carries the note number, courier and AWB. */
export function salesOrderToPackingListData(so: GoodsSalesOrder, seller: MarketplaceSeller, warehouse?: string | null): PackingSlipPdfData {
  const dispatch = so.marketplaceDispatch;
  return {
    dispatchNumber: dispatch?.number ?? `PL-${so.soNumber}`,
    dispatchDate: (dispatch?.requestedAt ?? so.orderDate ?? new Date().toISOString()).slice(0, 10),
    soNumber: so.soNumber,
    invoiceNumber: so.demo ? demoInvoiceNumber(so) : null,
    customerName: so.customerName,
    contactPerson: so.contactPerson,
    deliveryAddress: so.deliveryAddress,
    deliveryCity: so.city,
    deliveryState: so.state,
    billingAddress: so.billingAddress,
    warehouse: warehouse ?? null,
    transporterName: dispatch?.courier ?? null,
    lrNumber: dispatch?.awb ?? null,
    cartonCount: 1,
    packageType: "Marketplace parcel",
    notes: `${so.channel ?? "Marketplace"} order ${so.externalOrderId ?? "-"}${dispatch ? "" : " · Not yet dispatched"}`,
    watermark: so.demo ? `DEMO DOCUMENT · SIMULATED ${String(so.channel ?? "MARKETPLACE").toUpperCase()} ORDER` : null,
    lines: (so.lines ?? []).map((l, idx) => ({
      itemNo: idx + 1, sku: l.sku, name: l.name, color: l.color, size: l.size,
      quantity: l.orderedQty, unit: l.unit || "piece", boxNo: 1,
      notes: l.marketplaceSku && l.marketplaceSku !== l.sku ? `${so.channel} SKU ${l.marketplaceSku}` : null,
    })),
    companyName: seller.name || "Adventra",
    companyAddress: seller.address || null,
    companyContact: seller.email || null,
    companyGstin: seller.gstin || null,
  };
}

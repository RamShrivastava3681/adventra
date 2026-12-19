/**
 * invoice-calc.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Single source of truth for all invoice GST calculations. Every consumer
 * (PDF, Tally XML, GST ledger, HSN summary, amount in words) MUST use the
 * result of computeInvoiceCalculation() so that PDF totals, XML totals, and
 * stored invoice totals are always identical.
 *
 * Pricing convention: line prices are GST-inclusive (qty × unitPrice × (1 −
 * discountPct/100)). GST is backed out of the tax-inclusive amount, never
 * added on top.
 *
 * Rounding: CGST and SGST are rounded per line to 2 dp. Totals are sums of
 * rounded line values. Any residual one-paisa difference is exposed as a
 * named "Rounding Adjustment" field included in the grand total.
 */
import {
  round2,
  normalizeGstRate,
  splitGstInclusive,
  determineGstType,
  gstRateComponents,
  type GstTypeResult,
} from "./gst.js";
import {
  STATE_CODES,
  stateCodeFromName,
  stateNameFromGstin,
  isValidGstin,
} from "../services/tally/states.js";
import { amountInWordsINR } from "./document-pdf.js";

export interface InvoiceCalcLine {
  sno: number;
  description: string;
  hsnCode: string;
  quantity: number;
  unit: string;
  unitPrice: number;            // GST-inclusive unit price
  discountPct: number | null;
  lineTotal: number;            // GST-inclusive line total (rounded)
  gstRate: number;
  taxableValue: number;         // GST-exclusive (rounded)
  gstAmount: number;            // total GST for line (rounded)
  cgstAmount: number;           // rounded, 0 for inter-state
  sgstAmount: number;           // rounded, 0 for inter-state
  igstAmount: number;           // rounded, 0 for intra-state
  rateInclTax: number;          // tax-inclusive rate per unit (rounded)
}

export interface HsnSummaryRow {
  hsn: string;
  rate: number;
  taxable: number;
  cgstRate: number;
  cgstAmount: number;
  sgstRate: number;
  sgstAmount: number;
  igstRate: number;
  igstAmount: number;
  amount: number;               // cgst + sgst + igst
  total: number;                // same as amount
}

/** Per-GST-rate grouped tax row — computed from grouped taxable value × rate.
 * This is the single source of truth for PDF tax summary and Tally XML ledger entries.
 */
export interface GroupedTaxRow {
  rate: number;
  taxableValue: number;
  cgstRate: number;
  cgstAmount: number;
  sgstRate: number;
  sgstAmount: number;
  igstRate: number;
  igstAmount: number;
}

export interface InvoiceCalcTotals {
  taxableValue: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  gstTotal: number;
  freight: number;
  roundOffAdjustment: number;
  grandTotal: number;
  groupedCgstTotal: number;
  groupedSgstTotal: number;
  groupedIgstTotal: number;
  groupedGstTotal: number;
  groupedRoundOffAdjustment: number;
}

export interface InvoiceCalcContext {
  /** Confirmed supplier GSTIN — used everywhere (PDF, XML, calculation). */
  supplierGstin: string;
  /** Place of supply state code (2 chars). */
  placeOfSupplyCode: string;
  /** Place of supply state name. */
  placeOfSupplyName: string;
  /** Seller state name (from GSTIN or confirmed master). */
  sellerStateName: string;
  /** Seller state code (2 chars). */
  sellerStateCode: string;
  /** Seller address (for dispatch details). */
  sellerAddress: string;
  /** Seller pincode (actual dispatch pincode). */
  sellerPincode: string | null;
  /** Seller city (for dispatch details). */
  sellerCity: string | null;
  /** Freight amount. */
  freight: number;
}

export interface InvoiceCalcResult {
  gstType: "INTRA_STATE" | "INTER_STATE";
  tax: "CGST_SGST" | "IGST";
  supplierGstin: string;
  supplierStateCode: string;
  supplierStateName: string;
  placeOfSupplyCode: string;
  placeOfSupplyName: string;
  invoiceNumber: string;
  lines: InvoiceCalcLine[];
  totals: InvoiceCalcTotals;
  groupedTaxRows: GroupedTaxRow[];
  hsnSummary: HsnSummaryRow[];
  amountWords: string;
  taxWords: string;
}

function asStateCode(value: unknown): string {
  const text = String(value ?? "").trim();
  if (/^\d{2}$/.test(text)) return text;
  return stateCodeFromName(text);
}

function r2(n: number): number {
  return round2(n);
}

/**
 * Compute the complete invoice GST calculation result — the single source of
 * truth for PDF, XML, GST ledger entries, HSN summary, grand total, and
 * amount in words.
 */
export function computeInvoiceCalculation(
  inv: any,
  ctx: InvoiceCalcContext,
): InvoiceCalcResult {
  const invoiceNumber = String(inv.invoiceNumber || inv.invoice_number || "—");
  const rawLines: any[] = Array.isArray(inv.lines) ? inv.lines : Array.isArray(inv.lineItems) ? inv.lineItems : [];

  // ── GST classification (supplier GSTIN state vs place of supply) ──
  let gst: GstTypeResult;
  let gstSource = "gstin";
  try {
    gst = determineGstType(ctx.supplierGstin, ctx.placeOfSupplyCode);
  } catch {
    // Fall back to seller state code vs place of supply code when GSTIN is
    // missing or invalid.
    const sellerCode = ctx.sellerStateCode || "";
    const supplyCode = ctx.placeOfSupplyCode || "";
    const intra = Boolean(sellerCode && supplyCode && sellerCode === supplyCode);
    gst = {
      type: intra ? "INTRA_STATE" : "INTER_STATE",
      supplierStateCode: sellerCode,
      supplierStateName: STATE_CODES[sellerCode] || "",
      tax: intra ? "CGST_SGST" : "IGST",
    };
    gstSource = "state";
  }
  const intraState = gst.tax === "CGST_SGST";

  // ── Per-line calculation (product-wise, rounded) ──
  const lines: InvoiceCalcLine[] = [];
  const hsnGroups = new Map<
    string,
    {
      hsn: string;
      rate: number;
      taxable: number;
      cgst: number;
      sgst: number;
      igst: number;
    }
  >();

  rawLines.forEach((raw, i) => {
    const sno = i + 1;
    const quantity = Number(raw.quantity ?? raw.qty ?? 0) || 0;
    const unitPrice = Number(raw.unitPrice ?? raw.unit_price ?? 0) || 0;
    const discountPct = raw.discountPct === undefined || raw.discountPct === null ? null : Number(raw.discountPct);
    const gstRate = normalizeGstRate(raw.gstRate ?? raw.gst_rate ?? 0);
    const hsnCode = String(raw.hsnCode ?? raw.hsn_code ?? "").trim();
    const unit = String(raw.unit ?? "unit").trim();
    const description = String(raw.name ?? raw.description ?? "Item").trim();

    // GST-inclusive line total after discount
    const lineTotal = r2(
      invoiceLineAmountFromInputs(quantity, unitPrice, discountPct),
    );

    // Back out GST from tax-inclusive amount
    const split = splitGstInclusive(lineTotal, gstRate);
    const taxableValue = r2(split.taxableValue);
    const gstAmount = r2(split.gstAmount);

    // Split into CGST/SGST or IGST per line (rounded)
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;
    if (intraState) {
      cgstAmount = r2(gstAmount / 2);
      sgstAmount = r2(gstAmount - cgstAmount);
    } else {
      igstAmount = gstAmount;
    }

    const rateInclTax = quantity ? r2(lineTotal / quantity) : r2(unitPrice);

    const line: InvoiceCalcLine = {
      sno,
      description,
      hsnCode,
      quantity,
      unit,
      unitPrice,
      discountPct,
      lineTotal,
      gstRate,
      taxableValue,
      gstAmount,
      cgstAmount,
      sgstAmount,
      igstAmount,
      rateInclTax,
    };
    lines.push(line);

    // HSN grouping
    const key = `${hsnCode}|${gstRate}`;
    const prev = hsnGroups.get(key) ?? {
      hsn: hsnCode,
      rate: gstRate,
      taxable: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
    };
    hsnGroups.set(key, {
      ...prev,
      taxable: r2(prev.taxable + taxableValue),
      cgst: r2(prev.cgst + cgstAmount),
      sgst: r2(prev.sgst + sgstAmount),
      igst: r2(prev.igst + igstAmount),
    });
  });

  // ── Grouped tax rows by GST rate (single source of truth for PDF & XML) ──
  const freight = r2(Number(ctx.freight) || 0);

  const groupedTaxMap = new Map<number, GroupedTaxRow>();
  for (const line of lines) {
    const existing = groupedTaxMap.get(line.gstRate) ?? {
      rate: line.gstRate,
      taxableValue: 0,
      cgstRate: intraState ? line.gstRate / 2 : 0,
      cgstAmount: 0,
      sgstRate: intraState ? line.gstRate / 2 : 0,
      sgstAmount: 0,
      igstRate: intraState ? 0 : line.gstRate,
      igstAmount: 0,
    };
    existing.taxableValue = r2(existing.taxableValue + line.taxableValue);
    groupedTaxMap.set(line.gstRate, existing);
  }

  const groupedTaxRows: GroupedTaxRow[] = [...groupedTaxMap.values()];
  for (const row of groupedTaxRows) {
    if (intraState) {
      row.cgstAmount = r2(row.taxableValue * row.cgstRate / 100);
      row.sgstAmount = r2(row.taxableValue * row.sgstRate / 100);
    } else {
      row.igstAmount = r2(row.taxableValue * row.igstRate / 100);
    }
  }

  const groupedCgstTotal = r2(groupedTaxRows.reduce((s, row) => s + row.cgstAmount, 0));
  const groupedSgstTotal = r2(groupedTaxRows.reduce((s, row) => s + row.sgstAmount, 0));
  const groupedIgstTotal = r2(groupedTaxRows.reduce((s, row) => s + row.igstAmount, 0));
  const groupedGstTotal = r2(groupedCgstTotal + groupedSgstTotal + groupedIgstTotal);

  const lineGstTotal = r2(lines.reduce((s, l) => s + l.gstAmount, 0));
  const groupedRoundOffAdjustment = r2(lineGstTotal - groupedGstTotal);

  // Grouped totals are now the authoritative values for PDF and XML.
  // Per-line rounded sums are retained only for line-level display.
  const taxableValue = r2(lines.reduce((s, l) => s + l.taxableValue, 0));
  const cgstTotal = groupedCgstTotal;
  const sgstTotal = groupedSgstTotal;
  const igstTotal = groupedIgstTotal;
  const gstTotal = r2(groupedGstTotal + groupedRoundOffAdjustment);
  const grandTotal = r2(taxableValue + groupedGstTotal + groupedRoundOffAdjustment + freight);
  const roundOffAdjustment = groupedRoundOffAdjustment;

  // ── HSN summary ──
  const hsnSummary: HsnSummaryRow[] = [...hsnGroups.values()]
    .map((h) => ({
      hsn: h.hsn,
      rate: h.rate,
      taxable: h.taxable,
      cgstRate: intraState ? h.rate / 2 : 0,
      cgstAmount: h.cgst,
      sgstRate: intraState ? h.rate / 2 : 0,
      sgstAmount: h.sgst,
      igstRate: intraState ? 0 : h.rate,
      igstAmount: h.igst,
      amount: r2(h.cgst + h.sgst + h.igst),
      total: r2(h.cgst + h.sgst + h.igst),
    }));

  const hsnTotalTaxable = r2(hsnSummary.reduce((s, h) => s + h.taxable, 0));
  const hsnTotalTax = r2(hsnSummary.reduce((s, h) => s + h.amount, 0));

  // ── Amounts in words ──
  const absTotal = Math.abs(grandTotal);
  const totalPaise = Math.round((absTotal - Math.floor(absTotal)) * 100);
  const amountWords = `INR ${intWordsIN(Math.floor(absTotal))}${
    totalPaise > 0 ? ` and Paise ${wordsTwoDigits(totalPaise)}`
    : ""
  } Only`;

  const absTax = Math.abs(gstTotal);
  const taxPaise = Math.round((absTax - Math.floor(absTax)) * 100);
  const taxWords = `INR ${intWordsIN(Math.floor(absTax))}${
    taxPaise > 0 ? ` and ${wordsTwoDigits(taxPaise)} paise`
    : ""
  } Only`;

  return {
    gstType: gst.type,
    tax: gst.tax,
    supplierGstin: ctx.supplierGstin,
    supplierStateCode: gst.supplierStateCode,
    supplierStateName: gst.supplierStateName,
    placeOfSupplyCode: ctx.placeOfSupplyCode,
    placeOfSupplyName: ctx.placeOfSupplyName,
    invoiceNumber,
    lines,
    groupedTaxRows,
    totals: {
      taxableValue,
      cgstTotal,
      sgstTotal,
      igstTotal,
      gstTotal,
      freight,
      roundOffAdjustment,
      grandTotal,
      // Grouped per-rate totals for Tally XML ledger compatibility.
      groupedCgstTotal,
      groupedSgstTotal,
      groupedIgstTotal,
      groupedGstTotal,
      groupedRoundOffAdjustment,
    },
    hsnSummary,
    amountWords,
    taxWords,
  };
}

/** GST-inclusive line amount after discount. */
function invoiceLineAmountFromInputs(
  quantity: number,
  unitPrice: number,
  discountPct: number | null,
): number {
  const disc = discountPct === null || discountPct === undefined ? 0 : Math.min(100, Math.max(0, discountPct));
  return round2(quantity * unitPrice * (1 - disc / 100));
}

/** Words for an integer (rupees). */
function intWordsIN(n: number): string {
  if (n === 0) return "Zero";
  const ones = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen",
  ];
  const tens = [
    "", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety",
  ];
  const belowThousand = (num: number): string => {
    let s = "";
    if (num >= 100) {
      s += `${ones[Math.floor(num / 100)]} Hundred `;
      num %= 100;
    }
    if (num >= 20) {
      const tenWord = tens[Math.floor(num / 10)];
      num %= 10;
      if (num > 0) {
        s += `${tenWord}-${ones[num]} `;
      } else {
        s += `${tenWord} `;
      }
    }
    if (num > 0) {
      s += `${ones[num]} `;
    }
    return s.trim();
  };
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  let s = "";
  if (crore > 0) s += `${belowThousand(crore)} Crore `;
  if (lakh > 0) s += `${belowThousand(lakh)} Lakh `;
  if (thousand > 0) s += `${belowThousand(thousand)} Thousand `;
  if (n > 0) s += belowThousand(n);
  return s.trim();
}

function wordsTwoDigits(n: number): string {
  const ones = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen",
  ];
  const tens = [
    "", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety",
  ];
  if (n < 20) return ones[n];
  return `${tens[Math.floor(n / 10)]} ${ones[n % 10]}`.trim();
}

import { STATE_CODES } from "../services/tally/states.js";

/**
 * GST-inclusive pricing.
 *
 * Catalogue prices (and therefore every order/invoice line price) are entered
 * as the final amount the buyer pays — GST is already inside that number. So a
 * product priced 118 at 18% is 100 taxable + 18 GST, and a 118 line bills 118,
 * not 139.24.
 *
 * Convention used across documents:
 *   unitPrice        → price as entered (GST-inclusive)
 *   lineTotal        → qty × unitPrice (after discount) — the amount billed
 *   subtotal         → Σ taxable value (lineTotal net of the GST inside it)
 *   gstTotal         → Σ GST component (informational, never added again)
 *   grandTotal       → Σ lineTotal + freight
 *
 * grandTotal is therefore always Σ lineTotal + freight, and subtotal + gstTotal
 * + freight lands on exactly the same number.
 */

export function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** Sanitised GST rate: a finite number in 0…100, otherwise 0. */
export function normalizeGstRate(rate: number | string | null | undefined): number {
  const r = Number(rate);
  if (!Number.isFinite(r) || r < 0) return 0;
  return Math.min(100, r);
}

export interface GstSplit {
  /** Amount excluding GST (what the line is taxed on). */
  taxableValue: number;
  /** GST contained in the amount (not added on top). */
  gstAmount: number;
  /** The GST-inclusive amount itself. */
  total: number;
}

/**
 * Split a GST-inclusive amount into taxable value + GST.
 * `splitGstInclusive(118, 18)` → { taxableValue: 100, gstAmount: 18, total: 118 }
 */
export function splitGstInclusive(
  inclusiveAmount: number,
  gstRate: number | string | null | undefined,
): GstSplit {
  const total = round2(inclusiveAmount);
  const rate = normalizeGstRate(gstRate);
  if (rate <= 0) return { taxableValue: total, gstAmount: 0, total };
  const taxableValue = round2(total / (1 + rate / 100));
  return { taxableValue, gstAmount: round2(total - taxableValue), total };
}

/**
 * Per-piece value without GST for a GST-inclusive price.
 * `exGstPrice(118, 18)` → 100
 */
export function exGstPrice(
  inclusivePrice: number,
  gstRate: number | string | null | undefined,
): number {
  return splitGstInclusive(inclusivePrice, gstRate).taxableValue;
}

export interface InclusiveTotalLine {
  /** Discounted GST-inclusive line amount (qty × price). */
  amount: number;
  gstRate: number | string | null | undefined;
}

export interface InvoiceLineAmountInput {
  quantity: number | string | null | undefined;
  unitPrice: number | string | null | undefined;
  discountPct?: number | string | null;
}

/** Recalculate a discounted GST-inclusive line amount from its current inputs. */
export function invoiceLineAmount(line: InvoiceLineAmountInput): number {
  const quantity = Number(line.quantity) || 0;
  const unitPrice = Number(line.unitPrice) || 0;
  const discountPct = Math.min(100, Math.max(0, Number(line.discountPct) || 0));
  return round2(quantity * unitPrice * (1 - discountPct / 100));
}

/** Document totals for GST-inclusive lines. */
export function inclusiveTotals(
  lines: InclusiveTotalLine[],
  freight = 0,
): { subtotal: number; gstTotal: number; freight: number; grandTotal: number } {
  let subtotal = 0;
  let gstTotal = 0;
  let total = 0;
  for (const l of lines) {
    const split = splitGstInclusive(l.amount, l.gstRate);
    subtotal += split.taxableValue;
    gstTotal += split.gstAmount;
    total += split.total;
  }
  const f = round2(freight);
  return {
    subtotal: round2(subtotal),
    gstTotal: round2(gstTotal),
    freight: f,
    grandTotal: round2(total + f),
  };
}

/** Result of automatic GST type determination between supplier and place of supply. */
export interface GstTypeResult {
  type: "INTRA_STATE" | "INTER_STATE";
  supplierStateCode: string;
  supplierStateName: string;
  tax: "CGST_SGST" | "IGST";
}

/**
 * Automatically determine whether a supply is intra-State or inter-State by
 * comparing the supplier's GSTIN-derived state code with the place-of-supply
 * state code.
 *
 * Throws when the GSTIN or place-of-supply code is missing or invalid.
 */
export function determineGstType(
  supplierGstin: string,
  placeOfSupplyCode: string,
): GstTypeResult {
  if (!supplierGstin || String(supplierGstin).length !== 15) {
    throw new Error("Valid 15-character supplier GSTIN is required");
  }
  const gstin = String(supplierGstin).toUpperCase();
  const supplierStateCode = gstin.substring(0, 2);
  if (!STATE_CODES[supplierStateCode]) {
    throw new Error("Invalid GSTIN state code");
  }
  if (!placeOfSupplyCode || String(placeOfSupplyCode).length !== 2) {
    throw new Error("Valid place-of-supply state code is required");
  }
  const supplyCode = String(placeOfSupplyCode);
  if (!STATE_CODES[supplyCode]) {
    throw new Error("Invalid place-of-supply state code");
  }
  if (supplierStateCode === supplyCode) {
    return {
      type: "INTRA_STATE",
      supplierStateCode,
      supplierStateName: STATE_CODES[supplierStateCode],
      tax: "CGST_SGST",
    };
  }
  return {
    type: "INTER_STATE",
    supplierStateCode,
    supplierStateName: STATE_CODES[supplierStateCode],
    tax: "IGST",
  };
}

/** Split a GST rate into its CGST / SGST / IGST components for a given tax type. */
export interface GstRateComponents {
  cgstRate: number;
  sgstRate: number;
  igstRate: number;
}

export function gstRateComponents(
  gstRate: number | string | null | undefined,
  tax: "CGST_SGST" | "IGST",
): GstRateComponents {
  const rate = normalizeGstRate(gstRate);
  if (tax === "CGST_SGST") {
    const half = round2(rate / 2);
    return { cgstRate: half, sgstRate: half, igstRate: 0 };
  }
  return { cgstRate: 0, sgstRate: 0, igstRate: rate };
}

/**
 * Calculate taxable value + GST from a GST-inclusive price.
 * Taxable value = inclusive price × 100 ÷ (100 + GST rate)
 * GST = inclusive price − taxable value
 * `calcFromInclusive(118, 18)` → { taxableValue: 100, gstAmount: 18 }
 */
export function calcFromInclusive(
  inclusivePrice: number,
  gstRate: number | string | null | undefined,
): { taxableValue: number; gstAmount: number; inclusivePrice: number } {
  const total = round2(inclusivePrice);
  const rate = normalizeGstRate(gstRate);
  const taxableValue = rate <= 0 ? total : round2(total * 100 / (100 + rate));
  const gstAmount = round2(total - taxableValue);
  return { taxableValue, gstAmount, inclusivePrice: total };
}

/**
 * Calculate GST-inclusive price + GST from a GST-exclusive (taxable) price.
 * Inclusive price = taxable price × (100 + GST rate) ÷ 100
 * GST = inclusive price − taxable price
 * `calcFromExclusive(100, 18)` → { inclusivePrice: 118, gstAmount: 18 }
 */
export function calcFromExclusive(
  taxablePrice: number,
  gstRate: number | string | null | undefined,
): { taxableValue: number; gstAmount: number; inclusivePrice: number } {
  const taxableValue = round2(taxablePrice);
  const rate = normalizeGstRate(gstRate);
  const inclusivePrice = round2(taxableValue * (100 + rate) / 100);
  const gstAmount = round2(inclusivePrice - taxableValue);
  return { taxableValue, gstAmount, inclusivePrice };
}

/**
 * Split a GST amount into CGST / SGST / IGST by tax type.
 * Same-state: half CGST + half SGST. Interstate: full IGST.
 */
export function splitGstByTaxType(
  gstAmount: number,
  tax: "CGST_SGST" | "IGST",
): { cgstAmount: number; sgstAmount: number; igstAmount: number } {
  const total = round2(gstAmount);
  if (tax === "CGST_SGST") {
    const cgst = round2(total / 2);
    return { cgstAmount: cgst, sgstAmount: round2(total - cgst), igstAmount: 0 };
  }
  return { cgstAmount: 0, sgstAmount: 0, igstAmount: total };
}

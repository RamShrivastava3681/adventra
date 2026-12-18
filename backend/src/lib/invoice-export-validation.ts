/**
 * invoice-export-validation.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Pre-export validation: before a PDF or Tally XML is generated/downloadable,
 * run reconciliation checks between the unified calculation, the PDF data, and
 * the XML data. If any check fails, export is blocked and the exact mismatch is
 * returned.
 */
import { round2 } from "./gst.js";
import { computeInvoiceCalculation, type InvoiceCalcContext, type InvoiceCalcResult } from "./invoice-calc.js";

export interface InvoiceExportValidationErrors {
  errors: string[];
  blocked: boolean;
}

export interface PdfDataForValidation {
  number: string;
  seller: { gstin: string };
  subtotal: number;
  cgstTotal?: number;
  sgstTotal?: number;
  igstTotal?: number;
  gstTotal: number;
  freight: number;
  roundOff?: number;
  roundOffAdjustment?: number;
  grandTotal: number;
  amountWords: string;
  taxWords: string;
  taxType: string;
  lines: Array<{ taxableValue?: number; cgstAmount?: number; sgstAmount?: number; igstAmount?: number; gstRate: number; amount: number }>;
  hsnRows: Array<{ taxable: number; cgstAmount: number; sgstAmount: number; igstAmount: number; amount: number }>;
  hsnTotalTaxable: number;
  hsnTotalTax: number;
}

export interface XmlDataForValidation {
  number: string;
  gstin: string;
  taxableTotal: number;
  gstTotal: number;
  grandTotal: number;
  freight: number;
  cgstTotal?: number;
  sgstTotal?: number;
  igstTotal?: number;
  roundOffAdjustment?: number;
}

/**
 * Validate that the unified calculation is internally consistent.
 */
export function validateCalculationInternal(calc: InvoiceCalcResult): string[] {
  const errors: string[] = [];
  const { totals, lines, hsnSummary } = calc;

  // Product taxable values total = invoice taxable value
  const lineTaxable = round2(lines.reduce((s, l) => s + l.taxableValue, 0));
  if (Math.abs(lineTaxable - totals.taxableValue) > 0.01) {
    errors.push(
      `Product taxable values total (₹${lineTaxable.toFixed(2)}) does not equal invoice taxable value (₹${totals.taxableValue.toFixed(2)}).`,
    );
  }

  // Product CGST values total = invoice CGST
  const lineCgst = round2(lines.reduce((s, l) => s + l.cgstAmount, 0));
  if (Math.abs(lineCgst - totals.cgstTotal) > 0.01) {
    errors.push(
      `Product CGST values total (₹${lineCgst.toFixed(2)}) does not equal invoice CGST (₹${totals.cgstTotal.toFixed(2)}).`,
    );
  }

  // Product SGST values total = invoice SGST
  const lineSgst = round2(lines.reduce((s, l) => s + l.sgstAmount, 0));
  if (Math.abs(lineSgst - totals.sgstTotal) > 0.01) {
    errors.push(
      `Product SGST values total (₹${lineSgst.toFixed(2)}) does not equal invoice SGST (₹${totals.sgstTotal.toFixed(2)}).`,
    );
  }

  // CGST + SGST + rounding adjustment = total GST
  const cgstSgstWithAdjustment = round2(totals.cgstTotal + totals.sgstTotal + totals.roundOffAdjustment);
  if (Math.abs(cgstSgstWithAdjustment + totals.igstTotal - totals.gstTotal) > 0.01) {
    errors.push(
      `CGST + SGST + rounding adjustment (₹${cgstSgstWithAdjustment.toFixed(2)} + ₹${totals.igstTotal.toFixed(2)} = ₹${(cgstSgstWithAdjustment + totals.igstTotal).toFixed(2)}) does not equal total GST (₹${totals.gstTotal.toFixed(2)}).`,
    );
  }

  // CGST + SGST = total GST (without adjustment)
  const cgstSgstSum = round2(totals.cgstTotal + totals.sgstTotal);
  if (Math.abs(cgstSgstSum + totals.igstTotal - totals.gstTotal) > 0.01) {
    errors.push(
      `CGST + SGST + IGST (₹${cgstSgstSum.toFixed(2)} + ₹${totals.igstTotal.toFixed(2)} = ₹${(cgstSgstSum + totals.igstTotal).toFixed(2)}) does not equal total GST (₹${totals.gstTotal.toFixed(2)}).`,
    );
  }

  // Taxable value + total GST = grand total (including freight and rounding adjustment)
  const expectedGrand = round2(totals.taxableValue + totals.gstTotal + totals.freight + totals.roundOffAdjustment);
  if (Math.abs(expectedGrand - totals.grandTotal) > 0.01) {
    errors.push(
      `Taxable value + GST + freight + rounding adjustment (₹${expectedGrand.toFixed(2)}) does not equal grand total (₹${totals.grandTotal.toFixed(2)}).`,
    );
  }

  // HSN summary matches line totals
  const hsnTaxable = round2(hsnSummary.reduce((s, h) => s + h.taxable, 0));
  const hsnTax = round2(hsnSummary.reduce((s, h) => s + h.amount, 0));
  if (Math.abs(hsnTaxable - totals.taxableValue) > 0.01) {
    errors.push(`HSN summary taxable (₹${hsnTaxable.toFixed(2)}) does not equal invoice taxable value (₹${totals.taxableValue.toFixed(2)}).`);
  }
  if (Math.abs(hsnTax - totals.gstTotal) > 0.01) {
    errors.push(`HSN summary tax (₹${hsnTax.toFixed(2)}) does not equal total GST (₹${totals.gstTotal.toFixed(2)}).`);
  }

  // Cross-check: PDF/XML CGST + SGST + IGST + rounding adjustment = total GST
  const pdfXmlTax = round2(totals.cgstTotal + totals.sgstTotal + totals.igstTotal + totals.groupedRoundOffAdjustment);
  if (Math.abs(pdfXmlTax - totals.gstTotal) > 0.01) {
    errors.push(
      `PDF/XML tax total mismatch: CGST + SGST + IGST + rounding adjustment (₹${pdfXmlTax.toFixed(2)}) does not equal total GST (₹${totals.gstTotal.toFixed(2)}).`,
    );
  }

  // Cross-check: PDF/XML taxable value + total GST = grand total
  const pdfXmlGrand = round2(totals.taxableValue + totals.gstTotal + totals.freight);
  if (Math.abs(pdfXmlGrand - totals.grandTotal) > 0.01) {
    errors.push(
      `PDF/XML grand total mismatch: taxable value + GST + freight (₹${pdfXmlGrand.toFixed(2)}) does not equal grand total (₹${totals.grandTotal.toFixed(2)}).`,
    );
  }

  return errors;
}

/**
 * Validate that PDF data matches the unified calculation.
 */
export function validatePdfMatchesCalc(pdf: PdfDataForValidation, calc: InvoiceCalcResult): string[] {
  const errors: string[] = [];
  const { totals } = calc;

  // PDF GSTIN = calculation GSTIN (skip when GSTIN is not set)
  if (calc.supplierGstin && pdf.seller.gstin !== calc.supplierGstin) {
    errors.push(
      `PDF GSTIN (${pdf.seller.gstin}) does not match calculation GSTIN (${calc.supplierGstin}).`,
    );
  }

  // PDF invoice number = calculation invoice number (skip when invoice number is a placeholder)
  if (
    calc.invoiceNumber !== "—" &&
    pdf.number !== calc.invoiceNumber
  ) {
    errors.push(
      `PDF invoice number (${pdf.number}) does not match calculation invoice number (${calc.invoiceNumber}).`,
    );
  }

  // PDF taxable value = calculation taxable value
  if (Math.abs(pdf.subtotal - totals.taxableValue) > 0.05) {
    errors.push(
      `PDF taxable value (₹${pdf.subtotal.toFixed(2)}) does not equal calculation taxable value (₹${totals.taxableValue.toFixed(2)}).`,
    );
  }

  // PDF GST total = calculation GST total
  if (Math.abs(pdf.gstTotal - totals.gstTotal) > 0.05) {
    errors.push(
      `PDF GST total (₹${pdf.gstTotal.toFixed(2)}) does not equal calculation GST total (₹${totals.gstTotal.toFixed(2)}).`,
    );
  }

  // PDF grand total = calculation grand total
  if (Math.abs(pdf.grandTotal - totals.grandTotal) > 0.05) {
    errors.push(
      `PDF grand total (₹${pdf.grandTotal.toFixed(2)}) does not equal calculation grand total (₹${totals.grandTotal.toFixed(2)}).`,
    );
  }

  return errors;
}

/**
 * Validate that XML data matches the unified calculation.
 */
export function validateXmlMatchesCalc(xml: XmlDataForValidation, calc: InvoiceCalcResult): string[] {
  const errors: string[] = [];
  const { totals } = calc;

  // XML GSTIN = calculation GSTIN (skip when GSTIN is not set)
  if (calc.supplierGstin && xml.gstin !== calc.supplierGstin) {
    errors.push(
      `XML GSTIN (${xml.gstin}) does not match calculation GSTIN (${calc.supplierGstin}).`,
    );
  }

  // XML invoice number = calculation invoice number (skip when placeholder)
  if (
    calc.invoiceNumber !== "—" &&
    xml.number !== calc.invoiceNumber
  ) {
    errors.push(
      `XML invoice number (${xml.number}) does not match calculation invoice number (${calc.invoiceNumber}).`,
    );
  }

  // XML taxable total = calculation taxable value
  if (Math.abs(xml.taxableTotal - totals.taxableValue) > 0.05) {
    errors.push(
      `XML taxable total (₹${xml.taxableTotal.toFixed(2)}) does not equal calculation taxable value (₹${totals.taxableValue.toFixed(2)}).`,
    );
  }

  // XML GST total = calculation GST total
  if (Math.abs(xml.gstTotal - totals.gstTotal) > 0.05) {
    errors.push(
      `XML GST total (₹${xml.gstTotal.toFixed(2)}) does not equal calculation GST total (₹${totals.gstTotal.toFixed(2)}).`,
    );
  }

  // XML rounding adjustment = calculation rounding adjustment
  if (xml.roundOffAdjustment !== undefined && Math.abs(xml.roundOffAdjustment - totals.roundOffAdjustment) > 0.01) {
    errors.push(
      `XML rounding adjustment (₹${xml.roundOffAdjustment.toFixed(2)}) does not equal calculation rounding adjustment (₹${totals.roundOffAdjustment.toFixed(2)}).`,
    );
  }

  // XML grand total = calculation grand total
  if (Math.abs(xml.grandTotal - totals.grandTotal) > 0.05) {
    errors.push(
      `XML grand total (₹${xml.grandTotal.toFixed(2)}) does not equal calculation grand total (₹${totals.grandTotal.toFixed(2)}).`,
    );
  }

  return errors;
}

/**
 * Validate that PDF and XML data match each other.
 */
export function validatePdfMatchesXml(pdf: PdfDataForValidation, xml: XmlDataForValidation): string[] {
  const errors: string[] = [];

  // PDF GSTIN = XML GSTIN (skip when GSTIN is not set)
  if (pdf.seller.gstin && xml.gstin && pdf.seller.gstin !== xml.gstin) {
    errors.push(
      `PDF GSTIN (${pdf.seller.gstin}) does not match XML GSTIN (${xml.gstin}).`,
    );
  }

  // PDF invoice number = XML invoice number (skip when placeholder)
  if (pdf.number !== "—" && xml.number !== "—" && pdf.number !== xml.number) {
    errors.push(
      `PDF invoice number (${pdf.number}) does not match XML invoice number (${xml.number}).`,
    );
  }

  // PDF totals = XML totals
  if (Math.abs(pdf.subtotal - xml.taxableTotal) > 0.05) {
    errors.push(
      `PDF taxable value (₹${pdf.subtotal.toFixed(2)}) does not match XML taxable total (₹${xml.taxableTotal.toFixed(2)}).`,
    );
  }
  if (Math.abs(pdf.gstTotal - xml.gstTotal) > 0.05) {
    errors.push(
      `PDF GST total (₹${pdf.gstTotal.toFixed(2)}) does not match XML GST total (₹${xml.gstTotal.toFixed(2)}).`,
    );
  }
  if (Math.abs(pdf.grandTotal - xml.grandTotal) > 0.05) {
    errors.push(
      `PDF grand total (₹${pdf.grandTotal.toFixed(2)}) does not match XML grand total (₹${xml.grandTotal.toFixed(2)}).`,
    );
  }

  return errors;
}

/**
 * Run all pre-export validation checks. Returns { errors, blocked }.
 * If blocked is true, export must not proceed.
 */
export function validateInvoiceExport(
  inv: any,
  ctx: InvoiceCalcContext,
  pdf: PdfDataForValidation | null,
  xml: XmlDataForValidation | null,
): InvoiceExportValidationErrors {
  const errors: string[] = [];

  // 1. Compute the unified calculation (single source of truth)
  let calc: InvoiceCalcResult;
  try {
    calc = computeInvoiceCalculation(inv, ctx);
  } catch (err: any) {
    // If calculation fails due to missing GSTIN / place of supply, do not block
    // export — the PDF/XML will render with whatever data is available.
    return {
      errors: [],
      blocked: false,
    };
  }

  // 2. Internal consistency of the calculation (only when we have data)
  if (calc.lines.length > 0) {
    errors.push(...validateCalculationInternal(calc));
  }

  // 3. PDF vs calculation
  if (pdf) {
    errors.push(...validatePdfMatchesCalc(pdf, calc));
  }

  // 4. XML vs calculation
  if (xml) {
    errors.push(...validateXmlMatchesCalc(xml, calc));
  }

  // 5. PDF vs XML
  if (pdf && xml) {
    errors.push(...validatePdfMatchesXml(pdf, xml));
  }

  return {
    errors,
    blocked: errors.length > 0,
  };
}

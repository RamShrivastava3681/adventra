import { inclusiveTotals, invoiceLineAmount, splitGstInclusive } from "./gst.js";
import {
  isValidGstin,
  stateCodeFromName,
  stateNameFromGstin,
  STATE_CODES,
} from "../services/tally/states.js";

type StateInput = { name?: unknown; code?: unknown };

export interface InvoiceComplianceInput {
  supplier: {
    name?: unknown;
    gstin?: unknown;
    address?: unknown;
    stateName?: unknown;
    stateCode?: unknown;
  };
  buyer: StateInput & { gstin?: unknown };
  placeOfSupply: StateInput;
  lines: Array<{
    quantity?: unknown;
    unitPrice?: unknown;
    discountPct?: unknown;
    gstRate?: unknown;
  }>;
  freight?: unknown;
  taxType?: unknown;
  bank?: { ifsc?: unknown } | null;
}

export interface InvoiceComplianceLine {
  amount: number;
  taxableValue: number;
  gstRate: number;
  gstAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
}

export interface InvoiceComplianceResult {
  errors: string[];
  taxType: "intra_state" | "inter_state";
  supplierStateName: string;
  supplierStateCode: string;
  buyerStateName: string;
  buyerStateCode: string;
  placeOfSupplyName: string;
  placeOfSupplyCode: string;
  lines: InvoiceComplianceLine[];
  subtotal: number;
  gstTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  freight: number;
  grandTotal: number;
}

function text(value: unknown): string {
  return String(value ?? "").trim();
}

export function isValidIfsc(value: unknown): boolean {
  const ifsc = text(value).toUpperCase();
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc);
}

function resolveState(
  input: StateInput,
  label: string,
  errors: string[],
): { name: string; code: string } {
  const name = text(input.name);
  const suppliedCode = text(input.code);
  const codeFromName = stateCodeFromName(name);
  const code = suppliedCode || codeFromName;
  const canonicalName = STATE_CODES[code] || name;

  if (!name && !suppliedCode) errors.push(`${label} state name and code are required.`);
  else if (!code || !STATE_CODES[code]) errors.push(`${label} state code is invalid or unknown.`);
  if (name && codeFromName && codeFromName !== code) {
    errors.push(`${label} state name ${name} conflicts with state code ${code}.`);
  }
  if (name && !codeFromName) errors.push(`${label} state name ${name} is invalid or unknown.`);

  return { name: canonicalName, code };
}

export function validateInvoiceCompliance(
  input: InvoiceComplianceInput,
): InvoiceComplianceResult {
  const errors: string[] = [];
  const supplierGstin = text(input.supplier.gstin).toUpperCase();
  const supplierGstinState = stateNameFromGstin(supplierGstin);
  const supplierStateCode = supplierGstin.slice(0, 2);
  const supplierStateName = supplierGstinState || "";

  if (!text(input.supplier.name)) errors.push("Supplier legal name is required.");
  if (!text(input.supplier.address)) errors.push("Supplier address is required.");
  if (!supplierGstin || !isValidGstin(supplierGstin)) {
    errors.push("Supplier GSTIN is missing or invalid.");
  } else if (!supplierGstinState) {
    errors.push("Supplier state cannot be derived from the GSTIN.");
  }
  if (supplierGstinState) {
    const enteredCode = text(input.supplier.stateCode);
    const enteredNameCode = stateCodeFromName(text(input.supplier.stateName));
    if (enteredCode && enteredCode !== supplierStateCode) {
      errors.push("Supplier state code conflicts with the GSTIN state.");
    }
    if (text(input.supplier.stateName) && enteredNameCode !== supplierStateCode) {
      errors.push("Supplier state name conflicts with the GSTIN state.");
    }
  }

  const buyerState = resolveState(input.buyer, "Buyer", errors);
  const supplyState = resolveState(input.placeOfSupply, "Place of supply", errors);

  const buyerGstin = text(input.buyer.gstin).toUpperCase();
  const buyerGstinState = buyerGstin ? stateNameFromGstin(buyerGstin) : null;
  if (buyerGstin && !isValidGstin(buyerGstin)) {
    errors.push("Buyer GSTIN is invalid.");
  } else if (
    buyerGstinState &&
    stateCodeFromName(buyerGstinState) !== buyerState.code
  ) {
    errors.push("Buyer GSTIN state conflicts with the buyer state.");
  }

  if (input.taxType) {
    const declared = text(input.taxType).toLowerCase().replace(/[^a-z]/g, "");
    const expected =
      supplierStateCode && supplierStateCode === supplyState.code
        ? "intra_state"
        : "inter_state";
    if (["igst", "interstate"].includes(declared) && expected !== "inter_state") {
      errors.push("Tax type conflicts with supplier state and place of supply.");
    } else if (["cgstsgst", "cgstutgst", "intrastate", "intra"].includes(declared) && expected !== "intra_state") {
      errors.push("Tax type conflicts with supplier state and place of supply.");
    } else if (!["igst", "interstate", "cgstsgst", "cgstutgst", "intrastate", "intra"].includes(declared)) {
      errors.push("Tax type is invalid.");
    }
  }

  const bankIfsc = text(input.bank?.ifsc).toUpperCase();
  if (bankIfsc && !isValidIfsc(bankIfsc)) {
    errors.push("Bank IFSC code is invalid.");
  }

  if (!input.lines.length) errors.push("At least one product line is required.");
  const lines: InvoiceComplianceLine[] = input.lines.map((line, index) => {
    const quantity = Number(line.quantity) || 0;
    const rawGstRate = Number(line.gstRate);
    const gstRate = Number.isFinite(rawGstRate) ? rawGstRate : 0;
    if (!(quantity > 0)) errors.push(`Product line ${index + 1} has no valid quantity.`);
    if (
      line.gstRate === null ||
      line.gstRate === undefined ||
      line.gstRate === "" ||
      !Number.isFinite(rawGstRate) ||
      gstRate < 0 ||
      gstRate > 100
    ) {
      errors.push(`Product line ${index + 1} has an invalid GST rate.`);
    }
    const amount = invoiceLineAmount({
      quantity,
      unitPrice: Number(line.unitPrice) || 0,
      discountPct: line.discountPct as number | string | null | undefined,
    });
    const split = splitGstInclusive(amount, gstRate);
    const cgstAmount =
      supplierStateCode && supplierStateCode === supplyState.code
        ? Math.round((split.gstAmount / 2) * 100) / 100
        : 0;
    // Only a same-state sale has SGST; an interstate sale carries the whole tax as IGST.
    const sgstAmount =
      supplierStateCode && supplierStateCode === supplyState.code
        ? Math.round((split.gstAmount - cgstAmount) * 100) / 100
        : 0;
    const igstAmount =
      supplierStateCode && supplierStateCode !== supplyState.code
        ? split.gstAmount
        : 0;
    return {
      amount,
      taxableValue: split.taxableValue,
      gstRate,
      gstAmount: split.gstAmount,
      cgstAmount,
      sgstAmount,
      igstAmount,
    };
  });

  const freight = Math.round((Number(input.freight) || 0) * 100) / 100;
  const totals = inclusiveTotals(
    lines.map((line) => ({ amount: line.amount, gstRate: line.gstRate })),
    freight,
  );
  const cgstTotal = Math.round(lines.reduce((sum, line) => sum + line.cgstAmount, 0) * 100) / 100;
  const sgstTotal = Math.round(lines.reduce((sum, line) => sum + line.sgstAmount, 0) * 100) / 100;
  const igstTotal = Math.round(lines.reduce((sum, line) => sum + line.igstAmount, 0) * 100) / 100;
  const componentTaxTotal = Math.round((cgstTotal + sgstTotal + igstTotal) * 100) / 100;

  if (Math.abs(componentTaxTotal - totals.gstTotal) > 0.01) {
    errors.push("Product-level tax totals do not equal the invoice tax total.");
  }
  if (Math.abs(totals.subtotal + totals.gstTotal + totals.freight - totals.grandTotal) > 0.01) {
    errors.push("Taxable value plus tax does not equal the invoice grand total.");
  }

  return {
    errors,
    taxType:
      supplierStateCode && supplierStateCode === supplyState.code
        ? "intra_state"
        : "inter_state",
    supplierStateName,
    supplierStateCode,
    buyerStateName: buyerState.name,
    buyerStateCode: buyerState.code,
    placeOfSupplyName: supplyState.name,
    placeOfSupplyCode: supplyState.code,
    lines,
    subtotal: totals.subtotal,
    gstTotal: totals.gstTotal,
    cgstTotal,
    sgstTotal,
    igstTotal,
    freight: totals.freight,
    grandTotal: totals.grandTotal,
  };
}

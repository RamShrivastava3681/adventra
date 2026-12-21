import { ledgerEntry, inventoryEntry, list, tag, num, tallyDate, esc, extractPincode } from "../xml.js";
import { type TallyConfig } from "../../../models/tally.js";
import { invoiceLineAmount, round2 } from "../../../lib/gst.js";
import { isValidGstin, stateNameFromGstin } from "../states.js";

export interface SalesBuildContext {
  config: TallyConfig;
  debtorsById: Map<string, any>;
  productsById: Map<string, any>;
  partyStateForInvoice: (inv: any) => string | null;
  stateNameFromCode: (code: string | null | undefined) => string | null;
  normState: (s: string | null | undefined) => string;
  isUnionTerritory: (s: string | null | undefined) => boolean;
  gstHeadNames: (config: TallyConfig, intra: boolean, ut: boolean, direction: "output" | "input", rateValue?: number) => { head: string; ledger: string; rate?: number }[];
  splitAcrossHeads: <T extends { head: string; ledger: string }>(total: number, heads: T[]) => (T & { amount: number })[];
  invoiceLineAmount: (line: any) => number;
  detectLineMode: (lines: any[], doc: any) => "inclusive" | "exclusive";
  splitLine: (amount: number, rate: number, mode: "inclusive" | "exclusive") => { taxableValue: number; gstAmount: number; total: number };
  unitFor: (val: string | null | undefined, fallback: string) => string;
  VoucherBuilder: any;
}

export function serializeSalesVoucher(inv: any, ctx: SalesBuildContext) {
  const config = ctx.config;
  const errors: string[] = [];
  const warnings: string[] = [];
  const debtor = ctx.debtorsById.get(inv.debtorId);
  const party =
    (debtor?.name || inv.customerName ||
    inv.customer_name ||
    inv.consigneeName ||
    inv.billToName ||
    null)?.toString().replace(/\s+/g, " ").trim();
  const debtorShippingAddress = debtor?.shippingAddresses?.[0];
  const buyerGstin = String(inv.buyerGstin || debtor?.gstin || "").trim().toUpperCase();
  const buyerMasterState =
    debtor?.state ||
    ctx.stateNameFromCode(debtor?.stateCode) ||
    debtor?.billingAddresses?.[0]?.state ||
    stateNameFromGstin(buyerGstin) ||
    null;
  const buyerState =
    inv.buyerState ||
    ctx.stateNameFromCode(inv.buyerStateCode) ||
    buyerMasterState ||
    stateNameFromGstin(buyerGstin);
  const lines: any[] = inv.lines || inv.lineItems || [];
  const partyState = ctx.partyStateForInvoice(inv);
  const supplierState = stateNameFromGstin(config.gstin) || config.homeState;
  const intra = Boolean(partyState && ctx.normState(partyState) === ctx.normState(supplierState));
  const ut = ctx.isUnionTerritory(supplierState);

  if (!party) errors.push("Customer ledger name is missing (debtor not found).");
  if (!debtor && inv.debtorId) errors.push("Referenced master missing — customer ledger.");
  if (!lines.length) errors.push("Invoice has no line items.");
  if (!config.mappings.salesLedger) errors.push("Sales ledger is not configured.");
  if (!config.godownName) errors.push("Tally godown / warehouse is not configured.");
  if (!buyerState) errors.push("Customer state is required for the sales voucher.");
  if (!partyState) errors.push("Place of supply is required for the sales voucher.");
  if (buyerGstin && !isValidGstin(buyerGstin)) {
    errors.push("Customer GSTIN must be a valid 15-character GSTIN or blank for an unregistered buyer.");
  }
  const buyerGstinState = stateNameFromGstin(buyerGstin);
  if (buyerGstin && isValidGstin(buyerGstin) && !buyerGstinState) {
    errors.push("Customer GSTIN has an unknown state prefix.");
  }
  if (buyerGstinState && buyerState && ctx.normState(buyerGstinState) !== ctx.normState(buyerState)) {
    errors.push(`Customer GSTIN state ${buyerGstinState} conflicts with buyer state ${buyerState}.`);
  }
  if (buyerMasterState && buyerState && ctx.normState(buyerMasterState) !== ctx.normState(buyerState)) {
    errors.push(`Invoice buyer state ${buyerState} conflicts with the customer master state ${buyerMasterState}.`);
  }
  const explicitPlaceOfSupply = inv.placeOfSupply || inv.place_of_supply;
  if (
    explicitPlaceOfSupply &&
    partyState &&
    ctx.normState(explicitPlaceOfSupply) !== ctx.normState(partyState)
  ) {
    errors.push(
      `Place of supply ${explicitPlaceOfSupply} conflicts with the invoice/consignee state ${partyState}.`,
    );
  }
  if (!config.dispatchFromName) errors.push("Dispatch-from name is not configured.");
  if (!config.dispatchFromAddress) errors.push("Dispatch-from address is not configured.");
  if (!config.dispatchFromPlace) errors.push("Dispatch-from place is not configured.");
  if (!/^\d{6}$/.test(config.dispatchFromPincode || "")) {
    errors.push("Dispatch-from PIN code must be a valid 6-digit PIN.");
  }
  const lineMode = ctx.detectLineMode(lines, {
    taxable: inv.subtotal,
    gst: inv.gstTotal,
    grandTotal: inv.grandTotal ?? inv.amount,
  });

  const b = new ctx.VoucherBuilder();
  let taxableTotal = 0;
  let gstTotal = 0;
  let grandTotal = 0;
  const freight = round2(Number(inv.freight) || 0);
  const byRate = new Map<number, { taxable: number; gst: number; cgst: number; sgst: number; igst: number }>();

  for (const line of lines) {
    const qtyValue = Number(line.quantity) || 0;
    if (!(qtyValue > 0)) {
      errors.push(`Line "${line.name || line.sku || "item"}" has no quantity.`);
      continue;
    }
    // Use the saved order-line tax snapshot (source of truth). Fall back to
    // recomputing from unitPrice/gstRate for legacy lines written before this
    // snapshot existed.
    const lineAmount =
      Number(line.lineTotal) ||
      invoiceLineAmount({
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discountPct: line.discountPct,
      });
    if (!(lineAmount > 0)) {
      errors.push(`Line "${line.name || line.sku || "item"}" has no amount.`);
      continue;
    }
    const rateValue = Number(line.gstRate) || 0;
    // Use the saved order-line tax snapshot (source of truth). Fall back to
    // recomputing from lineAmount for legacy lines written before the snapshot
    // existed (e.g. test fixtures and older stored invoices).
    let taxableValue = line.taxableValue != null ? round2(line.taxableValue) : null;
    let gstAmount = line.gstAmount != null ? round2(line.gstAmount) : null;
    if (taxableValue === null || gstAmount === null) {
      const split = ctx.splitLine(lineAmount, rateValue, "inclusive");
      if (taxableValue === null) taxableValue = split.taxableValue;
      if (gstAmount === null) gstAmount = split.gstAmount;
    }
    const cgst =
      line.cgstAmount != null
        ? round2(line.cgstAmount)
        : intra
          ? round2(gstAmount / 2)
          : 0;
    const sgst =
      line.sgstAmount != null
        ? round2(line.sgstAmount)
        : intra
          ? round2(gstAmount - cgst)
          : 0;
    const igst =
      line.igstAmount != null
        ? round2(line.igstAmount)
        : intra
          ? 0
          : gstAmount;

    // Validate: inclusive line total must equal taxable value + GST.
    const inclusiveCheck = round2(taxableValue + gstAmount);
    if (Math.abs(inclusiveCheck - round2(lineAmount)) > 0.01) {
      errors.push(
        `Line "${line.name || line.sku || "item"}" tax breakdown does not reconcile: taxable ${taxableValue.toFixed(2)} + GST ${gstAmount.toFixed(2)} = ${inclusiveCheck.toFixed(2)} vs inclusive total ${round2(lineAmount).toFixed(2)}.`,
      );
    }

    taxableTotal = round2(taxableTotal + taxableValue);
    gstTotal = round2(gstTotal + gstAmount);
    const bucket = byRate.get(rateValue) || { taxable: 0, gst: 0, cgst: 0, sgst: 0, igst: 0 };
    bucket.taxable = round2(bucket.taxable + taxableValue);
    bucket.gst = round2(bucket.gst + gstAmount);
    bucket.cgst = round2(bucket.cgst + cgst);
    bucket.sgst = round2(bucket.sgst + sgst);
    bucket.igst = round2(bucket.igst + igst);
    byRate.set(rateValue, bucket);

    const product = ctx.productsById.get(line.productId);
    // Tally item is keyed by SKU + GST rate so the same physical product sold
    // at two different GST rates exports as two separate items (e.g.
    // "Jacket - 5%" and "Jacket - 18%") and is not re-slabbed by the master.
    const sku = String(
      line.sku || product?.sku || product?.name || line.name || "Item",
    ).replace(/\s+/g, " ").trim();
    const stockItem = `${sku} - ${rateValue}%`;
    if (!product) {
      errors.push(`Referenced master missing — stock item "${sku}".`);
    } else if (!sku || sku === "Item") {
      errors.push("SKU name is missing.");
    }
    if (rateValue > 0 && !(product?.hsnCode || line.hsnCode)) {
      errors.push(`HSN code is missing for stock item "${stockItem}".`);
    }
    if (!line.unit && !product?.unitOfMeasure) {
      errors.push(`Unit of measure is missing for stock item "${stockItem}".`);
    }
    const unit = ctx.unitFor(line.unit || product?.unitOfMeasure, config.defaultUnit);

    // Rate details for intra-state: CGST (half) + SGST/UTGST (half); for inter-state: IGST (full)
    const rateDetails = intra
      ? [
          { head: "CGST", rate: rateValue / 2 },
          { head: ut ? "SGST/UTGST" : "SGST/UTGST", rate: rateValue / 2 },
        ]
      : [{ head: "IGST", rate: rateValue }];

    const exUnit = round2(taxableValue / qtyValue);
    const inclUnit = round2(lineAmount / qtyValue);

    b.addInventory({
      stockItem,
      hsn: line.hsnCode || product?.hsnCode || null,
      hsnDescription: line.description || product?.description || stockItem,
      amount: taxableValue,
      quantity: qtyValue,
      unit,
      rateValue: exUnit,
      inclRateValue: inclUnit,
      positive: false,
      godown: config.godownName,
      batch: config.batchName || "Primary Batch",
      accountingLedger: config.mappings.salesLedger,
      rateDetails,
      taxable: rateValue > 0,
    });
  }

  grandTotal = round2(taxableTotal + gstTotal + freight);
  if (Math.abs(round2(taxableTotal + gstTotal + freight) - grandTotal) > 0.05) {
    errors.push(
      `Invoice totals do not reconcile: lines net+GST+freight ${round2(taxableTotal + gstTotal + freight).toFixed(
        2,
      )} vs grand total ${grandTotal.toFixed(2)}.`,
    );
  }

  // Customer ledger entry (negative grandTotal)
  b.add({
    ledger: party || "UNKNOWN",
    amount: -grandTotal,
    positive: true,
    isParty: true,
    isLastDeemedPositive: true,
    bill: { name: inv.invoiceNumber, amount: -grandTotal, type: "New Ref" },
  });

  // GST output entries — use grouped per-rate values (taxable × rate), matching
  // the unified calculation (computeInvoiceCalculation) and the Tally XML
  // from buildTallyXml.
  let groupedGstTotal = 0;
  for (const [rateValue, bucket] of byRate) {
    if (bucket.gst <= 0) continue;
    // Compute grouped CGST/SGST/IGST from the bucket's total taxable value.
    // For intra-state: CGST = SGST = taxable × (rate/2) / 100
    // For inter-state: IGST = taxable × rate / 100
    const groupedCgst = intra ? round2(bucket.taxable * rateValue / 200) : 0;
    const groupedSgst = intra ? round2(bucket.taxable * rateValue / 200) : 0;
    const groupedIgst = intra ? 0 : round2(bucket.taxable * rateValue / 100);
    const heads = ctx.gstHeadNames(config, intra, ut, "output", rateValue);
    const componentAmounts = intra ? [groupedCgst, groupedSgst] : [groupedIgst];
    for (const [index, head] of heads.entries()) {
      const headAmount = componentAmounts[index] ?? 0;
      groupedGstTotal = round2(groupedGstTotal + headAmount);
      if (!head.ledger) {
        errors.push(`No ${head.head} output ledger is configured.`);
        continue;
      }
      b.add({
        ledger: head.ledger,
        amount: headAmount,
        positive: false,
        vatExpAmount: true,
        extra:
          list("RATEOFINVOICETAX", tag("RATEOFINVOICETAX", num(head.rate ?? rateValue, 2).replace(/\.00$/, ""))) +
          tag("ROUNDTYPE", "Normal Rounding") +
          tag("ROUNDLIMIT", "1"),
      });
    }
  }

  // Separate Round Off ledger entry for the difference between
  // per-line GST sum and grouped per-rate GST sum (e.g. ₹0.01 / ₹0.02).
  const roundingAdjustment = round2(gstTotal - groupedGstTotal);
  if (Math.abs(roundingAdjustment) >= 0.005) {
    b.add({
      ledger: "Round Off",
      amount: roundingAdjustment,
      positive: roundingAdjustment < 0,
    });
  }

  // Freight entry if applicable
  if (freight > 0) {
    if (!config.mappings.freightLedger) {
      errors.push("Invoice has freight but no freight ledger is configured.");
    } else {
      b.add({ ledger: config.mappings.freightLedger, amount: freight, positive: false });
    }
  }

  const body = b.finish(config.mappings.roundOffLedger, `Invoice ${inv.invoiceNumber}`, { errors, warnings });
  const buyerAddress =
    inv.billingAddress ||
    debtor?.billingAddress ||
    debtor?.billingAddresses?.[0]?.address ||
    "";
  const consigneeAddress =
    inv.consigneeAddress ||
    inv.deliveryAddress ||
    debtorShippingAddress?.address ||
    debtor?.shippingAddress ||
    buyerAddress;
  const consigneeState =
    inv.consigneeState ||
    ctx.stateNameFromCode(inv.consigneeStateCode) ||
    debtorShippingAddress?.state ||
    buyerState ||
    partyState;
  const consigneePlace =
    inv.consigneePlace ||
    inv.consigneeCity ||
    debtorShippingAddress?.city ||
    inv.deliveryCity ||
    debtor?.city ||
    "";
  const country = debtor?.country || "India";
  const buyerPostalCode =
    inv.buyerPostalCode ||
    debtor?.postalCode ||
    debtor?.pincode ||
    debtor?.billingAddresses?.[0]?.postalCode ||
    extractPincode(
      buyerAddress,
      debtor?.billingAddress,
      debtor?.address,
      debtor?.billingAddresses?.[0]?.address
    ) ||
    "";
  const buyerRegistrationType =
    buyerGstin && isValidGstin(buyerGstin)
      ? debtor?.gstRegistrationType || "Regular"
      : "Unregistered";
  const buyerAddressLines = String(buyerAddress || "")
    .split(/\r?\n/)
    .map((line: string) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const consigneePostalCode =
    inv.consigneePostalCode ||
    debtorShippingAddress?.postalCode ||
    extractPincode(consigneeAddress) ||
    buyerPostalCode;
  const consigneeGstin = String(inv.consigneeGstin || buyerGstin).trim().toUpperCase();
  if (consigneeGstin && !isValidGstin(consigneeGstin)) {
    errors.push("Consignee GSTIN must be a valid 15-character GSTIN or blank for an unregistered consignee.");
  }
  if (!buyerAddress) errors.push("Customer billing address is required for the sales voucher.");
  if (!buyerPostalCode) errors.push("Customer PIN code is required for the sales voucher.");
  if (!consigneeState) errors.push("Consignee state is required for the sales voucher.");
  if (!consigneeAddress) errors.push("Consignee address is required for the sales voucher.");
  if (!consigneePostalCode) errors.push("Consignee PIN code is required for the sales voucher.");
  if (
    partyState &&
    consigneeState &&
    ctx.normState(partyState) !== ctx.normState(consigneeState)
  ) {
    errors.push(`Place of supply ${partyState} conflicts with consignee state ${consigneeState}.`);
  }

  const parts = [
    tag("DATE", tallyDate(inv.issueDate)),
    tag("VCHSTATUSDATE", tallyDate(inv.issueDate)),
    tag("VOUCHERTYPENAME", "SALES INVOICE"),
    tag("VOUCHERNUMBER", inv.invoiceNumber),
    tag("PERSISTEDVIEW", "Invoice Voucher View"),
    tag("VCHENTRYMODE", "Item Invoice"),
    tag("ISINVOICE", "Yes"),
    tag("VCHGSTSTATUSISAPPLICABLE", "Yes"),
    tag(
      "VCHGSTSTATUSISINCLUDED",
      lineMode === "inclusive" ? "Yes" : "No",
    ),
    tag(
      "VCHGSTSTATUSISUNCERTAIN",
      lineMode === "inclusive" ? "No" : "Yes",
    ),
    config.gstin ? tag("CMPGSTIN", config.gstin) : "",
    config.gstRegistrationType
      ? tag("CMPGSTREGISTRATIONTYPE", config.gstRegistrationType)
      : "",
    tag("DISPATCHFROMNAME", config.dispatchFromName),
    list("DISPATCHFROMADDRESS", tag("DISPATCHFROMADDRESS", config.dispatchFromAddress)),
    tag("DISPATCHFROMSTATENAME", config.homeState),
    tag("DISPATCHFROMPLACE", config.dispatchFromPlace),
    tag("DISPATCHFROMPINCODE", config.dispatchFromPincode),
    tag("REFERENCE", inv.invoiceNumber),
    tag("NARRATION", `WhizUnik Ref: ${inv.invoiceNumber}${inv.goodsSalesOrderNumber ? ` | SO: ${inv.goodsSalesOrderNumber}` : ""}`),
    tag("PARTYLEDGERNAME", party || "UNKNOWN"),
    tag("PARTYNAME", party || "UNKNOWN"),
    tag("BASICBUYERNAME", party || "UNKNOWN"),
    buyerGstin && isValidGstin(buyerGstin) ? tag("PARTYGSTIN", buyerGstin) : "",
    tag("GSTREGISTRATIONTYPE", buyerRegistrationType),
    partyState ? tag("PLACEOFSUPPLY", partyState) : "",
    buyerState ? tag("STATENAME", buyerState) : "",
    tag("COUNTRYOFRESIDENCE", country),
    buyerAddressLines.length
      ? `<ADDRESS.LIST TYPE="String">${buyerAddressLines
          .map((line) => tag("ADDRESS", line))
          .join("")}</ADDRESS.LIST>`
      : "",
    tag("BASICBASEPARTYNAME", party || "UNKNOWN"),
    buyerState ? tag("BASICBUYERSTATENAME", buyerState) : "",
    tag("BASICBUYERCOUNTRYNAME", country),
    buyerPostalCode ? tag("BASICBUYERPINCODE", buyerPostalCode) : "",
    buyerPostalCode ? tag("PARTYPINCODE", buyerPostalCode) : "",
    buyerAddressLines.length
      ? `<BASICBUYERADDRESS.LIST TYPE="String">${buyerAddressLines
          .map((line) => tag("BASICBUYERADDRESS", line))
          .join("")}</BASICBUYERADDRESS.LIST>`
      : "",
    tag("CONSIGNEEMAILINGNAME", inv.consigneeName || party || "UNKNOWN"),
    consigneePlace ? tag("CONSIGNEEPLACE", consigneePlace) : "",
    consigneeState ? tag("CONSIGNEESTATENAME", consigneeState) : "",
    tag("CONSIGNEECOUNTRYNAME", country),
    consigneeGstin && isValidGstin(consigneeGstin) ? tag("CONSIGNEEGSTIN", consigneeGstin) : "",
    consigneePostalCode ? tag("CONSIGNEEPINCODE", consigneePostalCode) : "",
    consigneeAddress
      ? list("CONSIGNEEADDRESS", tag("CONSIGNEEADDRESS", consigneeAddress))
      : "",
    body,
  ];

  const xml = `<VOUCHER VCHTYPE="SALES INVOICE" ACTION="Create" OBJVIEW="Invoice Voucher View">${parts.join("")}</VOUCHER>`;

  return {
    xml,
    errors,
    warnings,
    party,
    grandTotal,
    taxableTotal,
    gstTotal,
  };
}


/**
 * GST-inclusive pricing.
 *
 * Catalogue prices (118 @ 18%) are the amount the buyer pays, so 118 is billed
 * as-is and splits into 100 taxable value + 18 GST. Documents must total the
 * prices as entered — never price × (1 + GST%).
 */
import { describe, it, expect } from "vitest";
import { exGstPrice, inclusiveTotals, splitGstInclusive } from "../../lib/gst.js";
import * as Invoice from "../../models/invoice.js";
import * as PurchaseInvoice from "../../models/purchase-invoice.js";
import * as GoodsSO from "../../models/goods-sales-order.js";
import * as GoodsPO from "../../models/goods-purchase-order.js";
import * as Proforma from "../../models/purchase-order.js";
import { computeReturnTotals, normalizeReturnLines } from "../../lib/purchase-returns.js";
import { buildInvoiceTallyPdf, invoiceToTallyData } from "../../lib/document-pdf.js";

const invoiceLine = (over: Record<string, any> = {}) =>
  ({
    productId: "p1",
    sku: "SKU-1",
    name: "Tee",
    unit: "pc",
    quantity: 1,
    unitPrice: 118,
    discountPct: null,
    gstRate: 18,
    hsnCode: "61091000",
    rateInclTax: null,
    lineTotal: 0,
    ...over,
  }) as any;

const soLine = (over: Record<string, any> = {}) =>
  ({
    productId: "p1",
    sku: "SKU-1",
    name: "Tee",
    unit: "pc",
    orderedQty: 1,
    unitPrice: 118,
    discountPct: null,
    gstRate: 18,
    dispatchedQty: 0,
    lineTotal: 0,
    notes: null,
    ...over,
  }) as any;

describe("splitGstInclusive", () => {
  it("splits 118 at 18% into 100 + 18", () => {
    expect(splitGstInclusive(118, 18)).toEqual({ taxableValue: 100, gstAmount: 18, total: 118 });
  });

  it("returns the amount as taxable when there is no GST", () => {
    expect(splitGstInclusive(118, 0)).toEqual({ taxableValue: 118, gstAmount: 0, total: 118 });
    expect(splitGstInclusive(118, null)).toEqual({ taxableValue: 118, gstAmount: 0, total: 118 });
  });

  it("gives a per-piece ex-GST value", () => {
    expect(exGstPrice(118, 18)).toBe(100);
    expect(exGstPrice(118, 12)).toBe(105.36);
    expect(exGstPrice(1000, 5)).toBe(952.38);
  });

  it("treats negative and out-of-range rates as no GST / 100%", () => {
    expect(exGstPrice(118, -18)).toBe(118);
    expect(exGstPrice(118, 100)).toBe(59);
  });
});

describe("inclusiveTotals", () => {
  it("totals the amounts as entered and reports the GST inside them", () => {
    const totals = inclusiveTotals(
      [
        { amount: 118, gstRate: 18 },
        { amount: 236, gstRate: 18 },
      ],
      0,
    );
    expect(totals.subtotal).toBe(300);
    expect(totals.gstTotal).toBe(54);
    expect(totals.grandTotal).toBe(354);
    // The parts always re-add to the amount as entered.
    expect(totals.subtotal + totals.gstTotal + totals.freight).toBe(totals.grandTotal);
  });

  it("adds freight on top without touching the GST split", () => {
    const totals = inclusiveTotals([{ amount: 118, gstRate: 18 }], 50);
    expect(totals.subtotal).toBe(100);
    expect(totals.gstTotal).toBe(18);
    expect(totals.freight).toBe(50);
    expect(totals.grandTotal).toBe(168);
  });

  it("mixes rates per line", () => {
    const totals = inclusiveTotals(
      [
        { amount: 118, gstRate: 18 },
        { amount: 112, gstRate: 12 },
        { amount: 105, gstRate: 5 },
      ],
      0,
    );
    expect(totals.subtotal).toBe(300);
    expect(totals.gstTotal).toBe(35);
    expect(totals.grandTotal).toBe(335);
  });
});

describe("sales invoice totals", () => {
  it("bills 2 × 118 at 18% as 236, not 278.48", () => {
    const totals = Invoice.computeTotals([invoiceLine({ quantity: 2 })], 0);
    expect(totals.grandTotal).toBe(236);
    expect(totals.subtotalGoods).toBe(200);
    expect(totals.gstTotal).toBe(36);
  });

  it("splits GST on the discounted amount", () => {
    const totals = Invoice.computeTotals([invoiceLine({ quantity: 2, discountPct: 10 })], 0);
    expect(totals.grandTotal).toBe(212.4);
    expect(totals.subtotalGoods).toBe(180);
    expect(totals.gstTotal).toBe(32.4);
    expect(totals.totalDiscount).toBe(23.6);
  });

  it("treats the unit price as the tax-inclusive rate", () => {
    const totals = Invoice.computeTotals([invoiceLine({ quantity: 1 })], 0);
    expect(totals.grandTotal).toBe(118);
  });

  it("prints inclusive invoice rates with the matching taxable and GST split", () => {
    const data = invoiceToTallyData(
      {
        invoiceNumber: "ADV-26/27-SI-013",
        buyerStateCode: "07",
        subtotalGoods: 68547.93,
        gstTotal: 10422.07,
        freight: 0,
        grandTotal: 78970,
        lines: [
          { ...invoiceLine({ quantity: 10, unitPrice: 649, gstRate: 5, hsnCode: "73239390", lineTotal: 6490 }) },
          { ...invoiceLine({ quantity: 10, unitPrice: 899, gstRate: 5, hsnCode: "61099090", lineTotal: 8990 }) },
          { ...invoiceLine({ quantity: 10, unitPrice: 2450, gstRate: 18, hsnCode: "42029200", lineTotal: 24500 }) },
          { ...invoiceLine({ quantity: 10, unitPrice: 3899, gstRate: 18, hsnCode: "62014090", lineTotal: 38990 }) },
        ],
      },
      { seller: { stateCode: "09" } },
    );

    expect(data.lines.map(({ rateInclTax, rate, amount }) => [rateInclTax, rate, amount])).toEqual([
      [649, 618.1, 6180.95],
      [899, 856.19, 8561.9],
      [2450, 2076.27, 20762.71],
      [3899, 3304.24, 33042.37],
    ]);
    expect(data.subtotal).toBe(68547.93);
    expect(data.taxRows.map(({ label, amount }) => [label, amount])).toEqual([
      ["IGST OUTPUT TAX @5%", 737.14],
      ["IGST OUTPUT TAX @18%", 9684.91],
    ]);
    expect(data.hsnRows.map(({ taxable, amount }) => [taxable, amount])).toEqual([
      [6180.95, 309.05],
      [8561.9, 428.1],
      [20762.71, 3737.29],
      [33042.37, 5947.63],
    ]);
    expect(data.roundOff).toBe(0.02);
    expect(data.grandTotal).toBe(78970);
  });

  it("recalculates every invoice total from current GST-inclusive lines", () => {
    const data = invoiceToTallyData({
      invoiceNumber: "LEGACY-001",
      subtotal: 100,
      taxAmount: 18,
      grandTotal: 118,
      buyerState: "Delhi",
      buyerStateCode: "07",
      lines: [{ name: "Changed item", quantity: 2, unitPrice: 118, gstRate: 18, lineTotal: 1 }],
    }, { seller: { stateCode: "07" } });

    expect(data.lines[0]).toMatchObject({ rate: 100, rateInclTax: 118, amount: 200 });
    expect(data.subtotal).toBe(200);
    expect(data.taxRows.reduce((total, row) => total + row.amount, 0)).toBe(36);
    expect(data.roundOff).toBe(0);
    expect(data.grandTotal).toBe(236);
    expect(data.amountWords).toContain("Two Hundred Thirty-Six");
    expect(data.taxType).toBe("intra_state");
    expect(data.hsnRows[0]).toMatchObject({ cgstAmount: 18, sgstAmount: 18, igstAmount: 0 });
  });

  it("runs the PDF consistency check for the rendered tax summary and grand total", async () => {
    const data = invoiceToTallyData(
      {
        invoiceNumber: "CHECK-001",
        buyerState: "Delhi",
        buyerStateCode: "07",
        consigneeState: "Delhi",
        consigneeStateCode: "07",
        placeOfSupply: "Delhi",
        lines: [invoiceLine()],
      },
      {
        seller: {
          name: "Adventra Legal Name",
          address: "12 Industrial Area",
          gstin: "07AAACW0000A1Z5",
          stateName: "Delhi",
          stateCode: "07",
        },
      },
    );

    const pdf = await buildInvoiceTallyPdf(data);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(data.taxType).toBe("intra_state");
    expect(data.taxRows.every((row) => !row.label.startsWith("IGST"))).toBe(true);
  });

  it("ADV-26/27-SI-013: Delhi supplier to Delhi buyer — CGST + SGST intra-state", async () => {
    const data = invoiceToTallyData(
      {
        invoiceNumber: "ADV-26/27-SI-013",
        buyerStateCode: "07",
        sellerGstin: "07AABCB2115P1ZR",
        subtotalGoods: 68547.93,
        gstTotal: 10422.07,
        freight: 0,
        grandTotal: 78970,
        lines: [
          {
            name: "Product 1",
            hsnCode: "73239390",
            quantity: 10,
            unit: "pc",
            unitPrice: 649,
            gstRate: 5,
            lineTotal: 6490,
          },
          {
            name: "Product 2",
            hsnCode: "61099090",
            quantity: 10,
            unit: "pc",
            unitPrice: 899,
            gstRate: 5,
            lineTotal: 8990,
          },
          {
            name: "Product 3",
            hsnCode: "42029200",
            quantity: 10,
            unit: "pc",
            unitPrice: 2450,
            gstRate: 18,
            lineTotal: 24500,
          },
          {
            name: "Product 4",
            hsnCode: "62014090",
            quantity: 10,
            unit: "pc",
            unitPrice: 3899,
            gstRate: 18,
            lineTotal: 38990,
          },
        ],
        consigneeState: "Delhi",
        consigneeStateCode: "07",
        placeOfSupply: "Delhi",
      },
      {
        seller: {
          name: "Adventra Legal Name",
          address: "12 Industrial Area, Delhi",
          gstin: "07AABCB2115P1ZR",
          stateName: "Delhi",
          stateCode: "07",
        },
        sellerTaxState: "07",
        debtor: {
          shippingAddresses: [{ state: "Delhi" }],
        },
      },
    );

    expect(data.taxType).toBe("intra_state");
    expect(data.seller.gstin).toBe("07AABCB2115P1ZR");
    expect(data.number).toBe("ADV-26/27-SI-013");
    expect(data.subtotal).toBe(68547.93);
    expect(data.gstTotal).toBe(10422.07);
    expect(data.grandTotal).toBe(78970);
    expect(data.taxRows.map(({ label, amount }) => [label, amount])).toEqual([
      ["CGST OUTPUT TAX @2.5%", 368.57],
      ["SGST OUTPUT TAX @2.5%", 368.57],
      ["CGST OUTPUT TAX @9%", 4842.46],
      ["SGST OUTPUT TAX @9%", 4842.46],
    ]);
    expect(data.roundOff).toBe(0.01);
    expect(data.hsnTotalTaxable).toBe(68547.93);
    expect(data.hsnTotalTax).toBe(10422.07);
    const pdf = await buildInvoiceTallyPdf(data);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  });
  it("chooses CGST/SGST or IGST from the customer ship-to state", () => {
    const invoice = {
      invoiceNumber: "STATE-001",
      buyerState: "Delhi",
      buyerStateCode: "07",
      subtotalGoods: 100,
      gstTotal: 18,
      grandTotal: 118,
      lines: [invoiceLine({ quantity: 1, lineTotal: 118 })],
    };
    const seller = { stateName: "Delhi", stateCode: "07" };

    const local = invoiceToTallyData(invoice, {
      seller,
      sellerTaxState: "Delhi",
      debtor: { shippingAddresses: [{ state: "Delhi" }] },
    });
    expect(local.taxRows.map(({ label, amount }) => [label, amount])).toEqual([
      ["CGST OUTPUT TAX @9%", 9],
      ["SGST OUTPUT TAX @9%", 9],
    ]);

    const interstate = invoiceToTallyData(invoice, {
      seller,
      sellerTaxState: "Delhi",
      debtor: { shippingAddresses: [{ state: "Uttar Pradesh" }] },
    });
    expect(interstate.taxRows.map(({ label, amount }) => [label, amount])).toEqual([
      ["IGST OUTPUT TAX @18%", 18],
    ]);
    expect(interstate.consignee).toMatchObject({ state: "Uttar Pradesh", stateCode: "09" });
  });
});

describe("sales order totals", () => {
  it("bills the catalogue price as entered", () => {
    const totals = GoodsSO.computeTotals([soLine({ orderedQty: 3 })], 0);
    expect(totals.grandTotal).toBe(354);
    expect(totals.subtotal).toBe(300);
    expect(totals.gstTotal).toBe(54);
    expect(totals.totalQty).toBe(3);
  });

  it("applies the line discount before splitting GST", () => {
    const totals = GoodsSO.computeTotals([soLine({ orderedQty: 2, discountPct: 50 })], 0);
    expect(totals.grandTotal).toBe(118);
    expect(totals.subtotal).toBe(100);
    expect(totals.gstTotal).toBe(18);
    expect(totals.totalDiscount).toBe(118);
  });
});

describe("purchase side totals", () => {
  it("goods PO adds freight without adding GST again", () => {
    const totals = GoodsPO.computeTotals(
      [
        {
          productId: "p1",
          sku: "SKU-1",
          name: "Tee",
          unit: "pc",
          orderedQty: 2,
          unitPrice: 118,
          discountPct: null,
          gstRate: 18,
          receivedQty: 0,
          lineTotal: 0,
        } as any,
      ],
      40,
    );
    expect(totals.subtotal).toBe(200);
    expect(totals.gstTotal).toBe(36);
    expect(totals.grandTotal).toBe(276);
  });

  it("purchase invoice totals the billed amount as entered", () => {
    const totals = PurchaseInvoice.computeTotals(
      [
        {
          productId: "p1",
          sku: "SKU-1",
          name: "Tee",
          unit: "pc",
          orderedQty: 2,
          grnReceivedQty: 2,
          invoiceQty: 2,
          unitPrice: 118,
          poUnitPrice: 118,
          gstRate: 18,
          lineTotal: 0,
        } as any,
      ],
      0,
    );
    expect(totals.grandTotal).toBe(236);
    expect(totals.subtotal).toBe(200);
    expect(totals.gstTotal).toBe(36);
  });

  it("proforma totals the quoted amount as entered", () => {
    const totals = Proforma.computeProformaTotals(
      [
        {
          productId: "p1",
          sku: "SKU-1",
          name: "Tee",
          hsnCode: null,
          unit: "pc",
          quantity: 2,
          unitPrice: 118,
          gstRate: 18,
          lineTotal: 0,
        } as any,
      ],
      0,
    );
    expect(totals.grandTotal).toBe(236);
    expect(totals.subtotal).toBe(200);
    expect(totals.gstTotal).toBe(36);
  });
});

describe("purchase return totals", () => {
  it("credits the returned amount as entered, splitting its GST", () => {
    const lines = normalizeReturnLines(
      [
        {
          productId: "p1",
          sku: "SKU-1",
          name: "Tee",
          unit: "pc",
          invoiceQty: 10,
          unitPrice: 118,
          gstRate: 18,
        },
      ],
      [{ productId: "p1", returnQty: 2 }],
    );
    expect(lines[0].unitPriceExGst).toBe(100);
    const totals = computeReturnTotals(lines);
    expect(totals.subtotal).toBe(200);
    expect(totals.gstTotal).toBe(36);
    expect(totals.totalAmount).toBe(236);
  });
});

/** Printed documents: totals match their lines, and no stray pages or symbols. */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  buildInvoiceTallyPdf, buildPurchaseInvoicePdf, goodsPOToPdfData, invoiceToTallyData, purchaseInvoiceToPdfData,
} from "../../lib/document-pdf.js";

const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page\b(?!s)/g) ?? []).length;
/** Text drawn by the PDF, decoded from its compressed streams. */
const drawn = (pdf: Buffer) => {
  let out = "";
  const raw = pdf.toString("latin1");
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      const ops = inflateSync(Buffer.from(m[1], "latin1")).toString("latin1");
      out += [...ops.matchAll(/<([0-9a-f]+)>/gi)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join("");
    } catch { /* not a text stream */ }
  }
  return out;
};

const seller = { name: "Seller", address: "Delhi", gstin: "07AAACW0000A1Z5", stateName: "Delhi", stateCode: "07", email: "" };
const invoice = (count: number, state = "Delhi", stateCode = "07") => ({
  invoiceNumber: "ADV-26/27-SI-001", issueDate: "2026-12-23", buyerState: state, buyerStateCode: stateCode,
  consigneeState: state, consigneeStateCode: stateCode, placeOfSupply: state, freight: 0,
  lines: Array.from({ length: count }, (_, i) => ({
    productId: `p${i}`, name: `Item ${i + 1}`, quantity: 1, unitPrice: 2450, gstRate: 18, hsnCode: "4202", unit: "PCS",
  })),
});

describe("sales invoice PDF", () => {
  it("prints a short invoice on one page, numbered 1 of 1, without a stray rupee glyph", async () => {
    for (const inv of [invoice(1), invoice(3, "Maharashtra", "27")]) {
      const pdf = await buildInvoiceTallyPdf(invoiceToTallyData(inv, { seller }));
      expect(pages(pdf)).toBe(1);
      expect(drawn(pdf)).toContain("1 of 1");
      expect(drawn(pdf)).toContain("Rs. ");
    }
  });

  it("numbers every page of a long invoice", async () => {
    const pdf = await buildInvoiceTallyPdf(invoiceToTallyData(invoice(45), { seller }));
    expect(pages(pdf)).toBe(2);
    expect(drawn(pdf)).toContain("1 of 2");
    expect(drawn(pdf)).toContain("2 of 2");
  });
});

it("prints a purchase invoice on one page", async () => {
  const pdf = await buildPurchaseInvoicePdf(purchaseInvoiceToPdfData({
    invoiceNumber: "PI-1", issueDate: "2026-12-23", amount: 118, grandTotal: 118,
    lines: [{ name: "Tee", invoiceQty: 1, unitPrice: 118, gstRate: 18 }],
  } as any, "Adventra"));
  expect(pages(pdf)).toBe(1);
});

describe("purchase order PDF lines", () => {
  const po = (grandTotal: number, freight = 0) => ({
    poNumber: "ADV-26/27-PO-001", grandTotal, freight,
    lines: [{ name: "Tee", sku: "T", orderedQty: 5, unitPrice: 118, gstRate: 18, lineTotal: 590 }],
  });

  it("does not add GST again to GST-inclusive prices", () => {
    for (const data of [goodsPOToPdfData(po(590)), goodsPOToPdfData(po(690, 100))]) {
      expect(data.lines[0]).toMatchObject({ unitPrice: 100, ppInclGst: 118, amount: 590 });
    }
  });

  it("keeps older orders whose total has GST on top", () => {
    const data = goodsPOToPdfData(po(696.2));
    expect(data.lines[0]).toMatchObject({ unitPrice: 118, ppInclGst: 139.24, amount: 696.2 });
  });
});

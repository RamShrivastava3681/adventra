import { describe, expect, it } from "vitest";
import { validateInvoiceCompliance } from "../../lib/invoice-compliance.js";

const supplier = (stateName: string, stateCode: string, gstin: string) => ({
  name: "Adventra Legal Name",
  address: "12 Industrial Area",
  stateName,
  stateCode,
  gstin,
});

const invoice = (overrides: Record<string, any> = {}) => ({
  supplier: supplier("Delhi", "07", "07AAACW0000A1Z5"),
  buyer: { name: "Delhi", code: "07" },
  placeOfSupply: { name: "Delhi", code: "07" },
  lines: [{ quantity: 1, unitPrice: 118, discountPct: 0, gstRate: 18 }],
  freight: 0,
  ...overrides,
});

describe("invoice GST compliance calculation", () => {
  it("uses CGST and SGST for a same-state 18% invoice", () => {
    const result = validateInvoiceCompliance(invoice());

    expect(result.errors).toEqual([]);
    expect(result.taxType).toBe("intra_state");
    expect(result.lines[0]).toMatchObject({
      taxableValue: 100,
      cgstAmount: 9,
      sgstAmount: 9,
      igstAmount: 0,
    });
    expect(result.grandTotal).toBe(118);
  });

  it("uses IGST for interstate supply and splits a local 5% product evenly", () => {
    const interstate = validateInvoiceCompliance(
      invoice({
        buyer: { name: "Uttarakhand", code: "05" },
        placeOfSupply: { name: "Uttarakhand", code: "05" },
      }),
    );
    const uttarakhandToDelhi = validateInvoiceCompliance(
      invoice({
        supplier: supplier("Uttarakhand", "05", "05AAACW0000A1Z5"),
      }),
    );
    const localFivePercent = validateInvoiceCompliance(
      invoice({
        lines: [{ quantity: 1, unitPrice: 105, gstRate: 5 }],
      }),
    );

    expect(interstate.taxType).toBe("inter_state");
    expect(interstate.igstTotal).toBe(18);
    expect(interstate.errors).toEqual([]);
    expect(interstate.cgstTotal).toBe(0);
    expect(interstate.sgstTotal).toBe(0);
    expect(uttarakhandToDelhi.taxType).toBe("inter_state");
    expect(uttarakhandToDelhi.igstTotal).toBe(18);
    expect(uttarakhandToDelhi.errors).toEqual([]);
    expect(localFivePercent.lines[0]).toMatchObject({
      cgstAmount: 2.5,
      sgstAmount: 2.5,
      igstAmount: 0,
    });
  });

  it("recalculates the taxable and tax values from changed quantity, price, and discount", () => {
    const result = validateInvoiceCompliance(
      invoice({
        lines: [{ quantity: 2, unitPrice: 118, discountPct: 10, gstRate: 18 }],
      }),
    );

    expect(result.lines[0]).toMatchObject({
      amount: 212.4,
      taxableValue: 180,
      gstAmount: 32.4,
    });
    expect(result.subtotal + result.gstTotal).toBe(result.grandTotal);
  });

  it("blocks missing supplier identity, mismatched state, missing place of supply, and invalid IFSC", () => {
    const result = validateInvoiceCompliance(
      invoice({
        supplier: { ...supplier("Delhi", "07", "07AAACW0000A1Z5"), gstin: "" },
        buyer: { name: "Delhi", code: "05" },
        placeOfSupply: {},
        bank: { ifsc: "BAD" },
      }),
    );

    expect(result.errors).toEqual(
      expect.arrayContaining([
        "Supplier GSTIN is missing or invalid.",
        "Buyer state name Delhi conflicts with state code 05.",
        "Place of supply state name and code are required.",
        "Bank IFSC code is invalid.",
      ]),
    );
  });

  it("derives supplier state from GSTIN and blocks a conflicting typed state", () => {
    const result = validateInvoiceCompliance(
      invoice({
        supplier: supplier("Uttarakhand", "05", "07AAACW0000A1Z5"),
      }),
    );

    expect(result.supplierStateName).toBe("Delhi");
    expect(result.supplierStateCode).toBe("07");
    expect(result.errors).toContain("Supplier state code conflicts with the GSTIN state.");
    expect(result.errors).toContain("Supplier state name conflicts with the GSTIN state.");
  });

  it("blocks a declared tax type that conflicts with supplier state and place of supply", () => {
    const result = validateInvoiceCompliance(invoice({ taxType: "IGST" }));

    expect(result.errors).toContain(
      "Tax type conflicts with supplier state and place of supply.",
    );
  });
});

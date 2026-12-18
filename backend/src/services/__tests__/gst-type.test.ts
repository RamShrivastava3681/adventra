import { describe, expect, it } from "vitest";
import { determineGstType, gstRateComponents } from "../../lib/gst.js";

describe("determineGstType", () => {
  it("returns INTRA_STATE / CGST_SGST for Delhi supplier to Delhi buyer", () => {
    const result = determineGstType("07AAFCH9977F1Z2", "07");
    expect(result.type).toBe("INTRA_STATE");
    expect(result.tax).toBe("CGST_SGST");
    expect(result.supplierStateCode).toBe("07");
    expect(result.supplierStateName).toBe("Delhi");
  });

  it("returns INTER_STATE / IGST for Delhi supplier to Uttarakhand buyer", () => {
    const result = determineGstType("07AAFCH9977F1Z2", "05");
    expect(result.type).toBe("INTER_STATE");
    expect(result.tax).toBe("IGST");
    expect(result.supplierStateCode).toBe("07");
    expect(result.supplierStateName).toBe("Delhi");
  });

  it("returns INTER_STATE / IGST for Uttarakhand supplier to Delhi buyer", () => {
    const result = determineGstType("05AAACH1234B1Z5", "07");
    expect(result.type).toBe("INTER_STATE");
    expect(result.tax).toBe("IGST");
    expect(result.supplierStateCode).toBe("05");
    expect(result.supplierStateName).toBe("Uttarakhand");
  });

  it("preserves leading zeros in state codes", () => {
    const result = determineGstType("05AAACH1234B1Z5", "05");
    expect(result.supplierStateCode).toBe("05");
    expect(result.supplierStateName).toBe("Uttarakhand");
    expect(result.type).toBe("INTRA_STATE");
  });

  it("throws when GSTIN is missing", () => {
    expect(() => determineGstType("", "07")).toThrow(
      "Valid 15-character supplier GSTIN is required",
    );
  });

  it("throws when GSTIN is not 15 characters", () => {
    expect(() => determineGstType("07AAFCH9977F1Z", "07")).toThrow(
      "Valid 15-character supplier GSTIN is required",
    );
    expect(() => determineGstType("07AAFCH9977F1Z2X", "07")).toThrow(
      "Valid 15-character supplier GSTIN is required",
    );
  });

  it("throws when GSTIN state code is invalid", () => {
    expect(() => determineGstType("99AAFCH9977F1Z2", "07")).toThrow(
      "Invalid GSTIN state code",
    );
  });

  it("throws when place of supply code is missing", () => {
    expect(() => determineGstType("07AAFCH9977F1Z2", "")).toThrow(
      "Valid place-of-supply state code is required",
    );
  });

  it("throws when place of supply code is not 2 characters", () => {
    expect(() => determineGstType("07AAFCH9977F1Z2", "7")).toThrow(
      "Valid place-of-supply state code is required",
    );
    expect(() => determineGstType("07AAFCH9977F1Z2", "007")).toThrow(
      "Valid place-of-supply state code is required",
    );
  });

  it("throws when place of supply code is invalid", () => {
    expect(() => determineGstType("07AAFCH9977F1Z2", "99")).toThrow(
      "Invalid place-of-supply state code",
    );
  });
});

describe("gstRateComponents", () => {
  it("splits 18% intra-State into 9% CGST + 9% SGST", () => {
    const result = gstRateComponents(18, "CGST_SGST");
    expect(result.cgstRate).toBe(9);
    expect(result.sgstRate).toBe(9);
    expect(result.igstRate).toBe(0);
  });

  it("splits 5% intra-State into 2.5% CGST + 2.5% SGST", () => {
    const result = gstRateComponents(5, "CGST_SGST");
    expect(result.cgstRate).toBe(2.5);
    expect(result.sgstRate).toBe(2.5);
    expect(result.igstRate).toBe(0);
  });

  it("applies 18% as IGST for inter-State", () => {
    const result = gstRateComponents(18, "IGST");
    expect(result.cgstRate).toBe(0);
    expect(result.sgstRate).toBe(0);
    expect(result.igstRate).toBe(18);
  });

  it("applies 5% as IGST for inter-State", () => {
    const result = gstRateComponents(5, "IGST");
    expect(result.cgstRate).toBe(0);
    expect(result.sgstRate).toBe(0);
    expect(result.igstRate).toBe(5);
  });
});

import { config } from "../config.js";

export interface GstCustomerDetails {
  gstin: string;
  legalName: string | null;
  tradeName: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  stateCode: string | null;
  pincode: string | null;
  constitution: string | null;
  status: string | null;
  registrationType: string | null;
}

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export function validateGstin(gstin: string): boolean {
  return GSTIN_REGEX.test(gstin.trim().toUpperCase());
}

export async function fetchGstDetails(gstin: string): Promise<GstCustomerDetails> {
  const clean = gstin.trim().toUpperCase();
  if (!validateGstin(clean)) {
    throw new Error("Invalid GSTIN format");
  }

  if (!config.gst.isConfigured) {
    throw new Error("GST API is not configured");
  }

  const url = `${config.gst.baseUrl}/gstin/${clean}`;

  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${config.gst.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GST API error (${res.status}): ${body || res.statusText}`);
  }

  const data = (await res.json()) as any;

  return {
    gstin: clean,
    legalName: data.legal_name ?? data.legalName ?? data.name ?? null,
    tradeName: data.trade_name ?? data.tradeName ?? null,
    address: data.address ?? null,
    city: data.city ?? null,
    state: data.state ?? data.stateName ?? null,
    stateCode: data.state_code ?? data.stateCode ?? clean.slice(0, 2),
    pincode: data.pincode ?? data.pin ?? data.zip ?? null,
    constitution: data.constitution ?? data.constitutionType ?? null,
    status: data.status ?? data.gstinStatus ?? null,
    registrationType: data.registration_type ?? data.registrationType ?? null,
  };
}

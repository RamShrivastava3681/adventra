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

  const url = `${config.gst.baseUrl}/v1/gstin/${clean}`;

  const res = await fetch(url, {
    method: "GET",
    headers: {
      "x-api-key": config.gst.apiKey,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GST API error (${res.status}): ${body || res.statusText}`);
  }

  const payload = (await res.json()) as any;
  if (payload.success === false) {
    const msg = payload.message || payload.error || "GST lookup failed";
    throw new Error(String(msg));
  }

  const data = payload.data ?? payload;
  const addressDetails = data.address_details ?? data.addressDetails ?? {};

  return {
    gstin: data.gstin ?? clean,
    legalName: data.legal_name ?? data.legalName ?? null,
    tradeName: data.trade_name ?? data.tradeName ?? null,
    address: data.address ?? null,
    city: data.city ?? addressDetails.city ?? addressDetails.district ?? null,
    state: data.state ?? addressDetails.state ?? null,
    stateCode: data.state_code ?? data.stateCode ?? clean.slice(0, 2),
    pincode: data.pincode ?? addressDetails.pincode ?? null,
    constitution: data.business_constitution ?? data.constitution ?? null,
    status: data.status ?? null,
    registrationType: data.taxpayer_type ?? data.registration_type ?? null,
  };
}

export const STATE_CODES: Record<string, string> = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman and Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
};

/** Two-letter abbreviations marketplaces sometimes send instead of the state name. */
const STATE_ABBREVIATIONS: Record<string, string> = {
  JK: "01", HP: "02", PB: "03", CH: "04", UK: "05", UA: "05", HR: "06", DL: "07", RJ: "08", UP: "09", BR: "10", SK: "11", AR: "12",
  NL: "13", MN: "14", MZ: "15", TR: "16", ML: "17", AS: "18", WB: "19", JH: "20", OD: "21", OR: "21", CG: "22", CT: "22", MP: "23",
  GJ: "24", DN: "26", DD: "26", MH: "27", KA: "29", GA: "30", LD: "31", KL: "32", TN: "33", PY: "34", AN: "35", TS: "36", TG: "36",
  AP: "37", LA: "38",
};
const stateKey = (value: string) => value.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
const STATE_CODE_BY_NAME = new Map(Object.entries(STATE_CODES).map(([code, name]) => [stateKey(name), code]));

/** GST state code for a state name ("Maharashtra", "MAHARASHTRA", "Jammu & Kashmir") or abbreviation ("MH"); "" when unknown. */
export function stateCodeFromName(value: string | null | undefined): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  return STATE_CODE_BY_NAME.get(stateKey(text)) ?? STATE_ABBREVIATIONS[text.toUpperCase()] ?? "";
}

export function isValidGstin(value: unknown): boolean {
  const gstin = String(value ?? "")
    .replace(/[\u0000-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z][Z][0-9A-Z]$/.test(gstin);
}

export function stateNameFromGstin(value: unknown): string | null {
  const gstin = String(value ?? "").trim().toUpperCase();
  if (!isValidGstin(gstin)) return null;
  return STATE_CODES[gstin.slice(0, 2)] ?? null;
}

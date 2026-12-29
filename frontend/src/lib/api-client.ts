// ===========================================================================
// Frontend API Client — replaces all direct Supabase calls
// All data fetching goes through this module, which talks to the Express backend
// ===========================================================================

const API_URL = import.meta.env.VITE_API_URL || "/api";

function snakeToCamel(key: string): string {
  return key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}

function normalizeCashFlowResponse<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeCashFlowResponse(item)) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        snakeToCamel(key),
        normalizeCashFlowResponse(item),
      ]),
    ) as T;
  }
  return value;
}

// The backend snake_cases every response key; endpoints whose UI was written
// against the camelCase service shapes convert back with this.
const camelizeResponse = normalizeCashFlowResponse;

interface SalesOrderStockLine {
  productId: string;
  name: string;
  required: number;
  available: number;
  onHand: number;
  reservedByOthers: number;
  sufficient: boolean;
}

export interface MarketplacePickList {
  orderId: string;
  orderNumber: string;
  externalOrderId: string;
  warehouse: string;
  /** Marketplace of the order; DEMO orders can be any of Amazon, Flipkart, Myntra, AJIO, Shopify. */
  channel?: string | null;
  demo?: boolean;
  reservedAt: string;
  packedAt: string | null;
  packedBy: string | null;
  lines: { lineNo: number; name: string; sku: string | null; marketplaceSku: string; quantity: number; pickedBy: string | null; pickedAt: string | null }[];
  /** Amazon Easy Ship order: Amazon collects the parcel, so no courier dispatch is entered. */
  easyShip?: boolean;
  workflowStatus?: string | null;
  packageDetails?: { packages: number; weightGrams: number | null; lengthCm: number | null; widthCm: number | null; heightCm: number | null; completedBy: string } | null;
  discrepancy?: { recordedAt: string; recordedBy: string;
    lines: { lineNo: number; sku: string | null; expected: number; picked: number; damaged: number; note: string | null }[] } | null;
}

export type MarketplacePackingAction =
  | { action: "pick"; reservedAt: string; lineNo: number; quantity: number }
  | { action: "pack"; reservedAt: string };

/** Combined pick & pack: every reserved line confirmed once, plus the package details. */
export interface PickPackCompletion {
  reservedAt: string;
  lines: { lineNo: number; pickedQty: number; damagedQty: number; note?: string | null }[];
  package: { packages: number; weightGrams: number; lengthCm: number; widthCm: number; heightCm: number; note?: string | null };
}

export interface InvoicePayment {
  status: "unpaid" | "partially_paid" | "paid";
  received: number;
  outstanding: number;
  lastPaymentId: string | null;
  paidAt: string | null;
}

export interface EasyShipEvent { status: string; at: string; source: string; detail: string | null }

/** One Amazon order in the Easy Ship lifecycle (plan v1.3). */
export interface EasyShipOrder {
  id: string;
  soNumber: string;
  /** The marketplace order key: Amazon Order ID, or the Flipkart order id (with -1, -2 for a split order). */
  amazonOrderId: string | null;
  channel?: string | null;
  /** Flipkart shipment this order follows (Flipkart orders only). */
  flipkart?: { orderId: string; shipmentId: string; status: string; trackingId: string | null; courier: string | null;
    dispatchByDate: string | null;
    /** Label / Ready to Dispatch requested from WhizUnik, and Flipkart's error if it refused. */
    label?: { requestedAt: string; requestedBy: string; error: string | null } | null;
    readyToDispatch?: { requestedAt: string; requestedBy: string; error: string | null } | null } | null;
  orderDate: string;
  status: string;
  workflowStatus: string | null;
  nextRequiredAction: string | null;
  currentOwnerRole: string | null;
  grandTotal: number;
  totalQty: number;
  freight: number;
  charges: { promotionDiscount: number; shippingCharge: number; shippingDiscount: number; itemTax: number; shippingTax: number } | null;
  lines: { lineNo: number; sku: string | null; name: string; quantity: number }[];
  hold: string | null;
  dispatchHold: boolean;
  dispatchHoldReason: string | null;
  pickPack: MarketplacePickList["packageDetails"];
  discrepancy: MarketplacePickList["discrepancy"];
  packingSlip: { fileName: string; uploadedAt: string; uploadedBy: string; verification: "pending" | "verified" | "rejected";
    verifiedAt: string | null; verifiedBy: string | null; note: string | null } | null;
  invoice: { id: string; number: string; status: "generated" | "finalized" | "cancelled"; generatedAt: string; pdfKey: string | null;
    dueDate?: string | null; payment?: InvoicePayment | null } | null;
  invoiceError: string | null;
  easyShip: { status: string; scheduling: "pending" | "api" | "manual_required" | "manual"; apiError: string | null;
    slotStart: string | null; slotEnd: string | null; trackingId: string | null; carrier: string | null;
    scheduledAt: string | null; scheduledBy: string | null; pickupConfirmedAt: string | null; pickupConfirmedBy: string | null;
    amazonStatus: string | null; events: EasyShipEvent[] } | null;
  dispatch: { number: string; courier: string; awb: string } | null;
  cancellation: { reason: string; cancelledAt: string; recordedBy: string; stage: string; reversal: "not_required" | "pending" | "verified";
    reversalBy: string | null; reversalAt: string | null; creditNoteId: string | null } | null;
  cancelRequest: { reason: string | null; detectedAt: string } | null;
  /** Amazon's payment against the WhizUnik invoice, recorded in Bulk Payments under Amazon India. */
  payment: InvoicePayment | null;
  paid: boolean;
  stageHours: number;
  delayed: boolean;
  updatedAt: string;
}

export interface EasyShipOverview {
  totalOrders: number;
  openOrders: number;
  byStage: { stage: string; count: number }[];
  delayed: { id: string; soNumber: string; amazonOrderId: string | null; workflowStatus: string | null; stageHours: number;
    owner: string | null; nextRequiredAction: string | null }[];
  cancellations: number;
  cancelReversalsPending: number;
  cancelRequests: number;
  deliveryExceptions: number;
  awaitingPayment: number;
}

export interface MarketplaceInvoiceRow {
  id: string; invoiceNumber: string; issueDate: string; status: string; party: string; channel?: string; amazonOrderId: string;
  salesOrderId: string; soNumber: string; taxableValue: number; gstTotal: number; freight: number; grandTotal: number;
  verification: "pending" | "finalized" | "cancelled"; finalizedBy: string | null; finalizedAt: string | null;
  tally: "not_ready" | "ready" | "exported"; hasPdf: boolean;
  debtorId: string; dueDate: string; paymentTerms: string | null;
  paymentStatus: "unpaid" | "partially_paid" | "paid"; amountReceived: number; outstanding: number;
  paymentRefs: { paymentId: string; date: string; amount: number; reference: string | null }[];
}

/** Party ledger of a customer (Bulk Payments): invoices, receipts and credit notes with the running balance. */
export interface PartyLedger {
  debtorId: string;
  entries: { date: string; type: "invoice" | "payment" | "receipt" | "credit_note" | "refund"; reference: string; detail: string;
    debit: number; credit: number; balance: number; documentId: string; allocations?: { invoiceNumber: string; amount: number }[] }[];
  totals: { invoiced: number; received: number; creditNotes: number; refunds?: number; balance: number; outstandingOnInvoices: number;
    overdueInvoices: number; unappliedPayments: number };
  outstanding: { id: string; invoiceNumber: string; dueDate: string | null; status: string; outstanding: number }[];
}

export interface ReturnRequestLine {
  lineNo: number; sku: string | null; marketplaceSku: string; name: string; quantity: number;
  acceptedQty: number; damagedQty: number; rejectedQty: number; condition: string | null; note: string | null;
}

/** Form data of "Generate credit note" on the Returns tabs. */
export interface ReturnCreditPreview {
  channel: "Amazon" | "Flipkart"; orderId: string; soNumber: string | null; invoiceNumber: string | null;
  movesStock: boolean; blocked: string | null; warning: string | null;
  creditNotes: { id: string; noteNumber: string; amount: number; status: string }[];
  lines: { lineNo: number; sku: string; name: string; orderedQty: number; maxQty: number; unitPrice: number; gstRate: number | null }[];
}
export interface ReturnRef { channel: "Amazon" | "Flipkart"; orderId: string; orderItemId?: string }

export interface ReturnRequest {
  id: string; returnNumber: string; source: string; channel?: string; amazonReturnId: string | null; amazonOrderId: string; salesOrderId: string;
  soNumber: string; invoiceNumber: string | null; status: string; reason: string | null; trackingId: string | null; carrier: string | null;
  locationName: string; lines: ReturnRequestLine[]; receivedAt: string | null; receivedBy: string | null;
  inspectedAt: string | null; inspectedBy: string | null; creditNoteId: string | null; creditNoteNumber: string | null;
  creditNoteAmount: number | null; creditNoteSkipped: string | null; completedAt: string | null;
  history: { status: string; at: string; by: string; note: string | null }[]; createdAt: string;
}

export interface SharedInventory {
  products: { productId: string; sku: string | null; name: string; available: number; reserved: number; damaged: number; returned: number }[];
  channelQueue: { event: string; sku: string | null; quantity: number; availableDelta: number; sourceNumber: string | null;
    targetChannels: string[]; status: string; createdAt: string }[];
}

async function request<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(options.headers as Record<string, string>),
  };

  // Generate a trace ID for correlating frontend requests with backend logs.
  // Never sent to Amazon — only to our own backend for debugging.
  const traceId = `fe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  headers["x-amazon-debug-trace-id"] = traceId;

  // Auto-forward viewAsUserId from browser URL search params to API calls
  // This enables the reporting manager's view-as mode to work across all API requests
  let apiPath = path;
  if (!options.method || options.method === "GET") {
    const urlParams = new URLSearchParams(window.location.search);
    const viewAsUserId = urlParams.get("viewAsUserId");
    if (viewAsUserId) {
      const separator = apiPath.includes("?") ? "&" : "?";
      apiPath = `${apiPath}${separator}viewAsUserId=${encodeURIComponent(viewAsUserId)}`;
    }
  }

  const startMs = Date.now();
  if (import.meta.env.DEV || process.env.AMAZON_DEBUG === "true") {
    console.debug(`[Amazon-Debug] ${options.method || "GET"} ${path} traceId=${traceId}`);
  }

  const res = await fetch(`${API_URL}${apiPath}`, {
    ...options,
    headers,
    // Send the httpOnly session cookie (JWT is never in localStorage).
    credentials: "include",
  });

  const durationMs = Date.now() - startMs;

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const error: any = new Error(body.error || `Request failed: ${res.status}`);
    error.status = res.status;
    error.body = body;
    console.error(
      `[API] ${options.method || "GET"} ${path} → ${res.status}:`,
      body.error || res.statusText,
      `traceId=${traceId} durationMs=${durationMs}`,
    );
    // Log full error body in development for debugging
    if (import.meta.env.DEV) console.debug("[API] Response body:", body);
    throw error;
  }

  if (import.meta.env.DEV || process.env.AMAZON_DEBUG === "true") {
    console.debug(
      `[Amazon-Debug] ${options.method || "GET"} ${path} → ${res.status} traceId=${traceId} durationMs=${durationMs}`,
    );
  }

  if (res.status === 204) return undefined as T;
  return res.json();
}

// Convenience methods
function toQuery(params?: Record<string, any>): string {
  if (!params) return "";
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

const api = {
  get: <T = any>(path: string) => request<T>(path),
  post: <T = any>(path: string, body?: any) => {
    const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
    return request<T>(path, {
      method: "POST",
      body: isFormData ? body : body ? JSON.stringify(body) : undefined,
    });
  },
  put: <T = any>(path: string, body?: any) => {
    const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
    return request<T>(path, {
      method: "PUT",
      body: isFormData ? body : body ? JSON.stringify(body) : undefined,
    });
  },
  delete: <T = any>(path: string) => request<T>(path, { method: "DELETE" }),

  // Document Auto-extraction (OCR + AI for Invoices & Proformas)
  documentExtraction: {
    extract: async (file: File, scope: "purchase_invoices" | "proformas" = "purchase_invoices") => {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("scope", scope);
      // `file` stays snake_case (it is a DocMeta); only `extracted` is camelized.
      const res = await api.post<{
        success: boolean;
        file: {
          path: string;
          url: string;
          name: string;
          size: number;
          type: string;
          uploaded_at: string;
        };
        extracted: any;
      }>("/document-extract", formData);
      return {
        ...res,
        extracted: res?.extracted ? camelizeResponse(res.extracted) : res?.extracted,
      };
    },
  },

  // Auth — the session JWT is held in an httpOnly cookie set by the server;
  // client JS never sees or stores it.
  auth: {
    login: (email: string, password: string) =>
      api.post<{ user: any }>("/auth/login", { email, password }),
    signup: (data: {
      email: string;
      password: string;
      companyName?: string;
      contactName?: string;
    }) => api.post<{ user: any }>("/auth/signup", data),
    me: () => api.get<any>("/auth/me"),
    updateProfile: (data: any) => api.put<any>("/auth/profile", data),
    logout: () => api.post<{ success: boolean }>("/auth/logout"),
  },

  // Products
  products: {
    list: () => api.get<any[]>("/products"),
    get: (id: string) => api.get<any>(`/products/${id}`),
    create: (data: any) => api.post<any>("/products", data),
    update: (id: string, data: any) => api.put<any>(`/products/${id}`, data),
    delete: (id: string) => api.delete(`/products/${id}`),
    createHierarchy: (data: any) => api.post<any>("/products/create-hierarchy", data),
    bulkVariants: (data: {
      colourProductId: string;
      sizes: string[];
      sizeSystem?: string | null;
      sizeMasterId?: string | null;
      sizeMasterIds?: Array<string | null> | null;
    }) =>
      api.post<{ created: any[]; skipped: Array<{ size: string; reason: string }> }>(
        "/products/bulk-variants",
        data,
      ),
    checkSku: (sku: string) =>
      api.get<{ exists: boolean; sku: string }>(
        `/products/check-sku?sku=${encodeURIComponent(sku)}`,
      ),
  },

  skuMasters: {
    list: (type: "category" | "gender" | "color" | "size") =>
      api.get<any[]>(`/sku-masters/${type}`),
    create: (type: "category" | "gender" | "color" | "size", data: any) =>
      api.post<any>(`/sku-masters/${type}`, data),
    update: (id: string, data: any) => api.put<any>(`/sku-masters/${id}`, data),
  },

  // Catalogue settings (default minimum margin for products without their own)
  catalogueSettings: {
    get: () => api.get<any>("/catalogue-settings"),
    update: (data: any) => api.put<any>("/catalogue-settings", data),
  },

  // Stock Movements
  stockMovements: {
    list: (productId?: string) =>
      api.get<any[]>(`/stock-movements${productId ? `?productId=${productId}` : ""}`),
    create: (data: any) => api.post<any>("/stock-movements", data),
    manual: (data: {
      productId: string;
      quantity: number;
      direction: "in" | "out";
      reason: string;
      notes: string;
      warehouse?: string;
      status?: "draft" | "confirmed";
    }) => api.post<any>("/stock-movements/manual", data),
    bulkCreate: (data: {
      productId: string;
      reason?: string;
      warehouse?: string;
      notes?: string;
      status?: string;
      movements: Array<{
        date: string;
        direction: "in" | "out";
        quantity: number;
        reason?: string;
      }>;
    }) => api.post<any>("/stock-movements/bulk", data),
    update: (id: string, data: any) => api.put<any>(`/stock-movements/${id}`, data),
    confirm: (id: string) => api.post<any>(`/stock-movements/${id}/confirm`, {}),
    cancel: (id: string) => api.post<any>(`/stock-movements/${id}/cancel`, {}),
    delete: (id: string) => api.delete(`/stock-movements/${id}`),
  },

  // Stock Locations
  stockLocations: {
    list: () => api.get<any[]>("/stock-locations"),
    get: (id: string) => api.get<any>(`/stock-locations/${id}`),
    create: (data: any) => api.post<any>("/stock-locations", data),
    update: (id: string, data: any) => api.put<any>(`/stock-locations/${id}`, data),
    delete: (id: string) => api.delete(`/stock-locations/${id}`),
  },
  quarantine: {
    list: () => api.get<any[]>("/quarantine-stock"),
    resolve: (data: { locationId: string; productId: string; quantity: number; action: "write_off" | "release"; note: string; targetLocationId?: string | null }) =>
      api.post<any>("/quarantine-stock/resolve", data),
  },

  // Stock Summary (location-wise)
  stockSummary: {
    list: (productId?: string) =>
      api.get<any[]>(`/stock-summary${productId ? `?productId=${productId}` : ""}`),
  },

  // Stock Transfers
  stockTransfers: {
    create: (data: any) => api.post<any>("/stock-transfers", data),
    receive: (transferId: string, data: any) =>
      api.post<any>(`/stock-transfers/${transferId}/receive`, data),
  },

  // Marketplace Allocations (stock reserved for a sales channel)
  marketplaceAllocations: {
    list: () => api.get<any[]>("/marketplace-allocations"),
    create: (data: any) => api.post<any>("/marketplace-allocations", data),
    reverse: (id: string) => api.post<any>(`/marketplace-allocations/${id}/reverse`, {}),
    consume: (data: any) => api.post<any>("/marketplace-allocations/consume", data),
  },

  // Customers
  debtors: {
    list: () => api.get<any[]>("/debtors"),
    get: (id: string) => api.get<any>(`/debtors/${id}`),
    create: (data: any) => api.post<any>("/debtors", data),
    update: (id: string, data: any) => api.put<any>(`/debtors/${id}`, data),
    delete: (id: string) => api.delete(`/debtors/${id}`),
    // GST lookup — auto-fetch customer details from GSTIN.
    gstFetch: (gstin: string) => api.get<any>(`/debtors/gst-fetch?gstin=${encodeURIComponent(gstin)}`),
    // Approved payment terms per customer (PDF §1: multiple terms, one default).
    terms: {
      list: (debtorId: string) => api.get<any[]>(`/debtors/${debtorId}/payment-terms`),
      create: (debtorId: string, data: any) =>
        api.post<any>(`/debtors/${debtorId}/payment-terms`, data),
      update: (debtorId: string, termId: string, data: any) =>
        api.put<any>(`/debtors/${debtorId}/payment-terms/${termId}`, data),
      setDefault: (debtorId: string, termId: string) =>
        api.post<any>(`/debtors/${debtorId}/payment-terms/${termId}/set-default`, {}),
      delete: (debtorId: string, termId: string) =>
        api.delete(`/debtors/${debtorId}/payment-terms/${termId}`),
    },
  },

  // Vendors
  vendors: {
    list: () => api.get<any[]>("/vendors"),
    create: (data: any) => api.post<any>("/vendors", data),
    update: (id: string, data: any) => api.put<any>(`/vendors/${id}`, data),
    delete: (id: string) => api.delete(`/vendors/${id}`),
  },

  // Suppliers
  suppliers: {
    list: () => api.get<any[]>("/suppliers"),
    create: (data: any) => api.post<any>("/suppliers", data),
    update: (id: string, data: any) => api.put<any>(`/suppliers/${id}`, data),
    delete: (id: string) => api.delete(`/suppliers/${id}`),
    // Unapplied supplier debit notes (credit available for a future invoice).
    credits: (id: string) => api.get<{ credits: any[]; total: number }>(`/suppliers/${id}/credits`),
  },

  // Transporters
  transporters: {
    list: () => api.get<any[]>("/transporters"),
    create: (data: any) => api.post<any>("/transporters", data),
    update: (id: string, data: any) => api.put<any>(`/transporters/${id}`, data),
    delete: (id: string) => api.delete(`/transporters/${id}`),
  },

  // Invoices (Sales)
  invoices: {
    // scope="all" returns every client's invoices (shared dashboard).
    list: (scope?: "all") => api.get<any[]>(`/invoices${scope ? `?scope=${scope}` : ""}`),
    get: (id: string) => api.get<any>(`/invoices/${id}`),
    create: (data: any) => api.post<any>("/invoices", data),
    update: (id: string, data: any) => api.put<any>(`/invoices/${id}`, data),
    delete: (id: string) => api.delete(`/invoices/${id}`),
    issue: (id: string) => api.post<any>(`/invoices/${id}/issue`, {}),
    // Manual e-invoice IRN from Tally (v1: paste; later written by integration).
    recordIrn: (
      id: string,
      data: {
        irn: string;
        ackNo?: string | null;
        ackDate?: string | null;
        signedQrPayload?: string | null;
        signedQrSignature?: string | null;
        signedQrHeader?: Record<string, unknown> | null;
        signedQrDecoded?: Record<string, unknown> | null;
        complianceSource?: string | null;
        complianceStatus?: string | null;
      },
    ) => api.post<any>(`/invoices/${id}/irn`, data),
    clearIrn: (id: string, reason: string) =>
      api.delete<any>(`/invoices/${id}/irn?reason=${encodeURIComponent(reason)}`),
    // Tally-style tax-invoice PDF download.
    downloadPdf: async (id: string, filename: string) => {
      const res = await fetch(`${API_URL}/invoices/${id}/pdf`, { credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download PDF");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? `${filename}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    // Tally ERP 9 XML import download for receipts.
    // Tally ERP 9 XML import download.
    downloadTallyXml: async (id: string, filename: string) => {
      const res = await fetch(`${API_URL}/invoices/${id}/tally-xml`, { credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download Tally XML");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? `${filename}.xml`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    // Confirm the invoice was created in Tally (opens the IRN/EWB task next).
    confirmTally: (id: string) => api.post<any>(`/invoices/${id}/tally-confirm`, {}),
    // Record the IRN and e-Way Bill number returned by Tally, then advance to dispatch.
    recordIrnEwb: (
      id: string,
      data: {
        irn: string;
        ackNo?: string | null;
        ackDate?: string | null;
        ewbNumber: string;
        ewbDate?: string | null;
      },
    ) => api.post<any>(`/invoices/${id}/record-irn-ewb`, data),
    recordPayment: (id: string, data: { amountReceived: number; receiptDate?: string }) =>
      api.post<any>(`/invoices/${id}/payment`, data),
    // Email the invoice PDF to the customer.
    sendEmail: (id: string) => api.post<any>(`/invoices/${id}/send-noa`, {}),
  },

  // Purchase Invoices
  purchaseInvoices: {
    // scope="all" returns every client's purchase invoices (shared dashboard).
    list: (scope?: "all") => api.get<any[]>(`/purchase-invoices${scope ? `?scope=${scope}` : ""}`),
    create: (data: any) => api.post<any>("/purchase-invoices", data),
    update: (id: string, data: any) => api.put<any>(`/purchase-invoices/${id}`, data),
    delete: (id: string) => api.delete(`/purchase-invoices/${id}`),
    // Apply an existing supplier debit note to an open invoice.
    applyCredit: (id: string, data: { noteId: string; amount?: number | null }) =>
      api.post<any>(`/purchase-invoices/${id}/apply-credit`, data),
    // Email the purchase invoice PDF to the supplier.
    sendEmail: (id: string) => api.post<any>(`/purchase-invoices/${id}/send-email`, {}),
    // Purchase-invoice PDF download.
    downloadPdf: async (id: string, filename: string) => {
      const res = await fetch(`${API_URL}/purchase-invoices/${id}/pdf`, { credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download PDF");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? `${filename}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  },

  // Purchase Returns — goods returned to a supplier against a purchase invoice.
  purchaseReturns: {
    list: (purchaseInvoiceId?: string) =>
      api.get<any[]>(
        `/purchase-returns${purchaseInvoiceId ? `?purchaseInvoiceId=${encodeURIComponent(purchaseInvoiceId)}` : ""}`,
      ),
    get: (id: string) => api.get<any>(`/purchase-returns/${id}`),
    create: (data: any) => api.post<any>("/purchase-returns", data),
    approve: (id: string) => api.post<any>(`/purchase-returns/${id}/approve`, {}),
    reject: (id: string, reason?: string) =>
      api.post<any>(`/purchase-returns/${id}/reject`, { reason }),
    cancel: (id: string) => api.post<any>(`/purchase-returns/${id}/cancel`, {}),
  },

  // Purchase Orders (Proformas)
  purchaseOrders: {
    list: () => api.get<any[]>("/purchase-orders"),
    create: (data: any) => api.post<any>("/purchase-orders", data),
    update: (id: string, data: any) => api.put<any>(`/purchase-orders/${id}`, data),
    delete: (id: string) => api.delete(`/purchase-orders/${id}`),
    // Auto-create a DRAFT sales order from a sales proforma and link it.
    convertToSO: (id: string) => api.post<any>(`/purchase-orders/${id}/convert-to-so`, {}),
    // Proforma PDF download (backend renders the PDF — never link to
    // `/proformas/:id/pdf` directly; that hits the SPA and returns HTML).
    downloadPdf: async (id: string, filename: string) => {
      const res = await fetch(`${API_URL}/proformas/${id}/pdf`, { credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download PDF");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? `${filename}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  },

  // Reusable purchase-order clause texts (packaging, delivery terms, …).
  poClauses: {
    list: (kind?: string) => api.get<any[]>(`/po-clauses${kind ? `?kind=${kind}` : ""}`),
    create: (kind: string, value: string) => api.post<any>("/po-clauses", { kind, value }),
    delete: (id: string) => api.delete(`/po-clauses/${id}`),
  },

  // Goods Purchase Orders (catalogue-backed procurement POs)
  goodsPurchaseOrders: {
    list: () => api.get<any[]>("/goods-purchase-orders"),
    create: (data: any) => api.post<any>("/goods-purchase-orders", data),
    update: (id: string, data: any) => api.put<any>(`/goods-purchase-orders/${id}`, data),
    delete: (id: string) => api.delete(`/goods-purchase-orders/${id}`),
    // Two-checker approval: each checker signs once; the PO advances to
    // "approved" only after a second, distinct checker approves it.
    checkerApprove: (id: string, action: "approve" | "reject", notes?: string) =>
      api.post<any>(`/goods-purchase-orders/${id}/checker-approve`, { action, notes }),
    // Email the PO PDF to the supplier for their approval.
    sendToSupplier: (id: string) =>
      api.post<any>(`/goods-purchase-orders/${id}/send-to-supplier`, {}),
    // Garment-style purchase-order PDF download.
    downloadPdf: async (id: string, filename: string) => {
      const res = await fetch(`${API_URL}/goods-purchase-orders/${id}/pdf`, {
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download PDF");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? `${filename}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  },

  // Goods Receipts (GRNs — credit inventory when goods arrive)
  goodsReceipts: {
    list: () => api.get<any[]>("/goods-receipts"),
    create: (data: any) => api.post<any>("/goods-receipts", data),
    update: (id: string, data: any) => api.put<any>(`/goods-receipts/${id}`, data),
    delete: (id: string) => api.delete(`/goods-receipts/${id}`),
    confirm: (id: string, data?: any) => api.post<any>(`/goods-receipts/${id}/confirm`, data ?? {}),
    cancel: (id: string) => api.post<any>(`/goods-receipts/${id}/cancel`, {}),
  },

  // Goods Sales Orders (catalogue-backed customer orders — never touch stock)
  goodsSalesOrders: {
    list: () => api.get<any[]>("/goods-sales-orders"),
    nextBuyerOrderNo: (customerId?: string) =>
      api.get<{ buyerOrderNo: string }>(
        `/goods-sales-orders/next-buyer-order-no${customerId ? `?customerId=${encodeURIComponent(customerId)}` : ""}`,
      ),
    create: (data: any) => api.post<any>("/goods-sales-orders", data),
    update: (id: string, data: any) => api.put<any>(`/goods-sales-orders/${id}`, data),
    delete: (id: string) => api.delete(`/goods-sales-orders/${id}`),
    sendToDebtor: (id: string) => api.post<any>(`/goods-sales-orders/${id}/send-to-debtor`, {}),
    // Warehouse sign-off (hard gate): approve / hold / reject a confirmed SO.
    warehouseSignoff: (id: string, status: "approved" | "on_hold" | "rejected", notes?: string) =>
      api.post<any>(`/goods-sales-orders/${id}/warehouse-signoff`, { status, notes }),
    warehouseApprove: (
      id: string,
      action: "approve" | "reject",
      notes?: string,
      editedQuantities?: Record<string, number>,
    ) =>
      api.post<any>(`/goods-sales-orders/${id}/warehouse-approve`, {
        action,
        notes,
        // Sent as a list: product ids must not be rewritten by the key transform.
        edited_lines: editedQuantities
          ? Object.entries(editedQuantities).map(([product_id, quantity]) => ({
              product_id,
              quantity,
            }))
          : undefined,
      }),
    salesReview: (id: string, action: "submit" | "approve" | "reject" | "push", notes?: string) =>
      api.post<any>(`/goods-sales-orders/${id}/sales-review`, { action, notes }),
    checkerApprove: (id: string, action: "approve" | "reject", notes?: string) =>
      api.post<any>(`/goods-sales-orders/${id}/checker-approve`, { action, notes }),
    reserveMarketplace: (id: string, locationId: string) =>
      api.post<{ shortages: { sku: string; required: number; available: number }[] }>(
        `/goods-sales-orders/${encodeURIComponent(id)}/marketplace-reserve`, { location_id: locationId },
      ),
    marketplacePickList: (id: string) =>
      api.get<MarketplacePickList>(`/goods-sales-orders/${encodeURIComponent(id)}/marketplace-pick-list`).then(camelizeResponse),
    confirmMarketplaceWork: (id: string, action: MarketplacePackingAction) =>
      api.post<MarketplacePickList>(`/goods-sales-orders/${encodeURIComponent(id)}/marketplace-pick-list`, action).then(camelizeResponse),
    dispatchMarketplace: (id: string, data: { reservedAt: string; packedAt: string; courier: string; awb: string; carrierCode?: string; independentShipping?: boolean }) =>
      api.post<{ id: string; number: string; courier: string; awb: string }>(
        `/goods-sales-orders/${encodeURIComponent(id)}/marketplace-dispatch`, data),
    amazonConfirmation: (id: string) => api.get<{
      /** DEMO orders: every marketplace step is simulated; nothing is sent to the marketplace. */
      simulated?: boolean; channel?: string | null;
      enabled: boolean; hasSnapshot: boolean; state: string | null; courier: string; awb: string; carrierCode: string;
      error: string | null; requestId: string | null; attempts: number;
      deliveryEnabled: boolean;
      delivery: { outcome: string; checkedAt: string; message: string; packageStatus: string | null } | null;
    }>(`/goods-sales-orders/${encodeURIComponent(id)}/amazon-confirmation`).then(camelizeResponse),
    sendAmazonConfirmation: (id: string, input: { courier: string; awb: string; carrierCode: string; independentShipping: boolean }) =>
      api.post<{ state: string; error: string | null }>(`/goods-sales-orders/${encodeURIComponent(id)}/amazon-confirmation`, input),
    checkAmazonDelivery: (id: string) => api.post<{ outcome: string; message: string }>(
      `/goods-sales-orders/${encodeURIComponent(id)}/amazon-delivery-check`, {}),
    // DEMO orders only: simulated marketplace settlement (finance).
    demoSettlementPreview: (id: string) => api.get<{
      salesOrderId: string; soNumber: string; channel: string; externalOrderId: string; closed: boolean;
      grossPaise: number; feePaise: number; netPaise: number; feePct: number; feeDescription: string;
      settlementId: string; bankReference: string;
    }>(`/goods-sales-orders/${encodeURIComponent(id)}/demo-settlement`).then(camelizeResponse),
    closeDemoSettlement: (id: string) => api.post<{ settlementId: string; bankReference: string; payoutPaise: number }>(
      `/goods-sales-orders/${encodeURIComponent(id)}/demo-settlement`, {}).then(camelizeResponse),
    // Documents attached to a marketplace order: demo tax invoice and the packing list from the SO lines.
    downloadDocument: async (id: string, kind: "marketplace-invoice" | "packing-list", fallbackName: string) => {
      const res = await fetch(`${API_URL}/goods-sales-orders/${encodeURIComponent(id)}/${kind}`, { credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || `Could not download the ${kind === "packing-list" ? "packing list" : "invoice"}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? `${fallbackName}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    checkStock: (id: string, locationId?: string) =>
      api.get<{ sufficient: boolean; shortLines: SalesOrderStockLine[]; lineChecks: SalesOrderStockLine[] }>(
        `/goods-sales-orders/${id}/stock-check${locationId ? `?locationId=${encodeURIComponent(locationId)}` : ""}`,
      ).then(camelizeResponse),
  },

  // Public document approvals (tokenised links emailed to debtors/checkers)
  approvals: {
    get: (token: string) => api.get<any>(`/approvals/${token}`),
    respond: (token: string, decision: "approved" | "rejected", comments?: string) =>
      api.post<any>(`/approvals/${token}/respond`, { decision, comments }),
  },

  // Goods Dispatches (dispatch notes — DEBIT inventory when the warehouse
  // moves the status to Dispatched; confirming only releases for picking)
  goodsDispatches: {
    list: () => api.get<any[]>("/goods-dispatches"),
    get: (id: string) => api.get<any>(`/goods-dispatches/${id}`),
    create: (data: any) => api.post<any>("/goods-dispatches", data),
    update: (id: string, data: any) => api.put<any>(`/goods-dispatches/${id}`, data),
    delete: (id: string) => api.delete(`/goods-dispatches/${id}`),
    confirm: (id: string, data?: any) =>
      api.post<any>(`/goods-dispatches/${id}/confirm`, data ?? {}),
    cancel: (id: string) => api.post<any>(`/goods-dispatches/${id}/cancel`, {}),
    deliver: (id: string, data: any) => api.post<any>(`/goods-dispatches/${id}/deliver`, data),
    return: (id: string, data: any) => api.post<any>(`/goods-dispatches/${id}/return`, data),
    // Move the warehouse pipeline forward (Picking → Packing →
    // Awaiting Pickup → Dispatched → In Transit → Delivered). Only the move to
    // Dispatched debits inventory. Moving to Awaiting Pickup opens the
    // transporter form and sends the details to Finance. Sending the current
    // status again saves carrier/tracking/notes without moving.
    shippingStatus: (
      id: string,
      status: "picking" | "packed" | "awaiting_pick" | "dispatched" | "in_transit" | "delivered",
      data?: { carrier?: string | null; trackingNumber?: string | null; notes?: string },
    ) => api.post<any>(`/goods-dispatches/${id}/shipping-status`, { status, ...data }),
    // PDF-1 packing + transport handoff: save on draft, submit to Finance,
    // Finance can send the order back for correction, confirm captures actuals.
    submitToFinance: (id: string, data: any) =>
      api.post<any>(`/goods-dispatches/${id}/submit-to-finance`, data),
    sendBack: (id: string, reason: string) =>
      api.post<any>(`/goods-dispatches/${id}/send-back`, { reason }),
    downloadPackingSlip: async (id: string, filename?: string) => {
      const res = await fetch(`${API_URL}/goods-dispatches/${id}/packing-slip`, {
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download Packing Slip PDF");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? `${filename || "packing-slip"}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  },

  // Amazon Easy Ship lifecycle (plan v1.3): combined pick & pack, packing slip, WhizUnik invoices,
  // pickup, tracking, returns, cancellations, settlement tracking and shared inventory.
  easyShip: {
    /** The order pipeline and the management view, from one read. */
    board: () => api.get<{ orders: EasyShipOrder[]; overview: EasyShipOverview }>("/amazon/easy-ship/board").then(camelizeResponse),
    inventory: () => api.get<SharedInventory>("/amazon/easy-ship/inventory").then(camelizeResponse),
    completePickPack: (id: string, data: PickPackCompletion) =>
      api.post<{ list: MarketplacePickList; changed: boolean; discrepancy: boolean; workflowStatus: string | null }>(
        `/goods-sales-orders/${encodeURIComponent(id)}/marketplace-pick-pack`, data).then(camelizeResponse),
    uploadPackingSlip: (id: string, file: File) => {
      const form = new FormData();
      form.append("file", file);
      return api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/packing-slip`, form).then(camelizeResponse);
    },
    packingSlipUrl: (id: string) => api.get<{ url: string; fileName: string }>(`/goods-sales-orders/${encodeURIComponent(id)}/packing-slip`).then(camelizeResponse),
    verifyPackingSlip: (id: string, decision: "verified" | "rejected", note?: string) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/packing-slip/verify`, { decision, note }).then(camelizeResponse),
    generateInvoice: (id: string) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/marketplace-invoice/generate`, {}).then(camelizeResponse),
    /** Flipkart: the order pipeline of Flipkart Sales Orders (one per Flipkart shipment). */
    flipkartBoard: () => api.get<{ orders: EasyShipOrder[]; overview: EasyShipOverview; flipkartWrites?: boolean }>("/flipkart/order-flow/board").then(camelizeResponse),
    /** Flipkart: generate the label (Flipkart also issues its invoice). Changes the order on Flipkart. */
    generateFlipkartLabel: (id: string) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/flipkart/label`, {}).then(camelizeResponse),
    /** Flipkart: mark the shipment Ready to Dispatch. Changes the order on Flipkart. */
    flipkartReadyToDispatch: (id: string) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/flipkart/ready-to-dispatch`, {}).then(camelizeResponse),
    /** Flipkart: Dispatch confirms the handover to Flipkart's courier (dispatch note and stock deduction, like the Easy Ship pickup). */
    confirmFlipkartHandover: (id: string, trackingId?: string) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/flipkart/confirm-handover`, { trackingId: trackingId || null }).then(camelizeResponse),
    /** Flipkart: download the shipping label (with Flipkart's invoice) as a PDF. */
    downloadFlipkartLabel: async (id: string) => {
      const res = await fetch(`${API_URL}/goods-sales-orders/${encodeURIComponent(id)}/flipkart/label.pdf`, { credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download the Flipkart label");
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = (res.headers.get("content-disposition") || "").match(/filename="?([^"]+)"?/)?.[1] ?? "Flipkart-label.pdf";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    /** Flipkart: record Flipkart's own invoice of the shipment now (the Flipkart sync also does this). */
    importFlipkartInvoice: (id: string) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/flipkart-invoice/import`, {}).then(camelizeResponse),
    invoices: () => api.get<MarketplaceInvoiceRow[]>("/marketplace-invoices").then(camelizeResponse),
    invoicePdfUrl: (invoiceId: string) => api.get<{ url: string; fileName: string }>(`/marketplace-invoices/${encodeURIComponent(invoiceId)}/pdf`).then(camelizeResponse),
    finalizeInvoice: (invoiceId: string) => api.post<any>(`/marketplace-invoices/${encodeURIComponent(invoiceId)}/finalize`, {}),
    creditNotes: () => api.get<any[]>("/marketplace-credit-notes").then(camelizeResponse),
    reviewCreditNote: (noteId: string) => api.post<any>(`/marketplace-credit-notes/${encodeURIComponent(noteId)}/review`, {}),
    schedulePickup: (id: string) => api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/easy-ship/schedule`, {}).then(camelizeResponse),
    recordManualPickup: (id: string, data: { slotStart: string; slotEnd?: string | null; trackingId: string; carrier?: string; note?: string }) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/easy-ship/manual-pickup`, data).then(camelizeResponse),
    confirmPickup: (id: string, trackingId?: string) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/easy-ship/confirm-pickup`, { trackingId: trackingId || null }).then(camelizeResponse),
    cancellationReason: (id: string, reason: string) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/cancellation/reason`, { reason }).then(camelizeResponse),
    cancellationReversal: (id: string, data: { lines: { lineNo: number; damagedQty: number }[]; note?: string }) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/cancellation/reversal`, data).then(camelizeResponse),
    releaseCancelRequest: (id: string, note?: string) =>
      api.post<EasyShipOrder>(`/goods-sales-orders/${encodeURIComponent(id)}/cancellation/release-request`, { note }).then(camelizeResponse),
    returns: () => api.get<ReturnRequest[]>("/amazon/return-requests").then(camelizeResponse),
    returnCreditPreview: (ref: ReturnRef) => api.get<ReturnCreditPreview>(
      `/marketplace-returns/credit-note?${new URLSearchParams({ channel: ref.channel, orderId: ref.orderId, orderItemId: ref.orderItemId ?? "" })}`).then(camelizeResponse),
    generateReturnCreditNote: (data: ReturnRef & { reason?: string; lines: { lineNo: number; goodQty: number; damagedQty: number; gstRate: number | null }[] }) =>
      api.post<{ noteNumber: string; amount: number; movedStock: boolean }>("/marketplace-returns/credit-note", data).then(camelizeResponse),
    syncReturns: () => api.post<{ enabled: boolean; seen: number; created: number; refreshed: number; skipped: number; errors: string[] }>(
      "/amazon/return-requests/sync", {}).then(camelizeResponse),
    returnInTransit: (id: string, data: { trackingId?: string; carrier?: string; note?: string }) =>
      api.post<ReturnRequest>(`/amazon/return-requests/${encodeURIComponent(id)}/in-transit`, data).then(camelizeResponse),
    receiveReturn: (id: string, note?: string) =>
      api.post<ReturnRequest>(`/amazon/return-requests/${encodeURIComponent(id)}/receive`, { note }).then(camelizeResponse),
    inspectReturn: (id: string, data: { lines: { lineNo: number; acceptedQty: number; damagedQty: number; rejectedQty: number; condition?: string }[]; note?: string }) =>
      api.post<ReturnRequest>(`/amazon/return-requests/${encodeURIComponent(id)}/inspect`, data).then(camelizeResponse),
  },

  // Amazon marketplace integration (orders, SKU mappings, invoices,
  // shipments, returns, refunds, settlements and exception handling)
  amazonOrders: {
    list: (clientId?: string) =>
      api
        .get<any[]>(`/amazon/orders${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`)
        .then(camelizeResponse),
    get: (amazonOrderId: string) => api.get<any>(`/amazon/orders/${amazonOrderId}`),
    import: (data: any) => api.post<any>("/amazon/orders/import", data),
    updateStatus: (amazonOrderId: string, data: any) =>
      api.put<any>(`/amazon/orders/${amazonOrderId}/status`, data),
  },
  amazonSkuMappings: {
    list: (clientId?: string) =>
      api
        .get<any[]>(
          `/amazon/sku-mappings${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
    create: (data: any) => api.post<any>("/amazon/sku-mappings", data),
    validate: (amazonSku: string) =>
      api.get<any>(`/amazon/sku-mappings/validate/${encodeURIComponent(amazonSku)}`),
    unmapped: (skus: string[]) =>
      api.get<any>(`/amazon/sku-mappings/unmapped?skus=${encodeURIComponent(skus.join(","))}`),
  },
  amazonInvoices: {
    list: (clientId?: string) =>
      api
        .get<any[]>(
          `/amazon/invoices${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
    byOrder: (amazonOrderId: string) =>
      api
        .get<{ success: boolean; invoices: any[] }>(
          `/amazon/invoices/by-order/${encodeURIComponent(amazonOrderId)}`,
        )
        .then(camelizeResponse),
    sync: () => api.post<any>("/amazon/sync", { module: "invoices" }).then(camelizeResponse),
    create: (data: any) => api.post<any>("/amazon/invoices", data),
    updateStatus: (data: { amazonOrderId: string; status: string }) =>
      api.put<any>("/amazon/invoices/status", data),
    markReceived: (data: {
      amazonOrderId: string;
      invoiceNumber: string;
      invoiceIssueDate: string;
    }) => api.put<any>("/amazon/invoices/mark-received", data),
  },
  amazonShipments: {
    list: (clientId?: string) =>
      api
        .get<any[]>(
          `/amazon/shipments${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
    createTask: (data: any) => api.post<any>("/amazon/fulfilment/create-task", data),
    dispatch: (data: any) => api.put<any>("/amazon/fulfilment/dispatch", data),
  },
  amazonReturns: {
    list: (clientId?: string) =>
      api
        .get<{ success: boolean; returns: any[] }>(
          `/amazon/returns${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then((response) => camelizeResponse(response).returns ?? []),
    create: (data: any) => api.post<any>("/amazon/returns", data),
    updateStatus: (returnId: string, data: any) =>
      api.put<any>(`/amazon/returns/${returnId}/status`, data),
    finalize: (data: any) => api.put<any>("/amazon/returns/finalize", data),
  },
  amazonRefunds: {
    list: (clientId?: string) =>
      api
        .get<any[]>(`/amazon/refunds${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`)
        .then(camelizeResponse),
    create: (data: any) => api.post<any>("/amazon/refunds", data),
    updateStatus: (refundId: string, data: any) =>
      api.put<any>(`/amazon/refunds/${refundId}/status`, data),
    byOrder: (amazonOrderId: string) => api.get<any>(`/amazon/refunds/order/${amazonOrderId}`),
    checkExistence: (amazonOrderId: string) =>
      api.put<any>("/amazon/refunds/check-existence", { amazonOrderId }),
  },
  amazonSettlements: {
    reports: () => api.get<{ reportId: string; from: string | null; to: string | null }[]>("/amazon/finance/settlement-reports").then(camelizeResponse),
    previewOrder: (orderId: string, reportId: string) => api.post<{
      id: string; reportId: string; settlementId: string; externalOrderId: string; soNumber: string;
      depositDate: string; payoutPaise: number; grossPaise: number; netPaise: number; feesPaise: number;
      otherOrderAdjustmentsPaise: number; accountAdjustmentsPaise: number;
    }>(`/amazon/finance/orders/${encodeURIComponent(orderId)}/settlement-preview`, { reportId }).then(camelizeResponse),
    matchOrder: (orderId: string, input: { evidenceId: string; amount: string; creditedOn: string; reference: string; bankCreditVerified: boolean }) =>
      api.post<{ bankReference: string; settlementId: string; matchedAt: string }>(`/amazon/finance/orders/${encodeURIComponent(orderId)}/settlement-match`, input).then(camelizeResponse),
    list: (clientId?: string) =>
      api
        .get<any[]>(
          `/amazon/settlements${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
    create: (data: any) => api.post<any>("/amazon/settlements", data),
    updateStatus: (settlementId: string, status: string) =>
      api.put<any>(`/amazon/settlements/${settlementId}/status`, { status }),
    reconcile: (settlementId: string) =>
      api.put<any>(`/amazon/settlements/reconcile/${settlementId}`, {}),
    summary: (clientId?: string) =>
      api
        .get<any>(
          `/amazon/settlements/summary${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
  },
  amazonExceptions: {
    list: (clientId?: string) =>
      api
        .get<any[]>(
          `/amazon/exceptions${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
    open: (clientId?: string) =>
      api.get<any[]>(
        `/amazon/exceptions/open${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
      ),
    byReason: (reason: string, clientId?: string) =>
      api.get<any[]>(
        `/amazon/exceptions/reason/${encodeURIComponent(reason)}${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
      ),
    resolve: (exceptionId: string, data: { resolutionNotes: string; responsibleUser: string }) =>
      api.put<any>(`/amazon/exceptions/${exceptionId}/resolve`, data),
    retry: (exceptionId: string) => api.put<any>(`/amazon/exceptions/${exceptionId}/retry`, {}),
  },

  // Amazon synchronization & health monitoring
  amazonSync: {
    trigger: (data: { module?: string; traceId?: string } = {}) =>
      api.post<any>("/amazon/sync", data),
    status: (clientId?: string) =>
      api
        .get<any>(
          `/amazon/sync-status${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
    applicationStatus: (clientId?: string) =>
      api
        .get<any>(
          `/amazon/application-status${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
  },

  // Amazon inventory
  amazonInventory: {
    list: (clientId?: string, params?: { limit?: number; startKey?: string }) => {
      const qs = new URLSearchParams();
      if (clientId) qs.set("clientId", clientId);
      if (params?.limit) qs.set("limit", String(params.limit));
      if (params?.startKey) qs.set("startKey", JSON.stringify(params.startKey));
      return api
        .get<any>(`/amazon/inventory${qs.toString() ? `?${qs.toString()}` : ""}`)
        .then(camelizeResponse);
    },
    aggregate: (clientId?: string) =>
      api
        .get<any>(
          `/amazon/inventory/aggregate${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
  },

  // Amazon listings
  amazonListings: {
    list: (clientId?: string, params?: { limit?: number; startKey?: string }) => {
      const qs = new URLSearchParams();
      if (clientId) qs.set("clientId", clientId);
      if (params?.limit) qs.set("limit", String(params.limit));
      if (params?.startKey) qs.set("startKey", JSON.stringify(params.startKey));
      return api
        .get<any>(`/amazon/listings${qs.toString() ? `?${qs.toString()}` : ""}`)
        .then(camelizeResponse);
    },
    aggregate: (clientId?: string) =>
      api
        .get<any>(
          `/amazon/listings/aggregate${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
  },

  // Amazon order items
  amazonOrderItems: {
    byOrder: (amazonOrderId: string) =>
      api
        .get<any>(`/amazon/orders/${encodeURIComponent(amazonOrderId)}/items`)
        .then(camelizeResponse),
  },

  // Amazon Demo Simulator (PDF Developer Note)
  // Amazon Demo Simulator — demo tenant MARKETPLACE-DEMO, driven through the real
  // Sales / Inventory / Warehouse / Finance workflows.
  amazonSimulator: (() => {
    const base = "/amazon/simulator";
    const post = (path: string, body: any = {}) =>
      api.post<any>(`${base}${path}`, body).then((r) => camelizeResponse(r));
    const order = (orderNo: string) => `/orders/${encodeURIComponent(orderNo)}`;
    return {
      getState: () => api.get<any>(`${base}/state`).then((r) => camelizeResponse(r)),
      resetBaseline: () => post("/reset"),
      runFullJourney: () => post("/journey/run"),
      createOrder: (data: any) => post("/orders", data),
      addSkuMapping: (channelSku: string, whizunikSku: string) =>
        post("/sku-mappings", { channelSku, whizunikSku }),
      addStock: (sku: string, quantity: number) => post("/stock", { sku, quantity }),
      receiveInvoice: (orderNo: string) => post(`${order(orderNo)}/invoice`),
      markPacked: (orderNo: string) => post(`${order(orderNo)}/pack`),
      confirmDispatch: (orderNo: string) => post(`${order(orderNo)}/dispatch`),
      markDelivered: (orderNo: string) => post(`${order(orderNo)}/deliver`),
      createReturn: (amazonOrderId?: string) => post("/returns", { amazonOrderId }),
      createDamagedReturn: (amazonOrderId?: string) => post("/returns/damaged", { amazonOrderId }),
      returnAction: (returnId: string, action: string, body: any = {}) =>
        post(`/returns/${returnId}/${action}`, body),
      simulateRefund: (returnId?: string) => post("/refunds", { returnId }),
      simulateSettlement: (amazonOrderId?: string) => post("/settlements", { amazonOrderId }),
      reconcileSettlement: (settlementId: string) => post(`/settlements/${settlementId}/reconcile`),
      simulateError: (kind: string) => post("/errors", { kind }),
      retryError: (exceptionId: string, options: { mapToSku?: string; addStock?: number } = {}) =>
        post(`/errors/${exceptionId}/retry`, options),
      openDocument: async (kind: "invoice" | "packing-slip" | "settlement", orderNo: string) => {
        const res = await fetch(
          `${API_URL}${base}/documents/${kind}/${encodeURIComponent(orderNo)}`,
          {
            credentials: "include",
          },
        );
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error((err as any).error || "Could not open the demo document");
        }
        const url = URL.createObjectURL(await res.blob());
        window.open(url, "_blank", "noopener");
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      },
    };
  })(),

  // Amazon Live Production Workflow — runs the real end-to-end workflow on the authenticated user's real tenant data
  amazonLive: (() => {
    const base = "/amazon/live";
    const post = (path: string, body: any = {}) =>
      api.post<any>(`${base}${path}`, body).then((r) => camelizeResponse(r));
    const order = (orderNo: string) => `/orders/${encodeURIComponent(orderNo)}`;
    return {
      getState: () => api.get<any>(`${base}/state`).then((r) => camelizeResponse(r)),
      createOrder: (data: any) => post("/orders", data),
      addSkuMapping: (channelSku: string, whizunikSku: string) =>
        post("/sku-mappings", { channelSku, whizunikSku }),
      addStock: (sku: string, quantity: number) => post("/stock", { sku, quantity }),
      receiveInvoice: (orderNo: string) => post(`${order(orderNo)}/invoice`),
      markPacked: (orderNo: string) => post(`${order(orderNo)}/pack`),
      confirmDispatch: (orderNo: string, body: any = {}) =>
        post(`${order(orderNo)}/dispatch`, body),
      markDelivered: (orderNo: string) => post(`${order(orderNo)}/deliver`),
      createReturn: (amazonOrderId?: string) => post("/returns", { amazonOrderId }),
      createDamagedReturn: (amazonOrderId?: string) => post("/returns/damaged", { amazonOrderId }),
      returnAction: (returnId: string, action: string, body: any = {}) =>
        post(`/returns/${returnId}/${action}`, body),
      simulateRefund: (returnId?: string) => post("/refunds", { returnId }),
      simulateSettlement: (amazonOrderId?: string) => post("/settlements", { amazonOrderId }),
      recordBankReceipt: (settlementId: string, body: any = {}) =>
        post(`/settlements/${settlementId}/bank-receipt`, body),
      reconcileSettlement: (settlementId: string) => post(`/settlements/${settlementId}/reconcile`),
      retryError: (exceptionId: string, options: { mapToSku?: string; addStock?: number } = {}) =>
        post(`/errors/${exceptionId}/retry`, options),
      openDocument: async (kind: "invoice" | "packing-slip" | "settlement", orderNo: string) => {
        const res = await fetch(
          `${API_URL}${base}/documents/${kind}/${encodeURIComponent(orderNo)}`,
          {
            credentials: "include",
          },
        );
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error((err as any).error || "Could not open document");
        }
        const url = URL.createObjectURL(await res.blob());
        window.open(url, "_blank", "noopener");
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      },
    };
  })(),

  // Flipkart marketplace integration
  flipkartOrders: {
    list: (clientId?: string) =>
      api
        .get<any>(`/flipkart/orders${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`)
        .then(camelizeResponse),
    get: (orderId: string) => api.get<any>(`/flipkart/orders/${orderId}`).then(camelizeResponse),
  },
  flipkartInventory: {
    /** Set the stock of one SKU on Flipkart. Changes the live listing. */
    updateStock: (data: { sku: string; locationId: string; quantity: number }) =>
      api.post<any>("/flipkart/inventory/update", data).then(camelizeResponse),
    list: (clientId?: string, params?: { limit?: number; startKey?: string }) => {
      const qs = new URLSearchParams();
      if (clientId) qs.set("clientId", clientId);
      if (params?.limit) qs.set("limit", String(params.limit));
      if (params?.startKey) qs.set("startKey", params.startKey);
      return api
        .get<any>(`/flipkart/inventory${qs.toString() ? `?${qs.toString()}` : ""}`)
        .then(camelizeResponse);
    },
    aggregate: (clientId?: string) =>
      api
        .get<any>(
          `/flipkart/inventory/aggregate${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
  },
  flipkartListings: {
    list: (clientId?: string, params?: { limit?: number; startKey?: string }) => {
      const qs = new URLSearchParams();
      if (clientId) qs.set("clientId", clientId);
      if (params?.limit) qs.set("limit", String(params.limit));
      if (params?.startKey) qs.set("startKey", params.startKey);
      return api
        .get<any>(`/flipkart/listings${qs.toString() ? `?${qs.toString()}` : ""}`)
        .then(camelizeResponse);
    },
    aggregate: (clientId?: string) =>
      api
        .get<any>(
          `/flipkart/listings/aggregate${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
  },
  flipkartReturns: {
    list: (clientId?: string) =>
      api
        .get<any>(`/flipkart/returns${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`)
        .then(camelizeResponse),
  },
  flipkartSync: {
    status: (clientId?: string) =>
      api
        .get<any>(
          `/flipkart/sync-status${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
    applicationStatus: (clientId?: string) =>
      api
        .get<any>(
          `/flipkart/application-status${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
        )
        .then(camelizeResponse),
    trigger: (data: any = {}) => api.post<any>("/flipkart/sync", data).then(camelizeResponse),
    seedDemo: () => api.post<any>("/flipkart/demo-seed", {}).then(camelizeResponse),
  },

  // Shopify / AJIO — shared channel dashboard (real data only, from each channel's API)
  channels: {
    dashboard: (channel: "shopify" | "ajio") =>
      api.get<any>(`/channels/${channel}/dashboard`).then(camelizeResponse),
    sync: (channel: "shopify" | "ajio") =>
      api.post<any>(`/channels/${channel}/sync`, {}).then(camelizeResponse),
    connectShopify: (shop: string) =>
      api.post<any>("/shopify/oauth/start", { shop }).then(camelizeResponse),
  },

  // Myntra Seller API V4 integration (real data only: Myntra pushes + our calls)
  myntra: {
    status: () => api.get<any>("/myntra/status").then(camelizeResponse),
    orders: () => api.get<any>("/myntra/orders").then(camelizeResponse),
    returns: () => api.get<any>("/myntra/returns").then(camelizeResponse),
    inventory: () => api.get<any>("/myntra/inventory").then(camelizeResponse),
    events: () => api.get<any>("/myntra/events").then(camelizeResponse),
    pushInventory: (
      entries: { sku: string; storeCode: string; quantity: number; processingSla: number }[],
    ) => api.post<any>("/myntra/inventory/push", { entries }).then(camelizeResponse),
    searchInventory: (skus: string[]) =>
      api.post<any>("/myntra/inventory/search", { skus }).then(camelizeResponse),
    acceptOrder: (id: string) =>
      api.post<any>(`/myntra/orders/${encodeURIComponent(id)}/accept`, {}).then(camelizeResponse),
    rejectOrder: (id: string, reasonId: number) =>
      api
        .post<any>(`/myntra/orders/${encodeURIComponent(id)}/reject`, { reasonId })
        .then(camelizeResponse),
    readyToDispatch: (id: string) =>
      api
        .post<any>(`/myntra/orders/${encodeURIComponent(id)}/ready-to-dispatch`, {})
        .then(camelizeResponse),
    refreshOrder: (id: string) =>
      api.post<any>(`/myntra/orders/${encodeURIComponent(id)}/refresh`, {}).then(camelizeResponse),
    // Invoice / shipping label PDFs from Myntra (available after Ready To Dispatch).
    downloadDocument: async (id: string, kind: "invoice" | "shipping-label") => {
      const res = await fetch(`${API_URL}/myntra/orders/${encodeURIComponent(id)}/${kind}`, {
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || `Could not download the ${kind.replace("-", " ")}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? `${kind}-${id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  },

  // WhizUnik-issued OMS migration access tokens (admin only).
  omsMigration: {
    listTokens: () => api.get<any>("/oms/migration-tokens").then(camelizeResponse),
    createToken: (body: {
      partnerAccountId: string;
      environment: "sandbox" | "production";
      scopes: ("migration:read" | "migration:write")[];
      expiresInDays: number;
      confirmProduction: boolean;
    }) => api.post<any>("/oms/migration-tokens", body).then(camelizeResponse),
    revokeToken: (id: string) =>
      api.post<any>(`/oms/migration-tokens/${encodeURIComponent(id)}/revoke`, {}).then(camelizeResponse),
    rotateToken: (input: {
      tokenId: string;
      body: { expiresInDays: number; confirmProduction: boolean };
    }) =>
      api
        .post<any>(`/oms/migration-tokens/${encodeURIComponent(input.tokenId)}/rotate`, input.body)
        .then(camelizeResponse),
    listMappings: (partnerAccountId: string) =>
      api
        .get<any>(`/oms/migration/${encodeURIComponent(partnerAccountId)}/warehouse-mappings`)
        .then(camelizeResponse),
    createMapping: (input: {
      partnerAccountId: string;
      myntraWarehouseId: string;
      myntraWarehouseName?: string;
      whizunikWarehouseId: string;
      whizunikWarehouseCode: string;
    }) =>
      api
        .post<any>(
          `/oms/migration/${encodeURIComponent(input.partnerAccountId)}/warehouse-mappings`,
          input,
        )
        .then(camelizeResponse),
  },

  // Unified workflow queue (PDF-3) — tasks, per-doc timelines, settings
  workflowTasks: {
    list: (opts?: { scope?: "all"; status?: "open" | "done" }) => {
      const p = new URLSearchParams();
      if (opts?.scope) p.set("scope", opts.scope);
      if (opts?.status) p.set("status", opts.status);
      const q = p.toString();
      return api.get<any[]>(`/workflow-tasks${q ? `?${q}` : ""}`);
    },
    assign: (id: string, userId: string | null) =>
      api.put(`/workflow-tasks/${id}/assign`, { userId }),
    forDoc: (docType: string, docId: string) =>
      api.get<any[]>(`/workflow-tasks/doc/${docType}/${docId}`),
    // Server-filtered + paginated Action Centre rows.
    listPaged: (opts: {
      scope?: "all";
      status?: "open" | "done";
      area?: string;
      priority?: string;
      q?: string;
      filter?: string;
      wfType?: string;
      roleQueue?: string;
      page?: number;
      pageSize?: number;
    }) =>
      api.get<{ items: any[]; total: number; page: number; pageSize: number }>(
        `/workflow-tasks${toQuery({ ...opts, paged: true })}`,
      ),
  },

  timeline: {
    list: (docType: string, docId: string) =>
      api.get<{ entries: any[]; notifications: any[] }>(`/timeline/${docType}/${docId}`),
    add: (
      docType: string,
      docId: string,
      data: {
        text?: string;
        kind?: string;
        attachment?: { name: string; url: string } | null;
        mentionedUser?: string | null;
        docNumber?: string | null;
      },
    ) => api.post<any>(`/timeline/${docType}/${docId}`, data),
  },

  workflowSettings: {
    get: () => api.get<any>("/workflow-settings"),
    update: (data: any) => api.put<any>("/workflow-settings", data),
  },

  // Expenses
  expenses: {
    // scope="all" returns every client's expenses (shared dashboard).
    list: (scope?: "all") => api.get<any[]>(`/expenses${scope ? `?scope=${scope}` : ""}`),
    create: (data: any) => api.post<any>("/expenses", data),
    update: (id: string, data: any) => api.put<any>(`/expenses/${id}`, data),
    delete: (id: string) => api.delete(`/expenses/${id}`),
  },

  // Advances
  advances: {
    list: () => api.get<any[]>("/advances"),
    create: (data: any) => api.post<any>("/advances", data),
    update: (id: string, data: any) => api.put<any>(`/advances/${id}`, data),
    delete: (id: string) => api.delete(`/advances/${id}`),
  },

  // Alerts
  alerts: {
    list: () => api.get<any[]>("/alerts"),
    markRead: (id: string) => api.put(`/alerts/${id}/read`),
    resolve: (id: string) => api.put(`/alerts/${id}/resolve`),
    generate: () => api.post("/alerts/generate"),
  },

  // Audit trail (admin) — workflow activity feed
  audit: {
    activity: () => api.get<any[]>("/audit/activity"),
  },

  // Accounting
  chartOfAccounts: {
    list: () => api.get<any[]>("/chart-of-accounts"),
    create: (data: any) => api.post<any>("/chart-of-accounts", data),
    update: (id: string, data: any) => api.put<any>(`/chart-of-accounts/${id}`, data),
    delete: (id: string) => api.delete(`/chart-of-accounts/${id}`),
    seed: () => api.post("/chart-of-accounts/seed"),
  },

  journals: {
    list: () => api.get<any[]>("/journals"),
    get: (id: string) => api.get<any>(`/journals/${id}`),
    create: (data: any) => api.post<any>("/journals", data),
    delete: (id: string) => api.delete(`/journals/${id}`),
  },

  accountTransactions: (accountId: string) => api.get<any>(`/account-transactions/${accountId}`),

  // Credit/Debit Notes
  creditDebitNotes: {
    list: () => api.get<any[]>("/credit-debit-notes"),
    create: (data: any) => api.post<any>("/credit-debit-notes", data),
    update: (id: string, data: any) => api.put<any>(`/credit-debit-notes/${id}`, data),
    delete: (id: string) => api.delete(`/credit-debit-notes/${id}`),
    apply: (id: string, invoiceIds: string[]) => api.post<any>(`/credit-debit-notes/${id}/apply`, { invoiceIds }),
    recordRefund: (id: string, reference: string) => api.post<any>(`/credit-debit-notes/${id}/refund`, { reference }),
  },

  // Customer payment receipts (Treasury verification queue).
  paymentReceipts: {
    list: () => api.get<any[]>("/payment-receipts"),
    submit: (data: { invoiceId: string; amount: number; utr?: string }) => api.post<any>("/payment-receipts", data),
    verify: (id: string, data: { amountMode: "full" | "other"; otherAmount?: number; receiptDate: string;
      invoiceIds?: string[]; unallocated?: boolean }) => api.post<any>(`/payment-receipts/${id}/verify`, data),
    reject: (id: string, reason: string) => api.post<any>(`/payment-receipts/${id}/reject`, { reason }),
    allocate: (id: string, invoiceIds: string[], version: string) =>
      api.post<any>(`/payment-receipts/${id}/allocate`, { invoiceIds, version }),
    downloadReceiptTallyXml: async (id: string, filename: string) => {
      const res = await fetch(`${API_URL}/receipts/${id}/tally-xml`, { credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download receipt Tally XML");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? `${filename}.xml`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  },

  // Supplier/customer payment batches, used by the Treasury payment tabs.
  bulkPayments: {
    history: () => api.get<any>("/bulk-payments/history"),
    /** Party ledger of a customer: invoices, receipts and credit notes with payment-to-invoice references. */
    ledger: (debtorId: string) => api.get<PartyLedger>(`/bulk-payments/ledger/${encodeURIComponent(debtorId)}`).then(camelizeResponse),
  },

  // Balance Sheet
  balanceEntries: {
    list: () => api.get<any[]>("/balance-entries"),
    create: (data: any) => api.post<any>("/balance-entries", data),
    update: (id: string, data: any) => api.put<any>(`/balance-entries/${id}`, data),
    delete: (id: string) => api.delete(`/balance-entries/${id}`),
  },

  // Invoice Templates
  invoiceTemplates: {
    get: () => api.get<any>("/invoice-templates"),
    revealBank: (password: string) => api.post<{ bank_ac_no: string | null; bank_details: string | null }>(
      "/invoice-templates/reveal-bank", { password },
    ),
    update: (data: any) => api.put<any>("/invoice-templates", data),
  },

  // TallyPrime XML export / import workbench.
  // The backend snake_cases every response key, but this UI was written against
  // the camelCase service shapes, so convert them back here.
  tally: {
    getConfig: () => api.get<any>("/tally/config").then(camelizeResponse),
    saveConfig: (data: any) => api.put<any>("/tally/config", data).then(camelizeResponse),
    overview: () => api.get<any>("/tally/overview").then(camelizeResponse),
    records: (exportType: string) =>
      api.get<any>(`/tally/records/${exportType}`).then(camelizeResponse),
    validate: (data: { exportType: string; ids?: string[] }) =>
      api.post<any>("/tally/validate", data).then(camelizeResponse),
    export: (data: { exportType: string; ids?: string[]; force?: boolean }) =>
      api.post<any>("/tally/export", data).then(camelizeResponse),
    batches: () => api.get<any>("/tally/batches").then(camelizeResponse),
    batch: (id: string) => api.get<any>(`/tally/batches/${id}`).then(camelizeResponse),
    batchXmlUrl: (id: string) => `${API_URL}/tally/batches/${id}/xml`,
    downloadBatch: async (id: string, filename: string) => {
      const res = await fetch(`${API_URL}/tally/batches/${id}/download`, {
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download Tally XML");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    downloadManifest: async (id: string, filename: string) => {
      const res = await fetch(`${API_URL}/tally/batches/${id}/manifest`, {
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download manifest");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    downloadErrors: async (id: string, filename: string) => {
      const res = await fetch(`${API_URL}/tally/batches/${id}/errors`, {
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || "Could not download error report");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const disp = res.headers.get("content-disposition") || "";
      const m = disp.match(/filename="?([^"]+)"?/);
      a.download = m?.[1] ?? filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    confirmImport: (
      id: string,
      data: { created: number; altered: number; skipped: number; failed: number; notes?: string },
    ) => api.post<any>(`/tally/batches/${id}/confirm-import`, data).then(camelizeResponse),
    retryBatch: (id: string) =>
      api.post<any>(`/tally/batches/${id}/retry`, {}).then(camelizeResponse),
    reverseImportParse: (xml: string, importType = "all") =>
      api.post<any>("/tally/reverse-import/parse", { xml, importType }).then(camelizeResponse),
    reverseImportCommit: (xml: string, createMissingMasters = true, importType = "all") =>
      api
        .post<any>("/tally/reverse-import/commit", { xml, createMissingMasters, importType })
        .then(camelizeResponse),
    reverseImportFetchEwayBill: (invoiceId: string, ewbNumber?: string | null) =>
      api
        .post<any>("/tally/reverse-import/eway-bill", { invoiceId, ewbNumber })
        .then(camelizeResponse),
    instructions: () => api.get<any>("/tally/instructions").then(camelizeResponse),
  },

  // CRM
  crm: {
    leads: {
      list: () => api.get<any[]>("/crm/leads"),
      create: (data: any) => api.post<any>("/crm/leads", data),
      update: (id: string, data: any) => api.put<any>(`/crm/leads/${id}`, data),
      delete: (id: string) => api.delete(`/crm/leads/${id}`),
    },
    opportunities: {
      list: () => api.get<any[]>("/crm/opportunities"),
      create: (data: any) => api.post<any>("/crm/opportunities", data),
      update: (id: string, data: any) => api.put<any>(`/crm/opportunities/${id}`, data),
      delete: (id: string) => api.delete(`/crm/opportunities/${id}`),
    },
    activities: {
      list: () => api.get<any[]>("/crm/activities"),
      create: (data: any) => api.post<any>("/crm/activities", data),
      update: (id: string, data: any) => api.put<any>(`/crm/activities/${id}`, data),
      delete: (id: string) => api.delete(`/crm/activities/${id}`),
    },
  },

  // Dashboard
  dashboard: () => api.get<any>("/dashboard"),

  // Command Centre (WH-TECH-05) — one bounded dashboard read.
  commandSummary: {
    get: (opts?: { area?: string; limit?: number }) =>
      api.get<any>(`/command-summary${toQuery(opts)}`).then(camelizeResponse),
  },

  // Forecast
  forecast: () => api.get<any>("/forecast"),

  // Forecast Variables (persisted snapshots from backend)
  forecastVariables: {
    list: () =>
      api.get<{
        computedDate: string | null;
        wasRecomputed: boolean;
        snapshots: any[];
        products: any[];
      }>("/forecast-variables"),
    recompute: () =>
      api.post<{ computedDate: string; count: number; message: string }>(
        "/forecast-variables/recompute",
      ),
  },

  // NOA
  noa: {
    get: (token: string) => api.get<any>(`/noa/${token}`),
    respond: (token: string, decision: string, comments?: string) =>
      api.post(`/noa/${token}/respond`, { decision, comments }),
  },

  // Reminder Logs & Manual Reminders
  reminderLogs: {
    // The Reminders screen reads camelCase fields (sentAt, invoiceNumber, ...).
    list: () => api.get<any[]>("/reminder-logs").then(camelizeResponse),
    retry: (id: string) => api.post<{ message: string }>(`/reminder-logs/${id}/retry`),
  },
  reminders: {
    send: (invoiceId: string) => api.post<any>(`/invoices/${invoiceId}/send-reminder`),
    sendPurchase: (invoiceId: string) =>
      api.post<any>(`/purchase-invoices/${invoiceId}/send-reminder`),
    runAll: () => api.post<any>("/reminders/run"),
    // Automatic reminders: on/off master switch + due-date schedule (any admin).
    settings: {
      get: () => api.get<any>("/reminder-settings"),
      update: (data: { enabled?: boolean; scheduleDays?: number[]; sendToCustomer?: boolean }) =>
        api.put<any>("/reminder-settings", data),
    },
  },

  // Submissions (Visits, Travel, Expenses, Leave)
  submissions: {
    list: (type?: string) => api.get<any[]>(`/submissions${type ? `?type=${type}` : ""}`),
    create: (data: { type: string; data: any }) => api.post<any>("/submissions", data),
    update: (id: string, data: any) => api.put<any>(`/submissions/${id}`, data),
    delete: (id: string) => api.delete(`/submissions/${id}`),
  },

  // Reporting Manager: Team Requests
  requests: {
    list: (type?: string) => api.get<any[]>(`/requests${type ? `?type=${type}` : ""}`),
    updateStatus: (id: string, status: string) => api.put(`/requests/${id}/status`, { status }),
  },

  // User Progress (for reporting managers)
  userProgress: () => api.get<any>("/user-progress"),

  // Admin
  admin: {
    users: () => api.get<any[]>("/admin/users"),
    createUser: (data: {
      email: string;
      password: string;
      contactName?: string;
      role: string;
      managerId?: string;
    }) => api.post<any>("/admin/users/create", data),
    updateRole: (userId: string, role: string, add: boolean) =>
      api.put("/admin/users/role", { userId, role, add }),
    deleteUser: (userId: string) => api.delete<any>(`/admin/users/${userId}`),
    listManagers: () => api.get<any[]>("/admin/users/managers"),
    assignManager: (userId: string, managerId: string | null) =>
      api.put(`/admin/users/${userId}/assign-manager`, { managerId }),
    getReports: (managerId: string) => api.get<any[]>(`/admin/users/${managerId}/reports`),
    getUser: (id: string) => api.get<any>(`/users/${id}`),
  },

  // Cash Flow & Treasury
  cashFlow: {
    // Settings
    settings: {
      get: async () => normalizeCashFlowResponse(await api.get<any>("/cash-flow/settings")),
      update: (data: any) => api.put<any>("/cash-flow/settings", data),
    },
    // Cash Accounts
    accounts: {
      list: () => api.get<any[]>("/cash-accounts"),
      get: (id: string) => api.get<any>(`/cash-accounts/${id}`),
      create: (data: any) => api.post<any>("/cash-accounts", data),
      update: (id: string, data: any) => api.put<any>(`/cash-accounts/${id}`, data),
      delete: (id: string) => api.delete(`/cash-accounts/${id}`),
      reconcile: (id: string, data: { actualBalance: number; notes?: string }) =>
        api.post<any>(`/cash-accounts/${id}/reconcile`, data),
    },
    // Expected Inflows
    inflows: {
      list: () => api.get<any[]>("/cash-flow/inflows"),
      get: (id: string) => api.get<any>(`/cash-flow/inflows/${id}`),
      create: (data: any) => api.post<any>("/cash-flow/inflows", data),
      update: (id: string, data: any) => api.put<any>(`/cash-flow/inflows/${id}`, data),
      delete: (id: string) => api.delete(`/cash-flow/inflows/${id}`),
    },
    // Expected Outflows
    outflows: {
      list: () => api.get<any[]>("/cash-flow/outflows"),
      get: (id: string) => api.get<any>(`/cash-flow/outflows/${id}`),
      create: (data: any) => api.post<any>("/cash-flow/outflows", data),
      update: (id: string, data: any) => api.put<any>(`/cash-flow/outflows/${id}`, data),
      delete: (id: string) => api.delete(`/cash-flow/outflows/${id}`),
    },
    // Purchase Commitments
    commitments: {
      list: async () => normalizeCashFlowResponse(await api.get<any[]>("/cash-flow/commitments")),
      create: (data: any) => api.post<any>("/cash-flow/commitments", data),
      update: (id: string, data: any) => api.put<any>(`/cash-flow/commitments/${id}`, data),
      delete: (id: string) => api.delete(`/cash-flow/commitments/${id}`),
    },
    // Uninvoiced Purchase Orders (POs without a linked Purchase Invoice)
    uninvoicedPos: {
      list: async () =>
        normalizeCashFlowResponse(await api.get<any[]>("/cash-flow/uninvoiced-pos")),
    },
    plannedPos: {
      list: async () => normalizeCashFlowResponse(await api.get<any[]>("/cash-flow/planned-pos")),
    },
    // Recurring Expenses
    recurring: {
      list: () => api.get<any[]>("/cash-flow/recurring"),
      create: (data: any) => api.post<any>("/cash-flow/recurring", data),
      update: (id: string, data: any) => api.put<any>(`/cash-flow/recurring/${id}`, data),
      delete: (id: string) => api.delete(`/cash-flow/recurring/${id}`),
    },
    // Marketplace Settlements
    settlements: {
      list: () => api.get<any[]>("/cash-flow/settlements"),
      create: (data: any) => api.post<any>("/cash-flow/settlements", data),
      update: (id: string, data: any) => api.put<any>(`/cash-flow/settlements/${id}`, data),
      delete: (id: string) => api.delete(`/cash-flow/settlements/${id}`),
    },
    // Marketplace Demo: e-commerce order -> demo SO, payment -> demo invoice
    marketplaceDemo: {
      listOrders: () => api.get<any[]>("/marketplace-demo/orders"),
      createOrder: (data: any) => api.post<any>("/marketplace-demo/orders", data),
      recordPayment: (id: string) => api.post<any>(`/marketplace-demo/orders/${id}/payment`, {}),
      listInvoices: () => api.get<any[]>("/marketplace-demo/invoices"),
    },
    // Forecast
    forecast: {
      get: (mode?: string, view?: string) => {
        const params = new URLSearchParams();
        if (mode) params.set("mode", mode);
        if (view) params.set("view", view);
        const qs = params.toString();
        return api
          .get<any>(`/cash-flow/forecast${qs ? `?${qs}` : ""}`)
          .then(normalizeCashFlowResponse);
      },
      daily: (view?: string) =>
        api
          .get<any>(`/cash-flow/forecast/daily${view ? `?view=${view}` : ""}`)
          .then(normalizeCashFlowResponse),
      weekly: (view?: string) =>
        api
          .get<any>(`/cash-flow/forecast/weekly${view ? `?view=${view}` : ""}`)
          .then(normalizeCashFlowResponse),
      monthly: (view?: string) =>
        api
          .get<any>(`/cash-flow/forecast/monthly${view ? `?view=${view}` : ""}`)
          .then(normalizeCashFlowResponse),
    },
    // Traceability
    trace: (sourceType: string, sourceId: string) =>
      api.get<any>(`/cash-flow/trace/${sourceType}/${sourceId}`),
    // Dashboard Summary
    summary: async () => normalizeCashFlowResponse(await api.get<any>("/cash-flow/summary")),
    // GST Collection ledger (per-invoice GST across all sales invoices)
    gstCollection: {
      list: async () => normalizeCashFlowResponse(await api.get<any>("/cash-flow/gst-collection")),
    },
  },

  // Reports module (portfolio-wide; see backend/src/routes/reports.ts)
  reports: {
    // Server-paginated reports — return { data, total, total_pages, page, limit }
    salesInvoices: (params?: Record<string, any>) =>
      api.get<any>(`/reports/sales-invoices${toQuery(params)}`),
    purchaseInvoices: (params?: Record<string, any>) =>
      api.get<any>(`/reports/purchase-invoices${toQuery(params)}`),
    aging: (params?: Record<string, any>) => api.get<any>(`/reports/aging${toQuery(params)}`),
    // Full-set reports — return arrays
    proformas: (params?: Record<string, any>) =>
      api.get<any[]>(`/reports/proformas${toQuery(params)}`),
    debtors: () => api.get<any[]>("/reports/debtors"),
    suppliers: () => api.get<any[]>("/reports/suppliers"),
    advances: (params?: Record<string, any>) =>
      api.get<any[]>(`/reports/advances${toQuery(params)}`),
    expenses: (params?: Record<string, any>) =>
      api.get<any[]>(`/reports/expenses${toQuery(params)}`),
    inventory: () => api.get<any[]>("/reports/inventory"),
    // Dedicated views
    portfolio: () => api.get<any>("/reports/portfolio"),
    balanceSheet: (asOf?: string) =>
      api.get<any>(`/reports/balance-sheet${asOf ? `?as_of=${encodeURIComponent(asOf)}` : ""}`),
    profitLoss: (from?: string, to?: string) =>
      api.get<any>(`/reports/profit-loss${toQuery({ from, to })}`),
    // Shared filter options
    buyers: () => api.get<any[]>("/reports/buyers"),
  },

  // E-Way Bill
  ewayBill: {
    list: (status?: string) => api.get<any[]>(`/eway-bills${status ? `?status=${status}` : ""}`),
    get: (id: string) => api.get<any>(`/eway-bills/${id}`),
    getByDispatch: (dispatchId: string) => api.get<any>(`/eway-bills/dispatch/${dispatchId}`),
    generate: (data: {
      dispatchId: string;
      supplierGstin?: string;
      recipientGstin?: string;
      distance?: number;
      transportMode?: string;
      vehicleNumber?: string;
      transporterGstin?: string;
      transporterName?: string;
    }) => api.post<any>("/eway-bills", data),
    updateVehicle: (
      id: string,
      data: {
        vehicleNumber: string;
        fromPlace?: string;
        fromState?: number;
        transportMode?: string;
        reasonCode?: string;
        reasonRemarks?: string;
      },
    ) => api.post<any>(`/eway-bills/${id}/vehicle`, data),
    cancel: (id: string, data: { reason: string; remarks: string }) =>
      api.post<any>(`/eway-bills/${id}/cancel`, data),
    extend: (
      id: string,
      data?: { remainingDistance?: number; reason?: string; remarks?: string },
    ) => api.post<any>(`/eway-bills/${id}/extend`, data || {}),
    sync: (id: string) => api.post<any>(`/eway-bills/${id}/sync`, {}),
  },

  // Bank reconciliation: match bank statement entries to invoices (credits →
  // sales, debits → purchase) by UTR / invoice number / party + amount, then
  // record the confirmed lines as payments. Responses are camelized back.
  bankReconciliation: {
    reconcile: (
      entries: Array<{
        id?: string;
        date?: string;
        description?: string;
        amount?: number;
        type?: "credit" | "debit";
        reference?: string;
      }>,
    ) =>
      api.post<any>("/bank-reconciliation/reconcile", { entries }).then(
        (res) =>
          camelizeResponse(res) as {
            totalEntries: number;
            matchedCount: number;
            partialCount: number;
            unmatchedCount: number;
            alreadyAppliedCount: number;
            matches: Array<{
              entryId: string;
              entryDate: string;
              narration: string;
              entryAmount: number;
              entryType: "credit" | "debit";
              matchedInvoiceId: string | null;
              matchedInvoiceNumber: string | null;
              matchedInvoiceType: "sales" | "purchase" | null;
              partyName: string | null;
              invoiceTotal: number | null;
              invoiceBalance: number | null;
              detectedUtr: string | null;
              matchConfidence:
                "exact_utr" | "invoice_in_narration" | "amount_party_exact" | "unmatched";
              amountMatches: boolean;
              notes: string;
              applied: boolean;
            }>;
          },
      ),

    apply: (
      matches: Array<{
        entryId?: string;
        matchedInvoiceId: string | null;
        matchedInvoiceType: "sales" | "purchase" | null;
        entryAmount: number;
        entryDate?: string;
        detectedUtr?: string | null;
        narration?: string;
      }>,
    ) =>
      api.post<any>("/bank-reconciliation/apply", { matches }).then(
        (res) =>
          camelizeResponse(res) as {
            success: boolean;
            appliedCount: number;
            failedCount: number;
            results: Array<{
              entryId: string | null;
              invoiceId: string;
              invoiceNumber: string;
              invoiceType: string;
              status: "applied" | "failed";
              invoiceStatus: string | null;
              amountApplied: number;
              message: string;
              error?: string;
            }>;
          },
      ),
  },
};

export { api };
export default api;

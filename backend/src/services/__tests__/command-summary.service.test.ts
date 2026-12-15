import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mocks (must precede imports so vitest hoists them before module load) ──

const invoiceItems: any[] = [];
const purchaseInvoiceItems: any[] = [];
const productItems: any[] = [];
const movementItems: any[] = [];
const taskItems: any[] = [];
const tallyRecords: any[] = [];
const exceptionItems: any[] = [];
const syncItems: any[] = [];
const cashState: { value: any } = { value: { currentAvailableCash: 1000000, cashStatus: "GREEN" } };
let forcePartialEntity: string | null = null;

vi.mock("../../config.js", () => ({
  config: {
    commandCentre: {
      enabled: true,
      cacheTtlMs: 0,
      maxInvoiceItems: 100,
      maxPurchaseInvoiceItems: 100,
      maxProductItems: 100,
      maxStockMovementItems: 100,
      maxTaskItems: 100,
      maxActions: 50,
    },
  },
}));

vi.mock("../../dynamodb.js", () => ({
  queryByGSI1: vi.fn(async (_clientId: string, opts: any) => {
    const entityType = opts.entityType;
    let source: any[];
    if (entityType === "Invoice") source = invoiceItems;
    else if (entityType === "PurchaseInvoice") source = purchaseInvoiceItems;
    else if (entityType === "Product") source = productItems;
    else if (entityType === "StockMovement") source = movementItems;
    else source = [];
    const limit = opts.limit ?? 50;
    const items = source.slice(0, limit);
    return {
      items,
      lastKey: source.length > limit || entityType === forcePartialEntity ? { last: true } : undefined,
    };
  }),
  scanByType: vi.fn(async () => ({ items: [], lastKey: undefined })),
}));

vi.mock("../../models/invoice.js", () => ({
  balanceOutstanding: (inv: any) => {
    const amount = Number(inv.amount ?? 0);
    const received = Number(inv.amountReceived ?? 0);
    return amount - received;
  },
}));

vi.mock("../../models/purchase-invoice.js", () => ({}));

vi.mock("../../models/workflow-task.js", () => ({
  listOpen: vi.fn(async (_clientId?: string) => Promise.resolve([...taskItems])),
}));

vi.mock("../../models/tally.js", () => ({
  listBatchSummaries: vi.fn(async () => Promise.resolve([{ generatedAt: "2024-01-01T00:00:00Z" }])),
  listExportRecords: vi.fn(async () => Promise.resolve(tallyRecords)),
}));

vi.mock("../../models/marketplace-amazon-exception.js", () => ({
  list: vi.fn(async () => Promise.resolve(exceptionItems)),
}));

vi.mock("../../models/marketplace-amazon-sync-status.js", () => ({
  list: vi.fn(async () => Promise.resolve(syncItems)),
}));

vi.mock("../cash-flow-engine.js", () => ({
  getSummary: vi.fn(async () => Promise.resolve(cashState.value)),
}));

// ── Import AFTER mocks ─────────────────────────────────────────────────────

import { getCommandSummary } from "../command-summary.service.js";

// ── Helpers ────────────────────────────────────────────────────────────────

function resetAll() {
  invoiceItems.length = 0;
  purchaseInvoiceItems.length = 0;
  productItems.length = 0;
  movementItems.length = 0;
  taskItems.length = 0;
  tallyRecords.length = 0;
  exceptionItems.length = 0;
  syncItems.length = 0;
  cashState.value = { currentAvailableCash: 1000000, cashStatus: "GREEN" };
  forcePartialEntity = null;
}

beforeEach(() => {
  resetAll();
});

// Unique limit per call prevents module-level cache collisions between tests.
let cacheSeq = 1000;

async function callSummary(roles: string[] = ["factor_admin"], opts: any = {}) {
  const limit = opts.limit ?? cacheSeq++;
  return getCommandSummary({
    clientId: "client-1",
    roles,
    tallyClientId: "client-1",
    limit,
    area: opts.area,
  });
}

describe("command-summary.service — metric definitions", () => {
  it("computes receivables overdue from open invoices past due date", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

    invoiceItems.push(
      { id: "inv-1", status: "open", dueDate: yesterday, amount: 1000, amountReceived: 200 },
      { id: "inv-2", status: "open", dueDate: tomorrow, amount: 5000, amountReceived: 0 },
      { id: "inv-3", status: "paid", dueDate: yesterday, amount: 999999, amountReceived: 999999 },
    );

    const summary = await callSummary();

    expect(summary.kpis.receivables.overdueCount).toBe(1);
    expect(summary.kpis.receivables.overdueTotal).toBe(800);
    expect(summary.kpis.receivables.total).toBe(5800);
    expect(summary.kpis.receivables.count).toBe(2);
    expect(summary.kpis.receivables.partial).toBe(false);
  });

  it("computes payables due from open purchase invoices due today or earlier", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

    purchaseInvoiceItems.push(
      { id: "pi-1", status: "open", dueDate: yesterday, balanceDue: 1000, amount: 1000, amountPaid: 0, creditAdjusted: 0 },
      { id: "pi-2", status: "open", dueDate: today, balanceDue: 500, amount: 500, amountPaid: 0, creditAdjusted: 0 },
      { id: "pi-3", status: "open", dueDate: tomorrow, balanceDue: 300, amount: 300, amountPaid: 0, creditAdjusted: 0 },
      { id: "pi-4", status: "paid", dueDate: yesterday, balanceDue: 0, amount: 100, amountPaid: 100, creditAdjusted: 0 },
    );

    const summary = await callSummary();

    expect(summary.kpis.payables.dueCount).toBe(2);
    expect(summary.kpis.payables.dueTotal).toBe(1500);
    expect(summary.kpis.payables.overdueCount).toBe(1);
    expect(summary.kpis.payables.overdueTotal).toBe(1000);
    expect(summary.kpis.payables.total).toBe(1800);
    expect(summary.kpis.payables.partial).toBe(false);
  });

  it("cash available comes from CashFlowEngine and marks partial when unavailable", async () => {
    cashState.value = null;
    const summary = await callSummary(["factor_admin"], { limit: 10 });
    expect(summary.kpis.availableCash.value).toBe(0);
    expect(summary.kpis.availableCash.partial).toBe(true);

    cashState.value = { currentAvailableCash: 1234567.89, cashStatus: "GREEN" };
    const summary2 = await callSummary(["factor_admin"], { limit: 20 });
    expect(summary2.kpis.availableCash.value).toBe(1234567.89);
    expect(summary2.kpis.availableCash.partial).toBe(false);
  });
});

describe("command-summary.service — action dedup (each issue appears once)", () => {
  it("deduplicates duplicate workflow tasks for the same document", async () => {
    const today = new Date().toISOString().slice(0, 10);
    taskItems.push(
      { id: "t-1", docType: "sales_order", docId: "so-1", docNumber: "SO-100", counterparty: "Acme", status: "pending", ownerRole: "sales", requiredAction: "Confirm order", dueDate: today, priority: "high", createdAt: new Date().toISOString() },
      { id: "t-2", docType: "sales_order", docId: "so-1", docNumber: "SO-100", counterparty: "Acme", status: "pending", ownerRole: "sales", requiredAction: "Confirm order", dueDate: today, priority: "high", createdAt: new Date().toISOString() },
    );

    const summary = await callSummary(["factor_admin"]);
    const so100 = summary.actions.filter((a) => a.documentNumber === "SO-100");
    expect(so100.length).toBe(1);
  });
});

describe("command-summary.service — persona area filtering", () => {
  it("sales_rep sees only Sales area actions", async () => {
    taskItems.push(
      { id: "t-1", docType: "sales_order", docId: "so-1", docNumber: "SO-1", counterparty: "A", status: "p", ownerRole: "sales", requiredAction: "x", dueDate: null, priority: "high", createdAt: new Date().toISOString() },
      { id: "t-2", docType: "purchase_order", docId: "po-1", docNumber: "PO-1", counterparty: "B", status: "p", ownerRole: "ops", requiredAction: "x", dueDate: null, priority: "high", createdAt: new Date().toISOString() },
    );

    const summary = await callSummary(["sales_rep"]);
    expect(summary.visibleAreas).toEqual(["Sales"]);
    for (const action of summary.actions) {
      expect(action.area).toBe("Sales");
    }
    expect(summary.actionCounts.Sales).toBeGreaterThan(0);
    expect(summary.actionCounts.Procurement).toBe(0);
  });

  it("operations sees Warehouse and Procurement only", async () => {
    taskItems.push(
      { id: "t-1", docType: "dispatch", docId: "d-1", docNumber: "D-1", counterparty: "A", status: "p", ownerRole: "warehouse", requiredAction: "x", dueDate: null, priority: "high", createdAt: new Date().toISOString() },
      { id: "t-2", docType: "purchase_order", docId: "po-1", docNumber: "PO-1", counterparty: "B", status: "p", ownerRole: "ops", requiredAction: "x", dueDate: null, priority: "high", createdAt: new Date().toISOString() },
    );

    const summary = await callSummary(["operations"]);
    expect(summary.visibleAreas).toEqual(["Warehouse", "Procurement"]);
    const areas = new Set(summary.actions.map((a) => a.area));
    expect([...areas].sort()).toEqual(["Procurement", "Warehouse"]);
  });
});

describe("command-summary.service — partial flags", () => {
  it("marks receivables partial when invoice read is capped", async () => {
    forcePartialEntity = "Invoice";
    const summary = await callSummary();
    expect(summary.kpis.receivables.partial).toBe(true);
  });

  it("marks actions partial when inventory read is incomplete", async () => {
    forcePartialEntity = "Product";
    const summary = await callSummary(["factor_admin"]);
    expect(summary.kpis.inventory.partial).toBe(true);
  });
});

describe("command-summary.service — health status", () => {
  it("is Healthy when no reasons and cash green", async () => {
    const summary = await callSummary(["factor_admin"]);
    expect(summary.health.status).toBe("Healthy");
  });

  it("is Attention when there are overdue receivables", async () => {
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    invoiceItems.push({ id: "inv-1", status: "open", dueDate: yesterday, amount: 1000, amountReceived: 0 });
    const summary = await callSummary(["factor_admin"]);
    expect(summary.health.status).toBe("Attention");
    expect(summary.health.reasons.some((r) => r.includes("overdue receivable"))).toBe(true);
  });
});

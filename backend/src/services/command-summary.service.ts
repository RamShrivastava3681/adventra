/**
 * Command Centre summary service (WH-TECH-05).
 *
 * One bounded, read-only aggregation for the dashboard. It never returns full
 * entity tables: it returns KPI totals/counts plus a small, ordered list of
 * next actions. Detail data remains on the existing workbench endpoints.
 *
 * All reads are capped. When a cap is reached the affected section is marked
 * `partial: true` and the UI displays "Not available" rather than a guessed
 * number (as required by the brief).
 */
import * as db from "../dynamodb.js";
import { config } from "../config.js";
import * as Invoice from "../models/invoice.js";
import * as PurchaseInvoice from "../models/purchase-invoice.js";
import * as WorkflowTask from "../models/workflow-task.js";
import * as Tally from "../models/tally.js";
import * as AmazonException from "../models/marketplace-amazon-exception.js";
import * as AmazonSync from "../models/marketplace-amazon-sync-status.js";
import * as CashFlowEngine from "./cash-flow-engine.js";

export type CommandArea =
  | "Sales"
  | "Procurement"
  | "Warehouse"
  | "Finance"
  | "Tally"
  | "Marketplace";

export type CommandPriority = "Critical" | "High" | "Medium" | "Normal";

export interface CommandAction {
  id: string;
  area: CommandArea;
  documentType: string;
  documentId: string;
  stage: string | null;
  documentNumber: string | null;
  counterparty: string | null;
  status: string | null;
  owner: string;
  nextAction: string;
  dueDate: string | null;
  priority: CommandPriority;
  ageDays: number;
  linkedDocs: Array<{ type: string; id: string; number: string | null }>;
}

export interface CommandSummary {
  asOf: string;
  role: string;
  visibleAreas: CommandArea[];
  health: { status: "Healthy" | "Attention" | "Critical"; reasons: string[] };
  lastRefresh: Record<string, string | null>;
  kpis: {
    availableCash: { value: number; partial: boolean };
    receivables: {
      total: number;
      count: number;
      overdueTotal: number;
      overdueCount: number;
      partial: boolean;
    };
    payables: {
      total: number;
      count: number;
      overdueTotal: number;
      overdueCount: number;
      partial: boolean;
    };
    salesPending: { count: number; value: number };
    purchasePending: { count: number };
    inventory: { outOfStock: number; lowStock: number; skuCount: number; partial: boolean };
    tally: { awaitingExport: number; needsReview: number; failed: number; partial: boolean };
    irn: { pending: number };
    ewayBill: { pending: number };
    marketplace: { openExceptions: number; critical: number; partial: boolean };
  };
  actions: CommandAction[];
  actionCounts: Record<CommandArea, number>;
}

const WF_LABELS: Record<string, string> = {
  sales_order: "Sales Order",
  sales_invoice: "Sales Invoice",
  proforma: "Proforma",
  purchase_order: "Purchase Order",
  purchase_invoice: "Purchase Invoice",
  payment: "Payment",
  grn: "GRN",
  dispatch: "Dispatch",
};

const PERSONA: Record<string, { role: string; areas: CommandArea[] }> = {
  sales_rep: { role: "sales", areas: ["Sales"] },
  operations: { role: "operations", areas: ["Warehouse", "Procurement"] },
  treasury: { role: "finance", areas: ["Finance", "Tally", "Marketplace"] },
  checker: { role: "checker", areas: ["Sales", "Procurement", "Warehouse", "Finance"] },
  factor_admin: {
    role: "administrator",
    areas: ["Sales", "Procurement", "Warehouse", "Finance", "Tally", "Marketplace"],
  },
  super_admin: {
    role: "administrator",
    areas: ["Sales", "Procurement", "Warehouse", "Finance", "Tally", "Marketplace"],
  },
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function todayYMD(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgo(date: string | null | undefined): number {
  if (!date) return 0;
  const t = Date.parse(String(date).slice(0, 10));
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((Date.now() - t) / 86_400_000));
}

function priorityOf(p: string | null | undefined): CommandPriority {
  const v = String(p ?? "").toLowerCase();
  if (v === "urgent" || v === "critical") return "Critical";
  if (v === "high") return "High";
  if (v === "low") return "Normal";
  return "Medium";
}

const PRIORITY_RANK: Record<CommandPriority, number> = {
  Critical: 0,
  High: 1,
  Medium: 2,
  Normal: 3,
};

/** Map a workflow task to its operational area. */
export function areaForTask(task: {
  docType?: string | null;
  doc_type?: string | null;
  stage?: string | null;
  requiredAction?: string | null;
  required_action?: string | null;
}): CommandArea {
  const stage = String(task.stage ?? "").toLowerCase();
  const action = String(task.requiredAction ?? task.required_action ?? "").toLowerCase();
  if (/irn|eway|ewb|tally/.test(stage) || /irn|eway|ewb|tally/.test(action)) return "Tally";
  const docType = String(task.docType ?? task.doc_type ?? "");
  switch (docType) {
    // Amazon Easy Ship lifecycle (plan v1.3 §14): warehouse and dispatch work, finance work, ecommerce work.
    case "marketplace_order":
    case "marketplace_return":
      return /sku_mapping/.test(stage) ? "Marketplace" : "Warehouse";
    case "marketplace_dispatch":
      return /manual|exception/.test(stage) ? "Marketplace" : "Warehouse";
    case "marketplace_invoice":
    case "marketplace_credit_note":
    case "marketplace_settlement":
      return "Finance";
    case "marketplace_packing_slip":
      return /verify/.test(stage) ? "Warehouse" : "Marketplace";
    case "marketplace_cancellation":
      return "Marketplace";
    case "sales_order":
    case "proforma":
      return "Sales";
    case "sales_invoice":
      return /payment|utr|receiv/.test(stage + action) ? "Finance" : "Sales";
    case "purchase_order":
    case "purchase_invoice":
      return "Procurement";
    case "grn":
    case "dispatch":
      return "Warehouse";
    case "payment":
      return "Finance";
    default:
      return "Finance";
  }
}

async function readBounded(
  entityType: string,
  clientId: string | undefined,
  maxItems: number,
): Promise<{ items: any[]; partial: boolean }> {
  if (clientId) {
    const page = await db.queryByGSI1(clientId, {
      entityType,
      limit: maxItems + 1,
      reverse: true,
    });
    const items = page.items as any[];
    return {
      items: items.slice(0, maxItems),
      partial: items.length > maxItems || Boolean(page.lastKey),
    };
  }
  try {
    const items = (await db.scanByType(entityType, {
      maxItems,
      pageSize: 500,
    })) as any[];
    return { items, partial: false };
  } catch {
    // DynamoReadLimitError: the dataset is larger than the summary budget.
    return { items: [], partial: true };
  }
}

function personaForRoles(roles: string[]): { role: string; areas: CommandArea[] } {
  if (roles.includes("factor_admin") || roles.includes("super_admin")) return PERSONA.factor_admin;
  for (const role of ["treasury", "operations", "sales_rep", "checker"]) {
    if (roles.includes(role)) return PERSONA[role];
  }
  return { role: "client", areas: ["Sales", "Procurement", "Warehouse", "Finance", "Tally", "Marketplace"] };
}

interface CacheEntry {
  expiresAt: number;
  value: CommandSummary;
}

const cache = new Map<string, CacheEntry>();

function cacheKey(
  clientId: string | undefined,
  roles: string[],
  area: string | undefined,
  limit: number,
): string {
  return `${clientId ?? "portfolio"}|${roles.slice().sort().join(",")}|${area ?? "all"}|${limit}`;
}

/**
 * Build the Command Centre summary.
 *
 * @param clientId   Effective list scope (undefined = shared portfolio).
 * @param roles      Signed-in user's roles (drives persona + visible areas).
 * @param tallyClientId Client id used for Tally / Amazon per-client stores.
 * @param limit      Max action rows (capped).
 */
export async function getCommandSummary(opts: {
  clientId?: string;
  roles: string[];
  tallyClientId?: string;
  limit?: number;
  area?: CommandArea;
}): Promise<CommandSummary> {
  const maxActions = Math.min(
    config.commandCentre.maxActions,
    Math.max(1, opts.limit ?? 10),
  );
  const key = cacheKey(opts.clientId, opts.roles, opts.area, maxActions);
  const ttl = config.commandCentre.cacheTtlMs;
  if (ttl > 0) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
  }

  const clientId = opts.clientId;
  const tallyClientId = opts.tallyClientId ?? "";

  const [invoicePage, purchasePage, productPage, movementPage, tasks, tallyData, exceptionData, syncData, cash] =
    await Promise.all([
      readBounded("Invoice", clientId, config.commandCentre.maxInvoiceItems),
      readBounded("PurchaseInvoice", clientId, config.commandCentre.maxPurchaseInvoiceItems),
      readBounded("Product", clientId, config.commandCentre.maxProductItems),
      readBounded("StockMovement", clientId, config.commandCentre.maxStockMovementItems),
      WorkflowTask.listOpen(clientId).catch(() => [] as WorkflowTask.WorkflowTask[]),
      loadTally(tallyClientId),
      loadMarketplace(tallyClientId),
      loadMarketplaceSync(tallyClientId),
      CashFlowEngine.getSummary(undefined).catch(() => null),
    ]);

  const today = todayYMD();

  // ── Receivables: open invoice balances (amount − amount received) ─────────
  const receivables = { total: 0, count: 0, overdueTotal: 0, overdueCount: 0 };
  for (const inv of invoicePage.items as Invoice.Invoice[]) {
    const status = String(inv.status ?? "");
    if (["paid", "cancelled", "rejected"].includes(status)) continue;
    const balance = Invoice.balanceOutstanding(inv);
    if (balance <= 0.005) continue;
    receivables.total = round2(receivables.total + balance);
    receivables.count += 1;
    if (inv.dueDate && String(inv.dueDate).slice(0, 10) < today) {
      receivables.overdueTotal = round2(receivables.overdueTotal + balance);
      receivables.overdueCount += 1;
    }
  }

  // ── Payables: open purchase-invoice balances ──────────────────────────────
  const payables = { total: 0, count: 0, overdueTotal: 0, overdueCount: 0 };
  for (const pi of purchasePage.items as PurchaseInvoice.PurchaseInvoice[]) {
    const status = String(pi.status ?? "");
    if (["paid", "cancelled"].includes(status)) continue;
    const balance = round2(
      Number(pi.balanceDue) ||
        Math.max(0, Number(pi.amount) - Number(pi.amountPaid) - Number(pi.creditAdjusted)),
    );
    if (balance <= 0.005) continue;
    payables.total = round2(payables.total + balance);
    payables.count += 1;
    if (pi.dueDate && String(pi.dueDate).slice(0, 10) < today) {
      payables.overdueTotal = round2(payables.overdueTotal + balance);
      payables.overdueCount += 1;
    }
  }

  // ── Inventory: live stock vs reorder level ────────────────────────────────
  const stockByProduct = new Map<string, number>();
  let latestMovement: string | null = null;
  for (const m of movementPage.items as any[]) {
    if ((m.status ?? "confirmed") !== "confirmed") continue;
    const pid = String(m.productId ?? m.product_id ?? "");
    if (!pid) continue;
    const sign = m.direction === "in" ? 1 : -1;
    stockByProduct.set(pid, (stockByProduct.get(pid) ?? 0) + sign * Number(m.quantity || 0));
    const stamp = m.updatedAt ?? m.createdAt ?? m.updated_at ?? m.created_at ?? null;
    if (stamp && (!latestMovement || stamp > latestMovement)) latestMovement = stamp;
  }
  const inventoryAlerts: Array<{
    id: string;
    sku: string;
    name: string;
    stock: number;
    reorderLevel: number;
    status: "Out of Stock" | "Low Stock";
  }> = [];
  let activeProducts = 0;
  const inventoryComplete = !productPage.partial && !movementPage.partial;
  for (const p of inventoryComplete ? (productPage.items as any[]) : []) {
    if (String(p.status ?? "active") !== "active") continue;
    activeProducts += 1;
    const pid = String(p.id);
    const stock = stockByProduct.get(pid) ?? 0;
    const reorder = Number(p.reorderLevel ?? p.reorder_level ?? 0) || 0;
    if (stock <= 0) {
      inventoryAlerts.push({ id: pid, sku: String(p.sku ?? "-"), name: String(p.name ?? ""), stock, reorderLevel: reorder, status: "Out of Stock" });
    } else if (reorder > 0 && stock <= reorder) {
      inventoryAlerts.push({ id: pid, sku: String(p.sku ?? "-"), name: String(p.name ?? ""), stock, reorderLevel: reorder, status: "Low Stock" });
    }
  }
  inventoryAlerts.sort((a, b) => a.stock - b.stock);
  const outOfStock = inventoryAlerts.filter((a) => a.status === "Out of Stock").length;
  const lowStock = inventoryAlerts.length - outOfStock;

  // ── Workflow tasks → next actions + pending counts ────────────────────────
  const actions: CommandAction[] = [];
  let salesPending = 0;
  let salesPendingValue = 0;
  let purchasePending = 0;
  let irnPending = 0;
  let ewayPending = 0;

  for (const t of tasks) {
    const area = areaForTask(t);
    const stage = String(t.stage ?? "");
    if (area === "Sales") {
      salesPending += 1;
      salesPendingValue += Number(t.amount || 0);
    } else if (area === "Procurement") {
      purchasePending += 1;
    }
    if (/irn/i.test(stage) || /irn/i.test(String(t.requiredAction ?? ""))) irnPending += 1;
    if (/eway|ewb/i.test(stage) || /eway|ewb/i.test(String(t.requiredAction ?? ""))) ewayPending += 1;

    actions.push({
      id: String(t.id),
      area,
      documentType: String(t.docType ?? ""),
      documentId: String(t.docId ?? ""),
      stage: stage || null,
      documentNumber: t.docNumber ?? null,
      counterparty: t.counterparty ?? null,
      status: t.docStatus ?? null,
      owner: String(t.ownerRole ?? "Operations").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      nextAction: String(t.requiredAction ?? "Review document"),
      dueDate: t.dueDate ?? null,
      priority: priorityOf(t.priority),
      ageDays: daysAgo(t.createdAt),
      linkedDocs: t.linkedDocs ?? [],
    });
  }

  // Inventory alerts become warehouse actions (top 5 only).
  for (const alert of inventoryAlerts.slice(0, 5)) {
    actions.push({
      id: `inventory-${alert.id}`,
      area: "Warehouse",
      documentType: "inventory",
      documentId: alert.id,
      stage: alert.status === "Out of Stock" ? "out_of_stock" : "low_stock",
      documentNumber: alert.sku,
      counterparty: alert.name,
      status: alert.status,
      owner: "Warehouse",
      nextAction: alert.status === "Out of Stock" ? "Reorder SKU" : "Raise replenishment",
      dueDate: null,
      priority: alert.status === "Out of Stock" ? "Critical" : "High",
      ageDays: 0,
      linkedDocs: [],
    });
  }

  // Marketplace exceptions become Marketplace actions.
  const openExceptions = exceptionData.filter(
    (e) => !["Resolved", "Closed"].includes(String(e.currentStatus)),
  );
  for (const ex of openExceptions) {
    actions.push({
      id: `marketplace-${ex.id}`,
      area: "Marketplace",
      documentType: "marketplace_exception",
      documentId: ex.id,
      stage: String(ex.errorReason ?? "exception"),
      documentNumber: ex.affectedOrder ?? null,
      counterparty: ex.affectedItem ?? ex.errorMessage ?? null,
      status: ex.currentStatus,
      owner: ex.responsibleUser || "Marketplace",
      nextAction: "Resolve exception",
      dueDate: null,
      priority: "High",
      ageDays: daysAgo(ex.createdAt),
      linkedDocs: [],
    });
  }

  actions.sort((a, b) => {
    const p = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (p !== 0) return p;
    const da = a.dueDate ?? "9999-12-31";
    const dbb = b.dueDate ?? "9999-12-31";
    if (da !== dbb) return da.localeCompare(dbb);
    return b.ageDays - a.ageDays;
  });

  // ── Persona + health ──────────────────────────────────────────────────────
  const persona = personaForRoles(opts.roles);
  const criticalExceptions = openExceptions.filter(
    (e) => String(e.errorReason ?? "").toLowerCase().includes("auth"),
  ).length;

  const reasons: string[] = [];
  if (receivables.overdueCount > 0)
    reasons.push(`${receivables.overdueCount} overdue receivable${receivables.overdueCount === 1 ? "" : "s"}`);
  if (payables.overdueCount > 0)
    reasons.push(`${payables.overdueCount} overdue payable${payables.overdueCount === 1 ? "" : "s"}`);
  if (outOfStock > 0) reasons.push(`${outOfStock} SKU${outOfStock === 1 ? "" : "s"} out of stock`);
  if (tallyData.kpis.failed > 0) reasons.push(`${tallyData.kpis.failed} Tally item${tallyData.kpis.failed === 1 ? "" : "s"} failed`);
  if (openExceptions.length > 0)
    reasons.push(`${openExceptions.length} marketplace exception${openExceptions.length === 1 ? "" : "s"}`);

  const cashStatus = String((cash as any)?.cashStatus ?? "").toUpperCase();
  let health: CommandSummary["health"]["status"] = "Healthy";
  if (cashStatus === "RED" || criticalExceptions > 0 || tallyData.kpis.failed > 0) health = "Critical";
  else if (reasons.length > 0) health = "Attention";

  const actionCounts: Record<CommandArea, number> = {
    Sales: 0,
    Procurement: 0,
    Warehouse: 0,
    Finance: 0,
    Tally: 0,
    Marketplace: 0,
  };
  for (const action of actions) {
    if (persona.areas.includes(action.area)) actionCounts[action.area] += 1;
  }

  const visibleActions = actions.filter(
    (a) => persona.areas.includes(a.area) && (!opts.area || a.area === opts.area),
  );

  const lastRefresh: Record<string, string | null> = {
    cash: null,
    tally: tallyData.lastRefresh,
    marketplace: syncData.lastRefresh,
    inventory: latestMovement,
  };
  const timestamps = Object.values(lastRefresh).filter((x): x is string => Boolean(x));
  lastRefresh.overall = timestamps.length
    ? timestamps.sort().slice(-1)[0]
    : null;

  const summary: CommandSummary = {
    asOf: new Date().toISOString(),
    role: persona.role,
    visibleAreas: persona.areas,
    health: { status: health, reasons },
    lastRefresh,
    kpis: {
      availableCash: {
        value: round2(Number((cash as any)?.currentAvailableCash ?? 0)),
        partial: !cash,
      },
      receivables: { ...receivables, partial: invoicePage.partial },
      payables: { ...payables, partial: purchasePage.partial },
      salesPending: { count: salesPending, value: round2(salesPendingValue) },
      purchasePending: { count: purchasePending },
      inventory: { outOfStock, lowStock, skuCount: activeProducts, partial: productPage.partial || movementPage.partial },
      tally: { ...tallyData.kpis, partial: tallyData.partial },
      irn: { pending: irnPending },
      ewayBill: { pending: ewayPending },
      marketplace: {
        openExceptions: openExceptions.length,
        critical: criticalExceptions,
        partial: exceptionData.length >= 500,
      },
    },
    actions: visibleActions.slice(0, maxActions),
    actionCounts,
  };

  if (ttl > 0) cache.set(key, { expiresAt: Date.now() + ttl, value: summary });
  return summary;
}

async function loadTally(clientId: string): Promise<{
  kpis: { awaitingExport: number; needsReview: number; failed: number };
  lastRefresh: string | null;
  partial: boolean;
}> {
  if (!clientId) return { kpis: { awaitingExport: 0, needsReview: 0, failed: 0 }, lastRefresh: null, partial: true };
  try {
    const [batches, records] = await Promise.all([
      Tally.listBatchSummaries(clientId, { limit: 200 }),
      Tally.listExportRecords(clientId),
    ]);
    const awaitingExport = records.filter((r) =>
      ["Ready", "Needs Review", "Validation Failed"].includes(String(r.status)),
    ).length;
    const needsReview = records.filter((r) => r.status === "Needs Review").length;
    const failed = records.filter((r) =>
      ["Failed", "Validation Failed"].includes(String(r.status)),
    ).length;
    return {
      kpis: { awaitingExport, needsReview, failed },
      lastRefresh: batches[0]?.generatedAt ?? null,
      partial: false,
    };
  } catch {
    return { kpis: { awaitingExport: 0, needsReview: 0, failed: 0 }, lastRefresh: null, partial: true };
  }
}

async function loadMarketplace(clientId: string): Promise<AmazonException.MarketplaceAmazonException[]> {
  if (!clientId) return [];
  try {
    return await AmazonException.list(clientId);
  } catch {
    return [];
  }
}

async function loadMarketplaceSync(clientId: string): Promise<{ lastRefresh: string | null }> {
  if (!clientId) return { lastRefresh: null };
  try {
    const rows = await AmazonSync.list(clientId);
    let latest: string | null = null;
    for (const row of rows) {
      const stamp = row.lastSuccessfulAt ?? row.lastSyncAt ?? row.lastAttemptedAt ?? null;
      if (stamp && (!latest || stamp > latest)) latest = stamp;
    }
    return { lastRefresh: latest };
  } catch {
    return { lastRefresh: null };
  }
}

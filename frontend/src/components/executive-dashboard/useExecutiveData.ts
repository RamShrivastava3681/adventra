import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import api from "@/lib/api-client";
import { taskTarget } from "@/lib/workflow-target";
import {
  arr,
  autoGranularity,
  bucketKeyForDate,
  buildBuckets,
  changePct,
  comparisonToGranularity,
  daysPast,
  fmtFull,
  humanize,
  invoiceDate,
  invoiceOutstanding,
  invoicePaymentDate,
  invoiceReceived,
  invoiceValue,
  isLiveInvoice,
  isLivePurchase,
  num,
  pick,
  previousRange,
  purchaseDate,
  purchaseOutstanding,
  purchasePaymentDate,
  purchaseValue,
  resolveDateRange,
  str,
  todayYmd,
  type ApiRow,
  type ComparisonGranularity,
  type DatePreset,
  type DateRange,
  type Granularity,
} from "./dashboard-utils";

function rows(value: unknown, resource: string): ApiRow[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error(`Invalid ${resource} response.`);
  return value.filter((item) => typeof item === "object" && item !== null) as ApiRow[];
}

function inRange(value: unknown, from: string, to: string): boolean {
  const date = str(value).slice(0, 10);
  return Boolean(date) && date >= from && date <= to;
}

function sum<T>(items: T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

function flowTotals(invoices: ApiRow[], purchases: ApiRow[], from: string, to: string) {
  const periodInvoices = invoices.filter(
    (invoice) => isLiveInvoice(invoice) && inRange(invoiceDate(invoice), from, to),
  );
  const periodPurchases = purchases.filter(
    (invoice) => isLivePurchase(invoice) && inRange(purchaseDate(invoice), from, to),
  );
  const revenue = sum(periodInvoices, invoiceValue);
  const purchasesTotal = sum(periodPurchases, purchaseValue);
  const grossProfit = revenue - purchasesTotal;
  return {
    revenue,
    purchases: purchasesTotal,
    grossProfit,
  };
}

function expenseDate(expense: ApiRow): string {
  return str(pick(expense, "expenseDate", "expense_date", "createdAt", "created_at")).slice(0, 10);
}

function expenseAmount(expense: ApiRow): number {
  return num(pick(expense, "amount"));
}

function expensesInRange(expenses: ApiRow[], from: string, to: string): number {
  return sum(
    expenses.filter((expense) => inRange(expenseDate(expense), from, to)),
    expenseAmount,
  );
}

function invoiceOutstandingAt(invoice: ApiRow, asOf: string): number {
  if (!isLiveInvoice(invoice)) return 0;
  const issueDate = invoiceDate(invoice);
  if (!issueDate || issueDate > asOf) return 0;
  const status = str(pick(invoice, "status")).toLowerCase();
  const paymentDate = invoicePaymentDate(invoice);
  if (status === "paid" && paymentDate && paymentDate <= asOf) return 0;
  if (paymentDate && paymentDate > asOf) return invoiceValue(invoice);
  const receiptDate = str(pick(invoice, "receiptDate", "receipt_date")).slice(0, 10);
  if (receiptDate && receiptDate > asOf) return invoiceValue(invoice);
  return invoiceOutstanding(invoice);
}

function purchaseOutstandingAt(invoice: ApiRow, asOf: string): number {
  if (!isLivePurchase(invoice)) return 0;
  const issueDate = purchaseDate(invoice);
  if (!issueDate || issueDate > asOf) return 0;
  const status = str(pick(invoice, "status")).toLowerCase();
  const paymentDate = purchasePaymentDate(invoice);
  if (status === "paid" && paymentDate && paymentDate <= asOf) return 0;
  if (paymentDate && paymentDate > asOf) return purchaseValue(invoice);
  return purchaseOutstanding(invoice);
}

function receivablesAt(invoices: ApiRow[], asOf: string): number {
  return sum(invoices, (invoice) => invoiceOutstandingAt(invoice, asOf));
}

function payablesAt(purchases: ApiRow[], asOf: string): number {
  return sum(purchases, (invoice) => purchaseOutstandingAt(invoice, asOf));
}

function orderStatusOf(order: ApiRow): string {
  return str(pick(order, "status")).toLowerCase();
}

function isOpenOrder(order: ApiRow): boolean {
  const status = orderStatusOf(order);
  return status !== "cancelled" && status !== "fully_dispatched";
}

function pendingOrdersAt(orders: ApiRow[], asOf: string): number {
  return orders.filter((order) => {
    const date = str(pick(order, "orderDate", "order_date", "createdAt", "created_at")).slice(
      0,
      10,
    );
    return Boolean(date) && date <= asOf && isOpenOrder(order);
  }).length;
}

function areaForTask(task: ApiRow): string {
  const stage = str(pick(task, "stage")).toLowerCase();
  const action = str(pick(task, "requiredAction", "required_action")).toLowerCase();
  if (/irn|eway|ewb|tally/.test(`${stage} ${action}`)) return "Tally";
  const docType = str(pick(task, "docType", "doc_type"));
  switch (docType) {
    case "marketplace_order":
    case "marketplace_return":
      return /sku_mapping/.test(stage) ? "Marketplace" : "Warehouse";
    case "marketplace_dispatch":
      return /manual|exception/.test(stage) ? "Marketplace" : "Warehouse";
    case "marketplace_invoice":
    case "marketplace_credit_note":
      return "Finance";
    case "marketplace_packing_slip":
      return /verify/.test(stage) ? "Warehouse" : "Marketplace";
    case "marketplace_cancellation":
      return "Marketplace";
    case "sales_order":
    case "proforma":
      return "Sales";
    case "sales_invoice":
      return /payment|utr|receiv/.test(`${stage} ${action}`) ? "Finance" : "Sales";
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

function isTaskOverdue(task: ApiRow, today: string): boolean {
  const overdue = pick(task, "overdue");
  if (typeof overdue === "boolean") return overdue;
  const due = str(pick(task, "dueDate", "due_date")).slice(0, 10);
  return Boolean(due) && due < today;
}

const PRIORITY_RANK: Record<string, number> = {
  urgent: 0,
  critical: 0,
  high: 1,
  normal: 2,
  medium: 2,
  low: 3,
};

function priorityRank(task: ApiRow): number {
  return PRIORITY_RANK[str(pick(task, "priority")).toLowerCase()] ?? 3;
}

function taskTime(task: ApiRow): string {
  return str(
    pick(task, "completedAt", "completed_at", "updatedAt", "updated_at", "createdAt", "created_at"),
  );
}

function linkedDocsForTask(
  task: ApiRow,
): Array<{ type: string; id: string; number: string | null }> {
  return arr(pick(task, "linkedDocs", "linked_docs")).map((doc) => ({
    type: str(pick(doc, "type")),
    id: str(pick(doc, "id")),
    number: str(pick(doc, "number")) || null,
  }));
}

const ORDER_STATUS_COLORS: Record<string, string> = {
  draft: "#94A3B8",
  warehouse_pending: "#E5A000",
  warehouse_approved: "#60A5FA",
  checker_pending: "#7C3AED",
  pending_review: "#F59E0B",
  confirmed: "#2563EB",
  partially_dispatched: "#0891B2",
  fully_dispatched: "#16A36A",
  cancelled: "#DC4C4C",
};

const AGE_BUCKETS = [
  { key: "current", name: "Current", color: "#16A36A" },
  { key: "d1_30", name: "1-30 days", color: "#60A5FA" },
  { key: "d31_60", name: "31-60 days", color: "#E5A000" },
  { key: "d61_90", name: "61-90 days", color: "#EA580C" },
  { key: "d90plus", name: "90+ days", color: "#DC4C4C" },
] as const;

function ageBucket(days: number): (typeof AGE_BUCKETS)[number]["key"] {
  if (days <= 0) return "current";
  if (days <= 30) return "d1_30";
  if (days <= 60) return "d31_60";
  if (days <= 90) return "d61_90";
  return "d90plus";
}

export interface KpiHistory {
  revenue: number[];
  purchases: number[];
  grossProfit: number[];
  expenses: number[];
  receivables: number[];
  payables: number[];
  inventoryValue: number[];
  pendingOrders: number[];
}

export interface ExecutiveMetrics {
  revenue: number;
  purchases: number;
  grossProfit: number;
  expenses: number;
  receivables: number;
  payables: number;
  inventoryValue: number;
  pendingOrders: number;
}

export interface TrendPoint {
  label: string;
  revenue: number;
  purchases: number;
  profit: number;
}

export interface ChannelPoint {
  name: string;
  value: number;
  orders: number;
  share: number;
  color: string;
}

export interface DonutPoint {
  name: string;
  key: string;
  value: number;
  color: string;
}

export interface InventoryAlert {
  id: string;
  name: string;
  sku: string;
  stock: number;
  reorder: number;
  status: "Out of stock" | "Low stock";
  gap: number;
}

export interface AgeingRow {
  name: string;
  total: number;
  current: number;
  d1_30: number;
  d31_60: number;
  d61_90: number;
  d90plus: number;
}

export interface ActionItem {
  id: string;
  title: string;
  detail: string;
  reference: string;
  area: string;
  priority: string;
  dueDate: string | null;
  overdue: boolean;
  amount: number;
  task: ApiRow;
  target: ReturnType<typeof taskTarget>;
}

export interface BusinessException {
  id: string;
  severity: "critical" | "high" | "medium";
  title: string;
  reference: string;
  detail: string;
  impact: string;
  detectedAt: string;
  to: string;
  search?: Record<string, string>;
}

export interface ActivityItem {
  id: string;
  title: string;
  detail: string;
  reference: string;
  area: string;
  actor: string;
  at: string;
  task: ApiRow;
  target: ReturnType<typeof taskTarget>;
}

const CHANNEL_COLORS = [
  "#2563EB",
  "#60A5FA",
  "#16A36A",
  "#E5A000",
  "#7C3AED",
  "#0891B2",
  "#94A3B8",
];

export function useExecutiveData() {
  const [preset, setPresetState] = useState<DatePreset>("month");
  const [customFrom, setCustomFromState] = useState(() => todayYmd());
  const [customTo, setCustomToState] = useState(() => todayYmd());
  const [comparisonGranularity, setComparisonGranularity] =
    useState<ComparisonGranularity>("monthly");

  const range = useMemo(
    () => resolveDateRange(preset, customFrom, customTo),
    [preset, customFrom, customTo],
  );
  const prevRange = useMemo(() => previousRange(range), [range]);

  const invoicesQ = useQuery({
    queryKey: ["executive-dashboard", "invoices"],
    queryFn: async () => rows(await api.invoices.list("all"), "invoices"),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const purchasesQ = useQuery({
    queryKey: ["executive-dashboard", "purchase-invoices"],
    queryFn: async () => rows(await api.purchaseInvoices.list("all"), "purchase invoices"),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const expensesQ = useQuery({
    queryKey: ["executive-dashboard", "expenses"],
    queryFn: async () => rows(await api.expenses.list("all"), "expenses"),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const ordersQ = useQuery({
    queryKey: ["executive-dashboard", "sales-orders"],
    queryFn: async () => rows(await api.goodsSalesOrders.list(), "sales orders"),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const productsQ = useQuery({
    queryKey: ["executive-dashboard", "products"],
    queryFn: async () => rows(await api.products.list(), "products"),
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 1,
  });
  const stockSummaryQ = useQuery({
    queryKey: ["executive-dashboard", "stock-summary"],
    queryFn: async () => rows(await api.stockSummary.list(), "stock summary"),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const stockMovementsQ = useQuery({
    queryKey: ["executive-dashboard", "stock-movements"],
    queryFn: async () => rows(await api.stockMovements.list(), "stock movements"),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const debtorsQ = useQuery({
    queryKey: ["executive-dashboard", "debtors"],
    queryFn: async () => rows(await api.debtors.list(), "debtors"),
    staleTime: 120_000,
    retry: 1,
  });
  const cashQ = useQuery({
    queryKey: ["executive-dashboard", "cash-summary"],
    queryFn: () => api.cashFlow.summary(),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const creditNotesQ = useQuery({
    queryKey: ["executive-dashboard", "credit-notes"],
    queryFn: async () => rows(await api.creditDebitNotes.list(), "credit notes"),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const openTasksQ = useQuery({
    queryKey: ["executive-dashboard", "tasks-open"],
    queryFn: async () => rows(await api.workflowTasks.list({ status: "open" }), "open tasks"),
    staleTime: 20_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const doneTasksQ = useQuery({
    queryKey: ["executive-dashboard", "tasks-done"],
    queryFn: async () => rows(await api.workflowTasks.list({ status: "done" }), "completed tasks"),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const amazonExceptionsQ = useQuery({
    queryKey: ["executive-dashboard", "amazon-exceptions"],
    queryFn: async () => rows(await api.amazonExceptions.open(), "Amazon exceptions"),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });

  const invoices = useMemo(() => invoicesQ.data ?? [], [invoicesQ.data]);
  const purchases = useMemo(() => purchasesQ.data ?? [], [purchasesQ.data]);
  const expenses = useMemo(() => expensesQ.data ?? [], [expensesQ.data]);
  const orders = useMemo(() => ordersQ.data ?? [], [ordersQ.data]);
  const products = useMemo(() => productsQ.data ?? [], [productsQ.data]);
  const stockSummary = useMemo(() => stockSummaryQ.data ?? [], [stockSummaryQ.data]);
  const stockMovements = useMemo(() => stockMovementsQ.data ?? [], [stockMovementsQ.data]);
  const debtors = useMemo(() => debtorsQ.data ?? [], [debtorsQ.data]);
  const openTasks = useMemo(() => openTasksQ.data ?? [], [openTasksQ.data]);
  const doneTasks = useMemo(() => doneTasksQ.data ?? [], [doneTasksQ.data]);
  const amazonExceptions = useMemo(() => amazonExceptionsQ.data ?? [], [amazonExceptionsQ.data]);
  const creditNotes = useMemo(() => creditNotesQ.data ?? [], [creditNotesQ.data]);
  const cashSummary = cashQ.data as ApiRow | undefined;

  const model = useMemo(() => {
    const today = todayYmd();
    const autoBucketGranularity = autoGranularity(range.from, range.to);
    const buckets = buildBuckets(range.from, range.to, autoBucketGranularity);
    const comparisonBuckets = buildBuckets(
      range.from,
      range.to,
      comparisonToGranularity(comparisonGranularity),
    );

    const currentFlow = flowTotals(invoices, purchases, range.from, range.to);
    const previousFlow = flowTotals(invoices, purchases, prevRange.from, prevRange.to);

    const currentReceivables = receivablesAt(invoices, range.to);
    const previousReceivables = receivablesAt(invoices, prevRange.to);
    const currentPayables = payablesAt(purchases, range.to);
    const previousPayables = payablesAt(purchases, prevRange.to);
    const currentExpenses = expensesInRange(expenses, range.from, range.to);
    const previousExpenses = expensesInRange(expenses, prevRange.from, prevRange.to);

    const debtorNames = new Map<string, string>();
    for (const debtor of debtors) {
      const id = str(pick(debtor, "id"));
      const name = str(
        pick(debtor, "name", "companyName", "company_name", "contactName", "contact_name"),
      );
      if (id && name) debtorNames.set(id, name);
    }

    const productNames = new Map<string, string>();
    const productCosts = new Map<string, number>();
    for (const product of products) {
      const id = str(pick(product, "id"));
      if (!id) continue;
      productNames.set(id, str(pick(product, "name", "sku")));
      productCosts.set(id, num(pick(product, "unitCost", "unit_cost")));
    }
    for (const purchase of purchases) {
      if (!isLivePurchase(purchase)) continue;
      for (const line of arr(pick(purchase, "lines", "lineItems", "line_items"))) {
        const id = str(pick(line, "productId", "product_id"));
        if (!id) continue;
        const cost = num(pick(line, "unitPrice", "unit_price"));
        if ((productCosts.get(id) ?? 0) <= 0 && cost > 0) productCosts.set(id, cost);
      }
    }

    const stockByProduct = new Map<string, ApiRow>();
    for (const stock of stockSummary) {
      const id = str(pick(stock, "productId", "product_id"));
      if (id) stockByProduct.set(id, stock);
    }

    const costForProduct = (productId: string) => productCosts.get(productId) ?? 0;

    const inventoryValueAt = (asOf: string) => {
      let currentValue = 0;
      for (const product of products) {
        const id = str(pick(product, "id"));
        if (!id) continue;
        const stock = stockByProduct.get(id);
        const quantity = Math.max(0, num(pick(stock, "totalCompanyStock", "total_company_stock")));
        currentValue += quantity * costForProduct(id);
      }
      if (currentValue === 0) {
        for (const stock of stockSummary) {
          const id = str(pick(stock, "productId", "product_id"));
          const quantity = Math.max(
            0,
            num(pick(stock, "totalCompanyStock", "total_company_stock")),
          );
          currentValue += quantity * costForProduct(id);
        }
      }
      let futureDelta = 0;
      for (const movement of stockMovements) {
        const status = str(pick(movement, "status")).toLowerCase();
        if (status && status !== "confirmed") continue;
        const date = str(
          pick(movement, "movementDate", "movement_date", "createdAt", "created_at"),
        ).slice(0, 10);
        if (!date || date <= asOf) continue;
        const quantity = num(pick(movement, "quantity"));
        const direction = str(pick(movement, "direction")).toLowerCase();
        const productId = str(pick(movement, "productId", "product_id"));
        const value = quantity * costForProduct(productId);
        futureDelta += direction === "in" ? value : -value;
      }
      return Math.max(0, currentValue - futureDelta);
    };

    const currentInventoryValue = inventoryValueAt(range.to);
    const previousInventoryValue = inventoryValueAt(prevRange.to);

    const currentPendingOrders = pendingOrdersAt(orders, range.to);
    const previousPendingOrders = pendingOrdersAt(orders, prevRange.to);

    const revenueProfit: TrendPoint[] = buckets.map((bucket) => {
      const bucketInvoices = invoices.filter(
        (invoice) =>
          isLiveInvoice(invoice) &&
          invoiceDate(invoice) >= bucket.start &&
          invoiceDate(invoice) <= bucket.end,
      );
      const bucketPurchases = purchases.filter(
        (invoice) =>
          isLivePurchase(invoice) &&
          purchaseDate(invoice) >= bucket.start &&
          purchaseDate(invoice) <= bucket.end,
      );
      const revenue = sum(bucketInvoices, invoiceValue);
      const purchasesTotal = sum(bucketPurchases, purchaseValue);
      return {
        label: bucket.label,
        revenue,
        purchases: purchasesTotal,
        profit: revenue - purchasesTotal,
      };
    });

    const revenueVsPurchases: TrendPoint[] = comparisonBuckets.map((bucket) => {
      const bucketInvoices = invoices.filter(
        (invoice) =>
          isLiveInvoice(invoice) &&
          invoiceDate(invoice) >= bucket.start &&
          invoiceDate(invoice) <= bucket.end,
      );
      const bucketPurchases = purchases.filter(
        (invoice) =>
          isLivePurchase(invoice) &&
          purchaseDate(invoice) >= bucket.start &&
          purchaseDate(invoice) <= bucket.end,
      );
      const revenue = sum(bucketInvoices, invoiceValue);
      const purchasesTotal = sum(bucketPurchases, purchaseValue);
      return {
        label: bucket.label,
        revenue,
        purchases: purchasesTotal,
        profit: revenue - purchasesTotal,
      };
    });

    const history: KpiHistory = {
      revenue: [],
      purchases: [],
      grossProfit: [],
      expenses: [],
      receivables: [],
      payables: [],
      inventoryValue: [],
      pendingOrders: [],
    };

    for (const bucket of buckets) {
      const bucketInvoices = invoices.filter(
        (invoice) =>
          isLiveInvoice(invoice) &&
          invoiceDate(invoice) >= bucket.start &&
          invoiceDate(invoice) <= bucket.end,
      );
      const bucketPurchases = purchases.filter(
        (invoice) =>
          isLivePurchase(invoice) &&
          purchaseDate(invoice) >= bucket.start &&
          purchaseDate(invoice) <= bucket.end,
      );
      const revenue = sum(bucketInvoices, invoiceValue);
      const purchasesTotal = sum(bucketPurchases, purchaseValue);
      history.revenue.push(revenue);
      history.purchases.push(purchasesTotal);
      history.grossProfit.push(revenue - purchasesTotal);
      history.expenses.push(
        sum(
          expenses.filter(
            (expense) => expenseDate(expense) >= bucket.start && expenseDate(expense) <= bucket.end,
          ),
          expenseAmount,
        ),
      );
      history.receivables.push(receivablesAt(invoices, bucket.end));
      history.payables.push(payablesAt(purchases, bucket.end));
      history.inventoryValue.push(inventoryValueAt(bucket.end));
      history.pendingOrders.push(pendingOrdersAt(orders, bucket.end));
    }

    const channelMap = new Map<string, { name: string; value: number; orders: number }>();
    for (const order of orders) {
      const date = str(pick(order, "orderDate", "order_date", "createdAt", "created_at")).slice(
        0,
        10,
      );
      if (!inRange(date, range.from, range.to)) continue;
      if (orderStatusOf(order) === "cancelled") continue;
      const channel = humanize(str(pick(order, "channel"))) || "Direct / Wholesale";
      const entry = channelMap.get(channel) ?? { name: channel, value: 0, orders: 0 };
      entry.value += num(pick(order, "grandTotal", "grand_total"));
      entry.orders += 1;
      channelMap.set(channel, entry);
    }
    const channelRows = Array.from(channelMap.values()).sort((a, b) => b.value - a.value);
    const channelTop = channelRows.slice(0, 6);
    const channelRest = channelRows.slice(6);
    if (channelRest.length > 0) {
      channelTop.push({
        name: "Other channels",
        value: sum(channelRest, (row) => row.value),
        orders: sum(channelRest, (row) => row.orders),
      });
    }
    const channelTotal = sum(channelTop, (row) => row.value);
    const channelPerformance: ChannelPoint[] = channelTop.map((row, index) => ({
      ...row,
      share: channelTotal > 0 ? (row.value / channelTotal) * 100 : 0,
      color: CHANNEL_COLORS[index % CHANNEL_COLORS.length],
    }));

    const statusMap = new Map<string, number>();
    for (const order of orders) {
      const date = str(pick(order, "orderDate", "order_date", "createdAt", "created_at")).slice(
        0,
        10,
      );
      if (!inRange(date, range.from, range.to)) continue;
      const status = orderStatusOf(order) || "unknown";
      statusMap.set(status, (statusMap.get(status) ?? 0) + 1);
    }
    const orderStatus: DonutPoint[] = Array.from(statusMap.entries())
      .map(([key, value]) => ({
        key,
        name: humanize(key),
        value,
        color: ORDER_STATUS_COLORS[key] ?? "#94A3B8",
      }))
      .sort((a, b) => b.value - a.value);

    const candidateProducts = products.filter(
      (product) => str(pick(product, "skuLevel", "sku_level")) !== "parent",
    );
    // Count only what can be sold: a product that has its own variants is a family.
    const familyIds = new Set(
      products.map((product) => str(pick(product, "parentId", "parent_id"))).filter(Boolean),
    );
    const sellableProducts = candidateProducts.filter(
      (product) => !familyIds.has(str(pick(product, "id"))),
    );
    const inventoryProducts = sellableProducts.length > 0 ? sellableProducts : products;
    let skuCount = 0;
    // Units and value cover all stock, including stock booked on a product family.
    const unitsOnHand = sum(stockSummary, (stock) =>
      Math.max(0, num(pick(stock, "totalCompanyStock", "total_company_stock"))),
    );
    let healthy = 0;
    let low = 0;
    let out = 0;
    let overstock = 0;
    const inventoryAlerts: InventoryAlert[] = [];

    for (const product of inventoryProducts) {
      const id = str(pick(product, "id"));
      if (!id) continue;
      const stock = stockByProduct.get(id);
      const stockQty = num(pick(stock, "totalCompanyStock", "total_company_stock"));
      const reorder = num(pick(product, "reorderLevel", "reorder_level"));
      const maxStock = num(pick(product, "maxStock", "max_stock"));
      const name =
        str(pick(product, "name")) || str(pick(stock, "name")) || str(pick(product, "sku"));
      const sku = str(pick(product, "sku")) || str(pick(stock, "sku"));
      skuCount += 1;
      if (stockQty <= 0) {
        out += 1;
        inventoryAlerts.push({
          id,
          name,
          sku,
          stock: stockQty,
          reorder,
          status: "Out of stock",
          gap: Math.max(1, reorder),
        });
      } else if (reorder > 0 && stockQty < reorder) {
        low += 1;
        inventoryAlerts.push({
          id,
          name,
          sku,
          stock: stockQty,
          reorder,
          status: "Low stock",
          gap: reorder - stockQty,
        });
      } else if (maxStock > 0 && stockQty > maxStock) {
        overstock += 1;
      } else {
        healthy += 1;
      }
    }

    inventoryAlerts.sort((a, b) => {
      if (a.status !== b.status) return a.status === "Out of stock" ? -1 : 1;
      return b.gap - a.gap;
    });

    const inventoryHealth: DonutPoint[] = [
      { key: "healthy", name: "Healthy", value: healthy, color: "#16A36A" },
      { key: "low", name: "Low stock", value: low, color: "#E5A000" },
      { key: "out", name: "Out of stock", value: out, color: "#DC4C4C" },
      { key: "overstock", name: "Overstocked", value: overstock, color: "#60A5FA" },
    ];

    const movementMap = new Map<string, { inQty: number; outQty: number }>();
    let totalStockIn = 0;
    let totalStockOut = 0;
    for (const movement of stockMovements) {
      const status = str(pick(movement, "status")).toLowerCase();
      if (status && status !== "confirmed") continue;
      const date = str(
        pick(movement, "movementDate", "movement_date", "createdAt", "created_at"),
      ).slice(0, 10);
      if (!inRange(date, range.from, range.to)) continue;
      const key = bucketKeyForDate(date, autoBucketGranularity);
      if (!key) continue;
      const quantity = Math.max(0, num(pick(movement, "quantity")));
      const direction = str(pick(movement, "direction")).toLowerCase();
      const entry = movementMap.get(key) ?? { inQty: 0, outQty: 0 };
      if (direction === "in") {
        entry.inQty += quantity;
        totalStockIn += quantity;
      } else {
        entry.outQty += quantity;
        totalStockOut += quantity;
      }
      movementMap.set(key, entry);
    }
    const inventoryMovement = buckets.map((bucket) => {
      const entry = movementMap.get(bucket.key) ?? { inQty: 0, outQty: 0 };
      return {
        label: bucket.label,
        inQty: entry.inQty,
        outQty: entry.outQty,
        netQty: entry.inQty - entry.outQty,
      };
    });

    const locationMap = new Map<string, { name: string; value: number; units: number }>();
    for (const stock of stockSummary) {
      const productId = str(pick(stock, "productId", "product_id"));
      const cost = costForProduct(productId);
      for (const location of arr(pick(stock, "locationBreakdown", "location_breakdown"))) {
        const name = str(pick(location, "locationName", "location_name")) || "Unassigned";
        const quantity = num(pick(location, "quantity"));
        if (quantity === 0) continue;
        const entry = locationMap.get(name) ?? { name, value: 0, units: 0 };
        entry.value += quantity * cost;
        entry.units += quantity;
        locationMap.set(name, entry);
      }
    }
    const warehouseDistribution = Array.from(locationMap.values())
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
      .slice(0, 8);

    const productSales = new Map<
      string,
      { name: string; sku: string; revenue: number; units: number }
    >();
    const invoiceLines = invoices.filter(
      (invoice) => isLiveInvoice(invoice) && inRange(invoiceDate(invoice), range.from, range.to),
    );
    for (const invoice of invoiceLines) {
      for (const line of arr(pick(invoice, "lines", "lineItems", "line_items"))) {
        const productId = str(pick(line, "productId", "product_id"));
        const name =
          str(pick(line, "name")) ||
          productNames.get(productId) ||
          str(pick(line, "sku")) ||
          "Unnamed product";
        const sku = str(pick(line, "sku"));
        const key = productId || sku || name;
        const quantity = num(pick(line, "quantity"));
        const revenue =
          num(pick(line, "lineTotal", "line_total")) ||
          quantity * num(pick(line, "unitPrice", "unit_price"));
        const entry = productSales.get(key) ?? { name, sku, revenue: 0, units: 0 };
        entry.revenue += revenue;
        entry.units += quantity;
        productSales.set(key, entry);
      }
    }
    if (productSales.size === 0) {
      for (const order of orders) {
        const date = str(pick(order, "orderDate", "order_date", "createdAt", "created_at")).slice(
          0,
          10,
        );
        if (!inRange(date, range.from, range.to)) continue;
        if (orderStatusOf(order) === "cancelled") continue;
        for (const line of arr(pick(order, "lines", "lineItems", "line_items"))) {
          const productId = str(pick(line, "productId", "product_id"));
          const name =
            str(pick(line, "name")) ||
            productNames.get(productId) ||
            str(pick(line, "sku")) ||
            "Unnamed product";
          const sku = str(pick(line, "sku"));
          const key = productId || sku || name;
          const quantity = num(pick(line, "orderedQty", "ordered_qty", "quantity"));
          const revenue =
            num(pick(line, "lineTotal", "line_total")) ||
            quantity * num(pick(line, "unitPrice", "unit_price"));
          const entry = productSales.get(key) ?? { name, sku, revenue: 0, units: 0 };
          entry.revenue += revenue;
          entry.units += quantity;
          productSales.set(key, entry);
        }
      }
    }
    const topProducts = Array.from(productSales.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5);

    const ageingMap = new Map<string, AgeingRow>();
    let ageingTotal = 0;
    const ageingBucketTotals: Record<string, number> = {
      current: 0,
      d1_30: 0,
      d31_60: 0,
      d61_90: 0,
      d90plus: 0,
    };
    for (const invoice of invoices) {
      if (!isLiveInvoice(invoice)) continue;
      const issueDate = invoiceDate(invoice);
      if (!issueDate || issueDate > range.to) continue;
      const outstanding = invoiceOutstandingAt(invoice, range.to);
      if (outstanding <= 0.005) continue;
      const dueDate = str(pick(invoice, "dueDate", "due_date")).slice(0, 10) || issueDate;
      const overdueDays = daysPast(dueDate, range.to);
      const bucket = ageBucket(overdueDays);
      const debtorId = str(pick(invoice, "debtorId", "debtor_id"));
      const name = debtorNames.get(debtorId) || `Customer ${debtorId.slice(0, 6) || "unknown"}`;
      const key = debtorId || name;
      const entry =
        ageingMap.get(key) ??
        ({ name, total: 0, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 0 } as AgeingRow);
      entry[bucket] += outstanding;
      entry.total += outstanding;
      ageingMap.set(key, entry);
      ageingTotal += outstanding;
      ageingBucketTotals[bucket] += outstanding;
    }
    const ageingRows = Array.from(ageingMap.values()).sort((a, b) => b.total - a.total);
    const topAgeing = ageingRows.slice(0, 6);
    const restAgeing = ageingRows.slice(6);
    if (restAgeing.length > 0) {
      const other: AgeingRow = {
        name: "Other customers",
        total: 0,
        current: 0,
        d1_30: 0,
        d31_60: 0,
        d61_90: 0,
        d90plus: 0,
      };
      for (const row of restAgeing) {
        other.total += row.total;
        other.current += row.current;
        other.d1_30 += row.d1_30;
        other.d31_60 += row.d31_60;
        other.d61_90 += row.d61_90;
        other.d90plus += row.d90plus;
      }
      topAgeing.push(other);
    }

    const availableCash = num(pick(cashSummary, "currentAvailableCash", "current_available_cash"));
    const cashStatus = cashQ.isError
      ? "Unavailable"
      : str(pick(cashSummary, "cashStatus", "cash_status")) || "Unknown";

    const overdueReceivables = sum(
      invoices.filter((invoice) => {
        if (!isLiveInvoice(invoice)) return false;
        const dueDate = str(pick(invoice, "dueDate", "due_date")).slice(0, 10);
        return Boolean(dueDate) && dueDate < today && invoiceOutstanding(invoice) > 0.005;
      }),
      invoiceOutstanding,
    );
    const overduePayables = sum(
      purchases.filter((invoice) => {
        if (!isLivePurchase(invoice)) return false;
        const dueDate = str(pick(invoice, "dueDate", "due_date")).slice(0, 10);
        return Boolean(dueDate) && dueDate < today && purchaseOutstanding(invoice) > 0.005;
      }),
      purchaseOutstanding,
    );
    const periodInvoices = invoices.filter(
      (invoice) => isLiveInvoice(invoice) && inRange(invoiceDate(invoice), range.from, range.to),
    );
    const billedInPeriod = sum(periodInvoices, invoiceValue);
    const collectedInPeriod = sum(periodInvoices, invoiceReceived);
    const collectionRate = billedInPeriod > 0 ? (collectedInPeriod / billedInPeriod) * 100 : 0;

    const taskRows = [...openTasks]
      .map((task) => {
        const dueDate = str(pick(task, "dueDate", "due_date")).slice(0, 10) || null;
        const overdue = isTaskOverdue(task, today);
        const priority = humanize(str(pick(task, "priority")) || "normal");
        const target = taskTarget({
          docType: str(pick(task, "docType", "doc_type")),
          docId: str(pick(task, "docId", "doc_id")),
          stage: str(pick(task, "stage")),
          linkedDocs: linkedDocsForTask(task),
        });
        return {
          id: str(pick(task, "id")),
          title:
            str(pick(task, "latestUpdate", "latest_update")) ||
            str(pick(task, "requiredAction", "required_action")) ||
            humanize(str(pick(task, "stage"))) ||
            "Workflow action",
          detail:
            str(pick(task, "requiredAction", "required_action")) ||
            humanize(str(pick(task, "stage"))) ||
            "Review and complete this workflow step.",
          reference: str(pick(task, "docNumber", "doc_number")) || "-",
          area: areaForTask(task),
          priority,
          dueDate,
          overdue,
          amount: num(pick(task, "amount")),
          task,
          target,
        } satisfies ActionItem;
      })
      .sort((a, b) => {
        if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
        const rank =
          (PRIORITY_RANK[a.priority.toLowerCase()] ?? 3) -
          (PRIORITY_RANK[b.priority.toLowerCase()] ?? 3);
        if (rank !== 0) return rank;
        if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate)
          return a.dueDate.localeCompare(b.dueDate);
        if (a.dueDate && !b.dueDate) return -1;
        if (!a.dueDate && b.dueDate) return 1;
        return taskTime(b.task).localeCompare(taskTime(a.task));
      });

    const actionCenter = {
      items: taskRows.slice(0, 8),
      total: taskRows.length,
      critical: taskRows.filter(
        (task) =>
          task.priority.toLowerCase() === "urgent" || task.priority.toLowerCase() === "critical",
      ).length,
      high: taskRows.filter((task) => task.priority.toLowerCase() === "high").length,
      overdue: taskRows.filter((task) => task.overdue).length,
      dueToday: taskRows.filter((task) => task.dueDate === today).length,
    };

    const exceptionCandidates: BusinessException[] = [];

    for (const alert of inventoryAlerts.slice(0, 3)) {
      exceptionCandidates.push({
        id: `inventory-${alert.id}`,
        severity: alert.status === "Out of stock" ? "critical" : "high",
        title:
          alert.status === "Out of stock"
            ? "Product is out of stock"
            : "Product is below reorder level",
        reference: alert.sku || alert.name,
        detail: `${alert.name}${alert.sku ? ` (${alert.sku})` : ""}`,
        impact:
          alert.status === "Out of stock"
            ? "0 units on hand"
            : `${alert.stock} on hand - reorder at ${alert.reorder}`,
        detectedAt: today,
        to: "/app/inventory",
        search: { productId: alert.id },
      });
    }

    const overdueInvoices = invoices
      .filter((invoice) => {
        if (!isLiveInvoice(invoice)) return false;
        const dueDate = str(pick(invoice, "dueDate", "due_date")).slice(0, 10);
        return Boolean(dueDate) && dueDate < today && invoiceOutstanding(invoice) > 0.005;
      })
      .sort((a, b) => {
        const aDays = daysPast(pick(a, "dueDate", "due_date"), today);
        const bDays = daysPast(pick(b, "dueDate", "due_date"), today);
        return bDays - aDays || invoiceOutstanding(b) - invoiceOutstanding(a);
      })
      .slice(0, 3);
    for (const invoice of overdueInvoices) {
      const days = daysPast(pick(invoice, "dueDate", "due_date"), today);
      const id = str(pick(invoice, "id"));
      exceptionCandidates.push({
        id: `receivable-${id}`,
        severity: days > 90 ? "critical" : "high",
        title: `Invoice ${str(pick(invoice, "invoiceNumber", "invoice_number")) || "receivable"} is overdue`,
        reference: str(pick(invoice, "invoiceNumber", "invoice_number")) || id,
        detail: `${debtorNames.get(str(pick(invoice, "debtorId", "debtor_id"))) || "Customer"} - ${days} days overdue`,
        impact: fmtFull(invoiceOutstanding(invoice)),
        detectedAt: str(pick(invoice, "dueDate", "due_date")).slice(0, 10) || today,
        to: "/app/invoices",
        search: { view: id },
      });
    }

    const overduePurchases = purchases
      .filter((invoice) => {
        if (!isLivePurchase(invoice)) return false;
        const dueDate = str(pick(invoice, "dueDate", "due_date")).slice(0, 10);
        return Boolean(dueDate) && dueDate < today && purchaseOutstanding(invoice) > 0.005;
      })
      .sort((a, b) => purchaseOutstanding(b) - purchaseOutstanding(a))
      .slice(0, 2);
    for (const invoice of overduePurchases) {
      const days = daysPast(pick(invoice, "dueDate", "due_date"), today);
      const id = str(pick(invoice, "id"));
      exceptionCandidates.push({
        id: `payable-${id}`,
        severity: days > 30 ? "high" : "medium",
        title: "Supplier payment is overdue",
        reference: str(pick(invoice, "invoiceNumber", "invoice_number")) || id,
        detail: `${str(pick(invoice, "supplierName", "supplier_name")) || "Supplier"} - ${days} days overdue`,
        impact: fmtFull(purchaseOutstanding(invoice)),
        detectedAt: str(pick(invoice, "dueDate", "due_date")).slice(0, 10) || today,
        to: "/app/purchases",
        search: { openInvoice: id },
      });
    }

    for (const exception of amazonExceptions.slice(0, 3)) {
      const id = str(pick(exception, "id"));
      exceptionCandidates.push({
        id: `amazon-${id}`,
        severity: "high",
        title: humanize(str(pick(exception, "errorReason", "error_reason"))) || "Amazon exception",
        reference: str(pick(exception, "affectedOrder", "affected_order")) || "Amazon order",
        detail:
          str(pick(exception, "errorMessage", "error_message")) ||
          "Marketplace sync needs attention.",
        impact: `${num(pick(exception, "retryCount", "retry_count"))}/${num(pick(exception, "maxRetries", "max_retries"))} retries`,
        detectedAt:
          str(pick(exception, "lastAttempt", "last_attempt", "createdAt", "created_at")) || today,
        to: "/app/amazon-exceptions",
        search: { exceptionId: id },
      });
    }

    for (const task of taskRows.filter((item) => item.overdue).slice(0, 2)) {
      exceptionCandidates.push({
        id: `task-${task.id}`,
        severity:
          task.priority.toLowerCase() === "urgent" || task.priority.toLowerCase() === "critical"
            ? "critical"
            : "high",
        title: "Workflow task is overdue",
        reference: task.reference,
        detail: `${task.area} - ${task.detail}`,
        impact: task.dueDate ? `${daysPast(task.dueDate, today)} days overdue` : "Past due",
        detectedAt: task.dueDate || today,
        to: task.target.to || "/app/tasks",
        search: task.target.search,
      });
    }

    const severityRank: Record<BusinessException["severity"], number> = {
      critical: 0,
      high: 1,
      medium: 2,
    };
    const exceptions = exceptionCandidates
      .sort(
        (a, b) =>
          severityRank[a.severity] - severityRank[b.severity] ||
          b.detectedAt.localeCompare(a.detectedAt),
      )
      .slice(0, 8);

    const activity = [...doneTasks]
      .filter((task) => {
        const at = taskTime(task).slice(0, 10);
        return Boolean(at) && at >= range.from && at <= range.to;
      })
      .sort((a, b) => taskTime(b).localeCompare(taskTime(a)))
      .slice(0, 8)
      .map((task) => {
        const target = taskTarget({
          docType: str(pick(task, "docType", "doc_type")),
          docId: str(pick(task, "docId", "doc_id")),
          stage: str(pick(task, "stage")),
          linkedDocs: linkedDocsForTask(task),
        });
        return {
          id: str(pick(task, "id")),
          title:
            str(pick(task, "latestUpdate", "latest_update")) ||
            str(pick(task, "requiredAction", "required_action")) ||
            "Workflow step completed",
          detail:
            str(pick(task, "counterparty")) ||
            humanize(str(pick(task, "docType", "doc_type"))) ||
            "Workflow",
          reference: str(pick(task, "docNumber", "doc_number")) || "-",
          area: areaForTask(task),
          actor: str(pick(task, "completedBy", "completed_by")) || "System",
          at: taskTime(task),
          task,
          target,
        } satisfies ActivityItem;
      });

    const metrics: ExecutiveMetrics = {
      revenue: currentFlow.revenue,
      purchases: currentFlow.purchases,
      grossProfit: currentFlow.grossProfit,
      expenses: currentExpenses,
      receivables: currentReceivables,
      payables: currentPayables,
      inventoryValue: currentInventoryValue,
      pendingOrders: currentPendingOrders,
    };

    const previousMetrics: ExecutiveMetrics = {
      revenue: previousFlow.revenue,
      purchases: previousFlow.purchases,
      grossProfit: previousFlow.grossProfit,
      expenses: previousExpenses,
      receivables: previousReceivables,
      payables: previousPayables,
      inventoryValue: previousInventoryValue,
      pendingOrders: previousPendingOrders,
    };

    return {
      range,
      previousRange: prevRange,
      granularity: autoBucketGranularity,
      comparisonGranularity,
      metrics,
      previousMetrics,
      changes: {
        revenue: changePct(metrics.revenue, previousMetrics.revenue),
        purchases: changePct(metrics.purchases, previousMetrics.purchases),
        grossProfit: changePct(metrics.grossProfit, previousMetrics.grossProfit),
        expenses: changePct(metrics.expenses, previousMetrics.expenses),
        receivables: changePct(metrics.receivables, previousMetrics.receivables),
        payables: changePct(metrics.payables, previousMetrics.payables),
        inventoryValue: changePct(metrics.inventoryValue, previousMetrics.inventoryValue),
        pendingOrders: changePct(metrics.pendingOrders, previousMetrics.pendingOrders),
      },
      history,
      revenueProfit,
      revenueVsPurchases,
      distribution: [
        {
          key: "receivables",
          name: "Customer dues",
          value: Math.max(0, metrics.receivables),
          color: "#2563EB",
        },
        { key: "cash", name: "Cash", value: Math.max(0, availableCash), color: "#16A36A" },
        {
          key: "inventory",
          name: "Stock",
          value: Math.max(0, metrics.inventoryValue),
          color: "#60A5FA",
        },
      ],
      channelPerformance,
      orderStatus,
      inventoryHealth: {
        segments: inventoryHealth,
        skuCount,
        unitsOnHand,
        value: currentInventoryValue,
        alerts: inventoryAlerts,
      },
      inventoryMovement: {
        data: inventoryMovement,
        totalIn: totalStockIn,
        totalOut: totalStockOut,
        net: totalStockIn - totalStockOut,
      },
      warehouseDistribution,
      topProducts,
      receivablesAgeing: {
        rows: topAgeing,
        total: ageingTotal,
        buckets: ageingBucketTotals,
        bucketDefs: AGE_BUCKETS,
      },
      financialHealth: {
        availableCash,
        cashStatus,
        receivables: metrics.receivables,
        payables: metrics.payables,
        overdueReceivables,
        overduePayables,
        unusedCustomerCredit: sum(creditNotes, (note) =>
          Math.max(0, num(pick(note, "remainingCredit", "remaining_credit"))),
        ),
        collectionRate,
        workingCapital: metrics.receivables - metrics.payables,
      },
      actionCenter,
      exceptions,
      activity,
      errors: {
        invoices: invoicesQ.isError,
        purchases: purchasesQ.isError,
        expenses: expensesQ.isError,
        orders: ordersQ.isError,
        inventory: productsQ.isError || stockSummaryQ.isError,
        stockMovements: stockMovementsQ.isError,
        debtors: debtorsQ.isError,
        cash: cashQ.isError,
        tasks: openTasksQ.isError,
        activity: doneTasksQ.isError,
        amazon: amazonExceptionsQ.isError,
      },
      loading:
        invoicesQ.isLoading ||
        purchasesQ.isLoading ||
        expensesQ.isLoading ||
        ordersQ.isLoading ||
        productsQ.isLoading ||
        stockSummaryQ.isLoading ||
        openTasksQ.isLoading,
      fetching:
        invoicesQ.isFetching ||
        purchasesQ.isFetching ||
        expensesQ.isFetching ||
        ordersQ.isFetching ||
        productsQ.isFetching ||
        stockSummaryQ.isFetching ||
        stockMovementsQ.isFetching ||
        debtorsQ.isFetching ||
        cashQ.isFetching ||
        openTasksQ.isFetching ||
        doneTasksQ.isFetching ||
        amazonExceptionsQ.isFetching,
      lastUpdated: Math.max(
        invoicesQ.dataUpdatedAt,
        purchasesQ.dataUpdatedAt,
        expensesQ.dataUpdatedAt,
        ordersQ.dataUpdatedAt,
        productsQ.dataUpdatedAt,
        stockSummaryQ.dataUpdatedAt,
        stockMovementsQ.dataUpdatedAt,
        debtorsQ.dataUpdatedAt,
        cashQ.dataUpdatedAt,
        openTasksQ.dataUpdatedAt,
        doneTasksQ.dataUpdatedAt,
        amazonExceptionsQ.dataUpdatedAt,
      ),
    };
  }, [
    range,
    prevRange,
    comparisonGranularity,
    invoices,
    purchases,
    expenses,
    orders,
    products,
    stockSummary,
    stockMovements,
    debtors,
    openTasks,
    doneTasks,
    amazonExceptions,
    cashSummary,
    creditNotes,
    invoicesQ.isError,
    purchasesQ.isError,
    expensesQ.isError,
    ordersQ.isError,
    productsQ.isError,
    stockSummaryQ.isError,
    stockMovementsQ.isError,
    debtorsQ.isError,
    cashQ.isError,
    openTasksQ.isError,
    doneTasksQ.isError,
    amazonExceptionsQ.isError,
    invoicesQ.isLoading,
    purchasesQ.isLoading,
    expensesQ.isLoading,
    ordersQ.isLoading,
    productsQ.isLoading,
    stockSummaryQ.isLoading,
    openTasksQ.isLoading,
    invoicesQ.isFetching,
    purchasesQ.isFetching,
    expensesQ.isFetching,
    ordersQ.isFetching,
    productsQ.isFetching,
    stockSummaryQ.isFetching,
    stockMovementsQ.isFetching,
    debtorsQ.isFetching,
    cashQ.isFetching,
    openTasksQ.isFetching,
    doneTasksQ.isFetching,
    amazonExceptionsQ.isFetching,
    invoicesQ.dataUpdatedAt,
    purchasesQ.dataUpdatedAt,
    expensesQ.dataUpdatedAt,
    ordersQ.dataUpdatedAt,
    productsQ.dataUpdatedAt,
    stockSummaryQ.dataUpdatedAt,
    stockMovementsQ.dataUpdatedAt,
    debtorsQ.dataUpdatedAt,
    cashQ.dataUpdatedAt,
    openTasksQ.dataUpdatedAt,
    doneTasksQ.dataUpdatedAt,
    amazonExceptionsQ.dataUpdatedAt,
  ]);

  const refetchAll = () => {
    void invoicesQ.refetch();
    void purchasesQ.refetch();
    void expensesQ.refetch();
    void ordersQ.refetch();
    void productsQ.refetch();
    void stockSummaryQ.refetch();
    void stockMovementsQ.refetch();
    void debtorsQ.refetch();
    void cashQ.refetch();
    void openTasksQ.refetch();
    void doneTasksQ.refetch();
    void amazonExceptionsQ.refetch();
  };

  return {
    ...model,
    customFrom,
    customTo,
    setPreset: (next: DatePreset) => {
      if (next === "custom") {
        setCustomFromState(range.from);
        setCustomToState(range.to);
      }
      setPresetState(next);
    },
    setCustomFrom: setCustomFromState,
    setCustomTo: setCustomToState,
    setComparisonGranularity,
    refetchAll,
  };
}

export type ExecutiveData = ReturnType<typeof useExecutiveData>;
export type { DatePreset, DateRange, Granularity, ComparisonGranularity };

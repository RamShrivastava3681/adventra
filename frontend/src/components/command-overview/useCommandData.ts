import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import api from "@/lib/api-client";
import { daysBetween } from "@/components/ledger-ui";

/** Read either camelCase or snake_case keys from backend payloads. */
type ApiRow = Record<string, unknown>;

function isApiRow(value: unknown): value is ApiRow {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function apiRows(value: unknown, resource: string): ApiRow[] {
  if (value == null) return [];
  if (!Array.isArray(value) || !value.every(isApiRow)) {
    throw new Error(`Invalid ${resource} response.`);
  }
  return value;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function pick(obj: unknown, ...keys: string[]): unknown {
  if (!isApiRow(obj)) return undefined;
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
}

export function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function parseYMD(value?: string | null): number {
  if (!value) return Infinity;
  const timestamp = Date.parse(String(value).slice(0, 10));
  return Number.isNaN(timestamp) ? Infinity : timestamp;
}

export type AreaKey = "Sales" | "Procurement" | "Warehouse" | "Finance" | "Checker";

export interface PriorityRow {
  id: string;
  area: AreaKey;
  item: string;
  itemSub?: string;
  owner: string;
  nextStep: string;
  targetDate: string | null;
  overdue: boolean;
  approaching: boolean;
  to: string;
}

export interface InventoryAlert {
  id: string;
  sku: string;
  name: string;
  stock: number;
  reorderLevel: number | null;
  forecastNote: string;
  status: "Out of Stock" | "Low Stock" | "Reorder Soon";
  severity: "critical" | "attention" | "warn";
}

export interface OpAlert {
  id: string;
  area: string;
  issue: string;
  detail?: string;
  owner: string;
  priority: "Critical" | "High" | "Medium" | "Info";
  targetDate: string | null;
  overdue: boolean;
  to: string;
}

const DOC_PATH: Record<string, string> = {
  sales_order: "/app/sales-orders",
  sales_invoice: "/app/invoices",
  proforma: "/app/proformas",
  purchase_order: "/app/purchase-orders",
  purchase_invoice: "/app/purchases",
  payment: "/app/queue",
  grn: "/app/grn",
  dispatch: "/app/dispatches",
};

const TASK_AREA: Record<string, AreaKey> = {
  sales_order: "Sales",
  sales_invoice: "Sales",
  proforma: "Sales",
  purchase_order: "Procurement",
  purchase_invoice: "Procurement",
  payment: "Finance",
  grn: "Warehouse",
  dispatch: "Warehouse",
};

function taskDocLabel(task: ApiRow): string {
  const number = task.doc_number ?? task.docNumber ?? null;
  const type = String(task.doc_type ?? task.docType ?? "");
  const label = type.replace(/_/g, " ").replace(/\b\w/g, (letter: string) => letter.toUpperCase());
  return number ? `${label} ${number}` : label || "Document";
}

/**
 * Fallback data used only while the unified Command Centre endpoint is disabled.
 * The detailed inventory, alert and finance registers remain in their workspaces.
 */
export function useCommandData() {
  const cashAccountsQ = useQuery({
    queryKey: ["cmd-cash-accounts"],
    queryFn: async () => apiRows(await api.cashFlow.accounts.list(), "cash accounts"),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const cashSummaryQ = useQuery({
    queryKey: ["cmd-cash-summary"],
    queryFn: () => api.cashFlow.summary(),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  const cashForecastQ = useQuery({
    queryKey: ["cmd-cash-forecast"],
    queryFn: () => api.cashFlow.forecast.get("daily", "with_commitments"),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  const invoicesQ = useQuery({
    queryKey: ["cmd-invoices"],
    queryFn: async () => apiRows(await api.invoices.list("all"), "invoices"),
    staleTime: 30_000,
  });
  const purchasesQ = useQuery({
    queryKey: ["cmd-purchases"],
    queryFn: async () => apiRows(await api.purchaseInvoices.list("all"), "purchase invoices"),
    staleTime: 30_000,
  });
  const debtorsQ = useQuery({
    queryKey: ["cmd-debtors"],
    queryFn: async () => apiRows(await api.debtors.list(), "debtors"),
    staleTime: 60_000,
  });
  const salesOrdersQ = useQuery({
    queryKey: ["cmd-sales-orders"],
    queryFn: async () => apiRows(await api.goodsSalesOrders.list(), "sales orders"),
    staleTime: 60_000,
  });
  const dispatchesQ = useQuery({
    queryKey: ["cmd-dispatches"],
    queryFn: async () => apiRows(await api.goodsDispatches.list(), "dispatches"),
    staleTime: 60_000,
  });
  const tasksQ = useQuery({
    queryKey: ["cmd-tasks-open"],
    queryFn: async () =>
      apiRows(await api.workflowTasks.list({ status: "open" }), "workflow tasks"),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const loading =
    cashAccountsQ.isLoading ||
    cashSummaryQ.isLoading ||
    cashForecastQ.isLoading ||
    invoicesQ.isLoading ||
    purchasesQ.isLoading ||
    debtorsQ.isLoading ||
    salesOrdersQ.isLoading ||
    dispatchesQ.isLoading ||
    tasksQ.isLoading;

  const availableCash = useMemo(() => {
    const accounts = cashAccountsQ.data ?? [];
    if (accounts.length > 0) {
      return accounts
        .filter((account) => {
          if (account.status && String(account.status).toLowerCase() !== "active") return false;
          const type = String(
            pick(account, "accountType", "account_type", "type") ?? "BANK",
          ).toUpperCase();
          return type === "BANK" || type === "CASH";
        })
        .reduce((sum: number, account) => {
          const balance = num(
            pick(account, "currentBalance", "current_balance", "balance", "amount"),
          );
          const restricted = num(
            pick(account, "restrictedBalance", "restricted_balance", "restricted"),
          );
          const availableRaw = pick(account, "availableForOperations", "available_for_operations");
          return sum + (availableRaw !== undefined ? num(availableRaw) : balance - restricted);
        }, 0);
    }
    return num(pick(cashSummaryQ.data, "currentAvailableCash", "current_available_cash"));
  }, [cashAccountsQ.data, cashSummaryQ.data]);

  const receivables = useMemo(() => {
    const list = invoicesQ.data ?? [];
    const open = list.filter(
      (invoice) => invoice.status !== "paid" && invoice.status !== "rejected",
    );
    const isOverdue = (invoice: ApiRow) =>
      invoice.status === "overdue" ||
      (!!invoice.due_date &&
        invoice.status !== "paid" &&
        invoice.status !== "rejected" &&
        daysBetween(String(invoice.due_date)) > 0);
    const overdue = open.filter(isOverdue);
    const dueSoon = open.filter((invoice) => {
      if (!invoice.due_date || isOverdue(invoice)) return false;
      const days = daysBetween(String(invoice.due_date));
      return days <= 0 && days >= -30;
    });
    return {
      total: open.reduce((sum, invoice) => sum + num(invoice.amount), 0),
      count: open.length,
      dueSoonCount: dueSoon.length,
      dueSoonTotal: dueSoon.reduce((sum, invoice) => sum + num(invoice.amount), 0),
      overdueCount: overdue.length,
      overdueTotal: overdue.reduce((sum, invoice) => sum + num(invoice.amount), 0),
      overdue,
    };
  }, [invoicesQ.data]);

  const payables = useMemo(() => {
    const list = purchasesQ.data ?? [];
    const isOpen = (purchase: ApiRow) =>
      !["paid", "rejected", "cancelled"].includes(String(purchase.status));
    const open = list.filter(isOpen);
    const isOverdue = (purchase: ApiRow) =>
      String(purchase.status) === "overdue" ||
      (!!purchase.due_date && isOpen(purchase) && daysBetween(String(purchase.due_date)) > 0);
    const overdue = open.filter(isOverdue);
    const dueSoon = open.filter((purchase) => {
      if (!purchase.due_date || isOverdue(purchase)) return false;
      const days = daysBetween(String(purchase.due_date));
      return days <= 0 && days >= -30;
    });
    return {
      total: open.reduce((sum, purchase) => sum + num(purchase.amount), 0),
      count: open.length,
      dueSoonCount: dueSoon.length,
      dueSoonTotal: dueSoon.reduce((sum, purchase) => sum + num(purchase.amount), 0),
      overdueCount: overdue.length,
      overdueTotal: overdue.reduce((sum, purchase) => sum + num(purchase.amount), 0),
    };
  }, [purchasesQ.data]);

  const debtorName = useMemo(() => {
    const names = new Map<string, string>();
    for (const debtor of debtorsQ.data ?? []) {
      if (typeof debtor.id === "string") {
        names.set(debtor.id, typeof debtor.name === "string" ? debtor.name : debtor.id);
      }
    }
    return (id?: string | null) => (id ? (names.get(id) ?? "—") : "—");
  }, [debtorsQ.data]);

  const priorities = useMemo<PriorityRow[]>(() => {
    const rows: PriorityRow[] = [];
    for (const task of tasksQ.data ?? []) {
      const docType = String(task.doc_type ?? task.docType ?? "");
      const area: AreaKey = TASK_AREA[docType] ?? "Finance";
      const ownerRole = String(task.owner_role ?? task.ownerRole ?? "");
      const finalArea: AreaKey =
        /checker/i.test(ownerRole) ||
        (/review|approval/i.test(String(task.required_action ?? "")) && area !== "Warehouse")
          ? /checker/i.test(ownerRole)
            ? "Checker"
            : area
          : area;
      const due = nullableString(task.due_date ?? task.dueDate);
      const overdue = (!!due && daysBetween(due) > 0) || String(task.priority) === "urgent";
      rows.push({
        id: String(task.id),
        area: finalArea,
        item: taskDocLabel(task),
        itemSub: String(task.counterparty ?? task.required_action ?? "").slice(0, 80) || undefined,
        owner: ownerRole
          ? ownerRole.replace(/_/g, " ").replace(/\b\w/g, (letter: string) => letter.toUpperCase())
          : "Operations",
        nextStep: String(task.required_action ?? task.requiredAction ?? "Review document"),
        targetDate: due,
        overdue,
        approaching: !!due && !overdue && daysBetween(due) >= -3,
        to: DOC_PATH[docType] ?? "/app/tasks",
      });
    }
    if (rows.length < 4) {
      for (const invoice of receivables.overdue.slice(0, 3)) {
        rows.push({
          id: `recv-${invoice.id}`,
          area: "Finance",
          item: `Overdue invoice ${invoice.invoice_number ?? ""}`.trim(),
          itemSub: typeof invoice.debtor_id === "string" ? debtorName(invoice.debtor_id) : "—",
          owner: "Treasury",
          nextStep: "Follow up with customer",
          targetDate: nullableString(invoice.due_date),
          overdue: true,
          approaching: false,
          to: "/app/invoices",
        });
      }
    }
    if (rows.length < 6) {
      for (const dispatch of (dispatchesQ.data ?? [])
        .filter((item) =>
          ["on_hold", "hold"].includes(
            String(item.status ?? item.shipping_status ?? "").toLowerCase(),
          ),
        )
        .slice(0, 2)) {
        rows.push({
          id: `disp-${dispatch.id}`,
          area: "Warehouse",
          item: `Dispatch ${pick(dispatch, "dispatchNumber", "dispatch_number", "dispatch_no") ?? ""} on hold`.trim(),
          itemSub: nullableString(pick(dispatch, "customerName", "customer_name")) ?? undefined,
          owner: "Warehouse",
          nextStep: "Prepare dispatch",
          targetDate: nullableString(
            pick(dispatch, "expectedDate", "expected_date", "createdAt", "created_at"),
          ),
          overdue: false,
          approaching: true,
          to: "/app/dispatches",
        });
      }
    }
    rows.sort((a, b) => {
      const rank = (row: PriorityRow) => (row.overdue ? 0 : row.approaching ? 1 : 2);
      return rank(a) - rank(b) || parseYMD(a.targetDate) - parseYMD(b.targetDate);
    });
    return rows.slice(0, 8);
  }, [tasksQ.data, receivables.overdue, dispatchesQ.data, debtorName]);

  const sales = useMemo(() => {
    const orders = salesOrdersQ.data ?? [];
    const invoices = invoicesQ.data ?? [];
    const dispatches = dispatchesQ.data ?? [];
    const orderValue = (order: ApiRow) =>
      num(pick(order, "grandTotal", "grand_total", "totalAmount", "total_amount", "amount"));
    const status = (item: ApiRow) => String(item.status ?? "").toLowerCase();
    const awaiting = orders.filter((order) =>
      ["sent", "awaiting_acceptance", "pending_acceptance", "awaiting_customer", "draft"].includes(
        status(order),
      ),
    );
    const accepted = orders.filter((order) =>
      ["accepted", "confirmed", "approved", "partially_dispatched", "warehouse_pending"].includes(
        status(order),
      ),
    );
    const dispatchReady = orders.filter(
      (order) =>
        (order.warehouse_status ?? order.warehouseStatus) === "approved" &&
        ["confirmed", "partially_dispatched"].includes(status(order)),
    );
    return {
      totalValue: orders.reduce((sum, order) => sum + orderValue(order), 0),
      count: orders.length,
      awaitingCount: awaiting.length,
      awaitingValue: awaiting.reduce((sum, order) => sum + orderValue(order), 0),
      acceptedCount: accepted.length,
      acceptedValue: accepted.reduce((sum, order) => sum + orderValue(order), 0),
      invoiceCount: invoices.length,
      paidInvoiceCount: invoices.filter((invoice) => status(invoice) === "paid").length,
      invoiceTotal: invoices.reduce((sum, invoice) => sum + num(invoice.amount), 0),
      dispatchReadyCount: Math.max(
        dispatchReady.length,
        dispatches.filter((dispatch) =>
          ["draft", "pending", "packed", "awaiting_pick"].includes(status(dispatch)),
        ).length,
      ),
    };
  }, [salesOrdersQ.data, invoicesQ.data, dispatchesQ.data]);

  const pendingByWorkflow = useMemo(() => {
    const tasks = tasksQ.data ?? [];
    return {
      sales: tasks.filter((task) => (task.doc_type ?? task.docType) === "sales_order").length,
      procurement: tasks.filter((task) => (task.doc_type ?? task.docType) === "purchase_order")
        .length,
      dispatches: tasks.filter((task) => (task.doc_type ?? task.docType) === "dispatch").length,
      tallyIrn: tasks.filter((task) =>
        /irn|eway|ewb|tally/i.test(
          `${task.stage ?? ""} ${task.required_action ?? task.requiredAction ?? ""}`,
        ),
      ).length,
    };
  }, [tasksQ.data]);

  return {
    loading,
    errors: {
      cash: cashAccountsQ.isError && cashSummaryQ.isError,
      cashForecast: cashForecastQ.isError,
      receivables: invoicesQ.isError,
      payables: purchasesQ.isError,
      sales: salesOrdersQ.isError || invoicesQ.isError || dispatchesQ.isError,
      tasks: tasksQ.isError,
    },
    availableCash,
    cashForecast: cashForecastQ.data,
    receivables,
    payables,
    debtorName,
    priorities,
    sales,
    pendingByWorkflow,
    openTaskCount: (tasksQ.data ?? []).length,
    refetch: {
      all: () => {
        void cashAccountsQ.refetch();
        void cashSummaryQ.refetch();
        void cashForecastQ.refetch();
        void invoicesQ.refetch();
        void purchasesQ.refetch();
        void debtorsQ.refetch();
        void salesOrdersQ.refetch();
        void dispatchesQ.refetch();
        void tasksQ.refetch();
      },
    },
  };
}

export type CommandData = ReturnType<typeof useCommandData>;

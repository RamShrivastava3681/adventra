import { isPastDue, purchaseInvoiceBalance, salesInvoiceBalance } from "@/lib/kpi";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  Wallet,
  ClipboardList,
  FileText,
  Banknote,
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
  ExternalLink,
  TriangleAlert,
  Shield,
  LayoutDashboard,
  Gauge,
  Landmark,
  Layers,
  Receipt,
  CreditCard,
  Truck,
  FileDiff,
  Store,
  type LucideIcon,
} from "lucide-react";
import api from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import {
  PageHeader,
  Card,
  EmptyState,
  StatusPill,
  fmtMoney,
  EmbeddedPageContext,
} from "@/components/ledger-ui";
import { StatTile } from "@/components/workbench";
import { TransactionPagination } from "@/components/transaction-filters";
import { TableSkeleton, StatSkeleton } from "@/components/skeletons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const Route = createFileRoute("/app/finance-workbench")({
  component: FinanceWorkbenchPage,
});

/* ────────────────────────────────────────────────────────────────────────────
 * Finance Workbench — same tab format as the Sales / Procurement / Warehouse
 * workbenches (PageHeader + same-page NavTab bar + workbench overview +
 * lazy panels). Every table row is a real open WorkflowTask created by the
 * backend at each handoff; Current Status / Next Step / Owner come straight
 * from the task record (docStatus / requiredAction / ownerRole). KPI and
 * panel counts are computed from live document data. No new statuses,
 * stages, processes or actions are invented here — the underlying document
 * pages remain the place where work is performed.
 *
 * Data sources (all existing, read-only):
 *  - /workflow-tasks?status=open        → work-items table
 *  - /invoices                           → KPI (sales invoices awaiting action)
 *  - /purchase-invoices                  → KPI (supplier invoices pending)
 *  - /purchase-orders (proformas, sales) → KPI (proformas awaiting funding)
 * ──────────────────────────────────────────────────────────────────────── */

type Task = {
  id: string;
  workflow_type: string;
  stage: string;
  doc_type: string;
  doc_id: string;
  doc_number: string | null;
  counterparty: string | null;
  doc_status: string | null;
  owner_role: string;
  assigned_user: string | null;
  required_action: string;
  next_action: string | null;
  priority: "low" | "normal" | "high" | "urgent";
  due_date: string | null;
  amount: number | null;
  latest_update: string | null;
  status: "open" | "done" | "cancelled";
  created_at: string;
  updated_at: string;
  overdue?: boolean;
};

/** Finance workbench items are limited to invoice and payment operations. */
const FINANCE_WF_TYPES = new Set([
  "sales_invoice",
  "purchase_invoice",
  "payment",
]);

const WF_TYPE_LABEL: Record<string, string> = {
  sales_invoice: "Sales Invoice",
  purchase_invoice: "Purchase Invoice",
  payment: "Payment",
};

/** owner_role → the team currently responsible for the next step. */
const OWNER_LABEL: Record<string, string> = {
  treasury: "Treasury",
  finance: "Treasury",
  checker: "Checker",
  sales: "Sales",
  procurement: "Procurement",
  operations: "Operations",
  warehouse: "Warehouse",
  client: "Customer",
};

/** Where does this document live? Same mapping the unified queue uses. */
function docAppPath(t: Task): string {
  switch (t.doc_type) {
    case "sales_invoice":
      return "/app/invoices";
    case "purchase_invoice":
      return "/app/purchases";
    case "payment":
      return "/app/queue";
    default:
      return "/app/tasks";
  }
}

/** Compact primary-action label for the engine stage (UI label only —
 *  the button deep-links to the existing document page in every case). */
function actionLabel(t: Task): string {
  const stage = (t.stage ?? "").toLowerCase();
  if (stage.includes("checker") || stage.includes("approv")) return "Review";
  if (stage.includes("treasury") || stage.includes("payment") || stage.includes("fund"))
    return "Fund";
  if (stage.includes("dispatch") || stage.includes("ship")) return "Dispatch";
  if (t.overdue) return "Follow Up";
  return "Open";
}

function isTreasuryAction(t: Pick<Task, "stage" | "required_action">): boolean {
  const stage = `${t.stage ?? ""} ${t.required_action ?? ""}`.toLowerCase();
  return stage.includes("treasury") || stage.includes("payment") || stage.includes("fund");
}

function todayYMD(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysOverdue(due: string | null | undefined): number {
  if (!due) return 0;
  const dueDay = String(due).slice(0, 10);
  if (dueDay >= todayYMD()) return 0;
  const diff = Math.floor((new Date(todayYMD()).getTime() - new Date(dueDay).getTime()) / 86400000);
  return Math.max(0, diff);
}

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

type FilterKey = "all" | "sales_invoices" | "purchase_invoices" | "payments";

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: "all", label: "All" },
  { key: "sales_invoices", label: "Sales Invoices" },
  { key: "purchase_invoices", label: "Purchase Invoices" },
  { key: "payments", label: "Payments" },
];

const PAGE_SIZE = 15;

/* ── Same-page sections — tab clicks switch content below, never navigate ── */
type FinanceSection =
  | "workbench"
  | "cash"
  | "treasury"
  | "bulk"
  | "sales-invoices"
  | "purchase-invoices"
  | "expenses"
  | "dispatches"
  | "amazon-settlements"
  | "credit-debit-notes";

const CashPanel = lazy(() =>
  import("@/routes/app.cash-flow").then((m) => ({ default: m.CashFlowPage })),
);
const TreasuryPanel = lazy(() =>
  import("@/routes/app.queue").then((m) => ({ default: m.QueuePage })),
);
const BulkPanel = lazy(() =>
  import("@/routes/app.bulk-payments").then((m) => ({ default: m.BulkPaymentsPage })),
);
const SalesInvoicesPanel = lazy(() =>
  import("@/routes/app.invoices").then((m) => ({ default: m.InvoicesPage })),
);
const PurchaseInvoicesPanel = lazy(() =>
  import("@/routes/app.purchases").then((m) => ({ default: m.PurchasesPage })),
);
const ExpensesPanel = lazy(() =>
  import("@/routes/app.expenses").then((m) => ({ default: m.ExpensesPage })),
);
const DispatchesPanel = lazy(() =>
  import("@/routes/app.finance-dispatches").then((m) => ({
    default: m.FinanceDispatchOrdersPanel,
  })),
);
const CreditDebitNotesPanel = lazy(() =>
  import("@/routes/app.credit-debit-notes-workbench").then((m) => ({
    default: m.CreditDebitNotesWorkbenchPage,
  })),
);
function SectionFallback() {
  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 md:px-8 md:py-8">
      <TableSkeleton rows={6} cols={8} />
    </div>
  );
}

/* Purchase-invoice statuses awaiting processing/approval (not terminal). */
const PENDING_PI_STATUSES = new Set(["draft", "pending", "verified", "overdue", "disputed"]);

function FinanceWorkbenchPage() {
  const { isAdmin, isSuperAdmin, isOperations, isTreasury } = useAuth();
  const canMatch = isAdmin || isSuperAdmin || isTreasury;
  void isAdmin;
  void isOperations;
  void isTreasury;
  const navigate = useNavigate();
  const [section, setSection] = useState<FinanceSection>("workbench");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState(isTreasury ? "treasury" : "all");
  const [page, setPage] = useState(1);
  /* The document a work item wants opened. The target tab reads the id and
   * opens that record's modal, then calls back so the request is cleared. */
  const [pendingDoc, setPendingDoc] = useState<{ docType: string; docId: string } | null>(null);
  const clearPendingDoc = () => setPendingDoc(null);

  /* Row-level open: switch to the doc's tab AND open that very document. */
  function openDoc(t: Task) {
    switch (t.doc_type) {
      case "sales_invoice":
        setPendingDoc({ docType: t.doc_type, docId: t.doc_id });
        setSection(isTreasuryAction(t) ? "treasury" : "sales-invoices");
        return;
      case "purchase_invoice":
        setPendingDoc({ docType: t.doc_type, docId: t.doc_id });
        setSection(isTreasuryAction(t) ? "treasury" : "purchase-invoices");
        return;
      case "payment":
        setSection("treasury");
        return;
      default:
        navigate({ to: docAppPath(t as any) as any });
    }
  }

  /* ── Open workflow tasks (engine data — same endpoint as My Queue) ── */
  const tasksQ = useQuery({
    queryKey: ["finance-workbench-tasks"],
    queryFn: () => api.workflowTasks.list({ status: "open" }),
    refetchInterval: 60_000,
  });

  /* ── Sales invoices (KPI: awaiting approval / overdue) ── */
  const salesQ = useQuery({
    queryKey: ["finance-workbench-sales-invoices"],
    queryFn: () => api.invoices.list(),
  });

  /* ── Purchase invoices (KPI: pending processing) ── */
  const purchasesQ = useQuery({
    queryKey: ["finance-workbench-purchase-invoices"],
    queryFn: () => api.purchaseInvoices.list(),
  });

  const tasks: Task[] = ((tasksQ.data ?? []) as Task[]).filter((t) =>
    FINANCE_WF_TYPES.has(t.workflow_type),
  );

  const sales: any[] = useMemo(() => (salesQ.data ?? []) as any[], [salesQ.data]);
  const purchaseInvoices: any[] = useMemo(
    () => (purchasesQ.data ?? []) as any[],
    [purchasesQ.data],
  );

  /* ── KPIs — computed from live document data ── */
  const kpis = useMemo(() => {
    const salesAwaiting = sales.filter((i) =>
      ["pending", "submitted", "awaiting_approval"].includes(String(i.status ?? "").toLowerCase()),
    ).length;
    const purchasePending = purchaseInvoices.filter((i) =>
      PENDING_PI_STATUSES.has(String(i.status ?? "").toLowerCase()),
    ).length;
    const paymentsOpen = tasks.filter((t) => t.workflow_type === "payment").length;
    // Only invoices that still have money owed: paid and draft ones are not overdue.
    const overdueSales = sales.filter((i) => isPastDue(i) && salesInvoiceBalance(i) > 0).length;
    const overduePurchases = purchaseInvoices.filter(
      (i) => isPastDue(i) && purchaseInvoiceBalance(i) > 0,
    ).length;
    return { salesAwaiting, purchasePending, paymentsOpen, overdueSales, overduePurchases };
  }, [sales, purchaseInvoices, tasks]);

  /* ── Work-items: filter tabs + compact search/selects (all client-side) ── */
  const filtered = useMemo(() => {
    let list = tasks;
    if (filter === "sales_invoices")
      list = list.filter((t) => t.workflow_type === "sales_invoice");
    else if (filter === "purchase_invoices")
      list = list.filter((t) => t.workflow_type === "purchase_invoice");
    else if (filter === "payments") list = list.filter((t) => t.workflow_type === "payment");
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((t) =>
        [t.doc_number, t.counterparty, t.required_action, t.doc_status]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q)),
      );
    }
    if (owner !== "all") {
      list = list.filter((t) => (t.owner_role ?? "").toLowerCase() === owner.toLowerCase());
    }
    // Priority order: overdue → priority → due date → newest
    return [...list].sort(
      (a, b) =>
        Number(!!b.overdue) - Number(!!a.overdue) ||
        (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) ||
        (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") ||
        String(b.created_at).localeCompare(String(a.created_at)),
    );
  }, [tasks, filter, query, owner]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  useEffect(() => setPage(1), [filter, query, owner]);
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  /* ── Owner options derived from live tasks ── */
  const ownerOptions = useMemo(() => {
    const roles = new Map<string, string>();
    for (const t of tasks) {
      const raw = (t.owner_role ?? "").trim();
      if (raw) roles.set(raw.toLowerCase(), OWNER_LABEL[raw] ?? raw);
    }
    return [...roles.entries()]
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [tasks]);

  /* ── Needs attention — live overdue invoices only ── */
  const attention = useMemo(() => {
    const rows = [
      ...sales.map((i) => ({ ...i, balance: salesInvoiceBalance(i) })),
      ...purchaseInvoices.map((i) => ({ ...i, balance: purchaseInvoiceBalance(i) })),
    ]
      .filter((i) => isPastDue(i) && i.balance > 0)
      .map((i: any) => ({
        number: i.invoice_number ?? "—",
        party: i.debtor?.name ?? i.vendor?.name ?? i.counterparty ?? "—",
        days: i.due_date ? daysOverdue(String(i.due_date)) : 0,
        amount: i.balance,
      }))
      .sort((a, b) => b.days - a.days)
      .slice(0, 5);
    return rows;
  }, [sales, purchaseInvoices]);

  const overdueTotal = kpis.overdueSales + kpis.overduePurchases;
  const loading = tasksQ.isLoading || salesQ.isLoading || purchasesQ.isLoading;

  return (
    <div>
      <PageHeader
        eyebrow="Finance"
        title="Finance Workbench"
        icon={<Wallet className="h-5 w-5" />}
        description="Track receivables, payables, cash and treasury actions."
        actions={
          <button
            onClick={() => setSection("bulk")}
            className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md"
          >
            + New Bulk Payment
          </button>
        }
      />

      {/* ── Finance navigation — same-page sections, no route change ── */}
      <div className="border-b border-border bg-background">
        <div className="mx-auto w-full max-w-[1440px] px-4 py-2.5 md:px-8">
          <nav className="flex flex-wrap gap-1" aria-label="Finance sections">
            <NavTab label="Workbench" icon={LayoutDashboard} active={section === "workbench"} onClick={() => setSection("workbench")} />
            <NavTab label="Cash Command" icon={Gauge} active={section === "cash"} onClick={() => setSection("cash")} />
            <NavTab label="Treasury" icon={Landmark} active={section === "treasury"} onClick={() => setSection("treasury")} />
            <NavTab label="Bulk Payments" icon={Layers} active={section === "bulk"} onClick={() => setSection("bulk")} />
            <NavTab label="Sales Invoices" icon={FileText} active={section === "sales-invoices"} onClick={() => setSection("sales-invoices")} />
            <NavTab label="Purchase Invoices" icon={Receipt} active={section === "purchase-invoices"} onClick={() => setSection("purchase-invoices")} />
            <NavTab label="Expenses" icon={CreditCard} active={section === "expenses"} onClick={() => setSection("expenses")} />
            <NavTab label="Dispatch Orders" icon={Truck} active={section === "dispatches"} onClick={() => setSection("dispatches")} />
            <NavTab label="Credit / Debit Notes" icon={FileDiff} active={section === "credit-debit-notes"} onClick={() => setSection("credit-debit-notes")} />
            {canMatch && <NavTab label="Marketplace settlements" icon={Store} active={section === "amazon-settlements"} onClick={() => setSection("amazon-settlements")} />}
          </nav>
        </div>
      </div>

      {section === "workbench" ? (
        <div className="mx-auto w-full max-w-[1440px] space-y-6 px-4 py-6 md:px-8 md:py-8">
        {/* ── KPI cards ── */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {loading ? (
            <>
              <StatSkeleton />
              <StatSkeleton />
              <StatSkeleton />
              <StatSkeleton />
            </>
          ) : (
            <>
              <StatTile
                label="Sales invoices to review"
                value={kpis.salesAwaiting}
                hint="Sent for review, not approved yet"
                icon={<ClipboardList className="h-4 w-4" />}
                tone="amber"
                onClick={() => setFilter("sales_invoices")}
              />
              <StatTile
                label="Supplier invoices to process"
                value={kpis.purchasePending}
                hint="Draft, pending or verified"
                icon={<FileText className="h-4 w-4" />}
                tone="amber"
                onClick={() => setFilter("purchase_invoices")}
              />
              <StatTile
                label="Payments to process"
                value={kpis.paymentsOpen}
                hint="Waiting with treasury"
                icon={<Banknote className="h-4 w-4" />}
                tone="blue"
                onClick={() => setFilter("payments")}
              />
              <StatTile
                label="Overdue invoices"
                value={overdueTotal}
                hint={`${kpis.overdueSales} from customers, ${kpis.overduePurchases} to suppliers`}
                icon={<TriangleAlert className="h-4 w-4" />}
                tone="red"
                onClick={() => setFilter("all")}
              />
            </>
          )}
        </div>

        {/* ── Workbench filter tabs + compact search/selects ── */}
        <div className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors ${
                filter === f.key
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {f.label}
            </button>
          ))}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search document, counterparty…"
              aria-label="Search finance work items"
              className="h-9 w-72 max-w-full rounded-md border border-border bg-card px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
            />
            <select
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              aria-label="Filter by owner"
              className="h-8 rounded-md border border-border bg-card px-2 text-xs text-foreground focus:border-primary focus:outline-none"
            >
              <option value="all">All owners</option>
              {ownerOptions.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* ── Main content: work items (75%) + needs attention (25%) ── */}
        <div className="grid gap-6 lg:grid-cols-4">
          {/* LEFT — Finance work items */}
          <Card
            className="lg:col-span-3"
            title="Finance work items"
            action={
              <button
                onClick={() => setFilter("all")}
                className="text-xs font-medium text-primary hover:underline"
              >
                View all
              </button>
            }
          >
            {loading ? (
              <TableSkeleton rows={6} cols={7} />
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={<Wallet className="h-6 w-6" />}
                title="You're all caught up"
                description="No finance work currently requires your attention."
              />
            ) : (
              <>
                <p className="mb-3 text-xs text-muted-foreground">
                  Invoices and payments that need action before the next step.
                </p>
                <div className="-mx-5 overflow-x-auto table-wrap">
                  <table className="table-premium w-full text-sm [&_td]:!px-3 [&_th]:!px-3">
                    <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      <tr className="border-b border-border bg-muted/40">
                        <th className="px-3 py-2 text-left font-medium">Document</th>
                        <th className="px-3 py-2 text-left font-medium">Counterparty</th>
                        <th className="px-3 py-2 text-right font-medium">Value</th>
                        <th className="px-3 py-2 text-left font-medium">Current Status</th>
                        <th className="px-3 py-2 text-left font-medium">Next Step</th>
                        <th className="px-3 py-2 text-left font-medium">Owner</th>
                        <th className="px-3 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageItems.map((t) => (
                        <tr
                          key={t.id}
                          className="border-b border-border/60 transition-colors hover:bg-muted/30"
                        >
                          {/* Document */}
                          <td className="px-3 py-2.5">
                            <button
                              onClick={() => openDoc(t)}
                              className="text-left font-mono text-[13px] font-semibold tracking-tight text-foreground hover:text-primary"
                              title={`Open ${WF_TYPE_LABEL[t.workflow_type] ?? t.workflow_type}`}
                            >
                              {t.doc_number ?? "—"}
                            </button>
                            <div className="mt-0.5 flex items-center gap-2">
                              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                                {WF_TYPE_LABEL[t.workflow_type] ?? t.workflow_type}
                              </span>
                              {t.overdue && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-destructive">
                                  <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
                                  Overdue
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Counterparty */}
                          <td className="px-3 py-2.5 text-[13px]">{t.counterparty ?? "—"}</td>

                          {/* Value */}
                          <td className="px-3 py-2.5 text-right">
                            <span className="num text-[13px] font-medium">
                              {t.amount != null ? fmtMoney(t.amount) : "—"}
                            </span>
                          </td>

                          {/* Current Status */}
                          <td className="px-3 py-2.5">
                            {t.doc_status ? (
                              <StatusPill status={t.doc_status} />
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </td>

                          {/* Next Step — the engine's own required action */}
                          <td
                            className="max-w-[220px] truncate px-3 py-2.5 text-[13px] text-muted-foreground"
                            title={t.required_action}
                          >
                            {t.required_action}
                          </td>

                          {/* Owner */}
                          <td className="px-3 py-2.5 text-[13px] text-muted-foreground">
                            {OWNER_LABEL[t.owner_role] ?? t.owner_role}
                          </td>

                          {/* Action */}
                          <td className="whitespace-nowrap px-3 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                onClick={() => openDoc(t)}
                                className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md"
                              >
                                {actionLabel(t)}
                              </button>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <button
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
                                    aria-label="More actions"
                                  >
                                    <MoreHorizontal className="h-4 w-4" />
                                  </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-48">
                                  <DropdownMenuItem onClick={() => openDoc(t)}>
                                    <ExternalLink className="h-3.5 w-3.5" /> Open document
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onClick={() => setSection("treasury")}>
                                    Open Treasury
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {totalPages > 1 && (
                  <div className="mt-4 flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      Showing {(safePage - 1) * PAGE_SIZE + 1}–
                      {Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        disabled={safePage <= 1}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40"
                        aria-label="Previous page"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <span className="px-1 font-medium">
                        {safePage} / {totalPages}
                      </span>
                      <button
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        disabled={safePage >= totalPages}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40"
                        aria-label="Next page"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </Card>

          {/* RIGHT — Needs attention */}
          <div className="space-y-6">
            <Card
              title="Needs attention"
              action={
                <button
                  onClick={() => setSection("sales-invoices")}
                  className="text-xs font-medium text-muted-foreground hover:text-primary"
                >
                  View all
                </button>
              }
            >
              {loading ? (
                <TableSkeleton rows={4} cols={1} />
              ) : attention.length === 0 ? (
                <EmptyState
                  icon={<Banknote className="h-6 w-6" />}
                  title="Nothing overdue"
                  description="No invoices are currently past their due date."
                />
              ) : (
                <div className="divide-y divide-border/70">
                  {attention.map((r) => (
                    <div key={r.number} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="font-mono text-[13px] font-semibold text-foreground">
                          {r.number}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {r.party}
                          {r.amount != null ? ` · ${fmtMoney(r.amount)}` : ""}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {r.days > 0 ? `${r.days}d overdue` : "Due today"}
                        </div>
                      </div>
                      {r.days > 0 && (
                        <span className="shrink-0 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive">
                          {r.days}d overdue
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card
              title="Treasury queue"
              action={
                <button
                  onClick={() => setSection("treasury")}
                  className="text-xs font-medium text-muted-foreground hover:text-primary"
                >
                  Open
                </button>
              }
            >
              {loading ? (
                <TableSkeleton rows={3} cols={1} />
              ) : (
              <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-[13px] font-semibold text-foreground">Open payments</div>
                      <div className="text-xs text-muted-foreground">Awaiting treasury action</div>
                    </div>
                    <span className="num shrink-0 text-lg font-semibold text-foreground">
                      {kpis.paymentsOpen}
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-3 border-t border-border/60 pt-4">
                    <div>
                      <div className="text-[13px] font-semibold text-foreground">
                        Sales awaiting approval
                      </div>
                      <div className="text-xs text-muted-foreground">Waiting for review</div>
                    </div>
                    <span
                      className={`num shrink-0 text-lg font-semibold ${kpis.salesAwaiting > 0 ? "text-sem-attention" : "text-muted-foreground"}`}
                    >
                      {kpis.salesAwaiting}
                    </span>
                  </div>
                  {overdueTotal > 0 && (
                    <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3">
                      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {overdueTotal} invoice{overdueTotal === 1 ? " is" : "s are"} past due. Follow
                        up for collection or payment.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </Card>
          </div>
        </div>
        </div>
      ) : (
        <EmbeddedPageContext.Provider value={true}>
        <Suspense fallback={<SectionFallback />}>
          {section === "amazon-settlements" && canMatch && <AmazonOrderSettlementPanel />}
          {section === "cash" && <CashPanel />}
          {section === "treasury" && (
            <TreasuryPanel
              openInvoice={
                pendingDoc?.docType === "sales_invoice" || pendingDoc?.docType === "purchase_invoice"
                  ? pendingDoc.docId
                  : undefined
              }
              openInvoiceKind={
                pendingDoc?.docType === "sales_invoice"
                  ? "sale"
                  : pendingDoc?.docType === "purchase_invoice"
                    ? "purchase"
                    : undefined
              }
              onOpenInvoiceHandled={clearPendingDoc}
            />
          )}
          {section === "bulk" && <BulkPanel />}
          {section === "sales-invoices" && (
            <SalesInvoicesPanel
              viewId={pendingDoc?.docType === "sales_invoice" ? pendingDoc.docId : undefined}
              onViewHandled={clearPendingDoc}
            />
          )}
          {section === "purchase-invoices" && (
            <PurchaseInvoicesPanel
              openInvoice={
                pendingDoc?.docType === "purchase_invoice" ? pendingDoc.docId : undefined
              }
              onOpenHandled={clearPendingDoc}
            />
          )}
          {section === "expenses" && <ExpensesPanel />}
          {section === "dispatches" && (
            <div className="mx-auto w-full max-w-[1440px] px-4 py-6 md:px-8 md:py-8">
              <DispatchesPanel />
            </div>
          )}
          {section === "credit-debit-notes" && (
            <div className="mx-auto w-full max-w-[1440px] px-4 py-6 md:px-8 md:py-8">
              <CreditDebitNotesPanel />
            </div>
          )}
        </Suspense>
        </EmbeddedPageContext.Provider>
      )}
    </div>
  );
}

/* ── Nav tab — same-page button; active = blue text + blue bottom border ── */
function AmazonOrderSettlementPanel() {
  const qc = useQueryClient();
  const [orderId, setOrderId] = useState("");
  const [reportId, setReportId] = useState("");
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [creditedOn, setCreditedOn] = useState("");
  const [verified, setVerified] = useState(false);
  const reports = useMutation({ mutationFn: api.amazonSettlements.reports });
  const preview = useMutation({ mutationFn: () => api.amazonSettlements.previewOrder(orderId.trim(), reportId.trim()) });
  const evidence = preview.data;
  const match = useMutation({
    mutationFn: () => {
      if (!evidence) throw new Error("Review the report first");
      return api.amazonSettlements.matchOrder(evidence.externalOrderId, { evidenceId: evidence.id,
        amount, reference, creditedOn, bankCreditVerified: verified });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["goods-sos"] });
      qc.invalidateQueries({ queryKey: ["wh_sales_orders"] });
    },
  });
  const reset = () => { preview.reset(); match.reset(); setAmount(""); setReference(""); setCreditedOn(""); setVerified(false); };
  const fmt = (p: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(p / 100);
  const input = "mt-1 block w-full rounded-lg border border-border bg-card px-3 py-2 focus:border-primary focus:outline-none";
  const button = "rounded bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50";
  return <>
  <PageHeader
    eyebrow="Finance"
    title="Marketplace settlements"
    icon={<Store className="h-5 w-5" />}
    description="Match delivered marketplace orders to their payout, then close them."
  />
  <div className="mx-auto w-full max-w-[1440px] space-y-6 px-4 py-6 md:px-8 md:py-8">
  <DemoSettlementPanel />
  <Card title="Match a delivered Amazon order">
  <div className="space-y-4 text-sm">
    <p className="text-muted-foreground">Review the Amazon V2 settlement report, then verify the deposit on your bank statement. This does not post an invoice or export to Tally.</p>
    <fieldset disabled={preview.isPending || match.isPending} className="grid gap-3 sm:grid-cols-2">
      <label>Amazon order ID<input className={input} value={orderId} onChange={(e) => { reset(); setOrderId(e.target.value); }} /></label>
      <label>Amazon report ID<input className={input} list="amazon-payout-reports" value={reportId} onChange={(e) => { reset(); setReportId(e.target.value); }} /></label>
      <datalist id="amazon-payout-reports">{reports.data?.map((r) => <option key={r.reportId} value={r.reportId}>{r.from?.slice(0, 10)} – {r.to?.slice(0, 10)}</option>)}</datalist>
      <button className="text-primary underline" disabled={reports.isPending} onClick={() => reports.mutate()}>Load recent report IDs</button>
      <button className={button} disabled={!orderId.trim() || !reportId.trim()} onClick={() => { reset(); preview.mutate(); }}>Preview payout</button>
    </fieldset>
    {reports.isSuccess && <p>{reports.data.length} eligible report(s) loaded. Select one in the report ID field.</p>}
    {reports.isError && <p role="alert">{reports.error.message}</p>}{preview.isError && <p role="alert">{preview.error.message}</p>}
    {evidence && <section className="grid gap-3 border-t pt-4">
      <strong>{evidence.soNumber} · Settlement {evidence.settlementId} · Amazon deposit date {evidence.depositDate}</strong>
      <p>Order gross: {fmt(evidence.grossPaise)} · Fees (signed): {fmt(evidence.feesPaise)} · Other order entries: {fmt(evidence.otherOrderAdjustmentsPaise)} · Order net: {fmt(evidence.netPaise)}</p>
      <p>Whole bank payout to verify: <strong>{fmt(evidence.payoutPaise)}</strong>. Includes other orders and account-level adjustments ({fmt(evidence.accountAdjustmentsPaise)}).</p>
      {match.isSuccess ? <p role="status">Closed · Settlement {match.data.settlementId} matched to bank reference {match.data.bankReference}.</p> :
        <fieldset disabled={match.isPending} className="grid gap-3">
          <label>Actual bank credit (INR)<input className={input} inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setVerified(false); }} /></label>
          <label>Bank UTR / transaction reference<input className={input} value={reference} onChange={(e) => { setReference(e.target.value); setVerified(false); }} /></label>
          <label>Bank credit date<input className={input} type="date" value={creditedOn} onChange={(e) => { setCreditedOn(e.target.value); setVerified(false); }} /></label>
          <label><input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} /> I checked the Amazon deposit against the bank statement and verified that this order is not disputed.</label>
          <button className={button} disabled={!verified || !amount || !reference.trim() || !creditedOn} onClick={() => match.mutate()}>Confirm match &amp; close order</button>
          {match.isError && <p role="alert">{match.error.message}</p>}
        </fieldset>}
    </section>}
  </div>
  </Card>
  </div>
  </>;
}

/** DEMO marketplace orders: delivered orders are matched to a simulated settlement and closed. */
function DemoSettlementPanel() {
  const qc = useQueryClient();
  const orders = useQuery({ queryKey: ["goods-sos", "demo-settlements"], queryFn: () => api.goodsSalesOrders.list() });
  const [selected, setSelected] = useState<string | null>(null);
  const preview = useQuery({ queryKey: ["demo-settlement", selected], enabled: !!selected, retry: false,
    queryFn: () => api.goodsSalesOrders.demoSettlementPreview(selected!) });
  const close = useMutation({
    mutationFn: (id: string) => api.goodsSalesOrders.closeDemoSettlement(id),
    onSuccess: () => {
      for (const queryKey of [["goods-sos"], ["wh_sales_orders"], ["demo-settlement"]]) qc.invalidateQueries({ queryKey });
    },
  });
  const rows = (orders.data ?? []).filter((o: any) => o.demo && o.channel && ["delivered", "closed"].includes(o.workflow_status));
  if (!orders.isLoading && !rows.length) return null;
  const fmt = (p: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(p / 100);
  const data = preview.data;
  const awaiting = rows.filter((o: any) => o.workflow_status !== "closed").length;
  return <Card
    title="DEMO marketplace settlements"
    action={<span className="text-xs text-muted-foreground">{awaiting} awaiting match · {rows.length - awaiting} closed</span>}
  >
    <div className="space-y-4 text-sm">
    <p className="rounded-lg border border-sem-attention/30 bg-sem-attention/10 px-3 py-2 text-xs">
      Simulated settlements for DEMO orders only. No marketplace report is read, and no invoice, receipt, bank entry or Tally posting is created.
    </p>
    {orders.isError && <p role="alert">{orders.error.message}</p>}
    {orders.isLoading ? <TableSkeleton rows={3} /> :
    <TransactionPagination data={rows} getKey={(o: any) => String(o.id)}>
      {(pageRows) => (
        <div className="-mx-5 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr className="border-b border-border bg-muted/40">
                <th className="px-5 py-2 text-left font-medium">Sales order</th>
                <th className="px-4 py-2 text-left font-medium">Channel</th>
                <th className="px-4 py-2 text-right font-medium">Order total</th>
                <th className="px-4 py-2 text-left font-medium">Status</th>
                <th className="px-5 py-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody>{pageRows.map((o: any) => <tr key={o.id} className={`border-b border-border/60 hover:bg-muted/30 ${selected === o.id ? "bg-primary/5" : ""}`}>
              <td className="px-5 py-2.5 font-mono text-[13px]">{o.so_number} <span className="ml-1 rounded border border-sem-attention/40 bg-sem-attention/10 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-sem-attention">DEMO</span></td>
              <td className="px-4 py-2.5">{o.channel}</td>
              <td className="num px-4 py-2.5 text-right">{fmtMoney(o.grand_total)}</td>
              <td className="px-4 py-2.5">{o.workflow_status === "closed"
                ? <span className="inline-flex flex-col"><span className="inline-flex w-fit rounded-full bg-sem-success/15 px-2 py-0.5 text-[11px] font-medium text-sem-success">Closed</span>
                    <span className="mt-0.5 font-mono text-[11px] text-muted-foreground">{o.marketplace_settlement?.settlement_id ?? "matched"}</span></span>
                : <span className="inline-flex rounded-full bg-sem-attention/15 px-2 py-0.5 text-[11px] font-medium text-sem-attention">Delivered · awaiting match</span>}</td>
              <td className="px-5 py-2.5 text-right"><button className={o.workflow_status === "closed" ? "text-xs font-medium text-primary hover:underline" : "rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"}
                onClick={() => { close.reset(); setSelected(o.id); }}>
                {o.workflow_status === "closed" ? "View settlement" : "Match settlement"}</button></td>
            </tr>)}</tbody>
          </table>
        </div>
      )}
    </TransactionPagination>}
    {selected && preview.isLoading && <p>Loading the simulated settlement…</p>}
    {preview.isError && <p role="alert">{preview.error.message}</p>}
    {data && <section className="grid gap-2 rounded-lg border border-border bg-muted/30 p-4">
      <strong>{data.soNumber} · {data.channel} order {data.externalOrderId} · Settlement {data.settlementId}</strong>
      <p>Order total: {fmt(data.grossPaise)} · {data.feeDescription}: −{fmt(data.feePaise)} · Net payout: <strong>{fmt(data.netPaise)}</strong></p>
      <p>Bank reference (simulated UTR): {data.bankReference}</p>
      {data.closed || close.isSuccess ? <p role="status">Closed · Settlement {data.settlementId} matched (simulated).</p> :
        <button className="justify-self-start rounded bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50" disabled={close.isPending}
          onClick={() => close.mutate(data.salesOrderId)}>{close.isPending ? "Closing…" : "Match settlement & close order (simulated)"}</button>}
      {close.isError && <p role="alert">{close.error.message}</p>}
    </section>}
    </div>
  </Card>;
}

function NavTab({
  label,
  icon: Icon,
  active = false,
  onClick,
}: {
  label: string;
  icon?: LucideIcon;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-[13px] font-medium transition-colors ${
        active
          ? "bg-primary text-primary-foreground shadow-sm"
          : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
      }`}
    >
      {Icon && <Icon className="h-4 w-4" />}
      {label}
    </button>
  );
}


import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Banknote,
  CheckCircle2,
  Clock3,
  FileCheck2,
  Package,
  RefreshCw,
  ShoppingBag,
  Truck,
} from "lucide-react";
import { PageHeader, fmtDate, fmtMoney } from "@/components/ledger-ui";
import { PipelineCounter } from "./PipelineCounter";
import { useCommandSummary } from "@/hooks/useCommandSummary";
import { useAuth } from "@/lib/auth-context";
import api from "@/lib/api-client";
import { taskTarget } from "@/lib/workflow-target";

type Priority = "Critical" | "High" | "Medium" | "Normal";
type Area = "Sales" | "Procurement" | "Warehouse" | "Finance" | "Tally" | "Marketplace";
type ActionGroup = "Critical" | "Due today" | "Upcoming";

type CommandSummary = {
  asOf: string;
  visibleAreas: Area[];
  health: { status: "Healthy" | "Attention" | "Critical"; reasons: string[] };
  kpis: {
    availableCash: { value: number; partial: boolean };
    receivables: { total: number; overdueCount: number; overdueTotal: number; partial: boolean };
    payables: {
      total: number;
      dueCount: number;
      dueTotal: number;
      overdueCount: number;
      overdueTotal: number;
      partial: boolean;
    };
    salesPending: { count: number; value: number };
    purchasePending: { count: number };
    dispatchPending: { count: number };
    tallyIrnPending: { count: number };
  };
  actions: Array<{
    id: string;
    area: Area;
    documentType: string;
    documentId: string;
    stage: string | null;
    documentNumber: string | null;
    counterparty: string | null;
    status: string | null;
    owner: string;
    nextAction: string;
    dueDate: string | null;
    priority: Priority;
    ageDays: number;
    linkedDocs: Array<{ type: string; id: string; number: string | null }>;
  }>;
  actionCounts: Record<Area, number>;
  actionsPartial: boolean;
};

type CashForecast = {
  periods?: Array<{
    expectedInflows?: number;
    expectedOutflows?: number;
  }>;
};

type SalesPipelineOrder = {
  status?: string | null;
  warehouse_status?: string | null;
  warehouseStatus?: string | null;
};

type SalesPipelineDispatch = {
  status?: string | null;
  shipping_status?: string | null;
  shippingStatus?: string | null;
};

type SalesPipelineInvoice = {
  status?: string | null;
};

type SalesPipelineSnapshot = {
  orders: SalesPipelineOrder[];
  dispatches: SalesPipelineDispatch[];
  invoices: SalesPipelineInvoice[];
};

type ActivityTask = {
  id?: string;
  workflow_type?: string | null;
  workflowType?: string | null;
  doc_type?: string | null;
  docType?: string | null;
  doc_id?: string | null;
  docId?: string | null;
  doc_number?: string | null;
  docNumber?: string | null;
  counterparty?: string | null;
  owner_role?: string | null;
  ownerRole?: string | null;
  stage?: string | null;
  latest_update?: string | null;
  latestUpdate?: string | null;
  required_action?: string | null;
  requiredAction?: string | null;
  completed_at?: string | null;
  completedAt?: string | null;
  completed_by?: string | null;
  completedBy?: string | null;
  updated_at?: string | null;
  updatedAt?: string | null;
  linked_docs?: Array<{ type: string; id: string; number: string | null }>;
  linkedDocs?: Array<{ type: string; id: string; number: string | null }>;
};

const AREA_ORDER: Area[] = ["Sales", "Procurement", "Warehouse", "Finance", "Tally", "Marketplace"];
const GROUP_ORDER: ActionGroup[] = ["Critical", "Due today", "Upcoming"];
const HEALTH_TONE: Record<CommandSummary["health"]["status"], string> = {
  Healthy: "border-sem-success/25 bg-sem-success/10 text-sem-success",
  Attention: "border-sem-attention/25 bg-sem-attention/10 text-sem-attention",
  Critical: "border-sem-critical/25 bg-sem-critical/10 text-sem-critical",
};

function localToday(): string {
  const today = new Date();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${today.getFullYear()}-${month}-${day}`;
}

function formatUpdatedAt(value: string | null | undefined): string {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not available"
    : date.toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
}

function humanize(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function actionGroup(action: CommandSummary["actions"][number]): ActionGroup {
  const due = action.dueDate ? String(action.dueDate).slice(0, 10) : null;
  if (action.priority === "Critical" || (!!due && due < localToday())) return "Critical";
  if (due === localToday()) return "Due today";
  return "Upcoming";
}

function actionGroupLabel(group: ActionGroup): string {
  switch (group) {
    case "Critical":
      return "Critical";
    case "Due today":
      return "Due today";
    case "Upcoming":
      return "Upcoming";
  }
}

function activityArea(task: ActivityTask): Area {
  const stage = String(task.stage ?? "").toLowerCase();
  const action = String(task.required_action ?? task.requiredAction ?? "").toLowerCase();
  const type = task.doc_type ?? task.docType ?? "";
  if (/irn|eway|ewb|tally/.test(stage) || /irn|eway|ewb|tally/.test(action)) return "Tally";
  switch (type) {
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

export function CommandCentrePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const summaryQuery = useCommandSummary({ limit: 50 });
  const summary = summaryQuery.data as CommandSummary | undefined;
  const [activeGroup, setActiveGroup] = useState<"All" | ActionGroup>("All");
  const [activeArea, setActiveArea] = useState<"All" | Area>("All");
  const financeVisible = summary?.visibleAreas.includes("Finance") ?? false;
  const salesVisible = summary?.visibleAreas.includes("Sales") ?? false;
  const cashForecastQuery = useQuery({
    queryKey: ["command-centre-cash-forecast-30d"],
    queryFn: () => api.cashFlow.forecast.get("daily", "with_commitments"),
    enabled: financeVisible,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const salesPipelineQuery = useQuery<SalesPipelineSnapshot>({
    queryKey: ["command-centre-sales-pipeline"],
    queryFn: async () => {
      const [orders, dispatches, invoices] = await Promise.all([
        api.goodsSalesOrders.list(),
        api.goodsDispatches.list(),
        api.invoices.list("all"),
      ]);
      if (![orders, dispatches, invoices].every(Array.isArray)) {
        throw new Error("Sales pipeline data has an invalid format.");
      }
      return {
        orders: orders as SalesPipelineOrder[],
        dispatches: dispatches as SalesPipelineDispatch[],
        invoices: invoices as SalesPipelineInvoice[],
      };
    },
    enabled: salesVisible,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const activityQuery = useQuery({
    queryKey: ["workflow-tasks", "done"],
    queryFn: () => api.workflowTasks.list({ status: "done" }),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });

  const visibleAreas = useMemo(
    () => (summary ? AREA_ORDER.filter((area) => summary.visibleAreas.includes(area)) : []),
    [summary],
  );
  const visibleActions = useMemo(
    () => (summary?.actions ?? []).filter((action) => summary?.visibleAreas.includes(action.area)),
    [summary],
  );
  const queueActions = useMemo(
    () =>
      visibleActions
        .filter(
          (action) =>
            (activeGroup === "All" || actionGroup(action) === activeGroup) &&
            (activeArea === "All" || action.area === activeArea),
        )
        .slice(0, 5),
    [activeArea, activeGroup, visibleActions],
  );
  const activities = useMemo(() => {
    const tasks = [...((activityQuery.data ?? []) as ActivityTask[])];
    return tasks
      .sort((a, b) =>
        String(b.completed_at ?? b.completedAt ?? b.updated_at ?? b.updatedAt ?? "").localeCompare(
          String(a.completed_at ?? a.completedAt ?? a.updated_at ?? a.updatedAt ?? ""),
        ),
      )
      .slice(0, 5);
  }, [activityQuery.data]);
  const salesPipeline = useMemo(() => {
    const orders = salesPipelineQuery.data?.orders ?? [];
    const dispatches = salesPipelineQuery.data?.dispatches ?? [];
    const invoices = salesPipelineQuery.data?.invoices ?? [];
    const orderStatus = (order: SalesPipelineOrder) => String(order.status ?? "").toLowerCase();
    const confirmed = orders.filter((order) =>
      ["accepted", "confirmed", "approved", "partially_dispatched", "warehouse_pending"].includes(
        orderStatus(order),
      ),
    );
    const readyOrders = orders.filter(
      (order) =>
        (order.warehouse_status ?? order.warehouseStatus) === "approved" &&
        ["confirmed", "partially_dispatched"].includes(orderStatus(order)),
    );
    const readyDispatches = dispatches.filter((dispatch) =>
      ["draft", "pending", "packed", "awaiting_pick"].includes(
        String(
          dispatch.status ?? dispatch.shipping_status ?? dispatch.shippingStatus ?? "",
        ).toLowerCase(),
      ),
    );
    return {
      orders: orders.length,
      confirmed: confirmed.length,
      readyToDispatch: Math.max(readyOrders.length, readyDispatches.length),
      invoiced: invoices.length,
      paid: invoices.filter((invoice) => String(invoice.status ?? "").toLowerCase() === "paid")
        .length,
    };
  }, [salesPipelineQuery.data]);

  const forecast = cashForecastQuery.data as CashForecast | undefined;
  const forecastTotals = forecast?.periods
    ? forecast.periods.slice(0, 30).reduce(
        (totals, period) => ({
          inflows: totals.inflows + Number(period.expectedInflows ?? 0),
          outflows: totals.outflows + Number(period.expectedOutflows ?? 0),
        }),
        { inflows: 0, outflows: 0 },
      )
    : null;

  const today = localToday();

  function openDocument(
    docType: string,
    docId: string,
    stage: string | null | undefined,
    linkedDocs: Array<{ type: string; id: string; number: string | null }> | undefined,
  ) {
    const target = taskTarget({ docType, docId, stage, linkedDocs });
    if (target.modal === "record_irn_ewb") {
      void navigate({ to: "/app/invoices", search: { irnFor: target.id ?? docId } });
      return;
    }
    if (target.modal === "tally_create_confirm") {
      void navigate({ to: "/app/tally-connector" });
      return;
    }
    if (target.to) {
      void navigate({
        to: target.to as never,
        search: (target.search ?? {}) as never,
      });
      return;
    }
    void navigate({ to: "/app/tasks" });
  }

  function openActivity(task: ActivityTask) {
    openDocument(
      task.doc_type ?? task.docType ?? "",
      String(task.doc_id ?? task.docId ?? ""),
      task.stage,
      task.linked_docs ?? task.linkedDocs,
    );
  }

  if (summaryQuery.isLoading && !summary) {
    return (
      <div className="flex h-64 items-center justify-center gap-3 text-muted-foreground">
        <RefreshCw className="h-5 w-5 animate-spin" /> Loading Command Centre…
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-20 text-center">
        <AlertTriangle className="mx-auto h-8 w-8 text-sem-attention" />
        <h1 className="mt-4 text-lg font-semibold">Command Centre data is unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {summaryQuery.error instanceof Error
            ? summaryQuery.error.message
            : "Refresh the page to try again."}
        </p>
        <button
          onClick={() => void summaryQuery.refetch()}
          className="mt-5 inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
        >
          <RefreshCw className={`h-4 w-4 ${summaryQuery.isFetching ? "animate-spin" : ""}`} />
          Retry
        </button>
      </div>
    );
  }

  const userName = user?.contactName || user?.email?.split("@")[0] || "there";
  const actionCount = visibleAreas.reduce(
    (total, area) => total + (summary.actionCounts[area] ?? 0),
    0,
  );
  const healthDescription =
    summary.health.status === "Healthy"
      ? "Key business indicators are reporting normally."
      : summary.health.status === "Critical"
        ? "A critical system or business indicator needs review."
        : "Some business indicators need attention or could not be fully checked.";
  const cashValue = summary.kpis.availableCash.partial
    ? "Unavailable"
    : fmtMoney(summary.kpis.availableCash.value);
  const receivablesValue = summary.kpis.receivables.partial
    ? "Unavailable"
    : fmtMoney(summary.kpis.receivables.overdueTotal);
  const payablesValue = summary.kpis.payables.partial
    ? "Unavailable"
    : fmtMoney(summary.kpis.payables.dueTotal);

  return (
    <div className="min-h-full bg-background pb-10">
      <PageHeader
        eyebrow="Command Centre"
        title={`Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, ${userName}`}
        description={user?.companyName ? user.companyName : "Your live operating overview"}
        icon={<Activity className="h-5 w-5" />}
        actions={
          <>
            <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
              <Clock3 className="h-3.5 w-3.5" />
              Last checked {formatUpdatedAt(summary.asOf)}
            </span>
            <button
              onClick={() => {
                void summaryQuery.refetch();
                if (financeVisible) void cashForecastQuery.refetch();
                void activityQuery.refetch();
              }}
              disabled={summaryQuery.isFetching}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium transition hover:border-primary/40 hover:text-primary disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${summaryQuery.isFetching ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </>
        }
      />

      <main className="mx-auto w-full max-w-[1600px] space-y-8 px-4 py-6 md:px-8 md:py-8">
        {/* ── Business health band ── */}
        <section className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex items-start gap-3">
            <span
              className={`mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${HEALTH_TONE[summary.health.status]}`}
            >
              {summary.health.status === "Healthy" ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <AlertTriangle className="h-4 w-4" />
              )}
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold">Business health</h2>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${HEALTH_TONE[summary.health.status]}`}
                >
                  {summary.health.status}
                </span>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{healthDescription}</p>
            </div>
          </div>
          <span className="text-xs text-muted-foreground">
            {visibleAreas.length
              ? `Your areas: ${visibleAreas.join(" · ")}`
              : "No assigned work areas"}
          </span>
        </section>

        {/* ── Four primary KPI cards ── */}
        <section
          aria-label="Primary business metrics"
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          {financeVisible && (
            <button
              type="button"
              onClick={() => void navigate({ to: "/app/cash-flow" })}
              className="rounded-2xl border border-border bg-card p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Cash available
                </span>
                <Banknote className="h-4 w-4 text-primary" />
              </div>
              <div className="mt-2 flex items-baseline gap-1">
                <span className="text-2xl font-semibold tracking-tight">{cashValue}</span>
              </div>
              <div className="mt-3 space-y-1.5 border-t border-border/70 pt-3 text-xs text-muted-foreground">
                {cashForecastQuery.isLoading ? (
                  "Loading 30-day forecast…"
                ) : cashForecastQuery.isError ? (
                  "30-day forecast unavailable"
                ) : forecastTotals ? (
                  <>
                    <p>
                      Expected in 30 days:{" "}
                      <span className="font-semibold text-foreground">
                        {fmtMoney(forecastTotals.inflows)}
                      </span>
                    </p>
                    <p>
                      Expected out:{" "}
                      <span className="font-semibold text-foreground">
                        {fmtMoney(forecastTotals.outflows)}
                      </span>
                    </p>
                  </>
                ) : (
                  "30-day forecast unavailable"
                )}
              </div>
              <span className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary">
                View cash forecast <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </button>
          )}
          {financeVisible && (
            <button
              type="button"
              onClick={() => void navigate({ to: "/app/invoices" })}
              className="rounded-2xl border border-border bg-card p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Receivables overdue
                </span>
                <FileCheck2 className="h-4 w-4 text-primary" />
              </div>
              <div className="mt-2 flex items-baseline gap-1">
                <span className="text-2xl font-semibold tracking-tight">{receivablesValue}</span>
              </div>
              <div className="mt-3 block border-t border-border/70 pt-3 text-xs text-muted-foreground">
                {summary.kpis.receivables.partial
                  ? "Invoice data is incomplete"
                  : `${summary.kpis.receivables.overdueCount} overdue customer invoices`}
              </div>
            </button>
          )}
          {financeVisible && (
            <button
              type="button"
              onClick={() => void navigate({ to: "/app/purchases" })}
              className="rounded-2xl border border-border bg-card p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Payables due
                </span>
                <FileCheck2 className="h-4 w-4 text-primary" />
              </div>
              <div className="mt-2 flex items-baseline gap-1">
                <span className="text-2xl font-semibold tracking-tight">{payablesValue}</span>
              </div>
              <div className="mt-3 block border-t border-border/70 pt-3 text-xs text-muted-foreground">
                {summary.kpis.payables.partial
                  ? "Supplier invoice data is incomplete"
                  : `${summary.kpis.payables.dueCount} due now · ${summary.kpis.payables.overdueCount} overdue`}
              </div>
            </button>
          )}
          <button
            type="button"
            onClick={() => void navigate({ to: "/app/tasks" })}
            className="rounded-2xl border border-border bg-card p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Requires attention
              </span>
              <Activity className="h-4 w-4 text-primary" />
            </div>
            <div className="mt-2 flex items-baseline gap-1">
              <span className="text-2xl font-semibold tracking-tight">
                {summary.actionsPartial ? "Unavailable" : actionCount}
              </span>
            </div>
            <div className="mt-3 block border-t border-border/70 pt-3 text-xs text-muted-foreground">
              {summary.actionsPartial
                ? "Some attention sources could not be checked"
                : "Open actions across your work areas"}
            </div>
          </button>
        </section>

        {/* ── Requires attention — single central queue ── */}
        <section className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          <div className="flex flex-col gap-3 border-b border-border/70 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
            <div>
              <div className="flex flex-wrap items-baseline gap-2">
                <h2 className="text-lg font-semibold tracking-tight">
                  Requires attention
                  <span className="ml-2 text-sm font-semibold text-muted-foreground">
                    {summary.actionsPartial ? "—" : actionCount}
                  </span>
                </h2>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                Workflow tasks, stock alerts and marketplace exceptions; each issue appears once.
              </p>
            </div>
            <Link
              to="/app/tasks"
              className="inline-flex items-center gap-1 self-start text-sm font-semibold text-primary hover:underline sm:self-auto"
            >
              Open Action Centre <ArrowRight className="h-4 w-4" />
            </Link>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-5">
            <div className="flex flex-wrap gap-2">
              {(["All", ...GROUP_ORDER] as Array<"All" | ActionGroup>).map((group) => (
                <button
                  key={group}
                  type="button"
                  onClick={() => setActiveGroup(group)}
                  aria-pressed={activeGroup === group}
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    activeGroup === group
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:border-primary/30 hover:text-foreground"
                  }`}
                >
                  {group === "All" ? "All" : actionGroupLabel(group)}
                </button>
              ))}
            </div>
            <select
              value={activeArea}
              onChange={(event) => setActiveArea(event.target.value as "All" | Area)}
              aria-label="Filter attention by work area"
              className="h-9 min-w-36 rounded-lg border border-border bg-background px-3 text-xs text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="All">All work areas</option>
              {visibleAreas.map((area) => (
                <option key={area} value={area}>
                  {area}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-5 p-4 sm:p-5">
            {queueActions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center">
                <CheckCircle2 className="mx-auto h-6 w-6 text-sem-success" />
                <p className="mt-2 text-sm font-medium">
                  {summary.actionsPartial ? "Attention queue is incomplete" : "All clear"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {summary.actionsPartial
                    ? "Some action sources could not be fully checked. Refresh or review the relevant workspace."
                    : activeGroup === "All"
                      ? "There are no open actions in your work areas."
                      : `There are no ${activeGroup.toLowerCase()} actions${activeArea === "All" ? "" : ` in ${activeArea}`}.`}
                </p>
              </div>
            ) : (
              GROUP_ORDER.map((group) => {
                const rows = queueActions.filter((action) => actionGroup(action) === group);
                if (!rows.length) return null;
                return (
                  <section key={group} aria-label={`${group} actions`}>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      {actionGroupLabel(group)}
                    </h3>
                    <div className="space-y-2">
                      {rows.map((action) => {
                        const overdue = action.dueDate
                          ? String(action.dueDate).slice(0, 10) < today
                          : false;
                        const priorityTone =
                          action.priority === "Critical" || overdue
                            ? "border-sem-critical/25 bg-sem-critical/10 text-sem-critical"
                            : action.priority === "High"
                              ? "border-sem-attention/25 bg-sem-attention/10 text-sem-attention"
                              : "border-border bg-muted/40 text-muted-foreground";
                        return (
                          <article
                            key={action.id}
                            className="grid gap-3 rounded-xl border border-border/80 bg-background p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${priorityTone}`}
                                >
                                  {overdue
                                    ? `OVERDUE · ${action.priority.toUpperCase()}`
                                    : action.priority.toUpperCase()}
                                </span>
                                <span className="rounded-full border border-border bg-muted/30 px-2 py-0.5 text-[10px] font-medium">
                                  {action.area}
                                </span>
                                <span className="text-sm font-semibold">
                                  {humanize(action.documentType)}
                                  {action.documentNumber ? ` · ${action.documentNumber}` : ""}
                                </span>
                              </div>
                              <p className="mt-1 truncate text-sm text-muted-foreground">
                                {action.counterparty || action.status || "Status needs review"}
                                {action.status && action.counterparty ? ` · ${action.status}` : ""}
                              </p>
                              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                <span>Owner: {action.owner}</span>
                                <span>
                                  Due: {action.dueDate ? fmtDate(action.dueDate) : "No due date"}
                                </span>
                                {action.stage && <span>{humanize(action.stage)}</span>}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                openDocument(
                                  action.documentType,
                                  action.documentId,
                                  action.stage,
                                  action.linkedDocs,
                                )
                              }
                              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition hover:-translate-y-px hover:shadow-md lg:min-w-48"
                            >
                              {action.nextAction || "Open item"}
                              <ArrowRight className="h-4 w-4 shrink-0" />
                            </button>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                );
              })
            )}
          </div>
        </section>

        {/* ── Today's operational summary ── */}
        <section className="grid gap-6 xl:grid-cols-[1.05fr_0.95fr]">
          <div className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
            <div className="mb-4">
              <h2 className="text-lg font-semibold tracking-tight">Operational summary</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Open workflow tasks only; each count opens its filtered register.
              </p>
            </div>
            {summary.visibleAreas.includes("Sales") && (
              <section className="mb-5" aria-labelledby="sales-pipeline-heading">
                <h3
                  id="sales-pipeline-heading"
                  className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                >
                  Sales pipeline
                </h3>
                {salesPipelineQuery.isLoading ? (
                  <div
                    className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5"
                    aria-label="Loading sales pipeline"
                  >
                    {Array.from({ length: 5 }).map((_, index) => (
                      <div key={index} className="h-[68px] animate-pulse rounded-xl bg-muted/50" />
                    ))}
                  </div>
                ) : salesPipelineQuery.isError ? (
                  <p
                    role="alert"
                    className="rounded-xl border border-sem-attention/25 bg-sem-attention/5 px-3 py-4 text-sm text-muted-foreground"
                  >
                    Sales pipeline is unavailable.{" "}
                    {salesPipelineQuery.error instanceof Error
                      ? salesPipelineQuery.error.message
                      : "Refresh the page to try again."}
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
                    <PipelineCounter
                      label="Orders"
                      value={salesPipeline.orders}
                      to="/app/sales-orders"
                    />
                    <PipelineCounter
                      label="Confirmed"
                      value={salesPipeline.confirmed}
                      to="/app/sales-orders"
                      search={{ pipeline: "confirmed" }}
                    />
                    <PipelineCounter
                      label="Ready to dispatch"
                      value={salesPipeline.readyToDispatch}
                      to="/app/sales-orders"
                      search={{ pipeline: "ready_to_dispatch" }}
                    />
                    <PipelineCounter
                      label="Invoiced"
                      value={salesPipeline.invoiced}
                      to="/app/invoices"
                    />
                    <PipelineCounter
                      label="Paid"
                      value={salesPipeline.paid}
                      to="/app/invoices"
                      search={{ status: "paid" }}
                    />
                  </div>
                )}
              </section>
            )}
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              Pending operations
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              {summary.visibleAreas.includes("Sales") && (
                <Link
                  to="/app/tasks"
                  search={{ area: "Sales", workflow: "sales_order" }}
                  className="rounded-xl border border-border p-4 transition hover:border-primary/30 hover:bg-muted/20"
                >
                  <span className="flex items-center justify-between text-muted-foreground">
                    <span className="text-xs font-medium">Sales orders pending</span>
                    <ShoppingBag className="h-4 w-4 text-primary" />
                  </span>
                  <span className="num mt-2 block text-xl font-semibold">
                    {summary.kpis.salesPending.count}
                  </span>
                </Link>
              )}
              {summary.visibleAreas.includes("Procurement") && (
                <Link
                  to="/app/tasks"
                  search={{ area: "Procurement", workflow: "purchase_order" }}
                  className="rounded-xl border border-border p-4 transition hover:border-primary/30 hover:bg-muted/20"
                >
                  <span className="flex items-center justify-between text-muted-foreground">
                    <span className="text-xs font-medium">Purchase orders pending</span>
                    <Package className="h-4 w-4 text-primary" />
                  </span>
                  <span className="num mt-2 block text-xl font-semibold">
                    {summary.kpis.purchasePending.count}
                  </span>
                </Link>
              )}
              {summary.visibleAreas.includes("Warehouse") && (
                <Link
                  to="/app/tasks"
                  search={{ area: "Warehouse", workflow: "dispatch" }}
                  className="rounded-xl border border-border p-4 transition hover:border-primary/30 hover:bg-muted/20"
                >
                  <span className="flex items-center justify-between text-muted-foreground">
                    <span className="text-xs font-medium">Dispatches pending</span>
                    <Truck className="h-4 w-4 text-primary" />
                  </span>
                  <span className="num mt-2 block text-xl font-semibold">
                    {summary.kpis.dispatchPending.count}
                  </span>
                </Link>
              )}
              {summary.visibleAreas.includes("Tally") && (
                <Link
                  to="/app/tasks"
                  search={{ area: "Tally" }}
                  className="rounded-xl border border-border p-4 transition hover:border-primary/30 hover:bg-muted/20"
                >
                  <span className="flex items-center justify-between text-muted-foreground">
                    <span className="text-xs font-medium">Tally / IRN pending</span>
                    <FileCheck2 className="h-4 w-4 text-primary" />
                  </span>
                  <span className="num mt-2 block text-xl font-semibold">
                    {summary.kpis.tallyIrnPending.count}
                  </span>
                </Link>
              )}
            </div>
          </div>

          {/* ── Recent activity ── */}
          <div className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold tracking-tight">Recent activity</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Latest completed workflow updates.
                </p>
              </div>
              {activityQuery.isFetching && (
                <RefreshCw className="mt-1 h-4 w-4 animate-spin text-muted-foreground" />
              )}
            </div>
            {activityQuery.isError ? (
              <div className="rounded-xl border border-sem-attention/25 bg-sem-attention/5 p-4">
                <p className="text-sm font-medium">Recent activity is unavailable</p>
                <button
                  type="button"
                  onClick={() => void activityQuery.refetch()}
                  className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
                >
                  Retry <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : activityQuery.isLoading ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Loading recent activity…
              </p>
            ) : activities.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                No completed workflow updates yet.
              </p>
            ) : (
              <ul className="divide-y divide-border/70">
                {activities.map((task, index) => {
                  const date =
                    task.completed_at ??
                    task.completedAt ??
                    task.updated_at ??
                    task.updatedAt ??
                    null;
                  const docType = task.doc_type ?? task.docType ?? "";
                  const docNumber = task.doc_number ?? task.docNumber;
                  return (
                    <li
                      key={task.id ?? `${docType}-${index}`}
                      className="py-3 first:pt-0 last:pb-0"
                    >
                      <button
                        type="button"
                        onClick={() => openActivity(task)}
                        className="flex w-full items-start gap-3 text-left"
                      >
                        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-sem-success/20 bg-sem-success/10 text-sem-success">
                          <CheckCircle2 className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">
                            {task.latest_update ?? task.latestUpdate ?? "Workflow step completed"}
                            {docNumber ? ` · ${docNumber}` : ` · ${humanize(docType)}`}
                          </span>
                          <span className="mt-1 block truncate text-xs text-muted-foreground">
                            {activityArea(task)}
                            {task.counterparty ? ` · ${task.counterparty}` : ""}
                            {(task.completed_by ?? task.completedBy)
                              ? ` · ${task.completed_by ?? task.completedBy}`
                              : ""}
                          </span>
                        </span>
                        <time className="shrink-0 text-[11px] text-muted-foreground">
                          {formatUpdatedAt(date)}
                        </time>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        <p className="flex items-center justify-end gap-1.5 text-xs text-muted-foreground">
          <Clock3 className="h-3.5 w-3.5" />
          Snapshot checked {formatUpdatedAt(summary.asOf)}
        </p>
      </main>
    </div>
  );
}

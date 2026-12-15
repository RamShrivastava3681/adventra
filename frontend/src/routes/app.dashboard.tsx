import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Clock3,
  FileCheck2,
  FileText,
  Package,
  RefreshCw,
  ShoppingBag,
  Truck,
} from "lucide-react";
import {
  AreaBadge,
  KpiCard,
  SectionCard,
  TargetDate,
  fmtFull,
} from "@/components/command-overview/cards";
import { CommandCentrePage } from "@/components/command-centre/CommandCentrePage";
import { PipelineCounter } from "@/components/command-centre/PipelineCounter";
import { useCommandData, type PriorityRow } from "@/components/command-overview/useCommandData";
import { PageHeader, fmtDate } from "@/components/ledger-ui";
import { useCommandSummary } from "@/hooks/useCommandSummary";
import { useAuth } from "@/lib/auth-context";
import api from "@/lib/api-client";
import { taskTarget } from "@/lib/workflow-target";

const COMMAND_CENTRE_ENABLED = import.meta.env.VITE_COMMAND_CENTRE_ENABLED
  ? import.meta.env.VITE_COMMAND_CENTRE_ENABLED === "true"
  : import.meta.env.DEV;

export const Route = createFileRoute("/app/dashboard")({
  component: DashboardRoute,
});

function DashboardRoute() {
  const summaryQuery = useCommandSummary({ limit: 50, enabled: COMMAND_CENTRE_ENABLED });
  const serverDisabled = (summaryQuery.error as { status?: number } | null)?.status === 404;
  return COMMAND_CENTRE_ENABLED && !serverDisabled ? <CommandCentrePage /> : <LegacyDashboard />;
}

type ActivityTask = {
  id?: string;
  doc_type?: string | null;
  doc_id?: string | null;
  doc_number?: string | null;
  counterparty?: string | null;
  stage?: string | null;
  latest_update?: string | null;
  updated_at?: string | null;
  completed_at?: string | null;
  completed_by?: string | null;
  linked_docs?: Array<{ type: string; id: string; number: string | null }>;
};

function activityTime(task: ActivityTask): string {
  return task.completed_at ?? task.updated_at ?? "";
}

function formatActivityTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Time unavailable"
    : date.toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
}

function LegacyDashboard() {
  const { user, isAdmin, isSuperAdmin, isTreasury, isOperations, isSalesRep, isChecker } =
    useAuth();
  const navigate = useNavigate();
  const data = useCommandData();
  const [area, setArea] = useState<"all" | PriorityRow["area"]>("all");
  const canFinance = isAdmin || isSuperAdmin || isTreasury || isOperations;
  const canSales = isAdmin || isSuperAdmin || isOperations || isSalesRep;
  const canWarehouse = isAdmin || isSuperAdmin || isOperations;
  const canChecker = isAdmin || isSuperAdmin || isChecker;
  const canProcurement = isAdmin || isSuperAdmin || isOperations;

  const activityQuery = useQuery({
    queryKey: ["workflow-tasks", "done"],
    queryFn: () => api.workflowTasks.list({ status: "done" }),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const activities = useMemo(
    () =>
      [...((activityQuery.data ?? []) as ActivityTask[])]
        .sort((a, b) => activityTime(b).localeCompare(activityTime(a)))
        .slice(0, 5),
    [activityQuery.data],
  );
  const priorities = useMemo(() => {
    const permitted = data.priorities.filter((row) => {
      if (row.area === "Sales" && !canSales) return false;
      if (row.area === "Procurement" && !canProcurement) return false;
      if (row.area === "Warehouse" && !canWarehouse) return false;
      if (row.area === "Finance" && !canFinance) return false;
      if (row.area === "Checker" && !canChecker) return false;
      return true;
    });
    const unique = new Map(permitted.map((row) => [row.id, row]));
    return [...unique.values()].filter((row) => area === "all" || row.area === area).slice(0, 5);
  }, [area, canChecker, canFinance, canProcurement, canSales, canWarehouse, data.priorities]);
  const priorityAreas = useMemo(
    () => [...new Set(data.priorities.map((row) => row.area))],
    [data.priorities],
  );
  const forecastTotals = useMemo(() => {
    const periods = data.cashForecast?.periods;
    if (!Array.isArray(periods)) return null;
    return periods.slice(0, 30).reduce(
      (totals: { inflows: number; outflows: number }, period: Record<string, unknown>) => ({
        inflows: totals.inflows + Number(period.expectedInflows ?? 0),
        outflows: totals.outflows + Number(period.expectedOutflows ?? 0),
      }),
      { inflows: 0, outflows: 0 },
    );
  }, [data.cashForecast]);

  function openActivity(task: ActivityTask) {
    const target = taskTarget({
      docType: task.doc_type,
      docId: task.doc_id,
      stage: task.stage,
      linkedDocs: task.linked_docs,
    });
    if (target.modal === "record_irn_ewb") {
      void navigate({ to: "/app/invoices", search: { irnFor: target.id ?? task.doc_id ?? "" } });
      return;
    }
    if (target.modal === "tally_create_confirm") {
      void navigate({ to: "/app/tally-connector" });
      return;
    }
    if (target.to) {
      void navigate({ to: target.to as never, search: (target.search ?? {}) as never });
      return;
    }
    void navigate({ to: "/app/tasks" });
  }

  if (data.loading) {
    return (
      <div
        role="status"
        className="flex h-64 items-center justify-center gap-3 text-muted-foreground"
      >
        <RefreshCw className="h-5 w-5 animate-spin" /> Loading Command Centre…
      </div>
    );
  }

  const userName = user?.contactName || user?.email?.split("@")[0] || "there";
  const payablesDue = data.payables.dueSoonTotal + data.payables.overdueTotal;

  return (
    <div className="min-h-full bg-background pb-10">
      <PageHeader
        eyebrow="Command Centre"
        title={`Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, ${userName}`}
        description={user?.companyName ?? "Your operating overview"}
        icon={<Activity className="h-5 w-5" />}
        actions={
          <button
            type="button"
            onClick={() => {
              data.refetch.all();
              void activityQuery.refetch();
            }}
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium transition hover:border-primary/40 hover:text-primary"
          >
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
        }
      />

      <main className="mx-auto w-full max-w-[1600px] space-y-6 px-4 py-6 md:px-8 md:py-8">
        <section className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/40 text-muted-foreground">
              <AlertTriangle className="h-4 w-4" />
            </span>
            <div>
              <h2 className="font-semibold">Business health unavailable</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                The unified Command Centre summary is disabled; no health status is inferred.
              </p>
            </div>
          </div>
          <Link to="/app/tasks" className="text-sm font-semibold text-primary hover:underline">
            Open Action Centre
          </Link>
        </section>

        <section
          aria-label="Primary business metrics"
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          {canFinance && (
            <KpiCard
              title="Cash available"
              value={data.errors.cash ? "Unavailable" : fmtFull(data.availableCash)}
              lines={
                data.errors.cashForecast ? (
                  <span>30-day forecast unavailable</span>
                ) : forecastTotals ? (
                  <>
                    <span className="block">
                      Expected in 30 days: {fmtFull(forecastTotals.inflows)}
                    </span>
                    <span className="block">Expected out: {fmtFull(forecastTotals.outflows)}</span>
                  </>
                ) : (
                  <span>30-day forecast unavailable</span>
                )
              }
              icon={<Banknote className="h-4 w-4" />}
              to="/app/cash-flow"
            />
          )}
          {canFinance && (
            <KpiCard
              title="Receivables overdue"
              value={
                data.errors.receivables ? "Unavailable" : fmtFull(data.receivables.overdueTotal)
              }
              lines={
                <span>
                  {data.errors.receivables
                    ? "Invoice data could not be loaded"
                    : `${data.receivables.overdueCount} overdue customer invoices`}
                </span>
              }
              icon={<FileText className="h-4 w-4" />}
              iconTone="amber"
              to="/app/invoices"
            />
          )}
          {canFinance && (
            <KpiCard
              title="Payables due"
              value={data.errors.payables ? "Unavailable" : fmtFull(payablesDue)}
              lines={
                <span>
                  {data.errors.payables
                    ? "Supplier invoice data could not be loaded"
                    : `${data.payables.dueSoonCount + data.payables.overdueCount} due now or within 30 days`}
                </span>
              }
              icon={<FileCheck2 className="h-4 w-4" />}
              iconTone="amber"
              to="/app/purchases"
            />
          )}
          <KpiCard
            title="Requires attention"
            value="Unavailable"
            lines={<span>Unique action count requires the unified summary</span>}
            icon={<Activity className="h-4 w-4" />}
            iconTone="red"
            to="/app/tasks"
          />
        </section>

        <SectionCard
          title="Requires attention"
          subtitle="Top workflow actions from the existing task queue."
          actionLabel="View all"
          actionTo="/app/tasks"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              The unified summary is unavailable, so counts are not presented as deduplicated.
            </p>
            <select
              value={area}
              onChange={(event) => setArea(event.target.value as "all" | PriorityRow["area"])}
              aria-label="Filter attention by work area"
              className="h-9 min-w-36 rounded-lg border border-border bg-background px-3 text-xs text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="all">All work areas</option>
              {priorityAreas.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
          {data.errors.tasks ? (
            <p
              role="alert"
              className="rounded-lg border border-sem-attention/25 bg-sem-attention/5 p-4 text-sm"
            >
              Workflow actions are unavailable. Retry from the Action Centre.
            </p>
          ) : priorities.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-dashed border-border p-5 text-sm text-muted-foreground">
              <CheckCircle2 className="h-4 w-4 text-sem-success" /> No actions in this work area.
            </div>
          ) : (
            <ul className="space-y-2">
              {priorities.map((row) => (
                <li key={row.id}>
                  <article className="grid gap-3 rounded-xl border border-border bg-background p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            row.overdue
                              ? "border-sem-critical/25 bg-sem-critical/10 text-sem-critical"
                              : row.approaching
                                ? "border-sem-attention/25 bg-sem-attention/10 text-sem-attention"
                                : "border-border bg-muted/40 text-muted-foreground"
                          }`}
                        >
                          {row.overdue ? "CRITICAL" : row.approaching ? "DUE SOON" : "OPEN"}
                        </span>
                        <AreaBadge area={row.area} />
                        <span className="truncate text-sm font-semibold">{row.item}</span>
                      </div>
                      <p className="mt-1 truncate text-sm text-muted-foreground">
                        {row.itemSub ?? row.nextStep}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span>Owner: {row.owner}</span>
                        <span>
                          Due:{" "}
                          <TargetDate
                            date={row.targetDate}
                            overdue={row.overdue}
                            approaching={row.approaching}
                          />
                        </span>
                      </div>
                    </div>
                    <Link
                      to={row.to as never}
                      className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                    >
                      {row.nextStep || "Review item"} <span aria-hidden>→</span>
                    </Link>
                  </article>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <section className="grid gap-6 xl:grid-cols-2">
          <SectionCard title="Operational summary" subtitle="Open workflow items by work area.">
            {canSales && (
              <div className="mb-5">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  Sales pipeline
                </h3>
                {data.errors.sales ? (
                  <p role="alert" className="rounded-lg border border-sem-attention/25 p-3 text-sm">
                    Sales pipeline is unavailable.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
                    <PipelineCounter
                      label="Orders"
                      value={data.sales.count}
                      to="/app/sales-orders"
                    />
                    <PipelineCounter
                      label="Confirmed"
                      value={data.sales.acceptedCount}
                      to="/app/sales-orders"
                      search={{ pipeline: "confirmed" }}
                    />
                    <PipelineCounter
                      label="Ready to dispatch"
                      value={data.sales.dispatchReadyCount}
                      to="/app/sales-orders"
                      search={{ pipeline: "ready_to_dispatch" }}
                    />
                    <PipelineCounter
                      label="Invoiced"
                      value={data.sales.invoiceCount}
                      to="/app/invoices"
                    />
                    <PipelineCounter
                      label="Paid"
                      value={data.sales.paidInvoiceCount}
                      to="/app/invoices"
                      search={{ status: "paid" }}
                    />
                  </div>
                )}
              </div>
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              {canSales && (
                <OperationalCounter
                  label="Sales pending"
                  value={data.errors.tasks ? "Unavailable" : data.pendingByWorkflow.sales}
                  to="/app/tasks"
                  search={{ area: "Sales", workflow: "sales_order" }}
                  icon={<ShoppingBag className="h-4 w-4" />}
                />
              )}
              {canProcurement && (
                <OperationalCounter
                  label="Purchases pending"
                  value={data.errors.tasks ? "Unavailable" : data.pendingByWorkflow.procurement}
                  to="/app/tasks"
                  search={{ area: "Procurement", workflow: "purchase_order" }}
                  icon={<Package className="h-4 w-4" />}
                />
              )}
              {canWarehouse && (
                <OperationalCounter
                  label="Dispatches pending"
                  value={data.errors.tasks ? "Unavailable" : data.pendingByWorkflow.dispatches}
                  to="/app/tasks"
                  search={{ area: "Warehouse", workflow: "dispatch" }}
                  icon={<Truck className="h-4 w-4" />}
                />
              )}
              {canFinance && (
                <OperationalCounter
                  label="Tally / IRN pending"
                  value={data.errors.tasks ? "Unavailable" : data.pendingByWorkflow.tallyIrn}
                  to="/app/tasks"
                  search={{ area: "Tally" }}
                  icon={<FileCheck2 className="h-4 w-4" />}
                />
              )}
            </div>
          </SectionCard>

          <SectionCard title="Recent activity" subtitle="Latest completed workflow updates.">
            {activityQuery.isError ? (
              <div className="rounded-lg border border-sem-attention/25 bg-sem-attention/5 p-4">
                <p className="text-sm">Recent activity is unavailable.</p>
                <button
                  type="button"
                  onClick={() => void activityQuery.refetch()}
                  className="mt-2 text-xs font-semibold text-primary hover:underline"
                >
                  Retry
                </button>
              </div>
            ) : activityQuery.isLoading ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Loading recent activity…
              </p>
            ) : activities.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                No completed workflow updates yet.
              </p>
            ) : (
              <ul className="divide-y divide-border/70">
                {activities.map((task, index) => {
                  const target = activityTime(task);
                  return (
                    <li
                      key={task.id ?? `${task.doc_type}-${index}`}
                      className="py-3 first:pt-0 last:pb-0"
                    >
                      <button
                        type="button"
                        onClick={() => openActivity(task)}
                        className="flex w-full items-start gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-sem-success" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">
                            {task.latest_update ?? "Workflow step completed"}
                            {task.doc_number ? ` · ${task.doc_number}` : ""}
                          </span>
                          <span className="mt-1 block truncate text-xs text-muted-foreground">
                            {task.counterparty ?? task.doc_type ?? "Workflow"}
                            {task.completed_by ? ` · ${task.completed_by}` : ""}
                          </span>
                        </span>
                        <time className="shrink-0 text-[11px] text-muted-foreground">
                          {target ? formatActivityTime(target) : "Time unavailable"}
                        </time>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionCard>
        </section>

        {canFinance && (
          <div className="flex justify-end">
            <Link
              to="/app/cash-flow"
              className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline"
            >
              View cash forecast <Clock3 className="h-4 w-4" />
            </Link>
          </div>
        )}
      </main>
    </div>
  );
}

function OperationalCounter({
  label,
  value,
  to,
  search,
  icon,
}: {
  label: string;
  value: number | string;
  to: "/app/tasks";
  search: { area: string; workflow?: string };
  icon: React.ReactNode;
}) {
  return (
    <Link
      to={to}
      search={search}
      className="rounded-xl border border-border p-3 transition hover:border-primary/30 hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        {label}
        {icon}
      </span>
      <span className="num mt-2 block text-xl font-semibold text-foreground">{value}</span>
    </Link>
  );
}

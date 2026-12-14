import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate, Link } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Banknote,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  FileCheck2,
  Package,
  RefreshCw,
  Settings2,
  ShoppingBag,
  Store,
} from "lucide-react";
import { PageHeader, Card, EmptyState, fmtDate, fmtMoney } from "@/components/ledger-ui";
import { useCommandSummary } from "@/hooks/useCommandSummary";
import { useAuth } from "@/lib/auth-context";
import { taskTarget } from "@/lib/workflow-target";

type Priority = "Critical" | "High" | "Medium" | "Normal";
type Area = "Sales" | "Procurement" | "Warehouse" | "Finance" | "Tally" | "Marketplace";

type CommandSummary = {
  asOf: string;
  visibleAreas: Area[];
  health: { status: "Healthy" | "Attention" | "Critical"; reasons: string[] };
  lastRefresh: Record<string, string | null>;
  kpis: {
    receivables: { total: number; overdueCount: number; overdueTotal: number };
    payables: { total: number; overdueCount: number; overdueTotal: number };
    salesPending: { count: number; value: number };
    purchasePending: { count: number };
    inventory: { outOfStock: number; lowStock: number; skuCount: number };
    tally: { awaitingExport: number; needsReview: number; failed: number };
    irn: { pending: number };
    ewayBill: { pending: number };
    marketplace: { openExceptions: number; critical: number };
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
};

type KpiDefinition = {
  key: string;
  title: string;
  description: string;
  icon: ReactNode;
  read: (summary: CommandSummary) => { value: string; detail: string; attention?: boolean };
};

const KPI_CATALOG: KpiDefinition[] = [
  {
    key: "sales",
    title: "Sales orders",
    description: "Sales order value awaiting the next workflow step",
    icon: <ShoppingBag className="h-4 w-4" />,
    read: (summary) => ({
      value: fmtMoney(summary.kpis.salesPending.value),
      detail: `${summary.kpis.salesPending.count} awaiting action`,
    }),
  },
  {
    key: "receivables",
    title: "Receivables",
    description: "Open customer invoices and overdue count",
    icon: <Banknote className="h-4 w-4" />,
    read: (summary) => ({
      value: fmtMoney(summary.kpis.receivables.total),
      detail: `${summary.kpis.receivables.overdueCount} overdue · ${fmtMoney(summary.kpis.receivables.overdueTotal)}`,
      attention: summary.kpis.receivables.overdueCount > 0,
    }),
  },
  {
    key: "payables",
    title: "Payables",
    description: "Open supplier invoices and overdue count",
    icon: <FileCheck2 className="h-4 w-4" />,
    read: (summary) => ({
      value: fmtMoney(summary.kpis.payables.total),
      detail: `${summary.kpis.payables.overdueCount} overdue · ${fmtMoney(summary.kpis.payables.overdueTotal)}`,
      attention: summary.kpis.payables.overdueCount > 0,
    }),
  },
  {
    key: "purchase-orders",
    title: "Purchase orders",
    description: "Purchase orders currently awaiting action",
    icon: <Package className="h-4 w-4" />,
    read: (summary) => ({
      value: String(summary.kpis.purchasePending.count),
      detail: "Awaiting action",
    }),
  },
  {
    key: "inventory",
    title: "Stock alerts",
    description: "Live out-of-stock and low-stock products",
    icon: <Boxes className="h-4 w-4" />,
    read: (summary) => ({
      value: String(summary.kpis.inventory.outOfStock + summary.kpis.inventory.lowStock),
      detail: `${summary.kpis.inventory.outOfStock} out of stock · ${summary.kpis.inventory.lowStock} low`,
      attention: summary.kpis.inventory.outOfStock + summary.kpis.inventory.lowStock > 0,
    }),
  },
  {
    key: "tally",
    title: "Tally queue",
    description: "Exports awaiting review, export, or retry",
    icon: <ClipboardCheck className="h-4 w-4" />,
    read: (summary) => ({
      value: String(
        summary.kpis.tally.awaitingExport +
          summary.kpis.tally.needsReview +
          summary.kpis.tally.failed,
      ),
      detail: `${summary.kpis.tally.failed} failed · ${summary.kpis.tally.needsReview} need review`,
      attention: summary.kpis.tally.failed > 0 || summary.kpis.tally.needsReview > 0,
    }),
  },
  {
    key: "compliance",
    title: "Tax compliance",
    description: "Invoices still needing IRN or e-way bill details",
    icon: <FileCheck2 className="h-4 w-4" />,
    read: (summary) => ({
      value: String(summary.kpis.irn.pending + summary.kpis.ewayBill.pending),
      detail: `${summary.kpis.irn.pending} IRN · ${summary.kpis.ewayBill.pending} e-way bill`,
      attention: summary.kpis.irn.pending + summary.kpis.ewayBill.pending > 0,
    }),
  },
  {
    key: "marketplace",
    title: "Marketplace exceptions",
    description: "Open marketplace issues and critical exceptions",
    icon: <Store className="h-4 w-4" />,
    read: (summary) => ({
      value: String(summary.kpis.marketplace.openExceptions),
      detail: `${summary.kpis.marketplace.critical} critical`,
      attention: summary.kpis.marketplace.critical > 0,
    }),
  },
  {
    key: "actions",
    title: "Open actions",
    description: "Workflow actions across your visible areas",
    icon: <Activity className="h-4 w-4" />,
    read: (summary) => ({
      value: String(Object.values(summary.actionCounts).reduce((total, count) => total + count, 0)),
      detail: "Across visible work queues",
    }),
  },
];

const DEFAULT_KPI_KEYS = ["sales", "inventory", "actions"];
const AREA_ORDER: Area[] = ["Sales", "Procurement", "Warehouse", "Finance", "Tally", "Marketplace"];
const HEALTH_TONE: Record<CommandSummary["health"]["status"], string> = {
  Healthy: "border-sem-success/25 bg-sem-success/10 text-sem-success",
  Attention: "border-sem-attention/25 bg-sem-attention/10 text-sem-attention",
  Critical: "border-sem-critical/25 bg-sem-critical/10 text-sem-critical",
};

function readKpiPreferences(storageKey: string): string[] {
  if (typeof window === "undefined") return DEFAULT_KPI_KEYS;
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (!stored) return DEFAULT_KPI_KEYS;
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return DEFAULT_KPI_KEYS;
    const knownKeys = new Set(KPI_CATALOG.map((kpi) => kpi.key));
    return [
      ...new Set(
        parsed.filter((key): key is string => typeof key === "string" && knownKeys.has(key)),
      ),
    ];
  } catch {
    return DEFAULT_KPI_KEYS;
  }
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

function KpiCard({ definition, summary }: { definition: KpiDefinition; summary: CommandSummary }) {
  const metric = definition.read(summary);
  return (
    <article className="rounded-2xl border border-border bg-card p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md">
      <div className="flex items-start justify-between gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary/15 bg-primary/5 text-primary">
          {definition.icon}
        </div>
        {metric.attention && (
          <span className="rounded-full border border-sem-attention/25 bg-sem-attention/10 px-2 py-1 text-[10px] font-semibold text-sem-attention">
            Attention
          </span>
        )}
      </div>
      <h3 className="mt-4 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {definition.title}
      </h3>
      <div className="num mt-2 text-2xl font-semibold tracking-tight text-foreground">
        {metric.value}
      </div>
      <p className="mt-2 border-t border-border/70 pt-2 text-xs text-muted-foreground">
        {metric.detail}
      </p>
    </article>
  );
}

export function CommandCentrePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const query = useCommandSummary({ limit: 12 });
  const summary = query.data as CommandSummary | undefined;
  const storageKey = `command-centre-kpi-keys:${user?.id ?? "default"}`;
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => readKpiPreferences(storageKey));
  const [draftKeys, setDraftKeys] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [activeArea, setActiveArea] = useState<"All" | Area>("All");

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(selectedKeys));
    } catch (error) {
      console.error("Could not save Command Centre KPI preferences", error);
    }
  }, [selectedKeys, storageKey]);

  const visibleAreas = useMemo(
    () => (summary ? AREA_ORDER.filter((area) => summary.visibleAreas.includes(area)) : []),
    [summary],
  );
  const visibleActions = useMemo(
    () =>
      (summary?.actions ?? []).filter(
        (action) =>
          summary?.visibleAreas.includes(action.area) &&
          (activeArea === "All" || action.area === activeArea),
      ),
    [activeArea, summary],
  );

  function startEditing() {
    setDraftKeys(selectedKeys);
    setEditing(true);
  }

  function toggleKpi(key: string) {
    setDraftKeys((keys) =>
      keys.includes(key) ? keys.filter((selected) => selected !== key) : [...keys, key],
    );
  }

  function openAction(action: CommandSummary["actions"][number]) {
    const target = taskTarget({
      docType: action.documentType,
      docId: action.documentId,
      stage: action.stage,
      linkedDocs: action.linkedDocs,
    });

    if (target.modal === "record_irn_ewb") {
      void navigate({ to: "/app/invoices", search: { irnFor: target.id ?? action.documentId } });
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

  if (query.isLoading && !summary) {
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
          {query.error instanceof Error ? query.error.message : "Refresh the page to try again."}
        </p>
        <button
          onClick={() => void query.refetch()}
          className="mt-5 inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
        >
          <RefreshCw className={`h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} />
          Retry
        </button>
      </div>
    );
  }

  const userName = user?.contactName || user?.email?.split("@")[0] || "there";
  const healthDescription =
    summary.health.reasons.slice(0, 3).join(" · ") || "No critical issues need attention.";
  const selectedDefinitions = KPI_CATALOG.filter((definition) =>
    selectedKeys.includes(definition.key),
  );

  return (
    <div className="min-h-full bg-background pb-10">
      <PageHeader
        eyebrow="Command Centre"
        title={`Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, ${userName}`}
        description="A live overview of the work, performance, and exceptions that need your attention."
        icon={<Activity className="h-5 w-5" />}
        actions={
          <>
            <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
              <Clock3 className="h-3.5 w-3.5" />
              Updated {formatUpdatedAt(summary.lastRefresh.overall ?? summary.asOf)}
            </span>
            <button
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium transition hover:border-primary/40 hover:text-primary disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <Link
              to="/app/tasks"
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-sm transition hover:-translate-y-px hover:shadow-md"
            >
              Action Centre <ArrowRight className="h-4 w-4" />
            </Link>
          </>
        }
      />

      <main className="mx-auto w-full max-w-[1600px] space-y-7 px-4 py-6 md:px-8 md:py-8">
        <section className="rounded-2xl border border-border bg-card p-5 shadow-sm md:flex md:items-center md:justify-between md:gap-6">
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
          <div className="mt-4 flex flex-wrap gap-2 md:mt-0">
            {visibleAreas.map((area) => (
              <span
                key={area}
                className="rounded-full border border-border bg-muted/30 px-2.5 py-1 text-[11px] font-medium text-muted-foreground"
              >
                {area}
              </span>
            ))}
          </div>
        </section>

        <section>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold tracking-tight">Your dashboard</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Choose the live metrics that matter most to your role.
              </p>
            </div>
            {!editing ? (
              <button
                onClick={startEditing}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium transition hover:border-primary/40 hover:text-primary"
              >
                <Settings2 className="h-4 w-4" /> Edit dashboard
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setEditing(false)}
                  className="h-9 rounded-lg border border-border px-3 text-sm font-medium text-muted-foreground transition hover:text-foreground"
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    setSelectedKeys(draftKeys);
                    setEditing(false);
                  }}
                  className="h-9 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
                >
                  Save dashboard
                </button>
              </div>
            )}
          </div>

          {editing ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {KPI_CATALOG.map((definition) => {
                const checked = draftKeys.includes(definition.key);
                const metric = definition.read(summary);
                return (
                  <label
                    key={definition.key}
                    className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${
                      checked
                        ? "border-primary/40 bg-primary/5"
                        : "border-border bg-card hover:border-primary/25"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleKpi(definition.key)}
                      className="mt-1 h-4 w-4 accent-primary"
                    />
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-primary">
                      {definition.icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold">{definition.title}</span>
                        <span className="num text-sm font-semibold">{metric.value}</span>
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {definition.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          ) : selectedDefinitions.length ? (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {selectedDefinitions.map((definition) => (
                <KpiCard key={definition.key} definition={definition} summary={summary} />
              ))}
            </div>
          ) : (
            <EmptyState
              icon={<Settings2 className="h-6 w-6" />}
              title="Your dashboard is ready to customize"
              description="Add the KPIs you want to see here."
              action={
                <button
                  onClick={startEditing}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
                >
                  Add KPI cards
                </button>
              }
            />
          )}
        </section>

        <section>
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold tracking-tight">Action centre preview</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Live work items, linked to the existing document workflow.
              </p>
            </div>
            <Link
              to="/app/tasks"
              className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline"
            >
              View all actions <ArrowRight className="h-4 w-4" />
            </Link>
          </div>

          <Card>
            <div className="mb-4 flex flex-wrap gap-2">
              {(["All", ...visibleAreas] as Array<"All" | Area>).map((area) => (
                <button
                  key={area}
                  onClick={() => setActiveArea(area)}
                  aria-pressed={activeArea === area}
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    activeArea === area
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:border-primary/30 hover:text-foreground"
                  }`}
                >
                  {area}
                </button>
              ))}
            </div>

            {visibleActions.length === 0 ? (
              <EmptyState
                icon={<CheckCircle2 className="h-6 w-6" />}
                title="No actions in this area"
                description="There are no current workflow actions for this selection."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="table-premium w-full min-w-[760px] text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                      <th className="px-3 py-3 font-semibold">Area</th>
                      <th className="px-3 py-3 font-semibold">Work item</th>
                      <th className="px-3 py-3 font-semibold">Owner</th>
                      <th className="px-3 py-3 font-semibold">Next action</th>
                      <th className="px-3 py-3 font-semibold">Due</th>
                      <th className="px-3 py-3 text-right font-semibold">Open</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleActions.map((action) => (
                      <tr
                        key={action.id}
                        className="border-b border-border/60 transition hover:bg-muted/30"
                      >
                        <td className="px-3 py-3">
                          <span className="rounded-full border border-border bg-muted/30 px-2.5 py-1 text-[11px] font-medium">
                            {action.area}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-medium">
                            {action.documentNumber ?? action.documentType}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {action.counterparty ?? action.documentType.replace(/_/g, " ")}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-muted-foreground">{action.owner}</td>
                        <td className="px-3 py-3 text-muted-foreground">{action.nextAction}</td>
                        <td className="px-3 py-3 text-muted-foreground">
                          {action.dueDate ? fmtDate(action.dueDate) : "—"}
                        </td>
                        <td className="px-3 py-3 text-right">
                          <button
                            onClick={() => openAction(action)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold text-primary transition hover:border-primary hover:bg-primary/5"
                          >
                            Open <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </section>

        <p className="flex items-center justify-end gap-1.5 text-xs text-muted-foreground">
          <RefreshCw className="h-3.5 w-3.5" />
          Live summary refreshed {formatUpdatedAt(summary.lastRefresh.overall ?? summary.asOf)}
        </p>
      </main>
    </div>
  );
}

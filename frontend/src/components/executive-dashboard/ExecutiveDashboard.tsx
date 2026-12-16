import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  ClipboardList,
  Clock3,
  FileText,
  LayoutDashboard,
  Percent,
  RefreshCw,
  Search,
  ShoppingCart,
  Wallet,
  X,
} from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import {
  DATE_PRESETS,
  fmtDateShort,
  fmtDateTime,
  fmtFull,
  fmtPct,
  fmtQty,
  type ComparisonGranularity,
  type DatePreset,
} from "./dashboard-utils";
import {
  useExecutiveData,
  type ActionItem,
  type ActivityItem,
  type BusinessException,
  type ExecutiveMetrics,
} from "./useExecutiveData";
import {
  CashFlowChart,
  ChannelPerformanceChart,
  ChartEmpty,
  DonutChart,
  InventoryMovementChart,
  ReceivablesAgeingChart,
  RevenueProfitChart,
  RevenuePurchasesChart,
  Sparkline,
  TopProductsChart,
  WarehouseDistributionChart,
} from "./ExecutiveCharts";

type KpiAudience = "finance" | "sales" | "inventory";

type KpiCardDef = {
  key: keyof ExecutiveMetrics;
  title: string;
  value: string;
  hint: string;
  audiences: KpiAudience[];
  icon: ReactNode;
  iconClassName: string;
  spark: number[];
  color: string;
  change: number | null;
  changeMode?: "pct" | "points";
  inverse?: boolean;
  to: string;
  unavailable?: boolean;
};

const COMPARISON_OPTIONS: ReadonlyArray<{ key: ComparisonGranularity; label: string }> = [
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" },
  { key: "quarterly", label: "Quarterly" },
];

const PRIORITY_TONES: Record<string, string> = {
  urgent: "bg-[#DC4C4C]",
  critical: "bg-[#DC4C4C]",
  high: "bg-[#E5A000]",
  normal: "bg-[#2563EB]",
  medium: "bg-[#2563EB]",
  low: "bg-[#94A3B8]",
};

const SEVERITY_TONES: Record<BusinessException["severity"], string> = {
  critical: "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]",
  high: "border-[#FDE7C7] bg-[#FFFBEB] text-[#92400E]",
  medium: "border-[#DBEAFE] bg-[#EFF6FF] text-[#1D4ED8]",
};

function formatUpdated(value: number): string {
  if (!value) return "Waiting for data";
  return `Updated ${new Date(value).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function matchesSearch(
  query: string,
  ...values: Array<string | number | null | undefined>
): boolean {
  if (!query) return true;
  return values.some((value) =>
    String(value ?? "")
      .toLowerCase()
      .includes(query),
  );
}

export function ExecutiveDashboard() {
  const navigate = useNavigate();
  const {
    user,
    loading: authLoading,
    isAdmin,
    isSuperAdmin,
    isTreasury,
    isChecker,
    isClient,
    isOperations,
    isReportingManager,
    isSalesRep,
  } = useAuth();
  const data = useExecutiveData();
  const [search, setSearch] = useState("");

  const broadAccess =
    isAdmin || isSuperAdmin || isClient || isChecker || isOperations || isReportingManager;
  const showFinance = broadAccess || isTreasury;
  const showSales = broadAccess || isSalesRep;
  const showInventory = broadAccess || isSalesRep;
  const showActions = broadAccess || !isTreasury;

  const normalisedSearch = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    return {
      actions: data.actionCenter.items.filter((item) =>
        matchesSearch(
          normalisedSearch,
          item.title,
          item.detail,
          item.reference,
          item.area,
          item.priority,
        ),
      ),
      exceptions: data.exceptions.filter((item) =>
        matchesSearch(
          normalisedSearch,
          item.title,
          item.reference,
          item.detail,
          item.impact,
          item.severity,
        ),
      ),
      activity: data.activity.filter((item) =>
        matchesSearch(
          normalisedSearch,
          item.title,
          item.detail,
          item.reference,
          item.area,
          item.actor,
        ),
      ),
      products: data.topProducts.filter((item) =>
        matchesSearch(normalisedSearch, item.name, item.sku),
      ),
      ageing: data.receivablesAgeing.rows.filter((item) =>
        matchesSearch(normalisedSearch, item.name),
      ),
    };
  }, [
    normalisedSearch,
    data.actionCenter.items,
    data.exceptions,
    data.activity,
    data.topProducts,
    data.receivablesAgeing.rows,
  ]);

  if (authLoading) return <DashboardSkeleton />;

  const activeAudience: KpiAudience | null = broadAccess
    ? null
    : isTreasury
      ? "finance"
      : isSalesRep
        ? "sales"
        : null;

  const kpiCards: KpiCardDef[] = [
    {
      key: "revenue",
      title: "Total Revenue",
      value: data.errors.invoices ? "Unavailable" : fmtFull(data.metrics.revenue),
      hint: "Net receivable on live sales invoices",
      audiences: ["finance", "sales"],
      icon: <CircleDollarSign className="h-4 w-4" />,
      iconClassName: "bg-[#EFF6FF] text-[#2563EB]",
      spark: data.history.revenue,
      color: "#2563EB",
      change: data.changes.revenue,
      to: "/app/invoices",
      unavailable: data.errors.invoices,
    },
    {
      key: "purchases",
      title: "Total Purchases",
      value: data.errors.purchases ? "Unavailable" : fmtFull(data.metrics.purchases),
      hint: "Live supplier invoices in period",
      audiences: ["finance", "inventory"],
      icon: <ShoppingCart className="h-4 w-4" />,
      iconClassName: "bg-[#F5F3FF] text-[#7C3AED]",
      spark: data.history.purchases,
      color: "#7C3AED",
      change: data.changes.purchases,
      inverse: true,
      to: "/app/purchases",
      unavailable: data.errors.purchases,
    },
    {
      key: "grossProfit",
      title: "Gross Profit",
      value:
        data.errors.invoices || data.errors.purchases
          ? "Unavailable"
          : fmtFull(data.metrics.grossProfit),
      hint: "Revenue less purchases",
      audiences: ["finance", "sales"],
      icon: <ArrowUpRight className="h-4 w-4" />,
      iconClassName: "bg-[#ECFDF5] text-[#16A36A]",
      spark: data.history.grossProfit,
      color: "#16A36A",
      change: data.changes.grossProfit,
      to: "/app/reports",
      unavailable: data.errors.invoices || data.errors.purchases,
    },
    {
      key: "grossMargin",
      title: "Gross Profit Margin",
      value:
        data.errors.invoices || data.errors.purchases
          ? "Unavailable"
          : fmtPct(data.metrics.grossMargin),
      hint: "Share of revenue retained",
      audiences: ["finance", "sales"],
      icon: <Percent className="h-4 w-4" />,
      iconClassName: "bg-[#F0FDFA] text-[#0891B2]",
      spark: data.history.grossMargin,
      color: "#0891B2",
      change: data.changes.grossMargin,
      changeMode: "points",
      to: "/app/reports",
      unavailable: data.errors.invoices || data.errors.purchases,
    },
    {
      key: "receivables",
      title: "Outstanding Receivables",
      value: data.errors.invoices ? "Unavailable" : fmtFull(data.metrics.receivables),
      hint:
        data.financialHealth.overdueReceivables > 0
          ? `${fmtFull(data.financialHealth.overdueReceivables)} overdue`
          : "No overdue balances",
      audiences: ["finance"],
      icon: <FileText className="h-4 w-4" />,
      iconClassName: "bg-[#FFFBEB] text-[#E5A000]",
      spark: data.history.receivables,
      color: "#E5A000",
      change: data.changes.receivables,
      to: "/app/invoices",
      unavailable: data.errors.invoices,
    },
    {
      key: "payables",
      title: "Outstanding Payables",
      value: data.errors.purchases ? "Unavailable" : fmtFull(data.metrics.payables),
      hint:
        data.financialHealth.overduePayables > 0
          ? `${fmtFull(data.financialHealth.overduePayables)} overdue`
          : "No overdue balances",
      audiences: ["finance"],
      icon: <Wallet className="h-4 w-4" />,
      iconClassName: "bg-[#FEF2F2] text-[#DC4C4C]",
      spark: data.history.payables,
      color: "#DC4C4C",
      change: data.changes.payables,
      inverse: true,
      to: "/app/purchases",
      unavailable: data.errors.purchases,
    },
    {
      key: "inventoryValue",
      title: "Inventory Valuation",
      value: data.errors.inventory ? "Unavailable" : fmtFull(data.metrics.inventoryValue),
      hint: `${fmtQty(data.inventoryHealth.skuCount)} SKUs tracked`,
      audiences: ["inventory", "finance", "sales"],
      icon: <Boxes className="h-4 w-4" />,
      iconClassName: "bg-[#EEF2FF] text-[#4F46E5]",
      spark: data.history.inventoryValue,
      color: "#4F46E5",
      change: data.changes.inventoryValue,
      to: "/app/inventory",
      unavailable: data.errors.inventory,
    },
    {
      key: "pendingOrders",
      title: "Pending Sales Orders",
      value: data.errors.orders ? "Unavailable" : fmtQty(data.metrics.pendingOrders),
      hint: "Open orders as at range end",
      audiences: ["sales", "inventory"],
      icon: <ClipboardList className="h-4 w-4" />,
      iconClassName: "bg-[#F0F9FF] text-[#0284C7]",
      spark: data.history.pendingOrders,
      color: "#0284C7",
      change: data.changes.pendingOrders,
      inverse: true,
      to: "/app/sales-orders",
      unavailable: data.errors.orders,
    },
  ];

  const visibleKpis = activeAudience
    ? kpiCards.filter((card) => card.audiences.includes(activeAudience))
    : kpiCards;

  const coreErrorKeys = ["invoices", "purchases", "orders", "inventory"] as const;
  const errorCount = coreErrorKeys.filter((key) => data.errors[key]).length;
  const hasErrors = errorCount > 0;
  const userName = user?.contactName || user?.email?.split("@")[0] || "there";
  const greeting =
    new Date().getHours() < 12
      ? "Good morning"
      : new Date().getHours() < 17
        ? "Good afternoon"
        : "Good evening";

  const topProductRevenue = filtered.products.reduce((sum, item) => sum + item.revenue, 0);

  function goTo(to: string, search?: Record<string, string>) {
    void navigate({ to: to as never, search: (search ?? {}) as never });
  }

  function openAction(item: ActionItem) {
    const target = item.target;
    if (target.modal === "record_irn_ewb") {
      void navigate({
        to: "/app/invoices",
        search: { irnFor: target.id ?? item.reference } as never,
      });
      return;
    }
    if (target.modal === "tally_create_confirm") {
      void navigate({ to: "/app/tally-connector" });
      return;
    }
    if (target.to) {
      goTo(target.to, target.search);
      return;
    }
    void navigate({ to: "/app/tasks" });
  }

  function openActivity(item: ActivityItem) {
    const target = item.target;
    if (target.modal === "record_irn_ewb") {
      void navigate({
        to: "/app/invoices",
        search: { irnFor: target.id ?? item.reference } as never,
      });
      return;
    }
    if (target.modal === "tally_create_confirm") {
      void navigate({ to: "/app/tally-connector" });
      return;
    }
    if (target.to) {
      goTo(target.to, target.search);
      return;
    }
    void navigate({ to: "/app/tasks" });
  }

  const header = (
    <header className="relative overflow-hidden border-b border-[#E8EDF3] bg-white">
      <div className="pointer-events-none absolute -right-24 -top-32 h-80 w-80 rounded-full bg-[#2563EB]/5 blur-3xl" />
      <div className="relative mx-auto w-full max-w-[1600px] px-4 py-5 md:px-8 md:py-6">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="flex min-w-0 items-start gap-3.5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#142B4A] text-white shadow-sm">
              <LayoutDashboard className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-semibold tracking-[-0.02em] text-[#142B4A] md:text-2xl">
                  Executive Dashboard
                </h1>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#DCE7F3] bg-[#F8FAFD] px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em] text-[#2563EB]">
                  <Activity className="h-3 w-3" /> WhizUnik Command
                </span>
              </div>
              <p className="mt-1 max-w-2xl text-sm text-[#64748B]">
                {greeting}, {userName}. A live view of revenue, cash, inventory and workflow health
                {user?.companyName ? ` for ${user.companyName}` : ""}.
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-[#64748B]">
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#E8EDF3] bg-[#F8FAFD] px-2 py-1 font-medium">
                  <CalendarDays className="h-3.5 w-3.5 text-[#2563EB]" /> {data.range.label}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Clock3 className="h-3.5 w-3.5" /> {formatUpdated(data.lastUpdated)}
                </span>
                <span className="hidden sm:inline text-[#CBD5E1]">|</span>
                <span className="hidden sm:inline">
                  Comparing with {fmtDateShort(data.previousRange.from)} -{" "}
                  {fmtDateShort(data.previousRange.to)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-auto">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search dashboard"
                aria-label="Search dashboard"
                className="h-9 w-full rounded-xl border border-[#E8EDF3] bg-white pl-9 pr-8 text-xs text-[#142B4A] outline-none transition placeholder:text-[#94A3B8] focus:border-[#93C5FD] focus:ring-2 focus:ring-[#2563EB]/10 sm:w-56"
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[#94A3B8] transition hover:text-[#142B4A]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            <button
              type="button"
              onClick={data.refetchAll}
              className="inline-flex h-9 items-center gap-2 rounded-xl border border-[#E8EDF3] bg-white px-3 text-xs font-semibold text-[#475569] transition hover:border-[#BFDBFE] hover:text-[#2563EB]"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", data.fetching && "animate-spin")} /> Refresh
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-[#E8EDF3] bg-[#F8FAFD] p-1">
            {DATE_PRESETS.map((preset) => {
              const active = data.range.preset === preset.key;
              return (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => data.setPreset(preset.key as DatePreset)}
                  aria-pressed={active}
                  className={cn(
                    "rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition",
                    active
                      ? "bg-[#142B4A] text-white shadow-sm"
                      : "text-[#475569] hover:bg-white hover:text-[#142B4A]",
                  )}
                >
                  {preset.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => data.setPreset("custom")}
              aria-pressed={data.range.preset === "custom"}
              className={cn(
                "rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition",
                data.range.preset === "custom"
                  ? "bg-[#142B4A] text-white shadow-sm"
                  : "text-[#475569] hover:bg-white hover:text-[#142B4A]",
              )}
            >
              Custom Range
            </button>
          </div>

          {data.range.preset === "custom" ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B]">
              <input
                type="date"
                value={data.customFrom}
                onChange={(event) => data.setCustomFrom(event.target.value)}
                aria-label="Custom range start date"
                className="h-8 rounded-lg border border-[#E8EDF3] bg-white px-2 text-xs text-[#142B4A] outline-none focus:border-[#93C5FD] focus:ring-2 focus:ring-[#2563EB]/10"
              />
              <span>to</span>
              <input
                type="date"
                value={data.customTo}
                onChange={(event) => data.setCustomTo(event.target.value)}
                aria-label="Custom range end date"
                className="h-8 rounded-lg border border-[#E8EDF3] bg-white px-2 text-xs text-[#142B4A] outline-none focus:border-[#93C5FD] focus:ring-2 focus:ring-[#2563EB]/10"
              />
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );

  return (
    <div className="min-h-full bg-[#F5F7FB] pb-12">
      {header}

      <main className="mx-auto w-full max-w-[1600px] space-y-4 px-4 py-5 md:px-8 md:py-6">
        {hasErrors ? (
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-2xl border border-[#FDE7C7] bg-[#FFFBEB] p-4 text-sm sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#FDE7C7] bg-white text-[#E5A000]">
                <AlertTriangle className="h-4 w-4" />
              </span>
              <div>
                <p className="font-semibold text-[#92400E]">
                  {errorCount === 1
                    ? "One data source needs attention"
                    : `${errorCount} data sources need attention`}
                </p>
                <p className="mt-0.5 text-xs text-[#A16207]">
                  Some figures may be incomplete. The rest of the dashboard stays available.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={data.refetchAll}
              className="inline-flex h-8 items-center justify-center gap-1.5 self-start rounded-lg border border-[#FDE7C7] bg-white px-3 text-xs font-semibold text-[#92400E] transition hover:bg-[#FEF3C7] sm:self-auto"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", data.fetching && "animate-spin")} /> Retry all
            </button>
          </div>
        ) : null}

        {data.loading ? (
          <DashboardSkeleton />
        ) : (
          <>
            <section
              aria-label="Key performance indicators"
              className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
            >
              {visibleKpis.map((card) => (
                <KpiCard key={card.key} card={card} />
              ))}
            </section>

            <div className="grid gap-4 xl:grid-cols-12">
              <Panel
                title="Revenue & Profit"
                subtitle={
                  showFinance
                    ? "Live sales invoices against purchases for the selected period."
                    : "Billed revenue and gross profit for the selected period."
                }
                className={showFinance ? "xl:col-span-8" : "xl:col-span-12"}
                action={
                  <Link
                    to="/app/reports"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2563EB] hover:underline"
                  >
                    Reports <ChevronRight className="h-3.5 w-3.5" />
                  </Link>
                }
              >
                {data.errors.invoices || data.errors.purchases ? (
                  <ErrorState
                    message="Revenue and purchase data could not be loaded."
                    onRetry={data.refetchAll}
                  />
                ) : data.metrics.revenue === 0 && data.metrics.purchases === 0 ? (
                  <ChartEmpty
                    title="No financial activity"
                    description="No live invoices or purchases were recorded in this period."
                  />
                ) : (
                  <RevenueProfitChart data={data.revenueProfit} />
                )}
              </Panel>

              {showFinance ? (
                <Panel
                  title="Financial Distribution"
                  subtitle="Where the balance sheet is concentrated."
                  className="xl:col-span-4"
                  action={
                    <Link
                      to="/app/cash-flow"
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2563EB] hover:underline"
                    >
                      Cash flow <ChevronRight className="h-3.5 w-3.5" />
                    </Link>
                  }
                >
                  {data.errors.invoices || data.errors.purchases ? (
                    <ErrorState
                      message="Financial data could not be loaded."
                      onRetry={data.refetchAll}
                    />
                  ) : (
                    <FinancialDistribution
                      data={data.distribution}
                      availableCash={data.financialHealth.availableCash}
                      cashAvailable={!data.errors.cash}
                      cashStatus={data.financialHealth.cashStatus}
                      collectionRate={data.financialHealth.collectionRate}
                      overdueReceivables={data.financialHealth.overdueReceivables}
                      workingCapital={data.financialHealth.workingCapital}
                    />
                  )}
                </Panel>
              ) : null}
            </div>

            {showFinance || showSales ? (
              <div className="grid gap-4 xl:grid-cols-12">
                {showFinance ? (
                  <Panel
                    title="Revenue vs Purchases"
                    subtitle="Compare billed revenue with supplier invoices at the same cadence."
                    className={showSales ? "xl:col-span-8" : "xl:col-span-12"}
                    action={
                      <div className="flex items-center gap-1 rounded-lg border border-[#E8EDF3] bg-[#F8FAFD] p-0.5">
                        {COMPARISON_OPTIONS.map((option) => (
                          <button
                            key={option.key}
                            type="button"
                            onClick={() => data.setComparisonGranularity(option.key)}
                            aria-pressed={data.comparisonGranularity === option.key}
                            className={cn(
                              "rounded-md px-2 py-1 text-[10px] font-semibold transition",
                              data.comparisonGranularity === option.key
                                ? "bg-white text-[#142B4A] shadow-sm"
                                : "text-[#64748B] hover:text-[#142B4A]",
                            )}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    }
                  >
                    {data.errors.invoices || data.errors.purchases ? (
                      <ErrorState
                        message="Revenue and purchase data could not be loaded."
                        onRetry={data.refetchAll}
                      />
                    ) : data.metrics.revenue === 0 && data.metrics.purchases === 0 ? (
                      <ChartEmpty
                        title="No financial activity"
                        description="No live invoices or purchases were recorded in this period."
                      />
                    ) : (
                      <RevenuePurchasesChart data={data.revenueVsPurchases} />
                    )}
                  </Panel>
                ) : null}

                {showSales ? (
                  <Panel
                    title="Sales Channel Performance"
                    subtitle="Order value by channel in the selected period."
                    className={showFinance ? "xl:col-span-4" : "xl:col-span-12"}
                    action={
                      <Link
                        to="/app/sales-orders"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2563EB] hover:underline"
                      >
                        Orders <ChevronRight className="h-3.5 w-3.5" />
                      </Link>
                    }
                  >
                    {data.errors.orders ? (
                      <ErrorState
                        message="Sales order data could not be loaded."
                        onRetry={data.refetchAll}
                      />
                    ) : data.channelPerformance.length === 0 ? (
                      <ChartEmpty
                        title="No channel activity"
                        description="No live sales orders were recorded in this period."
                      />
                    ) : (
                      <ChannelPerformanceChart data={data.channelPerformance} />
                    )}
                  </Panel>
                ) : null}
              </div>
            ) : null}

            {showSales || showInventory ? (
              <div className="grid gap-4 xl:grid-cols-3">
                {showSales ? (
                  <Panel
                    title="Order Status Distribution"
                    subtitle="Pipeline mix for orders created in period."
                    action={
                      <span className="rounded-md bg-[#F1F5F9] px-2 py-0.5 text-[10px] font-semibold text-[#475569]">
                        {fmtQty(data.orderStatus.reduce((sum, item) => sum + item.value, 0))} orders
                      </span>
                    }
                  >
                    {data.errors.orders ? (
                      <ErrorState
                        message="Sales order data could not be loaded."
                        onRetry={data.refetchAll}
                      />
                    ) : data.orderStatus.length === 0 ? (
                      <ChartEmpty
                        title="No orders in this period"
                        description="Order status will appear when sales orders are created."
                      />
                    ) : (
                      <DonutChart
                        data={data.orderStatus}
                        centerLabel="Orders"
                        format="number"
                        legendColumns={2}
                      />
                    )}
                  </Panel>
                ) : null}

                {showInventory ? (
                  <>
                    <Panel
                      title="Inventory Health"
                      subtitle="Stock position across active SKUs."
                      action={
                        <Link
                          to="/app/inventory"
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2563EB] hover:underline"
                        >
                          Inventory <ChevronRight className="h-3.5 w-3.5" />
                        </Link>
                      }
                    >
                      {data.errors.inventory ? (
                        <ErrorState
                          message="Inventory data could not be loaded."
                          onRetry={data.refetchAll}
                        />
                      ) : (
                        <InventoryHealth
                          segments={data.inventoryHealth.segments}
                          skuCount={data.inventoryHealth.skuCount}
                          unitsOnHand={data.inventoryHealth.unitsOnHand}
                          value={data.inventoryHealth.value}
                          alertCount={data.inventoryHealth.alerts.length}
                        />
                      )}
                    </Panel>

                    <Panel
                      title="Inventory Movement"
                      subtitle="Confirmed stock in and out during the period."
                    >
                      {data.errors.stockMovements ? (
                        <ErrorState
                          message="Stock movement data could not be loaded."
                          onRetry={data.refetchAll}
                        />
                      ) : data.inventoryMovement.totalIn === 0 &&
                        data.inventoryMovement.totalOut === 0 ? (
                        <ChartEmpty
                          title="No stock movement"
                          description="No confirmed inward or outward movements in this period."
                        />
                      ) : (
                        <>
                          <InventoryMovementChart data={data.inventoryMovement.data} />
                          <div className="mt-3 grid grid-cols-3 gap-2">
                            <MiniStat
                              label="Stock in"
                              value={fmtQty(data.inventoryMovement.totalIn)}
                              tone="green"
                            />
                            <MiniStat
                              label="Stock out"
                              value={fmtQty(data.inventoryMovement.totalOut)}
                              tone="amber"
                            />
                            <MiniStat
                              label="Net movement"
                              value={fmtQty(data.inventoryMovement.net)}
                              tone={data.inventoryMovement.net < 0 ? "red" : "navy"}
                            />
                          </div>
                        </>
                      )}
                    </Panel>
                  </>
                ) : null}
              </div>
            ) : null}

            <div className="grid gap-4 xl:grid-cols-3">
              {showSales || showInventory ? (
                <Panel
                  title="Top Products"
                  subtitle="Best performing products by billed revenue."
                  className="xl:col-span-1"
                  action={
                    <span className="text-[10px] font-semibold text-[#94A3B8]">
                      {fmtFull(topProductRevenue)} total
                    </span>
                  }
                >
                  {data.errors.invoices && data.errors.orders ? (
                    <ErrorState
                      message="Product sales data could not be loaded."
                      onRetry={data.refetchAll}
                    />
                  ) : filtered.products.length === 0 ? (
                    <ChartEmpty
                      title={normalisedSearch ? "No matching products" : "No product sales"}
                      description={
                        normalisedSearch
                          ? "Try a different search term."
                          : "Product revenue will appear when invoices or orders are recorded."
                      }
                    />
                  ) : (
                    <TopProductsChart data={filtered.products} />
                  )}
                </Panel>
              ) : null}

              {showInventory ? (
                <Panel
                  title="Warehouse Distribution"
                  subtitle="Inventory value and units by location."
                  className="xl:col-span-1"
                >
                  {data.errors.inventory ? (
                    <ErrorState
                      message="Warehouse stock data could not be loaded."
                      onRetry={data.refetchAll}
                    />
                  ) : data.warehouseDistribution.length === 0 ? (
                    <ChartEmpty
                      title="No warehouse stock"
                      description="Location-level stock will appear once stock is received."
                    />
                  ) : (
                    <>
                      <WarehouseDistributionChart data={data.warehouseDistribution} />
                      <p className="mt-2 text-[10px] text-[#94A3B8]">
                        {fmtQty(data.warehouseDistribution.length)} locations contributing stock
                      </p>
                    </>
                  )}
                </Panel>
              ) : null}

              {showFinance ? (
                <Panel
                  title="Receivables Ageing"
                  subtitle="Outstanding customer balances by age."
                  className="xl:col-span-1"
                  action={
                    <Link
                      to="/app/invoices"
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2563EB] hover:underline"
                    >
                      Invoices <ChevronRight className="h-3.5 w-3.5" />
                    </Link>
                  }
                >
                  {data.errors.invoices ? (
                    <ErrorState
                      message="Receivables data could not be loaded."
                      onRetry={data.refetchAll}
                    />
                  ) : filtered.ageing.length === 0 ? (
                    <ChartEmpty
                      title={
                        normalisedSearch ? "No matching customers" : "No outstanding receivables"
                      }
                      description={
                        normalisedSearch
                          ? "Try a different customer name."
                          : "All customer invoices are settled for this period."
                      }
                    />
                  ) : (
                    <>
                      <ReceivablesAgeingChart
                        rows={filtered.ageing}
                        bucketDefs={data.receivablesAgeing.bucketDefs}
                      />
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <MiniStat
                          label="Total outstanding"
                          value={fmtFull(data.receivablesAgeing.total)}
                        />
                        <MiniStat
                          label="90+ days"
                          value={fmtFull(data.receivablesAgeing.buckets.d90plus)}
                          tone="red"
                        />
                      </div>
                    </>
                  )}
                </Panel>
              ) : null}
            </div>

            {(showFinance || showActions) && (
              <div className="grid gap-4 xl:grid-cols-12">
                {showFinance ? (
                  <Panel
                    title="Cash Flow"
                    subtitle="Actual money received and paid in the selected period."
                    className={showActions ? "xl:col-span-8" : "xl:col-span-12"}
                    action={
                      <span
                        className={cn(
                          "rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide",
                          /healthy|positive|surplus|green/i.test(data.financialHealth.cashStatus)
                            ? "border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]"
                            : /critical|negative|deficit|red/i.test(data.financialHealth.cashStatus)
                              ? "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                              : "border-[#FDE7C7] bg-[#FFFBEB] text-[#92400E]",
                        )}
                      >
                        {data.financialHealth.cashStatus.replace(/_/g, " ")}
                      </span>
                    }
                  >
                    {data.errors.invoices || data.errors.purchases ? (
                      <ErrorState
                        message="Cash movement data could not be loaded."
                        onRetry={data.refetchAll}
                      />
                    ) : !data.cashFlow.hasData ? (
                      <ChartEmpty
                        title="No cash movement"
                        description="No receipts or supplier payments were recorded in this period."
                      />
                    ) : (
                      <>
                        <CashFlowChart data={data.cashFlow.data} />
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <MiniStat
                            label="Received"
                            value={fmtFull(data.cashFlow.totalReceived)}
                            tone="green"
                          />
                          <MiniStat
                            label="Paid"
                            value={fmtFull(data.cashFlow.totalPaid)}
                            tone="red"
                          />
                          <MiniStat
                            label="Net movement"
                            value={fmtFull(data.cashFlow.net)}
                            tone={data.cashFlow.net < 0 ? "red" : "navy"}
                          />
                          <MiniStat
                            label="Available cash"
                            value={
                              data.errors.cash
                                ? "Unavailable"
                                : fmtFull(data.financialHealth.availableCash)
                            }
                          />
                        </div>
                      </>
                    )}
                  </Panel>
                ) : null}

                {showActions ? (
                  <Panel
                    title="Action Center"
                    subtitle="Priority workflow items that need a decision."
                    className={showFinance ? "xl:col-span-4" : "xl:col-span-12"}
                    action={
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {data.actionCenter.overdue > 0 ? (
                          <CountPill value={data.actionCenter.overdue} label="overdue" tone="red" />
                        ) : null}
                        {data.actionCenter.dueToday > 0 ? (
                          <CountPill
                            value={data.actionCenter.dueToday}
                            label="due today"
                            tone="amber"
                          />
                        ) : (
                          <CountPill value={data.actionCenter.total} label="open" tone="blue" />
                        )}
                      </div>
                    }
                  >
                    {data.errors.tasks ? (
                      <ErrorState
                        message="Workflow tasks could not be loaded."
                        onRetry={data.refetchAll}
                      />
                    ) : filtered.actions.length === 0 ? (
                      <ListEmpty
                        icon={<CheckCircle2 className="h-4 w-4" />}
                        title={normalisedSearch ? "No matching actions" : "Nothing needs attention"}
                        description={
                          normalisedSearch
                            ? "Try a different search term."
                            : "All open workflow items are clear."
                        }
                        tone="green"
                      />
                    ) : (
                      <ul className="space-y-1">
                        {filtered.actions.map((item) => (
                          <li key={item.id}>
                            <button
                              type="button"
                              onClick={() => openAction(item)}
                              className="group flex w-full items-start gap-2.5 rounded-xl border border-transparent p-2.5 text-left transition hover:border-[#DDE7F3] hover:bg-[#F8FAFD] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/30"
                            >
                              <span
                                className={cn(
                                  "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                                  PRIORITY_TONES[item.priority.toLowerCase()] ?? "bg-[#94A3B8]",
                                )}
                              />
                              <span className="min-w-0 flex-1">
                                <span className="flex items-start justify-between gap-2">
                                  <span className="line-clamp-2 text-xs font-semibold leading-snug text-[#142B4A]">
                                    {item.title}
                                  </span>
                                  {item.amount > 0 ? (
                                    <span className="num shrink-0 text-[11px] font-semibold text-[#142B4A]">
                                      {fmtFull(item.amount)}
                                    </span>
                                  ) : null}
                                </span>
                                <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[#64748B]">
                                  <span className="rounded bg-[#EEF2F7] px-1.5 py-0.5 font-semibold uppercase tracking-wide text-[#475569]">
                                    {item.area}
                                  </span>
                                  {item.reference ? (
                                    <span className="truncate">{item.reference}</span>
                                  ) : null}
                                  {item.dueDate ? (
                                    <span
                                      className={cn(item.overdue && "font-semibold text-[#DC4C4C]")}
                                    >
                                      {item.overdue ? "Overdue" : "Due"}{" "}
                                      {fmtDateShort(item.dueDate)}
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                              <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[#CBD5E1] transition group-hover:text-[#2563EB]" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Panel>
                ) : null}
              </div>
            )}

            <div className="grid gap-4 xl:grid-cols-2">
              <Panel
                title="Business Exceptions"
                subtitle="Inventory, receivable, payable and marketplace issues."
                action={
                  <span className="rounded-md bg-[#F1F5F9] px-2 py-0.5 text-[10px] font-semibold text-[#475569]">
                    {fmtQty(data.exceptions.length)} detected
                  </span>
                }
              >
                {filtered.exceptions.length === 0 ? (
                  <ListEmpty
                    icon={<CheckCircle2 className="h-4 w-4" />}
                    title={normalisedSearch ? "No matching exceptions" : "No business exceptions"}
                    description={
                      normalisedSearch
                        ? "Try a different search term."
                        : "Inventory, receivables and marketplace checks are clear."
                    }
                    tone="green"
                  />
                ) : (
                  <ul className="space-y-1.5">
                    {filtered.exceptions.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => goTo(item.to, item.search)}
                          className="group flex w-full items-start gap-3 rounded-xl border border-transparent p-2.5 text-left transition hover:border-[#DDE7F3] hover:bg-[#F8FAFD] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/30"
                        >
                          <span
                            className={cn(
                              "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
                              SEVERITY_TONES[item.severity],
                            )}
                          >
                            <AlertTriangle className="h-4 w-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-start justify-between gap-2">
                              <span className="text-xs font-semibold leading-snug text-[#142B4A]">
                                {item.title}
                              </span>
                              <span className="rounded bg-[#F8FAFD] px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-[#64748B]">
                                {item.severity}
                              </span>
                            </span>
                            <span className="mt-1 block text-[11px] text-[#64748B]">
                              {item.detail}
                            </span>
                            <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-[#94A3B8]">
                              {item.reference ? <span>{item.reference}</span> : null}
                              <span className="font-semibold text-[#475569]">{item.impact}</span>
                              {item.detectedAt ? (
                                <span>{fmtDateShort(item.detectedAt)}</span>
                              ) : null}
                            </span>
                          </span>
                          <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[#CBD5E1] transition group-hover:text-[#2563EB]" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              <Panel
                title="Recent Activity"
                subtitle="Latest completed workflow steps."
                action={
                  <Link
                    to="/app/tasks"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2563EB] hover:underline"
                  >
                    All tasks <ChevronRight className="h-3.5 w-3.5" />
                  </Link>
                }
              >
                {data.errors.activity ? (
                  <ErrorState
                    message="Recent activity could not be loaded."
                    onRetry={data.refetchAll}
                  />
                ) : filtered.activity.length === 0 ? (
                  <ListEmpty
                    icon={<Clock3 className="h-4 w-4" />}
                    title={normalisedSearch ? "No matching activity" : "No recent activity"}
                    description={
                      normalisedSearch
                        ? "Try a different search term."
                        : "Completed workflow updates will appear here."
                    }
                    tone="navy"
                  />
                ) : (
                  <ul className="space-y-0.5">
                    {filtered.activity.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => openActivity(item)}
                          className="group flex w-full items-start gap-3 rounded-xl border border-transparent p-2.5 text-left transition hover:border-[#DDE7F3] hover:bg-[#F8FAFD] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/30"
                        >
                          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#ECFDF5] text-[#16A36A]">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-semibold text-[#142B4A]">
                              {item.title}
                            </span>
                            <span className="mt-0.5 block truncate text-[11px] text-[#64748B]">
                              {item.detail}
                              {item.reference ? ` | ${item.reference}` : ""}
                            </span>
                            <span className="mt-0.5 block text-[10px] text-[#94A3B8]">
                              {item.area} | {item.actor}
                            </span>
                          </span>
                          <time className="shrink-0 text-right text-[10px] text-[#94A3B8]">
                            {fmtDateTime(item.at)}
                          </time>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function KpiCard({ card }: { card: KpiCardDef }) {
  return (
    <Link
      to={card.to}
      className="group relative overflow-hidden rounded-2xl border border-[#E8EDF3] bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition hover:-translate-y-0.5 hover:border-[#BFDBFE] hover:shadow-[0_10px_24px_-12px_rgba(37,99,235,0.24)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/30"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
              card.iconClassName,
            )}
          >
            {card.icon}
          </span>
          <span className="truncate text-[10px] font-bold uppercase tracking-[0.12em] text-[#64748B]">
            {card.title}
          </span>
        </div>
        <ArrowUpRight className="h-4 w-4 shrink-0 text-[#CBD5E1] transition group-hover:text-[#2563EB]" />
      </div>

      <p className="num mt-4 truncate text-[22px] font-semibold leading-none tracking-[-0.02em] text-[#142B4A]">
        {card.value}
      </p>

      <div className="mt-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <ChangePill
            value={card.change}
            mode={card.changeMode ?? "pct"}
            inverse={card.inverse}
            unavailable={card.unavailable}
          />
          <p className="mt-1 truncate text-[10px] text-[#94A3B8]">{card.hint}</p>
        </div>
        <div className="h-8 w-20 shrink-0">
          <Sparkline data={card.spark} color={card.color} />
        </div>
      </div>
    </Link>
  );
}

function ChangePill({
  value,
  mode = "pct",
  inverse = false,
  unavailable = false,
}: {
  value: number | null;
  mode?: "pct" | "points";
  inverse?: boolean;
  unavailable?: boolean;
}) {
  if (unavailable) {
    return <span className="text-[10px] font-medium text-[#94A3B8]">Data unavailable</span>;
  }
  if (value === null || !Number.isFinite(value)) {
    return <span className="text-[10px] font-medium text-[#94A3B8]">No prior-period data</span>;
  }
  const up = value >= 0;
  const good = inverse ? value <= 0 : value >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-[10px] font-semibold",
        good ? "text-[#16A36A]" : "text-[#DC4C4C]",
      )}
    >
      <Icon className="h-3 w-3" />
      {mode === "points"
        ? `${up ? "+" : ""}${value.toFixed(1)} pts`
        : `${Math.abs(value).toFixed(1)}%`}
      <span className="font-normal text-[#94A3B8]">vs prior</span>
    </span>
  );
}

function Panel({
  title,
  subtitle,
  action,
  children,
  className,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "rounded-2xl border border-[#E8EDF3] bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] md:p-5",
        className,
      )}
    >
      <div className="mb-3.5 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-[-0.01em] text-[#142B4A]">{title}</h2>
          {subtitle ? (
            <p className="mt-0.5 text-[11px] leading-relaxed text-[#64748B]">{subtitle}</p>
          ) : null}
        </div>
        {action ? <div className="shrink-0 self-start">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

function FinancialDistribution({
  data,
  availableCash,
  cashAvailable,
  cashStatus,
  collectionRate,
  overdueReceivables,
  workingCapital,
}: {
  data: Array<{ key: string; name: string; value: number; color: string }>;
  availableCash: number;
  cashAvailable: boolean;
  cashStatus: string;
  collectionRate: number;
  overdueReceivables: number;
  workingCapital: number;
}) {
  return (
    <div className="space-y-3">
      <DonutChart data={data} centerLabel="Total" format="currency" />
      <div className="grid grid-cols-2 gap-2">
        <MiniStat
          label="Available cash"
          value={cashAvailable ? fmtFull(availableCash) : "Unavailable"}
          hint={cashAvailable ? cashStatus.replace(/_/g, " ") : "Cash summary unavailable"}
        />
        <MiniStat label="Collection rate" value={fmtPct(collectionRate)} />
        <MiniStat
          label="Overdue AR"
          value={fmtFull(overdueReceivables)}
          tone={overdueReceivables > 0 ? "red" : "green"}
        />
        <MiniStat
          label="Working capital"
          value={fmtFull(workingCapital)}
          tone={workingCapital < 0 ? "red" : "navy"}
        />
      </div>
    </div>
  );
}

function InventoryHealth({
  segments,
  skuCount,
  unitsOnHand,
  value,
  alertCount,
}: {
  segments: Array<{ key: string; name: string; value: number; color: string }>;
  skuCount: number;
  unitsOnHand: number;
  value: number;
  alertCount: number;
}) {
  return (
    <div className="space-y-3">
      <DonutChart data={segments} centerLabel="SKUs" format="number" legendColumns={2} />
      <div className="grid grid-cols-3 gap-2">
        <MiniStat label="SKUs" value={fmtQty(skuCount)} />
        <MiniStat label="Units" value={fmtQty(unitsOnHand)} />
        <MiniStat label="Value" value={fmtFull(value)} />
      </div>
      {alertCount > 0 ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[#FDE7C7] bg-[#FFFBEB] px-3 py-2 text-[11px] text-[#92400E]">
          <span>
            <strong>{fmtQty(alertCount)}</strong> products below reorder level
          </span>
          <Link to="/app/inventory" className="font-semibold text-[#B45309] hover:underline">
            Review
          </Link>
        </div>
      ) : null}
    </div>
  );
}

function MiniStat({
  label,
  value,
  hint,
  tone = "navy",
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "navy" | "green" | "red" | "amber";
}) {
  const toneClass =
    tone === "green"
      ? "text-[#16A36A]"
      : tone === "red"
        ? "text-[#DC4C4C]"
        : tone === "amber"
          ? "text-[#B45309]"
          : "text-[#142B4A]";
  return (
    <div className="rounded-xl border border-[#EEF2F7] bg-[#F8FAFD] px-2.5 py-2">
      <p className="truncate text-[9px] font-bold uppercase tracking-[0.1em] text-[#94A3B8]">
        {label}
      </p>
      <p className={cn("num mt-1 truncate text-xs font-semibold", toneClass)}>{value}</p>
      {hint ? (
        <p className="mt-0.5 truncate text-[9px] uppercase tracking-wide text-[#94A3B8]">{hint}</p>
      ) : null}
    </div>
  );
}

function CountPill({
  value,
  label,
  tone,
}: {
  value: number;
  label: string;
  tone: "red" | "amber" | "blue";
}) {
  return (
    <span
      className={cn(
        "rounded-md border px-2 py-0.5 text-[10px] font-semibold",
        tone === "red"
          ? "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
          : tone === "amber"
            ? "border-[#FDE7C7] bg-[#FFFBEB] text-[#92400E]"
            : "border-[#DBEAFE] bg-[#EFF6FF] text-[#1D4ED8]",
      )}
    >
      {fmtQty(value)} {label}
    </span>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex min-h-[160px] flex-col items-center justify-center rounded-xl border border-dashed border-[#FECACA] bg-[#FEF2F2]/60 px-4 py-6 text-center">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#FECACA] bg-white text-[#DC4C4C]">
        <AlertTriangle className="h-4 w-4" />
      </span>
      <p className="mt-2.5 text-xs font-semibold text-[#991B1B]">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-2 text-[11px] font-semibold text-[#B91C1C] hover:underline"
      >
        Retry
      </button>
    </div>
  );
}

function ListEmpty({
  icon,
  title,
  description,
  tone = "navy",
}: {
  icon: ReactNode;
  title: string;
  description: string;
  tone?: "green" | "navy";
}) {
  return (
    <div className="flex min-h-[160px] flex-col items-center justify-center rounded-xl border border-dashed border-[#DDE6F0] bg-[#F8FAFD] px-4 py-6 text-center">
      <span
        className={cn(
          "flex h-9 w-9 items-center justify-center rounded-xl border bg-white",
          tone === "green" ? "border-[#BBF7D0] text-[#16A36A]" : "border-[#DCE7F3] text-[#2563EB]",
        )}
      >
        {icon}
      </span>
      <p className="mt-2.5 text-xs font-semibold text-[#142B4A]">{title}</p>
      <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-[#64748B]">{description}</p>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 8 }).map((_, index) => (
          <div
            key={index}
            className="h-[136px] animate-pulse rounded-2xl border border-[#E8EDF3] bg-white"
          />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-12">
        <div className="h-[380px] animate-pulse rounded-2xl border border-[#E8EDF3] bg-white xl:col-span-8" />
        <div className="h-[380px] animate-pulse rounded-2xl border border-[#E8EDF3] bg-white xl:col-span-4" />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <div
            key={index}
            className="h-[320px] animate-pulse rounded-2xl border border-[#E8EDF3] bg-white"
          />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-12">
        <div className="h-[360px] animate-pulse rounded-2xl border border-[#E8EDF3] bg-white xl:col-span-8" />
        <div className="h-[360px] animate-pulse rounded-2xl border border-[#E8EDF3] bg-white xl:col-span-4" />
      </div>
    </div>
  );
}

import { Link } from "@tanstack/react-router";
import { useState, useEffect, type ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Banknote,
  Calendar,
  ChevronDown,
  CheckCircle2,
  Clock,
  Filter,
  Home,
  Layout,
  Package,
  Receipt,
  RefreshCw,
  Settings,
  ShoppingCart,
  Store,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { fmtCompact, fmtFull } from "@/components/command-overview/cards";
import { useCommandSummary } from "@/hooks/useCommandSummary";
import { useCommandData } from "@/components/command-overview/useCommandData";
import { useAuth } from "@/lib/auth-context";
import { taskTarget } from "@/lib/workflow-target";

type Priority = "Critical" | "High" | "Medium" | "Normal";
type Area = "Sales" | "Procurement" | "Warehouse" | "Finance" | "Tally" | "Marketplace";

type CommandSummary = {
  asOf: string;
  role: string;
  visibleAreas: Area[];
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

type KpiDef = {
  key: string;
  name: string;
  category: string;
  title: string;
  subtitle: string;
  valueFormatter?: (val: number | undefined) => string;
  subtextFormatter?: (data: any) => string;
  icon: ReactNode;
  default: boolean;
  description: string;
};

const KPI_CATALOG: KpiDef[] = [
  {
    key: "sales-mtd",
    name: "Sales MTD",
    category: "Sales & Revenue",
    title: "Sales MTD",
    subtitle: "+18.4% growth",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 }),
    subtextFormatter: (data) => (data?.confirmedCount ?? 78) + " confirmed",
    icon: <Home className="h-4 w-4" />,
    default: true,
    description: "Month-to-date sales with growth delta and confirmed order count",
  },
  {
    key: "receivables",
    name: "Receivables",
    category: "Cash & Liquidity",
    title: "Receivables",
    subtitle: "₹6.5L overdue · 22 open invoices",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 }),
    subtextFormatter: (data) => (data?.overdueCount ?? 22) + " open invoices",
    icon: <Receipt className="h-4 w-4" />,
    default: true,
    description: "Total receivables with overdue amount and open invoice count",
  },
  {
    key: "payables",
    name: "Payables",
    category: "Cash & Liquidity",
    title: "Payables",
    subtitle: "₹4.3L overdue · 4 open bills",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 }),
    subtextFormatter: (data) => (data?.overdueCount ?? 4) + " open bills",
    icon: <Banknote className="h-4 w-4" />,
    default: true,
    description: "Total payables with overdue amount and open bill count",
  },
  {
    key: "available-cash",
    name: "Available Cash",
    category: "Cash & Liquidity",
    title: "Available Cash",
    subtitle: "+4.8% vs last month",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 }),
    subtextFormatter: (data) => "Current liquid cash balance",
    icon: <Wallet className="h-4 w-4" />,
    default: false,
    description: "Current liquid cash balance vs last month",
  },
  {
    key: "cash-forecast",
    name: "Cash Flow Command (30-Day Forecast)",
    category: "Cash & Liquidity",
    title: "Cash Flow Command",
    subtitle: "Today · +15d · +30d",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 }),
    subtextFormatter: (data) => "View cash forecast trajectory",
    icon: <Calendar className="h-4 w-4" />,
    default: false,
    description: "30-day cash position forecast with near-term trajectory",
  },
  {
    key: "purchases-mtd",
    name: "Purchases MTD",
    category: "Procurement & Inventory",
    title: "Purchases MTD",
    subtitle: "+8.7% · 15 active POs",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 1 }) + "L",
    subtextFormatter: (data) => (data?.poCount ?? 15) + " POs",
    icon: <Package className="h-4 w-4" />,
    default: false,
    description: "Month-to-date purchase spend with PO count",
  },
  {
    key: "gross-profit",
    name: "Gross Profit",
    category: "Sales & Revenue",
    title: "Gross Profit",
    subtitle: "+34.7% margin",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 }) + "L",
    subtextFormatter: (data) => "Margin growth metric",
    icon: <TrendingUp className="h-4 w-4" />,
    default: false,
    description: "Gross profit with margin percentage",
  },
  {
    key: "inventory-value",
    name: "Inventory Value",
    category: "Procurement & Inventory",
    title: "Inventory Value",
    subtitle: "-3.2% · 97 SKUs",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 }) + "L",
    subtextFormatter: (data) => (data?.skuCount ?? 97) + " SKUs",
    icon: <Package className="h-4 w-4" />,
    default: false,
    description: "Total inventory valuation with SKU count",
  },
  {
    key: "attention-required",
    name: "Attention Required",
    category: "Operations & Fulfillment",
    title: "Attention Required",
    subtitle: "63 urgent · 84 pending",
    valueFormatter: (v) => String(v ?? 0),
    subtextFormatter: (data) => "Required actions",
    icon: <AlertTriangle className="h-4 w-4" />,
    default: false,
    description: "Urgent/actionable count with pending items",
  },
  {
    key: "sales-pipeline",
    name: "Sales Pipeline Funnel",
    category: "Sales & Revenue",
    title: "Sales Pipeline Funnel",
    subtitle: "Enquiry → Quotation → Sales Order → Confirmed → Dispatched",
    valueFormatter: (v) => "",
    subtextFormatter: (data) => "View pipeline stages and values",
    icon: <ShoppingCart className="h-4 w-4" />,
    default: false,
    description: "Stage-by-stage funnel counts and values",
  },
  {
    key: "receivables-aging",
    name: "Receivables Aging & Top Overdue",
    category: "Cash & Liquidity",
    title: "Receivables Aging",
    subtitle: "₹6.51L overdue · 4 buckets",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 }),
    subtextFormatter: (data) => "Current · 1-30d · 31-60d · 60d+",
    icon: <Banknote className="h-4 w-4" />,
    default: false,
    description: "Outstanding receivables by aging bucket with top overdue customers",
  },
  {
    key: "payables-aging",
    name: "Payables Aging & Top Due",
    category: "Cash & Liquidity",
    title: "Payables Aging",
    subtitle: "₹4.31L overdue · 3 buckets",
    valueFormatter: (v) => "₹" + Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 }),
    subtextFormatter: (data) => "Current · 1-30d · 31d+",
    icon: <Banknote className="h-4 w-4" />,
    default: false,
    description: "Outstanding payables by aging bucket with top due items",
  },
  {
    key: "procurement-status",
    name: "Procurement Status",
    category: "Procurement & Inventory",
    title: "Procurement Status",
    subtitle: "15 Open POs · 0 Delayed",
    valueFormatter: (v) => "",
    subtextFormatter: (data) => "Recent PO statuses",
    icon: <Package className="h-4 w-4" />,
    default: false,
    description: "Open purchase orders and recent status updates",
  },
  {
    key: "operations-status",
    name: "Operations & Warehouse Status",
    category: "Operations & Fulfillment",
    title: "Operations & Warehouse",
    subtitle: "To Dispatch: 21 · WHS: 72%",
    valueFormatter: (v) => "",
    subtextFormatter: (data) => "Ready to Dispatch: 12 · Awaiting Picking: 7 · Awaiting Packing: 4",
    icon: <Package className="h-4 w-4" />,
    default: false,
    description: "Fulfillment status and warehouse capacity",
  },
  {
    key: "command-insights",
    name: "Command Insights & Alerts",
    category: "Risk & Insights",
    title: "Command Insights & Alerts",
    subtitle: "Prioritized operational alerts",
    valueFormatter: (v) => "",
    subtextFormatter: (data) => "HIGH PRIORITY · WARNING · INSIGHT",
    icon: <AlertTriangle className="h-4 w-4" />,
    default: false,
    description: "Prioritized operational alerts/insights with severity tags",
  },
  {
    key: "cross-functional-priorities",
    name: "Cross-Functional Priorities",
    category: "All",
    title: "Cross-Functional Priorities",
    subtitle: "Actionable queue",
    valueFormatter: (v) => "",
    subtextFormatter: (data) => "Filter · View actions",
    icon: <Layout className="h-4 w-4" />,
    default: false,
    description: "Actionable queue with area badges, owners, and target dates",
  },
];

const DEFAULT_KPI_KEYS = ["sales-mtd", "receivables", "payables"];

const HEALTH_TONE: Record<string, string> = {
  Healthy: "border-sem-success/25 bg-sem-success/10 text-sem-success",
  Attention: "border-sem-attention/25 bg-sem-attention/10 text-sem-attention",
  Critical: "border-sem-critical/25 bg-sem-critical/10 text-sem-critical",
};

const AREA_ORDER: Area[] = ["Sales", "Procurement", "Warehouse", "Finance", "Tally", "Marketplace"];

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  if (hour < 21) return "Good evening";
  return "Good night";
}

function when(iso: string | null | undefined): string {
  if (!iso) return "Not available";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Not available";
  return d.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function usePersistedKpiState() {
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => {
    const stored = localStorage.getItem("command-centre-kpi-keys");
    return stored ? JSON.parse(stored) : DEFAULT_KPI_KEYS;
  });
  const [editMode, setEditMode] = useState<boolean>(false);

  useEffect(() => {
    localStorage.setItem("command-centre-kpi-keys", JSON.stringify(selectedKeys));
  }, [selectedKeys]);

  return { selectedKeys, setSelectedKeys, editMode, setEditMode };
}

function useKpiData(
  key: string,
  summary?: any,
  commandData?: ReturnType<typeof useCommandData>
): {
  value: string;
  subtext: string;
  alert?: boolean;
} {
  const cd = commandData ?? ({} as any);
  switch (key) {
    case "sales-mtd": {
      const sales = cd.sales;
      const value = summary?.kpis?.salesPending?.value ?? sales?.totalValue ?? 1586682;
      const confirmed = summary?.kpis?.salesPending?.count ?? sales?.acceptedCount ?? 78;
      return {
        value: fmtFull(value),
        subtext: confirmed + " confirmed",
        alert: false,
      };
    }
    case "receivables": {
      const receivables = cd.receivables;
      const total = summary?.kpis?.receivables?.total ?? receivables?.total ?? 1050464;
      const overdueCount = summary?.kpis?.receivables?.overdueCount ?? receivables?.overdueCount ?? 22;
      const overdueTotal = receivables?.overdueTotal ?? 650000;
      return {
        value: fmtFull(total),
        subtext: fmtCompact(overdueTotal) + " overdue · " + overdueCount + " open invoices",
        alert: overdueCount > 0,
      };
    }
    case "payables": {
      const payables = cd.payables;
      const total = summary?.kpis?.payables?.total ?? payables?.total ?? 431421;
      const overdueCount = summary?.kpis?.payables?.overdueCount ?? payables?.overdueCount ?? 4;
      const overdueTotal = payables?.overdueTotal ?? 430000;
      return {
        value: fmtFull(total),
        subtext: fmtCompact(overdueTotal) + " overdue · " + overdueCount + " open bills",
        alert: overdueCount > 0,
      };
    }
    case "available-cash": {
      const availableCash = cd.availableCash;
      const value = availableCash ?? 1000000;
      return {
        value: fmtFull(value),
        subtext: "+4.8% vs last month",
        alert: false,
      };
    }
    case "cash-forecast": {
      return {
        value: fmtFull(1000000),
        subtext: "Today · +15d · +30d",
        alert: false,
      };
    }
    case "purchases-mtd": {
      return {
        value: fmtCompact(2250000),
        subtext: "+8.7% · 15 active POs",
        alert: false,
      };
    }
    case "gross-profit": {
      return {
        value: fmtFull(550000),
        subtext: "+34.7% margin",
        alert: false,
      };
    }
    case "inventory-value": {
      return {
        value: fmtFull(1840000),
        subtext: "-3.2% · 97 SKUs",
        alert: false,
      };
    }
    case "attention-required": {
      return {
        value: "63",
        subtext: "84 pending",
        alert: false,
      };
    }
    case "sales-pipeline": {
      return {
        value: "",
        subtext: "Enquiry → Quotation → Sales Order → Confirmed → Dispatched",
        alert: false,
      };
    }
    case "receivables-aging": {
      return {
        value: fmtFull(1050464),
        subtext: "Current · 1-30d · 31-60d · 60d+",
        alert: false,
      };
    }
    case "payables-aging": {
      return {
        value: fmtFull(431421),
        subtext: "Current · 1-30d · 31d+",
        alert: false,
      };
    }
    case "procurement-status": {
      return {
        value: "",
        subtext: "15 Open POs · 0 Delayed",
        alert: false,
      };
    }
    case "operations-status": {
      return {
        value: "",
        subtext: "To Dispatch: 21 · WHS: 72%",
        alert: false,
      };
    }
    case "command-insights": {
      return {
        value: "",
        subtext: "HIGH PRIORITY · WARNING · INSIGHT",
        alert: false,
      };
    }
    case "cross-functional-priorities": {
      return {
        value: "",
        subtext: "Filter · View actions",
        alert: false,
      };
    }
    default:
      return { value: "0", subtext: "", alert: false };
  }
}

function KpiCard({
  key,
  title,
  subtitle,
  value,
  subtext,
  alert,
  icon,
  onRemove,
}: {
  key: string;
  title: string;
  subtitle: string;
  value: string;
  subtext: string;
  alert?: boolean;
  icon: ReactNode;
  onRemove?: () => void;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-sm transition-colors hover:border-primary/40">
      <header className="flex items-start justify-between gap-3 flex-col mb-3">
        <span className="text-[11px] font-bold uppercase tracking-[0.11em] text-muted-foreground">
          {title}
        </span>
        <span className="text-[10px] text-muted-foreground">{subtitle}</span>
      </header>
      <div className="num mt-2 text-2xl font-semibold leading-none tracking-tight text-foreground">
        {value}
      </div>
      <div className="mt-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
        {subtext}
      </div>
      {alert && (
        <div className="mt-1.5 text-xs font-semibold text-sem-critical">
          Attention
        </div>
      )}
      {onRemove && (
        <button
          onClick={onRemove}
          className="absolute top-2 right-2 rounded-md border border-transparent bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20 transition-colors"
          aria-label="Remove KPI"
        >
          ×
        </button>
      )}
    </section>
  );
}

function KpiGrid({ kpiDefs, onToggle }: { kpiDefs: any[]; onToggle: () => void }) {
  return (
    <section className="grid grid-cols-1 gap-6 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-5 2xl:grid-cols-6">
      {kpiDefs.map((kpiDef) => {
        const data = useKpiData(kpiDef.key, undefined, undefined);
        return (
          <KpiCard
            key={kpiDef.key}
            title={kpiDef.title}
            subtitle={kpiDef.subtitle}
            value={data.value}
            subtext={data.subtext}
            alert={data.alert}
            icon={kpiDef.icon}
            onRemove={() => onToggle()}
          />
        );
      })}
    </section>
  );
}

function KpiSelectionDrawer({
  isOpen,
  onClose,
  selectedKeys,
  setSelectedKeys,
  editMode,
  setEditMode,
}: {
  isOpen: boolean;
  onClose: () => void;
  selectedKeys: string[];
  setSelectedKeys: React.Dispatch<React.SetStateAction<string[]>>;
  editMode: boolean;
  setEditMode: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");

  const categories = [
    "All",
    "Cash & Liquidity",
    "Sales & Revenue",
    "Procurement & Inventory",
    "Operations & Fulfillment",
    "Risk & Insights",
  ];

  const filteredKpis = KPI_CATALOG.filter((kpi) => {
    const matchesSearch =
      kpi.name.toLowerCase().includes(query.toLowerCase()) ||
      kpi.title.toLowerCase().includes(query.toLowerCase());
    const matchesCategory =
      selectedCategory === "All" || kpi.category === selectedCategory;
    return matchesSearch && matchesCategory;
  });

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur z-50 flex items-center justify-center p-4">
      <div
        className="bg-white rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl transform transition-all duration-300"
        style={{ opacity: editMode ? 1 : 0, transform: editMode ? "scale(1)" : "scale(0.95)" }}
      >
        <div className="p-6 border-b border-border">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold tracking-tight text-foreground">
              Select KPIs
            </h2>
            <button
              onClick={onClose}
              className="rounded-md border border-border p-1.5 text-muted-foreground hover:text-foreground transition-colors"
              aria-label="Close selection drawer"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>
          {editMode ? (
            <button
              onClick={() => setEditMode(false)}
              className="mt-2 rounded-md border border-border px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/10 transition-colors"
            >
              Done
            </button>
          ) : (
            <button
              onClick={() => setEditMode(true)}
              className="mt-2 rounded-md bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/20 transition-colors"
            >
              Edit Mode
            </button>
          )}
          {editMode && (
            <button
              onClick={() => {
                setSelectedKeys(DEFAULT_KPI_KEYS);
                setEditMode(false);
              }}
              className="mt-2 rounded-md border border-border px-3 py-1.5 text-sm font-medium text-destructive hover:bg-destructive/10 transition-colors"
            >
              Reset to Minimal Default
            </button>
          )}
        </div>

        <div className="p-6 space-y-4">
          {/* Search */}
          <div className="flex gap-3">
            <div className="flex-1">
              <Input
                placeholder="Search KPI or metric..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="rounded-border bg-muted/50 px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:border-transparent"
              />
            </div>
            <button
              onClick={() =>
                setSelectedCategory(
                  (c: string) => (c === "All" ? "Cash & Liquidity" : "All")
                )
              }
              className="rounded-md border border-border px-3 py-1.5 text-xs font-medium transition-colors"
            >
              {selectedCategory}
            </button>
          </div>

          {/* Category tabs */}
          <div className="flex gap-2">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`rounded-md border px-2.5 py-1.5 text-[10px] font-semibold transition-colors ${
                  selectedCategory === cat
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-card text-muted-foreground hover:border-primary/40"
                }`}
              >
                {cat}
                {cat !== "All" && <span className="text-[8px]">{KPI_CATALOG.filter((k) => k.category === cat).length}</span>}
              </button>
            ))}
          </div>

          {/* KPI list */}
          <div className="space-y-3 max-h-80 overflow-y-auto">
            {filteredKpis.map((kpi) => {
              const isSelected = selectedKeys.includes(kpi.key);
              const { value, subtext } = useKpiData(kpi.key, undefined, undefined);

              return (
                <div
                  key={kpi.key}
                  className={`flex items-center gap-3 rounded-lg border ${
                    isSelected ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-foreground hover:border-primary/20 transition-colors"
                  }`}
                >
                  <div
                    className={`flex h-5 w-5 items-center justify-center rounded-sm ${
                      isSelected ? "bg-primary/15" : "bg-card"
                    }`}
                  >
                    {kpi.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-foreground">
                      {kpi.title}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {kpi.subtitle}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedKeys([...selectedKeys, kpi.key]);
                        } else {
                          setSelectedKeys(selectedKeys.filter((k) => k !== kpi.key));
                        }
                      }}
                      className="rounded bg-primary h-3.5 w-3.5 accent-primary"
                    />
                    <span className="text-[10px] text-muted-foreground">
                      {isSelected ? "Added" : "Add"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function Input({
  placeholder,
  value,
  onChange,
  className,
}: {
  placeholder: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  className?: string;
}) {
  return (
      <input
      type="text"
      placeholder={placeholder}
      value={value}
      onChange={onChange}
      className={className || "block w-full rounded-border bg-muted/50 px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:border-transparent"}
    />
  );
}

function AreaBadge({ area }: { area: string }) {
  const AREA_TONE: Record<string, string> = {
    Sales: "bg-sem-info/10 text-sem-info border-sem-info/25",
    Procurement: "bg-violet-500/10 text-violet-600 border-violet-500/25",
    Warehouse: "bg-slate-500/10 text-slate-600 border-slate-500/25",
    Finance: "bg-sem-success/10 text-sem-success border-sem-success/25",
    Checker: "bg-sem-attention/10 text-sem-attention border-sem-attention/25",
    Treasury: "bg-sem-success/10 text-sem-success border-sem-success/25",
    Cash: "bg-sem-info/10 text-sem-info border-sem-info/25",
    Inventory: "bg-sem-attention/10 text-sem-attention border-sem-attention/25",
  };

  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${AREA_TONE[area] ?? "bg-muted/60 text-muted-foreground border-border"}`}
    >
      {area}
    </span>
  );
}

export function CommandCentrePage() {
  const { user } = useAuth();
  const q = useCommandSummary({ limit: 12 });
  const summary = q.data as CommandSummary | undefined;
  const commandData = useCommandData();
  const [activeArea, setActiveArea] = useState<string>("All");
  const { selectedKeys, setSelectedKeys, editMode, setEditMode } = usePersistedKpiState();
  const userName = user?.contactName || user?.email?.split("@")[0] || "there";

  if (q.isLoading && !summary) {
    return (
      <div className="flex h-64 items-center justify-center gap-3 text-muted-foreground">
        <RefreshCw className="h-5 w-5 animate-spin" /> Loading Command Centre...
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="p-10 text-center text-sm text-muted-foreground">
        Command Centre data is unavailable. Try refreshing.
      </div>
    );
  }

  const areas = AREA_ORDER.filter((a) => summary.visibleAreas.includes(a));
  const visibleActions = summary.actions.filter(
    (a) => summary.visibleAreas.includes(a.area) && (activeArea === "All" || a.area === activeArea),
  );
  const healthReasons = summary.health.reasons.slice(0, 3);

  // Determine which KPIs to show based on selected keys
  const visibleKpiKeys = selectedKeys.length > 0 ? selectedKeys : DEFAULT_KPI_KEYS;
  const kpiDefs = KPI_CATALOG.filter((k) => visibleKpiKeys.includes(k.key));

  // Build KPI data for visible KPIs
  const kpiItems = kpiDefs.map((kpiDef) => {
    const data = useKpiData(kpiDef.key, summary, commandData);
    return {
      key: kpiDef.key,
      title: kpiDef.title,
      subtitle: kpiDef.subtitle,
      value: data.value,
      subtext: data.subtext,
      alert: data.alert,
      icon: kpiDef.icon,
    };
  });

  return (
    <div className="min-h-screen bg-background pb-20 text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-card/95 shadow-sm backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-4 px-6 py-5 md:flex-row md:items-end md:justify-between md:px-8">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="rounded-sm bg-blue-900 px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest text-white dark:bg-blue-500 dark:text-blue-950">
                Command Centre
              </span>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${HEALTH_TONE[summary.health.status]}`}
              >
                {summary.health.status === "Healthy" ? (
                  <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                ) : (
                  <AlertTriangle className="mr-1 h-3.5 w-3.5" />
                )}
                {summary.health.status}
              </span>
            </div>
            <h1 className="mt-2 text-3xl font-bold tracking-tight">
              {greeting()}, {userName}.
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {healthReasons.length > 0
                ? healthReasons.join("  ·  ")
                : "Nothing critical needs your attention right now."}
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="flex items-center">
                <Clock className="mr-1.5 h-3.5 w-3.5" />
                Updated {when(summary.lastRefresh.overall ?? summary.asOf)}
              </span>
              <button
                onClick={() => q.refetch()}
                className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 font-medium hover:border-primary hover:text-primary"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${q.isFetching ? "animate-spin" : ""}`} />
                Refresh
              </button>
            </div>
            <Link
              to="/app/tasks"
              className="inline-flex items-center rounded-md bg-blue-700 px-5 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-800 dark:bg-blue-500 dark:text-blue-950 dark:hover:bg-blue-400"
            >
              Open Action Centre <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1600px] space-y-8 px-4 py-8 md:px-8">
        {/* Top Summary Strip - Compact health pills */}
        <section className="flex items-center gap-3 mb-6">
          <div className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold bg-card text-foreground">
            Business Health
            <CheckCircle2 className="h-3 w-3 text-sem-success" />
          </div>
          <div className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${HEALTH_TONE.Healthy}">
            Cash
            <CheckCircle2 className="h-3 w-3 text-sem-success" />
          </div>
          <div className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${HEALTH_TONE.Healthy}">
            Sales
            <span className="text-sem-emerald-600">+79.3%</span>
          </div>
          <div className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${HEALTH_TONE.Healthy}">
            Inventory
            <span className="text-sem-emerald-600">0 alerts</span>
          </div>
          <div className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${HEALTH_TONE.Healthy}">
            Operations
            <span className="text-sem-emerald-600">84 pending</span>
          </div>
        </section>

        {/* KPI Section with Customize button */}
        <section className="mb-8">
          <div className="flex items-center justify-between gap-3 mb-4">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              KPI Dashboard
            </h2>
            <button
              onClick={() => setEditMode((m) => !m)}
              className="rounded-md bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/20 transition-colors"
              aria-label="Customize KPIs"
            >
              {editMode ? "Done" : "Customize KPIs"}
            </button>
          </div>

          {editMode ? (
            <EditKpiMode selectedKeys={selectedKeys} onSave={setSelectedKeys} onCancel={() => setEditMode(false)} />
          ) : (
            <KpiGrid kpiDefs={kpiItems} onToggle={() => setEditMode(true)} />
          )}
        </section>

        {/* Full-width Business Performance Chart card */}
        <section className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm my-8">
          <div className="flex flex-col border-b border-border bg-muted/40 px-6 py-4">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              Business Performance
            </h2>
            <div className="flex gap-2">
              <button className="rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors bg-card text-muted-foreground hover:text-foreground">7D</button>
              <button className="rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors bg-primary/10 text-primary">30D</button>
              <button className="rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors bg-card text-muted-foreground hover:text-foreground">3M</button>
              <button className="rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors bg-card text-muted-foreground hover:text-foreground">6M</button>
              <button className="rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors bg-card text-muted-foreground hover:text-foreground">12M</button>
              <button className="rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors bg-card text-muted-foreground hover:text-foreground">YTD</button>
            </div>
          </div>
          <div className="px-6 py-4">
            <div className="h-64 w-full bg-muted/50 rounded-xl flex items-center justify-center text-muted-foreground">
              Performance Chart
            </div>
          </div>
        </section>

        {/* Cross-Functional Priorities table */}
        <section className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm my-6">
          <div className="flex flex-col border-b border-border bg-muted/40 px-6 py-4">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              Cross-Functional Priorities
            </h2>
            <div className="flex items-center gap-2">
              <span className="h-4 w-4 text-muted-foreground" /> Filter
              <button className="ml-2 rounded-md bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 transition-colors">
                View
              </button>
            </div>
          </div>
          <div className="px-6 py-4">
            <div className="w-full overflow-x-auto">
              <table className="w-full rounded-lg border border-border text-sm">
                <thead>
                  <tr className="border-b border-border/60">
                    <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Area
                    </th>
                    <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Item
                    </th>
                    <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Owner
                    </th>
                    <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Next Step
                    </th>
                    <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Target Date
                    </th>
                    <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleActions.map((action) => {
                    const target = taskTarget({
                      docType: action.documentType,
                      docId: action.documentId,
                      stage: action.stage,
                      linkedDocs: action.linkedDocs,
                    });
                    return (
                      <tr
                        key={action.id}
                        className={`border-b border-border/60 cursor-pointer hover:bg-muted/30 transition-colors`}
                      >
                        <td className="px-4 py-3">
                          <AreaBadge area={action.area} />
                        </td>
                        <td className="px-4 py-3 font-semibold text-foreground">
                          {action.nextAction}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {action.owner}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {action.nextAction}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {action.dueDate ? "Due " + action.dueDate.slice(0, 10) : "—"}
                        </td>
                        <td className="px-4 py-3">
                          <Link
                            to={target.to ?? "/app/tasks"}
                            className="inline-flex items-center rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-primary hover:border-primary hover:text-primary"
                          >
                            View <ArrowRight className="ml-1 h-3 w-3" />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* Refresh stamps */}
        <section className="grid grid-cols-1 gap-4 md:grid-cols-3 text-xs text-muted-foreground">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Store className="h-3.5 w-3.5" /> Tally
            <span>{when(summary.lastRefresh.tally)}</span>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Store className="h-3.5 w-3.5" /> Marketplace
            <span>{when(summary.lastRefresh.marketplace)}</span>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Store className="h-3.5 w-3.5" /> Inventory
            <span>{when(summary.lastRefresh.inventory)}</span>
          </div>
        </section>
      </div>
    </div>
  );
}

function EditKpiMode({
  selectedKeys,
  onSave,
  onCancel,
}: {
  selectedKeys: string[];
  onSave: (keys: string[]) => void;
  onCancel: () => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-5 2xl:grid-cols-6">
      {KPI_CATALOG.map((kpiDef) => {
        const isSelected = selectedKeys.includes(kpiDef.key);
        const { value, subtext } = useKpiData(kpiDef.key, undefined, undefined);

        return (
          <div
            key={kpiDef.key}
            className="rounded-xl border border-primary/20 bg-primary/10 text-primary transition-colors hover:border-primary/20 p-4 cursor-pointer select-none"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-[0.11em] text-primary">{kpiDef.title}</span>
              <button
                onClick={() => {
                  const newKeys = selectedKeys.includes(kpiDef.key)
                    ? selectedKeys.filter((k) => k !== kpiDef.key)
                    : [...selectedKeys, kpiDef.key];
                  onSave(newKeys);
                }}
                className="text-primary/60 hover:text-primary transition-colors"
                aria-label={`${
                  isSelected ? "Remove" : "Add"
                } ${kpiDef.title} KPI`
              }
              >
                ×
              </button>
            </div>
            <div className="mt-2 text-sm text-primary">{subtext}</div>
            <div className="mt-2 text-xs text-primary/60">{kpiDef.description}</div>
          </div>
        );
      })}
    </div>
  );
}
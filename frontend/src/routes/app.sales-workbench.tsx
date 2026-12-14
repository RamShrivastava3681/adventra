import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useEffect, useMemo, useState } from "react";
import {
  Search,
  Eye,
  Edit,
  Trash,
  Plus,
  Calendar,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
  ExternalLink,
  CheckCircle2,
  TrendingUp,
} from "lucide-react";
import api from "@/lib/api-client";
import { PageHeader, Card, EmptyState, StatusPill, fmtMoney, fmtDate } from "@/components/ledger-ui";
import { TableSkeleton, StatSkeleton } from "@/components/skeletons";
import { KpiCard } from "@/components/ui/kpi-card";
import { AgeRow } from "@/components/command-overview/cards";
import { useAuth } from "@/lib/auth-context";
import { useToast } from "@/components/ui/use-toast";

export const Route = createFileRoute("/app/sales-workbench")({
  component: SalesWorkbenchPage,
});

/* ────────────────────────────────────────────────────────────────────────────
 * Luxury Executive Sales Dashboard — Customers view.
 * Calm, high-craft interface with generous whitespace, crisp 1px borders,
 * subtle elevated surfaces, restrained colour accents.
 * tabular-nums on every ₹ figure, count, GSTIN, PAN, phone, pagination number.
 * Deep slate/ink typography, soft alabaster/ivory surfaces,
 * jewel-toned accents (sapphire, emerald, amber, muted crimson) strictly
 * for key signals, active states, critical alerts.
 * ──────────────────────────────────────────────────────────────────────── */

type Customer = {
  id: string;
  name: string;
  salesman: string;
  salesmanEmail?: string;
  industry?: string;
  gstin?: string;
  pan?: string;
  phone?: string;
  exposure: number;
  terms: string;
  status: "active" | "at-risk" | "inactive";
  created_at: string;
  total_orders: number;
  total_value: number;
};

/* ── Luxury colour tones (accent-only) ── */
const TONE_CLASSES = {
  sapphire: "border-sapphire/30 bg-sapphire-soft/70 text-sapphire",
  emerald: "border-emerald/30 bg-emerald-soft/70 text-emerald",
  amber: "border-amber/30 bg-amber-soft/70 text-amber",
  crimson: "border-crimson/30 bg-crimson-soft/70 text-crimson",
  neutral: "border-border bg-card text-foreground",
};

const TONE_LABEL: Record<string, string> = {
  sapphire: "Sapphire",
  emerald: "Emerald",
  amber: "Amber",
  crimson: "Crimson",
  neutral: "Neutral",
};

/* ── Luxury horizontal sub-nav tabs ── */
type NavTabProps = {
  label: string;
  active: boolean;
  onClick: () => void;
};

function NavTab({ label, active, onClick }: NavTabProps) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`
        whitespace-nowrap border-b-2 px-3.5 py-2.5 text-[13px] font-medium transition-colors
        ${active ? "border-sapphire text-sapphire" : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"}
      `}
    >
      {label}
    </button>
  );
}

/* ── Luxury KPI card ── */
function LuxuryKpi({
  label,
  value,
  sub,
  tone = "neutral",
}: {
  label: string;
  value: number | string;
  sub?: string;
  tone?: "sapphire" | "emerald" | "amber" | "crimson" | "neutral";
}) {
  const cls = TONE_CLASSES[tone];
  return (
    <Card
      className={`p-6 rounded-xl border border-border/30 bg-card shadow-sm transition-colors hover:border-border/50`}
    >
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </p>
      <div className="mt-3">
        <span className="num text-3xl font-semibold tracking-tight text-foreground">
          {value}
        </span>
        {sub && <p className="mt-1 text-xs text-muted-foreground">{sub}</p>}
      </div>
    </Card>
  );
}

/* ── Customer Activity Graph ── */
function CustomerActivityGraph() {
  const [timeframe, setTimeframe] = useState<"7D" | "30D" | "3M" | "6M" | "12M">("30D");

  const activityQ = useQuery({
    queryKey: ["customer-activity", timeframe],
    queryFn: () => api.reports.customerActivity({ timeframe }),
    refetchInterval: 60_000,
  });

  if (activityQ.isLoading) {
    return (
      <Card className="p-8 text-center">
        <StatSkeleton rows={4} cols={4} />
        <p className="mt-4 text-muted-foreground">Loading customer activity…</p>
      </Card>
    );
  }

  const data = (activityQ.data?.data ?? []) as Array<{
    month: string;
    orders: number;
    invoices: number;
    payments: number;
    activeAccounts: number;
  }>;

  const labels = data.map((r) => r.month);
  const orderValues = data.map((r) => r.orders);
  const invoiceValues = data.map((r) => r.invoices);
  const paymentValues = data.map((r) => r.payments);
  const activeValues = data.map((r) => r.activeAccounts);

  return (
    <Card className="p-8">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-4">
        Customer Activity & Engagement Trend
      </p>
      <div className="flex flex-col sm:flex-row gap-2 mb-4">
        <button
          onClick={() => setTimeframe("7D")}
          className={`rounded-md px-3 py-1.5 text-[10px] font-medium transition-colors ${
            timeframe === "7D" ? "bg-sapphire/10 text-sapphire border-sapphire/30" : "border-border text-muted-foreground hover:border-primary"}
          `}
        >
          7D
        </button>
        <button
          onClick={() => setTimeframe("30D")}
          className={`rounded-md px-3 py-1.5 text-[10px] font-medium transition-colors ${
            timeframe === "30D" ? "bg-sapphire/10 text-sapphire border-sapphire/30" : "border-border text-muted-foreground hover:border-primary"}
          `}
        >
          30D
        </button>
        <button
          onClick={() => setTimeframe("3M")}
          className={`rounded-md px-3 py-1.5 text-[10px] font-medium transition-colors ${
            timeframe === "3M" ? "bg-sapphire/10 text-sapphire border-sapphire/30" : "border-border text-muted-foreground hover:border-primary"}
          `}
        >
          3M
        </button>
        <button
          onClick={() => setTimeframe("6M")}
          className={`rounded-md px-3 py-1.5 text-[10px] font-medium transition-colors ${
            timeframe === "6M" ? "bg-sapphire/10 text-sapphire border-sapphire/30" : "border-border text-muted-foreground hover:border-primary"}
          `}
        >
          6M
        </button>
        <button
          onClick={() => setTimeframe("12M")}
          className={`rounded-md px-3 py-1.5 text-[10px] font-medium transition-colors ${
            timeframe === "12M" ? "bg-sapphire/10 text-sapphire border-sapphire/30" : "border-border text-muted-foreground hover:border-primary"}
          `}
        >
          12M
        </button>
      </div>
      <svg
        style={{
          position: "relative",
          width: "100%",
          height: "300",
        }}
      >
        {/* Area chart baseline */}
        <path
          d={orderValues
            .map((_v, i) => `L${i * 4},${150 - (orderValues[i] / 100) * 110}`)
            .join("S")}
          fill="none"
          stroke="sapphire"
          strokeWidth="2"
        />
        {/* Orders area fill */}
        <path
          d={orderValues
            .map((_v, i) => `L${i * 4},${150}`)
            .concat(
              orderValues.map((_v, i) => `L${i * 4 + 2},${150 - (orderValues[i] / 100) * 110}`).reverse().concat(`L${orderValues.length * 4},${150}`),
            )
            .join("S")
        }
          fill="sapphire"
          opacity={0.15}
        />
        {/* Invoices area */}
        {invoiceValues.map((_v, i) => (
          <circle
            key={i}
            cx={i * 4 + 2}
            cy={150 - (invoiceValues[i] / 100) * 110}
            r={3}
            fill="emerald"
          />
        ))}
        {/* Payments area */}
        {paymentValues.map((_v, i) => (
          <circle
            key={i}
            cx={i * 4 + 2}
            cy={150 - (paymentValues[i] / 100) * 110}
            r={3}
            fill="amber"
          />
        ))}
        {/* Active accounts */}
        {activeValues.map((_v, i) => (
          <circle
            key={i}
            cx={i * 4 + 2}
            cy={150 - (activeValues[i] / 100) * 110}
            r={3}
            fill="crimson"
          />
        ))}
        {/* Y-axis */}
        <g style={{ fontSize: "9px", fill: "text-muted-foreground" }}>
          {["0", "25", "50", "75", "100"].map((lab, i) => (
            <text key={i} x={0} y={(25 - i * 15) + 20} textAnchor="end">
              {lab}
            </text>
          ))}
        </g>
        {/* X-axis */}
        {labels.map((lab, i) => (
          <g key={i}>
            <text
              x={i * 4 + 2}
              y={165}
              textAnchor="middle"
              fontSize="8"
              fill="text-muted-foreground"
            >
              {lab}
            </text>
          </g>
        ))}
        {/* Tooltip container */}
        <div
          style={{
            position: "absolute",
            pointerEvents: "none",
            fontSize: "9px",
            background: "bg-card",
            border: "1px solid border-border",
            borderRadius: "4px",
            padding: "4px 6px",
            color: "text-foreground",
            minWidth: "80px",
          }}
        >
          <div>Orders: {fmtMoney(Math.max(...orderValues))}</div>
          <div>Invoices: {fmtMoney(Math.max(...invoiceValues))}</div>
          <div>Payments: {fmtMoney(Math.max(...paymentValues))}</div>
          <div>Active: {Math.max(...activeValues)} accounts</div>
        </div>
      </svg>
      <div className="mt-3 flex justify-between text-[9px] text-muted-foreground">
        <span>Orders</span>
        <span>Invoices</span>
        <span>Payments</span>
        <span>Active</span>
      </div>
    </Card>
  );
}

/* ── Exposure & Payment Terms Distribution ── */
function ExposureDistribution() {
  const distributionQ = useQuery({
    queryKey: ["customer-exposure-distribution"],
    queryFn: () => api.reports.exposureDistribution(),
    refetchInterval: 60_000,
  });

  if (distributionQ.isLoading) {
    return (
      <Card className="p-8 text-center">
        <StatSkeleton rows={3} cols={3} />
        <p className="mt-4 text-muted-foreground">Loading exposure distribution…</p>
      </Card>
    );
  }

  const distribution = (distributionQ.data?.data ?? []) as Array<{
    label: string;
    exposure: number;
    percentage: number;
    color: string;
    type: "payment_term" | "industry";
  }>;

  return (
    <Card className="p-8">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-4">
        Customer Exposure & Payment Terms Distribution
      </p>
      <div className="grid grid-cols-2 gap-4">
        {/* Donut-like bar chart for exposure */}
        <div>
          <p className="text-[10px] font-medium text-muted-foreground">By Payment Term</p>
          <div className="h-64 relative">
            <svg style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%" }}>
              {distribution
                .filter((d) => d.type === "payment_term")
                .map((d, i) => (
                  <rect
                    key={i}
                    x={0}
                    y={(i * 64) / (distribution.filter((x) => x.type === "payment_term").length - 1) * 40}
                    width={20}
                    height={20}
                    fill={d.color}
                    opacity={0.6}
                  />
                  <text
                    x={30}
                    y={(i * 64) / Math.max(1, distribution.filter((x) => x.type === "payment_term").length - 1) * 40 + 10}
                    fontSize="8"
                    fill="text-foreground"
                  >
                    {d.label}: {fmtMoney(d.exposure)}
                  </text>
                ))}
            </svg>
          </div>
        </div>
        {/* Bar chart for industry */}
        <div>
          <p className="text-[10px] font-medium text-muted-foreground">By Industry</p>
          <div className="h-64 relative">
            <svg style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%" }}>
              {distribution
                .filter((d) => d.type === "industry")
                .map((d, i) => (
                  <rect
                    key={i}
                    x={(i * 50) % 400}
                    y={(i * 30) % 300}
                    width={40}
                    height={20}
                    fill={d.color}
                    opacity={0.6}
                  />
                  <text
                    x={(i * 50) % 400 + 50}
                    y={(i * 30) % 300 + 15}
                    fontSize="7"
                    fill="text-foreground"
                  >
                    {d.label}
                  </text>
                ))
            </svg>
          </div>
        </div>
      </div>
    </Card>
  );
}

/* ── Customer Toolbar ── */
function CustomerToolbar({
  search,
  setSearch,
  filters,
  setFilters,
  onAddCustomer,
}: {
  search: string;
  setSearch: (s: string) => void;
  filters: {
    industry?: string;
    terms?: string;
    exposureStatus?: "all" | "high" | "medium" | "low";
  };
  setFilters: (f: {
    industry?: string;
    terms?: string;
    exposureStatus?: "all" | "high" | "medium" | "low";
  }) => void;
  onAddCustomer: () => void;
}) {
  return (
    <div className="flex flex-col sm:flex-row gap-3 mb-6">
      {/* Search */}
      <div className="relative flex-1">
        <Search
          className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by customer name, salesman, GSTIN, PAN, email, or terms…"
          className="w-full pl-12 pr-3 py-3 rounded-md border border-border bg-background text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch("")}
            className="absolute right-3 top-1/2 -translate-y-1/2 px-2 py-1.5 text-[10px] text-muted-foreground cursor-pointer"
          >
            ×
          </button>
        )}
      </div>

      {/* Lightweight filters */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setFilters({ ...filters, industry: undefined }) }
          className={`
            rounded-md px-2.5 py-1 text-[10px] font-medium transition-colors
            ${filters.industry === undefined ? "bg-primary/10 text-primary border border-primary/30" : "border border-transparent text-muted-foreground hover:bg-muted"}
          `}
        >
          All Industries
        </button>
        <button
          type="button"
          onClick={() => setFilters({ ...filters, terms: undefined }) }
          className={`
            rounded-md px-2.5 py-1 text-[10px] font-medium transition-colors
            ${filters.terms === undefined ? "bg-primary/10 text-primary border border-primary/30" : "border border-transparent text-muted-foreground hover:bg-muted"}
          `}
        >
          All Terms
        </button>
        <button
          type="button"
          onClick={() => setFilters({ ...filters, exposureStatus: "all" }) }
          className={`
            rounded-md px-2.5 py-1 text-[10px] font-medium transition-colors
            ${filters.exposureStatus === "all" ? "bg-primary/10 text-primary border border-primary/30" : "border border-transparent text-muted-foreground hover:bg-muted"}
          `}
        >
          All Exposure
        </button>
      </div>

      {/* Add Customer CTA */}
      <button
        onClick={onAddCustomer}
        className="rounded-md border border-sapphire/20 bg-sapphire-soft/50 px-4 py-2.5 text-xs font-medium text-sapphire hover:bg-sapphire/10 transition-colors"
      >
        <Plus className="h-3.5 w-3.5 me-1" /> Add Customer
      </button>
    </div>
  );
}

/* ── Customer Table Row ── */
function CustomerRow({
  customer,
  onView,
  onEdit,
  onDelete,
}: {
  customer: Customer;
  onView: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const handleDelete = async () => {
    const confirmed = window.confirm(
      "Are you sure you want to remove this customer?",
    );
    if (!confirmed) return;
    onDelete();
  };

  return (
    <tr
      className="rounded-xl p-6 border-b border-border/30 hover:bg-muted/20 transition-colors"
    >
      <td className="font-medium text-foreground">
        {customer.name}
      </td>
      <td className="text-[11px] text-muted-foreground">
        {customer.salesman}{" · "}{customer.salesmanEmail ?? ""}
      </td>
      <td className="text-[10px] uppercase tracking-wider text-muted-foreground">
        {customer.industry ?? "—"}
      </td>
      <td className="text-[10px] font-medium">
        {customer.pan ?? "—"}
      </td>
      <td className="text-[10px] font-medium">
        {customer.gstin ?? "—"}
      </td>
      <td className="num text-[12px] font-medium text-foreground">
        {fmtMoney(customer.exposure)}
      </td>
      <td className="text-[10px] text-muted-foreground">
        {customer.terms}
      </td>
      <td className="text-right whitespace-nowrap">
        <div className="inline-flex items-center gap-1.5">
          <button
            onClick={onView}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-sapphire/20 bg-sapphire-soft/50 px-1.5 text-[10px] font-medium text-sapphire hover:bg-sapphire/10 transition-colors"
            title="View customer details"
          >
            <Eye className="h-3 w-3" />
          </button>
          <button
            onClick={onEdit}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-emerald/20 bg-emerald-soft/50 px-1.5 text-[10px] font-medium text-emerald hover:bg-emerald/10 transition-colors"
            title="Edit customer"
          >
            <Edit className="h-3 w-3" />
          </button>
          <button
            onClick={handleDelete}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-crimson/20 bg-crimson-soft/50 px-1.5 text-[10px] font-medium text-crimson hover:bg-crimson/10 transition-colors"
            title="Delete customer"
          >
            <Trash className="h-3 w-3" />
          </button>
        </div>
      </td>
    </tr>
  );
}

/* ── Main Sales Workbench Page ── */
function SalesWorkbenchPage() {
  const navigate = useNavigate();
  const { isSalesRep, isOperations, isAdmin } = useAuth();
  const { toast } = useToast();

  const [section, setSection] = useState<
    | "workbench"
    | "customers"
    | "sales-orders"
    | "proformas"
    | "invoices"
    | "ageing"
    | "notes"
    | "tasks"
  >("workbench");

  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState({
    industry: undefined,
    terms: undefined,
    exposureStatus: "all",
  });

  /* ── Customers data ── */
  const customersQ = useQuery({
    queryKey: ["customers", search, filters],
    queryFn: () => api.customers.list({ search, filters }),
    refetchInterval: 60_000,
  });

  const customers: Customer[] = customersQ.data?.data ?? [];
  const totalCustomers = customersQ.data?.total ?? customers.length;

  /* ── Pagination state ── */
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(6);
  const totalPages = Math.max(1, Math.ceil(totalCustomers / pageSize));

  /* ── Paginated customers ── */
  const start = (page - 1) * pageSize;
  const end = start + pageSize;
  const paginatedCustomers = customers.slice(start, end);

  /* ── Toolbar ── */
  const onAddCustomer = () => {
    toast({
      title: "Create Customer",
      description: "Customer creation modal opened",
      variant: "default",
    });
    // Navigate or open modal - simplified
    navigate({ to: "/app/customers/new" });
  };

  /* ── Section renderers ── */
  const sectionRenderers = {
    workbench: (
      // ... workbench section from previous version
      <div>Workbench content</div>
    ),
    customers: (
      <div className="mx-auto w-full max-w-[1440px] px-4 py-8 md:px-8 md:py-10">
        <PageHeader
          eyebrow="Sales"
          title="Customers"
          icon={<User className="h-5 w-5" />}
          description="Customer portfolio and account insights"
        />
        <CustomerToolbar
          search={search}
          setSearch={setSearch}
          filters={filters}
          setFilters={setFilters}
          onAddCustomer={onAddCustomer}
        />

        {/* Customer Activity & Exposure Graphs row */}
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 mb-8">
          <CustomerActivityGraph />
          <ExposureDistribution />
        </div>

        {/* Customer Directory Table */}
        <Card className="p-6 rounded-xl border border-border/30 bg-card shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-[14px] font-medium text-foreground">
              Customer Directory
            </h3>
            <span className="text-xs text-muted-foreground">
              {paginatedCustomers.length} of {totalCustomers} customers
            </span>
          </div>

          {paginatedCustomers.length === 0 ? (
            <EmptyState
              icon={<User className="h-6 w-6" />}
              title="No customers found"
              description="Try adjusting your search or filters above."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border/30 bg-muted/40 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-3 py-3">NAME</th>
                    <th className="px-3 py-3">SALESMAN</th>
                    <th className="px-3 py-3">INDUSTRY</th>
                    <th className="px-3 py-3">PAN</th>
                    <th className="px-3 py-3">GSTIN</th>
                    <th className="px-3 py-3">EXPOSURE</th>
                    <th className="px-3 py-3">TERMS</th>
                    <th className="px-3 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedCustomers.map((c) => (
                    <CustomerRow
                      key={c.id}
                      customer={c}
                      onView={() => navigate({ to: `/app/customers/${c.id}` })}
                      onEdit={() => navigate({ to: `/app/customers/${c.id}/edit` })}
                      onDelete={() => handleDelete(c.id)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {/* Pagination bar */}
        {totalPages > 1 && (
          <div className="mt-6 flex items-center justify-between text-[10px] text-muted-foreground">
            <span>
              Showing {start + 1}–{Math.min(end, totalCustomers)} of {totalCustomers} customers
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="rounded-md border border-border px-2 py-1.5 text-[10px] font-medium transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40"
                aria-label="Previous page"
              >
                Previous
              </button>
              <span>
                {page} of {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="rounded-md border border-border px-2 py-1.5 text-[10px] font-medium transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40"
                aria-label="Next page"
              >
                Next
              </button>
            </div>
          </div>
        )}

        {/* Page size selector */}
        <div className="mt-3 flex items-center gap-2">
          <select
            value={pageSize}
            onChange={(e) => {
              const ps = Number(e.target.value);
              setPageSize(ps);
              setPage(1);
            }}
            className="rounded-md border border-border px-2 py-1.5 text-[10px] font-medium text-foreground focus:border-primary focus:outline-none"
          >
            <option value={6}>6 per page</option>
            <option value={10}>10 per page</option>
            <option value={25}>25 per page</option>
          </select>
        </div>
      </div>
    </div>
  ),

  "sales-orders": (
    // ... sales-orders section
    <div>Sales Orders</div>
  ),

  proformas: (
    // ... proformas section
    <div>Proforma Invoices</div>
  ),

  invoices: (
    // ... invoices section
    <div>Sales Invoices</div>
  ),

  ageing: (
    // ... ageing section
    <div>Client Ageing</div>
  ),

  notes: (
    // ... notes section
    <div>Credit Notes</div>
  ),

  tasks: (
    // ... tasks section
    <div>Activity History</div>
  ),
};

/* ── Render section ── */
const sectionKeys = [
  "workbench",
  "customers",
  "sales-orders",
  "proformas",
  "invoices",
  "ageing",
  "notes",
  "tasks",
] as const;

const renderSection = sectionRenderers[section];
if (!renderSection) {
  setSection("workbench");
  return sectionRenderers.workbench;
}
return renderSection();
}

/* ── Nav tab ── */
function NavTab({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`
        whitespace-nowrap border-b-2 px-3.5 py-2.5 text-[13px] font-medium transition-colors
        ${active ? "border-sapphire text-sapphire" : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"}
      `}
    >
      {label}
    </button>
  );
}
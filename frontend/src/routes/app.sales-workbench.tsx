import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Activity,
  Building2,
  CheckCircle2,
  FileCheck2,
  FileText,
  Loader2,
  ShoppingBag,
  Users,
} from "lucide-react";
import api from "@/lib/api-client";
import {
  PageHeader,
  Card,
  EmptyState,
  fmtMoney,
  fmtDate,
  daysBetween,
} from "@/components/ledger-ui";
import { useAuth } from "@/lib/auth-context";
import { TableSkeleton } from "@/components/skeletons";

export const Route = createFileRoute("/app/sales-workbench")({
  component: SalesWorkbenchPage,
});

type Section =
  | "workbench"
  | "customers"
  | "orders"
  | "invoices"
  | "proformas"
  | "ageing"
  | "notes"
  | "activity"
  | "crm";
type SalesOrderSummary = {
  id?: string | null;
  so_number?: string | null;
  order_number?: string | null;
  docNumber?: string | null;
  number?: string | null;
  customer_name?: string | null;
  counterparty?: string | null;
  status?: string | null;
  grand_total?: number | null;
  grandTotal?: number | null;
  amount?: number | null;
  due_date?: string | null;
};
type SalesInvoiceSummary = {
  id: string;
  invoice_number?: string | null;
  docNumber?: string | null;
  debtor_id?: string | null;
  debtor?: { name?: string | null } | null;
  status?: string | null;
  amount?: number | null;
  grand_total?: number | null;
  amount_received?: number | null;
  credit_applied?: number | null;
  due_date?: string | null;
};
type SalesProformaSummary = {
  id?: string | null;
  number?: string | null;
  docNumber?: string | null;
  customer?: string | null;
  amount?: number | null;
  grand_total?: number | null;
  status?: string | null;
  due_date?: string | null;
  side?: string | null;
};
type SalesCustomerSummary = { id: string; name?: string | null };

const CustomersPanel = lazy(() =>
  import("@/routes/app.debtors").then((module) => ({ default: module.DebtorsPage })),
);
const SalesOrdersPanel = lazy(() =>
  import("@/routes/app.sales-orders").then((module) => ({ default: module.SalesOrdersPage })),
);
const SalesInvoicesPanel = lazy(() =>
  import("@/routes/app.invoices").then((module) => ({ default: module.InvoicesPage })),
);
const SalesProformasPanel = lazy(() =>
  import("@/routes/app.proformas").then((module) => ({ default: module.ProformasPage })),
);
const CreditDebitNotesPanel = lazy(() =>
  import("@/routes/app.credit-debit-notes-workbench").then((module) => ({
    default: module.CreditDebitNotesWorkbenchPage,
  })),
);
const CRMPanel = lazy(() =>
  import("@/routes/app.crm").then((module) => ({ default: module.CRMPage })),
);

const SECTIONS: Array<{ key: Section; label: string }> = [
  { key: "workbench", label: "Workbench" },
  { key: "customers", label: "Customers" },
  { key: "orders", label: "Sales Orders" },
  { key: "invoices", label: "Sales Invoices" },
  { key: "proformas", label: "Proformas" },
  { key: "ageing", label: "Client Ageing" },
  { key: "notes", label: "Credit / Debit Notes" },
  { key: "activity", label: "Activity History" },
  { key: "crm", label: "CRM" },
];

function SectionFallback() {
  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 md:px-8 md:py-8">
      <div className="mb-5 flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading sales workspace…
      </div>
      <TableSkeleton rows={5} cols={7} />
    </div>
  );
}

function StatTile({
  label,
  value,
  detail,
  icon,
  onClick,
}: {
  label: string;
  value: string | number;
  detail: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-2xl border border-border bg-card p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md"
    >
      <span className="flex items-center justify-between gap-3">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </span>
        <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-primary/15 bg-primary/5 text-primary">
          {icon}
        </span>
      </span>
      <span className="num mt-3 block text-2xl font-semibold tracking-tight">{value}</span>
      <span className="mt-1 block text-xs text-muted-foreground">{detail}</span>
    </button>
  );
}

function ClientAgeingPanel({
  invoices,
  customers,
  onViewInvoices,
}: {
  invoices: SalesInvoiceSummary[];
  customers: SalesCustomerSummary[];
  onViewInvoices: () => void;
}) {
  const customerNames = useMemo(
    () => new Map(customers.map((customer) => [customer.id, customer.name ?? "Customer"])),
    [customers],
  );

  const BUCKETS: Array<{ key: string; label: string; min: number; max: number | null }> = [
    { key: "current", label: "Current", min: 0, max: 0 },
    { key: "1-30", label: "1-30 days", min: 1, max: 30 },
    { key: "31-60", label: "31-60 days", min: 31, max: 60 },
    { key: "61-90", label: "61-90 days", min: 61, max: 90 },
    { key: "90-plus", label: "90+ days", min: 91, max: null },
  ];

  function bucketForDays(days: number): string {
    for (const b of BUCKETS) {
      if (days >= b.min && (b.max === null || days <= b.max)) return b.key;
    }
    return "current";
  }

  const balances = useMemo(() => {
    const grouped = new Map<
      string,
      {
        customerId: string;
        customer: string;
        invoices: number;
        balance: number;
        overdue: number;
        oldestDays: number;
        buckets: Record<string, number>;
      }
    >();

    for (const invoice of invoices) {
      if (["paid", "rejected", "cancelled", "draft"].includes(String(invoice.status ?? "").toLowerCase()))
        continue;
      const customerId = invoice.debtor_id ?? "unassigned";
      const customer =
        customerNames.get(customerId) ?? invoice.debtor?.name ?? "Unassigned customer";
      const amount = Math.max(0, Number(invoice.amount ?? invoice.grand_total ?? 0)
        - Number(invoice.amount_received ?? 0) - Number(invoice.credit_applied ?? 0));
      const dueDate = invoice.due_date ? new Date(invoice.due_date) : null;
      const overdueDays =
        dueDate && !Number.isNaN(dueDate.getTime())
          ? Math.max(0, daysBetween(invoice.due_date!))
          : 0;
      const bucketKey = bucketForDays(overdueDays);
      const row = grouped.get(customerId) ?? {
        customerId,
        customer,
        invoices: 0,
        balance: 0,
        overdue: 0,
        oldestDays: 0,
        buckets: Object.fromEntries(BUCKETS.map((b) => [b.key, 0])),
      };
      row.invoices += 1;
      row.balance += amount;
      row.buckets[bucketKey] = (row.buckets[bucketKey] ?? 0) + amount;
      if (overdueDays > 0) {
        row.overdue += amount;
        row.oldestDays = Math.max(row.oldestDays, overdueDays);
      }
      grouped.set(customerId, row);
    }

    return [...grouped.values()].sort((a, b) => b.overdue - a.overdue || b.balance - a.balance);
  }, [customerNames, invoices]);

  const bucketTotals = useMemo(
    () =>
      BUCKETS.reduce(
        (acc, b) => {
          acc[b.key] = balances.reduce((sum, row) => sum + (row.buckets[b.key] ?? 0), 0);
          return acc;
        },
        {} as Record<string, number>,
      ),
    [balances],
  );

  const totals = useMemo(
    () => ({
      balance: balances.reduce((sum, row) => sum + row.balance, 0),
      overdue: balances.reduce((sum, row) => sum + row.overdue, 0),
      customers: balances.filter((row) => row.balance > 0).length,
      overSixty: balances.filter((row) => row.oldestDays > 60).length,
    }),
    [balances],
  );

  return (
    <main className="mx-auto w-full max-w-[1440px] space-y-6 px-4 py-6 md:px-8 md:py-8">
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Open receivables"
          value={fmtMoney(totals.balance)}
          detail={`${totals.customers} customers with a balance`}
          icon={<FileText className="h-4 w-4" />}
          onClick={onViewInvoices}
        />
        <StatTile
          label="Overdue"
          value={fmtMoney(totals.overdue)}
          detail="Past-due open invoices"
          icon={<FileCheck2 className="h-4 w-4" />}
          onClick={onViewInvoices}
        />
        <StatTile
          label="Over 60 days"
          value={fmtMoney(bucketTotals["61-90"] + bucketTotals["90-plus"])}
          detail="Amount aged beyond 60 days"
          icon={<Building2 className="h-4 w-4" />}
          onClick={onViewInvoices}
        />
        <StatTile
          label="Open invoices"
          value={
            invoices.filter(
              (invoice) =>
                !["paid", "rejected", "cancelled"].includes(
                  String(invoice.status ?? "").toLowerCase(),
                ),
            ).length
          }
          detail="View sales invoices"
          icon={<ShoppingBag className="h-4 w-4" />}
          onClick={onViewInvoices}
        />
      </section>

      <Card
        title="Ageing buckets"
        action={
          <button
            type="button"
            onClick={onViewInvoices}
            className="text-xs font-semibold text-primary hover:underline"
          >
            View invoices
          </button>
        }
      >
        <div className="-mx-4 overflow-x-auto">
          <table className="table-premium w-full min-w-[720px] text-sm">
            <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr className="border-b border-border bg-muted/30">
                <th className="px-4 py-3 font-semibold">Bucket</th>
                <th className="px-4 py-3 text-right font-semibold">Invoices</th>
                <th className="px-4 py-3 text-right font-semibold">Amount</th>
                <th className="px-4 py-3 text-right font-semibold">% of receivables</th>
              </tr>
            </thead>
            <tbody>
              {BUCKETS.map((bucket) => {
                const amount = bucketTotals[bucket.key];
                const invoiceCount = balances.reduce(
                  (sum, row) => sum + ((row.buckets[bucket.key] ?? 0 > 0) ? 1 : 0),
                  0,
                );
                const percent =
                  totals.balance > 0 ? ((amount / totals.balance) * 100).toFixed(0) : "0";
                return (
                  <tr
                    key={bucket.key}
                    className={`border-b border-border/60 transition hover:bg-muted/30 ${
                      bucket.key === "90-plus" || bucket.key === "61-90" ? "text-sem-critical" : ""
                    }`}
                  >
                    <td className="px-4 py-3 font-medium">{bucket.label}</td>
                    <td className="num px-4 py-3 text-right text-muted-foreground">
                      {invoiceCount}
                    </td>
                    <td className="num px-4 py-3 text-right font-medium">{fmtMoney(amount)}</td>
                    <td className="px-4 py-3 text-right text-muted-foreground">{percent}%</td>
                  </tr>
                );
              })}
              <tr className="border-t border-border font-semibold bg-muted/50">
                <td className="px-4 py-3">Total</td>
                <td className="num px-4 py-3 text-right text-muted-foreground">
                  {balances.reduce((sum, row) => sum + row.invoices, 0)}
                </td>
                <td className="num px-4 py-3 text-right">{fmtMoney(totals.balance)}</td>
                <td className="px-4 py-3 text-right text-muted-foreground">100%</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <Card
        title="Customer exposure"
        action={
          <button
            type="button"
            onClick={onViewInvoices}
            className="text-xs font-semibold text-primary hover:underline"
          >
            View invoices
          </button>
        }
      >
        {balances.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 className="h-6 w-6" />}
            title="No open customer invoices"
            description="Customer balances will appear here as invoices are raised."
          />
        ) : (
          <div className="-mx-5 overflow-x-auto">
            <table className="table-premium w-full min-w-[820px] text-sm">
              <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <tr className="border-b border-border bg-muted/30">
                  <th className="px-5 py-3 font-semibold">Customer</th>
                  <th className="px-4 py-3 text-right font-semibold">Open invoices</th>
                  <th className="px-4 py-3 text-right font-semibold">Balance</th>
                  {BUCKETS.map((b) => (
                    <th className="px-4 py-3 text-right font-semibold" key={b.key}>
                      {b.label}
                    </th>
                  ))}
                  <th className="px-4 py-3 text-right font-semibold">Overdue</th>
                  <th className="px-4 py-3 text-right font-semibold">Oldest</th>
                </tr>
              </thead>
              <tbody>
                {balances.slice(0, 20).map((row) => (
                  <tr
                    key={row.customerId}
                    className="border-b border-border/60 transition hover:bg-muted/30"
                  >
                    <td className="px-5 py-3 font-medium">{row.customer}</td>
                    <td className="num px-4 py-3 text-right text-muted-foreground">
                      {row.invoices}
                    </td>
                    <td className="num px-4 py-3 text-right font-medium">
                      {fmtMoney(row.balance)}
                    </td>
                    {BUCKETS.map((b) => (
                      <td
                        className={`num px-4 py-3 text-right font-medium ${
                          (b.key === "61-90" || b.key === "90-plus") &&
                          (row.buckets[b.key] ?? 0) > 0
                            ? "text-sem-critical"
                            : "text-muted-foreground"
                        }`}
                        key={b.key}
                      >
                        {fmtMoney(row.buckets[b.key] ?? 0)}
                      </td>
                    ))}
                    <td
                      className={`num px-4 py-3 text-right font-medium ${
                        row.overdue > 0 ? "text-sem-critical" : "text-muted-foreground"
                      }`}
                    >
                      {fmtMoney(row.overdue)}
                    </td>
                    <td className="px-4 py-3 text-right text-muted-foreground">
                      {row.oldestDays > 0 ? `${row.oldestDays} days` : "Current"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </main>
  );
}

function humanizeStatus(status: string): string {
  return String(status ?? "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function ActivityPanel({
  orders,
  invoices,
  proformas,
  onViewOrders,
  onViewInvoices,
  onViewProformas,
}: {
  orders: SalesOrderSummary[];
  invoices: SalesInvoiceSummary[];
  proformas: SalesProformaSummary[];
  onViewOrders: () => void;
  onViewInvoices: () => void;
  onViewProformas: () => void;
}) {
  const activity = useMemo(() => {
    const items: Array<{
      type: "Sales Order" | "Sales Invoice" | "Sales Proforma";
      number: string;
      customer: string;
      value: number;
      status: string;
      date: string;
      id: string | null;
      onView: () => void;
    }> = [];

    for (const o of orders) {
      items.push({
        type: "Sales Order",
        number: o.order_number ?? o.docNumber ?? o.number ?? "—",
        customer: o.customer_name ?? o.counterparty ?? "Customer",
        value: Number(o.grand_total ?? o.grandTotal ?? o.amount ?? 0),
        status: String(o.status ?? "open"),
        date: o.due_date ?? "",
        id: o.id ?? null,
        onView: onViewOrders,
      });
    }
    for (const inv of invoices) {
      items.push({
        type: "Sales Invoice",
        number: inv.invoice_number ?? inv.docNumber ?? "—",
        customer: inv.debtor?.name ?? inv.debtor_id ?? "Customer",
        value: Number(inv.amount ?? inv.grand_total ?? 0),
        status: String(inv.status ?? "open"),
        date: inv.due_date ?? "",
        id: inv.id ?? null,
        onView: onViewInvoices,
      });
    }
    for (const p of proformas) {
      items.push({
        type: "Sales Proforma",
        number: p.number ?? p.docNumber ?? "—",
        customer: p.customer ?? "Customer",
        value: Number(p.amount ?? p.grand_total ?? 0),
        status: String(p.status ?? "draft"),
        date: p.due_date ?? "",
        id: p.id ?? null,
        onView: onViewProformas,
      });
    }

    return items.sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 15);
  }, [orders, invoices, proformas, onViewOrders, onViewInvoices, onViewProformas]);

  return (
    <Card title="Recent sales activity">
      {activity.length === 0 ? (
        <EmptyState
          icon={<Activity className="h-6 w-6" />}
          title="No recent sales activity"
          description="Sales orders, invoices, and proformas will appear here as they are created."
        />
      ) : (
        <div className="-mx-4 overflow-x-auto">
          <table className="table-premium w-full min-w-[700px] text-sm">
            <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr className="border-b border-border bg-muted/30">
                <th className="px-4 py-3 font-semibold">Document</th>
                <th className="px-4 py-3 font-semibold">Number</th>
                <th className="px-4 py-3 font-semibold">Customer</th>
                <th className="px-4 py-3 text-right font-semibold">Value</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Date</th>
                <th className="px-4 py-3 text-right font-semibold">Action</th>
              </tr>
            </thead>
            <tbody>
              {activity.map((item) => {
                const status = String(item.status ?? "open");
                return (
                  <tr
                    key={`${item.type}-${item.number}-${item.date}`}
                    className="border-b border-border/60 transition hover:bg-muted/30"
                  >
                    <td className="px-4 py-3 font-medium">{item.type}</td>
                    <td className="px-4 py-3">{item.number}</td>
                    <td className="px-4 py-3">{item.customer}</td>
                    <td className="px-4 py-3 text-right">{fmtMoney(item.value)}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex h-6 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          status === "completed" || status === "paid"
                            ? "border-sem-success/20 bg-sem-success/5 text-sem-success"
                            : status === "cancelled" || status === "rejected"
                              ? "border-sem-critical/20 bg-sem-critical/5 text-sem-critical"
                              : status === "draft" || status === "pending"
                                ? "border-border bg-muted/5 text-muted-foreground"
                                : "border-sem-attention/20 bg-sem-attention/5 text-sem-attention"
                        }`}
                      >
                        {humanizeStatus(status)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {item.date ? fmtDate(item.date) : "—"}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={item.onView}
                        className="text-xs font-semibold text-primary hover:underline"
                      >
                        View {item.type}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function SalesWorkbenchPage() {
  const { user, isSalesRep, isAdmin } = useAuth();
  const [section, setSection] = useState<Section>("workbench");
  const availableSections = SECTIONS.filter((item) => item.key !== "crm" || isSalesRep || isAdmin);
  const ordersQuery = useQuery({
    queryKey: ["goods-sos"],
    queryFn: () => api.goodsSalesOrders.list(),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const invoicesQuery = useQuery({
    queryKey: ["invoices", "list"],
    queryFn: () => api.invoices.list(),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const proformasQuery = useQuery({
    queryKey: ["proformas"],
    queryFn: () => api.purchaseOrders.list(),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const customersQuery = useQuery({
    queryKey: ["debtors-full"],
    queryFn: () => api.debtors.list(),
    staleTime: 60_000,
  });

  const salesOrders = useMemo(
    () => (ordersQuery.data ?? []) as SalesOrderSummary[],
    [ordersQuery.data],
  );
  const creditQuery = useQuery({ queryKey: ["credit-debit-notes"], queryFn: () => api.creditDebitNotes.list() });
  const salesInvoices = useMemo(
    () => (invoicesQuery.data ?? []) as SalesInvoiceSummary[],
    [invoicesQuery.data],
  );
  const customers = useMemo(
    () => (customersQuery.data ?? []) as SalesCustomerSummary[],
    [customersQuery.data],
  );
  const salesProformas = useMemo(
    () =>
      ((proformasQuery.data ?? []) as SalesProformaSummary[]).filter(
        (item) => item.side === "sales",
      ),
    [proformasQuery.data],
  );
  const summary = useMemo(() => {
    const activeOrders = salesOrders.filter(
      (order) =>
        // Same definition as the Command Centre: fully dispatched orders are no longer open.
        !["cancelled", "rejected", "completed", "fully_dispatched"].includes(String(order.status ?? "").toLowerCase()),
    );
    const openInvoices = salesInvoices.filter(
      (invoice) =>
        // Drafts are not yet receivable (matches Command Centre and Ageing).
        !["paid", "rejected", "cancelled", "draft"].includes(String(invoice.status ?? "").toLowerCase()),
    );
    return {
      activeOrders: activeOrders.length,
      orderValue: activeOrders.reduce(
        (total, order) =>
          total + Number(order.grand_total ?? order.grandTotal ?? order.amount ?? 0),
        0,
      ),
      openInvoices: openInvoices.length,
      invoiceValue: openInvoices.reduce(
        // Outstanding = what is still owed, not the invoice amount.
        (total, invoice) =>
          total +
          Math.max(0, Number(invoice.amount ?? invoice.grand_total ?? 0) - Number(invoice.amount_received ?? 0) - Number(invoice.credit_applied ?? 0)),
        0,
      ) - (creditQuery.data ?? []).reduce((total, note) => total + Number(note.remaining_credit ?? 0), 0),
      customers: customers.length,
      proformas: salesProformas.length,
    };
  }, [customers.length, salesInvoices, salesOrders, salesProformas, creditQuery.data]);

  const loading =
    ordersQuery.isLoading ||
    invoicesQuery.isLoading ||
    proformasQuery.isLoading ||
    customersQuery.isLoading;
  const error =
    ordersQuery.error ?? invoicesQuery.error ?? proformasQuery.error ?? customersQuery.error;

  return (
    <div>
      <PageHeader
        eyebrow="Sales"
        title="Sales Workbench"
        description="Manage customers, orders, invoices, and proformas from one workspace."
        icon={<ShoppingBag className="h-5 w-5" />}
        actions={
          user && !isSalesRep ? (
            <Link
              to="/app/sales-orders"
              search={{ new: "1" }}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-sm transition hover:-translate-y-px hover:shadow-md"
            >
              <ShoppingBag className="h-4 w-4" /> New Sales Order
            </Link>
          ) : undefined
        }
      />

      <div className="border-b border-border bg-background">
        <div className="mx-auto w-full max-w-[1440px] overflow-x-auto px-4 md:px-8">
          <nav className="flex min-w-max gap-1" aria-label="Sales sections">
            {availableSections.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setSection(item.key)}
                aria-current={section === item.key ? "page" : undefined}
                className={`whitespace-nowrap border-b-2 px-3.5 py-3 text-[13px] font-medium transition-colors ${
                  section === item.key
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>
        </div>
      </div>

      {section === "workbench" ? (
        <main className="mx-auto w-full max-w-[1440px] space-y-6 px-4 py-6 md:px-8 md:py-8">
          {loading ? (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <TableSkeleton rows={2} cols={1} />
              <TableSkeleton rows={2} cols={1} />
              <TableSkeleton rows={2} cols={1} />
              <TableSkeleton rows={2} cols={1} />
            </div>
          ) : error ? (
            <div className="rounded-xl border border-sem-critical/20 bg-sem-critical/5 px-5 py-8 text-center">
              <p className="font-semibold">Sales overview could not be loaded</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {error instanceof Error ? error.message : "Refresh the page to try again."}
              </p>
            </div>
          ) : (
            <>
              <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatTile
                  label="Active sales orders"
                  value={summary.activeOrders}
                  detail={`${fmtMoney(summary.orderValue)} open order value`}
                  icon={<ShoppingBag className="h-4 w-4" />}
                  onClick={() => setSection("orders")}
                />
                <StatTile
                  label="Open sales invoices"
                  value={summary.openInvoices}
                  detail={`${fmtMoney(summary.invoiceValue)} outstanding`}
                  icon={<FileText className="h-4 w-4" />}
                  onClick={() => setSection("invoices")}
                />
                <StatTile
                  label="Sales proformas"
                  value={summary.proformas}
                  detail="Sales-side proformas"
                  icon={<FileCheck2 className="h-4 w-4" />}
                  onClick={() => setSection("proformas")}
                />
                <StatTile
                  label="Customers"
                  value={summary.customers}
                  detail="Customer accounts"
                  icon={<Building2 className="h-4 w-4" />}
                  onClick={() => setSection("customers")}
                />
              </section>

              <section className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
                <Card title="Recent sales orders">
                  <div className="-mx-4 overflow-x-auto">
                    <table className="table-premium w-full min-w-[560px] text-sm">
                      <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                        <tr className="border-b border-border bg-muted/30">
                          <th className="px-4 py-3 font-semibold">SO Number</th>
                          <th className="px-4 py-3 font-semibold">Customer</th>
                          <th className="px-4 py-3 text-right font-semibold">Value</th>
                          <th className="px-4 py-3 font-semibold">Status</th>
                          <th className="px-4 py-3 text-right font-semibold">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {salesOrders.slice(0, 8).map((order) => {
                          const orderNumber =
                            order.so_number ??
                            order.order_number ??
                            order.docNumber ??
                            order.number ??
                            "—";
                          const customerName =
                            order.customer_name ?? order.counterparty ?? "Customer";
                          const orderValue = fmtMoney(
                            order.grand_total ?? order.grandTotal ?? order.amount ?? 0,
                          );
                          const status = String(order.status ?? "open");
                          return (
                            <tr
                              key={String(order.id ?? orderNumber)}
                              className="border-b border-border/60 transition hover:bg-muted/30"
                            >
                              <td className="px-4 py-3 font-medium">{orderNumber}</td>
                              <td className="px-4 py-3">{customerName}</td>
                              <td className="px-4 py-3 text-right">{orderValue}</td>
                              <td className="px-4 py-3">
                                <span
                                  className={`inline-flex h-6 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                    status === "completed" || status === "paid"
                                      ? "border-sem-success/20 bg-sem-success/5 text-sem-success"
                                      : status === "cancelled" || status === "rejected"
                                        ? "border-sem-critical/20 bg-sem-critical/5 text-sem-critical"
                                        : "border-border bg-muted/5 text-muted-foreground"
                                  }`}
                                >
                                  {humanizeStatus(status)}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right">
                                <Link
                                  to="/app/sales-orders"
                                  search={{ id: String(order.id) }}
                                  className="text-xs font-semibold text-primary hover:underline"
                                >
                                  View <ArrowRight className="h-3 w-3 ml-1" />
                                </Link>
                              </td>
                            </tr>
                          );
                        })}
                        {salesOrders.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                              No recent sales orders.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSection("orders")}
                    className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                  >
                    View all sales orders <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </Card>

                <Card title="Quick actions">
                  <div className="space-y-3">
                    <Link
                      to="/app/sales-orders"
                      search={{ new: "1" }}
                      className="flex items-center justify-between rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 text-sm font-semibold text-primary transition hover:bg-primary/10"
                    >
                      Create sales order <ArrowRight className="h-4 w-4" />
                    </Link>
                    <button
                      type="button"
                      onClick={() => setSection("invoices")}
                      className="flex w-full items-center justify-between rounded-xl border border-border px-4 py-3 text-left text-sm font-medium transition hover:border-primary/30 hover:text-primary"
                    >
                      Review sales invoices <ArrowRight className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSection("customers")}
                      className="flex w-full items-center justify-between rounded-xl border border-border px-4 py-3 text-left text-sm font-medium transition hover:border-primary/30 hover:text-primary"
                    >
                      Find a customer <ArrowRight className="h-4 w-4" />
                    </button>
                  </div>
                </Card>
              </section>
            </>
          )}
        </main>
      ) : (
        <Suspense fallback={<SectionFallback />}>
          <div className="mx-auto w-full max-w-[1600px]">
            {section === "customers" && <CustomersPanel />}
            {section === "orders" && <SalesOrdersPanel />}
            {section === "invoices" && <SalesInvoicesPanel viewOnly />}
            {section === "proformas" && <SalesProformasPanel side="sales" />}
            {section === "ageing" && (
              <ClientAgeingPanel
                invoices={salesInvoices}
                customers={customers}
                onViewInvoices={() => setSection("invoices")}
              />
            )}
            {section === "notes" && <CreditDebitNotesPanel />}
            {section === "activity" && (
              <ActivityPanel
                orders={salesOrders}
                invoices={salesInvoices}
                proformas={salesProformas}
                onViewOrders={() => setSection("orders")}
                onViewInvoices={() => setSection("invoices")}
                onViewProformas={() => setSection("proformas")}
              />
            )}
            {section === "crm" && <CRMPanel />}
          </div>
        </Suspense>
      )}
    </div>
  );
}

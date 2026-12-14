import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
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
  status?: string | null;
  grand_total?: number | null;
  grandTotal?: number | null;
  amount?: number | null;
};
type SalesInvoiceSummary = {
  id: string;
  invoice_number?: string | null;
  debtor_id?: string | null;
  debtor?: { name?: string | null } | null;
  status?: string | null;
  amount?: number | null;
  grand_total?: number | null;
  due_date?: string | null;
};
type SalesProformaSummary = { side?: string | null };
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
      }
    >();

    for (const invoice of invoices) {
      if (["paid", "rejected", "cancelled"].includes(String(invoice.status ?? "").toLowerCase()))
        continue;
      const customerId = invoice.debtor_id ?? "unassigned";
      const customer =
        customerNames.get(customerId) ?? invoice.debtor?.name ?? "Unassigned customer";
      const amount = Number(invoice.amount ?? invoice.grand_total ?? 0);
      const dueDate = invoice.due_date ? new Date(invoice.due_date) : null;
      const overdueDays =
        dueDate && !Number.isNaN(dueDate.getTime())
          ? Math.max(0, daysBetween(invoice.due_date!))
          : 0;
      const row = grouped.get(customerId) ?? {
        customerId,
        customer,
        invoices: 0,
        balance: 0,
        overdue: 0,
        oldestDays: 0,
      };
      row.invoices += 1;
      row.balance += amount;
      if (String(invoice.status ?? "").toLowerCase() === "overdue" || overdueDays > 0) {
        row.overdue += amount;
        row.oldestDays = Math.max(row.oldestDays, overdueDays);
      }
      grouped.set(customerId, row);
    }

    return [...grouped.values()].sort((a, b) => b.overdue - a.overdue || b.balance - a.balance);
  }, [customerNames, invoices]);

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
          value={totals.overSixty}
          detail="Customers with aged invoices"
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
            <table className="table-premium w-full min-w-[680px] text-sm">
              <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <tr className="border-b border-border bg-muted/30">
                  <th className="px-5 py-3 font-semibold">Customer</th>
                  <th className="px-4 py-3 text-right font-semibold">Open invoices</th>
                  <th className="px-4 py-3 text-right font-semibold">Balance</th>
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
        !["cancelled", "rejected", "completed"].includes(String(order.status ?? "").toLowerCase()),
    );
    const openInvoices = salesInvoices.filter(
      (invoice) =>
        !["paid", "rejected", "cancelled"].includes(String(invoice.status ?? "").toLowerCase()),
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
        (total, invoice) => total + Number(invoice.amount ?? invoice.grand_total ?? 0),
        0,
      ),
      customers: customers.length,
      proformas: salesProformas.length,
    };
  }, [customers.length, salesInvoices, salesOrders, salesProformas]);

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
        description={`Manage customers, orders, invoices, and proformas from one workspace.${isSalesRep ? " Your records are scoped to your account." : ""}`}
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
                <Card title="Sales workspace">
                  <p className="mb-4 text-sm text-muted-foreground">
                    Keep the existing sales process moving across each document stage.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {availableSections
                      .filter((item) => item.key !== "workbench")
                      .map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => setSection(item.key)}
                          className="group flex items-center justify-between rounded-xl border border-border bg-background px-4 py-3 text-left transition hover:border-primary/35 hover:bg-primary/5"
                        >
                          <span className="flex items-center gap-3">
                            <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-primary">
                              {item.key === "customers" ? (
                                <Building2 className="h-4 w-4" />
                              ) : item.key === "orders" ? (
                                <ShoppingBag className="h-4 w-4" />
                              ) : item.key === "invoices" ? (
                                <FileText className="h-4 w-4" />
                              ) : item.key === "proformas" ? (
                                <FileCheck2 className="h-4 w-4" />
                              ) : item.key === "notes" ? (
                                <FileText className="h-4 w-4" />
                              ) : item.key === "ageing" ? (
                                <FileCheck2 className="h-4 w-4" />
                              ) : item.key === "activity" ? (
                                <Users className="h-4 w-4" />
                              ) : (
                                <Users className="h-4 w-4" />
                              )}
                            </span>
                            <span className="text-sm font-semibold">{item.label}</span>
                          </span>
                          <ArrowRight className="h-4 w-4 text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-primary" />
                        </button>
                      ))}
                  </div>
                </Card>

                <Card title="Quick access">
                  <div className="space-y-3">
                    <Link
                      to="/app/sales-orders"
                      search={{ new: "1" }}
                      className="flex items-center justify-between rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 text-sm font-semibold text-primary transition hover:bg-primary/10"
                    >
                      Create a sales order <ArrowRight className="h-4 w-4" />
                    </Link>
                    <button
                      type="button"
                      onClick={() => setSection("customers")}
                      className="flex w-full items-center justify-between rounded-xl border border-border px-4 py-3 text-left text-sm font-medium transition hover:border-primary/30 hover:text-primary"
                    >
                      Find a customer <ArrowRight className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSection("invoices")}
                      className="flex w-full items-center justify-between rounded-xl border border-border px-4 py-3 text-left text-sm font-medium transition hover:border-primary/30 hover:text-primary"
                    >
                      Review sales invoices <ArrowRight className="h-4 w-4" />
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
            {section === "activity" && <CRMPanel initialTab="activities" />}
            {section === "crm" && <CRMPanel />}
          </div>
        </Suspense>
      )}
    </div>
  );
}

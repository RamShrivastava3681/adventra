import { KpiCard as KpiTile } from "@/components/kpi-card";
import { recordViewSearch, useReportRecord } from "@/hooks/useReportRecord";
import { createFileRoute } from "@tanstack/react-router";
import {
  PaymentTermsFields,
  formatPaymentTerms,
  toFormFields as toTermsFormFields,
  toPayload as toTermsPayload,
} from "@/components/payment-terms";
import {
  Dialog,
  DialogWithStickyFooter,
  Field,
  inputBase,
  textareaBase,
  selectBase,
  TwoFieldGrid,
  InfoPanel,
} from "@/components/dialog";
import { LineHeaders, AddLineButton } from "@/components/dialog/LineRow";
import { CustomerTermsManager } from "@/components/customer-terms";
import { CascadeDeleteDialog, summarizeDeleted } from "@/components/cascade-delete-dialog";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import api from "@/lib/api-client";
import { resolveStandardState, stateForCity } from "@/lib/india-city-state";
import { StateSelect, CitySelect } from "@/components/state-city-select";
import { useAuth } from "@/lib/auth-context";
import { PageHeader, Card, fmtMoney } from "@/components/ledger-ui";
import {
  Plus,
  X,
  Loader2,
  ShieldAlert,
  Building2,
  Trash2,
  Search,
  ChevronLeft,
  ChevronRight, AlertTriangle, UserCheck, Users, Wallet
} from "lucide-react";
import { toast } from "sonner";
import { DocumentUploader, DocumentList, type DocMeta } from "@/components/document-uploader";
import { useFormDraft, DraftResumeBanner } from "@/lib/form-draft";
import { PRICE_TIERS } from "./app.sales-orders";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export const Route = createFileRoute("/app/debtors")({
  component: DebtorsPage,
  validateSearch: recordViewSearch,
});

const COUNTRIES = [
  "India",
  "Australia",
  "Bangladesh",
  "Canada",
  "China",
  "Germany",
  "Nepal",
  "Singapore",
  "Sri Lanka",
  "United Arab Emirates",
  "United Kingdom",
  "United States",
] as const;
const DEFAULT_COUNTRY = "India";
const countryValue = (v: unknown): string =>
  typeof v === "string" && (COUNTRIES as readonly string[]).includes(v) ? v : DEFAULT_COUNTRY;

type CustomerInvoiceSummary = {
  debtor_id: string | null;
  amount: number;
  status: string;
  due_date: string | null;
  activity_date: string | null;
};

type CustomerOrderSummary = {
  order_date: string | null;
  created_at: string | null;
};

const EMPTY_CUSTOMERS: never[] = [];
const EMPTY_CUSTOMER_INVOICES: CustomerInvoiceSummary[] = [];

function isInvoiceOverdue(invoice: CustomerInvoiceSummary) {
  if (invoice.status === "overdue") return true;
  if (!invoice.due_date || invoice.status === "paid" || invoice.status === "rejected") return false;
  const datePart = invoice.due_date.slice(0, 10);
  const dueDate = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? `${datePart}T00:00:00` : invoice.due_date,
  );
  if (Number.isNaN(dueDate.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  dueDate.setHours(0, 0, 0, 0);
  return dueDate < today;
}

// Customer master edits (new billing/shipping addresses, terms, contacts)
// feed every order form — invalidate all derived lists, not just this page.
export function invalidateCustomerQueries(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ["debtors-full"] });
  qc.invalidateQueries({
    predicate: (q) =>
      q.queryKey.some(
        (k) =>
          typeof k === "string" &&
          /debtor|customer|bill-to|ship-to|sales-order|purchase-order|proforma|invoice/i.test(k),
      ),
  });
}

export function DebtorsPage() {
  const { isAdmin, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const userId = (user as any)?.userId ?? (user as any)?.id ?? "staff";
  const [editing, setEditing] = useState<any | null>(null);
  const [viewing, setViewing] = useState<any | null>(null);
  const [deleting, setDeleting] = useState<any | null>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const remove = useMutation({
    mutationFn: async (id: string) => api.debtors.delete(id),
    onSuccess: (res: any) => {
      const summary = summarizeDeleted(res?.deleted);
      toast.success(summary ? `Customer deleted (${summary})` : "Customer deleted");
      invalidateCustomerQueries(qc);
      setDeleting(null);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  const debtorsQ = useQuery({
    queryKey: ["debtors-full"],
    queryFn: async () => {
      const data = await api.debtors.list();
      return data.sort((a: any, b: any) => a.name?.localeCompare(b.name ?? "") ?? 0);
    },
  });

  useReportRecord("/app/debtors", debtorsQ.data, setViewing);

  const invoicesQ = useQuery({
    queryKey: ["invoices-for-debtors"],
    queryFn: async () => {
      const data = (await api.invoices.list()) as Array<Record<string, unknown>>;
      return data.map((invoice) => ({
        debtor_id: String(invoice.debtorId ?? invoice.debtor_id ?? "") || null,
        amount: Math.max(0, Number(invoice.amount ?? 0) - Number(invoice.amount_received ?? 0) - Number(invoice.credit_applied ?? 0)),
        status: String(invoice.status ?? "").toLowerCase(),
        due_date: String(invoice.dueDate ?? invoice.due_date ?? "") || null,
        activity_date:
          String(
            invoice.issueDate ??
              invoice.issue_date ??
              invoice.created_at ??
              invoice.createdAt ??
              "",
          ) || null,
      }));
    },
  });

  const ordersQ = useQuery({
    queryKey: ["goods-sos"],
    queryFn: async () => {
      const data = (await api.goodsSalesOrders.list()) as CustomerOrderSummary[];
      return data.sort((a, b) => (b.order_date ?? "").localeCompare(a.order_date ?? ""));
    },
    staleTime: 60_000,
  });

  const creditQ = useQuery({ queryKey: ["credit-debit-notes"], queryFn: () => api.creditDebitNotes.list() });
  const customers = debtorsQ.data ?? EMPTY_CUSTOMERS;
  const invoices = invoicesQ.data ?? EMPTY_CUSTOMER_INVOICES;
  const openInvoices = useMemo(
    () => invoices.filter((invoice) => !["paid", "rejected", "draft", "cancelled"].includes(invoice.status)),
    [invoices],
  );
  const exposureByCustomer = useMemo(() => {
    const totals = new Map<string, number>();
    for (const invoice of openInvoices) {
      if (!invoice.debtor_id) continue;
      totals.set(invoice.debtor_id, (totals.get(invoice.debtor_id) ?? 0) + invoice.amount);
    }
    for (const note of creditQ.data ?? []) {
      if (!note.debtor_id || !(note.remaining_credit > 0)) continue;
      const balance = (totals.get(note.debtor_id) || 0) - Number(note.remaining_credit);
      if (balance > 0) totals.set(note.debtor_id, balance);
      else totals.delete(note.debtor_id);
    }
    return totals;
  }, [openInvoices, creditQ.data]);
  const exposureFor = (id: string) => exposureByCustomer.get(id) ?? 0;
  const overdueExposure = openInvoices
    .filter(isInvoiceOverdue)
    .reduce((total, invoice) => total + invoice.amount, 0);

  const filteredCustomers = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return customers;
    return customers.filter((customer) =>
      [
        customer.name,
        customer.industry,
        customer.phone,
        customer.email,
        customer.mobile,
        customer.contact_person,
        customer.salesman_name,
        customer.salesman_phone,
        customer.salesman_email,
        customer.panCardNo,
        customer.pan_card_no,
        customer.gstin,
      ].some((value) =>
        String(value ?? "")
          .toLowerCase()
          .includes(query),
      ),
    );
  }, [customers, search]);
  const totalPages = Math.max(1, Math.ceil(filteredCustomers.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageCustomers = filteredCustomers.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );

  useEffect(() => {
    setPage(1);
  }, [search, pageSize]);

  const industryData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const customer of customers as Array<Record<string, unknown>>) {
      const industry = String(customer.industry ?? "").trim() || "Not specified";
      counts.set(industry, (counts.get(industry) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([industry, count]) => ({ industry, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);
  }, [customers]);

  const exposureData = useMemo(() => {
    const names = new Map(
      (customers as Array<Record<string, unknown>>).map((customer) => [
        String(customer.id),
        String(customer.name ?? "Customer"),
      ]),
    );
    return [...exposureByCustomer.entries()]
      .map(([id, amount]) => ({ name: names.get(id) ?? "Customer", amount }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 6);
  }, [customers, exposureByCustomer]);

  const invoiceStatusData = useMemo(() => {
    const counts = [
      { name: "Paid", value: invoices.filter((invoice) => invoice.status === "paid").length },
      { name: "Overdue", value: invoices.filter(isInvoiceOverdue).length },
      {
        name: "Open",
        value: openInvoices.filter((invoice) => !isInvoiceOverdue(invoice)).length,
      },
    ];
    return counts.filter((item) => item.value > 0);
  }, [invoices, openInvoices]);

  const activityData = useMemo(() => {
    const now = new Date();
    const months = Array.from({ length: 6 }, (_, index) => {
      const date = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
      return {
        key,
        month: date.toLocaleDateString("en-IN", { month: "short" }),
        orders: 0,
        invoices: 0,
      };
    });
    const monthMap = new Map(months.map((month) => [month.key, month]));
    const countInMonth = (dateValue: string | null | undefined, field: "orders" | "invoices") => {
      if (!dateValue) return;
      const isoMonth = /^(\d{4}-\d{2})/.exec(dateValue)?.[1];
      if (isoMonth && monthMap.has(isoMonth)) {
        const month = monthMap.get(isoMonth);
        if (month) month[field] += 1;
        return;
      }
      const date = new Date(dateValue);
      if (Number.isNaN(date.getTime())) return;
      const month = monthMap.get(
        `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`,
      );
      if (month) month[field] += 1;
    };
    for (const order of (ordersQ.data ?? []) as CustomerOrderSummary[]) {
      countInMonth(order.order_date ?? order.created_at, "orders");
    }
    for (const invoice of invoices) countInMonth(invoice.activity_date, "invoices");
    return months;
  }, [invoices, ordersQ.data]);

  const chartColors = ["var(--color-primary)", "#18a999", "#f59e0b"];

  return (
    <div>
      <PageHeader
        eyebrow="Sales"
        title="Customers"
        description="Customer portfolio, receivables, and activity at a glance."
        icon={<Building2 className="h-5 w-5" />}
        actions={
          isAdmin && (
            <button
              onClick={() => setOpen(true)}
              className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md"
            >
              <Plus className="h-4 w-4" /> Add customer
            </button>
          )
        }
      />

      <div className="space-y-6 p-6 md:p-10">
        <section
          aria-label="Customer portfolio summary"
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          {[
            {
              label: "Total customers",
              tone: "blue" as const,
              icon: <Users />,
              hint: "All customer accounts",
              value: debtorsQ.isLoading
                ? "—"
                : debtorsQ.isError
                  ? "Unavailable"
                  : customers.length.toLocaleString("en-IN"),
            },
            {
              label: "Customers with dues",
              tone: "neutral" as const,
              icon: <UserCheck />,
              hint: "Have at least one unpaid invoice",
              value: invoicesQ.isLoading
                ? "—"
                : invoicesQ.isError
                ? "Unavailable"
                : exposureByCustomer.size.toLocaleString("en-IN"),
            },
            {
              label: "Total outstanding",
              tone: "amber" as const,
              icon: <Wallet />,
              hint: "Still to receive on open invoices",
              value: invoicesQ.isLoading
                ? "—"
                : invoicesQ.isError
                ? "Unavailable"
                : fmtMoney(
                    [...exposureByCustomer.values()].reduce((sum, amount) => sum + amount, 0),
                  ),
            },
            {
              label: "Overdue amount",
              tone: "red" as const,
              icon: <AlertTriangle />,
              hint: "Past the due date",
              value: invoicesQ.isLoading ? "—" : invoicesQ.isError ? "Unavailable" : fmtMoney(overdueExposure),
            },
          ].map((metric) => (
            <KpiTile key={metric.label} {...metric} loading={metric.value === "—"} />
          ))}
        </section>

        <section aria-label="Customer analytics" className="grid gap-4 xl:grid-cols-3">
          <Card className="p-5 xl:col-span-2">
            <div className="mb-4">
              <h2 className="font-semibold">Customer activity</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Sales orders and invoices created over the last six months
              </p>
            </div>
            {ordersQ.isError || invoicesQ.isError ? (
              <div className="flex h-64 items-center justify-center rounded-lg border border-destructive/20 bg-destructive/5 px-4 text-center text-sm text-destructive">
                Customer activity could not be loaded. Refresh the page to try again.
              </div>
            ) : ordersQ.isLoading || invoicesQ.isLoading ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                Loading activity…
              </div>
            ) : activityData.every((month) => month.orders === 0 && month.invoices === 0) ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                No order or invoice activity for this period.
              </div>
            ) : (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={activityData}
                    margin={{ top: 8, right: 12, bottom: 0, left: -18 }}
                  >
                    <CartesianGrid
                      stroke="var(--color-border)"
                      strokeDasharray="3 3"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="month"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: "var(--color-muted-foreground)", fontSize: 12 }}
                    />
                    <YAxis
                      allowDecimals={false}
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: "var(--color-muted-foreground)", fontSize: 12 }}
                    />
                    <Tooltip
                      contentStyle={{
                        background: "var(--color-card)",
                        borderColor: "var(--color-border)",
                        borderRadius: 12,
                      }}
                    />
                    <Line
                      type="monotone"
                      dataKey="orders"
                      name="Sales orders"
                      stroke="var(--color-primary)"
                      strokeWidth={2.5}
                      dot={{ r: 3 }}
                      activeDot={{ r: 5 }}
                    />
                    <Line
                      type="monotone"
                      dataKey="invoices"
                      name="Invoices"
                      stroke="#18a999"
                      strokeWidth={2.5}
                      dot={{ r: 3 }}
                      activeDot={{ r: 5 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>

          <Card className="p-5">
            <div className="mb-4">
              <h2 className="font-semibold">Invoice status</h2>
              <p className="mt-1 text-sm text-muted-foreground">Paid, open, and overdue invoices</p>
            </div>
            {invoicesQ.isError ? (
              <div className="flex h-64 items-center justify-center rounded-lg border border-destructive/20 bg-destructive/5 px-4 text-center text-sm text-destructive">
                Invoice status could not be loaded.
              </div>
            ) : invoicesQ.isLoading ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                Loading invoices…
              </div>
            ) : invoiceStatusData.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                No invoices to display.
              </div>
            ) : (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={invoiceStatusData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={58}
                      outerRadius={88}
                      paddingAngle={3}
                    >
                      {invoiceStatusData.map((item, index) => (
                        <Cell key={item.name} fill={chartColors[index % chartColors.length]} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{
                        background: "var(--color-card)",
                        borderColor: "var(--color-border)",
                        borderRadius: 12,
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
                  {invoiceStatusData.map((item, index) => (
                    <span key={item.name} className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: chartColors[index % chartColors.length] }}
                      />
                      {item.name} <strong className="text-foreground">{item.value}</strong>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </Card>

          <Card className="p-5">
            <div className="mb-4">
              <h2 className="font-semibold">Top customer exposure</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Customers with the highest unpaid balances
              </p>
            </div>
            {invoicesQ.isError ? (
              <div className="flex h-64 items-center justify-center rounded-lg border border-destructive/20 bg-destructive/5 px-4 text-center text-sm text-destructive">
                Exposure data could not be loaded.
              </div>
            ) : invoicesQ.isLoading ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                Loading exposure…
              </div>
            ) : exposureData.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                No open customer balances.
              </div>
            ) : (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={exposureData}
                    layout="vertical"
                    margin={{ top: 4, right: 12, bottom: 4, left: 8 }}
                  >
                    <CartesianGrid
                      stroke="var(--color-border)"
                      strokeDasharray="3 3"
                      horizontal={false}
                    />
                    <XAxis type="number" hide />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={105}
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: "var(--color-muted-foreground)", fontSize: 11 }}
                    />
                    <Tooltip
                      formatter={(value) => fmtMoney(Number(value))}
                      contentStyle={{
                        background: "var(--color-card)",
                        borderColor: "var(--color-border)",
                        borderRadius: 12,
                      }}
                    />
                    <Bar
                      dataKey="amount"
                      name="Open exposure"
                      fill="var(--color-primary)"
                      radius={[0, 5, 5, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>

          <Card className="p-5">
            <div className="mb-4">
              <h2 className="font-semibold">Customer industries</h2>
              <p className="mt-1 text-sm text-muted-foreground">Portfolio split by industry</p>
            </div>
            {debtorsQ.isError ? (
              <div className="flex h-64 items-center justify-center rounded-lg border border-destructive/20 bg-destructive/5 px-4 text-center text-sm text-destructive">
                Customer portfolio could not be loaded.
              </div>
            ) : debtorsQ.isLoading ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                Loading customers…
              </div>
            ) : industryData.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                No customer industries to display.
              </div>
            ) : (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={industryData}
                    layout="vertical"
                    margin={{ top: 4, right: 12, bottom: 4, left: 8 }}
                  >
                    <CartesianGrid
                      stroke="var(--color-border)"
                      strokeDasharray="3 3"
                      horizontal={false}
                    />
                    <XAxis type="number" allowDecimals={false} hide />
                    <YAxis
                      type="category"
                      dataKey="industry"
                      width={105}
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: "var(--color-muted-foreground)", fontSize: 11 }}
                    />
                    <Tooltip
                      contentStyle={{
                        background: "var(--color-card)",
                        borderColor: "var(--color-border)",
                        borderRadius: 12,
                      }}
                    />
                    <Bar dataKey="count" name="Customers" fill="#18a999" radius={[0, 5, 5, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>
        </section>

        <Card className="p-5">
          <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="font-semibold">Customer directory</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Search, review, and manage customer records
              </p>
            </div>
            <label className="relative block w-full md:max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search customers, industry, PAN, GSTIN…"
                aria-label="Search customers"
                className={`${inputBase} pl-9 pr-9`}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label="Clear customer search"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </label>
          </div>

          {debtorsQ.isError ? (
            <div className="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-8 text-sm text-destructive">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              Customers could not be loaded. Refresh the page to try again.
            </div>
          ) : debtorsQ.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading customers…
            </div>
          ) : customers.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              <ShieldAlert className="mx-auto mb-3 h-6 w-6" />
              No customers yet.
              {isAdmin && (
                <div className="mt-3">
                  <button onClick={() => setOpen(true)} className="text-primary">
                    Add one →
                  </button>
                </div>
              )}
            </div>
          ) : filteredCustomers.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No customers match “{search}”.
            </div>
          ) : (
            <>
              <div className="-mx-5 overflow-x-auto table-wrap">
                <table className="table-premium w-full text-sm">
                  <thead className="text-xs uppercase tracking-widest text-muted-foreground">
                    <tr className="border-b border-border">
                      <th className="px-5 py-2 text-left font-normal">Name</th>
                      <th className="px-5 py-2 text-left font-normal">Salesman</th>
                      <th className="px-5 py-2 text-left font-normal">Industry</th>
                      <th className="px-5 py-2 text-left font-normal">PAN</th>
                      <th className="px-5 py-2 text-left font-normal">GSTIN</th>
                      <th className="px-5 py-2 text-right font-normal">Exposure</th>
                      <th className="px-5 py-2 text-right font-normal">Terms</th>
                      <th className="px-5 py-2 text-right font-normal" />
                    </tr>
                  </thead>
                  <tbody>
                    {pageCustomers.map((d) => {
                      const exposure = exposureFor(d.id);
                      return (
                        <tr key={d.id} className="border-b border-border/60">
                          <td className="px-5 py-3 font-medium">{d.name}</td>
                          <td className="px-5 py-3 text-muted-foreground">
                            {d.salesman_name || d.salesman_phone || d.salesman_email ? (
                              <div className="text-xs">
                                {d.salesman_name && <div>{d.salesman_name}</div>}
                                {(d.salesman_phone || d.salesman_email) && (
                                  <div className="text-muted-foreground">
                                    {d.salesman_phone && <span>{d.salesman_phone} </span>}
                                    {d.salesman_email && <span>{d.salesman_email}</span>}
                                  </div>
                                )}
                              </div>
                            ) : (
                              "\u2014"
                            )}
                          </td>
                          <td className="px-5 py-3 text-muted-foreground">{d.industry ?? "—"}</td>
                          <td className="px-5 py-3 text-xs font-mono text-muted-foreground">
                            {d.panCardNo ?? d.pan_card_no ?? "—"}
                          </td>
                          <td className="px-5 py-3 text-xs font-mono text-muted-foreground">
                            {d.gstin ?? "—"}
                          </td>
                          <td className="px-5 py-3 text-right num">{fmtMoney(exposure)}</td>
                          <td className="px-5 py-3 text-right text-muted-foreground">
                            {formatPaymentTerms({
                              paymentTermsType: d.paymentTermsType ?? d.payment_terms_type,
                              advancePct: d.advancePct ?? d.advance_pct,
                              paymentTermsDays: d.payment_terms_days ?? d.paymentTermsDays,
                              paymentTerms: d.payment_terms ?? d.paymentTerms,
                            })}
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            <button
                              onClick={() => setViewing(d)}
                              className="rounded-md border border-border px-3 py-1 text-xs hover:border-primary hover:text-primary"
                            >
                              View
                            </button>
                            {isAdmin && (
                              <button
                                onClick={() => setEditing(d)}
                                className="ml-2 rounded-md border border-border px-3 py-1 text-xs hover:border-primary hover:text-primary"
                              >
                                Edit
                              </button>
                            )}
                            {isAdmin && (
                              <button
                                onClick={() => setDeleting(d)}
                                className="ml-2 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:border-destructive hover:text-destructive"
                                aria-label={`Delete ${d.name}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="mt-4 flex flex-col gap-3 border-t border-border pt-4 text-sm sm:flex-row sm:items-center sm:justify-between">
                <div className="text-muted-foreground">
                  Showing {(currentPage - 1) * pageSize + 1}–
                  {Math.min(currentPage * pageSize, filteredCustomers.length)} of{" "}
                  {filteredCustomers.length}
                </div>
                <div className="flex items-center justify-between gap-3 sm:justify-end">
                  <label className="flex items-center gap-2 text-muted-foreground">
                    Rows
                    <select
                      value={pageSize}
                      onChange={(event) => setPageSize(Number(event.target.value))}
                      className={`${selectBase} w-auto py-1`}
                      aria-label="Rows per page"
                    >
                      {[10, 25, 50].map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setPage(Math.max(1, currentPage - 1))}
                      disabled={currentPage <= 1}
                      aria-label="Previous page"
                      className="rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <span className="min-w-16 text-center text-xs text-muted-foreground">
                      Page {currentPage} of {totalPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPage(Math.min(totalPages, currentPage + 1))}
                      disabled={currentPage >= totalPages}
                      aria-label="Next page"
                      className="rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </Card>
      </div>

      {open && (
        <DebtorModal
          userId={userId}
          onClose={() => setOpen(false)}
          onSaved={() => invalidateCustomerQueries(qc)}
        />
      )}
      {editing && (
        <DebtorModal
          debtor={editing}
          userId={userId}
          onClose={() => setEditing(null)}
          onSaved={() => invalidateCustomerQueries(qc)}
        />
      )}
      {viewing && (
        <DebtorDetailModal
          debtor={viewing}
          exposure={exposureFor(viewing.id)}
          onClose={() => setViewing(null)}
        />
      )}
      {deleting && (
        <CascadeDeleteDialog
          kind="customer"
          name={deleting.name}
          pending={remove.isPending}
          onConfirm={() => remove.mutate(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

type CustomerAddr = { label: string; address: string; city: string; state: string; pin: string };

function emptyAddr(): CustomerAddr {
  return { label: "", address: "", city: "", state: "", pin: "" };
}

function toAddressList(v: any): CustomerAddr[] {
  if (!v) return [];
  const arr = Array.isArray(v) ? v : [v];
  const out: CustomerAddr[] = [];
  for (const e of arr) {
    if (typeof e === "string") {
      if (e.trim()) out.push({ ...emptyAddr(), address: e.trim() });
    } else if (e && typeof e === "object") {
      const addr = e.address ?? e.address_line ?? "";
      const city = e.city ?? "";
      const state = e.state ?? e.country ?? "";
      const pin = e.postalCode ?? e.postal_code ?? e.pin ?? e.pincode ?? e.zip ?? "";
      const hasAny =
        (typeof addr === "string" && addr.trim()) ||
        (typeof city === "string" && city.trim()) ||
        (typeof state === "string" && String(state).trim()) ||
        String(pin ?? "").trim();
      if (hasAny)
        out.push({
          label: e.label ?? "",
          address: typeof addr === "string" ? addr.trim() : "",
          city: typeof city === "string" ? city.trim() : "",
          state: state != null ? String(state).trim() : "",
          pin: pin != null ? String(pin).trim() : "",
        });
    }
  }
  return out;
}

function formatAddr(a: { address: string; city: string; state: string; pin: string }): string {
  return [a.address, a.city, a.state, a.pin].filter(Boolean).join(", ");
}

function addressesFromDebtor(debtor: any, kind: "billing" | "shipping"): CustomerAddr[] {
  if (!debtor) return [emptyAddr()];
  const list =
    kind === "billing"
      ? (debtor.billing_addresses ?? debtor.billingAddresses ?? null)
      : (debtor.shipping_addresses ?? debtor.shippingAddresses ?? null);
  const norm = toAddressList(list);
  if (norm.length) {
    // Migrate legacy top-level City/State/PIN into the first address for old records
    if (kind === "billing" && !norm[0].city && !norm[0].state && !norm[0].pin) {
      const c = debtor.city ?? "";
      const s = debtor.country ?? "";
      const p = debtor.postal_code ?? debtor.postalCode ?? "";
      if (c || s || p)
        norm[0] = {
          ...norm[0],
          city: String(c ?? ""),
          state: String(s ?? ""),
          pin: String(p ?? ""),
        };
    }
    return norm;
  }
  // Legacy single-address fallback
  const single =
    kind === "billing"
      ? (debtor.billing_address ?? debtor.address_line ?? "")
      : (debtor.shipping_address ?? "");
  const city = kind === "billing" ? (debtor.city ?? "") : "";
  const state = kind === "billing" ? (debtor.country ?? "") : "";
  const pin = kind === "billing" ? (debtor.postal_code ?? debtor.postalCode ?? "") : "";
  if (single || city || state || pin)
    return [
      {
        label: "",
        address: String(single ?? ""),
        city: String(city ?? ""),
        state: String(state ?? ""),
        pin: String(pin ?? ""),
      },
    ];
  return [emptyAddr()];
}

function DebtorModal({
  debtor,
  userId,
  onClose,
  onSaved,
}: {
  debtor?: any;
  userId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = !!debtor;
  // "Same as billing" tickbox: when on, the shipping section is hidden and
  // the billing addresses are copied to shipping on save.
  const [sameAsBilling, setSameAsBilling] = useState(() => {
    const ship = addressesFromDebtor(debtor, "shipping");
    return !ship.some((a) => a.address.trim() || a.city.trim() || a.state.trim() || a.pin.trim());
  });
  const [form, setForm] = useState({
    name: debtor?.name ?? "",
    industry: debtor?.industry ?? "",
    customer_type: debtor?.customerType ?? (debtor as any)?.customer_type ?? "",
    ...toTermsFormFields(debtor),
    gstin: debtor?.gstin ?? "",
    panCardNo: debtor?.panCardNo ?? debtor?.pan_card_no ?? "",
    country: countryValue(debtor?.country),
    billing_addresses: addressesFromDebtor(debtor, "billing"),
    shipping_addresses: addressesFromDebtor(debtor, "shipping"),
    credit_limit: debtor?.creditLimit ?? debtor?.credit_limit ?? "",
    enforce_credit_limit: (() => {
      const v = debtor?.enforceCreditLimit ?? debtor?.enforce_credit_limit;
      if (v === undefined || v === null || v === "") {
        const lim = Number(debtor?.creditLimit ?? debtor?.credit_limit ?? NaN);
        return Number.isFinite(lim) && lim > 0 ? true : true;
      }
      return v === true || v === "true" || v === 1 || v === "1";
    })(),
    phone: debtor?.phone ?? "",
    website: debtor?.website ?? "",
    contact_name: debtor?.contact_name ?? "",
    contact_email: debtor?.contact_email ?? "",
    reminders_disabled: debtor?.reminders_disabled ?? false,
    contact_designation: debtor?.contact_designation ?? "",
    contact_phone: debtor?.contact_phone ?? "",
    salesman_name: debtor?.salesman_name ?? "",
    salesman_phone: debtor?.salesman_phone ?? "",
    salesman_email: debtor?.salesman_email ?? "",
  });
  const [gstDocs, setGstDocs] = useState<DocMeta[]>(() => {
    const all = (debtor?.documents ?? []) as DocMeta[];
    // Backward compat: old combined uploads have no category — keep them under GST
    // so they stay visible; re-saving tags them correctly.
    return all.filter((d: any) => {
      const c = (d as any)?.category;
      if (c === "pan") return false;
      if (c === "gst") return true;
      // Fallback for legacy docs: infer from storage path, default to GST.
      const p = String(d?.path ?? "").toLowerCase();
      if (p.includes("/pan/") || p.includes("pan")) return false;
      return true;
    });
  });
  const [panDocs, setPanDocs] = useState<DocMeta[]>(() => {
    const all = (debtor?.documents ?? []) as DocMeta[];
    return all.filter((d: any) => {
      const c = (d as any)?.category;
      if (c === "pan") return true;
      if (c === "gst") return false;
      const p = String(d?.path ?? "").toLowerCase();
      return p.includes("/pan/") || p.includes("pan");
    });
  });
  const [gstFetching, setGstFetching] = useState(false);
  const [gstLastFetched, setGstLastFetched] = useState<string>("");

  // Fetch customer details from GST API when the user clicks the search button.
  const fetchGstDetails = async () => {
    const gstin = form.gstin.trim().toUpperCase();
    if (!gstin) {
      toast.error("Please enter a GSTIN");
      return;
    }
    if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gstin)) {
      toast.error("Invalid GSTIN format");
      return;
    }
    if (gstin === gstLastFetched) return;
    setGstFetching(true);
    try {
      const data = await api.debtors.gstFetch(gstin);
      setGstLastFetched(gstin);
      // PAN is embedded in GSTIN: characters 3-12 (0-indexed 2 to 11).
      const panFromGstin = gstin.slice(2, 12);
      // Derive city/state from the GST API response where available.
      const stateFromGst = data.state || null;
      const cityFromGst = data.city || null;
      const pincodeFromGst = data.pincode || null;
      const addressFromGst = data.address || null;
      setForm((prev) => ({
        ...prev,
        name: data.legalName || data.tradeName || prev.name,
        panCardNo: panFromGstin || prev.panCardNo,
        gstin,
        billing_addresses: prev.billing_addresses.map((a) => ({
          ...a,
          address: addressFromGst || a.address,
          city: cityFromGst || a.city,
          state: stateFromGst || a.state,
          postalCode: pincodeFromGst || a.pin,
        })),
        shipping_addresses: sameAsBilling
          ? prev.billing_addresses.map((a) => ({
              ...a,
              address: addressFromGst || a.address,
              city: cityFromGst || a.city,
              state: stateFromGst || a.state,
              postalCode: pincodeFromGst || a.pin,
            }))
          : prev.shipping_addresses.map((a) => ({
              ...a,
              address: addressFromGst || a.address,
              city: cityFromGst || a.city,
              state: stateFromGst || a.state,
              postalCode: pincodeFromGst || a.pin,
            })),
      }));
      toast.success("Customer details fetched from GSTIN");
    } catch (e: any) {
      toast.error(e instanceof Error ? e.message : "GST lookup failed");
    } finally {
      setGstFetching(false);
    }
  };
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });
  // Approved terms for this debtor (edit mode only). When terms exist, they
  // own the payment configuration and the legacy single-term fields hide.
  const termsQ = useQuery({
    queryKey: ["debtor-terms", (debtor as any)?.id ?? "new"],
    queryFn: () => api.debtors.terms.list((debtor as any).id),
    enabled: isEdit && !!(debtor as any)?.id,
  });
  const hasTerms = (termsQ.data ?? []).length > 0;
  // Payload builder shared by manual save and auto-save drafts: throws while
  // the form is not yet submittable (auto-save treats that as "browser only").
  const buildDebtorPayload = () => {
    if (!form.name.trim()) throw new Error("Name is required");
    if (!form.industry.trim()) throw new Error("Industry is required");
    if (!form.customer_type) throw new Error("Customer type is required");
    if (!form.website.trim()) throw new Error("Website is required");
    if (form.website.length > 255) throw new Error("Website too long");
    if (!form.phone.trim()) throw new Error("Phone is required");
    if (!form.gstin.trim()) throw new Error("GSTIN is required");
    if (!form.panCardNo.trim()) throw new Error("PAN card number is required");
    if (!String(form.credit_limit ?? "").trim()) throw new Error("Credit limit is required");
    const creditN = Number(form.credit_limit);
    if (!Number.isFinite(creditN) || creditN < 0)
      throw new Error("Credit limit must be zero or more");
    const creditLimit = creditN;
    if (!form.contact_name.trim()) throw new Error("Contact name is required");
    if (!form.contact_email.trim()) throw new Error("Contact email is required");
    if (!/^\S+@\S+\.\S+$/.test(form.contact_email)) throw new Error("Invalid contact email");
    if (!form.contact_designation.trim()) throw new Error("Contact designation is required");
    if (!form.contact_phone.trim()) throw new Error("Contact phone is required");
    if (!form.salesman_name.trim()) throw new Error("Salesman name is required");
    if (!form.salesman_phone.trim()) throw new Error("Salesman phone is required");
    if (!form.salesman_email.trim()) throw new Error("Salesman email is required");
    if (!/^\S+@\S+\.\S+$/.test(form.salesman_email)) throw new Error("Invalid salesman email");
    const cleanBilling = form.billing_addresses
      .map((a) => ({
        label: a.label.trim() || null,
        address: a.address.trim(),
        city: a.city.trim() || null,
        state: resolveStandardState(a.state.trim()) ?? (a.state.trim() || null),
        postalCode: a.pin.trim() || null,
      }))
      .filter((a) => a.address && a.city && a.state && a.postalCode);
    const cleanShipping = sameAsBilling
      ? cleanBilling.map((a) => ({ ...a }))
      : form.shipping_addresses
          .map((a) => ({
            label: a.label.trim() || null,
            address: a.address.trim(),
            city: a.city.trim() || null,
            state: resolveStandardState(a.state.trim()) ?? (a.state.trim() || null),
            postalCode: a.pin.trim() || null,
          }))
          .filter((a) => a.address && a.city && a.state && a.postalCode);
    if (cleanBilling.length === 0)
      throw new Error("At least one complete billing address is required");
    if (!sameAsBilling && cleanShipping.length === 0)
      throw new Error("At least one complete shipping address is required");
    const termsPayload = toTermsPayload(form);
    // Delivery-based terms always carry 0 balance days (toPayload enforces
    // it) — the due date is the invoice date entered by the user.
    const CUSTOMER_TYPE_MAP: Record<string, string | null> = {
      "": null,
      mrp: null,
      ecommerce: null,
      retailer: "Retailer",
      distributor: "Distributor",
      flexible: null,
    };
    const payload = {
      name: form.name.trim(),
      industry: form.industry || null,
      customerType: CUSTOMER_TYPE_MAP[form.customer_type] ?? null,
      ...termsPayload,
      gstin: form.gstin || null,
      panCardNo: form.panCardNo || null,
      billingAddress: cleanBilling.length
        ? [
            cleanBilling[0].address,
            cleanBilling[0].city,
            cleanBilling[0].state,
            cleanBilling[0].postalCode,
          ]
            .filter(Boolean)
            .join(", ")
        : null,
      shippingAddress: cleanShipping.length
        ? [
            cleanShipping[0].address,
            cleanShipping[0].city,
            cleanShipping[0].state,
            cleanShipping[0].postalCode,
          ]
            .filter(Boolean)
            .join(", ")
        : null,
      billingAddresses: cleanBilling.length ? cleanBilling : null,
      shippingAddresses: cleanShipping.length ? cleanShipping : null,
      city: cleanBilling[0]?.city || null,
      country: form.country || DEFAULT_COUNTRY,
      postalCode: cleanBilling[0]?.postalCode || null,
      creditLimit,
      enforceCreditLimit: !!form.enforce_credit_limit,
      phone: form.phone || null,
      website: form.website || null,
      contactName: form.contact_name || null,
      contactEmail: form.contact_email || null,
      remindersDisabled: form.reminders_disabled,
      contactDesignation: form.contact_designation || null,
      contactPhone: form.contact_phone || null,
      salesmanName: form.salesman_name || null,
      salesmanPhone: form.salesman_phone || null,
      salesmanEmail: form.salesman_email || null,
      documents: [
        ...gstDocs.map((d) => ({ ...d, category: "gst" })),
        ...panDocs.map((d) => ({ ...d, category: "pan" })),
      ],
    };
    return payload;
  };

  // Auto-save: browser mirror (crash safety) + one server record when the
  // buffered state is already submittable. Cleared on manual save.
  const debtorDraft = useFormDraft({
    key: isEdit && (debtor as any)?.id ? `debtor:${(debtor as any).id}` : "debtor:new",
    data: { form, sameAsBilling, gstDocs, panDocs },
    isEmpty: (d) =>
      !(d.form as any).name?.trim() &&
      !(d.form as any).phone?.trim() &&
      !(d.form as any).contact_name?.trim() &&
      !(d.form as any).contact_email?.trim() &&
      (d.gstDocs ?? []).length === 0 &&
      (d.panDocs ?? []).length === 0,
    getServerPayload: () => {
      try {
        return buildDebtorPayload();
      } catch {
        return null;
      }
    },
    createServerDraft: (p) => api.debtors.create(p),
    serverEnabled: !isEdit,
  });

  const save = useMutation({
    mutationFn: async () => {
      const payload = buildDebtorPayload();
      if (isEdit && debtor) {
        await api.debtors.update(debtor.id, payload);
      } else {
        await api.debtors.create(payload);
      }
    },
    onSuccess: () => {
      debtorDraft.clear();
      onSaved();
      toast.success(isEdit ? "Customer updated" : "Customer added");
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-border bg-card shadow-vault"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-card px-5 py-3">
          <h3 className="font-display text-lg">{isEdit ? "Edit customer" : "Add customer"}</h3>
          <button onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 pt-4">
          <DraftResumeBanner
            draft={debtorDraft}
            label="Unsaved customer found"
            onApply={(d) => {
              setForm(d.form);
              setSameAsBilling(!!d.sameAsBilling);
              setGstDocs(d.gstDocs ?? []);
              setPanDocs(d.panDocs ?? []);
            }}
          />
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
          className="space-y-5 p-5"
        >
          <Section title="Company">
            <div className="grid gap-3 md:grid-cols-2">
              <L label="Name *">
                <input
                  required
                  maxLength={200}
                  className={inputBase}
                  value={form.name}
                  onChange={set("name")}
                />
              </L>
              <L label="Industry">
                <input
                  maxLength={100}
                  className={inputBase}
                  value={form.industry}
                  onChange={set("industry")}
                />
              </L>
              <L label="Price Tier">
                <select
                  className={selectBase}
                  value={form.customer_type}
                  onChange={(e) => setForm({ ...form, customer_type: e.target.value })}
                >
                  {PRICE_TIERS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </L>
              <L label="Website">
                <input
                  type="url"
                  maxLength={255}
                  placeholder="https://"
                  className={inputBase}
                  value={form.website}
                  onChange={set("website")}
                />
              </L>
              <L label="Phone">
                <input
                  maxLength={40}
                  className={inputBase}
                  value={form.phone}
                  onChange={set("phone")}
                />
              </L>
              <L label="Country">
                <select
                  className={selectBase}
                  value={form.country}
                  onChange={(e) => setForm({ ...form, country: e.target.value })}
                >
                  {COUNTRIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </L>
              <L label="GSTIN (for E-Way Bill)">
                <div className="flex items-center gap-2">
                  <input
                    maxLength={15}
                    className={inputBase}
                    placeholder="15-digit GSTIN"
                    value={form.gstin}
                    onChange={set("gstin")}
                  />
                  <button
                    type="button"
                    onClick={fetchGstDetails}
                    disabled={gstFetching}
                    className="rounded-md border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
                  >
                    {gstFetching ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Search className="h-4 w-4" />
                    )}
                  </button>
                </div>
                <p className="text-[10px] text-muted-foreground mt-1">
                  Enter a valid 15-digit GSTIN and click search to auto-fill name, PAN, address, state and PIN.
                </p>
              </L>
              <L label="PAN Card No">
                <input
                  maxLength={10}
                  className={inputBase}
                  placeholder="10-character PAN"
                  value={form.panCardNo}
                  onChange={set("panCardNo")}
                />
              </L>
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <DocumentUploader
                userId={userId}
                scope="customers/gst"
                docs={gstDocs}
                onChange={setGstDocs}
                label="GST certificate"
                hint="Upload GST certificate (PDF/JPG/PNG, max 15 MB each)."
              />
              <DocumentUploader
                userId={userId}
                scope="customers/pan"
                docs={panDocs}
                onChange={setPanDocs}
                label="PAN card"
                hint="Upload PAN card (PDF/JPG/PNG, max 15 MB each)."
              />
            </div>
          </Section>

          <Section
            title="Billing addresses"
            action={
              <button
                type="button"
                title="Add billing address"
                onClick={() =>
                  setForm({
                    ...form,
                    billing_addresses: [...form.billing_addresses, emptyAddr()],
                  })
                }
                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:border-primary hover:text-primary"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            }
          >
            <div className="grid gap-3">
              {form.billing_addresses.map((a, i) => (
                <div key={i} className="rounded-md border border-border/60 p-2">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[10px] uppercase tracking-widest text-muted-foreground">
                      Billing address {i + 1}
                    </span>
                    {form.billing_addresses.length > 1 && (
                      <button
                        type="button"
                        title="Remove"
                        onClick={() =>
                          setForm({
                            ...form,
                            billing_addresses: form.billing_addresses.filter((_, j) => j !== i),
                          })
                        }
                        className="rounded p-1 text-muted-foreground hover:text-destructive"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="grid gap-2">
                    <input
                      maxLength={60}
                      className={inputBase}
                      value={a.label}
                      onChange={(e) => {
                        const next = [...form.billing_addresses];
                        next[i] = { ...next[i], label: e.target.value };
                        setForm({ ...form, billing_addresses: next });
                      }}
                      placeholder="Label — e.g. HQ, Branch, Warehouse 1"
                    />
                    <textarea
                      rows={2}
                      maxLength={500}
                      className={textareaBase}
                      value={a.address}
                      onChange={(e) => {
                        const next = [...form.billing_addresses];
                        next[i] = { ...next[i], address: e.target.value };
                        setForm({ ...form, billing_addresses: next });
                      }}
                      placeholder="Street, building, landmarks…"
                    />
                    <div className="grid gap-2 md:grid-cols-3">
                      <StateSelect
                        value={resolveStandardState(a.state) ?? a.state}
                        onChange={(v) => {
                          const next = [...form.billing_addresses];
                          next[i] = {
                            ...next[i],
                            state: v,
                            city: v === next[i].state ? next[i].city : "",
                          };
                          setForm({ ...form, billing_addresses: next });
                        }}
                        placeholder="Select state…"
                      />
                      <CitySelect
                        stateValue={resolveStandardState(a.state) ?? a.state}
                        value={a.city}
                        onChange={(v) => {
                          const next = [...form.billing_addresses];
                          next[i] = {
                            ...next[i],
                            city: v,
                            state: next[i].state || stateForCity(v) || "",
                          };
                          setForm({ ...form, billing_addresses: next });
                        }}
                        placeholder={
                          (resolveStandardState(a.state) ?? a.state)
                            ? "Select city…"
                            : "Select a state first…"
                        }
                      />
                      <input
                        maxLength={20}
                        className={inputBase}
                        value={a.pin}
                        onChange={(e) => {
                          const next = [...form.billing_addresses];
                          next[i] = { ...next[i], pin: e.target.value };
                          setForm({ ...form, billing_addresses: next });
                        }}
                        placeholder="PIN / Postal code"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <Section
            title="Shipping addresses"
            action={
              <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={sameAsBilling}
                    onChange={(e) => setSameAsBilling(e.target.checked)}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  Same as billing address
                </label>
                {!sameAsBilling && (
                  <button
                    type="button"
                    title="Add shipping address"
                    onClick={() =>
                      setForm({
                        ...form,
                        shipping_addresses: [...form.shipping_addresses, emptyAddr()],
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:border-primary hover:text-primary"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </button>
                )}
              </div>
            }
          >
            {sameAsBilling ? (
              <div className="grid gap-3">
                {form.billing_addresses.map((a, i) => (
                  <div key={i} className="rounded-md border border-border/60 bg-muted/30 p-2">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[10px] uppercase tracking-widest text-muted-foreground">
                        Shipping address {i + 1} — same as billing
                      </span>
                    </div>
                    <div className="grid gap-2">
                      <input
                        readOnly
                        tabIndex={-1}
                        className={`${inputBase} bg-muted/40 text-muted-foreground`}
                        value={a.label}
                        placeholder="Label — e.g. HQ, Branch, Warehouse 1"
                      />
                      <textarea
                        readOnly
                        tabIndex={-1}
                        rows={2}
                        className={`${textareaBase} bg-muted/40 text-muted-foreground`}
                        value={formatAddr(a)}
                        placeholder="Fill the billing address above — it appears here automatically"
                      />
                    </div>
                  </div>
                ))}
                <p className="text-[11px] text-muted-foreground">
                  Same as billing — editing a billing address updates shipping automatically. Untick
                  to enter separate delivery locations.
                </p>
              </div>
            ) : (
              <div className="grid gap-3">
                {form.shipping_addresses.map((a, i) => (
                  <div key={i} className="rounded-md border border-border/60 p-2">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[10px] uppercase tracking-widest text-muted-foreground">
                        Shipping address {i + 1}
                      </span>
                      {form.shipping_addresses.length > 1 && (
                        <button
                          type="button"
                          title="Remove"
                          onClick={() =>
                            setForm({
                              ...form,
                              shipping_addresses: form.shipping_addresses.filter((_, j) => j !== i),
                            })
                          }
                          className="rounded p-1 text-muted-foreground hover:text-destructive"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="grid gap-2">
                      <input
                        maxLength={60}
                        className={inputBase}
                        value={a.label}
                        onChange={(e) => {
                          const next = [...form.shipping_addresses];
                          next[i] = { ...next[i], label: e.target.value };
                          setForm({ ...form, shipping_addresses: next });
                        }}
                        placeholder="Label — e.g. Godown, Site, Store 2"
                      />
                      <textarea
                        rows={2}
                        maxLength={500}
                        className={textareaBase}
                        value={a.address}
                        onChange={(e) => {
                          const next = [...form.shipping_addresses];
                          next[i] = { ...next[i], address: e.target.value };
                          setForm({ ...form, shipping_addresses: next });
                        }}
                        placeholder="Separate delivery address — leave blank to use billing address"
                      />
                      <div className="grid gap-2 md:grid-cols-3">
                        <StateSelect
                          value={resolveStandardState(a.state) ?? a.state}
                          onChange={(v) => {
                            const next = [...form.shipping_addresses];
                            next[i] = {
                              ...next[i],
                              state: v,
                              city: v === next[i].state ? next[i].city : "",
                            };
                            setForm({ ...form, shipping_addresses: next });
                          }}
                          placeholder="Select state…"
                        />
                        <CitySelect
                          stateValue={resolveStandardState(a.state) ?? a.state}
                          value={a.city}
                          onChange={(v) => {
                            const next = [...form.shipping_addresses];
                            next[i] = {
                              ...next[i],
                              city: v,
                              state: next[i].state || stateForCity(v) || "",
                            };
                            setForm({ ...form, shipping_addresses: next });
                          }}
                          placeholder={
                            (resolveStandardState(a.state) ?? a.state)
                              ? "Select city…"
                              : "Select a state first…"
                          }
                        />
                        <input
                          maxLength={20}
                          className={inputBase}
                          value={a.pin}
                          onChange={(e) => {
                            const next = [...form.shipping_addresses];
                            next[i] = { ...next[i], pin: e.target.value };
                            setForm({ ...form, shipping_addresses: next });
                          }}
                          placeholder="PIN / Postal code"
                        />
                      </div>
                    </div>
                  </div>
                ))}
                {form.shipping_addresses.length === 1 && !form.shipping_addresses[0].address && (
                  <p className="text-[11px] text-muted-foreground">
                    Leave blank to use the billing address. Use <Plus className="inline h-3 w-3" />{" "}
                    Add to save multiple delivery locations.
                  </p>
                )}
              </div>
            )}
          </Section>

          <Section title="Primary contact">
            <div className="grid gap-3 md:grid-cols-2">
              <L label="Contact name">
                <input
                  maxLength={120}
                  className={inputBase}
                  value={form.contact_name}
                  onChange={set("contact_name")}
                />
              </L>
              <L label="Designation">
                <input
                  maxLength={120}
                  className={inputBase}
                  value={form.contact_designation}
                  onChange={set("contact_designation")}
                />
              </L>
              <L label="Email">
                <input
                  type="email"
                  maxLength={255}
                  className={inputBase}
                  value={form.contact_email}
                  onChange={set("contact_email")}
                />
              </L>
              <L label="Phone">
                <input
                  maxLength={40}
                  className={inputBase}
                  value={form.contact_phone}
                  onChange={set("contact_phone")}
                />
              </L>
            </div>
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1 accent-primary"
                checked={!!form.reminders_disabled}
                onChange={(e) => setForm({ ...form, reminders_disabled: e.target.checked })}
              />
              <span>
                Turn off payment reminders for this customer
                <span className="block text-xs text-muted-foreground">
                  Internal alerts and admin emails will continue.
                </span>
              </span>
            </label>
          </Section>

          <Section title="Assigned salesman">
            <div className="grid gap-3 md:grid-cols-2">
              <L label="Salesman name">
                <input
                  maxLength={120}
                  className={inputBase}
                  value={form.salesman_name}
                  onChange={set("salesman_name")}
                />
              </L>
              <L label="Salesman phone">
                <input
                  maxLength={40}
                  className={inputBase}
                  value={form.salesman_phone}
                  onChange={set("salesman_phone")}
                />
              </L>
              <L label="Salesman email">
                <input
                  type="email"
                  maxLength={255}
                  className={inputBase}
                  value={form.salesman_email}
                  onChange={set("salesman_email")}
                />
              </L>
            </div>
          </Section>

          <Section title="Credit limit">
            <div className="flex flex-col gap-2 md:flex-row md:items-end">
              <div className="flex-1">
                <L label="Credit limit (₹) — blank = no limit">
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    className={inputBase}
                    value={form.credit_limit as any}
                    onChange={(e) => setForm({ ...form, credit_limit: e.target.value as any })}
                    placeholder="e.g. 500000"
                  />
                </L>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-primary"
                  checked={!!form.enforce_credit_limit}
                  onChange={(e) => setForm({ ...form, enforce_credit_limit: e.target.checked })}
                />
                <span>Enforce — block invoices over limit</span>
              </label>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              When checked, invoices that would push unpaid exposure over the limit are blocked.
              Uncheck to bypass.
            </p>
          </Section>

          <Section title="Payment terms">
            {isEdit && (debtor as any)?.id ? (
              <div className="space-y-3">
                <CustomerTermsManager debtorId={(debtor as any).id} />
                {!hasTerms && (
                  <div className="grid gap-3 md:grid-cols-2">
                    <L label="Terms type (legacy — used until first approved term is added)" full>
                      <PaymentTermsFields
                        type={form.payment_terms_type}
                        advancePct={form.payment_terms_advance_pct}
                        paymentTermsDays={form.payment_terms_days}
                        daysLabel="Net days"
                        onChange={(patch) => setForm({ ...form, ...patch })}
                      />
                    </L>
                  </div>
                )}
                {hasTerms && (
                  <p className="text-[11px] text-muted-foreground">
                    Historic sales orders keep the term snapshot taken at order time.
                  </p>
                )}
              </div>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                <L label="Terms type (becomes the default approved term)" full>
                  <PaymentTermsFields
                    type={form.payment_terms_type}
                    advancePct={form.payment_terms_advance_pct}
                    paymentTermsDays={form.payment_terms_days}
                    daysLabel="Net days"
                    onChange={(patch) => setForm({ ...form, ...patch })}
                  />
                </L>
              </div>
            )}
          </Section>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border px-4 py-2 text-sm"
            >
              Cancel
            </button>
            <button
              disabled={save.isPending}
              className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md disabled:opacity-60"
            >
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />}{" "}
              {isEdit ? "Save changes" : "Create"}
            </button>
          </div>
        </form>
        <style>{`.inp{width:100%;background:var(--color-input);border:1px solid var(--color-border);color:var(--color-foreground);border-radius:6px;padding:.55rem .75rem;font-size:.875rem}.inp:focus{outline:none;border-color:var(--color-primary);box-shadow:0 0 0 3px color-mix(in oklab,var(--color-primary) 25%,transparent)}`}</style>
      </div>
    </div>
  );
}

function DebtorDetailModal({
  debtor,
  exposure,
  onClose,
}: {
  debtor: any;
  exposure: number;
  onClose: () => void;
}) {
  const billingList = (() => {
    const l = toAddressList(debtor.billing_addresses ?? debtor.billingAddresses);
    if (l.length) return l.map((a) => a);
    const singleAddr = String(debtor.billing_address ?? debtor.address_line ?? "");
    const c = String(debtor.city ?? "");
    const s = String(debtor.country ?? "");
    const p = String(debtor.postal_code ?? debtor.postalCode ?? "");
    if (singleAddr || c || s || p)
      return [{ label: "", address: singleAddr, city: c, state: s, pin: p }];
    return [];
  })();
  const shippingList = (() => {
    const l = toAddressList(debtor.shipping_addresses ?? debtor.shippingAddresses);
    if (l.length) return l.map((a) => a);
    const singleAddr = String(debtor.shipping_address ?? "");
    if (singleAddr) return [{ label: "", address: singleAddr, city: "", state: "", pin: "" }];
    return [];
  })();
  const creditLimitVal = debtor.creditLimit ?? debtor.credit_limit ?? null;
  const enforceVal = debtor.enforceCreditLimit ?? debtor.enforce_credit_limit ?? false;
  const enforceOn =
    enforceVal === true || enforceVal === "true" || enforceVal === 1 || enforceVal === "1";
  const termsQ = useQuery({
    queryKey: ["debtor-terms", debtor?.id ?? "none"],
    queryFn: () => api.debtors.terms.list(debtor.id),
    enabled: !!debtor?.id,
  });
  const terms: any[] = termsQ.data ?? [];
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-card shadow-vault"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-card px-5 py-3">
          <h3 className="font-display text-lg">{debtor.name}</h3>
          <button onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-4 p-5 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <D label="Industry" value={debtor.industry ?? "—"} />
            <D
              label="Payment terms"
              value={formatPaymentTerms({
                paymentTermsType: debtor.paymentTermsType ?? debtor.payment_terms_type,
                advancePct: debtor.advancePct ?? debtor.advance_pct,
                paymentTermsDays: debtor.payment_terms_days ?? debtor.paymentTermsDays,
                paymentTerms: debtor.payment_terms ?? debtor.paymentTerms,
              })}
            />
            <D label="Open exposure" value={<span className="num">{fmtMoney(exposure)}</span>} />
            <D
              label="Credit limit"
              value={
                creditLimitVal == null || creditLimitVal === ""
                  ? "—"
                  : `${fmtMoney(Number(creditLimitVal))}${enforceOn ? "" : " (bypassed)"}`
              }
            />
            <D label="PAN" value={debtor.panCardNo ?? debtor.pan_card_no ?? "—"} />
            <D label="GSTIN" value={debtor.gstin ?? "—"} />
            <D label="Country" value={countryValue(debtor.country)} />
            <D label="Website" value={debtor.website ?? "—"} />
            <D label="Phone" value={debtor.phone ?? "—"} />
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <div className="text-xs uppercase tracking-widest text-muted-foreground mb-1">
                GST certificate
              </div>
              <DocumentList
                docs={((debtor.documents ?? []) as DocMeta[]).filter((d: any) => {
                  const c = (d as any)?.category;
                  if (c === "gst") return true;
                  if (c === "pan") return false;
                  const p = String(d?.path ?? "").toLowerCase();
                  return !(p.includes("/pan/") || p.includes("pan"));
                })}
              />
            </div>
            <div>
              <div className="text-xs uppercase tracking-widest text-muted-foreground mb-1">
                PAN card
              </div>
              <DocumentList
                docs={((debtor.documents ?? []) as DocMeta[]).filter((d: any) => {
                  const c = (d as any)?.category;
                  if (c === "pan") return true;
                  if (c === "gst") return false;
                  const p = String(d?.path ?? "").toLowerCase();
                  return p.includes("/pan/") || p.includes("pan");
                })}
              />
            </div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-widest text-muted-foreground mb-1">
              Approved terms ({terms.filter((t) => t.isActive !== false).length})
            </div>
            {termsQ.isLoading ? (
              <div className="text-sm text-muted-foreground">Loading…</div>
            ) : terms.length === 0 ? (
              <div className="text-sm">
                {formatPaymentTerms({
                  paymentTermsType: debtor.paymentTermsType ?? debtor.payment_terms_type,
                  advancePct: debtor.advancePct ?? debtor.advance_pct,
                  paymentTermsDays: debtor.payment_terms_days ?? debtor.paymentTermsDays,
                  paymentTerms: debtor.payment_terms ?? debtor.paymentTerms,
                })}
              </div>
            ) : (
              <div className="space-y-1.5">
                {terms.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-md border border-border/60 px-2.5 py-1.5 text-sm"
                  >
                    <div>
                      {t.name}
                      {t.isDefault && (
                        <span className="ml-1 text-[10px] uppercase tracking-widest text-primary">
                          · default
                        </span>
                      )}
                      {t.isActive === false && (
                        <span className="ml-1 text-[10px] uppercase tracking-widest text-muted-foreground">
                          · inactive
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {(() => {
                        const adv = Number(t.advancePct ?? 0) || 0;
                        const days = Number(t.balanceDueDays ?? 0) || 0;
                        const base =
                          adv >= 100
                            ? "100% Advance"
                            : adv > 0
                              ? `${adv}% Advance + Balance ${days > 0 ? `Net ${days}` : "before dispatch"}`
                              : days > 0
                                ? `Net ${days}`
                                : "No advance";
                        return base;
                      })()}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <div className="text-xs uppercase tracking-widest text-muted-foreground mb-1">
              Billing addresses ({billingList.length || 0})
            </div>
            {billingList.length === 0 ? (
              <div className="text-sm">—</div>
            ) : (
              <div className="space-y-1.5">
                {billingList.map((a, i) => (
                  <div key={i} className="rounded-md border border-border/60 px-2.5 py-1.5 text-sm">
                    {a.label && (
                      <div className="text-[10px] uppercase tracking-widest text-primary">
                        {a.label}
                      </div>
                    )}
                    <div>{formatAddr(a) || "—"}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <div className="text-xs uppercase tracking-widest text-muted-foreground mb-1">
              Shipping addresses ({shippingList.length || 0})
            </div>
            {shippingList.length === 0 ? (
              <div className="text-sm">—</div>
            ) : (
              <div className="space-y-1.5">
                {shippingList.map((a, i) => (
                  <div key={i} className="rounded-md border border-border/60 px-2.5 py-1.5 text-sm">
                    {a.label && (
                      <div className="text-[10px] uppercase tracking-widest text-primary">
                        {a.label}
                      </div>
                    )}
                    <div>{formatAddr(a) || "—"}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <D label="Contact name" value={debtor.contact_name ?? "—"} />
            <D label="Designation" value={debtor.contact_designation ?? "—"} />
            <D label="Contact email" value={debtor.contact_email ?? "—"} />
            <D label="Payment reminders" value={debtor.reminders_disabled ? "Off" : "Use company settings"} />
            <D label="Contact phone" value={debtor.contact_phone ?? "—"} />
          </div>
          {(debtor.salesman_name || debtor.salesman_phone || debtor.salesman_email) && (
            <div className="grid grid-cols-2 gap-3">
              <D label="Salesman name" value={debtor.salesman_name ?? "—"} />
              <D label="Salesman phone" value={debtor.salesman_phone ?? "—"} />
              <D label="Salesman email" value={debtor.salesman_email ?? "—"} />
            </div>
          )}
          <div className="flex justify-end border-t border-border pt-3">
            <button onClick={onClose} className="rounded-md border border-border px-4 py-2 text-sm">
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function D({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className="mt-0.5">{value}</div>
    </div>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-xs uppercase tracking-widest text-primary">
        <span>{title}</span>
        {action}
      </div>
      {children}
    </div>
  );
}

function L({
  label,
  full,
  children,
}: {
  label: string;
  full?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className={`block ${full ? "md:col-span-2" : ""}`}>
      <span className="mb-1 block text-xs uppercase tracking-widest text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

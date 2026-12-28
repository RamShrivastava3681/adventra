import { KpiCard as KpiTile } from "@/components/kpi-card";
import { recordViewSearch, useReportRecord } from "@/hooks/useReportRecord";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import api from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { PageHeader, Card, StatusPill, fmtMoney } from "@/components/ledger-ui";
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
import {
  PaymentTermsFields,
  formatPaymentTerms,
  toFormFields as toTermsFormFields,
  toPayload as toTermsPayload,
  type PaymentTermsType,
} from "@/components/payment-terms";
import {
  Plus,
  Loader2,
  Save,
  Trash2,
  X,
  Truck,
  Search,
  ChevronLeft,
  ChevronRight, AlertTriangle, UserCheck, Wallet
} from "lucide-react";
import { CascadeDeleteDialog, summarizeDeleted } from "@/components/cascade-delete-dialog";
import { TableSkeleton } from "@/components/skeletons";
import { useFormDraft, DraftResumeBanner } from "@/lib/form-draft";
import { StateSelect, CitySelect } from "@/components/state-city-select";
import { resolveStandardState, stateForCity } from "@/lib/india-city-state";
import { toast } from "sonner";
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

export const Route = createFileRoute("/app/suppliers")({
  component: SuppliersPage,
  validateSearch: recordViewSearch,
});

// Supplier/vendor master edits feed every purchase form's terms prefill —
// invalidate all derived lists, not just this page (picker keys differ per
// page: suppliers-for-po, suppliers-for-pf, pi-for-vendors, ...).
export function invalidateSupplierQueries(qc: QueryClient) {
  qc.invalidateQueries({
    predicate: (q) => q.queryKey.some((k) => typeof k === "string" && /supplier|vendor/i.test(k)),
  });
}

type SupplierStatus = "prospect" | "active" | "suspended" | "offboarded";

type Supplier = {
  id: string;
  company_name: string;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  industry: string | null;
  address_line: string | null;
  city: string | null;
  state_code?: string | null;
  stateCode?: string | null;
  country: string | null;
  postal_code: string | null;
  gstin: string | null;
  pan_card_no: string | null;
  panCardNo?: string | null;
  bank_holder?: string | null;
  bank_name?: string | null;
  bank_ac_no?: string | null;
  bank_ifsc?: string | null;
  bank_branch?: string | null;
  paymentTermsType?: PaymentTermsType | null;
  payment_terms_type?: PaymentTermsType | null;
  advancePct?: number | null;
  advance_pct?: number | null;
  paymentTermsDays?: number | null;
  payment_terms_days?: number | null;
  paymentTerms?: string | null;
  payment_terms?: string | null;
  status: SupplierStatus;
  notes: string | null;
  created_at: string;
};

type SupplierInvoiceSummary = {
  supplier_id: string | null;
  balance_due: number;
  status: string;
  due_date: string | null;
  activity_date: string | null;
};

type SupplierOrderSummary = {
  supplier_id: string | null;
  status: string;
  order_date: string | null;
  created_at: string | null;
};

const EMPTY_SUPPLIERS: Supplier[] = [];
const EMPTY_SUPPLIER_INVOICES: SupplierInvoiceSummary[] = [];
const EMPTY_SUPPLIER_ORDERS: SupplierOrderSummary[] = [];

function isPurchaseInvoiceOverdue(invoice: SupplierInvoiceSummary): boolean {
  if (!invoice.due_date || invoice.balance_due <= 0 || invoice.status === "paid") return false;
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

const emptyForm = {
  company_name: "",
  contact_name: "",
  contact_email: "",
  contact_phone: "",
  industry: "",
  address_line: "",
  city: "",
  state_code: "",
  country: "",
  postal_code: "",
  gstin: "",
  pan_card_no: "",
  bank_holder: "",
  bank_name: "",
  bank_ac_no: "",
  bank_ifsc: "",
  bank_branch: "",
  status: "prospect" as SupplierStatus,
  ...toTermsFormFields(null),
  notes: "",
};

export function SuppliersPage() {
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [viewing, setViewing] = useState<Supplier | null>(null);
  const [deleting, setDeleting] = useState<Supplier | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const suppliersQ = useQuery({
    queryKey: ["suppliers"],
    queryFn: async () => {
      const data = await api.suppliers.list();
      return (data ?? []).reverse() as Supplier[];
    },
  });

  useReportRecord("/app/suppliers", suppliersQ.data, setViewing);

  const invoicesQ = useQuery({
    queryKey: ["purchase-invoices-by-supplier"],
    queryFn: async () => {
      const data = (await api.purchaseInvoices.list()) as Array<Record<string, unknown>>;
      return data.map((invoice) => {
        const amount = Number(invoice.amount ?? 0);
        const storedBalance = invoice.balanceDue ?? invoice.balance_due;
        const amountPaid = Number(invoice.amountPaid ?? invoice.amount_paid ?? 0);
        const creditAdjusted = Number(invoice.creditAdjusted ?? invoice.credit_adjusted ?? 0);
        const balanceDue =
          storedBalance == null
            ? Math.max(0, amount - amountPaid - creditAdjusted)
            : Math.max(0, Number(storedBalance) || 0);
        const supplierId =
          invoice.vendorId ?? invoice.vendor_id ?? invoice.supplierId ?? invoice.supplier_id;
        return {
          supplier_id: supplierId == null ? null : String(supplierId),
          balance_due: balanceDue,
          status: String(invoice.status ?? "").toLowerCase(),
          due_date: String(invoice.dueDate ?? invoice.due_date ?? "") || null,
          activity_date:
            String(
              invoice.issueDate ??
                invoice.issue_date ??
                invoice.receivedDate ??
                invoice.received_date ??
                invoice.createdAt ??
                invoice.created_at ??
                "",
            ) || null,
        };
      });
    },
    enabled: isAdmin,
  });

  const purchaseOrdersQ = useQuery({
    queryKey: ["goods-purchase-orders-by-supplier"],
    queryFn: async () => {
      const data = (await api.goodsPurchaseOrders.list()) as Array<Record<string, unknown>>;
      return data.map((order) => {
        const supplierId = order.supplierId ?? order.supplier_id;
        return {
          supplier_id: supplierId == null ? null : String(supplierId),
          status: String(order.status ?? "").toLowerCase(),
          order_date: String(order.poDate ?? order.po_date ?? "") || null,
          created_at: String(order.createdAt ?? order.created_at ?? "") || null,
        };
      });
    },
    enabled: isAdmin,
    staleTime: 30_000,
  });

  const suppliers = suppliersQ.data ?? EMPTY_SUPPLIERS;
  const invoices = invoicesQ.data ?? EMPTY_SUPPLIER_INVOICES;
  const purchaseOrders = purchaseOrdersQ.data ?? EMPTY_SUPPLIER_ORDERS;
  const openInvoices = useMemo(
    () =>
      invoices.filter(
        (invoice) =>
          invoice.balance_due > 0 && !["paid", "cancelled", "rejected"].includes(invoice.status),
      ),
    [invoices],
  );
  const exposureBySupplier = useMemo(() => {
    const totals = new Map<string, number>();
    for (const invoice of openInvoices) {
      if (!invoice.supplier_id) continue;
      totals.set(invoice.supplier_id, (totals.get(invoice.supplier_id) ?? 0) + invoice.balance_due);
    }
    return totals;
  }, [openInvoices]);
  const exposureFor = (id: string) => exposureBySupplier.get(id) ?? 0;
  const overdueExposure = openInvoices
    .filter(isPurchaseInvoiceOverdue)
    .reduce((total, invoice) => total + invoice.balance_due, 0);

  const openPurchaseOrdersBySupplier = useMemo(() => {
    const counts = new Map<string, number>();
    for (const order of purchaseOrders) {
      if (
        !order.supplier_id ||
        ["cancelled", "closed", "completed", "fully_received", "rejected"].includes(order.status)
      )
        continue;
      counts.set(order.supplier_id, (counts.get(order.supplier_id) ?? 0) + 1);
    }
    return counts;
  }, [purchaseOrders]);

  const filteredSuppliers = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return suppliers;
    return suppliers.filter((supplier) =>
      [
        supplier.company_name,
        supplier.contact_name,
        supplier.contact_email,
        supplier.contact_phone,
        supplier.industry,
        supplier.gstin,
        supplier.pan_card_no,
        supplier.panCardNo,
        supplier.city,
        supplier.state_code,
        supplier.stateCode,
        supplier.country,
        supplier.status,
        supplier.address_line,
        supplier.paymentTermsType,
        supplier.payment_terms_type,
        supplier.paymentTerms,
        supplier.payment_terms,
      ].some((value) =>
        String(value ?? "")
          .toLowerCase()
          .includes(query),
      ),
    );
  }, [search, suppliers]);
  const totalPages = Math.max(1, Math.ceil(filteredSuppliers.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageSuppliers = filteredSuppliers.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );

  useEffect(() => {
    setPage(1);
  }, [search, pageSize]);

  const activityData = useMemo(() => {
    const now = new Date();
    const months = Array.from({ length: 6 }, (_, index) => {
      const date = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1);
      return {
        key: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`,
        month: date.toLocaleDateString("en-IN", { month: "short" }),
        purchaseOrders: 0,
        invoices: 0,
      };
    });
    const monthMap = new Map(months.map((month) => [month.key, month]));
    const countInMonth = (
      dateValue: string | null | undefined,
      field: "purchaseOrders" | "invoices",
    ) => {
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
    for (const order of purchaseOrders) {
      countInMonth(order.order_date ?? order.created_at, "purchaseOrders");
    }
    for (const invoice of invoices) countInMonth(invoice.activity_date, "invoices");
    return months;
  }, [invoices, purchaseOrders]);

  const payableStatusData = useMemo(() => {
    const counts = [
      { name: "Paid", value: invoices.filter((invoice) => invoice.status === "paid").length },
      { name: "Overdue", value: openInvoices.filter(isPurchaseInvoiceOverdue).length },
      {
        name: "Open",
        value: openInvoices.filter((invoice) => !isPurchaseInvoiceOverdue(invoice)).length,
      },
    ];
    return counts.filter((item) => item.value > 0);
  }, [invoices, openInvoices]);

  const exposureData = useMemo(() => {
    const names = new Map(suppliers.map((supplier) => [supplier.id, supplier.company_name]));
    return [...exposureBySupplier.entries()]
      .map(([id, amount]) => ({ name: names.get(id) ?? "Supplier", amount }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 6);
  }, [exposureBySupplier, suppliers]);

  const industryData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const supplier of suppliers) {
      const industry = String(supplier.industry ?? "").trim() || "Not specified";
      counts.set(industry, (counts.get(industry) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([industry, count]) => ({ industry, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);
  }, [suppliers]);

  const chartColors = ["var(--color-primary)", "#18a999", "#f59e0b"];

  // Payload builder shared by manual save and auto-save drafts: throws while
  // the form is not yet submittable (auto-save treats that as "browser only").
  const buildSupplierPayload = () => {
    if (!form.company_name.trim()) throw new Error("Company name is required");
    const termsPayload = toTermsPayload(form);
    // Delivery-based terms always carry 0 balance days (toPayload enforces
    // it) — the due date is the invoice date entered by the user.
    const payload = {
      company_name: form.company_name.trim(),
      contact_name: form.contact_name || null,
      contact_email: form.contact_email || null,
      contact_phone: form.contact_phone || null,
      industry: form.industry || null,
      address_line: form.address_line || null,
      city: form.city || null,
      stateCode: resolveStandardState(form.state_code) ?? (form.state_code || null),
      country: form.country || null,
      postal_code: form.postal_code || null,
      gstin: form.gstin || null,
      panCardNo: form.pan_card_no || null,
      bank_holder: form.bank_holder || null,
      bank_name: form.bank_name || null,
      bank_ac_no: form.bank_ac_no || null,
      bank_ifsc: form.bank_ifsc || null,
      bank_branch: form.bank_branch || null,
      status: form.status,
      ...termsPayload,
      notes: form.notes || null,
    };
    return payload;
  };

  // Auto-save: browser mirror (crash safety) + one server record when the
  // buffered state is already submittable. Cleared on manual save.
  const supplierDraft = useFormDraft({
    key: editing ? `supplier:${editing.id}` : "supplier:new",
    data: { form },
    enabled: open,
    isEmpty: (d) =>
      !(d.form as any).company_name?.trim() &&
      !(d.form as any).contact_name?.trim() &&
      !(d.form as any).contact_email?.trim() &&
      !(d.form as any).contact_phone?.trim() &&
      !(d.form as any).gstin?.trim() &&
      !(d.form as any).notes?.trim(),
    getServerPayload: () => {
      try {
        return buildSupplierPayload();
      } catch {
        return null;
      }
    },
    createServerDraft: (p) => api.suppliers.create(p),
    serverEnabled: !editing,
  });

  const save = useMutation({
    mutationFn: async () => {
      const payload = buildSupplierPayload();
      if (editing) {
        await api.suppliers.update(editing.id, payload);
      } else {
        await api.suppliers.create(payload);
      }
    },
    onSuccess: () => {
      supplierDraft.clear();
      toast.success(editing ? "Supplier updated" : "Supplier onboarded");
      invalidateSupplierQueries(qc);
      setOpen(false);
      setEditing(null);
      setForm(emptyForm);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      return api.suppliers.delete(id);
    },
    onSuccess: (res: any) => {
      const summary = summarizeDeleted(res?.deleted);
      toast.success(summary ? `Supplier removed (${summary})` : "Supplier removed");
      invalidateSupplierQueries(qc);
      setDeleting(null);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  // Inline form never unmounts, so flush the auto-save explicitly when the
  // modal closes without saving (tab-close is covered by pagehide).
  const wasOpenRef = useRef(open);
  useEffect(() => {
    if (wasOpenRef.current && !open) supplierDraft.persistNow({ server: true });
    wasOpenRef.current = open;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const openNew = () => {
    setEditing(null);
    setForm(emptyForm);
    setOpen(true);
  };

  const openEdit = (s: Supplier) => {
    setEditing(s);
    const rawState = (s as any).stateCode ?? (s as any).state_code ?? "";
    const canonical =
      resolveStandardState(rawState) ??
      resolveStandardState(s.country ?? "") ??
      stateForCity(s.city ?? "") ??
      rawState;
    setForm({
      company_name: s.company_name,
      contact_name: s.contact_name ?? "",
      contact_email: s.contact_email ?? "",
      contact_phone: s.contact_phone ?? "",
      industry: s.industry ?? "",
      address_line: s.address_line ?? "",
      city: s.city ?? "",
      state_code: canonical ?? "",
      country: s.country ?? "",
      postal_code: s.postal_code ?? "",
      gstin: (s as any).gstin ?? "",
      pan_card_no: (s as any).panCardNo ?? (s as any).pan_card_no ?? "",
      bank_holder: (s as any).bankHolder ?? (s as any).bank_holder ?? "",
      bank_name: (s as any).bankName ?? (s as any).bank_name ?? "",
      bank_ac_no: (s as any).bankAcNo ?? (s as any).bank_ac_no ?? "",
      bank_ifsc: (s as any).bankIfsc ?? (s as any).bank_ifsc ?? "",
      bank_branch: (s as any).bankBranch ?? (s as any).bank_branch ?? "",
      status: s.status,
      ...toTermsFormFields(s),
      notes: s.notes ?? "",
    });
    setOpen(true);
  };

  if (!isAdmin) {
    return (
      <div className="grid min-h-[60vh] place-items-center">
        <div className="text-center text-sm text-muted-foreground">Factor admin only.</div>
      </div>
    );
  }

  const activeCount = suppliers.filter((s) => s.status === "active").length;

  return (
    <div>
      <PageHeader
        eyebrow="Procurement"
        title="Suppliers"
        description="Supplier portfolio, payables, and procurement activity at a glance."
        icon={<Truck className="h-5 w-5" />}
        actions={
          <button
            onClick={openNew}
            className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md"
          >
            <Plus className="h-4 w-4" /> Onboard supplier
          </button>
        }
      />

      <div className="space-y-6 p-6 md:p-10">
        <section
          aria-label="Supplier portfolio summary"
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          {[
            {
              label: "Total suppliers",
              tone: "blue" as const,
              icon: <Truck />,
              hint: "All supplier accounts",
              value: suppliersQ.isLoading
                ? "—"
                : suppliersQ.isError
                  ? "Unavailable"
                  : suppliers.length.toLocaleString("en-IN"),
            },
            {
              label: "Active suppliers",
              tone: "green" as const,
              icon: <UserCheck />,
              hint: "Marked active",
              value: suppliersQ.isLoading
                ? "—"
                : suppliersQ.isError
                  ? "Unavailable"
                  : activeCount.toLocaleString("en-IN"),
            },
            {
              label: "Total to pay",
              tone: "amber" as const,
              icon: <Wallet />,
              hint: "Unpaid supplier invoices",
              value: invoicesQ.isLoading
                ? "—"
                : invoicesQ.isError
                  ? "Unavailable"
                  : fmtMoney(
                      openInvoices.reduce((total, invoice) => total + invoice.balance_due, 0),
                    ),
            },
            {
              label: "Overdue to pay",
              tone: "red" as const,
              icon: <AlertTriangle />,
              hint: "Past the due date",
              value: invoicesQ.isLoading
                ? "—"
                : invoicesQ.isError
                  ? "Unavailable"
                  : fmtMoney(overdueExposure),
            },
          ].map((metric) => (
            <KpiTile key={metric.label} {...metric} loading={metric.value === "—"} />
          ))}
        </section>

        <section aria-label="Supplier analytics" className="grid gap-4 xl:grid-cols-3">
          <Card className="p-5 xl:col-span-2">
            <div className="mb-4">
              <h2 className="font-semibold">Procurement activity</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Purchase orders and supplier invoices over the last six months
              </p>
            </div>
            {purchaseOrdersQ.isError || invoicesQ.isError ? (
              <div className="flex h-64 items-center justify-center rounded-lg border border-destructive/20 bg-destructive/5 px-4 text-center text-sm text-destructive">
                Procurement activity could not be loaded. Refresh the page to try again.
              </div>
            ) : purchaseOrdersQ.isLoading || invoicesQ.isLoading ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                Loading activity…
              </div>
            ) : activityData.every(
                (month) => month.purchaseOrders === 0 && month.invoices === 0,
              ) ? (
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
                      dataKey="purchaseOrders"
                      name="Purchase orders"
                      stroke="var(--color-primary)"
                      strokeWidth={2.5}
                      dot={{ r: 3 }}
                      activeDot={{ r: 5 }}
                    />
                    <Line
                      type="monotone"
                      dataKey="invoices"
                      name="Supplier invoices"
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
              <h2 className="font-semibold">Payable status</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Paid, open, and overdue supplier invoices
              </p>
            </div>
            {invoicesQ.isError ? (
              <div className="flex h-64 items-center justify-center rounded-lg border border-destructive/20 bg-destructive/5 px-4 text-center text-sm text-destructive">
                Payable status could not be loaded.
              </div>
            ) : invoicesQ.isLoading ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                Loading invoices…
              </div>
            ) : payableStatusData.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                No supplier invoices to display.
              </div>
            ) : (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={payableStatusData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={58}
                      outerRadius={88}
                      paddingAngle={3}
                    >
                      {payableStatusData.map((item, index) => (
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
                  {payableStatusData.map((item, index) => (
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
              <h2 className="font-semibold">Top supplier payables</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Suppliers with the highest unpaid balances
              </p>
            </div>
            {invoicesQ.isError || suppliersQ.isError ? (
              <div className="flex h-64 items-center justify-center rounded-lg border border-destructive/20 bg-destructive/5 px-4 text-center text-sm text-destructive">
                Supplier payable data could not be loaded.
              </div>
            ) : invoicesQ.isLoading || suppliersQ.isLoading ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                Loading payables…
              </div>
            ) : exposureData.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                No open supplier balances.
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
                      name="Outstanding payable"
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
              <h2 className="font-semibold">Supplier industries</h2>
              <p className="mt-1 text-sm text-muted-foreground">Portfolio split by industry</p>
            </div>
            {suppliersQ.isError ? (
              <div className="flex h-64 items-center justify-center rounded-lg border border-destructive/20 bg-destructive/5 px-4 text-center text-sm text-destructive">
                Supplier portfolio could not be loaded.
              </div>
            ) : suppliersQ.isLoading ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                Loading suppliers…
              </div>
            ) : industryData.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                No supplier industries to display.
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
                    <Bar dataKey="count" name="Suppliers" fill="#18a999" radius={[0, 5, 5, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>
        </section>

        <Card className="p-5">
          <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="font-semibold">Supplier directory</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Search, review, and manage supplier records
              </p>
            </div>
            <label className="relative block w-full md:max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search supplier, contact, GSTIN, PAN…"
                aria-label="Search suppliers"
                className={`${inputBase} pl-9 pr-9`}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label="Clear supplier search"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </label>
          </div>

          {suppliersQ.isError ? (
            <div className="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-8 text-sm text-destructive">
              Suppliers could not be loaded. Refresh the page to try again.
            </div>
          ) : suppliersQ.isLoading ? (
            <TableSkeleton rows={5} cols={8} />
          ) : suppliers.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No suppliers yet. Click <span className="text-foreground">Onboard supplier</span> to
              add the first one.
            </div>
          ) : filteredSuppliers.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No suppliers match “{search}”.
            </div>
          ) : (
            <>
              <div className="-mx-5 overflow-x-auto table-wrap">
                <table className="table-premium w-full text-sm">
                  <thead className="text-xs uppercase tracking-widest text-muted-foreground">
                    <tr className="border-b border-border">
                      <th className="px-5 py-2 text-left font-normal">Supplier</th>
                      <th className="px-5 py-2 text-left font-normal">Primary contact</th>
                      <th className="px-5 py-2 text-left font-normal">Industry / terms</th>
                      <th className="px-5 py-2 text-left font-normal">GSTIN</th>
                      <th className="px-5 py-2 text-right font-normal">Outstanding payable</th>
                      <th className="px-5 py-2 text-right font-normal">Open POs</th>
                      <th className="px-5 py-2 text-left font-normal">Status</th>
                      <th className="px-5 py-2 text-right font-normal" />
                    </tr>
                  </thead>
                  <tbody>
                    {pageSuppliers.map((supplier) => {
                      const stateCode = supplier.state_code ?? supplier.stateCode;
                      return (
                        <tr key={supplier.id} className="border-b border-border/60">
                          <td className="px-5 py-3 font-medium">
                            {supplier.company_name}
                            <div className="text-xs font-normal text-muted-foreground">
                              {[supplier.city, stateCode, supplier.country]
                                .filter(Boolean)
                                .join(", ") ||
                                supplier.industry ||
                                "—"}
                            </div>
                          </td>
                          <td className="px-5 py-3">
                            <div>{supplier.contact_name ?? "—"}</div>
                            <div className="text-xs text-muted-foreground">
                              {supplier.contact_phone || supplier.contact_email || ""}
                            </div>
                          </td>
                          <td className="px-5 py-3 text-xs text-muted-foreground">
                            <div>{supplier.industry ?? "—"}</div>
                            <div>
                              {formatPaymentTerms({
                                paymentTermsType:
                                  supplier.paymentTermsType ?? supplier.payment_terms_type,
                                advancePct: supplier.advancePct ?? supplier.advance_pct,
                                paymentTermsDays:
                                  supplier.paymentTermsDays ?? supplier.payment_terms_days,
                                paymentTerms: supplier.paymentTerms ?? supplier.payment_terms,
                              })}
                            </div>
                          </td>
                          <td className="px-5 py-3 text-xs font-mono text-muted-foreground">
                            {supplier.gstin ?? "—"}
                          </td>
                          <td className="px-5 py-3 text-right num">
                            {invoicesQ.isLoading
                              ? "—"
                              : invoicesQ.isError
                                ? "Unavailable"
                                : fmtMoney(exposureFor(supplier.id))}
                          </td>
                          <td className="px-5 py-3 text-right num text-muted-foreground">
                            {purchaseOrdersQ.isLoading
                              ? "—"
                              : purchaseOrdersQ.isError
                                ? "Unavailable"
                                : (openPurchaseOrdersBySupplier.get(supplier.id) ?? 0)}
                          </td>
                          <td className="px-5 py-3">
                            <StatusPill status={supplier.status} />
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            <button
                              onClick={() => setViewing(supplier)}
                              className="rounded-md border border-border px-3 py-1 text-xs hover:border-primary hover:text-primary"
                            >
                              View
                            </button>
                            <button
                              onClick={() => openEdit(supplier)}
                              className="ml-2 rounded-md border border-border px-3 py-1 text-xs hover:border-primary hover:text-primary"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => setDeleting(supplier)}
                              className="ml-2 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:border-destructive hover:text-destructive"
                              aria-label={`Remove ${supplier.company_name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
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
                  {Math.min(currentPage * pageSize, filteredSuppliers.length)} of{" "}
                  {filteredSuppliers.length}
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

      {viewing && (
        <SupplierDetailModal
          supplier={viewing}
          exposure={exposureFor(viewing.id)}
          onClose={() => setViewing(null)}
        />
      )}

      {deleting && (
        <CascadeDeleteDialog
          kind="supplier"
          name={deleting.company_name}
          pending={remove.isPending}
          onConfirm={() => remove.mutate(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}

      {open && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
          onClick={() => setOpen(false)}
        >
          <div
            className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-border bg-card shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-card px-5 py-3">
              <h3 className="font-display text-lg">
                {editing ? "Edit supplier" : "Onboard new supplier"}
              </h3>
              <button
                onClick={() => setOpen(false)}
                className="text-muted-foreground hover:text-foreground"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="px-5 pt-4">
              <DraftResumeBanner
                draft={supplierDraft}
                label="Unsaved supplier found"
                onApply={(d) => setForm(d.form)}
              />
            </div>
            <div className="grid gap-4 p-5 md:grid-cols-2">
              <F label="Company name *">
                <input
                  className={inputBase}
                  value={form.company_name}
                  onChange={(e) => setForm({ ...form, company_name: e.target.value })}
                />
              </F>
              <F label="Industry">
                <input
                  className={inputBase}
                  value={form.industry}
                  onChange={(e) => setForm({ ...form, industry: e.target.value })}
                />
              </F>
              <F label="Address" full>
                <input
                  maxLength={300}
                  className={inputBase}
                  value={form.address_line}
                  onChange={(e) => setForm({ ...form, address_line: e.target.value })}
                />
              </F>
              <F label="State">
                <StateSelect
                  value={form.state_code}
                  onChange={(v) =>
                    setForm((prev) => ({
                      ...prev,
                      state_code: v,
                      city: v === prev.state_code ? prev.city : "",
                    }))
                  }
                  placeholder="Select state…"
                />
              </F>
              <F label="City">
                <CitySelect
                  stateValue={form.state_code}
                  value={form.city}
                  onChange={(v) => setForm({ ...form, city: v })}
                  placeholder={form.state_code ? "Select city…" : "Select a state first…"}
                />
              </F>
              <F label="Country">
                <input
                  maxLength={100}
                  className={inputBase}
                  placeholder="e.g. India"
                  value={form.country}
                  onChange={(e) => setForm({ ...form, country: e.target.value })}
                />
              </F>
              <F label="PIN / Postal code">
                <input
                  maxLength={20}
                  className={inputBase}
                  value={form.postal_code}
                  onChange={(e) => setForm({ ...form, postal_code: e.target.value })}
                />
              </F>
              <F label="GSTIN">
                <input
                  maxLength={15}
                  className={inputBase}
                  placeholder="15-digit GSTIN"
                  value={form.gstin}
                  onChange={(e) => setForm({ ...form, gstin: e.target.value })}
                />
              </F>
              <F label="PAN Card No">
                <input
                  maxLength={10}
                  className={inputBase}
                  placeholder="10-character PAN"
                  value={form.pan_card_no}
                  onChange={(e) => setForm({ ...form, pan_card_no: e.target.value })}
                />
              </F>
              <F label="Contact name">
                <input
                  className={inputBase}
                  value={form.contact_name}
                  onChange={(e) => setForm({ ...form, contact_name: e.target.value })}
                />
              </F>
              <F label="Contact email">
                <input
                  type="email"
                  className={inputBase}
                  value={form.contact_email}
                  onChange={(e) => setForm({ ...form, contact_email: e.target.value })}
                />
              </F>
              <F label="Contact phone">
                <input
                  className={inputBase}
                  value={form.contact_phone}
                  onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
                />
              </F>
              <F label="Status">
                <select
                  className={inputBase}
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value as SupplierStatus })}
                >
                  <option value="prospect">Prospect</option>
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                  <option value="offboarded">Offboarded</option>
                </select>
              </F>
              <F label="Payment terms">
                <PaymentTermsFields
                  type={form.payment_terms_type}
                  advancePct={form.payment_terms_advance_pct}
                  paymentTermsDays={form.payment_terms_days}
                  daysLabel="Net days"
                  onChange={(patch) => setForm({ ...form, ...patch })}
                />
              </F>
              <div className="md:col-span-2 mt-1 border-t border-border/60 pt-3">
                <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
                  Bank details — printed on the PO
                </p>
              </div>
              <F label="A/c holder's name">
                <input
                  className={inputBase}
                  value={form.bank_holder}
                  onChange={(e) => setForm({ ...form, bank_holder: e.target.value })}
                />
              </F>
              <F label="Bank name">
                <input
                  className={inputBase}
                  value={form.bank_name}
                  onChange={(e) => setForm({ ...form, bank_name: e.target.value })}
                />
              </F>
              <F label="A/c no.">
                <input
                  className={inputBase}
                  value={form.bank_ac_no}
                  onChange={(e) => setForm({ ...form, bank_ac_no: e.target.value })}
                />
              </F>
              <F label="IFSC">
                <input
                  maxLength={11}
                  className={inputBase}
                  placeholder="e.g. HDFC0001234"
                  value={form.bank_ifsc}
                  onChange={(e) => setForm({ ...form, bank_ifsc: e.target.value })}
                />
              </F>
              <F label="Branch">
                <input
                  className={inputBase}
                  value={form.bank_branch}
                  onChange={(e) => setForm({ ...form, bank_branch: e.target.value })}
                />
              </F>
              <F label="Notes" full>
                <textarea
                  rows={3}
                  className={inputBase}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </F>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
              <button
                onClick={() => setOpen(false)}
                className="rounded-md border border-border px-4 py-2 text-sm"
              >
                Cancel
              </button>
              <button
                onClick={() => save.mutate()}
                disabled={save.isPending}
                className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md disabled:opacity-60"
              >
                {save.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                {editing ? "Save changes" : "Onboard"}
              </button>
            </div>
          </div>
        </div>
      )}

      <style>{`.inp{width:100%;background:var(--color-input);border:1px solid var(--color-border);color:var(--color-foreground);border-radius:6px;padding:.55rem .75rem;font-size:.875rem}.inp:focus{outline:none;border-color:var(--color-primary);box-shadow:0 0 0 3px color-mix(in oklab,var(--color-primary) 25%,transparent)}`}</style>
    </div>
  );
}

function F({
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

function SupplierDetailModal({
  supplier,
  exposure,
  onClose,
}: {
  supplier: Supplier;
  exposure: number;
  onClose: () => void;
}) {
  const address = [
    supplier.address_line,
    supplier.city,
    (supplier as any).state_code ?? (supplier as any).stateCode ?? (supplier as any).state_code,
    supplier.country,
    supplier.postal_code,
  ]
    .filter(Boolean)
    .join(", ");
  // Unapplied purchase-return debit notes = supplier credit for a future invoice.
  const creditsQ = useQuery({
    queryKey: ["supplier-credits", supplier.id],
    queryFn: () => api.suppliers.credits(supplier.id),
  });
  const credits = creditsQ.data?.credits ?? [];
  const creditTotal = creditsQ.data?.total ?? 0;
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
          <h3 className="font-display text-lg">{supplier.company_name}</h3>
          <button
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-4 p-5 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <Detail label="Industry" value={supplier.industry ?? "—"} />
            <Detail label="Status" value={<StatusPill status={supplier.status} />} />
            <Detail
              label="Payment terms"
              value={formatPaymentTerms({
                paymentTermsType:
                  (supplier as any).paymentTermsType ?? (supplier as any).payment_terms_type,
                advancePct: (supplier as any).advancePct ?? (supplier as any).advance_pct,
                paymentTermsDays:
                  (supplier as any).paymentTermsDays ?? (supplier as any).payment_terms_days,
                paymentTerms: (supplier as any).paymentTerms ?? (supplier as any).payment_terms,
              })}
            />
            <Detail label="GSTIN" value={supplier.gstin ?? "—"} />
            <Detail
              label="PAN"
              value={(supplier as any).panCardNo ?? supplier.pan_card_no ?? "—"}
            />
            <div className="col-span-2">
              <Detail
                label="Bank details"
                value={
                  [
                    (supplier as any).bankHolder ?? (supplier as any).bank_holder,
                    (supplier as any).bankName ?? (supplier as any).bank_name,
                    (supplier as any).bankAcNo ?? (supplier as any).bank_ac_no,
                    (supplier as any).bankIfsc ?? (supplier as any).bank_ifsc,
                    (supplier as any).bankBranch ?? (supplier as any).bank_branch,
                  ].some(Boolean)
                    ? [
                        (supplier as any).bankHolder ?? (supplier as any).bank_holder,
                        (supplier as any).bankName ?? (supplier as any).bank_name,
                        (supplier as any).bankAcNo ?? (supplier as any).bank_ac_no,
                        (supplier as any).bankIfsc ?? (supplier as any).bank_ifsc,
                        (supplier as any).bankBranch ?? (supplier as any).bank_branch,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "—"
                }
              />
            </div>
            <Detail label="Contact name" value={supplier.contact_name ?? "—"} />
            <Detail label="Contact email" value={supplier.contact_email ?? "—"} />
            <Detail label="Contact phone" value={supplier.contact_phone ?? "—"} />
            <Detail
              label="Open exposure"
              value={<span className="num">{fmtMoney(exposure)}</span>}
            />
            <div className="col-span-2">
              <Detail label="Address" value={address || "—"} />
            </div>
            <div className="col-span-2">
              <Detail label="Notes" value={supplier.notes ?? "—"} />
            </div>
            <div className="col-span-2 rounded-md border border-sem-success/30 bg-sem-success/5 p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs uppercase tracking-widest text-muted-foreground">
                  Supplier credit available
                </span>
                <span className="num font-medium text-sem-success">{fmtMoney(creditTotal)}</span>
              </div>
              {creditsQ.isLoading ? (
                <p className="mt-1 text-xs text-muted-foreground">Loading…</p>
              ) : credits.length === 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  No unapplied debit notes. Purchase returns create credit here when the source
                  invoice is already settled.
                </p>
              ) : (
                <ul className="mt-2 space-y-1 text-xs">
                  {credits.map((c: any) => (
                    <li key={c.id} className="flex items-start justify-between gap-2">
                      <span>
                        <span className="font-mono text-[11px]">{c.note_number}</span>
                        {c.purchase_return_number ? (
                          <span className="text-muted-foreground">
                            {" "}
                            · return {c.purchase_return_number}
                          </span>
                        ) : null}
                        {c.reason ? (
                          <span className="block text-[10px] text-muted-foreground">
                            {c.reason}
                          </span>
                        ) : null}
                      </span>
                      <span className="num shrink-0">{fmtMoney(c.remaining_amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-[10px] text-muted-foreground">
                Apply this credit from the next purchase invoice for this supplier.
              </p>
            </div>
          </div>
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

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className="mt-0.5">{value}</div>
    </div>
  );
}

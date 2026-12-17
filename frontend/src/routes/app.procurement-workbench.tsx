import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  ShoppingCart,
  Building2,
  FileText,
  PackageCheck,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
  ExternalLink,
  TriangleAlert,
  Activity,
  ArrowRight,
  FileCheck2,
  Search,
} from "lucide-react";
import api from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import {
  PageHeader,
  Card,
  EmptyState,
  StatusPill,
  fmtMoney,
  fmtDate,
} from "@/components/ledger-ui";
import { TableSkeleton } from "@/components/skeletons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const Route = createFileRoute("/app/procurement-workbench")({
  component: ProcurementWorkbenchPage,
});

/* ────────────────────────────────────────────────────────────────────────────
 * Procurement Workbench — an operational view over the existing unified
 * workflow engine (PDF-3) and the existing procurement documents.
 * Every table row is a real open WorkflowTask created by the backend at each
 * handoff; Current Status / Next Step / Owner come straight from the task
 * record (docStatus / requiredAction / ownerRole). KPI and panel counts are
 * computed from live document data. No new statuses, stages, processes or
 * actions are invented here — the underlying document pages remain the place
 * where work is performed.
 *
 * Data sources (all existing, read-only):
 *  - /workflow-tasks?status=open        → work-items table
 *  - /goods-purchase-orders             → KPI 1 (POs awaiting checker), KPI 3
 *                                          (deliveries due), upcoming/delayed
 *  - /purchase-invoices                 → KPI 2 (invoices pending)
 *  - /goods-receipts                    → KPI 4 (GRNs pending)
 *  - /suppliers                         → supplier filter options
 * ──────────────────────────────────────────────────────────────────────── */

type Task = {
  id: string;
  workflow_type: string;
  stage: string;
  doc_type: string;
  doc_id: string;
  doc_number: string | null;
  counterparty: string | null;
  doc_status: string | null;
  owner_role: string;
  assigned_user: string | null;
  required_action: string;
  next_action: string | null;
  priority: "low" | "normal" | "high" | "urgent";
  due_date: string | null;
  amount: number | null;
  latest_update: string | null;
  status: "open" | "done" | "cancelled";
  created_at: string;
  updated_at: string;
  overdue?: boolean;
};

/** Procurement family only — excludes sales-side workflows. */
const PROC_WF_TYPES = new Set(["purchase_order", "purchase_invoice", "grn", "payment"]);

const WF_TYPE_LABEL: Record<string, string> = {
  purchase_order: "Purchase Order",
  purchase_invoice: "Purchase Invoice",
  grn: "Goods Receipt Note",
  payment: "Supplier Payment",
};

/** owner_role → the team currently responsible for the next step. */
const OWNER_LABEL: Record<string, string> = {
  procurement: "Procurement",
  operations: "Procurement",
  client: "Procurement",
  checker: "Checker",
  treasury: "Treasury",
  warehouse: "Warehouse",
  finance: "Treasury",
};

/** Where does this document live? Same mapping the unified queue uses. */
function docAppPath(t: Task): string {
  switch (t.doc_type) {
    case "purchase_order":
      return "/app/purchase-orders";
    case "purchase_invoice":
      return "/app/purchases";
    case "grn":
      return "/app/grn";
    case "payment":
      return "/app/queue";
    default:
      return "/app/tasks";
  }
}

/** Compact primary-action label for the engine stage (UI label only —
 *  the button deep-links to the existing document page in every case). */
function actionLabel(t: Task): string {
  const stage = (t.stage ?? "").toLowerCase();
  if (stage.includes("checker") || stage.includes("approv")) return "Review";
  if (stage.includes("send_to_supplier") || stage === "send") return "Send PO";
  if (stage.includes("supplier_invoice") || stage.includes("record_invoice"))
    return "Record Invoice";
  if (stage.includes("treasury") || stage.includes("payment")) return "Request Payment";
  if (stage.includes("grn") || stage.includes("await_goods") || stage.includes("receive"))
    return "Record GRN";
  if (t.overdue) return "Follow Up";
  return "Open";
}

/* ── Procurement activity history — POs, purchase invoices, purchase proformas ── */

function ProcActivityPanel({
  pos,
  pis,
  proformas,
  onViewPo,
  onViewPi,
  onViewProforma,
}: {
  pos: any[];
  pis: any[];
  proformas: any[];
  onViewPo: (id: string | null) => void;
  onViewPi: (id: string | null) => void;
  onViewProforma: (id: string | null) => void;
}) {
  const activity = useMemo(() => {
    const items: Array<{
      type: "Purchase Order" | "Purchase Invoice" | "Purchase Proforma";
      number: string;
      supplier: string;
      value: number;
      status: string;
      date: string;
      id: string | null;
      onView: () => void;
    }> = [];

    for (const po of pos) {
      items.push({
        type: "Purchase Order",
        number: po.po_number ?? po.doc_number ?? po.number ?? "—",
        supplier: po.supplier_name ?? po.supplierName ?? po.counterparty ?? "Supplier",
        value: Number(po.amount ?? po.total ?? po.grand_total ?? 0),
        status: String(po.status ?? "draft"),
        date: po.expected_delivery_date ?? po.expected_date ?? po.due_date ?? po.created_at ?? "",
        id: po.id ?? null,
        onView: () => onViewPo(po.id ?? null),
      });
    }
    for (const pi of pis) {
      items.push({
        type: "Purchase Invoice",
        number: pi.invoice_number ?? pi.doc_number ?? pi.number ?? "—",
        supplier: pi.supplier_name ?? pi.supplierName ?? pi.counterparty ?? "Supplier",
        value: Number(pi.amount ?? pi.grand_total ?? pi.total ?? 0),
        status: String(pi.status ?? "open"),
        date: pi.due_date ?? pi.invoice_date ?? pi.created_at ?? "",
        id: pi.id ?? null,
        onView: () => onViewPi(pi.id ?? null),
      });
    }
    for (const pf of proformas) {
      items.push({
        type: "Purchase Proforma",
        number: pf.proforma_number ?? pf.doc_number ?? pf.number ?? "—",
        supplier: pf.supplier_name ?? pf.supplierName ?? pf.counterparty ?? "Supplier",
        value: Number(pf.amount ?? pf.grand_total ?? pf.total ?? 0),
        status: String(pf.status ?? "draft"),
        date: pf.valid_till ?? pf.due_date ?? pf.created_at ?? "",
        id: pf.id ?? null,
        onView: () => onViewProforma(pf.id ?? null),
      });
    }

    return items.sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 15);
  }, [pos, pis, proformas, onViewPo, onViewPi, onViewProforma]);

  return (
    <Card title="Procurement activity history">
      {activity.length === 0 ? (
        <EmptyState
          icon={<Activity className="h-6 w-6" />}
          title="No procurement activity"
          description="Purchase orders, invoices, and proformas will appear here as they are created."
        />
      ) : (
        <div className="-mx-4 overflow-x-auto">
          <table className="table-premium w-full min-w-[720px] text-sm">
            <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr className="border-b border-border bg-muted/30">
                <th className="px-4 py-3 font-semibold">Document</th>
                <th className="px-4 py-3 font-semibold">Number</th>
                <th className="px-4 py-3 font-semibold">Supplier</th>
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
                    <td className="px-4 py-3">{item.supplier}</td>
                    <td className="px-4 py-3 text-right">{fmtMoney(item.value)}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex h-6 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          status === "approved" || status === "paid" || status === "completed"
                            ? "border-sem-success/20 bg-sem-success/5 text-sem-success"
                            : status === "rejected" || status === "cancelled"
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
                        onClick={() => item.onView()}
                        className="text-xs font-semibold text-primary hover:underline"
                      >
                        View {item.type} <ArrowRight className="h-3 w-3 ml-1" />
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

function humanizeStatus(status: string): string {
  return String(status ?? "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function todayYMD(): string {
  return new Date().toISOString().slice(0, 10);
}

function startOfWeekMonday(d: Date): Date {
  const copy = new Date(d);
  const day = (copy.getDay() + 6) % 7; // Monday = 0
  copy.setDate(copy.getDate() - day);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function daysOverdue(due: string | null | undefined): number {
  if (!due) return 0;
  const dueDay = String(due).slice(0, 10);
  if (dueDay >= todayYMD()) return 0;
  const diff = Math.floor((new Date(todayYMD()).getTime() - new Date(dueDay).getTime()) / 86400000);
  return Math.max(0, diff);
}

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

const PAGE_SIZE = 15;

/* ── Same-page sections — tab clicks switch content below, never navigate ── */
type ProcSection =
  "workbench" | "suppliers" | "purchase-orders" | "proformas" | "purchase-invoices" | "tasks";

const SuppliersPanel = lazy(() =>
  import("@/routes/app.suppliers").then((m) => ({ default: m.SuppliersPage })),
);
const PurchaseOrdersPanel = lazy(() =>
  import("@/routes/app.purchase-orders").then((m) => ({ default: m.PurchaseOrdersPage })),
);
const ProformasPanel = lazy(() =>
  import("@/routes/app.proformas").then((m) => ({ default: m.ProformasPage })),
);
const PurchaseInvoicesPanel = lazy(() =>
  import("@/routes/app.purchases").then((m) => ({
    default: m.PurchasesPage,
  })),
);
const ProcTasksPanel = lazy(() =>
  import("@/routes/app.tasks").then((m) => ({ default: m.TasksPage })),
);

function SectionFallback() {
  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 md:px-8 md:py-8">
      <TableSkeleton rows={6} cols={8} />
    </div>
  );
}

/* Goods-PO statuses that still need procurement attention (not terminal). */
const OPEN_PO_STATUSES = new Set([
  "draft",
  "pending_review",
  "approved",
  "sent",
  "partially_received",
]);

/* Purchase-invoice statuses awaiting processing/approval (not terminal). */
const PENDING_PI_STATUSES = new Set(["draft", "pending", "verified"]);

function ProcurementWorkbenchPage() {
  const { isAdmin, isSuperAdmin, isOperations, isClient, isChecker, isTreasury, roles } = useAuth();
  // Procurement (operations) records and owns supplier invoices — same rule
  // as the standalone page; everyone else stays read-only in this tab.
  const invoicesReadOnly = !(isAdmin || isSuperAdmin || isOperations || roles.includes("procurement") || (isClient && !isChecker && !isTreasury));
  const navigate = useNavigate();
  const [section, setSection] = useState<ProcSection>("workbench");
  const [query, setQuery] = useState("");
  const [supplier, setSupplier] = useState("all");
  const [owner, setOwner] = useState(isOperations ? "procurement" : "all");
  const [page, setPage] = useState(1);
  /* The document a work item wants opened. The target tab reads the id and
   * opens that record's modal, then calls back so the request is cleared. */
  const [pendingDoc, setPendingDoc] = useState<{ docType: string; docId: string } | null>(null);
  const clearPendingDoc = () => setPendingDoc(null);

  /* Row-level open: switch to the doc's tab AND open that very document. */
  function openDoc(t: { doc_type: string; doc_id: string; stage?: string }) {
    const stage = (t.stage ?? "").toLowerCase();
    switch (t.doc_type) {
      case "purchase_order":
        // "Receive the remaining goods" acts on a GRN, not on the PO itself.
        if (stage === "await_goods" || stage === "create_grn") {
          navigate({ to: "/app/grn", search: { createFromPo: t.doc_id } });
          return;
        }
        setPendingDoc({ docType: t.doc_type, docId: t.doc_id });
        setSection("purchase-orders");
        return;
      case "proforma":
        setPendingDoc({ docType: t.doc_type, docId: t.doc_id });
        setSection("proformas");
        return;
      case "purchase_invoice":
        setPendingDoc({ docType: t.doc_type, docId: t.doc_id });
        setSection("purchase-invoices");
        return;
      default:
        navigate({ to: docAppPath(t as any) as any });
    }
  }

  /* ── Open workflow tasks (engine data — same endpoint as My Queue) ── */
  const tasksQ = useQuery({
    queryKey: ["procurement-workbench-tasks"],
    queryFn: () => api.workflowTasks.list({ status: "open" }),
    refetchInterval: 60_000,
  });

  /* ── Goods purchase orders (KPI 1 + KPI 3 + deliveries) ── */
  const posQ = useQuery({
    queryKey: ["procurement-workbench-pos"],
    queryFn: () => api.goodsPurchaseOrders.list(),
  });

  /* ── Purchase invoices (KPI 2) ── */
  const pisQ = useQuery({
    queryKey: ["procurement-workbench-pis"],
    queryFn: () => api.purchaseInvoices.list(),
  });

  /* ── Purchase proformas (activity history) ── */
  const proformasQ = useQuery({
    queryKey: ["procurement-workbench-proformas"],
    queryFn: async () => {
      const data = await api.purchaseOrders.list();
      return (data as any[]).filter((p) => p.side === "purchase");
    },
  });

  /* ── GRNs (KPI 4) ── */
  const grnsQ = useQuery({
    queryKey: ["procurement-workbench-grns"],
    queryFn: () => api.goodsReceipts.list(),
  });

  /* ── Suppliers (filter options) ── */
  const suppliersQ = useQuery({
    queryKey: ["procurement-workbench-suppliers"],
    queryFn: () => api.suppliers.list(),
  });

  const tasks: Task[] = ((tasksQ.data ?? []) as Task[]).filter((t) =>
    PROC_WF_TYPES.has(t.workflow_type),
  );

  const pos: any[] = useMemo(() => posQ.data ?? [], [posQ.data]);
  const pis: any[] = useMemo(() => pisQ.data ?? [], [pisQ.data]);
  const grns: any[] = useMemo(() => grnsQ.data ?? [], [grnsQ.data]);
  const proformas: any[] = useMemo(() => proformasQ.data ?? [], [proformasQ.data]);

  /* ── Summary cards — match the sales workbench using complete datasets ── */
  const summary = useMemo(() => {
    const activePurchaseOrders = pos.filter((po) =>
      OPEN_PO_STATUSES.has(String(po.status ?? "").toLowerCase()),
    );
    const openInvoices = pis.filter(
      (invoice) =>
        !["paid", "rejected", "cancelled"].includes(String(invoice.status ?? "").toLowerCase()),
    );
    return {
      activePurchaseOrders: activePurchaseOrders.length,
      purchaseOrderValue: activePurchaseOrders.reduce(
        (total, po) => total + Number(po.grand_total ?? po.grandTotal ?? po.amount ?? 0),
        0,
      ),
      openInvoices: openInvoices.length,
      invoiceValue: openInvoices.reduce(
        (total, invoice) =>
          total + Number(invoice.amount ?? invoice.grand_total ?? invoice.grandTotal ?? 0),
        0,
      ),
      proformas: proformas.length,
      suppliers: suppliersQ.data?.length ?? 0,
    };
  }, [pos, pis, proformas, suppliersQ.data]);

  /* ── Work-items: compact search/selects (all client-side) ── */
  const filtered = useMemo(() => {
    let list = tasks;
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((t) =>
        [t.doc_number, t.counterparty, t.required_action, t.doc_status]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q)),
      );
    }
    if (supplier !== "all") {
      list = list.filter((t) => (t.counterparty ?? "").toLowerCase() === supplier.toLowerCase());
    }
    if (owner !== "all") {
      list = list.filter((t) => (t.owner_role ?? "").toLowerCase() === owner.toLowerCase());
    }
    // Priority order: overdue → priority → due date → newest
    return [...list].sort(
      (a, b) =>
        Number(!!b.overdue) - Number(!!a.overdue) ||
        (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) ||
        (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") ||
        String(b.created_at).localeCompare(String(a.created_at)),
    );
  }, [tasks, query, supplier, owner]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  useEffect(() => setPage(1), [query, supplier, owner]);
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  /* ── Supplier / owner options derived from live tasks ── */
  const supplierOptions = useMemo(() => {
    const names = new Map<string, string>();
    for (const t of tasks) {
      const raw = (t.counterparty ?? "").trim();
      if (raw) names.set(raw.toLowerCase(), raw);
    }
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  }, [tasks]);
  const ownerOptions = useMemo(() => {
    const roles = new Map<string, string>();
    for (const t of tasks) {
      const raw = (t.owner_role ?? "").trim();
      if (raw) roles.set(raw.toLowerCase(), OWNER_LABEL[raw] ?? raw);
    }
    return [...roles.entries()]
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [tasks]);

  /* ── Priority attention — live exceptions only ── */
  const priority = useMemo(() => {
    const delayed = pos
      .filter((p) => {
        const raw = p.expected_delivery_date ?? p.expected_date ?? p.due_date;
        return (
          raw &&
          daysOverdue(String(raw)) > 0 &&
          OPEN_PO_STATUSES.has(String(p.status ?? "").toLowerCase())
        );
      })
      .map((p) => ({
        poNumber: p.po_number ?? "—",
        supplierName: p.supplier_name ?? p.supplierName ?? "—",
        days: daysOverdue(String(p.expected_delivery_date ?? p.expected_date ?? p.due_date)),
      }))
      .sort((a, b) => b.days - a.days);
    const invoicesAwaiting = pis.filter((i) =>
      PENDING_PI_STATUSES.has(String(i.status ?? "").toLowerCase()),
    ).length;
    const grnsPending = grns.filter((g) =>
      ["draft", "pending"].includes(String(g.status ?? "").toLowerCase()),
    ).length;
    return { delayed, invoicesAwaiting, grnsPending };
  }, [pos, pis, grns]);

  /* ── Upcoming deliveries — only when PO data carries expected dates ── */
  const upcoming = useMemo(() => {
    const rows = pos
      .filter((p) => {
        const raw = p.expected_delivery_date ?? p.expected_date ?? p.due_date;
        return raw && OPEN_PO_STATUSES.has(String(p.status ?? "").toLowerCase());
      })
      .map((p) => {
        const raw = String(p.expected_delivery_date ?? p.expected_date ?? p.due_date);
        const overdueDays = daysOverdue(raw);
        const diffDays = Math.ceil(
          (new Date(raw.slice(0, 10)).getTime() - new Date(todayYMD()).getTime()) / 86400000,
        );
        return {
          supplierName: p.supplier_name ?? p.supplierName ?? "—",
          poNumber: p.po_number ?? "—",
          expected: raw.slice(0, 10),
          overdueDays,
          status: overdueDays > 0 ? "Overdue" : diffDays <= 3 ? "Due Soon" : "On Schedule",
        };
      })
      .sort((a, b) => a.expected.localeCompare(b.expected))
      .slice(0, 5);
    return rows;
  }, [pos]);
  const hasDeliveryData = pos.some(
    (p) => p.expected_delivery_date ?? p.expected_date ?? p.due_date,
  );

  const loading =
    tasksQ.isLoading ||
    posQ.isLoading ||
    pisQ.isLoading ||
    grnsQ.isLoading ||
    proformasQ.isLoading ||
    suppliersQ.isLoading;
  const summaryError = posQ.error ?? pisQ.error ?? proformasQ.error ?? suppliersQ.error;

  return (
    <div>
      <PageHeader
        eyebrow="Procurement"
        title="Procurement Workbench"
        icon={<ShoppingCart className="h-5 w-5" />}
        description="Manage purchase orders, supplier invoices, deliveries and GRNs."
      />

      {/* ── Procurement navigation — same-page sections, no route change ── */}
      <div className="border-b border-border bg-background">
        <div className="mx-auto w-full max-w-[1440px] overflow-x-auto px-4 md:px-8">
          <nav className="flex min-w-max gap-1" aria-label="Procurement sections">
            <NavTab
              label="Workbench"
              active={section === "workbench"}
              onClick={() => setSection("workbench")}
            />
            <NavTab
              label="Suppliers"
              active={section === "suppliers"}
              onClick={() => setSection("suppliers")}
            />
            <NavTab
              label="Purchase Orders"
              active={section === "purchase-orders"}
              onClick={() => setSection("purchase-orders")}
            />
            <NavTab
              label="Purchase Proforma"
              active={section === "proformas"}
              onClick={() => setSection("proformas")}
            />
            <NavTab
              label="Purchase Invoices"
              active={section === "purchase-invoices"}
              onClick={() => setSection("purchase-invoices")}
            />
            <NavTab
              label="Activity History"
              active={section === "tasks"}
              onClick={() => setSection("tasks")}
            />
          </nav>
        </div>
      </div>

      {section === "workbench" ? (
        <div className="mx-auto w-full max-w-[1440px] space-y-6 px-4 py-6 md:px-8 md:py-8 xl:px-10 xl:py-10">
          {/* ── KPI cards — premium round design ── */}
          {loading ? (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              <PremiumKpiSkeleton />
              <PremiumKpiSkeleton />
              <PremiumKpiSkeleton />
              <PremiumKpiSkeleton />
            </div>
          ) : summaryError ? (
            <div
              role="alert"
              className="rounded-2xl border border-sem-critical/20 bg-sem-critical/5 px-5 py-6 text-sm text-sem-critical"
            >
              <p className="font-semibold">Procurement overview could not be loaded</p>
              <p className="mt-1 text-muted-foreground">
                {summaryError instanceof Error
                  ? summaryError.message
                  : "Refresh the page to try again."}
              </p>
            </div>
          ) : (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              <PremiumKpiCard
                label="Active purchase orders"
                value={summary.activePurchaseOrders}
                sub={`${fmtMoney(summary.purchaseOrderValue)} open order value`}
                icon={<ShoppingCart className="h-5 w-5" />}
                onClick={() => setSection("purchase-orders")}
              />
              <PremiumKpiCard
                label="Open supplier invoices"
                value={summary.openInvoices}
                sub={`${fmtMoney(summary.invoiceValue)} outstanding`}
                icon={<FileText className="h-5 w-5" />}
                tone="amber"
                onClick={() => setSection("purchase-invoices")}
              />
              <PremiumKpiCard
                label="Purchase proformas"
                value={summary.proformas}
                sub="Purchase-side proformas"
                icon={<FileCheck2 className="h-5 w-5" />}
                tone="blue"
                onClick={() => setSection("proformas")}
              />
              <PremiumKpiCard
                label="Suppliers"
                value={summary.suppliers}
                sub="Supplier accounts"
                icon={<Building2 className="h-5 w-5" />}
                tone="green"
                onClick={() => setSection("suppliers")}
              />
            </div>
          )}

          {/* ── Search & filters — compact row ── */}
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card p-3 shadow-sm">
            <div className="relative min-w-[260px] flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search document, supplier…"
                aria-label="Search procurement work items"
                className="h-10 w-full rounded-xl border border-border bg-background pl-10 pr-4 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <select
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
              aria-label="Filter by supplier"
              className="h-10 min-w-[200px] rounded-xl border border-border bg-background px-4 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="all">All suppliers</option>
              {supplierOptions.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <select
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              aria-label="Filter by owner"
              className="h-10 min-w-[180px] rounded-xl border border-border bg-background px-4 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="all">All owners</option>
              {ownerOptions.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          {/* ── Main content: work items + right rail ── */}
          <div className="grid min-w-0 grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_320px] xl:gap-8">
            {/* LEFT — Procurement work items */}
            <section className="min-w-0 space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-foreground">Procurement work items</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Purchase documents that need action before the next step.
                  </p>
                </div>
                <button
                  onClick={() => setSection("tasks")}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/80"
                >
                  View all <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>

              {loading ? (
                <PremiumTableSkeleton />
              ) : filtered.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border bg-card p-12 text-center">
                  <ShoppingCart className="mx-auto h-8 w-8 text-muted-foreground" />
                  <h3 className="mt-4 text-sm font-semibold text-foreground">
                    You're all caught up
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    No procurement work currently requires your attention.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-border bg-card shadow-sm">
                  <table className="table-premium w-full min-w-[720px] text-sm">
                    <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                      <tr className="border-b border-border/60">
                        <th className="px-4 py-3.5 font-semibold">Document</th>
                        <th className="px-4 py-3.5 font-semibold">Supplier</th>
                        <th className="px-4 py-3.5 text-right font-semibold">Value</th>
                        <th className="px-4 py-3.5 font-semibold">Status</th>
                        <th className="px-4 py-3.5 font-semibold">Next step</th>
                        <th className="px-4 py-3.5 text-right font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {pageItems.map((t) => {
                        const overdue = t.overdue === true;
                        return (
                          <tr key={t.id} className="group hover:bg-muted/30 transition-colors">
                            {/* Document */}
                            <td className="px-4 py-4">
                              <div className="flex flex-col gap-1">
                                <button
                                  onClick={() => openDoc(t)}
                                  className="font-mono text-xs font-semibold tracking-tight text-foreground hover:text-primary"
                                  title={`Open ${WF_TYPE_LABEL[t.workflow_type] ?? t.workflow_type}`}
                                >
                                  {t.doc_number ?? "—"}
                                </button>
                                <div className="flex items-center gap-2">
                                  <span className="text-[9px] uppercase tracking-wider text-muted-foreground">
                                    {WF_TYPE_LABEL[t.workflow_type] ?? t.workflow_type}
                                  </span>
                                  {overdue && (
                                    <span className="inline-flex items-center gap-1 text-[9px] font-medium text-destructive">
                                      <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
                                      Overdue
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>

                            {/* Supplier */}
                            <td className="px-4 py-4">
                              <span className="text-xs text-foreground">
                                {t.counterparty ?? "—"}
                              </span>
                            </td>

                            {/* Value */}
                            <td className="px-4 py-4 text-right">
                              <span className="num text-xs font-medium text-foreground">
                                {t.amount != null ? fmtMoney(t.amount) : "—"}
                              </span>
                            </td>

                            {/* Status */}
                            <td className="px-4 py-4">
                              {t.doc_status ? (
                                <StatusPill status={t.doc_status} />
                              ) : (
                                <span className="text-xs text-muted-foreground">—</span>
                              )}
                            </td>

                            {/* Next Step */}
                            <td className="px-4 py-4 max-w-[200px] truncate">
                              <span
                                className="text-xs text-muted-foreground"
                                title={t.required_action}
                              >
                                {t.required_action}
                              </span>
                            </td>

                            {/* Action */}
                            <td className="px-4 py-4 text-right">
                              <button
                                onClick={() => openDoc(t)}
                                className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md"
                              >
                                {actionLabel(t)} <ArrowRight className="h-3 w-3" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {totalPages > 1 && (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    Showing {(safePage - 1) * PAGE_SIZE + 1}
                    {"–"}
                    {Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      disabled={safePage <= 1}
                      className="h-7 w-7 items-center justify-center rounded-lg border border-border transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40"
                      aria-label="Previous page"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="px-1 font-medium">
                      {safePage} / {totalPages}
                    </span>
                    <button
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage >= totalPages}
                      className="h-7 w-7 items-center justify-center rounded-lg border border-border transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40"
                      aria-label="Next page"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* RIGHT rail — Priority attention + Upcoming deliveries */}
            <div className="grid min-w-0 gap-6 md:grid-cols-2 xl:grid-cols-1">
              <section className="min-w-0 space-y-5 rounded-2xl border border-border bg-card p-5 shadow-sm">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold text-foreground">Priority attention</h2>
                  <button
                    onClick={() => setSection("tasks")}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/80"
                  >
                    View all <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
                {loading ? (
                  <div className="space-y-3">
                    <div className="h-4 w-24 rounded-full bg-muted/40 animate-pulse" />
                    <div className="h-4 w-32 rounded-full bg-muted/40 animate-pulse" />
                  </div>
                ) : priority.delayed.length === 0 &&
                  priority.invoicesAwaiting === 0 &&
                  priority.grnsPending === 0 ? (
                  <div className="rounded-xl border border-dashed border-border bg-card p-6 text-center">
                    <PackageCheck className="mx-auto h-6 w-6 text-sem-success" />
                    <h3 className="mt-3 text-sm font-semibold text-foreground">
                      You're all caught up
                    </h3>
                    <p className="mt-1 text-sm text-muted-foreground">
                      No procurement work currently requires your attention.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-sm font-semibold text-foreground">
                          Delayed deliveries
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          Supplier deliveries past expected date
                        </div>
                      </div>
                      <span
                        className={`num text-sm font-semibold ${
                          priority.delayed.length > 0 ? "text-destructive" : "text-muted-foreground"
                        }`}
                      >
                        {priority.delayed.length}
                      </span>
                    </div>
                    <div className="flex items-start justify-between gap-3 border-t border-border/60 pt-4">
                      <div>
                        <div className="text-sm font-semibold text-foreground">
                          Invoices awaiting approval
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          The recorder can approve for payment
                        </div>
                      </div>
                      <span
                        className={`num text-sm font-semibold ${
                          priority.invoicesAwaiting > 0
                            ? "text-sem-attention"
                            : "text-muted-foreground"
                        }`}
                      >
                        {priority.invoicesAwaiting}
                      </span>
                    </div>
                    <div className="flex items-start justify-between gap-3 border-t border-border/60 pt-4">
                      <div>
                        <div className="text-sm font-semibold text-foreground">GRNs pending</div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          Warehouse confirmation required
                        </div>
                      </div>
                      <span
                        className={`num text-sm font-semibold ${
                          priority.grnsPending > 0 ? "text-sem-attention" : "text-muted-foreground"
                        }`}
                      >
                        {priority.grnsPending}
                      </span>
                    </div>
                    {priority.delayed.length > 0 && (
                      <div className="rounded-xl border border-destructive/20 bg-destructive/5 p-4">
                        <div className="flex items-start gap-2.5">
                          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                          <div>
                            <p className="text-xs leading-relaxed text-destructive/90">
                              {priority.delayed[0].poNumber} from {priority.delayed[0].supplierName}{" "}
                              is {priority.delayed[0].days}{" "}
                              {priority.delayed[0].days === 1 ? "day" : "days"} overdue.
                            </p>
                            <p className="mt-1 text-[10px] text-muted-foreground">
                              Follow up for delivery.
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Upcoming deliveries */}
              {hasDeliveryData && (
                <section className="min-w-0 rounded-2xl border border-border bg-card p-5 shadow-sm">
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="text-lg font-semibold text-foreground">Upcoming deliveries</h2>
                    <button
                      onClick={() => setSection("purchase-orders")}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/80"
                    >
                      View all <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="space-y-3">
                    {upcoming.map((d) => (
                      <div
                        key={d.poNumber}
                        className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3.5 hover:border-primary/30 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-foreground">
                            {d.supplierName}
                          </div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {d.poNumber} &middot; {fmtDate(d.expected)}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-md border px-2.5 py-0.5 text-[10px] font-medium ${
                            d.status === "Overdue"
                              ? "border-destructive/30 bg-destructive/10 text-destructive"
                              : d.status === "Due Soon"
                                ? "border-sem-attention/30 bg-sem-attention/10 text-sem-attention"
                                : "border-primary/20 bg-primary-soft text-primary"
                          }`}
                        >
                          {d.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      ) : (
        <Suspense fallback={<SectionFallback />}>
          {section === "suppliers" && <SuppliersPanel />}
          {section === "purchase-orders" && (
            <PurchaseOrdersPanel
              openPo={pendingDoc?.docType === "purchase_order" ? pendingDoc.docId : undefined}
              onOpenHandled={clearPendingDoc}
            />
          )}
          {section === "proformas" && (
            <ProformasPanel
              side="purchase"
              pfId={pendingDoc?.docType === "proforma" ? pendingDoc.docId : undefined}
              onPfHandled={clearPendingDoc}
            />
          )}
          {section === "purchase-invoices" && (
            <PurchaseInvoicesPanel
              viewOnly={invoicesReadOnly}
              openInvoice={
                pendingDoc?.docType === "purchase_invoice" ? pendingDoc.docId : undefined
              }
              onOpenHandled={clearPendingDoc}
            />
          )}
          {section === "tasks" && (
            <ProcActivityPanel
              pos={pos}
              pis={pis}
              proformas={proformas}
              onViewPo={(id) => {
                setSection("purchase-orders");
                setPendingDoc({ docType: "purchase_order", docId: id ?? "" });
              }}
              onViewPi={(id) => {
                setSection("purchase-invoices");
                setPendingDoc({ docType: "purchase_invoice", docId: id ?? "" });
              }}
              onViewProforma={(id) => {
                setSection("proformas");
                setPendingDoc({ docType: "proforma", docId: id ?? "" });
              }}
            />
          )}
        </Suspense>
      )}
    </div>
  );
}

/* ── Nav tab — same-page button; active = blue text + blue bottom border ── */
function NavTab({
  label,
  active = false,
  onClick,
}: {
  label: string;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 text-[13px] font-medium transition-colors ${
        active
          ? "border-primary text-primary"
          : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
      }`}
    >
      {label}
    </button>
  );
}

/* ── KPI card — white, thin border, icon tile, big number ── */
function KpiCard({
  label,
  value,
  sub,
  icon,
  tone = "neutral",
  onClick,
}: {
  label: string;
  value: number;
  sub: string;
  icon: React.ReactNode;
  tone?: "neutral" | "amber" | "blue" | "green";
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-xl border bg-card p-5 text-left shadow-card transition-all duration-200 hover:shadow-card-hover ${
        onClick ? "cursor-pointer" : "cursor-default"
      } ${tone === "amber" ? "border-sem-attention/30" : tone === "green" ? "border-sem-success/25" : "border-border"}`}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </p>
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${toneCls(tone)}`}
        >
          {icon}
        </div>
      </div>
      <div className="num mt-2 text-3xl font-semibold tracking-tight text-foreground">{value}</div>
      <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
    </button>
  );
}

function toneCls(tone: "neutral" | "amber" | "blue" | "green"): string {
  switch (tone) {
    case "amber":
      return "border-sem-attention/25 bg-sem-attention/10 text-sem-attention";
    case "blue":
      return "border-primary/20 bg-primary-soft text-primary";
    case "green":
      return "border-sem-success/25 bg-sem-success/10 text-sem-success";
    default:
      return "border-primary/20 bg-primary-soft text-primary";
  }
}

/* ── Premium KPI Card ── */
function PremiumKpiCard({
  label,
  value,
  sub,
  icon,
  tone = "neutral",
  onClick,
}: {
  label: string;
  value: number | string;
  sub: string;
  icon: React.ReactNode;
  tone?: "neutral" | "amber" | "blue" | "green";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-2xl border border-border/80 bg-card p-5 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </p>
        <div
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${toneCls(tone)}`}
        >
          {icon}
        </div>
      </div>
      <div className="num mt-3 text-2xl font-semibold tracking-tight text-foreground">{value}</div>
      <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
    </button>
  );
}

/* ── Premium KPI Skeleton ── */
function PremiumKpiSkeleton() {
  return (
    <div className="rounded-2xl border border-border/80 bg-card p-5 text-left shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="h-3 w-32 rounded-full bg-muted/40 animate-pulse" />
        <div className="h-9 w-9 rounded-full bg-muted/40 animate-pulse" />
      </div>
      <div className="mt-2 h-8 w-24 rounded-full bg-muted/40 animate-pulse" />
      <p className="mt-1 h-3 w-40 rounded-full bg-muted/40 animate-pulse" />
    </div>
  );
}

/* ── Premium Table Skeleton ── */
function PremiumTableSkeleton() {
  return (
    <div className="-mx-4 overflow-x-auto">
      <table className="table-premium w-full min-w-[720px] text-sm">
        <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
          <tr className="border-b border-border/60">
            <th className="px-4 py-3.5 font-semibold">Document</th>
            <th className="px-4 py-3.5 font-semibold">Supplier</th>
            <th className="px-4 py-3.5 text-right font-semibold">Value</th>
            <th className="px-4 py-3.5 font-semibold">Status</th>
            <th className="px-4 py-3.5 font-semibold">Next step</th>
            <th className="px-4 py-3.5 text-right font-semibold">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/50">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <tr key={i} className="group hover:bg-muted/30 transition-colors">
              <td className="px-4 py-4">
                <div className="h-4 w-32 rounded-full bg-muted/40 animate-pulse" />
                <div className="mt-1 h-3 w-48 rounded-full bg-muted/40 animate-pulse" />
              </td>
              <td className="px-4 py-4">
                <div className="h-4 w-24 rounded-full bg-muted/40 animate-pulse" />
              </td>
              <td className="px-4 py-4 text-right">
                <div className="h-4 w-20 rounded-full bg-muted/40 animate-pulse" />
              </td>
              <td className="px-4 py-4">
                <div className="h-4 w-24 rounded-full bg-muted/40 animate-pulse" />
              </td>
              <td className="px-4 py-4 max-w-[200px]">
                <div className="h-4 w-40 rounded-full bg-muted/40 animate-pulse" />
              </td>
              <td className="px-4 py-4 text-right">
                <div className="h-4 w-16 rounded-full bg-muted/40 animate-pulse" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

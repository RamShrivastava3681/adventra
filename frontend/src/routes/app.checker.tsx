import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import api from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import {
  PageHeader,
  Card,
  EmptyState,
  fmtMoney,
  fmtDate,
} from "@/components/ledger-ui";
import { statusLabel } from "@/lib/doc-impact";
import {
  ClipboardCheck,
  Check,
  Lock,
  FileMinus,
  FilePlus,
  Eye,
  ListChecks,
  ShoppingBag,
  Package,
  FileText,
  Info,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  X,
  Loader2,
} from "lucide-react";
import { TableSkeleton, StatSkeleton } from "@/components/skeletons";
import { toast } from "sonner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { InvoiceDetailModal, ProformaDetailModal, PurchaseOrderDetailModal } from "@/components/document-view";

export const Route = createFileRoute("/app/checker")({
  component: CheckerPage,
});

/* ────────────────────────────────────────────────────────────────────────────
 * Field audit (source of truth for what the workbench may display)
 * ---------------------------------------------------------------------------
 * Doc type            | Creator name on row            | Submission timestamp
 * Sales Orders (SO)   | salesperson_name               | created_at
 * Purchase Orders(PO) | buyer_name                     | created_at
 * Sales Invoices (SI) | salesperson_name (goods) / —   | created_at
 * Purchase InvoicesPI | — (client_id only)             | created_at
 * Proformas (PF)      | — (client_id only)             | created_at
 * Credit/Debit Notes  | — (client_id only)             | created_at
 *
 * client_id → name resolution uses the existing admin-only /admin/users
 * endpoint (fetched only when the viewer is an admin). Checkers see direct
 * names where the document stores them; otherwise "—". No backend changes.
 *
 * Approval ageing buckets are computed client-side from created_at:
 *   Due Today = age 0 · This Week = age 1–7 · Overdue = age > 7
 * ──────────────────────────────────────────────────────────────────────── */

type Row = {
  kind: "sale" | "purchase";
  id: string;
  invoice_number: string;
  amount: number;
  po_number?: string | null;
  advance: number;
  net: number;
  issue_date: string | null;
  due_date: string | null;
  party: string;
  client_id?: string | null;
  noa_status?: string;
  noa_comments?: string | null;
  /** Raw document from the list endpoint — powers the read-only View modal. */
  raw: any;
};

/* ── Workbench nav tabs (in-page filter state — no new routes) ── */
type TabKey = "queue" | "po" | "approved" | "returned" | "history";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "queue", label: "Approval Queue" },
  { key: "po", label: "Purchase Orders" },
  { key: "approved", label: "Approved" },
  { key: "returned", label: "Returned" },
  { key: "history", label: "Approval History" },
];

type ItemType = "purchase_order" | "proforma" | "note";

const TYPE_LABEL: Record<ItemType, string> = {
  purchase_order: "Purchase Order",
  proforma: "Proforma",
  note: "Credit / Debit Note",
};

const TAB_TO_TYPE: Partial<Record<TabKey, ItemType>> = {
  po: "purchase_order",
};

/** Whole-day age of an ISO timestamp (local midnights, never negative). */
function ageDaysSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso);
  if (isNaN(t.getTime())) return null;
  const a = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const now = new Date();
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(0, Math.floor((b - a) / 86400000));
}

/* ── Unified queue row: one shape across document types ── */
type QueueItem = {
  key: string;
  type: ItemType;
  docNumber: string;
  /* Lifecycle status code — displayed via the shared statusLabel() helper. */
  statusCode?: string | null;
  createdBy: string | null;
  value: number;
  valueSub?: string | null;
  submittedOn: string | null;
  summary: string;
  ageDays: number | null;
  selfCreated: boolean;
  /* existing read-only review experience for this row (modal opener) */
  onReview: (() => void) | null;
  /* existing decision actions — wired verbatim to the current mutations */
  onApprove: () => void;
  onReject: () => void;
  approveLabel: string;
  rejectLabel: string;
  approvePending: boolean;
  noaStatus?: string | null;
  noaComments?: string | null;
};

function CheckerPage() {
  const { isAdmin, isChecker, user } = useAuth();
  const canReview = isAdmin || isChecker;
  const qc = useQueryClient();

  const [tab, setTab] = useState<TabKey>("queue");
  const [queueFilter, setQueueFilter] = useState<"all" | "proforma" | "note">("all");
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 15;

  const [viewInv, setViewInv] = useState<{ kind: "sale" | "purchase"; raw: any } | null>(null);
  const [viewNote, setViewNote] = useState<{ note: any; selfCreated: boolean } | null>(null);
  const [approveFor, setApproveFor] = useState<{ row: Row; utr: string; amount: string } | null>(null);
  const [viewPf, setViewPf] = useState<any | null>(null);
  const [viewPo, setViewPo] = useState<any | null>(null);

  /* ── Pending queues — queries unchanged from the original checker page ── */

  const purchasesQ = useQuery({
    queryKey: ["checker-purchases"],
    queryFn: async () => {
      const data = await api.purchaseInvoices.list();
      // New lifecycle: creator marks the invoice Verified; the checker approves
      // it for payment. Legacy "pending" invoices still surface here too.
      return data.filter((p: any) => ["verified", "pending"].includes(p.status));
    },
  });

  const reviewPurchase = useMutation({
    mutationFn: async ({ id, decision }: { id: string; decision: "approved" | "disputed" }) => {
      // Approve → Approved for Payment (enters the AP queue). Dispute → back
      // to draft so the creator can fix it.
      await api.purchaseInvoices.update(id, {
        status: decision === "approved" ? "approved_for_payment" : "draft",
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["checker-purchases"] });
      qc.invalidateQueries({ queryKey: ["purchase_invoices"] });
      qc.invalidateQueries({ queryKey: ["queue-purchases"] });
      toast.success("Decision recorded");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  // Reject-with-reason prompt state for purchase orders.
  const [poRejectFor, setPoRejectFor] = useState<{ id: string; number: string } | null>(null);

  // Resolve counterparty names for proformas (debtor for sales, supplier/vendor for purchase)
  const partiesQ = useQuery({
    queryKey: ["checker-parties"],
    queryFn: async () => {
      const [debtors, suppliers, vendors] = await Promise.all([
        api.debtors.list(),
        api.suppliers.list(),
        api.vendors.list(),
      ]);
      const map: Record<string, string> = {};
      for (const d of debtors) map[d.id] = d.name;
      for (const s of suppliers) map[s.id] = s.company_name ?? s.companyName ?? s.name;
      for (const v of vendors) map[v.id] = v.name;
      return map;
    },
  });
  const partyMap = partiesQ.data ?? {};
  const pfParty = (p: any) =>
    (p.side === "sales" ? partyMap[p.debtor_id] : partyMap[p.vendor_id]) ?? "—";

  const notesQ = useQuery({
    queryKey: ["checker-notes"],
    queryFn: async () => {
      const data = await api.creditDebitNotes.list();
      return data.filter((n: any) => n.status === "pending" || n.status === "issued");
    },
  });

  const reviewNote = useMutation({
    mutationFn: async ({
      id,
      decision,
      purchaseReturnId,
    }: {
      id: string;
      decision: "approved" | "rejected";
      purchaseReturnId?: string | null;
    }) => {
      // A debit note raised by a purchase return carries the whole return: the
      // checker's decision must approve/reject the return (stock + credit),
      // not just flip the note status.
      if (purchaseReturnId) {
        return decision === "approved"
          ? await api.purchaseReturns.approve(purchaseReturnId)
          : await api.purchaseReturns.reject(purchaseReturnId);
      }
      await api.creditDebitNotes.update(id, { status: decision });
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["checker-notes"] });
      qc.invalidateQueries({ queryKey: ["credit-debit-notes"] });
      qc.invalidateQueries({ queryKey: ["queue-notes"] });
      qc.invalidateQueries({ queryKey: ["purchase-returns"] });
      qc.invalidateQueries({ queryKey: ["purchase_invoices"] });
      qc.invalidateQueries({ queryKey: ["supplier-credits"] });
      qc.invalidateQueries({ queryKey: ["stock_movements_all"] });
      qc.invalidateQueries({ queryKey: ["tally-records"] });
      qc.invalidateQueries({ queryKey: ["tally-overview"] });
      qc.invalidateQueries({ queryKey: ["tally-records"] });
      qc.invalidateQueries({ queryKey: ["tally-overview"] });
      toast.success(
        vars.purchaseReturnId
          ? vars.decision === "approved"
            ? "Purchase return approved — stock reduced and debit note applied"
            : "Purchase return rejected"
          : "Note decision recorded",
      );
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  const approveNote = (id: string, purchaseReturnId?: string | null) =>
    reviewNote.mutate({ id, decision: "approved", purchaseReturnId: purchaseReturnId ?? null });

  const rejectNote = (id: string, purchaseReturnId?: string | null) =>
    reviewNote.mutate({ id, decision: "rejected", purchaseReturnId: purchaseReturnId ?? null });

  // Goods purchase orders awaiting the checker's approval.
  const posQ = useQuery({
    queryKey: ["checker-pos"],
    queryFn: async () => {
      const data = await api.goodsPurchaseOrders.list();
      return data.filter((p: any) => p.status === "pending_review");
    },
  });

  const reviewPO = useMutation({
    mutationFn: async ({
      id,
      decision,
      comments,
    }: {
      id: string;
      decision: "approved" | "draft";
      comments?: string;
    }) => {
      // Two-checker rule: each checker signs once. The PO only becomes
      // "approved" and advances after a second, distinct checker approves.
      // Reject sends it back to draft with the checker's reason.
      return await api.goodsPurchaseOrders.checkerApprove(
        id,
        decision === "approved" ? "approve" : "reject",
        comments,
      );
    },
    onSuccess: (data: any, vars) => {
      qc.invalidateQueries({ queryKey: ["checker-pos"] });
      qc.invalidateQueries({ queryKey: ["goods-pos"] });
      qc.invalidateQueries({ queryKey: ["goods-pos-for-pi"] });
      qc.invalidateQueries({ queryKey: ["goods-pos-for-convert"] });
      if (vars.decision !== "approved") {
        toast.success("Purchase order rejected");
      } else if (["approved", "sent"].includes(data?.status)) {
        toast.success("Second checker approved — purchase order sent to the next workflow");
      } else {
        toast.success("Approval recorded — a second checker must still approve");
      }
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  /* ── Invoice rows (kept for the UTR approve modal + sales NOA context) ── */
  const invoiceRows: Row[] = [
    ...((purchasesQ.data ?? []) as Array<Record<string, any>>).map((p): Row => {
      const storedAdv = Number(p.advance_deducted ?? 0);
      const adv = storedAdv > 0 ? storedAdv : 0;
      const amt = Number(p.amount ?? p.grand_total ?? 0);
      const net = storedAdv > 0 ? amt : Math.max(0, amt - adv);
      return {
        kind: "purchase",
        id: p.id,
        invoice_number: p.invoice_number,
        amount: amt,
        po_number: p.goods_po_number ?? p.po_number,
        advance: adv,
        net,
        issue_date: p.issue_date,
        due_date: p.due_date,
        party: p.supplier_name ?? partyMap[p.vendor_id] ?? p.vendor?.name ?? "—",
        client_id: p.client_id,
        raw: p,
      };
    }),
  ];
  /* ── Creator-name resolution (admin only — /admin/users is admin-gated) ── */
  const usersQ = useQuery({
    queryKey: ["checker-users"],
    enabled: !!isAdmin,
    retry: false,
    queryFn: async () => {
      try {
        return await api.admin.users();
      } catch {
        return [];
      }
    },
  });
  const userMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const u of usersQ.data ?? []) {
      m[u.id] = u.contact_name ?? u.contactName ?? u.name ?? u.email;
    }
    return m;
  }, [usersQ.data]);

  function creatorFor(direct: string | null | undefined, clientId?: string | null) {
    if (direct) return direct;
    if (isAdmin) return userMap[clientId ?? ""] ?? null;
    return null;
  }

  /* ── Unified queue across all document types ── */
  const items: QueueItem[] = useMemo(() => {
    const out: QueueItem[] = [];

    // Purchase orders
    for (const p of (posQ.data ?? []) as any[]) {
      const lineCount = (p.lines ?? []).reduce(
        (n: number, l: any) => n + (Number(l.ordered_qty) || 0),
        0,
      );
      const approvedByMe = p.first_checker_id === user?.id || p.second_checker_id === user?.id;
      const priorApproval = p.first_checker_name
        ? ` · Approved by ${p.first_checker_name} (1 of 2)`
        : "";
      out.push({
        key: `po-${p.id}`,
        type: "purchase_order",
        docNumber: p.po_number,
        statusCode: p.status,
        createdBy: creatorFor(null, p.client_id),
        value: Number(p.grand_total) || 0,
        submittedOn: p.created_at,
        summary: `Supplier order · ${lineCount.toLocaleString()} units${p.supplier_name ? ` · ${p.supplier_name}` : ""}${priorApproval}`,
        ageDays: ageDaysSince(p.created_at),
        selfCreated: p.client_id === user?.id && !isAdmin,
        onReview: () => setViewPo(p),
        onApprove: () =>
          !isChecker
            ? toast.error("Only checkers and admin+checkers can approve purchase orders")
            : approvedByMe
              ? toast.info("You already approved — a second checker must sign off")
              : reviewPO.mutate({ id: p.id, decision: "approved" }),
        onReject: () =>
          isChecker
            ? setPoRejectFor({ id: p.id, number: p.po_number })
            : toast.error("Only checkers and admin+checkers can reject purchase orders"),
        approveLabel: approvedByMe ? "You approved (1 of 2)" : "Approve",
        rejectLabel: "Reject",
        approvePending: reviewPO.isPending,
      });
    }

    // Purchase invoices
    for (const p of (purchasesQ.data ?? []) as any[]) {
      out.push({
        key: `pi-${p.id}`,
        type: "proforma", // reuse proforma type for display (or note)
        docNumber: p.invoice_number,
        statusCode: p.status,
        createdBy: creatorFor(null, p.client_id),
        value: Number(p.amount ?? p.grand_total ?? 0),
        submittedOn: p.created_at,
        summary: `Supplier invoice${p.supplier_name ? ` from ${p.supplier_name}` : ""}`,
        ageDays: ageDaysSince(p.created_at),
        selfCreated: p.client_id === user?.id && !isAdmin,
        onReview: () =>
          setViewInv({ kind: "purchase", raw: invoiceRows.find((r) => r.id === p.id)?.raw ?? p }),
        onApprove: () => reviewPurchase.mutate({ id: p.id, decision: "approved" }),
        onReject: () => reviewPurchase.mutate({ id: p.id, decision: "disputed" }),
        approveLabel: "Approve",
        rejectLabel: "Dispute",
        approvePending: reviewPurchase.isPending,
      });
    }

    // Credit / debit notes
    for (const n of (notesQ.data ?? []) as any[]) {
      out.push({
        key: `note-${n.id}`,
        type: "note",
        docNumber: n.note_number,
        statusCode: n.status,
        createdBy: creatorFor(null, n.client_id),
        value: Number(n.amount) || 0,
        submittedOn: n.created_at,
        summary: `${n.kind === "credit" ? "Credit" : "Debit"} note${n.purchase_return_number ? ` · return ${n.purchase_return_number}` : ""}${n.reason ? ` · ${n.reason}` : ""}`,
        ageDays: ageDaysSince(n.created_at),
        selfCreated: n.client_id === user?.id && !isAdmin,
        // Notes open a dedicated read-only detail view where the checker can
        // approve/reject. Credit notes raised from sales returns appear here.
        onReview: () => {
          const sc = n.client_id === user?.id && !isAdmin;
          setViewNote({ note: n, selfCreated: sc });
        },
        onApprove: () =>
          reviewNote.mutate({
            id: n.id,
            decision: "approved",
            purchaseReturnId: n.purchase_return_id ?? null,
          }),
        onReject: () =>
          reviewNote.mutate({
            id: n.id,
            decision: "rejected",
            purchaseReturnId: n.purchase_return_id ?? null,
          }),
        approveLabel: "Approve",
        rejectLabel: "Reject",
        approvePending: reviewNote.isPending,
      });
    }

    // Oldest first — overdue items naturally rise to the top.
    out.sort((a, b) => (b.ageDays ?? -1) - (a.ageDays ?? -1));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    posQ.data,
    purchasesQ.data,
    notesQ.data,
    partyMap,
    userMap,
    isAdmin,
    isChecker,
    user?.id,
  ]);

  /* ── Past decisions by this checker (verbatim from the original page) ── */
  const historyQ = useQuery({
    queryKey: ["checker-history", user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const [purchases, proformas, pos, notes] = await Promise.all([
        api.purchaseInvoices.list(),
        api.purchaseOrders.list(),
        api.goodsPurchaseOrders.list(),
        api.creditDebitNotes.list(),
      ]);
      const uid = user!.id;
      const rows: Array<{
        kind: string;
        doc_number: string;
        party: string;
        action: string;
        detail: string | null;
        reviewed_at: string;
        side: "sale" | "purchase" | "proforma" | "po" | "note";
      }> = [];
      for (const p of purchases) {
        if ((p as any).reviewed_by === uid && (p as any).reviewed_at) {
          rows.push({
            kind: "Purchase Invoice",
            doc_number: p.invoice_number,
            party: p.supplier_name ?? "—",
            action: (p as any).status === "approved_for_payment" ? "Approved" : "Disputed",
            detail: null,
            reviewed_at: (p as any).reviewed_at,
            side: "purchase",
          });
        }
      }
      for (const pf of proformas) {
        if ((pf as any).proforma_reviewed_by === uid && (pf as any).proforma_reviewed_at) {
          rows.push({
            kind: "Proforma",
            doc_number: pf.proforma_number ?? "—",
            party: pfParty(pf),
            action: (pf as any).proforma_status === "approved" ? "Approved" : "Rejected",
            detail: null,
            reviewed_at: (pf as any).proforma_reviewed_at,
            side: "proforma",
          });
        }
      }
      for (const po of pos) {
        if ((po as any).reviewed_by === uid && (po as any).reviewed_at) {
          rows.push({
            kind: "Purchase Order",
            doc_number: po.po_number,
            party: po.supplier_name ?? "—",
            action: (po as any).status === "approved" ? "Approved" : "Rejected",
            detail: null,
            reviewed_at: (po as any).reviewed_at,
            side: "po",
          });
        }
      }
      for (const n of notes) {
        if ((n as any).reviewed_by === uid && (n as any).reviewed_at) {
          rows.push({
            kind: n.kind === "credit" ? "Credit Note" : "Debit Note",
            doc_number: n.note_number,
            party: n.counterparty ?? "—",
            action: (n as any).status === "approved" ? "Approved" : "Rejected",
            detail: null,
            reviewed_at: (n as any).reviewed_at,
            side: n.kind === "credit" ? "sale" : "purchase",
          });
        }
      }
      rows.sort(
        (a, b) =>
          new Date(b.reviewed_at).getTime() - new Date(a.reviewed_at).getTime(),
      );
      return rows;
    },
  });

  /* ── Derived: counts, filtering, ageing buckets, pagination ── */
  const countPO = (posQ.data ?? []).length;
  const countInv = (purchasesQ.data ?? []).length + (notesQ.data ?? []).length;
  const countTotal =
    countPO + countInv;

  const isHistoryTab = tab === "approved" || tab === "returned" || tab === "history";

  const visibleItems = useMemo(() => {
    let list = items;
    const t = TAB_TO_TYPE[tab];
    if (t) list = list.filter((i) => i.type === t);
    else if (tab === "queue") {
      if (queueFilter === "proforma") list = list.filter((i) => i.type === "proforma");
      else if (queueFilter === "note") list = list.filter((i) => i.type === "note");
      // "all" keeps every type
    }
    return list;
  }, [items, tab, queueFilter]);

  const buckets = useMemo(() => {
    let overdue = 0;
    let today = 0;
    let week = 0;
    for (const i of items) {
      if (i.ageDays == null) continue;
      if (i.ageDays > 7) overdue++;
      else if (i.ageDays === 0) today++;
      else week++;
    }
    return { overdue, today, week };
  }, [items]);

  const totalPages = Math.max(1, Math.ceil(visibleItems.length / PAGE_SIZE));
  useEffect(() => {
    setPage(1);
  }, [tab, queueFilter]);
  const safePage = Math.min(page, totalPages);
  const pageItems = visibleItems.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const historyFiltered = useMemo(() => {
    const h = historyQ.data ?? [];
    if (tab === "approved") return h.filter((x) => x.action === "Approved" || x.action === "Confirmed");
    if (tab === "returned") return h.filter((x) => x.action !== "Approved" && x.action !== "Confirmed");
    return h;
  }, [historyQ.data, tab]);

  const queueLoading =
    purchasesQ.isLoading ||
    posQ.isLoading ||
    notesQ.isLoading;

  const todayLabel = new Date().toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  /* ── Ageing pill on the Document cell — color only where it means priority ── */
  const AgeDot = ({ days }: { days: number | null }) => {
    if (days == null) return null;
    if (days > 7)
      return (
        <span
          className="inline-flex items-center gap-1 text-[10px] font-medium text-destructive"
          title="Waiting more than 7 days"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
          {days}d
        </span>
      );
    if (days >= 4)
      return (
        <span
          className="inline-flex items-center gap-1 text-[10px] font-medium text-sem-attention"
          title="Waiting 4–7 days"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-sem-attention" />
          {days}d
        </span>
      );
    return null;
  };

  return (
    <div>
      <PageHeader
        eyebrow="Checker"
        title="Checker Workbench"
        icon={<ClipboardCheck className="h-5 w-5" />}
        description="Review and approve documents"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {!isHistoryTab && tab === "queue" && (
              <Select value={queueFilter} onValueChange={(v) => setQueueFilter(v as any)}>
                <SelectTrigger className="h-9 w-[170px] bg-card text-sm">
                  <SelectValue placeholder="Queue" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All document types</SelectItem>
                  <SelectItem value="proforma">Proforma advances</SelectItem>
                  <SelectItem value="note">Credit / Debit notes</SelectItem>
                </SelectContent>
              </Select>
            )}
            <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
              <CalendarDays className="h-3.5 w-3.5" />
              {todayLabel}
            </span>
          </div>
        }
      />

      {/* ── Checker navigation ── */}
      <div className="border-b border-border bg-background">
        <div className="mx-auto w-full max-w-[1440px] overflow-x-auto px-4 md:px-8">
          <nav className="flex min-w-max gap-1" aria-label="Checker sections">
            {TABS.map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                aria-current={tab === t.key ? "page" : undefined}
                className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 text-[13px] font-medium transition-colors ${
                  tab === t.key
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
                }`}
              >
                {t.label}
                {t.key === "queue" && countTotal > 0 && (
                  <span className="ml-1.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                    {countTotal}
                  </span>
                )}
              </button>
            ))}
          </nav>
        </div>
      </div>

      <div className="mx-auto w-full max-w-[1440px] space-y-6 px-4 py-6 md:px-8 md:py-8">
        {/* ── KPI cards ── */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {queueLoading ? (
            <>
              <StatSkeleton />
              <StatSkeleton />
              <StatSkeleton />
              <StatSkeleton />
            </>
          ) : (
            <>
              <KpiCard
                label="Total Awaiting Approval"
                value={countTotal}
                sub="Across all document types"
                icon={<ListChecks className="h-[18px] w-[18px]" />}
              />
              <KpiCard
                label="Purchase Orders"
                value={countPO}
                sub="Awaiting your review"
                icon={<Package className="h-[18px] w-[18px]" />}
                tone={countPO > 0 ? "amber" : "neutral"}
              />
              <KpiCard
                label="Invoices"
                value={countInv}
                sub="Awaiting your review"
                icon={<FileText className="h-[18px] w-[18px]" />}
              />
            </>
          )}
        </div>

        {/* ── Main content: decisions table (75%) + ageing (25%) ── */}
        <div className="grid gap-6 lg:grid-cols-4">
          {/* LEFT — Items awaiting your decision */}
          <Card
            className="lg:col-span-3"
            title={isHistoryTab ? "Your decisions" : "Items awaiting your decision"}
            action={
              !isHistoryTab && visibleItems.length > 0 ? (
                <span className="text-xs text-muted-foreground">
                  {visibleItems.length} pending
                </span>
              ) : undefined
            }
          >
            {isHistoryTab ? (
              /* ── Approved / Returned / History — existing review history ── */
              historyQ.isLoading ? (
                <TableSkeleton rows={5} cols={6} />
              ) : historyFiltered.length === 0 ? (
                <EmptyState
                  icon={<ClipboardCheck className="h-6 w-6" />}
                  title={tab === "returned" ? "No returned documents" : tab === "approved" ? "No approvals yet" : "No past approvals yet"}
                  description="Decisions you record will appear here."
                />
              ) : (
                <div className="-mx-5 overflow-x-auto table-wrap">
                  <table className="table-premium w-full text-sm">
                    <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      <tr className="border-b border-border bg-muted/40">
                        <th className="px-4 py-2 text-left font-medium">Document</th>
                        <th className="px-4 py-2 text-left font-medium">Type</th>
                        <th className="px-4 py-2 text-left font-medium">Counterparty</th>
                        <th className="px-4 py-2 text-left font-medium">Decision</th>
                        <th className="px-4 py-2 text-left font-medium hidden md:table-cell">Details</th>
                        <th className="px-4 py-2 text-left font-medium">Reviewed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {historyFiltered.slice(0, 50).map((h: any, idx: number) => (
                        <tr key={idx} className="border-b border-border/60 hover:bg-muted/30">
                          <td className="px-4 py-2.5 font-mono text-xs font-medium">{h.doc_number}</td>
                          <td className="px-4 py-2.5 text-[11px] uppercase tracking-wider text-muted-foreground">
                            {h.kind}
                          </td>
                          <td className="px-4 py-2.5 text-muted-foreground">{h.party}</td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                                h.action === "Approved" || h.action === "Confirmed"
                                  ? "text-sem-success"
                                  : "text-destructive"
                              }`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  h.action === "Approved" || h.action === "Confirmed"
                                    ? "bg-sem-success"
                                    : "bg-destructive"
                                }`}
                              />
                              {h.action}
                            </span>
                          </td>
                          {h.detail ? (
                            <td className="px-4 py-2.5 text-xs text-muted-foreground hidden md:table-cell">
                              {h.detail}
                            </td>
                          ) : (
                            <td className="px-4 py-2.5 hidden md:table-cell">—</td>
                          )}
                          <td className="px-4 py-2.5 text-sm text-muted-foreground">
                            {fmtDate(h.reviewed_at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : queueLoading ? (
              <TableSkeleton rows={6} cols={6} />
            ) : visibleItems.length === 0 ? (
              <EmptyState
                icon={<ClipboardCheck className="h-6 w-6" />}
                title="You're all caught up"
                description="There's nothing waiting for your approval."
              />
            ) : (
              <>
                <div className="-mx-5 overflow-x-auto table-wrap">
                  <table className="table-premium w-full text-sm">
                    <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      <tr className="border-b border-border bg-muted/40">
                        <th className="px-4 py-2 text-left font-medium">Document</th>
                        <th className="px-4 py-2 text-left font-medium">Created By</th>
                        <th className="px-4 py-2 text-right font-medium">Value</th>
                        <th className="px-4 py-2 text-left font-medium">Submitted On</th>
                        <th className="px-4 py-2 text-left font-medium">Summary</th>
                        <th className="px-4 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageItems.map((it) => (
                        <tr
                          key={it.key}
                          className="border-b border-border/60 transition-colors hover:bg-muted/30"
                        >
                          {/* Document */}
                          <td className="px-4 py-2.5">
                            <button
                              onClick={it.onReview ?? undefined}
                              className={`text-left font-mono text-[13px] font-semibold tracking-tight text-foreground ${
                                it.onReview ? "hover:text-primary" : "cursor-default"
                              }`}
                              title={it.onReview ? "Open document details" : TYPE_LABEL[it.type]}
                            >
                              {it.docNumber}
                            </button>
                            <div className="mt-0.5 flex items-center gap-2">
                              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                                {TYPE_LABEL[it.type]}
                              </span>
                              {it.statusCode && (
                                <span className="text-[10px] font-medium text-muted-foreground" title="Lifecycle status">
                                  · {statusLabel(it.type, it.statusCode)}
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Created By */}
                          <td className="px-4 py-2.5 text-[13px] text-muted-foreground">
                            {it.createdBy ?? "—"}
                          </td>

                          {/* Value */}
                          <td className="px-4 py-2.5 text-right">
                            <span className="num text-[13px] font-medium">{fmtMoney(it.value)}</span>
                            {it.valueSub && (
                              <div className="text-[10px] text-muted-foreground">{it.valueSub}</div>
                            )}
                          </td>

                          {/* Submitted On */}
                          <td className="px-4 py-2.5 text-[13px] text-muted-foreground">
                            {fmtDate(it.submittedOn)}
                          </td>

                          {/* Summary */}
                          <td
                            className="max-w-[240px] truncate px-4 py-2.5 text-[13px] text-muted-foreground"
                            title={it.summary}
                          >
                            {it.summary}
                          </td>

                          {/* Action */}
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            {!canReview ? (
                              <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                                <Lock className="h-3 w-3" /> Checker only
                              </span>
                            ) : it.selfCreated ? (
                              <span
                                className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground"
                                title="Segregation of duties: you cannot review a document you created"
                              >
                                <Lock className="h-3 w-3" /> Self-created
                              </span>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  onClick={it.onReview ?? undefined}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md disabled:opacity-60"
                                  title="View document details and available actions"
                                >
                                  <Eye className="h-3.5 w-3.5" /> View
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Pagination — client-side, mirrors existing list-page patterns */}
                {totalPages > 1 && (
                  <div className="mt-4 flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      Showing {(safePage - 1) * PAGE_SIZE + 1}–
                      {Math.min(safePage * PAGE_SIZE, visibleItems.length)} of {visibleItems.length}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        disabled={safePage <= 1}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40"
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
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40"
                        aria-label="Next page"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </Card>

          {/* RIGHT — Approval ageing + guidance */}
          <div className="space-y-6">
            {!isHistoryTab && (
              <Card title="Approval ageing">
                {queueLoading ? (
                  <div className="space-y-3">
                    <StatSkeleton />
                    <StatSkeleton />
                    <StatSkeleton />
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <AgeRow
                      label="Overdue"
                      count={buckets.overdue}
                      sub="Past due date"
                      tone="red"
                    />
                    <AgeRow
                      label="Due Today"
                      count={buckets.today}
                      sub="Needs attention"
                      tone="amber"
                    />
                    <AgeRow
                      label="This Week"
                      count={buckets.week}
                      sub="Due in 2–7 days"
                      tone="blue"
                    />
                  </div>
                )}
              </Card>
            )}

            {isHistoryTab && (
              <Card title="Recent decisions">
                {historyQ.isLoading ? (
                  <TableSkeleton rows={3} cols={1} />
                ) : (historyQ.data ?? []).length === 0 ? (
                  <div className="py-4 text-center text-sm text-muted-foreground">
                    No decisions yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {(historyQ.data ?? []).slice(0, 8).map((h: any, idx: number) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-mono text-xs font-medium">{h.doc_number}</div>
                          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                            {h.kind} · {fmtDate(h.reviewed_at)}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 text-[11px] font-semibold ${
                            h.action === "Approved" || h.action === "Confirmed"
                              ? "text-sem-success"
                              : "text-destructive"
                          }`}
                        >
                          {h.action}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  icon,
  tone = "neutral",
}: {
  label: string;
  value: number;
  sub: string;
  icon: ReactNode;
  tone?: "neutral" | "amber";
}) {
  return (
    <div
      className={`rounded-xl border bg-card p-5 shadow-sm ${
        tone === "amber" ? "border-sem-attention/30" : "border-border"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </p>
        <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-muted/40 text-primary">
          {icon}
        </span>
      </div>
      <div className="num mt-2 text-3xl font-semibold tracking-tight text-foreground">{value}</div>
      <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
    </div>
  );
}

function AgeRow({
  label,
  count,
  sub,
  tone,
}: {
  label: string;
  count: number;
  sub: string;
  tone: "red" | "amber" | "blue";
}) {
  const toneClass = {
    red: "border-sem-critical/20 bg-sem-critical/5 text-sem-critical",
    amber: "border-sem-attention/20 bg-sem-attention/5 text-sem-attention",
    blue: "border-primary/20 bg-primary/5 text-primary",
  }[tone];
  return (
    <div
      className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 ${toneClass}`}
    >
      <div>
        <div className="text-sm font-semibold">{label}</div>
        <div className="text-[11px] text-muted-foreground">{sub}</div>
      </div>
      <span className="num text-lg font-semibold">{count}</span>
    </div>
  );
}

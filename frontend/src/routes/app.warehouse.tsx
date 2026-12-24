import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useMemo, useState } from "react";
import api, { type MarketplacePackingAction, type MarketplacePickList } from "@/lib/api-client";
import { stageLabel } from "@/components/amazon-easy-ship";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import {
  Card,
  EmptyState,
  StatusPill,
  fmtMoney,
  fmtDate,
  EmbeddedPageContext,
} from "@/components/ledger-ui";
import {
  Warehouse,
  Truck,
  PackageCheck,
  ClipboardCheck,
  Boxes,
  BarChart3,
  CheckCircle2,
  Ban,
  Pencil,
  X,
  Loader2,
  FileText,
  Clock3,
  AlertTriangle,
  Search,
  ArrowUpDown,
  PackagePlus,
} from "lucide-react";
import { TableSkeleton } from "@/components/skeletons";
import { toast } from "sonner";
import { AwaitingPickupTransportModal } from "@/components/dispatch-workflow";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { inputBase } from "@/components/dialog";
import { OrderSourceFilter } from "@/components/order-source-filter";
import { TransactionPagination } from "@/components/transaction-filters";
import { matchesOrderSource, type OrderSource } from "@/lib/order-source";

export const Route = createFileRoute("/app/warehouse")({
  component: WarehousePage,
  head: () => ({
    meta: [
      { title: "Warehouse control | Whizunik Command" },
      {
        name: "description",
        content:
          "Warehouse dashboard: sales-order sign-offs, dispatch readiness, live shipment pipeline, stock on hand and movement reports.",
      },
    ],
  }),
});

// --- Warehouse dispatch pipeline: picking → packing → awaiting pickup → dispatched → … ---
// Stock debits only on Dispatched. Awaiting Pickup is the Finance handoff:
// selecting it pops the transporter form and the details go to Finance.
const SHIPPING_STATUSES = [
  "picking",
  "packed",
  "awaiting_pick",
  "dispatched",
  "in_transit",
  "delivered",
] as const;
type ShippingStatus = (typeof SHIPPING_STATUSES)[number];

const SHIPPING_LABEL: Record<string, string> = {
  awaiting_pick: "Awaiting Pickup",
  picking: "Picking",
  packed: "Packing",
  dispatched: "Dispatched",
  in_transit: "In Transit",
  delivered: "Delivered",
};

function shippingTone(s: string) {
  if (s === "delivered") return "bg-sem-success/15 text-sem-success";
  if (s === "dispatched" || s === "in_transit") return "bg-primary/15 text-primary";
  if (s === "packed") return "bg-sem-attention/15 text-sem-attention";
  return "bg-muted text-muted-foreground";
}

// ─── Types (snake_case — the backend response transform) ──
type SOLine = {
  product_id: string;
  sku: string | null;
  marketplace_sku?: string | null;
  name: string;
  unit: string;
  ordered_qty: number;
  dispatched_qty: number;
  unit_price: number;
  discount_pct: number | null;
};

type SO = {
  channel?: string | null;
  /** Labelled DEMO marketplace order: warehouse steps are real, marketplace steps simulated. */
  demo?: boolean;
  client_id: string;
  workflow_status?: string | null;
  dispatch_location?: string | null;
  marketplace_dispatch?: { id: string; number: string; courier: string; awb: string };
  shipment_confirmation?: { state: string; error: string | null; request_id: string | null };
  marketplace_settlement?: { settlement_id: string } | null;
  marketplace_invoice?: { number: string; payment?: { status: string } | null } | null;
  /** Amazon Easy Ship pickup and tracking state (plan v1.3). */
  easy_ship?: { status: string; tracking_id: string | null } | null;
  reference_no?: string | null;
  id: string;
  so_number: string;
  order_date: string;
  customer_name: string | null;
  delivery_address?: string | null;
  city?: string | null;
  state?: string | null;
  external_order_id?: string | null;
  expected_dispatch_date: string | null;
  status: string;
  grand_total: number;
  warehouse_status: "pending" | "approved" | "on_hold" | "rejected" | null;
  warehouse_notes: string | null;
  warehouse_approved_at: string | null;
  warehouse: string | null;
  lines: SOLine[];
};

/** Where the order goes; marketplaces share only city, state and PIN. */
function shipTo(o: SO): string {
  return o.delivery_address?.trim() || [o.city, o.state].filter(Boolean).join(", ");
}

/** Order no., buyer, address, SKU or product name; every word typed must match. */
function matchesOrderSearch(o: SO, search: string): boolean {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [o.so_number, o.external_order_id, o.channel, o.customer_name, shipTo(o),
    ...(o.lines ?? []).flatMap((l) => [l.sku, l.marketplace_sku, l.name])].filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

type DispatchLine = {
  product_id: string;
  name: string;
  ordered_qty: number;
  dispatched_qty: number;
  delivered_qty: number;
};

type Dispatch = {
  id: string;
  dispatch_number: string;
  so_number: string | null;
  customer_name: string | null;
  warehouse: string | null;
  dispatch_date: string;
  status: string;
  transporter_name: string | null;
  tracking_number: string | null;
  shipping_status: ShippingStatus | null;
  shipping_status_at: string | null;
  shipping_status_by: string | null;
  shipping_notes: string | null;
  /** Final sales invoice linked at IRN time (used to flag invoiced dispatches). */
  linked_sales_invoice_id: string | null;
  lines: DispatchLine[];
};

type Movement = {
  id: string;
  product_id: string | null;
  productId?: string | null;
  direction: "in" | "out";
  item_name: string;
  sku: string | null;
  quantity: number;
  unit: string;
  unit_cost: number | null;
  warehouse: string | null;
  status: "draft" | "confirmed" | "cancelled";
  movement_date: string;
  goods_dispatch_id: string | null;
  goods_receipt_id: string | null;
  sales_order_id: string | null;
  invoice_id: string | null;
  purchase_invoice_id: string | null;
  linked_document_number: string | null;
  reason: string | null;
  source_location_id: string | null;
  destination_location_id: string | null;
};

type Tab = "overview" | "orders" | "pickpack" | "open" | "ready" | "dispatches" | "movements" | "inventory" | "manual" | "transporter";

type OpenSort = "date_desc" | "date_asc" | "customer_asc" | "customer_desc";

// Reasons a user may pick on a MANUAL stock entry (same set as Inventory).
const MANUAL_REASONS: { label: string; direction: "in" | "out" }[] = [
  { label: "Opening stock", direction: "in" },
  { label: "Stock adjustment", direction: "in" },
  { label: "Damage", direction: "out" },
  { label: "Samples / internal use", direction: "out" },
  { label: "Customer return", direction: "in" },
  { label: "Supplier return", direction: "out" },
];

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="overflow-hidden rounded-[10px] border border-border bg-white dark:bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-[#e8f0f8] px-4 py-2.5 dark:bg-surface-active">
        <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{title}</h4>
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

export function WarehousePage() {
  const { user, isAdmin, isOperations } = useAuth();
  const navigate = useNavigate();
  const canWrite = isAdmin || isOperations;
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("overview");
  const [openSearch, setOpenSearch] = useState("");
  const [openSort, setOpenSort] = useState<OpenSort>("date_desc");
  // Workbench-level UI state (presentation only — no workflow change)
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(t);
  }, []);

  const ordersQ = useQuery({
    queryKey: ["wh_sales_orders"],
    queryFn: () => api.goodsSalesOrders.list(),
  });
  // Re-fetch pending orders when returning to this tab (e.g. back from the SKU
  // mapping page) so a just-mapped SKU no longer shows "Map SKUs".
  useEffect(() => {
    const onFocus = () => {
      if (tab === "orders") ordersQ.refetch();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [tab, ordersQ]);
  const [reservationLocations, setReservationLocations] = useState<Record<string, string>>({});
  const [pendingSource, setPendingSource] = useState<OrderSource>("all");
  const [pendingSearch, setPendingSearch] = useState("");
  const [pickOrderId, setPickOrderId] = useState<string | null>(null);
  const [confirmationOrder, setConfirmationOrder] = useState<string | null>(null);
  const locationsQ = useQuery({ queryKey: ["wh_reservation_locations"],
    queryFn: () => api.stockLocations.list(), enabled: tab === "orders" && canWrite });
  const reserve = useMutation({
    mutationFn: ({ id, location }: { id: string; location: string }) => api.goodsSalesOrders.reserveMarketplace(id, location),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["wh_sales_orders"] });
      qc.invalidateQueries({ queryKey: ["goods-sos"] });
      qc.invalidateQueries({ queryKey: ["goods_sales_orders"] });
      qc.invalidateQueries({ queryKey: ["so_stock_check"] });
      qc.invalidateQueries({ queryKey: ["stock-summary"] });
      if (result.shortages.length) {
        toast.warning("Awaiting stock: " + result.shortages.map((s) => `${s.sku} needs ${s.required}, available ${s.available}`).join("; "));
      } else toast.success("Stock reserved. On-hand quantity has not changed.");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Reservation failed"),
  });
  const dispatchesQ = useQuery({
    queryKey: ["wh_dispatches"],
    queryFn: () => api.goodsDispatches.list(),
  });
  const invoicesQ = useQuery({
    queryKey: ["wh_invoices"],
    queryFn: () => api.invoices.list(),
  });
  const movementsQ = useQuery({
    queryKey: ["wh_movements"],
    queryFn: () => api.stockMovements.list(),
  });
  const productsQ = useQuery({
    queryKey: ["wh-inventory-products"],
    queryFn: () => api.products.list(),
    enabled: tab === "inventory",
  });

  // ── Manual stock entry tab ──
  const [mmProductId, setMmProductId] = useState("");
  const [mmReason, setMmReason] = useState("");
  const [mmDirection, setMmDirection] = useState<"in" | "out">("in");
  const [mmQty, setMmQty] = useState("1");
  const [mmUnitCost, setMmUnitCost] = useState("");
  const [mmWarehouse, setMmWarehouse] = useState("");
  const [mmDate, setMmDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [mmNotes, setMmNotes] = useState("");

  const mmProductsQ = useQuery({
    queryKey: ["wh-products-manual"],
    queryFn: async () => {
      const data = await api.products.list();
      return (data as any[])
        .map((p) => ({
          id: p.id,
          sku: p.sku ?? null,
          name: p.name ?? "",
          unit: p.unitOfMeasure ?? p.unit_of_measure ?? "unit",
          unitCost: p.unitCost ?? p.unit_cost ?? 0,
          mrp: p.mrp ?? null,
        }))
        .sort(
          (a, b) =>
            String(a.sku ?? "").localeCompare(String(b.sku ?? "")) ||
            String(a.name ?? "").localeCompare(String(b.name ?? "")),
        );
    },
    enabled: tab === "manual",
  });
  const mmSelected = (mmProductsQ.data ?? []).find((p) => p.id === mmProductId);
  const mmAutoValue = (p: { unitCost: number; mrp: number | null }, direction: "in" | "out") =>
    String(direction === "out" ? (p.mrp ?? p.unitCost ?? "") : (p.unitCost ?? ""));
  const mmPickProduct = (pid: string) => {
    const p = (mmProductsQ.data ?? []).find((x) => x.id === pid);
    setMmProductId(pid);
    setMmUnitCost(p ? mmAutoValue(p, mmDirection) : mmUnitCost);
  };
  const mmPickReason = (reason: string) => {
    const meta = MANUAL_REASONS.find((r) => r.label === reason);
    const dir = meta?.direction ?? mmDirection;
    setMmReason(reason);
    if (dir !== mmDirection) {
      setMmDirection(dir);
      if (mmSelected) setMmUnitCost(mmAutoValue(mmSelected, dir));
    }
  };
  const mmReset = () => {
    setMmProductId("");
    setMmReason("");
    setMmDirection("in");
    setMmQty("1");
    setMmUnitCost("");
    setMmWarehouse("");
    setMmNotes("");
    setMmDate(new Date().toISOString().slice(0, 10));
  };
  const mmSave = useMutation({
    mutationFn: async (confirmNow: boolean) => {
      if (!mmProductId) throw new Error("Select a product from the catalogue");
      if (!mmReason) throw new Error("Movement reason is required");
      if (!mmNotes.trim()) throw new Error("Notes are required for manual inventory entries");
      const qty = Number(mmQty);
      if (!(qty > 0)) throw new Error("Quantity must be greater than zero");
      await api.stockMovements.create({
        product_id: mmProductId,
        direction: mmDirection,
        quantity: qty,
        unit_cost: mmUnitCost !== "" ? Number(mmUnitCost) : null,
        warehouse: mmWarehouse.trim() || null,
        reason: mmReason,
        notes: mmNotes.trim(),
        movement_date: mmDate,
        clientId: user?.id,
        status: confirmNow ? "confirmed" : "draft",
      });
    },
    onSuccess: (_d, confirmNow) => {
      qc.invalidateQueries({ queryKey: ["wh_movements"] });
      qc.invalidateQueries({ queryKey: ["stock_movements"] });
      qc.invalidateQueries({ queryKey: ["stock_movements_all"] });
      qc.invalidateQueries({ queryKey: ["stock-summary"] });
      qc.invalidateQueries({ queryKey: ["movements-forecast"] });
      toast.success(
        confirmNow ? "Movement confirmed — stock updated" : "Draft movement saved",
      );
      mmReset();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  const orders = (ordersQ.data ?? []) as SO[];
  const dispatches = (dispatchesQ.data ?? []) as Dispatch[];
  const invoices = (invoicesQ.data ?? []) as any[];
  const movements = (movementsQ.data ?? []) as Movement[];

  // Get all dispatch IDs that are linked to invoices
  const dispatchedInvoiceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const d of dispatches) {
      if (d.linked_sales_invoice_id) {
        ids.add(d.linked_sales_invoice_id);
      }
    }
    return ids;
  }, [dispatches]);

  // ── Live in-stock quantity per product (confirmed movements only) ──
  // Used by the Pending Sales Order approval check: every SO line is
  // verified against current stock before the order can be approved.
  const stockByProduct = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of Array.isArray(movements) ? movements : []) {
      if (r.status !== "confirmed") continue;
      const pid = r.product_id ?? r.productId;
      if (!pid) continue;
      const qty = Number(r.quantity) || 0;
      map.set(pid, (map.get(pid) ?? 0) + (r.direction === "in" ? qty : -qty));
    }
    return map;
  }, [movements]);

  // ── Inventory on hand per product (confirmed movements + catalogue) ──
  const inventoryRows = useMemo(() => {
    const products = Array.isArray(productsQ.data) ? productsQ.data : [];

    // Reserved stock: sum of (ordered_qty − dispatched_qty) per product
    // across open SOs where stock is still reserved (not yet dispatched).
    const reservedByProduct = new Map<string, number>();
    for (const o of orders) {
      const st = String(o.status ?? o.workflow_status ?? "").toLowerCase();
      if (!["confirmed", "warehouse_pending", "partially_dispatched"].includes(st)) continue;
      for (const l of o.lines ?? []) {
        const pending = Number(l.ordered_qty) - Number(l.dispatched_qty ?? 0);
        if (pending > 0 && l.product_id) {
          reservedByProduct.set(
            l.product_id,
            (reservedByProduct.get(l.product_id) ?? 0) + pending,
          );
        }
      }
    }

    return products
      .map((p) => {
        const stockOnHand = stockByProduct.get(p.id) ?? 0;
        const reserved = reservedByProduct.get(p.id) ?? 0;
        return {
          id: p.id,
          sku: p.sku ?? null,
          name: p.name ?? "",
          unit: p.unitOfMeasure ?? p.unit_of_measure ?? "unit",
          stockOnHand,
          reserved,
          available: Math.max(0, stockOnHand - reserved),
          unitCost: Number(p.unitCost ?? p.unit_cost ?? 0),
        };
      })
      .sort(
        (a, b) =>
          String(a.sku ?? "").localeCompare(String(b.sku ?? "")) ||
          String(a.name ?? "").localeCompare(String(b.name ?? "")),
      );
  }, [productsQ.data, stockByProduct, orders]);

  // ── Order sign-off queue (hard gate: only approved SOs can be dispatched) ──
  const signoffOrders = orders
    .filter(
      (o) => ["warehouse_pending", "checker_pending", "confirmed", "partially_dispatched"].includes(o.status) ||
        ["stock_reserved", "packed", "dispatch_requested", "dispatch_failed", "dispatched", "delivered", "return_review_required",
          ...EASY_SHIP_WAREHOUSE_STAGES].includes(o.workflow_status ?? "") ||
        (o.workflow_status === "closed" && (!!o.marketplace_settlement || o.marketplace_invoice?.payment?.status === "paid")),
    )
    .sort((a, b) => {
      // Sort by order date descending (newest first)
      const ad = a.order_date ?? "";
      const bd = b.order_date ?? "";
      if (ad !== bd) return bd.localeCompare(ad);
      // Then alphabetically by customer name
      const an = a.customer_name ?? "";
      const bn = b.customer_name ?? "";
      return an.localeCompare(bn);
    });

  // ── Open Sales Orders: SOs awaiting warehouse sign-off or with pending quantity
  // Excludes fully_dispatched and cancelled
  const openOrders = useMemo(() => {
    return signoffOrders.filter(
      (o) => o.status === "warehouse_pending"
        || (o.warehouse_status ?? "pending") === "on_hold"
        || (o.status === "confirmed" || o.status === "partially_dispatched") &&
          o.lines.some((l) => Number(l.ordered_qty) > Number(l.dispatched_qty ?? 0)),
    );
  }, [signoffOrders]);
  // Search and sort within the Open Sales Orders queue (order no. / buyer name, date/alphabetical).
  const filteredOpenOrders = useMemo(() => {
    const q = openSearch.trim().toLowerCase();
    const list = !q
      ? [...openOrders]
      : openOrders.filter(
          (o) =>
            (o.so_number ?? "").toLowerCase().includes(q) ||
            (o.customer_name ?? "").toLowerCase().includes(q),
        );

    return list.sort((a, b) => {
      if (openSort === "date_desc") {
        const ad = a.order_date ?? "";
        const bd = b.order_date ?? "";
        return bd.localeCompare(ad) || (a.customer_name ?? "").localeCompare(b.customer_name ?? "");
      }
      if (openSort === "date_asc") {
        const ad = a.order_date ?? "";
        const bd = b.order_date ?? "";
        return ad.localeCompare(bd) || (a.customer_name ?? "").localeCompare(b.customer_name ?? "");
      }
      if (openSort === "customer_asc") {
        const an = a.customer_name ?? "";
        const bn = b.customer_name ?? "";
        return an.localeCompare(bn) || (b.order_date ?? "").localeCompare(a.order_date ?? "");
      }
      if (openSort === "customer_desc") {
        const an = a.customer_name ?? "";
        const bn = b.customer_name ?? "";
        return bn.localeCompare(an) || (b.order_date ?? "").localeCompare(a.order_date ?? "");
      }
      return 0;
    });
  }, [openOrders, openSearch, openSort]);
  const pendingSignoffs = signoffOrders.filter(
    (o) => o.status === "warehouse_pending",
  );
  const visibleSignoffs = useMemo(
    () => signoffOrders.filter((o) => matchesOrderSource(o, pendingSource) && matchesOrderSearch(o, pendingSearch)),
    [signoffOrders, pendingSource, pendingSearch],
  );
  const pickOrders = signoffOrders.filter((o) => (LIVE_FLOW_CHANNELS.includes(o.channel ?? "") || (o.demo === true && !!o.channel)) &&
    ["stock_reserved", "packed", "dispatch_requested", "dispatch_failed", "dispatched", "delivered", "closed", "return_review_required",
      ...EASY_SHIP_WAREHOUSE_STAGES].includes(o.workflow_status ?? ""));

  // ── Ready to dispatch: warehouse-approved SOs with pending quantity ──
  const readyOrders = useMemo(() => {
    return signoffOrders
      .filter((o) => (o.warehouse_status ?? "pending") === "approved")
      .filter((o) => o.status === "confirmed" || o.status === "partially_dispatched")
      .filter((o) => o.status !== "fully_dispatched")
      .map((o) => {
        const lines = (o.lines ?? []).map((l) => ({
          ...l,
          pending: Math.max(0, Number(l.ordered_qty) - Number(l.dispatched_qty ?? 0)),
        }));
        const pendingQty = lines.reduce((s, l) => s + l.pending, 0);
        const pendingValue = lines.reduce(
          (s, l) => s + l.pending * Number(l.unit_price) * (1 - (Number(l.discount_pct) || 0) / 100),
          0,
        );
        return { ...o, lines, pendingQty, pendingValue };
      })
      .filter((o) => o.pendingQty > 0);
  }, [signoffOrders]);

  // ── Ready to dispatch from invoices: approved invoices with a target date
  // (expected dispatch date, falling back to the invoice due date) ──
  const dispatchableInvoicesBase = useMemo(() => {
    return invoices.filter((inv: any) => {
      if (!(inv.expected_dispatch_date ?? inv.due_date)) return false;
      if (inv.status === 'paid' || inv.status === 'cancelled' || inv.status === 'rejected') return false;
      // Skip invoices that already have a dispatch linked
      if (inv.linked_sales_invoice_id && dispatchedInvoiceIds.has(inv.linked_sales_invoice_id)) return false;
      return true;
    });
  }, [invoices, dispatchedInvoiceIds]);

  const byTargetDate = (a: any, b: any) =>
    ((a.expected_dispatch_date ?? a.due_date ?? '').localeCompare(b.expected_dispatch_date ?? b.due_date ?? ''));

  // IRN gate: an invoice goes for dispatch only after its IRN is uploaded.
  // (Dispatch creation enforces the same rule server-side.)
  const hasIrn = (inv: any) => !!String(inv.irn ?? "").trim();
  const readyInvoices = useMemo(() => {
    return dispatchableInvoicesBase.filter(hasIrn).sort(byTargetDate);
  }, [dispatchableInvoicesBase]);
  const awaitingIrnInvoices = useMemo(() => {
    return dispatchableInvoicesBase.filter((inv: any) => !hasIrn(inv)).sort(byTargetDate);
  }, [dispatchableInvoicesBase]);

  // ── Ready POs: approved POs with pending receipt quantity ──


  const openDispatches = dispatches.filter(
    (d) => !["delivered", "cancelled", "returned"].includes(d.status),
  );

  // Returns + due-today memos removed with the KPI cards.

  // ── Unified operational work items (presentation layer over existing memos) ──
  // Work-items memo removed with the work-items table.

  // Work-items filter removed with the work-items table.

  // Location options: warehouse master only (location card removed).



  // ── Mutations (unchanged business logic) ──
  const signoff = useMutation({
    mutationFn: async ({
      id,
      action,
      notes,
      editedQuantities,
    }: {
      id: string;
      action: "approve" | "reject";
      notes?: string;
      editedQuantities?: Record<string, number>;
    }) => api.goodsSalesOrders.warehouseApprove(id, action, notes, editedQuantities),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["wh_sales_orders"] });
      qc.invalidateQueries({ queryKey: ["goods_sales_orders"] });
      toast.success(
        vars.action === "approve"
          ? "Order approved — sent to Checker"
          : "Order rejected — returned to Sales review",
      );
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Sign-off failed"),
  });

  const shipMove = useMutation({
    mutationFn: async ({
      id,
      status,
      carrier,
      trackingNumber,
      notes,
    }: {
      id: string;
      status: ShippingStatus;
      carrier?: string | null;
      trackingNumber?: string | null;
      notes?: string;
    }) => api.goodsDispatches.shippingStatus(id, status, { carrier, trackingNumber, notes }),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["wh_dispatches"] });
      qc.invalidateQueries({ queryKey: ["goods_dispatches"] });
      qc.invalidateQueries({ queryKey: ["stock_movements"] });
      qc.invalidateQueries({ queryKey: ["stock-summary"] });
      toast.success(
        vars.status === "dispatched"
          ? "Moved to Dispatched — inventory debited"
          : "Dispatch updated",
      );
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Update failed"),
  });

  const [actingId, setActingId] = useState<string | null>(null);
  // Pending Sales Order approval popup: the order being verified line-by-line.
  const [approveFor, setApproveFor] = useState<SO | null>(null);
  const refreshDispatches = () => {
    qc.invalidateQueries({ queryKey: ["wh_dispatches"] });
    qc.invalidateQueries({ queryKey: ["goods_dispatches"] });
    qc.invalidateQueries({ queryKey: ["stock_movements"] });
    qc.invalidateQueries({ queryKey: ["stock-summary"] });
  };
  const cancelDispatch = useMutation({
    mutationFn: async (id: string) => {
      setActingId(id);
      return api.goodsDispatches.cancel(id);
    },
    onSuccess: () => {
      refreshDispatches();
      toast.success("Dispatch cancelled — stock reversed only if it was dispatched");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Cancel failed"),
    onSettled: () => setActingId(null),
  });
  const returnDispatch = useMutation({
    mutationFn: async (id: string) => {
      setActingId(id);
      // No lines → full return of everything not yet returned.
      return api.goodsDispatches.return(id, { lines: [] });
    },
    onSuccess: () => {
      refreshDispatches();
      toast.success("Return recorded — stock credited back");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Return failed"),
    onSettled: () => setActingId(null),
  });

  // Badge = work still to do; `total` = rows the tab's list shows (finished ones included).
  const tabs: { id: Tab; label: string; icon: any; count?: number; total?: number; todo?: string }[] = [
    { id: "overview", label: "Overview", icon: BarChart3 },
    { id: "orders", label: "Pending SOs", icon: ClipboardCheck, count: pendingSignoffs.length, total: visibleSignoffs.length, todo: "waiting for warehouse sign-off" },
    { id: "open", label: "Open SOs", icon: FileText, count: openOrders.length, total: openOrders.length, todo: "open" },
    { id: "pickpack", label: "Pick & pack", icon: PackageCheck, count: pickOrders.filter((o) => !o.marketplace_dispatch).length, total: pickOrders.length, todo: "still to pick, pack and dispatch" },
    { id: "ready", label: "Ready to dispatch", icon: Truck, count: readyOrders.length + readyInvoices.length, total: readyOrders.length + readyInvoices.length, todo: "ready to dispatch" },
    { id: "dispatches", label: "Dispatches", icon: Truck, count: openDispatches.length, total: dispatches.length, todo: "not yet delivered" },
    { id: "inventory", label: "Inventory", icon: Boxes },
    ...(canWrite
      ? [{ id: "manual", label: "Manual movement", icon: PackagePlus } as const]
      : []),
  ];

  const embedded = useContext(EmbeddedPageContext);
  const profileInitial = (user?.contactName ?? user?.email ?? "W").trim().charAt(0).toUpperCase() || "W";
  const dateStr = now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  const timeStr = now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });

  return (
    <div id="top" className={embedded ? "" : "min-h-screen bg-[#f5f7fa]"}>
      {/* ── 1. Page header (hidden inside Warehouse Control, which has its own) ── */}
      {!embedded && (
      <div className="border-b border-border bg-white">
        <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-5 md:px-8">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
              <Warehouse className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-[20px] font-semibold leading-tight tracking-tight text-[#0f1f38]">
                Warehouse Workbench
              </h1>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                Manage physical stock flow from receiving to dispatch
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-white px-3 py-2 text-[12px] tabular-nums text-muted-foreground shadow-sm">
              <Clock3 className="h-3.5 w-3.5" />
              {dateStr} · {timeStr}
            </span>
            {!canWrite ? (
              <span className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-[10px] uppercase tracking-widest text-muted-foreground">
                Read-only
              </span>
            ) : (
              <span
                title={user?.email ?? ""}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-primary text-[13px] font-semibold text-primary-foreground"
              >
                {profileInitial}
              </span>
            )}
          </div>
        </div>
      </div>
      )}

      <div className="mx-auto w-full max-w-[1440px] space-y-6 px-4 py-6 md:px-8 md:py-8">
        {/* ── 3. KPI cards ─────────────────────────────── */}
        {/* Tabs first — Overview, orders, readiness, dispatches, movements */}
        <div className="rounded-xl border border-border bg-card p-1 shadow-[0_1px_2px_rgba(14,27,44,0.04)]">
          <div className="flex gap-0.5 overflow-x-auto" role="tablist" aria-label="Warehouse queues">
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(t.id)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-[12.5px] font-medium transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" /> {t.label}
                  {t.count ? (
                    <span
                      title={`${t.count} ${t.todo ?? "need action"}`}
                      aria-label={`${t.count} ${t.todo ?? "need action"}`}
                      className={`num rounded-full px-1.5 py-px text-[10px] font-semibold ${
                        active ? "bg-white/20 text-primary-foreground" : "bg-primary/10 text-primary"
                      }`}
                    >
                      {t.count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
        {(() => {
          const active = tabs.find((t) => t.id === tab);
          if (!active || active.total === undefined) return null;
          return (
            <p className="mb-3 text-xs text-muted-foreground" data-testid="queue-count-note">
              <span className="font-semibold text-foreground">{active.count ?? 0}</span> {active.todo ?? "need action"}
              {active.total !== (active.count ?? 0) && <> · <span className="font-semibold text-foreground">{active.total}</span> in this list (finished ones included)</>}
            </p>
          );
        })()}

        {/* ── 7. Bottom operations strip ───────────────── */}
        {/* Bottom operations strip removed. */}

        {/* ── Detail queues (existing functionality, preserved) ── */}
        {/* Detail queues card unwrapped — tabs render first at the top of the page. */}

        {tab === "overview" && (
          <div className="space-y-6">
            <Card title={`Open sales orders${openOrders.length ? ` (${openOrders.length})` : ""}`}>
              {ordersQ.isLoading ? (
                <TableSkeleton rows={4} />
              ) : openOrders.length === 0 ? (
                <EmptyState
                  icon={<FileText className="h-5 w-5" />}
                  title="No open orders"
                  description="Orders awaiting warehouse sign-off or with pending quantity appear here."
                />
              ) : (
                <>
                  <OpenOrdersToolbar
                    search={openSearch}
                    onSearch={setOpenSearch}
                    sort={openSort}
                    onSort={setOpenSort}
                  />
                  {filteredOpenOrders.length === 0 ? (
                    <EmptyState
                      icon={<Search className="h-5 w-5" />}
                      title="No matches"
                      description={`No open order matches “${openSearch}”.`}
                    />
                  ) : (
<TransactionPagination data={filteredOpenOrders} getKey={(x: any) => String(x.id)}>
{(rows) => (
                    <Table head={["Order", "Buyer", "Ordered", "Pending qty", "Status"]}>
                      {rows.map((o) => {
                        const { pendingQty } = openOrderPending(o);
                        return (
                          <tr key={o.id} className="border-b border-border/60 hover:bg-muted/30">
                            <td className="px-5 py-3">{o.so_number}</td>
                            <td className="px-5 py-3">{o.customer_name ?? "—"}</td>
                            <td className="px-5 py-3 text-muted-foreground">{fmtDate(o.order_date)}</td>
                            <td className="num px-5 py-3 text-right">{pendingQty.toLocaleString()}</td>
                            <td className="px-5 py-3">
                              <StatusPill status={o.status} />
                            </td>
                          </tr>
                        );
                      })}
                    </Table>
)}
</TransactionPagination>
                  )}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      {filteredOpenOrders.length} matching · {openOrders.length} open in total.
                    </p>
                    <button
                      onClick={() => setTab("open")}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium transition hover:border-primary hover:text-primary"
                    >
                      <FileText className="h-3.5 w-3.5" /> View all open orders
                    </button>
                  </div>
                </>
              )}
            </Card>
            <div id="wh-activity" className="grid scroll-mt-6 gap-6 lg:grid-cols-2">
            <Card title="Live dispatch pipeline">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {SHIPPING_STATUSES.map((s) => (
                  <div key={s} className="rounded-lg border border-border p-3">
                    <div className="text-[10px] uppercase tracking-widest text-muted-foreground">
                      {SHIPPING_LABEL[s]}
                    </div>
                    <div className="num mt-1 text-2xl">
                      {dispatches.filter((d) => (d.shipping_status ?? "picking") === s && d.status !== "cancelled")
                        .length}
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-4 text-xs text-muted-foreground">
                Picking and packing never touch stock — inventory is debited once, when the status moves to Dispatched.
              </p>
            </Card>
            <Card title="Latest activity">
              {movements.length === 0 && dispatches.length === 0 ? (
                <EmptyState
                  icon={<Boxes className="h-5 w-5" />}
                  title="Nothing has moved yet"
                  description="Confirmed dispatches will appear here."
                />
              ) : (
                <TransactionPagination
                  data={[
                    ...dispatches.map((d) => ({ kind: "dispatch" as const, id: `d-${d.id}`, d })),
                    ...movements.map((m) => ({ kind: "movement" as const, id: `m-${m.id}`, m })),
                  ]}
                  getKey={(x) => x.id}
                >
                  {(rows) => (
                    <ul className="space-y-2 text-sm">
                      {rows.map((row) =>
                        row.kind === "dispatch" ? (
                          <li key={row.id} className="flex items-center justify-between gap-3 border-b border-border/60 pb-2">
                            <span className="truncate">
                              {row.d.dispatch_number} · {row.d.customer_name ?? row.d.so_number ?? "—"}
                            </span>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest ${shippingTone(
                                row.d.shipping_status ?? "picking",
                              )}`}
                            >
                              {SHIPPING_LABEL[row.d.shipping_status ?? "picking"]}
                            </span>
                          </li>
                        ) : (
                          <li key={row.id} className="flex items-center justify-between gap-3 border-b border-border/60 pb-2 text-muted-foreground">
                            <span className="truncate">
                              {row.m.direction === "in" ? "In" : "Out"} · {row.m.item_name} × {Number(row.m.quantity).toLocaleString()}
                            </span>
                            <span className="shrink-0 text-xs">{fmtDate(row.m.movement_date)}</span>
                          </li>
                        ),
                      )}
                    </ul>
                  )}
                </TransactionPagination>
              )}
            </Card>
            </div>
          </div>
        )}

        {tab === "open" && (
          <Card title="Open sales orders">
            {ordersQ.isLoading ? (
              <TableSkeleton rows={4} />
            ) : openOrders.length === 0 ? (
              <EmptyState
                icon={<FileText className="h-5 w-5" />}
                title="No open orders"
                description="Orders awaiting warehouse sign-off or with pending quantity appear here."
              />
            ) : (
              <>
                <OpenOrdersToolbar
                  search={openSearch}
                  onSearch={setOpenSearch}
                  sort={openSort}
                  onSort={setOpenSort}
                />
                {filteredOpenOrders.length === 0 ? (
                  <EmptyState
                    icon={<Search className="h-5 w-5" />}
                    title="No matches"
                    description={`No open order matches “${openSearch}”.`}
                  />
                ) : (
                  <TransactionPagination data={filteredOpenOrders} getKey={(x: any) => String(x.id)}>
{(rows) => (
<Table head={["Order", "Buyer", "Ordered", "Pending qty", "Pending value", "Status", "Warehouse"]}>
                    {rows.map((o) => {
                      const { pendingQty, pendingValue } = openOrderPending(o);
                      const wh = o.warehouse_status ?? "pending";
                      return (
                        <tr key={o.id} className="border-b border-border/60 hover:bg-muted/30">
                          <td className="px-5 py-3">{o.so_number}</td>
                          <td className="px-5 py-3">{o.customer_name ?? "—"}</td>
                          <td className="px-5 py-3 text-muted-foreground">{fmtDate(o.order_date)}</td>
                          <td className="num px-5 py-3 text-right">{pendingQty.toLocaleString()}</td>
                          <td className="num px-5 py-3 text-right">{fmtMoney(pendingValue)}</td>
                          <td className="px-5 py-3">
                            <StatusPill status={o.status} />
                          </td>
                          <td className="px-5 py-3 capitalize text-muted-foreground">
                            {String(wh).replace("_", " ")}
                          </td>
                        </tr>
                      );
                    })}
                  </Table>
)}
</TransactionPagination>
                )}
              </>
            )}
          </Card>
        )}

        {tab === "orders" && (
          <Card title="Pending sales orders">
            {ordersQ.isLoading ? (
              <TableSkeleton rows={4} />
            ) : signoffOrders.length === 0 ? (
              <EmptyState
                icon={<ClipboardCheck className="h-5 w-5" />}
                title="No sales orders yet"
                description="Sales-reviewed orders appear here for warehouse approval."
              />
            ) : (
              <>
              <div className="mb-4 space-y-3">
                <div className="flex w-full max-w-md items-center gap-2">
                  <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <input
                    type="search"
                    aria-label="Search pending sales orders"
                    value={pendingSearch}
                    onChange={(e) => setPendingSearch(e.target.value)}
                    placeholder="Search order no., SKU, product, buyer, city or PIN…"
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm outline-none focus:border-primary"
                  />
                </div>
                <OrderSourceFilter orders={signoffOrders} value={pendingSource} onChange={setPendingSource} />
              </div>
              {visibleSignoffs.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">{pendingSearch.trim()
                  ? `No order matches “${pendingSearch.trim()}”${pendingSource === "all" ? "" : " in this source"}.`
                  : "No pending sales orders for this source."}</p>
              ) : (
              <TransactionPagination data={visibleSignoffs} getKey={(x: any) => String(x.id)}>
{(rows) => (
<Table compact head={["Order", "Buyer", "Expected", "Value", "Status", "Next step"]}>
                {rows.map((o) => {
                  const wh = o.warehouse_status ?? "pending";
                  const canDecide = canWrite && o.status === "warehouse_pending" && !o.channel;
                  const missingSkus = o.channel && o.status === "warehouse_pending"
                    ? o.lines.filter((line) => !line.product_id && line.sku).map((line) => line.sku!) : [];
                  const locations = (locationsQ.data ?? []).filter((loc) => loc.client_id === o.client_id && loc.status === "active" && loc.location_type !== "transit");
                  const selected = reservationLocations[o.id] ?? o.dispatch_location ?? "";
                  return (
                    <tr key={o.id} className="border-b border-border/60 hover:bg-muted/30">
                      <td className="px-3 py-3">
                        <div className="whitespace-nowrap font-mono text-xs">{o.so_number}{o.demo && <DemoBadge />}</div>
                        <div className="mt-1 whitespace-nowrap text-[10px] text-muted-foreground">
                          <span className="uppercase tracking-widest">{o.channel ?? "B2B"}</span> · {fmtDate(o.order_date)}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="whitespace-nowrap">{o.customer_name ?? "—"}</div>
                        {(shipTo(o) || (o.channel && o.status === "warehouse_pending")) && (
                          <div className="mt-1 max-w-[200px] text-[11px] leading-snug text-muted-foreground">
                            {shipTo(o) || `Address not sent by ${o.channel} yet`}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-muted-foreground">{fmtDate(o.expected_dispatch_date)}</td>
                      <td className="num whitespace-nowrap px-3 py-3 text-right">
                        {o.channel && o.status === "warehouse_pending" && !(Number(o.grand_total) > 0)
                          ? <span className="text-[11px] text-muted-foreground">Price not sent yet</span>
                          : fmtMoney(o.grand_total)}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-col items-start gap-1">
                        <StatusPill status={o.status} />
                        <span
                          className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest ${
                            wh === "approved"
                              ? "bg-sem-success/15 text-sem-success"
                              : wh === "rejected"
                                ? "bg-destructive/15 text-destructive"
                                : wh === "on_hold"
                                  ? "bg-sem-attention/15 text-sem-attention"
                                  : "bg-muted text-muted-foreground"
                          }`}
                        >
                          Warehouse: {wh.replace("_", " ")}
                        </span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right">
                        {o.channel && o.status === "warehouse_pending" && (
                          <div className="text-xs text-muted-foreground">
                            {missingSkus.length ? <>
                              SKU mapping required: {missingSkus.join(", ")}
                              {LIVE_FLOW_CHANNELS.includes(o.channel) && (
                                <button
                                  type="button"
                                  className="ml-1 underline text-xs text-primary hover:text-primary/80"
                                  onClick={() => {
                                    const search: any = {
                                      skus: missingSkus.join(","),
                                      names: missingSkus
                                        .map((s) => {
                                          const line = o.lines.find((l) => String(l.sku ?? "") === String(s));
                                          return line?.name ?? s;
                                        })
                                        .join(","),
                                      orderId: o.id,
                                      soNumber: o.so_number,
                                    };
                                    navigate({ to: "/app/amazon-sku-mappings", search } as any);
                                  }}
                                >
                                  Map SKUs
                                </button>
                              )}
                            </> : !LIVE_FLOW_CHANNELS.includes(o.channel) && !o.demo ? "Marketplace reservation not enabled" :
                              !o.demo && /\b(FBA|MCF)\b/i.test(o.reference_no ?? "") ? "Fulfilled by Amazon — no local reservation" : <>
                                {o.workflow_status === "awaiting_stock" && <p>Awaiting stock: {o.warehouse_notes}</p>}
                                {canWrite && <div className="flex flex-wrap items-center justify-end gap-2">
                                  <select aria-label={`Reservation warehouse for ${o.so_number}`} value={selected}
                                    onChange={(e) => setReservationLocations((previous) => ({ ...previous, [o.id]: e.target.value }))}>
                                    <option value="">Select warehouse</option>
                                    {locations.map((loc) => <option key={loc.id} value={loc.id}>{loc.name}</option>)}
                                  </select>
                                  <button disabled={!selected || reserve.isPending} className="rounded bg-primary px-2 py-1 text-primary-foreground disabled:opacity-50"
                                    onClick={() => reserve.mutate({ id: o.id, location: selected })}>
                                    {o.workflow_status === "awaiting_stock" ? "Retry reservation" : "Approve & reserve"}
                                  </button>
                                </div>}
                                {locationsQ.isError && <p>Warehouse list could not be loaded.</p>}
                              </>}
                          </div>
                        )}
                        {(LIVE_FLOW_CHANNELS.includes(o.channel ?? "") || (o.demo && o.channel)) && ["stock_reserved", "pick_pack_exception", "packed"].includes(o.workflow_status ?? "") && (
                          <button className="text-xs underline" onClick={() => setPickOrderId(o.id)}>
                            {o.workflow_status === "packed" ? "Packed · View pick list" : o.workflow_status === "pick_pack_exception" ? "Resolve pick & pack discrepancy" : "Open pick list"}
                          </button>
                        )}
                        {canDecide && (
                          <div className="inline-flex gap-2">
                            <button
                              onClick={() => setApproveFor(o)}
                              disabled={signoff.isPending}
                              title="Verify stock line-by-line before approving"
                              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground disabled:opacity-60"
                            >
                              <CheckCircle2 className="h-3 w-3" /> Approve
                            </button>
                            <button
                              onClick={() => signoff.mutate({ id: o.id, action: "reject" })}
                              disabled={signoff.isPending}
                              className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs disabled:opacity-60"
                            >
                              <Ban className="h-3 w-3" /> Reject
                            </button>
                          </div>
                        )}
                        {wh === "on_hold" && o.warehouse_notes && (
                          <div className="mt-1 max-w-[220px] text-right text-[11px] text-muted-foreground">
                            {o.warehouse_notes}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </Table>
)}
</TransactionPagination>
              )}
              </>
            )}
            <p className="mt-4 text-xs text-muted-foreground">
              Marketplace orders go from stock reservation to Pick &amp; Pack. Stock is not deducted during either step.
            </p>
          </Card>
        )}

        {tab === "pickpack" && (
          <Card title="Marketplace Pick & Pack">
            {ordersQ.isLoading ? <TableSkeleton rows={3} /> : ordersQ.isError ? <p role="alert">Could not load warehouse orders.</p> :
              !pickOrders.length ? <EmptyState icon={<PackageCheck className="h-5 w-5" />} title="No reserved orders"
                description="Reserve stock for a seller-fulfilled Amazon order or a DEMO marketplace order to open its pick list." /> :
              <TransactionPagination data={pickOrders} getKey={(x: any) => String(x.id)}>
{(rows) => (
<Table head={["Sales order", "Units", "Status", ""]}>
                {rows.map((order) => <tr key={order.id} className="border-b border-border/60">
                  <td className="px-5 py-3">{order.so_number}{order.demo && <DemoBadge />}
                    <div className="text-xs text-muted-foreground">{order.channel}</div></td>
                  <td className="px-5 py-3">{order.lines.reduce((sum, line) => sum + line.ordered_qty, 0)}</td>
                  <td className="px-5 py-3">{EASY_SHIP_WAREHOUSE_STAGES.includes(order.workflow_status ?? "") ?
                      `${stageLabel(order.workflow_status, order.channel)}${order.easy_ship?.tracking_id ? ` · ${order.easy_ship.tracking_id}` : ""}` :
                    order.workflow_status === "return_review_required" ? "Post-dispatch return review" :
                    order.workflow_status === "delivered" ? "Delivered · Awaiting settlement match" :
                    order.workflow_status === "closed" ? (order.marketplace_invoice?.payment?.status === "paid" ? "Closed · Paid"
                      : order.marketplace_settlement ? "Closed · Settlement matched" : `Shipped on ${order.channel ?? "Amazon"} before WhizUnik · no invoice or payment here`) :
                    order.workflow_status === "dispatched" ? `Dispatched · ${order.channel} accepted${order.demo ? " (simulated)" : ""}` :
                    order.workflow_status === "dispatch_failed" ? `Dispatch failed · Review ${order.channel} error` :
                    order.shipment_confirmation?.state === "unknown" ? "Dispatch requested · Result unconfirmed" :
                    order.marketplace_dispatch ? `Dispatch requested · Awaiting ${order.channel} confirmation` :
                    order.workflow_status === "packed" ? (order.channel === "Flipkart" ? stageLabel("packed", "Flipkart") : "Packed · Not dispatched") : "Stock reserved"}</td>
                  <td className="px-5 py-3 text-right">{order.marketplace_dispatch ?
                    <><strong>{order.marketplace_dispatch.number}</strong><div>{order.marketplace_dispatch.courier} · AWB {order.marketplace_dispatch.awb}</div>
                      {/* An Easy Ship parcel is tracked by Amazon itself: there is no shipment confirmation to send. */}
                      {order.easy_ship ? <a className="text-primary underline" href={`/app/amazon-dashboard?tab=easy-ship&order=${order.id}`}>Tracking</a> :
                        <button className="text-primary underline" onClick={() => setConfirmationOrder(order.id)}>{order.channel} confirmation</button>}</> :
                    ["stock_reserved", "pick_pack_exception", "packed"].includes(order.workflow_status ?? "") ?
                      <button className="text-primary underline" onClick={() => setPickOrderId(order.id)}>
                        {order.workflow_status === "packed" ? "View parcel / dispatch" : order.workflow_status === "pick_pack_exception" ? "Resolve discrepancy" : "Open pick list"}
                      </button> :
                      <a className="text-primary underline" href={`/app/amazon-dashboard?tab=easy-ship&order=${order.id}`}>Open in Easy Ship</a>}</td>
                </tr>)}
              </Table>
)}
</TransactionPagination>}
          </Card>
        )}
        {pickOrderId && <MarketplacePickDialog key={pickOrderId} orderId={pickOrderId} canWrite={canWrite} onClose={() => setPickOrderId(null)} />}
        {confirmationOrder && <AmazonConfirmationDialog key={confirmationOrder} id={confirmationOrder} canWrite={canWrite}
          onClose={() => setConfirmationOrder(null)} />}

        {approveFor && (
          <SignoffApproveModal
            order={approveFor}
            stockByProduct={stockByProduct}
            approving={signoff.isPending}
            onClose={() => setApproveFor(null)}
            onApprove={(id, notes, editedQuantities) => {
              signoff.mutate(
                { id, action: "approve", notes, editedQuantities },
                { onSuccess: () => setApproveFor(null) },
              );
            }}
            onReject={(id, notes) => {
              signoff.mutate(
                { id, action: "reject", notes },
                { onSuccess: () => setApproveFor(null) },
              );
            }}
          />
        )}

        {tab === "ready" && (
          <div className="space-y-6">
            {/* Orders ready for dispatch */}
            <Card title="Checker-confirmed orders ready for dispatch">
              {ordersQ.isLoading ? (
                <TableSkeleton rows={3} />
              ) : readyOrders.length === 0 ? (
                <EmptyState
                  icon={<PackageCheck className="h-5 w-5" />}
                  title="No orders waiting"
                  description="Approve orders in Pending Sales Order, then wait for Checker approval. Confirmed orders appear here."
                />
              ) : (
                <TransactionPagination data={readyOrders} getKey={(x: any) => String(x.id)}>
{(rows) => (
<Table head={["Order", "Buyer", "Expected", "Pending qty", "Pending value", ""]}>
                  {rows.map((o) => (
                    <tr key={o.id} className="border-b border-border/60 hover:bg-muted/30">
                      <td className="px-5 py-3">{o.so_number}{o.demo && <DemoBadge />}</td>
                      <td className="px-5 py-3">{o.customer_name ?? "—"}</td>
                      <td className="px-5 py-3 text-muted-foreground">{fmtDate(o.expected_dispatch_date)}</td>
                      <td className="num px-5 py-3 text-right">{o.pendingQty.toLocaleString()}</td>
                      <td className="num px-5 py-3 text-right">{fmtMoney(o.pendingValue)}</td>
                      <td className="px-5 py-3 text-right">
                        <a
                          href={`/app/dispatches?createFromSO=${encodeURIComponent(o.id)}&initialStatus=picking`}
                          className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground"
                        >
                          <Truck className="h-3 w-3" /> Create & set to picking
                        </a>
                      </td>
                    </tr>
                  ))}
                </Table>
)}
</TransactionPagination>
              )}
            </Card>

            {/* Invoices ready for dispatch */}
            <Card title="Approved invoices awaiting dispatch">
              {invoicesQ.isLoading ? (
                <TableSkeleton rows={3} />
              ) : readyInvoices.length === 0 ? (
                <EmptyState
                  icon={<FileText className="h-5 w-5" />}
                  title="No invoices waiting"
                   description="Approved invoices with a target date (due date) appear here. Create a dispatch to ship the goods."
                />
              ) : (
                <TransactionPagination data={readyInvoices} getKey={(x: any) => String(x.id)}>
{(rows) => (
<Table head={["Invoice", "Customer", "Amount", "Expected dispatch", "Days left", ""]}>
                  {rows.map((inv: any) => {
                    const targetDate = inv.expected_dispatch_date ?? inv.due_date;
                    const daysLeft = targetDate
                      ? Math.max(0, Math.round((new Date(targetDate).getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24)))
                      : 0;
                    return (
                      <tr key={inv.id} className="border-b border-border/60 hover:bg-muted/30">
                        <td className="px-5 py-3">
                          <div className="font-mono text-xs">{inv.invoice_number}</div>
                          {inv.goods_sales_order_number && (
                            <div className="text-[10px] text-muted-foreground">SO {inv.goods_sales_order_number}</div>
                          )}
                        </td>
                        <td className="px-5 py-3">{inv.debtor?.name ?? "—"}</td>
                        <td className="num px-5 py-3 text-right">{fmtMoney(inv.grand_total ?? inv.amount)}</td>
                        <td className="px-5 py-3 text-muted-foreground">{fmtDate(inv.expected_dispatch_date ?? inv.due_date)}</td>
                        <td className="px-5 py-3 text-center">
                          {daysLeft === 0 ? (
                            <span className="inline-flex items-center rounded-full bg-destructive/10 px-2 py-0.5 text-[10px] text-destructive">
                              Due today
                            </span>
                          ) : daysLeft <= 3 ? (
                            <span className="inline-flex items-center rounded-full bg-sem-attention/10 px-2 py-0.5 text-[10px] text-sem-attention">
                              {daysLeft}d left
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">{daysLeft}d</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <button
                            onClick={() => (window.location.href = `/app/dispatches?createFromInvoice=${inv.id}&initialStatus=picking`)}
                            className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground"
                          >
                            <Truck className="h-3 w-3" /> Create dispatch
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </Table>
)}
</TransactionPagination>
              )}
              {awaitingIrnInvoices.length > 0 && (
                <div className="mt-3 flex items-start gap-2 rounded-md border border-sem-attention/30 bg-sem-attention/5 p-3 text-xs text-sem-attention">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    {awaitingIrnInvoices.length} approved invoice{awaitingIrnInvoices.length === 1 ? " is" : "s are"} awaiting IRN upload — dispatch unlocks only after the IRN is recorded:{" "}
                    {awaitingIrnInvoices.slice(0, 5).map((inv: any) => inv.invoice_number).filter(Boolean).join(", ")}
                    {awaitingIrnInvoices.length > 5 ? ` +${awaitingIrnInvoices.length - 5} more` : ""}.
                  </span>
                </div>
              )}
              <p className="mt-4 text-xs text-muted-foreground">
                An invoice goes for dispatch only after its IRN is uploaded. Every dispatch can be linked to an invoice — the invoice reference is stored on the dispatch record and
                appears in the movement report. Create a dispatch from here to auto-link the invoice.
              </p>
            </Card>
          </div>
        )}

        {tab === "dispatches" && (
          <DispatchTable
            dispatches={dispatches}
            loading={dispatchesQ.isLoading}
            canWrite={canWrite}
            onMove={(vars) => shipMove.mutate(vars)}
            moving={shipMove.isPending}
            onCancel={(id) => cancelDispatch.mutate(id)}
            onReturn={(id) => returnDispatch.mutate(id)}
            acting={actingId}
          />
        )}

        {tab === "manual" && canWrite && (
          <Card title="Manual stock movement">
            <p className="-mt-2 mb-4 text-xs text-muted-foreground">
              Record stock directly — opening stock, adjustments, damage, samples and returns.
              Entries start as drafts unless saved &amp; confirmed.
            </p>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="md:col-span-2">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
                    Product (SKU · name) *
                  </span>
                  <SearchableSelect
                    value={mmProductId}
                    onChange={mmPickProduct}
                    placeholder="— Select product —"
                    options={(mmProductsQ.data ?? []).map((p) => ({
                      value: p.id,
                      label: p.sku ? `${p.sku} · ${p.name}` : p.name,
                    }))}
                  />
                </label>
                {mmSelected && (
                  <div className="mt-1.5 text-[11px] text-muted-foreground">
                    SKU {mmSelected.sku ?? "—"} · Unit {mmSelected.unit} · {mmSelected.name}
                  </div>
                )}
              </div>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
                  Movement reason *
                </span>
                <select
                  className={inputBase}
                  value={mmReason}
                  onChange={(e) => mmPickReason(e.target.value)}
                >
                  <option value="">— Select reason —</option>
                  {MANUAL_REASONS.map((r) => (
                    <option key={r.label} value={r.label}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <span className="mb-1.5 block text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
                  Direction
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMmDirection("in");
                      if (mmSelected) setMmUnitCost(mmAutoValue(mmSelected, "in"));
                    }}
                    className={`rounded-md border px-3 py-2 text-sm transition ${mmDirection === "in" ? "border-sem-success bg-sem-success/10 text-sem-success" : "border-border text-muted-foreground hover:text-foreground"}`}
                  >
                    Credit <span className="text-[10px] opacity-70">stock in</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMmDirection("out");
                      if (mmSelected) setMmUnitCost(mmAutoValue(mmSelected, "out"));
                    }}
                    className={`rounded-md border px-3 py-2 text-sm transition ${mmDirection === "out" ? "border-sem-attention bg-sem-attention/10 text-sem-attention" : "border-border text-muted-foreground hover:text-foreground"}`}
                  >
                    Debit <span className="text-[10px] opacity-70">stock out</span>
                  </button>
                </div>
              </div>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
                  Quantity *
                </span>
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  className={inputBase}
                  value={mmQty}
                  onChange={(e) => setMmQty(e.target.value)}
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
                  {mmDirection === "out" ? "MRP (auto-filled)" : "Unit cost (auto-filled)"}
                </span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={inputBase}
                  value={mmUnitCost}
                  onChange={(e) => setMmUnitCost(e.target.value)}
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
                  Warehouse / store (optional)
                </span>
                <input
                  className={inputBase}
                  value={mmWarehouse}
                  onChange={(e) => setMmWarehouse(e.target.value)}
                  placeholder="Central Warehouse (default)"
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
                  Movement date *
                </span>
                <input
                  type="date"
                  className={inputBase}
                  value={mmDate}
                  onChange={(e) => setMmDate(e.target.value)}
                />
              </label>
              <label className="block md:col-span-2">
                <span className="mb-1.5 block text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
                  Notes *
                </span>
                <textarea
                  rows={2}
                  className={`${inputBase} resize-y`}
                  value={mmNotes}
                  onChange={(e) => setMmNotes(e.target.value)}
                  placeholder="Required — e.g. opening stock count, damaged batch ref, sample purpose…"
                />
              </label>
            </div>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={mmReset}
                className="rounded-md border border-border px-4 py-2 text-sm transition hover:bg-muted/40"
              >
                Clear
              </button>
              <button
                type="button"
                disabled={mmSave.isPending}
                onClick={() => mmSave.mutate(false)}
                className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-4 py-2 text-sm font-medium transition hover:bg-muted/40 disabled:opacity-60"
              >
                {mmSave.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                Save draft
              </button>
              <button
                type="button"
                disabled={mmSave.isPending}
                onClick={() => mmSave.mutate(true)}
                className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md disabled:opacity-60"
              >
                {mmSave.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                Save &amp; confirm
              </button>
            </div>
          </Card>
        )}

        {tab === "inventory" && (
          <div className="space-y-6">
            <Card title={`Inventory${inventoryRows.length ? ` (${inventoryRows.length} SKUs)` : ""}`}>
              {productsQ.isLoading ? (
                <TableSkeleton rows={5} />
              ) : inventoryRows.length === 0 ? (
                <EmptyState
                  icon={<Boxes className="h-5 w-5" />}
                  title="No products yet"
                  description="Add products in the catalogue to track inventory here."
                />
              ) : (
                <div className="-mx-5 overflow-x-auto table-wrap">
                  <table className="w-full text-sm">
                    <thead className="text-xs uppercase tracking-widest text-muted-foreground">
                      <tr className="border-b border-border">
                        <th className="px-5 py-3 text-left font-normal">SKU</th>
                        <th className="px-5 py-3 text-left font-normal">Product</th>
                        <th className="px-3 py-3 text-right font-normal">Unit</th>
                        <th className="px-3 py-3 text-right font-normal">On Hand</th>
                        <th className="px-3 py-3 text-right font-normal">Reserved</th>
                        <th className="px-3 py-3 text-right font-normal">Available</th>
                        <th className="px-3 py-3 text-right font-normal">Unit Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {inventoryRows.map((r) => (
                        <tr key={r.id} className="hover:bg-muted/30">
                          <td className="px-5 py-3 text-sm font-mono text-foreground">{r.sku ?? "—"}</td>
                          <td className="px-5 py-3 text-sm">{r.name}</td>
                          <td className="px-3 py-3 text-right text-sm text-muted-foreground">{r.unit}</td>
                          <td className="px-3 py-3 text-right text-sm font-semibold">{r.stockOnHand.toLocaleString()}</td>
                          <td className="px-3 py-3 text-right text-sm font-semibold text-sem-attention">{r.reserved.toLocaleString()}</td>
                          <td className="px-3 py-3 text-right text-sm font-semibold">
                            {r.available === 0 ? (
                              <span className="text-sem-error">0</span>
                            ) : (
                              r.available < 10 ? (
                                <span className="text-sem-attention">{r.available.toLocaleString()}</span>
                              ) : (
                                <span className="text-sem-success">{r.available.toLocaleString()}</span>
                              )
                            )}
                          </td>
                          <td className="px-3 py-3 text-right text-sm text-muted-foreground">
                            ₹{r.unitCost.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-border bg-muted/30">
                        <td className="px-5 py-3 text-xs font-semibold text-muted-foreground" colSpan={3}>
                          Totals
                        </td>
                        <td className="px-3 py-3 text-right text-xs font-semibold text-foreground">
                          {inventoryRows.reduce((s, r) => s + r.stockOnHand, 0).toLocaleString()}
                        </td>
                        <td className="px-3 py-3 text-right text-xs font-semibold text-sem-attention">
                          {inventoryRows.reduce((s, r) => s + r.reserved, 0).toLocaleString()}
                        </td>
                        <td className="px-3 py-3 text-right text-xs font-semibold text-foreground">
                          {inventoryRows.reduce((s, r) => s + r.available, 0).toLocaleString()}
                        </td>
                        <td className="px-3 py-3 text-right text-xs text-muted-foreground">—</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </Card>
            <p className="text-[10px] text-muted-foreground">
              Reserved = ordered − dispatched on open sales orders (confirmed / pending / partially dispatched). Available = on hand − reserved.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Dispatches tab ─ pipeline dropdown + inline carrier/tracking editor ───
function DispatchTable({
  dispatches,
  loading,
  canWrite,
  onMove,
  moving,
  onCancel,
  onReturn,
  acting,
}: {
  dispatches: Dispatch[];
  loading: boolean;
  canWrite: boolean;
  onMove: (vars: {
    id: string;
    status: ShippingStatus;
    carrier?: string | null;
    trackingNumber?: string | null;
    notes?: string;
  }) => void;
  moving: boolean;
  onCancel: (id: string) => void;
  onReturn: (id: string) => void;
  acting: string | null;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [carrier, setCarrier] = useState("");
  const [tracking, setTracking] = useState("");
  const [awaitingPickupFor, setAwaitingPickupFor] = useState<Dispatch | null>(null);
  const qc = useQueryClient();
  const refreshAfterTransport = () => {
    qc.invalidateQueries({ queryKey: ["wh_dispatches"] });
    qc.invalidateQueries({ queryKey: ["goods-dispatches"] });
    qc.invalidateQueries({ queryKey: ["goods_dispatches"] });
  };

  const startEdit = (d: Dispatch) => {
    setEditing(d.id);
    setCarrier(d.transporter_name ?? "");
    setTracking(d.tracking_number ?? "");
  };

  const saveMeta = (d: Dispatch) => {
    onMove({
      id: d.id,
      status: (d.shipping_status ?? "picking") as ShippingStatus,
      carrier: carrier || null,
      trackingNumber: tracking || null,
    });
    setEditing(null);
  };

  if (loading) return <TableSkeleton rows={5} />;
  if (dispatches.length === 0)
    return (
      <Card title="Dispatches">
        <EmptyState
          icon={<Truck className="h-5 w-5" />}
          title="No dispatches created yet"
          description="Dispatch notes are created from the Dispatch page against warehouse-approved sales orders."
        />
      </Card>
    );

  return (
    <Card title="Dispatches">
      <TransactionPagination data={dispatches} getKey={(x: any) => String(x.id)}>
{(rows) => (
<Table
        head={[
          "Ref",
          "Order / buyer",
          "Dispatched",
          "Carrier / tracking",
          "Commercial",
          "Pipeline",
          canWrite ? "Cancel / Return" : "Status",
        ]}
      >
        {rows.map((d) => {
          const closed = ["cancelled", "returned"].includes(d.status);
          const current = (d.shipping_status ?? "picking") as ShippingStatus;
          const forward = SHIPPING_STATUSES.slice(
            SHIPPING_STATUSES.indexOf(current) + 1,
          ) as ShippingStatus[];
          return (
            <tr key={d.id} className="border-b border-border/60 hover:bg-muted/30">
              <td className="px-5 py-3">{d.dispatch_number}</td>
              <td className="px-5 py-3">
                <div>{d.so_number ?? "—"}</div>
                <div className="text-xs text-muted-foreground">{d.customer_name ?? "—"}</div>
              </td>
              <td className="px-5 py-3 text-muted-foreground">{fmtDate(d.dispatch_date)}</td>
              <td className="px-5 py-3 text-xs">
                {editing === d.id ? (
                  <div className="flex w-72 max-w-full flex-col gap-1.5">
                    <input
                      className="rounded-md border border-border bg-input px-2 py-1 text-xs"
                      placeholder="Carrier"
                      value={carrier}
                      onChange={(e) => setCarrier(e.target.value)}
                    />
                    <input
                      className="rounded-md border border-border bg-input px-2 py-1 text-xs"
                      placeholder="Tracking number"
                      value={tracking}
                      onChange={(e) => setTracking(e.target.value)}
                    />
                    <div className="flex gap-1.5">
                      <button
                        onClick={() => saveMeta(d)}
                        disabled={moving}
                        className="inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] text-primary-foreground disabled:opacity-60"
                      >
                        {moving ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
                        Save
                      </button>
                      <button
                        onClick={() => setEditing(null)}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px]"
                      >
                        <X className="h-3 w-3" /> Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-1.5">
                      <span className="truncate">{d.transporter_name ?? "—"}</span>
                      {canWrite && !closed && (
                        <button
                          onClick={() => startEdit(d)}
                          title="Edit carrier / tracking"
                          className="text-muted-foreground transition-colors hover:text-foreground"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    {d.tracking_number && <div className="text-muted-foreground">{d.tracking_number}</div>}
                  </>
                )}
              </td>
              <td className="px-5 py-3">
                <StatusPill status={d.status} />
              </td>
              {canWrite ? (
                <>
                  <td className="px-5 py-3">
                    {closed ? (
                      <span className="text-xs uppercase tracking-widest text-muted-foreground">Closed</span>
                    ) : current === "delivered" ? (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest ${shippingTone("delivered")}`}
                      >
                        Delivered
                      </span>
                    ) : (
                      <select
                        className="rounded-md border border-border bg-input px-2 py-1 text-xs"
                        value={current}
                        disabled={moving}
                        onChange={(e) => {
                          const next = e.target.value as ShippingStatus;
                          // Awaiting Pickup always collects transporter/upload details first.
                          if (next === "awaiting_pick") {
                            setAwaitingPickupFor(d);
                            return;
                          }
                          onMove({ id: d.id, status: next });
                        }}
                        title="Picking → Packing → Awaiting Pickup (transporter form, sent to Finance) → Dispatched (debits stock) → In Transit → Delivered"
                      >
                        <option value={current}>{SHIPPING_LABEL[current]}</option>
                        {forward.map((s) => (
                          <option key={s} value={s}>
                            {SHIPPING_LABEL[s]}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            toast.info("Generating Packing Slip PDF...");
                            await api.goodsDispatches.downloadPackingSlip(
                              d.id,
                              `packing-slip-${d.dispatch_number || d.id}`,
                            );
                            toast.success("Packing slip downloaded");
                          } catch (err: any) {
                            toast.error(err?.message || "Failed to download packing slip");
                          }
                        }}
                        title="Download Packing Slip PDF"
                        className="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition hover:border-primary hover:text-primary"
                      >
                        Slip
                      </button>
                      {!closed && ["confirmed", "partially_delivered", "delivered"].includes(d.status) && (
                        <button
                          onClick={() => onReturn(d.id)}
                          disabled={acting === d.id}
                          title="Record return — credits the remaining quantity back to stock"
                          className="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition hover:border-primary hover:text-primary disabled:opacity-60"
                        >
                          Return
                        </button>
                      )}
                      {!closed && (
                        <button
                          onClick={() => onCancel(d.id)}
                          disabled={acting === d.id}
                          title="Cancel dispatch — reverses stock only if it was already dispatched"
                          className="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition hover:border-destructive hover:text-destructive disabled:opacity-60"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </td>
                </>
              ) : (
                <td className="px-5 py-3">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest ${shippingTone(current)}`}
                    >
                      {SHIPPING_LABEL[current]}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          toast.info("Generating Packing Slip PDF...");
                          await api.goodsDispatches.downloadPackingSlip(
                            d.id,
                            `packing-slip-${d.dispatch_number || d.id}`,
                          );
                          toast.success("Packing slip downloaded");
                        } catch (err: any) {
                          toast.error(err?.message || "Failed to download packing slip");
                        }
                      }}
                      title="Download Packing Slip PDF"
                      className="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition hover:border-primary hover:text-primary"
                    >
                      Slip
                    </button>
                  </div>
                </td>
              )}
            </tr>
          );
        })}
      </Table>
)}
</TransactionPagination>
      <p className="mt-4 text-xs text-muted-foreground">
        The pipeline moves forward only (Picking → Packing → Awaiting Pickup → Dispatched → In Transit → Delivered).
        Only the move to Dispatched debits inventory. Selecting
        "Delivered" records delivery against the dispatch. Selecting "Awaiting Pickup"
        opens the transporter/upload form — those details are sent to Finance (Finance Dispatch Orders tab).
      </p>
      {awaitingPickupFor && (
        <AwaitingPickupTransportModal
          dispatch={awaitingPickupFor}
          onClose={() => setAwaitingPickupFor(null)}
          onDone={refreshAfterTransport}
        />
      )}
    </Card>
  );
}

// ─── Shared table shell (matches the app's list pages) ──
// ─── Pending Sales Order approval popup ────────────────────────────────
// Every SO line is fetched with its live in-stock quantity. The user must
// check each line; approval is blocked while any line is short of stock.
function AmazonConfirmationDialog({ id, canWrite, onClose }: { id: string; canWrite: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ["amazon-shipment-confirmation", id];
  const query = useQuery({ queryKey: key, queryFn: () => api.goodsSalesOrders.amazonConfirmation(id), retry: false });
  const [edit, setEdit] = useState<Partial<{ courier: string; awb: string; carrierCode: string }>>({});
  const [independent, setIndependent] = useState(false);
  const data = query.data;
  const courier = edit.courier ?? data?.courier ?? "";
  const awb = edit.awb ?? data?.awb ?? "";
  const carrierCode = edit.carrierCode ?? data?.carrierCode ?? "";
  const channel = data?.channel ?? "Amazon";
  const simulated = data?.simulated === true;
  const send = useMutation({
    mutationFn: () => api.goodsSalesOrders.sendAmazonConfirmation(id, { courier, awb, carrierCode, independentShipping: independent }),
    onSuccess: (result) => {
      if (result.state === "accepted") toast.success(simulated ? `Simulated ${channel} shipment confirmation recorded.` : "Amazon accepted the shipment.");
      else toast.warning(result.state === "failed" ? "Amazon rejected the shipment. Review its error." : "Amazon acceptance is unconfirmed.");
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ["wh_sales_orders"] });
      qc.invalidateQueries({ queryKey: ["goods-sos"] });
    },
  });
  const locked = data?.state === "unknown" || data?.state === "sending";
  const checkDelivery = useMutation({
    mutationFn: () => api.goodsSalesOrders.checkAmazonDelivery(id),
    onSuccess: (result) => {
      if (result.outcome === "delivered") toast.success(simulated ? `Simulated ${channel} delivery recorded. Awaiting settlement match.` : "Amazon confirmed delivery. Awaiting settlement match.");
      else toast.message(result.message);
    },
    onSettled: () => {
      for (const queryKey of [key, ["wh_sales_orders"], ["goods-sos"], ["wh_dispatches"], ["goods_dispatches"]]) {
        qc.invalidateQueries({ queryKey });
      }
    },
  });
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent><DialogHeader><DialogTitle>{channel} shipment confirmation{simulated && <DemoBadge />}</DialogTitle>
      <DialogDescription>Warehouse stock has already been deducted. A retry never creates another dispatch note.</DialogDescription>
    </DialogHeader>
    {query.isError && <p role="alert">{query.error.message}</p>}
    {data && simulated && <section className="grid gap-2 text-sm">
      <p className="rounded border border-sem-attention/30 bg-sem-attention/10 p-2">DEMO order: the {channel} steps below are simulated. Nothing is sent to {channel} or any marketplace.</p>
      <p>Courier: {data.courier || "—"} · AWB {data.awb || "—"}</p>
      <p>Result: {data.state === "accepted" ? `${channel} accepted (simulated)` : "Awaiting shipment confirmation"}</p>
      {data.requestId && <p className="text-xs">Simulated acknowledgement: {data.requestId}</p>}
      <MarketplaceDocumentButtons id={id} soNumber={id} demo />
      {data.state !== "accepted" && canWrite && <button disabled={send.isPending || !data.hasSnapshot}
        className="justify-self-start rounded bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50" onClick={() => send.mutate()}>
        {send.isPending ? "Recording…" : `Send shipment confirmation to ${channel} (simulated)`}</button>}
    </section>}
    {data && !simulated && <>
      <p>Result: {data.state ?? "Not queued"} · Attempts: {data.attempts}</p>
      {data.error && <p role="alert" className="break-words text-destructive">{data.error}</p>}
      {data.requestId && <p className="text-xs">Amazon request ID: {data.requestId}</p>}
      {!data.enabled ? <p>Live sending is disabled. Seller account and Amazon permission must be verified first.</p> :
        !data.hasSnapshot ? <p>No shipment item snapshot. Reconcile this older dispatch manually.</p> :
        data.state !== "accepted" && canWrite && <fieldset disabled={send.isPending} className="grid gap-2">
          <label>Courier <input className="w-full rounded border p-2" disabled={locked} value={courier} onChange={(e) => setEdit({ ...edit, courier: e.target.value })} /></label>
          <label>Amazon carrier code <input className="w-full rounded border p-2" disabled={locked} value={carrierCode} onChange={(e) => setEdit({ ...edit, carrierCode: e.target.value })} /></label>
          <label>AWB <input className="w-full rounded border p-2" disabled={locked} value={awb} onChange={(e) => setEdit({ ...edit, awb: e.target.value })} /></label>
          <label><input type="checkbox" checked={independent} onChange={(e) => setIndependent(e.target.checked)} /> Independently shipped; not Easy Ship, Ship+ or Buy Shipping.</label>
          <button disabled={!independent || !courier.trim() || !carrierCode.trim() || !awb.trim()} className="rounded bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50" onClick={() => send.mutate()}>
            {locked ? "Retry identical package" : data.state === "failed" ? "Retry corrected tracking" : "Send tracking to Amazon"}</button>
        </fieldset>}
    </>}
    {data?.state === "accepted" && <section className="grid gap-2 border-t pt-3 text-sm">
      <h3 className="font-medium">Parcel delivery</h3>
      <p>{data.delivery?.message ?? "No delivery confirmation received."}</p>
      {data.delivery && <p>Last checked: {new Date(data.delivery.checkedAt).toLocaleString()}</p>}
      {!data.deliveryEnabled ? <p>Live delivery checks are disabled.</p> : data.delivery?.outcome !== "delivered" && canWrite &&
        <button disabled={checkDelivery.isPending} className="justify-self-start text-primary underline disabled:opacity-50"
          onClick={() => checkDelivery.mutate()}>{checkDelivery.isPending ? `Checking ${channel}…` :
            simulated ? `Mark delivered (simulated ${channel} delivery)` : "Check delivery with Amazon"}</button>}
      {checkDelivery.isError && <p role="alert">{checkDelivery.error.message}</p>}
    </section>}
    {send.isError && <p role="alert">{send.error.message}</p>}
    </DialogContent></Dialog>;
}

function DemoBadge() {
  return <span title="Demo order: marketplace steps are simulated"
    className="ml-2 rounded border border-sem-attention/40 bg-sem-attention/10 px-1.5 py-0.5 align-middle text-[10px] font-semibold text-sem-attention">DEMO</span>;
}

/** Invoice (DEMO orders) and packing list PDFs attached to a marketplace order. */
function MarketplaceDocumentButtons({ id, soNumber, demo }: { id: string; soNumber: string; demo: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const download = async (kind: "marketplace-invoice" | "packing-list") => {
    setBusy(kind);
    try {
      await api.goodsSalesOrders.downloadDocument(id, kind, `${kind}-${soNumber}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not download the PDF");
    } finally {
      setBusy(null);
    }
  };
  const button = "inline-flex items-center gap-1 rounded border border-border px-2.5 py-1 text-xs hover:border-primary hover:text-primary disabled:opacity-60";
  return <div className="flex flex-wrap gap-2">
    {demo && <button type="button" className={button} disabled={busy !== null} onClick={() => download("marketplace-invoice")}>
      <FileText className="h-3 w-3" /> {busy === "marketplace-invoice" ? "Preparing…" : "Invoice PDF"}</button>}
    <button type="button" className={button} disabled={busy !== null} onClick={() => download("packing-list")}>
      <FileText className="h-3 w-3" /> {busy === "packing-list" ? "Preparing…" : "Packing list PDF"}</button>
  </div>;
}

/** Marketplaces whose live orders are reserved, picked and packed in WhizUnik. */
const LIVE_FLOW_CHANNELS: (string | null | undefined)[] = ["Amazon", "Flipkart"];

/** Workflow stages added by the Amazon Easy Ship lifecycle that the warehouse still needs to see. */
const EASY_SHIP_WAREHOUSE_STAGES = ["pick_pack_exception", "ready_for_pickup", "pickup_scheduled", "picked_up", "in_transit",
  "out_for_delivery", "delivery_exception", "cancel_reversal_pending"];

/**
 * Combined picking and packing for a live Amazon or Flipkart order (plan v1.3 §5): one task in which the
 * employee confirms the picked quantity of every line, records damaged units and the package details.
 */
function CombinedPickPackForm({ orderId, list, onDone }: { orderId: string; list: MarketplacePickList; onDone: (list: MarketplacePickList) => void }) {
  const qc = useQueryClient();
  const [rows, setRows] = useState<Record<number, { picked: string; damaged: string; note: string }>>({});
  const [parcel, setParcel] = useState({ packages: "1", weightGrams: "", lengthCm: "", widthCm: "", heightCm: "" });
  const row = (lineNo: number, quantity: number) => rows[lineNo] ?? { picked: String(quantity), damaged: "0", note: "" };
  const complete = useMutation({
    mutationFn: () => api.easyShip.completePickPack(orderId, {
      reservedAt: list.reservedAt,
      lines: list.lines.map((line) => ({ lineNo: line.lineNo, pickedQty: Number(row(line.lineNo, line.quantity).picked) || 0,
        damagedQty: Number(row(line.lineNo, line.quantity).damaged) || 0, note: row(line.lineNo, line.quantity).note.trim() || null })),
      package: { packages: Number(parcel.packages) || 0, weightGrams: Number(parcel.weightGrams) || 0, lengthCm: Number(parcel.lengthCm) || 0,
        widthCm: Number(parcel.widthCm) || 0, heightCm: Number(parcel.heightCm) || 0 },
    }),
    onSuccess: (result) => {
      for (const name of ["wh_sales_orders", "goods-sos", "easy-ship-board", "workflow-tasks"]) qc.invalidateQueries({ queryKey: [name] });
      if (result.discrepancy) toast.warning("Discrepancy recorded. The order is on the exception queue until it is resolved.");
      else toast.success("Picked and packed. Stock stays reserved until the Easy Ship pickup is confirmed.");
      onDone({ ...list, ...result.list, easyShip: list.easyShip });
    },
    onError: () => qc.invalidateQueries({ queryKey: ["wh_sales_orders"] }),
  });
  const short = list.lines.some((line) => (Number(row(line.lineNo, line.quantity).picked) || 0) !== line.quantity);
  const parcelReady = [parcel.packages, parcel.weightGrams, parcel.lengthCm, parcel.widthCm, parcel.heightCm].every((value) => Number(value) > 0);
  const update = (lineNo: number, quantity: number, key: "picked" | "damaged" | "note", value: string) =>
    setRows((current) => ({ ...current, [lineNo]: { ...row(lineNo, quantity), [key]: value } }));
  const numberInput = "w-20 rounded border p-1";
  return <fieldset disabled={complete.isPending} className="grid gap-3 rounded border p-3 text-sm">
    <legend className="px-1 font-medium">Pick &amp; pack (one task)</legend>
    {list.discrepancy && <p role="alert" className="rounded bg-destructive/10 px-2 py-1 text-destructive">
      Discrepancy recorded by {list.discrepancy.recordedBy}: {list.discrepancy.lines.map((line) =>
        `line ${line.lineNo} expected ${line.expected}, picked ${line.picked}, damaged ${line.damaged}`).join("; ")}. Complete the task once the full quantity is picked.</p>}
    {/* Table pulls itself 20px outwards (it is built for cards), so give it that room: otherwise the first column is clipped. */}
    <div className="px-5"><Table compact head={["Line / item", `Catalogue / ${list.channel ?? "Amazon"} SKU`, "Required", "Picked (good)", "Damaged", "Note"]}>
      {list.lines.map((line) => <tr key={line.lineNo} className="border-b border-border/60">
        <td className="px-3 py-2">{line.lineNo}. {line.name}</td>
        <td className="px-3 py-2">{line.sku ?? "—"}<div className="text-xs text-muted-foreground">{line.marketplaceSku}</div></td>
        <td className="px-3 py-2">{line.quantity}</td>
        <td className="px-3 py-2"><input type="number" min={0} max={line.quantity} step={1} className={numberInput}
          aria-label={`Picked quantity for line ${line.lineNo}`} value={row(line.lineNo, line.quantity).picked}
          onChange={(e) => update(line.lineNo, line.quantity, "picked", e.target.value)} /></td>
        <td className="px-3 py-2"><input type="number" min={0} max={line.quantity} step={1} className={numberInput}
          aria-label={`Damaged quantity for line ${line.lineNo}`} value={row(line.lineNo, line.quantity).damaged}
          onChange={(e) => update(line.lineNo, line.quantity, "damaged", e.target.value)} /></td>
        <td className="px-3 py-2"><input className="w-40 rounded border p-1" maxLength={300} aria-label={`Note for line ${line.lineNo}`}
          value={row(line.lineNo, line.quantity).note} onChange={(e) => update(line.lineNo, line.quantity, "note", e.target.value)} /></td>
      </tr>)}
    </Table></div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {([["packages", "Packages"], ["weightGrams", "Weight (g)"], ["lengthCm", "Length (cm)"], ["widthCm", "Width (cm)"], ["heightCm", "Height (cm)"]] as const).map(([key, label]) =>
        <label key={key}>{label}<input type="number" min={0} step="any" className="w-full rounded border p-1" value={parcel[key]}
          onChange={(e) => setParcel((current) => ({ ...current, [key]: e.target.value }))} /></label>)}
    </div>
    <p className="text-xs text-muted-foreground">{short ? "The picked quantity is short: saving records a discrepancy and keeps the task open."
      : "SKUs and quantities verified. Enter the package details to complete the task."}</p>
    <button className="justify-self-end rounded bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
      disabled={complete.isPending || (!short && !parcelReady)} onClick={() => complete.mutate()}>
      {short ? "Record discrepancy" : "Complete pick & pack"}</button>
    {complete.isError && <p className="text-destructive" role="alert">{complete.error.message}</p>}
  </fieldset>;
}

function MarketplacePickDialog({ orderId, canWrite, onClose }: { orderId: string; canWrite: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ["marketplace-pick-list", orderId];
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [courier, setCourier] = useState("");
  const [awb, setAwb] = useState("");
  const [handoff, setHandoff] = useState(false);
  const [carrierCode, setCarrierCode] = useState("");
  const [independent, setIndependent] = useState(false);
  const query = useQuery({ queryKey: key, queryFn: () => api.goodsSalesOrders.marketplacePickList(orderId), retry: false });
  const confirm = useMutation({
    mutationFn: (action: MarketplacePackingAction) => api.goodsSalesOrders.confirmMarketplaceWork(orderId, action),
    onSuccess: (list, action) => {
      qc.setQueryData(key, list);
      qc.invalidateQueries({ queryKey: ["wh_sales_orders"] });
      qc.invalidateQueries({ queryKey: ["goods-sos"] });
      if (action.action === "pack") toast.success("Parcel marked Packed. Stock remains reserved.");
    },
    onError: () => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ["wh_sales_orders"] });
    },
  });
  const list = query.data;
  const dispatch = useMutation({
    mutationFn: () => {
      if (!list?.packedAt || !handoff) throw new Error("Confirm the physical warehouse handoff first");
      const live = (list.channel ?? "Amazon") === "Amazon" && !list.demo;
      return api.goodsSalesOrders.dispatchMarketplace(orderId, { reservedAt: list.reservedAt, packedAt: list.packedAt, courier, awb,
        carrierCode: live ? carrierCode : "", independentShipping: live && independent });
    },
    onSuccess: (note) => {
      for (const name of ["wh_sales_orders", "goods-sos", "wh_movements", "wh_dispatches", "stock-summary", "so_stock_check", "goods_dispatches"]) {
        qc.invalidateQueries({ queryKey: [name] });
      }
      qc.removeQueries({ queryKey: key, exact: true });
      toast.success(`${note.number} saved. Stock deducted; ${list?.channel ?? "Amazon"} confirmation pending.`);
      onClose();
    },
    onError: () => qc.invalidateQueries({ queryKey: ["wh_sales_orders"] }),
  });
  const picked = list?.lines.filter((line) => line.pickedAt).length ?? 0;
  const channel = list?.channel ?? "Amazon";
  const liveAmazon = channel === "Amazon" && !list?.demo;
  // Flipkart: picked and packed here; the label, packing slip and Ready to Dispatch follow in the Flipkart order flow.
  const liveFlipkart = channel === "Flipkart" && !list?.demo;
  const liveFlow = liveAmazon || liveFlipkart;
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>Pick list{list && ` · ${list.orderNumber}`}{list?.demo && <DemoBadge />}</DialogTitle>
        <DialogDescription>{list ? `${channel} order ${list.externalOrderId} · Warehouse: ${list.warehouse}` : "Loading the reserved lines…"}</DialogDescription>
      </DialogHeader>
      {list && <MarketplaceDocumentButtons id={orderId} soNumber={list.orderNumber} demo={list.demo === true} />}
      {query.isError ? <div role="alert">{query.error.message} <button className="underline" onClick={() => query.refetch()}>Refresh</button></div> : list && liveFlow && !list.packedAt ?
        (canWrite ? <CombinedPickPackForm orderId={orderId} list={list} onDone={(next) => qc.setQueryData(key, next)} />
          : <p className="text-sm">Pick and pack is pending with the warehouse team.</p>) : list && <>
        <p className="text-sm">{picked} of {list.lines.length} lines picked. Confirm the quantity physically picked for each line.</p>
        <div className="px-5"><Table compact head={["Line / item", `Catalogue / ${channel} SKU`, "Required", "Pick confirmation"]}>
          {list.lines.map((line) => <tr key={line.lineNo} className="border-b border-border/60">
            <td className="px-3 py-2">{line.lineNo}. {line.name}</td>
            <td className="px-3 py-2">{line.sku ?? "—"}<div className="text-xs text-muted-foreground">{line.marketplaceSku}</div></td>
            <td className="px-3 py-2">{line.quantity}</td>
            <td className="px-3 py-2">{line.pickedAt ? <span title={`Picked by ${line.pickedBy}`}>Picked · {new Date(line.pickedAt).toLocaleTimeString()}</span> : canWrite && !list.packedAt ?
              <div className="flex gap-2"><input type="number" min={1} max={line.quantity} step={1} placeholder="Qty"
                aria-label={`Picked quantity for line ${line.lineNo}`} className="w-16 rounded border p-1" value={counts[line.lineNo] ?? ""}
                onChange={(e) => setCounts((prev) => ({ ...prev, [line.lineNo]: e.target.value }))} />
                <button className="text-primary underline disabled:opacity-50" disabled={confirm.isPending || Number(counts[line.lineNo]) !== line.quantity}
                  onClick={() => confirm.mutate({ action: "pick", reservedAt: list.reservedAt, lineNo: line.lineNo, quantity: Number(counts[line.lineNo]) })}>Confirm pick</button>
              </div> : "Not picked"}</td>
          </tr>)}
        </Table></div>
        {list.packedAt ? <p className="text-sm">Packed on {new Date(list.packedAt).toLocaleString()} · Not dispatched.</p> : canWrite &&
          <button className="justify-self-end rounded bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50"
            disabled={confirm.isPending || !list.lines.length || picked !== list.lines.length}
            onClick={() => confirm.mutate({ action: "pack", reservedAt: list.reservedAt })}>Confirm parcel is packed</button>}
        {confirm.isError && <p className="text-sm text-destructive" role="alert">{confirm.error.message}</p>}
        {liveFlow && list.packedAt && list.packageDetails && <p className="text-sm">Package: {list.packageDetails.packages} parcel(s), {list.packageDetails.weightGrams} g,
          {" "}{list.packageDetails.lengthCm} × {list.packageDetails.widthCm} × {list.packageDetails.heightCm} cm · packed by {list.packageDetails.completedBy}</p>}
        {liveAmazon && list.packedAt && list.easyShip && <p className="rounded border p-3 text-sm">
          Easy Ship order: Amazon collects this parcel. The invoice is generated automatically; after the packing slip is uploaded the pickup is scheduled and confirmed in{" "}
          <a className="text-primary underline" href={`/app/amazon-dashboard?tab=easy-ship&order=${orderId}`}>Amazon dashboard → Easy Ship</a>. Stock is deducted when the pickup is confirmed.</p>}
        {liveFlipkart && list.packedAt && <p className="rounded border p-3 text-sm">
          Flipkart order: generate the Flipkart label, upload the packing slip and mark Ready to Dispatch, then hand the parcel to Flipkart's courier and
          confirm the handover: like the Easy Ship pickup, that issues the dispatch note and deducts stock
          (<a className="text-primary underline" href="/app/flipkart-dashboard">Flipkart dashboard → Order flow</a>).</p>}
        {canWrite && list.packedAt && !(liveAmazon && list.easyShip) && !liveFlipkart && <fieldset disabled={dispatch.isPending} className="grid gap-2 rounded border p-3 text-sm">
          <legend className="px-1 font-medium">Warehouse dispatch</legend>
          <label>Courier <input className="w-full rounded border p-2" maxLength={100} value={courier} onChange={(e) => setCourier(e.target.value)} /></label>
          <label>AWB / tracking number <input className="w-full rounded border p-2" maxLength={100} value={awb} onChange={(e) => setAwb(e.target.value)} /></label>
          {liveAmazon && <label><input type="checkbox" checked={independent} onChange={(e) => setIndependent(e.target.checked)} /> Queue tracking for Amazon when live sending is enabled. I confirm this is not Easy Ship, Buy Shipping or Ship+.</label>}
          {liveAmazon && independent && <label>Amazon carrier code (use Other only for an unlisted carrier)
            <input className="w-full rounded border p-2" maxLength={100} value={carrierCode} onChange={(e) => setCarrierCode(e.target.value)} /></label>}
          <label><input type="checkbox" checked={handoff} onChange={(e) => setHandoff(e.target.checked)} /> I confirm the packed goods are leaving this warehouse.</label>
          <button disabled={!handoff || !courier.trim() || !awb.trim() || (liveAmazon && independent && !carrierCode.trim()) || dispatch.isPending}
            className="justify-self-end rounded bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50" onClick={() => dispatch.mutate()}>
            Save dispatch note &amp; deduct stock
          </button>
          {dispatch.isError && <p className="text-destructive" role="alert">{dispatch.error.message}</p>}
        </fieldset>}
      </>}
    </DialogContent>
  </Dialog>;
}

function SignoffApproveModal({
  order,
  stockByProduct,
  approving,
  onClose,
  onApprove,
  onReject,
}: {
  order: SO;
  stockByProduct: Map<string, number>;
  approving: boolean;
  onClose: () => void;
  onApprove: (id: string, notes?: string, editedQuantities?: Record<string, number>) => void;
  onReject: (id: string, notes?: string) => void;
}) {
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState("");
  const [editedQuantities, setEditedQuantities] = useState<Record<string, number>>({});

  const stockCheckQ = useQuery({
    queryKey: ["so_stock_check", order.id],
    queryFn: () => api.goodsSalesOrders.checkStock(order.id),
  });

  const checkMap = useMemo(() => {
    const map = new Map<string, { available: number; onHand: number; reservedByOthers: number }>();
    for (const c of stockCheckQ.data?.lineChecks ?? []) {
      map.set(c.productId, c);
    }
    return map;
  }, [stockCheckQ.data]);

  const lines = (order.lines ?? []).map((l) => {
    const pending = Math.max(0, Number(l.ordered_qty) - Number(l.dispatched_qty ?? 0));
    const chk = checkMap.get(l.product_id);
    const available = chk != null ? chk.available : (stockByProduct.get(l.product_id) ?? 0);
    const onHand = chk != null ? chk.onHand : (stockByProduct.get(l.product_id) ?? 0);
    const reservedByOthers = chk?.reservedByOthers ?? 0;
    const editedQty = editedQuantities[l.product_id] != null ? Number(editedQuantities[l.product_id]) : null;
    return { ...l, pending, available, onHand, reservedByOthers, short: available < (editedQty ?? pending), editedQty };
  });
  const shortLines = lines.filter((l) => l.short);
  const allChecked = lines.length > 0 && lines.every((l) => checked[l.product_id]);
  // A line is "short" if available stock < the effective quantity (edited or original ordered)
  const effectiveQty = (l: typeof lines[0]) => l.editedQty != null ? l.editedQty : l.pending;
  const canApprove = allChecked && shortLines.length === 0 && !approving;

const blockReason =
    lines.length === 0
      ? "This order has no lines to verify."
      : shortLines.length > 0
        ? `${shortLines.length} line${shortLines.length === 1 ? " is" : "s are"} short of available stock — approval blocked to prevent overselling.`
        : allChecked
          ? null
          : `Check all ${lines.length} line${lines.length === 1 ? "" : "s"} to enable approval (${lines.filter((l) => checked[l.product_id]).length}/${lines.length} verified).`;

  const toggleAll = () => {
    if (allChecked) setChecked({});
    else {
      const next: Record<string, boolean> = {};
      for (const l of lines) next[l.product_id] = true;
      setChecked(next);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-border bg-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-card px-5 py-3">
          <div>
            <h3 className="font-display text-lg">Verify stock — {order.so_number}</h3>
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">
              {order.customer_name ?? "—"} · Live stock check active (on-hand − reserved)
            </div>
          </div>
          <button onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-sm">
          <div className="overflow-x-auto rounded-lg border border-border/60">
            <table className="w-full text-sm">
              <thead className="text-[10px] uppercase tracking-widest text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="px-3 py-2 text-left font-normal">
                    <button
                      onClick={toggleAll}
                      className="inline-flex items-center gap-1.5 hover:text-foreground"
                      title={allChecked ? "Uncheck all" : "Check all"}
                    >
                      <input
                        type="checkbox"
                        readOnly
                        checked={allChecked}
                        className="h-3.5 w-3.5 accent-primary"
                      />
                      Product
                    </button>
                  </th>
                  <th className="px-3 py-2 text-right font-normal">Ordered</th>
                  <th className="px-3 py-2 text-right font-normal">Pending</th>
                  <th className="px-3 py-2 text-right font-normal">Available (Unreserved)</th>
                  <th className="px-3 py-2 text-right font-normal">Edit qty</th>
                  <th className="px-3 py-2 text-center font-normal">Verified</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr
                    key={l.product_id}
                    className={`border-b border-border/40 ${l.short ? "bg-destructive/5" : ""}`}
                  >
                    <td className="px-3 py-2">
                      <div className="font-medium">{l.name}</div>
                      {l.sku && (
                        <div className="font-mono text-[10px] text-muted-foreground">{l.sku}</div>
                      )}
                      {l.short && (
                        <div className="text-[11px] font-medium text-destructive">
                          Short by {(l.pending - l.available).toLocaleString()} — {l.available} available{l.reservedByOthers > 0 ? ` (${l.reservedByOthers} reserved for other orders)` : ""}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right num">{Number(l.ordered_qty).toLocaleString()}</td>
                    <td className="px-3 py-2 text-right num">{l.pending.toLocaleString()}</td>
                    <td className={`px-3 py-2 text-right num ${l.short ? "font-semibold text-destructive" : "text-sem-success"}`}>
                      {l.available.toLocaleString()}
                      {l.reservedByOthers > 0 && (
                        <div className="text-[10px] font-normal text-muted-foreground">
                          On-hand {l.onHand} · Res {l.reservedByOthers}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <input
                        type="number"
                        value={l.editedQty != null ? String(l.editedQty) : String(l.ordered_qty)}
                        onChange={(e) => {
                          const val = Number(e.target.value) || 0;
                          // Quantities can only be reduced at sign-off.
                          setEditedQuantities((c) => ({ ...c, [l.product_id]: Math.min(val, Number(l.ordered_qty)) }));
                        }}
                        min={0}
                        max={Number(l.ordered_qty)}
                        className="w-full rounded-md border border-border bg-input px-1 py-1 text-xs focus:border-primary focus:outline-none"
                      />
                    </td>
                    <td className="px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        aria-label={`Verify ${l.name}`}
                        checked={!!checked[l.product_id]}
                        onChange={(e) =>
                          setChecked((c) => ({ ...c, [l.product_id]: e.target.checked }))
                        }
                        className="h-4 w-4 accent-primary"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {blockReason && (
            <div
              className={`flex items-start gap-2 rounded-md border p-3 text-xs ${
                shortLines.length > 0
                  ? "border-destructive/30 bg-destructive/5 text-destructive"
                  : "border-sem-attention/30 bg-sem-attention/5 text-sem-attention"
              }`}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{blockReason}</span>
            </div>
          )}

          <label className="block">
            <span className="mb-1 block text-xs uppercase tracking-widest text-muted-foreground">
              Warehouse notes (optional for approve, sent with reject)
            </span>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Rack / batch verification notes…"
              className="w-full resize-y rounded-md border border-border bg-input px-2.5 py-2 text-sm focus:border-primary focus:outline-none"
            />
          </label>

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
            <button
              onClick={onClose}
              className="rounded-md border border-border px-4 py-2 text-sm"
            >
              Close
            </button>
            <button
              onClick={() => onReject(order.id, notes.trim() || undefined)}
              disabled={approving}
              className="inline-flex items-center gap-1.5 rounded-md border border-border px-4 py-2 text-sm disabled:opacity-60"
            >
              <Ban className="h-3.5 w-3.5" /> Reject
            </button>
            <button
              onClick={() => canApprove && onApprove(order.id, notes.trim() || undefined, editedQuantities)}
              disabled={!canApprove}
              title={!canApprove ? (blockReason ?? "Verify all lines to approve") : "Approve — sends the order to the Checker"}
              className="inline-flex items-center gap-1.5 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md disabled:opacity-50"
            >
              {approving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              Approve all lines
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Pending quantity/value for an open SO row (shared by the Overview dashboard card and the Open tab) ───
function openOrderPending(o: SO) {
  const pendingLines = (o.lines ?? []).filter(
    (l) => Number(l.ordered_qty) > Number(l.dispatched_qty ?? 0),
  );
  const pendingQty = pendingLines.reduce(
    (s, l) => s + (Number(l.ordered_qty) - Number(l.dispatched_qty ?? 0)),
    0,
  );
  const pendingValue = pendingLines.reduce(
    (s, l) =>
      s +
      (Number(l.ordered_qty) - Number(l.dispatched_qty ?? 0)) *
        Number(l.unit_price) *
        (1 - (Number(l.discount_pct) || 0) / 100),
    0,
  );
  return { pendingQty, pendingValue };
}

// ─── Open SO search + sort toolbar (shared by the Overview dashboard card and the Open tab) ───
function OpenOrdersToolbar({
  search,
  onSearch,
  sort,
  onSort,
}: {
  search: string;
  onSearch: (v: string) => void;
  sort: OpenSort;
  onSort: (v: OpenSort) => void;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex w-full max-w-sm items-center gap-2">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
        <input
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Search by customer name or order no.…"
          className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm outline-none focus:border-primary"
        />
      </div>
      <div className="flex items-center gap-1.5">
        <ArrowUpDown className="h-4 w-4 text-muted-foreground" />
        <span className="text-xs font-medium text-muted-foreground">Sort:</span>
        <select
          value={sort}
          onChange={(e) => onSort(e.target.value as OpenSort)}
          className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground outline-none focus:border-primary"
        >
          <option value="date_desc">Date (Newest first)</option>
          <option value="date_asc">Date (Oldest first)</option>
          <option value="customer_asc">Alphabetical (Buyer A → Z)</option>
          <option value="customer_desc">Alphabetical (Buyer Z → A)</option>
        </select>
      </div>
    </div>
  );
}

function Table({ head, children, compact = false }: { head: string[]; children: React.ReactNode; compact?: boolean }) {
  return (
    <div className="-mx-5 overflow-x-auto table-wrap">
      <table className="w-full text-sm">
        <thead className="text-xs uppercase tracking-widest text-muted-foreground">
          <tr className="border-b border-border">
            {head.map((h, i) => (
              <th key={i} className={`${compact ? "px-3" : "px-5"} py-2 text-left font-normal`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

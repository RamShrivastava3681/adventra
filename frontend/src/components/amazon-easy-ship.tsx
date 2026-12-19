/**
 * Amazon dashboard → Easy Ship tab (plan v1.3).
 *
 * Orders     pipeline of every Amazon order with its packing slip, WhizUnik invoice, pickup and
 *            tracking, plus the management view (progress, delays, cancellations, exceptions)
 * Returns    Return Requests: track, receive, inspect; Credit Note after inspection
 * Finance    WhizUnik invoices (IN- series) with their Net 30 payment status, Amazon India receivables
 *            (paid through Bulk Payments) and Credit Notes
 * Inventory  available / reserved / damaged / returned quantities and the channel update queue
 */
import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import api, {
  type EasyShipOrder, type ReturnRequest,
} from "@/lib/api-client";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/auth-context";
import { TablePagination, usePagination } from "@/components/ui/table-pagination";

export const EASY_SHIP_STAGE_LABEL: Record<string, string> = {
  sku_mapping_required: "SKU mapping required",
  warehouse_pending: "Awaiting warehouse approval",
  awaiting_stock: "Stock unavailable · exception",
  stock_reserved: "Stock reserved · pick & pack",
  pick_pack_exception: "Pick & pack discrepancy",
  packed: "Packed · documents pending",
  ready_for_pickup: "Ready for pickup",
  pickup_scheduled: "Pickup scheduled",
  picked_up: "Picked up",
  in_transit: "In transit",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered · awaiting payment",
  delivery_exception: "Delivery exception",
  closed: "Closed · paid",
  shipped_before_whizunik: "Shipped on Amazon before WhizUnik · no invoice or payment here",
  cancelled: "Cancelled",
  cancel_reversal_pending: "Cancelled · warehouse reversal pending",
  return_review_required: "Cancelled after dispatch · return in progress",
  stock_reconciliation_required: "Shipped · stock needs reconciliation",
  dispatch_requested: "Dispatch requested",
  dispatched: "Dispatched",
};

/** Stages that read differently for a Flipkart order. */
const FLIPKART_STAGE_LABEL: Record<string, string> = {
  packed: "Packed · Flipkart label, packing slip & Ready to Dispatch",
  shipped_before_whizunik: "Shipped on Flipkart before WhizUnik · no invoice or payment here",
};

export function stageLabel(stage: string | null | undefined, channel: string | null | undefined = "Amazon"): string {
  const key = stage ?? "";
  return (channel === "Flipkart" ? FLIPKART_STAGE_LABEL[key] : undefined) ?? EASY_SHIP_STAGE_LABEL[key] ?? key;
}

const RETURN_STATUS_LABEL: Record<string, string> = {
  RETURN_INITIATED: "Return initiated", WAREHOUSE_TASK_CREATED: "Warehouse task created", RETURN_IN_TRANSIT: "Return in transit",
  RECEIVED_AT_WAREHOUSE: "Received at warehouse", INSPECTION_PENDING: "Inspection pending", ACCEPTED: "Accepted",
  REJECTED: "Rejected", CREDIT_NOTE_GENERATED: "Credit Note generated", COMPLETED: "Completed",
};


const inr = (value: number | null | undefined) => {
  const amount = Number(value) || 0;
  return `${amount < 0 ? "−" : ""}₹${Math.abs(amount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const when = (value: string | null | undefined) => (value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");

const card = "rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs dark:border-slate-800 dark:bg-slate-900";
const th = "px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500";
const td = "px-3 py-2 align-top text-sm";
const primary = "rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50";
const secondary = "rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:border-primary hover:text-primary disabled:opacity-50 dark:border-slate-700";
const field = "w-full rounded-lg border border-slate-300 bg-transparent px-2 py-1.5 text-sm dark:border-slate-700";

function Pill({ tone, children }: { tone: "ok" | "wait" | "bad" | "info"; children: ReactNode }) {
  const tones = {
    ok: "border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
    wait: "border-amber-300 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
    bad: "border-rose-300 bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
    info: "border-sky-300 bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300",
  };
  return <span className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${tones[tone]}`}>{children}</span>;
}

/**
 * Stage of an order as shown to users. Orders that had already shipped on Amazon when they were first
 * copied into WhizUnik are closed history records with no WhizUnik invoice or payment, so they must not
 * read "Closed · paid".
 */
export function orderStage(order: { workflowStatus?: string | null; paid?: boolean }): string | null {
  if (order.workflowStatus === "closed" && !order.paid) return "shipped_before_whizunik";
  return order.workflowStatus ?? null;
}

function stageTone(stage: string | null): "ok" | "wait" | "bad" | "info" {
  if (stage === "shipped_before_whizunik") return "info";
  if (["delivered", "closed"].includes(stage ?? "")) return "ok";
  if (["awaiting_stock", "pick_pack_exception", "delivery_exception", "cancelled", "cancel_reversal_pending",
    "return_review_required", "stock_reconciliation_required"].includes(stage ?? "")) return "bad";
  if (["picked_up", "in_transit", "out_for_delivery", "pickup_scheduled"].includes(stage ?? "")) return "info";
  return "wait";
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{title}</h4>
        {action}
      </div>
      <div className="space-y-2 text-sm">{children}</div>
    </section>
  );
}

const openFile = async (load: () => Promise<{ url: string }>) => {
  try {
    window.open((await load()).url, "_blank", "noopener");
  } catch (err: any) {
    toast.error(err?.message ?? "The document could not be opened");
  }
};

type View = "orders" | "returns" | "finance" | "inventory";
/** Marketplaces whose orders run this flow. Flipkart: one Sales Order per Flipkart shipment, Flipkart's own invoice. */
export type FlowChannel = "Amazon" | "Flipkart";

/** Flipkart order item statuses as Seller Hub names them. */
const FLIPKART_STATUS_LABEL: Record<string, string> = {
  APPROVED: "Approved", PACKING_IN_PROGRESS: "Packing in progress", PACKED: "Label generated", FORM_FAILED: "Form failed",
  READY_TO_DISPATCH: "Ready to dispatch", PICKUP_COMPLETE: "Picked up", SHIPPED: "Shipped", DELIVERED: "Delivered",
  RETURN_REQUESTED: "Return requested", RETURNED: "Returned", CANCELLED: "Cancelled",
};

/** Flipkart statuses before the parcel is handed to Flipkart's courier. */
const FLIPKART_PRE_DISPATCH = ["APPROVED", "PACKING_IN_PROGRESS", "FORM_FAILED", "PACKED", "READY_TO_DISPATCH"];

export function EasyShipTab({ initialOrderId, channel = "Amazon" }: { initialOrderId?: string | null; channel?: FlowChannel }) {
  const [view, setView] = useState<View>("orders");
  const views: { id: View; label: string }[] = [
    { id: "orders", label: "Orders & tracking" }, { id: "returns", label: "Returns" },
    { id: "finance", label: "Invoices, payments & Credit Notes" }, { id: "inventory", label: "Shared inventory" },
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1">
        {views.map((item) => (
          <button key={item.id} type="button" onClick={() => setView(item.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium ${view === item.id ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900" : "border border-slate-200 dark:border-slate-800"}`}>
            {item.label}
          </button>
        ))}
      </div>
      {view === "orders" && <OrdersView initialOrderId={initialOrderId ?? null} channel={channel} />}
      {view === "returns" && <ReturnsView channel={channel} />}
      {view === "finance" && <FinanceView channel={channel} />}
      {view === "inventory" && <InventoryView />}
    </div>
  );
}

// ── Orders, pickup and tracking ──────────────────────────────────────────────

function OrdersView({ initialOrderId, channel }: { initialOrderId: string | null; channel: FlowChannel }) {
  const [openId, setOpenId] = useState<string | null>(initialOrderId);
  useEffect(() => setOpenId(initialOrderId), [initialOrderId]);
  const fk = channel === "Flipkart";
  const orders = useQuery({ queryKey: ["easy-ship-board", channel], queryFn: fk ? api.easyShip.flipkartBoard : api.easyShip.board, refetchInterval: 120_000 });
  const heads = fk ? ["Order", "Stage", "Flipkart status", "Flipkart invoice", "Courier / tracking", "Next step", ""]
    : ["Order", "Stage", "Packing slip", "WhizUnik invoice", "Pickup / tracking", "Next step", ""];
  const [stageFilter, setStageFilter] = useState<string | null>(null);
  const allRows = orders.data?.orders ?? [];
  const rows = stageFilter ? allRows.filter((row) => (orderStage(row) ?? row.status) === stageFilter) : allRows;
  const pg = usePagination(rows, 20);
  const open = allRows.find((row) => row.id === openId) ?? null;
  const summary = orders.data?.overview;
  const stat = (label: string, value: number | undefined, tone = "") => (
    <div className={card}>
      <div className="text-[11px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone}`}>{value ?? "—"}</div>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        {stat("Open orders", summary?.openOrders)}
        {stat("Delayed", summary?.delayed.length, summary?.delayed.length ? "text-rose-600" : "")}
        {stat("Cancellations", summary?.cancellations)}
        {stat("Reversals pending", summary?.cancelReversalsPending)}
        {stat("Delivery exceptions", summary?.deliveryExceptions, summary?.deliveryExceptions ? "text-rose-600" : "")}
        {stat("Delivered, payment pending", summary?.awaitingPayment)}
      </div>
      {summary && summary.byStage.length > 0 && (
        <div className={`${card} flex flex-wrap gap-2`}>
          {summary.byStage.map((entry) => (
            <button key={entry.stage} type="button" aria-pressed={stageFilter === entry.stage} title="Show only orders in this stage"
              className={stageFilter === entry.stage ? "rounded-full ring-2 ring-slate-400" : ""}
              onClick={() => setStageFilter((current) => (current === entry.stage ? null : entry.stage))}>
              <Pill tone={stageTone(entry.stage)}>{stageLabel(entry.stage, channel)}: {entry.count}</Pill>
            </button>
          ))}
          {stageFilter && <button type="button" className="text-xs underline" onClick={() => setStageFilter(null)}>Show all stages</button>}
        </div>
      )}
      {summary && summary.delayed.length > 0 && (
        <div className={card}>
          <h3 className="mb-2 text-sm font-semibold">Delayed orders</h3>
          <ul className="space-y-1 text-sm">
            {summary.delayed.slice(0, 8).map((row) => (
              <li key={row.id}>
                <button type="button" className="text-primary underline" onClick={() => setOpenId(row.id)}>{row.soNumber}</button>{" "}
                {stageLabel(row.workflowStatus, channel)} for {row.stageHours} h · {row.owner ?? "unassigned"}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className={`${card} overflow-x-auto p-0`}>
        <table className="w-full min-w-[900px]">
          <thead className="border-b border-slate-200 dark:border-slate-800">
            <tr>{heads.map((head) => <th key={head} className={th}>{head}</th>)}</tr>
          </thead>
          <tbody>
            {orders.isLoading && <tr><td className={td} colSpan={7}>Loading {channel} orders…</td></tr>}
            {orders.isError && <tr><td className={td} colSpan={7} role="alert">{(orders.error as Error).message}</td></tr>}
            {!orders.isLoading && !orders.isError && rows.length === 0 && (
              <tr><td className={td} colSpan={7}>No {channel} orders are in the workflow yet. Orders appear here after the next sync.</td></tr>
            )}
            {pg.pageRows.map((row) => (
              <tr key={row.id} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className={td}>
                  <div className="whitespace-nowrap font-medium">{row.soNumber}</div>
                  <div className="whitespace-nowrap text-xs text-slate-500">{row.amazonOrderId} · {inr(row.grandTotal)}</div>
                </td>
                <td className={td}>
                  <Pill tone={stageTone(orderStage(row))}>{stageLabel(orderStage(row) ?? row.status, channel)}</Pill>
                  {row.delayed && <div className="mt-1 text-xs text-rose-600">Delayed · {row.stageHours} h in this stage</div>}
                  {row.cancelRequest && <div className="mt-1 text-xs text-rose-600">Buyer requested cancellation</div>}
                </td>
                {fk ? <td className={td}>
                  {row.flipkart ? <><Pill tone={row.flipkart.status === "CANCELLED" ? "bad" : ["DELIVERED"].includes(row.flipkart.status) ? "ok" : "info"}>
                    {FLIPKART_STATUS_LABEL[row.flipkart.status] ?? row.flipkart.status}</Pill>
                    {row.flipkart.dispatchByDate && FLIPKART_PRE_DISPATCH.includes(row.flipkart.status) && orderStage(row) !== "cancelled" && (
                      <div className="mt-1 text-xs text-slate-500">Dispatch by {when(row.flipkart.dispatchByDate)}</div>)}</>
                    : <span className="text-xs text-slate-500">—</span>}
                </td> : <td className={td}>
                  {row.packingSlip
                    ? <Pill tone={row.packingSlip.verification === "verified" ? "ok" : row.packingSlip.verification === "rejected" ? "bad" : "wait"}>{row.packingSlip.verification}</Pill>
                    : <span className="text-xs text-slate-500">Not uploaded</span>}
                </td>}
                <td className={td}>
                  {row.invoice
                    ? <><span className="font-medium">{row.invoice.number}</span>{" "}
                      <Pill tone={row.invoice.status === "finalized" ? "ok" : row.invoice.status === "cancelled" ? "bad" : "wait"}>{row.invoice.status}</Pill></>
                    : <span className="text-xs text-slate-500">{row.invoiceError ? "Blocked" : !fk ? "Not generated" : orderStage(row) === "shipped_before_whizunik" ? "Before WhizUnik" : "Not on Flipkart yet"}</span>}
                </td>
                <td className={td}>
                  {fk ? (row.dispatch ? <div className="text-xs">{row.dispatch.courier} · {row.dispatch.awb}<div className="text-slate-500">{row.dispatch.number}</div></div>
                    : <span className="text-xs text-slate-500">—</span>)
                  : row.easyShip
                    ? <div className="text-xs">{row.easyShip.trackingId ? `Tracking ${row.easyShip.trackingId}` : row.easyShip.scheduling === "manual_required" ? "Schedule in Seller Central" : "Not scheduled"}
                      {row.easyShip.slotStart && <div className="text-slate-500">Slot {when(row.easyShip.slotStart)}</div>}</div>
                    : <span className="text-xs text-slate-500">—</span>}
                </td>
                <td className={`${td} max-w-[240px] text-xs text-slate-600 dark:text-slate-300`}>{row.nextRequiredAction ?? "—"}</td>
                <td className={`${td} text-right`}><button type="button" className={secondary} onClick={() => setOpenId(row.id)}>Open</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <TablePagination pagination={pg} label="orders" className="border-t border-slate-200 px-3 dark:border-slate-800" />
      </div>
      {open && <OrderDialog order={open} channel={channel} flipkartWrites={fk && (orders.data as { flipkartWrites?: boolean } | undefined)?.flipkartWrites === true}
        onClose={() => setOpenId(null)} />}
    </div>
  );
}

function OrderDialog({ order, channel, flipkartWrites = false, onClose }: { order: EasyShipOrder; channel: FlowChannel; flipkartWrites?: boolean; onClose: () => void }) {
  const fk = channel === "Flipkart";
  const qc = useQueryClient();
  const { isAdmin, isSuperAdmin, isOperations, isTreasury } = useAuth();
  const warehouse = isAdmin || isSuperAdmin || isOperations;
  const finance = isAdmin || isSuperAdmin || isTreasury;
  const [slot, setSlot] = useState({ start: "", end: "", trackingId: "", carrier: "" });
  const [pickupTracking, setPickupTracking] = useState("");
  const [reason, setReason] = useState("");
  const [damaged, setDamaged] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const refresh = () => {
    for (const key of ["easy-ship-board", "easy-ship-invoices", "easy-ship-returns", "wh_sales_orders", "goods-sos", "workflow-tasks"]) {
      qc.invalidateQueries({ queryKey: [key] });
    }
  };
  const act = useMutation({
    mutationFn: async (job: { run: () => Promise<unknown>; done: string }) => {
      await job.run();
      return job.done;
    },
    onSuccess: (message) => { toast.success(message); refresh(); },
    onError: (err: Error) => { toast.error(err.message); refresh(); },
  });
  const run = (work: () => Promise<unknown>, done: string) => act.mutate({ run: work, done });
  const ship = order.easyShip;
  const cancelled = order.status === "cancelled";
  const awaitingPickup = ship && !ship.pickupConfirmedAt && ship.status !== "ready_for_pickup" && order.hold === "held";
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{order.soNumber}</DialogTitle>
          <DialogDescription>
            {fk ? `Flipkart order ${order.flipkart?.orderId ?? order.amazonOrderId}` : `Amazon order ${order.amazonOrderId}`} · {stageLabel(orderStage(order) ?? order.status, channel)} · {inr(order.grandTotal)}
            {order.freight ? ` (shipping ${inr(order.freight)})` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {order.nextRequiredAction && <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm dark:bg-slate-800/60"><strong>Next:</strong> {order.nextRequiredAction}</p>}
          {order.dispatchHold && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">Dispatch on hold: {order.dispatchHoldReason}</p>}

          {order.cancelRequest && !cancelled && (
            <Section title="Buyer cancellation request">
              <p>Amazon reports that the buyer asked to cancel{order.cancelRequest.reason ? `: ${order.cancelRequest.reason}` : ""}. Cancel the order in Seller Central, or release the hold to ship it.</p>
              <button type="button" className={secondary} disabled={act.isPending}
                onClick={() => run(() => api.easyShip.releaseCancelRequest(order.id, "Reviewed by Ecommerce"), "Dispatch hold released")}>Release hold and continue</button>
            </Section>
          )}

          {order.discrepancy && (
            <Section title="Pick & pack discrepancy">
              <p>Recorded by {order.discrepancy.recordedBy} on {when(order.discrepancy.recordedAt)}. Resolve it in Warehouse → Marketplace Pick &amp; Pack.</p>
              <ul className="list-disc pl-5">
                {order.discrepancy.lines.map((line) => (
                  <li key={line.lineNo}>Line {line.lineNo} {line.sku}: expected {line.expected}, picked {line.picked}, damaged {line.damaged}{line.note ? ` (${line.note})` : ""}</li>
                ))}
              </ul>
            </Section>
          )}

          {fk && <FlipkartShipmentSection order={order} writes={flipkartWrites} busy={act.isPending} warehouse={warehouse} run={run} />}

          {<Section title="Packing slip (Ecommerce)" action={order.packingSlip && (
            <button type="button" className={secondary} onClick={() => openFile(() => api.easyShip.packingSlipUrl(order.id))}>View</button>)}>
            {order.packingSlip
              ? <p>{order.packingSlip.fileName} · uploaded by {order.packingSlip.uploadedBy} on {when(order.packingSlip.uploadedAt)} · verification{" "}
                <Pill tone={order.packingSlip.verification === "verified" ? "ok" : order.packingSlip.verification === "rejected" ? "bad" : "wait"}>{order.packingSlip.verification}</Pill>
                {order.packingSlip.verifiedBy ? ` by ${order.packingSlip.verifiedBy}` : ""}{order.packingSlip.note ? ` (${order.packingSlip.note})` : ""}</p>
              : <p>{fk ? "Print the packing slip with the Flipkart label and upload it here" : "Download the packing slip from Seller Central and upload it here"} (PDF, PNG or JPEG, up to 10 MB).</p>}
            {!cancelled && order.hold !== "consumed" && order.hold !== "released" && (
              <div className="flex flex-wrap items-center gap-2">
                <input type="file" accept="application/pdf,image/png,image/jpeg" aria-label="Packing slip file" disabled={act.isPending}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) run(() => api.easyShip.uploadPackingSlip(order.id, file), "Packing slip uploaded to private storage");
                  }} />
                {warehouse && order.packingSlip && order.packingSlip.verification !== "verified" && (
                  <button type="button" className={primary} disabled={act.isPending}
                    onClick={() => run(() => api.easyShip.verifyPackingSlip(order.id, "verified"), "Packing slip verified")}>Mark verified</button>)}
                {warehouse && order.packingSlip && order.packingSlip.verification !== "rejected" && (
                  <button type="button" className={secondary} disabled={act.isPending}
                    onClick={() => run(() => api.easyShip.verifyPackingSlip(order.id, "rejected", "Does not match the parcel"), "Packing slip rejected")}>Reject</button>)}
              </div>
            )}
          </Section>}

          {fk ? <Section title="Flipkart invoice (issued by Flipkart)">
            {order.invoice
              ? <p><strong>{order.invoice.number}</strong> on Flipkart India · recorded {when(order.invoice.generatedAt)} ·{" "}
                <Pill tone={order.invoice.status === "finalized" ? "ok" : order.invoice.status === "cancelled" ? "bad" : "wait"}>
                  {order.invoice.status === "generated" ? "awaiting Finance" : order.invoice.status}</Pill></p>
              : <p>{order.invoiceError ?? "Flipkart issues the tax invoice when the Flipkart label is generated. WhizUnik records it on the next Flipkart sync."}</p>}
            <p className="text-xs text-slate-500">The PDF is Flipkart's and prints with the label (Label PDF above, or Flipkart Seller Hub). WhizUnik keeps its number, date, amounts and GST for Finance, Bulk Payments and Tally.</p>
            <div className="flex flex-wrap gap-2">
              {!order.invoice && !cancelled && ["held", "consumed"].includes(order.hold ?? "") && (
                <button type="button" className={secondary} disabled={act.isPending}
                  onClick={() => run(() => api.easyShip.importFlipkartInvoice(order.id), "Flipkart invoice recorded")}>Fetch invoice from Flipkart now</button>)}
              {finance && order.invoice?.status === "generated" && !cancelled && (
                <button type="button" className={primary} disabled={act.isPending}
                  onClick={() => run(() => api.easyShip.finalizeInvoice(order.invoice!.id), "Invoice finalized; ready for Tally")}>Verify &amp; finalize (Finance)</button>)}
            </div>
          </Section> : <Section title="WhizUnik invoice (IN- series)" action={order.invoice && (
            <button type="button" className={secondary} onClick={() => openFile(() => api.easyShip.invoicePdfUrl(order.invoice!.id))}>Invoice PDF</button>)}>
            {order.invoice
              ? <p><strong>{order.invoice.number}</strong> on Amazon India · generated {when(order.invoice.generatedAt)} ·{" "}
                <Pill tone={order.invoice.status === "finalized" ? "ok" : order.invoice.status === "cancelled" ? "bad" : "wait"}>
                  {order.invoice.status === "generated" ? "awaiting Finance" : order.invoice.status}</Pill></p>
              : <p>{order.invoiceError ?? "Generated automatically once the order is picked and packed."}</p>}
            <div className="flex flex-wrap gap-2">
              {!order.invoice && !cancelled && ["packed"].includes(order.workflowStatus ?? "") && (
                <button type="button" className={primary} disabled={act.isPending}
                  onClick={() => run(() => api.easyShip.generateInvoice(order.id), "Invoice generated")}>Generate invoice</button>)}
              {finance && order.invoice?.status === "generated" && !cancelled && (
                <button type="button" className={primary} disabled={act.isPending}
                  onClick={() => run(() => api.easyShip.finalizeInvoice(order.invoice!.id), "Invoice finalized; ready for Tally")}>Verify &amp; finalize (Finance)</button>)}
            </div>
          </Section>}

          {!fk && <Section title="Easy Ship pickup (Dispatch)">
            {!ship && <p>The Easy Ship dispatch task is created once the order is packed, its packing slip is uploaded and its invoice is generated.</p>}
            {ship && (
              <>
                <p>{EASY_SHIP_STAGE_LABEL[ship.status] ?? ship.status}
                  {ship.scheduling === "api" && " · scheduled through the Amazon API"}
                  {ship.scheduling === "manual" && ` · scheduled in Seller Central by ${ship.scheduledBy}`}
                  {ship.scheduling === "manual_required" && " · API scheduling unavailable: schedule in Seller Central"}
                  {ship.trackingId && ` · ${ship.carrier ?? "Amazon Easy Ship"} ${ship.trackingId}`}
                  {ship.slotStart && ` · slot ${when(ship.slotStart)}${ship.slotEnd ? ` to ${when(ship.slotEnd)}` : ""}`}</p>
                {ship.apiError && <p className="text-xs text-slate-500">Amazon API: {ship.apiError}</p>}
                {ship.pickupConfirmedAt && <p>Pickup confirmed by {ship.pickupConfirmedBy} on {when(ship.pickupConfirmedAt)} · {order.dispatch?.number}</p>}
                {!ship.pickupConfirmedAt && !cancelled && (
                  <div className="grid gap-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50 sm:grid-cols-2">
                    <label className="text-xs">Pickup slot start
                      <input type="datetime-local" className={field} value={slot.start} onChange={(event) => setSlot({ ...slot, start: event.target.value })} /></label>
                    <label className="text-xs">Pickup slot end
                      <input type="datetime-local" className={field} value={slot.end} onChange={(event) => setSlot({ ...slot, end: event.target.value })} /></label>
                    <label className="text-xs">Tracking ID (AWB)
                      <input className={field} maxLength={100} value={slot.trackingId} onChange={(event) => setSlot({ ...slot, trackingId: event.target.value })} /></label>
                    <label className="text-xs">Carrier
                      <input className={field} maxLength={100} placeholder="Amazon Easy Ship" value={slot.carrier} onChange={(event) => setSlot({ ...slot, carrier: event.target.value })} /></label>
                    <div className="flex flex-wrap gap-2 sm:col-span-2">
                      <button type="button" className={primary} disabled={act.isPending || !slot.start || !slot.trackingId.trim()}
                        onClick={() => run(() => api.easyShip.recordManualPickup(order.id, { slotStart: new Date(slot.start).toISOString(),
                          slotEnd: slot.end ? new Date(slot.end).toISOString() : null, trackingId: slot.trackingId.trim(), carrier: slot.carrier.trim() || undefined }),
                          "Pickup recorded")}>Record Seller Central pickup</button>
                      {warehouse && ship.status === "ready_for_pickup" && (
                        <button type="button" className={secondary} disabled={act.isPending}
                          onClick={() => run(() => api.easyShip.schedulePickup(order.id), "Scheduling attempted through the Amazon API")}>Try API scheduling</button>)}
                    </div>
                  </div>
                )}
                {awaitingPickup && warehouse && !cancelled && (
                  <div className="flex flex-wrap items-end gap-2">
                    {!ship.trackingId && (
                      <label className="text-xs">Tracking ID (AWB)
                        <input className={field} maxLength={100} value={pickupTracking} onChange={(event) => setPickupTracking(event.target.value)} /></label>)}
                    <button type="button" className={primary} disabled={act.isPending || (!ship.trackingId && !pickupTracking.trim())}
                      onClick={() => run(() => api.easyShip.confirmPickup(order.id, pickupTracking.trim() || undefined), "Pickup confirmed; stock deducted")}>
                      Confirm pickup &amp; deduct stock</button>
                  </div>
                )}
                {ship.events.length > 0 && (
                  <ol className="space-y-1 border-l-2 border-slate-200 pl-3 text-xs dark:border-slate-700">
                    {ship.events.map((event, index) => (
                      <li key={`${event.at}-${index}`}><strong>{EASY_SHIP_STAGE_LABEL[event.status] ?? event.status}</strong> · {when(event.at)} · {event.source.replace(/_/g, " ")}
                        {event.detail ? ` · ${event.detail}` : ""}</li>
                    ))}
                  </ol>
                )}
              </>
            )}
          </Section>}

          {order.cancellation && (
            <Section title="Cancellation">
              <p>Cancelled on {when(order.cancellation.cancelledAt)} · stage: {order.cancellation.stage.replace(/_/g, " ")} · recorded by {order.cancellation.recordedBy}</p>
              <p>Reason: {order.cancellation.reason}</p>
              {order.cancellation.reversal === "verified" && <p>Warehouse reversal verified by {order.cancellation.reversalBy} on {when(order.cancellation.reversalAt)}.</p>}
              <div className="flex flex-wrap items-end gap-2">
                <label className="grow text-xs">Cancellation reason
                  <input className={field} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
                <button type="button" className={secondary} disabled={act.isPending || !reason.trim()}
                  onClick={() => run(() => api.easyShip.cancellationReason(order.id, reason.trim()), "Cancellation reason recorded")}>Record reason</button>
              </div>
              {order.cancellation.reversal === "pending" && warehouse && (
                <div className="space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50">
                  <p className="font-medium">Warehouse reversal: verify the picked goods and return them to available stock.</p>
                  {order.lines.map((line) => (
                    <label key={line.lineNo} className="flex items-center gap-2 text-xs">
                      <span className="grow">{line.lineNo}. {line.name} ({line.sku}) × {line.quantity}</span> Damaged
                      <input type="number" min={0} max={line.quantity} step={1} className="w-20 rounded border border-slate-300 bg-transparent p-1 dark:border-slate-700"
                        value={damaged[line.lineNo] ?? "0"} onChange={(event) => setDamaged({ ...damaged, [line.lineNo]: event.target.value })} />
                    </label>
                  ))}
                  <input className={field} placeholder="Note (optional)" maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} />
                  <button type="button" className={primary} disabled={act.isPending}
                    onClick={() => run(() => api.easyShip.cancellationReversal(order.id, {
                      lines: order.lines.map((line) => ({ lineNo: line.lineNo, damagedQty: Number(damaged[line.lineNo] ?? 0) || 0 })), note: note.trim() || undefined }),
                      "Goods verified; reservation released")}>Goods verified · release reservation</button>
                </div>
              )}
            </Section>
          )}

          <Section title={fk ? "Flipkart payment (Net 30)" : "Amazon payment (Net 30)"}>
            {!order.invoice || order.invoice.status === "cancelled" ? <p>No payable invoice for this order.</p> : (
              <>
                <p>Invoice {order.invoice.number}{order.invoice.dueDate ? ` · due ${order.invoice.dueDate}` : ""} ·{" "}
                  <PaymentPill status={order.payment?.status ?? "unpaid"} /> · received {inr(order.payment?.received)} · outstanding{" "}
                  {inr(order.payment?.outstanding ?? order.grandTotal)}</p>
                <p className="text-xs text-slate-500">{fk
                  ? "Finance checks Flipkart's settlement on Seller Hub and, once the payment reaches the bank, records it in Bulk Payments under Flipkart India against this and other outstanding invoices. A delivered order closes when its invoice is paid."
                  : "Finance checks the settlement in Seller Central and, once Amazon's payment reaches the bank, records it in Bulk Payments under Amazon India against this and other outstanding invoices. A delivered order closes when its invoice is paid."}</p>
                {order.invoice.status !== "finalized"
                  ? <p className="text-xs text-amber-700">The invoice must be finalized by Finance before a payment can be recorded against it.</p>
                  : order.payment?.status !== "paid" && <BulkPaymentLink channel={channel} />}
              </>
            )}
          </Section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Flipkart: the shipment as Flipkart reports it, with the label and Ready to Dispatch buttons when Flipkart writes are on. */
const FLIPKART_LABELLED = ["PACKED", "READY_TO_DISPATCH", "SHIPPED", "PICKUP_COMPLETE", "DELIVERED", "RETURN_REQUESTED", "RETURNED"];
/** Flipkart statuses at which Dispatch can confirm the handover (like the Easy Ship pickup confirmation). */
const FLIPKART_HANDOVER = ["READY_TO_DISPATCH", "SHIPPED", "PICKUP_COMPLETE", "DELIVERED", "RETURN_REQUESTED", "RETURNED"];

function FlipkartShipmentSection({ order, writes, busy, warehouse, run }: { order: EasyShipOrder; writes: boolean; busy: boolean; warehouse: boolean;
  run: (work: () => Promise<unknown>, done: string) => void }) {
  const fk = order.flipkart;
  const [tracking, setTracking] = useState("");
  const packed = order.hold === "held" && order.status !== "cancelled" && ["packed", "ready_for_pickup"].includes(order.workflowStatus ?? "");
  const status = String(fk?.status ?? "").toUpperCase();
  const slipReady = order.packingSlip && order.packingSlip.verification !== "rejected";
  const invoiced = Boolean(order.invoice);
  const canHandOver = packed && FLIPKART_HANDOVER.includes(status);
  const courierLeft = packed && FLIPKART_HANDOVER.includes(status) && status !== "READY_TO_DISPATCH";
  return (
    <Section title="Flipkart label, Ready to Dispatch & handover (Dispatch)" action={fk && FLIPKART_LABELLED.includes(status) && (
      <button type="button" className={secondary} disabled={busy} onClick={() => run(() => api.easyShip.downloadFlipkartLabel(order.id), "Flipkart label downloaded")}>Label PDF</button>)}>
      {!fk ? <p>Not linked to a Flipkart shipment yet. Run a Flipkart sync.</p> : <>
        <p>Flipkart status <Pill tone={status === "CANCELLED" ? "bad" : status === "DELIVERED" ? "ok" : "info"}>{FLIPKART_STATUS_LABEL[fk.status] ?? fk.status}</Pill>
          {" "}· shipment {fk.shipmentId}{fk.dispatchByDate ? ` · dispatch by ${when(fk.dispatchByDate)}` : ""}
          {fk.trackingId ? ` · ${fk.courier ?? "courier"} ${fk.trackingId}` : ""}</p>
        {fk.label && <p className="text-xs">Label requested by {fk.label.requestedBy} on {when(fk.label.requestedAt)}
          {fk.label.error ? <span className="text-rose-600"> · Flipkart refused: {fk.label.error}</span> : ""}</p>}
        {fk.readyToDispatch && <p className="text-xs">Ready to Dispatch marked by {fk.readyToDispatch.requestedBy} on {when(fk.readyToDispatch.requestedAt)}
          {fk.readyToDispatch.error ? <span className="text-rose-600"> · Flipkart refused: {fk.readyToDispatch.error}</span> : ""}</p>}
        {order.dispatch
          ? <p>{order.dispatch.number} · {order.dispatch.courier} · tracking {order.dispatch.awb}. Stock was deducted when the handover to Flipkart's courier was confirmed.</p>
          : <>
            <p className="text-xs text-slate-500">After pick &amp; pack: 1) generate the Flipkart label (Flipkart issues its invoice with it){writes ? "" : " on Seller Hub"},
              2) print the label and packing slip and upload the slip, 3) mark Ready to Dispatch{writes ? "" : " on Seller Hub"}, 4) hand the parcel to Flipkart's courier
              and confirm the handover here: like the Amazon Easy Ship pickup, this issues the dispatch note and deducts stock.</p>
            {courierLeft && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
              Flipkart reports the parcel has left the warehouse: confirm the handover to deduct stock.</p>}
            {warehouse && packed && (
              <div className="flex flex-wrap items-center gap-2">
                {writes && status === "APPROVED" && <button type="button" className={primary} disabled={busy}
                  onClick={() => run(() => api.easyShip.generateFlipkartLabel(order.id), "Flipkart label requested: Flipkart is generating the label and invoice")}>Generate Flipkart label</button>}
                {status === "PACKING_IN_PROGRESS" && <span className="text-xs text-slate-500">Flipkart is generating the label; it shows here after the next Flipkart sync.</span>}
                {writes && status === "PACKED" && <button type="button" className={primary} disabled={busy || !slipReady}
                  title={slipReady ? undefined : "Upload the packing slip first"}
                  onClick={() => run(() => api.easyShip.flipkartReadyToDispatch(order.id), "Marked Ready to Dispatch on Flipkart")}>Mark Ready to Dispatch</button>}
                {canHandOver && <>
                  {!fk.trackingId && <input className="rounded border border-slate-300 px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900" placeholder="Tracking ID (AWB) on the label"
                    aria-label="Flipkart tracking ID" value={tracking} onChange={(event) => setTracking(event.target.value)} />}
                  <button type="button" className={primary} disabled={busy || !slipReady || !invoiced}
                    title={!invoiced ? "Flipkart's invoice is not recorded yet" : !slipReady ? "Upload the packing slip first" : undefined}
                    onClick={() => run(() => api.easyShip.confirmFlipkartHandover(order.id, tracking), "Handover confirmed: dispatch note issued and stock deducted")}>Confirm handover to Flipkart's courier</button>
                </>}
                {(status === "PACKED" || canHandOver) && !slipReady && <span className="text-xs text-slate-500">Upload the packing slip first.</span>}
                {canHandOver && !invoiced && <span className="text-xs text-slate-500">Fetch Flipkart's invoice first.</span>}
              </div>
            )}
          </>}
      </>}
    </Section>
  );
}

// ── Returns ──────────────────────────────────────────────────────────────────

function ReturnsView({ channel }: { channel: FlowChannel }) {
  const qc = useQueryClient();
  const { isAdmin, isSuperAdmin, isOperations } = useAuth();
  const warehouse = isAdmin || isSuperAdmin || isOperations;
  const [inspecting, setInspecting] = useState<ReturnRequest | null>(null);
  const returns = useQuery({ queryKey: ["easy-ship-returns"], queryFn: api.easyShip.returns, refetchInterval: 60_000 });
  const refresh = () => {
    for (const key of ["easy-ship-returns", "easy-ship-credit-notes", "easy-ship-inventory", "workflow-tasks"]) qc.invalidateQueries({ queryKey: [key] });
  };
  const act = useMutation({
    mutationFn: async (job: { run: () => Promise<unknown>; done: string }) => { await job.run(); return job.done; },
    onSuccess: (message) => { toast.success(message); refresh(); },
    onError: (err: Error) => { toast.error(err.message); refresh(); },
  });
  const sync = useMutation({
    mutationFn: api.easyShip.syncReturns,
    onSuccess: (result) => {
      toast[result.enabled ? "success" : "info"](result.enabled
        ? `Amazon returns: ${result.created} new, ${result.refreshed} updated, ${result.skipped} skipped`
        : "Return sync from Amazon is switched off on the server (AMAZON_ENABLE_RETURN_SYNC)");
      refresh();
    },
    onError: (err: Error) => toast.error(err.message),
  });
  const rows = (returns.data ?? []).filter((ret) => (ret.channel ?? "Amazon") === channel);
  const pg = usePagination(rows, 20);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-slate-600 dark:text-slate-300">Return Requests detected from {channel}{channel === "Flipkart" ? " (customer returns and parcels coming back undelivered, read on every Flipkart sync)" : ""}.
          Stock and the Credit Note follow only after warehouse receipt and inspection.</p>
        {channel === "Amazon" && <button type="button" className={secondary} disabled={sync.isPending} onClick={() => sync.mutate()}>{sync.isPending ? "Syncing…" : "Sync returns from Amazon"}</button>}
      </div>
      <div className={`${card} overflow-x-auto p-0`}>
        <table className="w-full min-w-[900px]">
          <thead className="border-b border-slate-200 dark:border-slate-800">
            <tr>{["Return", "Order / invoice", "Units", "Status", "Credit Note", ""].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
          </thead>
          <tbody>
            {returns.isLoading && <tr><td className={td} colSpan={6}>Loading returns…</td></tr>}
            {returns.isError && <tr><td className={td} colSpan={6} role="alert">{(returns.error as Error).message}</td></tr>}
            {!returns.isLoading && !returns.isError && rows.length === 0 && <tr><td className={td} colSpan={6}>No Return Requests yet.</td></tr>}
            {pg.pageRows.map((ret) => {
              const units = ret.lines.reduce((sum, line) => sum + line.quantity, 0);
              const receivable = ["WAREHOUSE_TASK_CREATED", "RETURN_IN_TRANSIT"].includes(ret.status);
              return (
                <tr key={ret.id} className="border-b border-slate-100 dark:border-slate-800/60">
                  <td className={td}><div className="font-medium">{ret.returnNumber}</div>
                    <div className="text-xs text-slate-500">{ret.source.replace(/_/g, " ")}{ret.amazonReturnId ? ` · ${channel === "Flipkart" ? "Return ID" : "RMA"} ${ret.amazonReturnId}` : ""}</div>
                    {ret.reason && <div className="text-xs text-slate-500">{ret.reason}</div>}</td>
                  <td className={td}>{ret.soNumber}<div className="text-xs text-slate-500">{ret.amazonOrderId} · {ret.invoiceNumber ?? "no invoice"}</div></td>
                  <td className={td}>{units}
                    {ret.inspectedAt && <div className="text-xs text-slate-500">{ret.lines.reduce((s, l) => s + l.acceptedQty, 0)} accepted · {ret.lines.reduce((s, l) => s + l.damagedQty, 0)} damaged ·{" "}
                      {ret.lines.reduce((s, l) => s + l.rejectedQty, 0)} rejected</div>}</td>
                  <td className={td}><Pill tone={ret.status === "COMPLETED" ? "ok" : ret.status === "REJECTED" ? "bad" : "wait"}>{RETURN_STATUS_LABEL[ret.status] ?? ret.status}</Pill>
                    {ret.trackingId && <div className="mt-1 text-xs text-slate-500">{ret.carrier ?? "Carrier"} {ret.trackingId}</div>}</td>
                  <td className={td}>{ret.creditNoteNumber ? <>{ret.creditNoteNumber}<div className="text-xs text-slate-500">{inr(ret.creditNoteAmount)}</div></>
                    : <span className="text-xs text-slate-500">{ret.creditNoteSkipped ?? "After inspection"}</span>}</td>
                  <td className={`${td} space-x-2 whitespace-nowrap text-right`}>
                    {warehouse && ret.status === "WAREHOUSE_TASK_CREATED" && (
                      <button type="button" className={secondary} disabled={act.isPending}
                        onClick={() => act.mutate({ run: () => api.easyShip.returnInTransit(ret.id, {}), done: "Return marked in transit" })}>In transit</button>)}
                    {warehouse && receivable && (
                      <button type="button" className={primary} disabled={act.isPending}
                        onClick={() => act.mutate({ run: () => api.easyShip.receiveReturn(ret.id), done: "Return received; inspection pending" })}>Confirm received</button>)}
                    {warehouse && ret.status === "INSPECTION_PENDING" && <button type="button" className={primary} onClick={() => setInspecting(ret)}>Inspect</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <TablePagination pagination={pg} label="return requests" className="border-t border-slate-200 px-3 dark:border-slate-800" />
      </div>
      {inspecting &&<InspectDialog request={inspecting} onClose={() => setInspecting(null)} onDone={() => { setInspecting(null); refresh(); }} />}
    </div>
  );
}

function InspectDialog({ request, onClose, onDone }: { request: ReturnRequest; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState(() => request.lines.map((line) => ({ lineNo: line.lineNo, accepted: String(line.quantity), damaged: "0", rejected: "0", condition: "" })));
  const save = useMutation({
    mutationFn: () => api.easyShip.inspectReturn(request.id, { lines: rows.map((row) => ({ lineNo: row.lineNo, acceptedQty: Number(row.accepted) || 0,
      damagedQty: Number(row.damaged) || 0, rejectedQty: Number(row.rejected) || 0, condition: row.condition.trim() || undefined })) }),
    onSuccess: (result) => {
      toast.success(result.creditNoteNumber ? `Inspection saved. Credit Note ${result.creditNoteNumber} generated.` : "Inspection saved.");
      onDone();
    },
    onError: (err: Error) => toast.error(err.message),
  });
  const balanced = request.lines.every((line, index) =>
    (Number(rows[index].accepted) || 0) + (Number(rows[index].damaged) || 0) + (Number(rows[index].rejected) || 0) === line.quantity);
  const update = (index: number, key: "accepted" | "damaged" | "rejected" | "condition", value: string) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Inspect {request.returnNumber}</DialogTitle>
          <DialogDescription>Accepted units return to {request.locationName}. Damaged units go to quarantine. Rejected units credit no stock and no Credit Note.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {request.lines.map((line, index) => (
            <div key={line.lineNo} className="grid grid-cols-2 items-end gap-2 rounded-lg border border-slate-200 p-2 text-xs dark:border-slate-800 sm:grid-cols-5">
              <div className="col-span-2 sm:col-span-1"><strong>{line.sku ?? line.marketplaceSku}</strong><div>{line.name} · returned {line.quantity}</div></div>
              {(["accepted", "damaged", "rejected"] as const).map((key) => (
                <label key={key} className="capitalize">{key}
                  <input type="number" min={0} max={line.quantity} step={1} className={field} value={rows[index][key]} onChange={(event) => update(index, key, event.target.value)} /></label>
              ))}
              <label>Condition
                <input className={field} maxLength={100} value={rows[index].condition} onChange={(event) => update(index, "condition", event.target.value)} /></label>
            </div>
          ))}
          {!balanced && <p className="text-xs text-rose-600">Accepted + damaged + rejected must equal the returned quantity of each line.</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={secondary} onClick={onClose}>Cancel</button>
            <button type="button" className={primary} disabled={!balanced || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save inspection"}</button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Finance: invoices, Amazon India receivables, Credit Notes ───────────────

function PaymentPill({ status }: { status: "unpaid" | "partially_paid" | "paid" }) {
  return <Pill tone={status === "paid" ? "ok" : status === "partially_paid" ? "info" : "wait"}>{status === "partially_paid" ? "partially paid" : status}</Pill>;
}

const PARTY: Record<FlowChannel, string> = { Amazon: "Amazon India", Flipkart: "Flipkart India" };

/** Opens Bulk Payments with the marketplace's party (Amazon India, Flipkart India) selected. */
function BulkPaymentLink({ debtorId, channel = "Amazon" }: { debtorId?: string | null; channel?: FlowChannel }) {
  const party = useQuery({ queryKey: ["marketplace-party", channel], enabled: !debtorId, queryFn: async () => {
    const debtors = (await api.debtors.list()) ?? [];
    return debtors.find((d: any) => String(d.name ?? "").trim().toLowerCase() === PARTY[channel].toLowerCase())?.id ?? null;
  } });
  const id = debtorId ?? party.data;
  return <a className={primary} href={`/app/bulk-payments${id ? `?debtorId=${encodeURIComponent(id)}` : ""}`}>Record {channel} payment in Bulk Payments</a>;
}

function FinanceView({ channel }: { channel: FlowChannel }) {
  const fk = channel === "Flipkart";
  const qc = useQueryClient();
  const { isAdmin, isSuperAdmin, isTreasury, isChecker, user } = useAuth();
  const finance = isAdmin || isSuperAdmin || isTreasury;
  const invoices = useQuery({ queryKey: ["easy-ship-invoices"], queryFn: api.easyShip.invoices });
  const notes = useQuery({ queryKey: ["easy-ship-credit-notes"], queryFn: api.easyShip.creditNotes });
  const refresh = () => {
    for (const key of ["easy-ship-invoices", "easy-ship-credit-notes", "easy-ship-board", "easy-ship-returns", "workflow-tasks"]) {
      qc.invalidateQueries({ queryKey: [key] });
    }
  };
  const act = useMutation({
    mutationFn: async (job: { run: () => Promise<unknown>; done: string }) => { await job.run(); return job.done; },
    onSuccess: (message) => { toast.success(message); refresh(); },
    onError: (err: Error) => { toast.error(err.message); refresh(); },
  });
  const rows = (invoices.data ?? []).filter((inv) => (inv.channel ?? "Amazon") === channel);
  const creditNotes = (notes.data ?? []).filter((note: any) => (note.marketplaceLinks?.channel ?? "Amazon") === channel);
  const today = new Date().toISOString().slice(0, 10);
  const receivable = rows.filter((inv) => inv.verification === "finalized" && inv.paymentStatus !== "paid");
  const outstanding = receivable.reduce((sum, inv) => sum + inv.outstanding, 0);
  const overdue = receivable.filter((inv) => inv.dueDate < today);
  const awaitingFinance = rows.filter((inv) => inv.verification === "pending");
  const debtorId = rows[0]?.debtorId ?? null;
  const invoicePg = usePagination(rows, 20);
  const notePg = usePagination(creditNotes, 20);
  const stat = (label: string, value: string, tone = "") => (
    <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
      <div className="text-[11px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-xl font-semibold ${tone}`}>{value}</div>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">{fk ? "Flipkart India receivables (Net 30 Days)" : "Amazon India receivables (Net 30 Days)"}</h3>
            <p className="text-xs text-slate-500">{fk
              ? "Every Flipkart invoice is due 30 days from its invoice date and stays outstanding until its payment is recorded. Finance checks Flipkart's settlement on Seller Hub and, once the amount reaches the bank, records one bulk payment under Flipkart India and selects the invoices it pays."
              : "Every IN- invoice is due 30 days from its invoice date and stays outstanding until its payment is recorded. Finance checks the settlement in Seller Central and, once the amount reaches the bank, records one bulk payment under Amazon India and selects the invoices it pays."}</p>
          </div>
          {finance && <BulkPaymentLink debtorId={debtorId} channel={channel} />}
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {stat("Outstanding", inr(outstanding))}
          {stat("Open invoices", String(receivable.length))}
          {stat("Overdue (past 30 days)", String(overdue.length), overdue.length ? "text-rose-600" : "")}
          {stat("Awaiting Finance finalization", String(awaitingFinance.length), awaitingFinance.length ? "text-amber-600" : "")}
        </div>
      </div>

      <div className={`${card} overflow-x-auto p-0`}>
        <h3 className="px-4 pt-4 text-sm font-semibold">{fk ? "Flipkart invoices (issued by Flipkart, recorded in WhizUnik)" : "WhizUnik invoices for Amazon orders (IN- series)"}</h3>
        <p className="px-4 pb-2 text-xs text-slate-500">{fk
          ? "Flipkart issues the tax invoice of each shipment; WhizUnik records its number, date, amounts and GST on Flipkart India. Finance verifies and finalizes; only finalized invoices are offered to Tally and can receive a payment. The PDF is on Flipkart Seller Hub."
          : "Generated by WhizUnik on Amazon India. Finance verifies and finalizes; only finalized invoices are offered to Tally and can receive a payment. Invoices issued by Amazon are listed separately in the Invoices tab."}</p>
        <table className="w-full min-w-[1100px]">
          <thead className="border-y border-slate-200 dark:border-slate-800">
            <tr>{["Invoice", `${channel} order / SO`, "Taxable", "GST", "Total", "Due", "Payment", "Finance", "Tally", ""].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
          </thead>
          <tbody>
            {invoices.isLoading && <tr><td className={td} colSpan={10}>Loading invoices…</td></tr>}
            {!invoices.isLoading && rows.length === 0 && <tr><td className={td} colSpan={10}>{fk
              ? "No Flipkart invoices recorded yet. They appear after the warehouse reserves an order and Flipkart generates its label."
              : "No WhizUnik invoices yet. The first one will be IN-1."}</td></tr>}
            {invoicePg.pageRows.map((inv) => (
              <tr key={inv.id} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className={td}><div className="font-medium">{inv.invoiceNumber}</div><div className="text-xs text-slate-500">{inv.issueDate} · {inv.party}</div></td>
                <td className={td}>{inv.amazonOrderId}<div className="text-xs text-slate-500">{inv.soNumber}</div></td>
                <td className={td}>{inr(inv.taxableValue)}</td>
                <td className={td}>{inr(inv.gstTotal)}</td>
                <td className={td}>{inr(inv.grandTotal)}</td>
                <td className={td}><div className={inv.paymentStatus !== "paid" && inv.verification !== "cancelled" && inv.dueDate < today ? "font-medium text-rose-600" : ""}>{inv.dueDate}</div>
                  <div className="text-xs text-slate-500">{inv.paymentTerms ?? "Net 30 Days"}</div></td>
                <td className={td}>{inv.verification === "cancelled" ? <span className="text-xs text-slate-500">—</span> : <>
                  <PaymentPill status={inv.paymentStatus} />
                  <div className="mt-1 text-xs text-slate-500">received {inr(inv.amountReceived)} · due {inr(inv.outstanding)}</div>
                  {inv.paymentRefs.map((ref) => (
                    <div key={`${ref.paymentId}-${ref.date}`} className="text-xs text-slate-500">{ref.date} · {inr(ref.amount)}{ref.reference ? ` · ${ref.reference}` : ""}</div>
                  ))}</>}</td>
                <td className={td}><Pill tone={inv.verification === "finalized" ? "ok" : inv.verification === "cancelled" ? "bad" : "wait"}>{inv.verification === "pending" ? "awaiting verification" : inv.verification}</Pill>
                  {inv.finalizedBy && <div className="mt-1 text-xs text-slate-500">{inv.finalizedBy}</div>}</td>
                <td className={td}>{inv.tally.replace(/_/g, " ")}</td>
                <td className={`${td} space-x-2 whitespace-nowrap text-right`}>
                  {!fk && <button type="button" className={secondary} onClick={() => openFile(() => api.easyShip.invoicePdfUrl(inv.id))}>PDF</button>}
                  {finance && inv.verification === "pending" && (
                    <button type="button" className={primary} disabled={act.isPending}
                      onClick={() => act.mutate({ run: () => api.easyShip.finalizeInvoice(inv.id), done: `${inv.invoiceNumber} finalized; ready for Tally` })}>Verify &amp; finalize</button>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <TablePagination pagination={invoicePg} label="invoices" className="border-t border-slate-200 px-3 dark:border-slate-800" />
      </div>

      <div className={`${card} overflow-x-auto p-0`}>
        <h3 className="px-4 pt-4 text-sm font-semibold">Credit Notes (returns and cancellations)</h3>
        <p className="px-4 pb-2 text-xs text-slate-500">Raised automatically against the original invoice after warehouse inspection, or when a finalized invoice is cancelled. Reviewed notes are offered to Tally and can be applied in Bulk Payments.</p>
        <table className="w-full min-w-[800px]">
          <thead className="border-y border-slate-200 dark:border-slate-800">
            <tr>{["Credit Note", "Against", "Reason", "Amount", "Status", ""].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
          </thead>
          <tbody>
            {!notes.isLoading && creditNotes.length === 0 && <tr><td className={td} colSpan={6}>No Credit Notes yet.</td></tr>}
            {notePg.pageRows.map((note: any) => (
              <tr key={note.id} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className={td}><div className="font-medium">{note.noteNumber}</div><div className="text-xs text-slate-500">{note.noteDate}</div></td>
                <td className={td}>{note.marketplaceLinks?.invoiceNumber}<div className="text-xs text-slate-500">{note.marketplaceLinks?.salesOrderNumber} · {note.marketplaceLinks?.amazonOrderId}</div></td>
                <td className={`${td} max-w-[280px] text-xs`}>{note.reason}</td>
                <td className={td}>{inr(note.amount)}</td>
                <td className={td}><Pill tone={["approved", "applied"].includes(note.status) ? "ok" : "wait"}>
                  {note.status === "applied" ? "applied in a payment" : note.status === "approved" ? "reviewed" : "awaiting review"}</Pill></td>
                <td className={`${td} text-right`}>{(isAdmin || isSuperAdmin || isChecker) && note.status === "pending" && ![user?.id, user?.email].includes(note.createdBy) && (
                  <button type="button" className={primary} disabled={act.isPending}
                    onClick={() => act.mutate({ run: () => api.easyShip.reviewCreditNote(note.id), done: `${note.noteNumber} reviewed` })}>Mark reviewed</button>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <TablePagination pagination={notePg} label="credit notes" className="border-t border-slate-200 px-3 dark:border-slate-800" />
      </div>
    </div>
  );
}

// ── Shared inventory ─────────────────────────────────────────────────────────

function InventoryView() {
  const inventory = useQuery({ queryKey: ["easy-ship-inventory"], queryFn: api.easyShip.inventory });
  const data = inventory.data;
  const productPg = usePagination(data?.products, 20);
  const queuePg = usePagination(data?.channelQueue, 20);
  return (
    <div className="space-y-4">
      <div className={`${card} overflow-x-auto p-0`}>
        <h3 className="px-4 pt-4 text-sm font-semibold">Stock by status</h3>
        <p className="px-4 pb-2 text-xs text-slate-500">One reservation engine for every sales channel. Reserved stock is held for approved orders; damaged stock sits in quarantine and is never sellable; returned stock was credited only after warehouse inspection.</p>
        <table className="w-full min-w-[640px]">
          <thead className="border-y border-slate-200 dark:border-slate-800">
            <tr>{["Product", "Available", "Reserved", "Damaged (quarantine)", "Returned (accepted)"].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
          </thead>
          <tbody>
            {inventory.isLoading && <tr><td className={td} colSpan={5}>Loading stock…</td></tr>}
            {inventory.isError && <tr><td className={td} colSpan={5} role="alert">{(inventory.error as Error).message}</td></tr>}
            {data && data.products.length === 0 && <tr><td className={td} colSpan={5}>No stock recorded yet.</td></tr>}
            {productPg.pageRows.map((row) => (
              <tr key={row.productId} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className={td}><div className="font-medium">{row.sku ?? "—"}</div><div className="text-xs text-slate-500">{row.name}</div></td>
                <td className={td}>{row.available}</td>
                <td className={td}>{row.reserved}</td>
                <td className={td}>{row.damaged}</td>
                <td className={td}>{row.returned}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <TablePagination pagination={productPg} label="products" className="border-t border-slate-200 px-3 dark:border-slate-800" />
      </div>
      <div className={`${card} overflow-x-auto p-0`}>
        <h3 className="px-4 pt-4 text-sm font-semibold">Inventory updates queued for other sales channels</h3>
        <p className="px-4 pb-2 text-xs text-slate-500">Every change names the order or return that caused it. Updates are queued here; sending a quantity to a channel is done by that channel's own integration.</p>
        <table className="w-full min-w-[640px]">
          <thead className="border-y border-slate-200 dark:border-slate-800">
            <tr>{["When", "Event", "SKU", "Available change", "Source", "For channels"].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
          </thead>
          <tbody>
            {data && data.channelQueue.length === 0 && <tr><td className={td} colSpan={6}>Nothing queued.</td></tr>}
            {queuePg.pageRows.map((row, index) => (
              <tr key={`${row.createdAt}-${queuePg.start + index}`} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className={td}>{when(row.createdAt)}</td>
                <td className={`${td} capitalize`}>{row.event}</td>
                <td className={td}>{row.sku ?? "—"} × {row.quantity}</td>
                <td className={td}>{row.availableDelta > 0 ? `+${row.availableDelta}` : row.availableDelta}</td>
                <td className={td}>{row.sourceNumber ?? "—"}</td>
                <td className={`${td} text-xs`}>{row.targetChannels.join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <TablePagination pagination={queuePg} label="channel updates" className="border-t border-slate-200 px-3 dark:border-slate-800" />
      </div>
    </div>
  );
}

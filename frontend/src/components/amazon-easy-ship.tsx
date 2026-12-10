/**
 * Amazon dashboard → Easy Ship tab (plan v1.3).
 *
 * Orders     pipeline of every Amazon order with its packing slip, WhizUnik invoice, pickup and
 *            tracking, plus the management view (progress, delays, cancellations, exceptions)
 * Returns    Return Requests: track, receive, inspect; Credit Note after inspection
 * Finance    WhizUnik invoices (IN- series), Credit Notes and settlement tracking
 * Inventory  available / reserved / damaged / returned quantities and the channel update queue
 */
import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import api, {
  type EasyShipOrder, type ReturnRequest, type SettlementLineRow,
} from "@/lib/api-client";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/auth-context";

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
  delivered: "Delivered · awaiting settlement",
  delivery_exception: "Delivery exception",
  closed: "Closed · settlement matched",
  cancelled: "Cancelled",
  cancel_reversal_pending: "Cancelled · warehouse reversal pending",
  return_review_required: "Cancelled after dispatch · return in progress",
  stock_reconciliation_required: "Shipped · stock needs reconciliation",
  dispatch_requested: "Dispatch requested",
  dispatched: "Dispatched",
};

const RETURN_STATUS_LABEL: Record<string, string> = {
  RETURN_INITIATED: "Return initiated", WAREHOUSE_TASK_CREATED: "Warehouse task created", RETURN_IN_TRANSIT: "Return in transit",
  RECEIVED_AT_WAREHOUSE: "Received at warehouse", INSPECTION_PENDING: "Inspection pending", ACCEPTED: "Accepted",
  REJECTED: "Rejected", CREDIT_NOTE_GENERATED: "Credit Note generated", COMPLETED: "Completed",
};

const SETTLEMENT_FLAG_LABEL: Record<string, string> = {
  unmatched_order: "No Sales Order for this Amazon order",
  no_invoice: "Sale settled, no WhizUnik invoice",
  invoice_not_finalized: "Invoice not finalized by Finance",
  gross_mismatch: "Settled amount differs from invoice",
  cancelled_order_settled: "Sale settled for a cancelled order",
  refund_without_credit_note: "Refund without Credit Note",
  refund_credit_mismatch: "Refund differs from Credit Notes",
  other_adjustments: "Adjustments / other deductions",
};

const inr = (value: number | null | undefined) => {
  const amount = Number(value) || 0;
  return `${amount < 0 ? "−" : ""}₹${Math.abs(amount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const paise = (value: number | null | undefined) => inr((Number(value) || 0) / 100);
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

function stageTone(stage: string | null): "ok" | "wait" | "bad" | "info" {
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

export function EasyShipTab({ initialOrderId }: { initialOrderId?: string | null }) {
  const [view, setView] = useState<View>("orders");
  const views: { id: View; label: string }[] = [
    { id: "orders", label: "Orders & tracking" }, { id: "returns", label: "Returns" },
    { id: "finance", label: "Invoices, Credit Notes & settlements" }, { id: "inventory", label: "Shared inventory" },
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
      {view === "orders" && <OrdersView initialOrderId={initialOrderId ?? null} />}
      {view === "returns" && <ReturnsView />}
      {view === "finance" && <FinanceView />}
      {view === "inventory" && <InventoryView />}
    </div>
  );
}

// ── Orders, pickup and tracking ──────────────────────────────────────────────

function OrdersView({ initialOrderId }: { initialOrderId: string | null }) {
  const [openId, setOpenId] = useState<string | null>(initialOrderId);
  useEffect(() => setOpenId(initialOrderId), [initialOrderId]);
  const orders = useQuery({ queryKey: ["easy-ship-board"], queryFn: api.easyShip.board, refetchInterval: 120_000 });
  const rows = orders.data?.orders ?? [];
  const open = rows.find((row) => row.id === openId) ?? null;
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
        {stat("Delivered, not settled", summary?.awaitingSettlement)}
      </div>
      {summary && summary.byStage.length > 0 && (
        <div className={`${card} flex flex-wrap gap-2`}>
          {summary.byStage.map((entry) => (
            <Pill key={entry.stage} tone={stageTone(entry.stage)}>{EASY_SHIP_STAGE_LABEL[entry.stage] ?? entry.stage}: {entry.count}</Pill>
          ))}
        </div>
      )}
      {summary && summary.delayed.length > 0 && (
        <div className={card}>
          <h3 className="mb-2 text-sm font-semibold">Delayed orders</h3>
          <ul className="space-y-1 text-sm">
            {summary.delayed.slice(0, 8).map((row) => (
              <li key={row.id}>
                <button type="button" className="text-primary underline" onClick={() => setOpenId(row.id)}>{row.soNumber}</button>{" "}
                {EASY_SHIP_STAGE_LABEL[row.workflowStatus ?? ""] ?? row.workflowStatus} for {row.stageHours} h · {row.owner ?? "unassigned"}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className={`${card} overflow-x-auto p-0`}>
        <table className="w-full min-w-[900px]">
          <thead className="border-b border-slate-200 dark:border-slate-800">
            <tr>{["Order", "Stage", "Packing slip", "WhizUnik invoice", "Pickup / tracking", "Next step", ""].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
          </thead>
          <tbody>
            {orders.isLoading && <tr><td className={td} colSpan={7}>Loading Amazon orders…</td></tr>}
            {orders.isError && <tr><td className={td} colSpan={7} role="alert">{(orders.error as Error).message}</td></tr>}
            {!orders.isLoading && !orders.isError && rows.length === 0 && (
              <tr><td className={td} colSpan={7}>No Amazon orders are in the workflow yet. Orders appear here after the next sync.</td></tr>
            )}
            {rows.map((row) => (
              <tr key={row.id} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className={td}>
                  <div className="whitespace-nowrap font-medium">{row.soNumber}</div>
                  <div className="whitespace-nowrap text-xs text-slate-500">{row.amazonOrderId} · {inr(row.grandTotal)}</div>
                </td>
                <td className={td}>
                  <Pill tone={stageTone(row.workflowStatus)}>{EASY_SHIP_STAGE_LABEL[row.workflowStatus ?? ""] ?? row.workflowStatus ?? row.status}</Pill>
                  {row.delayed && <div className="mt-1 text-xs text-rose-600">Delayed · {row.stageHours} h in this stage</div>}
                  {row.cancelRequest && <div className="mt-1 text-xs text-rose-600">Buyer requested cancellation</div>}
                </td>
                <td className={td}>
                  {row.packingSlip
                    ? <Pill tone={row.packingSlip.verification === "verified" ? "ok" : row.packingSlip.verification === "rejected" ? "bad" : "wait"}>{row.packingSlip.verification}</Pill>
                    : <span className="text-xs text-slate-500">Not uploaded</span>}
                </td>
                <td className={td}>
                  {row.invoice
                    ? <><span className="font-medium">{row.invoice.number}</span>{" "}
                      <Pill tone={row.invoice.status === "finalized" ? "ok" : row.invoice.status === "cancelled" ? "bad" : "wait"}>{row.invoice.status}</Pill></>
                    : <span className="text-xs text-slate-500">{row.invoiceError ? "Blocked" : "Not generated"}</span>}
                </td>
                <td className={td}>
                  {row.easyShip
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
      </div>
      {open && <OrderDialog order={open} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function OrderDialog({ order, onClose }: { order: EasyShipOrder; onClose: () => void }) {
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
            Amazon order {order.amazonOrderId} · {EASY_SHIP_STAGE_LABEL[order.workflowStatus ?? ""] ?? order.workflowStatus} · {inr(order.grandTotal)}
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

          <Section title="Packing slip (Ecommerce)" action={order.packingSlip && (
            <button type="button" className={secondary} onClick={() => openFile(() => api.easyShip.packingSlipUrl(order.id))}>View</button>)}>
            {order.packingSlip
              ? <p>{order.packingSlip.fileName} · uploaded by {order.packingSlip.uploadedBy} on {when(order.packingSlip.uploadedAt)} · verification{" "}
                <Pill tone={order.packingSlip.verification === "verified" ? "ok" : order.packingSlip.verification === "rejected" ? "bad" : "wait"}>{order.packingSlip.verification}</Pill>
                {order.packingSlip.verifiedBy ? ` by ${order.packingSlip.verifiedBy}` : ""}{order.packingSlip.note ? ` (${order.packingSlip.note})` : ""}</p>
              : <p>Download the packing slip from Seller Central and upload it here (PDF, PNG or JPEG, up to 10 MB).</p>}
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
          </Section>

          <Section title="WhizUnik invoice (IN- series)" action={order.invoice && (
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
          </Section>

          <Section title="Easy Ship pickup (Dispatch)">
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
          </Section>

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

          <Section title="Settlement">
            {order.settled ? <p><Pill tone="ok">Settled</Pill> Finance matched the Amazon settlement and bank credit.</p>
              : order.settlementTracking
                ? <p>Settlement {order.settlementTracking.settlementId} · net {paise(order.settlementTracking.netPaise)} ·{" "}
                  <Pill tone={order.settlementTracking.status === "matched" ? "ok" : order.settlementTracking.status === "reviewed" ? "info" : "bad"}>{order.settlementTracking.status}</Pill>
                  {order.settlementTracking.flags.length > 0 && ` · ${order.settlementTracking.flags.map((flag) => SETTLEMENT_FLAG_LABEL[flag] ?? flag).join("; ")}`}
                  {" "}The order is settled only after Finance matches the bank credit.</p>
                : <p>No settlement data yet. A delivered order is not treated as settled.</p>}
          </Section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Returns ──────────────────────────────────────────────────────────────────

function ReturnsView() {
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
  const rows = returns.data ?? [];
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-slate-600 dark:text-slate-300">Return Requests detected from Amazon. Stock and the Credit Note follow only after warehouse receipt and inspection.</p>
        <button type="button" className={secondary} disabled={sync.isPending} onClick={() => sync.mutate()}>{sync.isPending ? "Syncing…" : "Sync returns from Amazon"}</button>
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
            {rows.map((ret) => {
              const units = ret.lines.reduce((sum, line) => sum + line.quantity, 0);
              const receivable = ["WAREHOUSE_TASK_CREATED", "RETURN_IN_TRANSIT"].includes(ret.status);
              return (
                <tr key={ret.id} className="border-b border-slate-100 dark:border-slate-800/60">
                  <td className={td}><div className="font-medium">{ret.returnNumber}</div>
                    <div className="text-xs text-slate-500">{ret.source.replace(/_/g, " ")}{ret.amazonReturnId ? ` · RMA ${ret.amazonReturnId}` : ""}</div>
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
      </div>
      {inspecting && <InspectDialog request={inspecting} onClose={() => setInspecting(null)} onDone={() => { setInspecting(null); refresh(); }} />}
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

// ── Finance: invoices, Credit Notes, settlements ─────────────────────────────

function FinanceView() {
  const qc = useQueryClient();
  const { isAdmin, isSuperAdmin, isTreasury } = useAuth();
  const finance = isAdmin || isSuperAdmin || isTreasury;
  const invoices = useQuery({ queryKey: ["easy-ship-invoices"], queryFn: api.easyShip.invoices });
  const notes = useQuery({ queryKey: ["easy-ship-credit-notes"], queryFn: api.easyShip.creditNotes });
  const settlements = useQuery({ queryKey: ["easy-ship-settlements"], queryFn: api.easyShip.settlements });
  const refresh = () => {
    for (const key of ["easy-ship-invoices", "easy-ship-credit-notes", "easy-ship-settlements", "easy-ship-board", "easy-ship-returns", "workflow-tasks"]) {
      qc.invalidateQueries({ queryKey: [key] });
    }
  };
  const act = useMutation({
    mutationFn: async (job: { run: () => Promise<unknown>; done: string }) => { await job.run(); return job.done; },
    onSuccess: (message) => { toast.success(message); refresh(); },
    onError: (err: Error) => { toast.error(err.message); refresh(); },
  });
  const sync = useMutation({
    mutationFn: api.easyShip.syncSettlements,
    onSuccess: (result) => {
      toast[result.enabled ? "success" : "info"](result.enabled
        ? `Settlements: ${result.reports} report(s), ${result.orders} order(s), ${result.flagged} flagged`
        : "Settlement reads are switched off on the server (AMAZON_ENABLE_SETTLEMENT_READS)");
      refresh();
    },
    onError: (err: Error) => toast.error(err.message),
  });
  const review = (line: SettlementLineRow) => {
    const text = window.prompt(`Review note for order ${line.orderId} (what was found):`);
    if (text?.trim()) act.mutate({ run: () => api.easyShip.reviewSettlement({ settlementId: line.settlementId, orderId: line.orderId, note: text.trim() }), done: "Settlement line reviewed" });
  };
  const flagged = (settlements.data?.lines ?? []).filter((line) => line.status !== "matched");
  return (
    <div className="space-y-4">
      <div className={`${card} overflow-x-auto p-0`}>
        <h3 className="px-4 pt-4 text-sm font-semibold">WhizUnik invoices for Amazon orders (IN- series)</h3>
        <p className="px-4 pb-2 text-xs text-slate-500">Generated by WhizUnik on Amazon India. Finance verifies and finalizes; only finalized invoices are offered to Tally. Invoices issued by Amazon are listed separately in the Invoices tab.</p>
        <table className="w-full min-w-[900px]">
          <thead className="border-y border-slate-200 dark:border-slate-800">
            <tr>{["Invoice", "Amazon order / SO", "Taxable", "GST", "Total", "Finance", "Tally", ""].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
          </thead>
          <tbody>
            {invoices.isLoading && <tr><td className={td} colSpan={8}>Loading invoices…</td></tr>}
            {!invoices.isLoading && (invoices.data ?? []).length === 0 && <tr><td className={td} colSpan={8}>No WhizUnik invoices yet. The first one will be IN-1.</td></tr>}
            {(invoices.data ?? []).map((inv) => (
              <tr key={inv.id} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className={td}><div className="font-medium">{inv.invoiceNumber}</div><div className="text-xs text-slate-500">{inv.issueDate} · {inv.party}</div></td>
                <td className={td}>{inv.amazonOrderId}<div className="text-xs text-slate-500">{inv.soNumber}</div></td>
                <td className={td}>{inr(inv.taxableValue)}</td>
                <td className={td}>{inr(inv.gstTotal)}</td>
                <td className={td}>{inr(inv.grandTotal)}</td>
                <td className={td}><Pill tone={inv.verification === "finalized" ? "ok" : inv.verification === "cancelled" ? "bad" : "wait"}>{inv.verification === "pending" ? "awaiting verification" : inv.verification}</Pill>
                  {inv.finalizedBy && <div className="mt-1 text-xs text-slate-500">{inv.finalizedBy}</div>}</td>
                <td className={td}>{inv.tally.replace(/_/g, " ")}</td>
                <td className={`${td} space-x-2 whitespace-nowrap text-right`}>
                  <button type="button" className={secondary} onClick={() => openFile(() => api.easyShip.invoicePdfUrl(inv.id))}>PDF</button>
                  {finance && inv.verification === "pending" && (
                    <button type="button" className={primary} disabled={act.isPending}
                      onClick={() => act.mutate({ run: () => api.easyShip.finalizeInvoice(inv.id), done: `${inv.invoiceNumber} finalized; ready for Tally` })}>Verify &amp; finalize</button>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className={`${card} overflow-x-auto p-0`}>
        <h3 className="px-4 pt-4 text-sm font-semibold">Credit Notes (returns and cancellations)</h3>
        <p className="px-4 pb-2 text-xs text-slate-500">Raised automatically against the original invoice after warehouse inspection, or when a finalized invoice is cancelled. Reviewed notes are offered to Tally.</p>
        <table className="w-full min-w-[800px]">
          <thead className="border-y border-slate-200 dark:border-slate-800">
            <tr>{["Credit Note", "Against", "Reason", "Amount", "Status", ""].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
          </thead>
          <tbody>
            {!notes.isLoading && (notes.data ?? []).length === 0 && <tr><td className={td} colSpan={6}>No Credit Notes yet.</td></tr>}
            {(notes.data ?? []).map((note: any) => (
              <tr key={note.id} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className={td}><div className="font-medium">{note.noteNumber}</div><div className="text-xs text-slate-500">{note.noteDate}</div></td>
                <td className={td}>{note.marketplaceLinks?.invoiceNumber}<div className="text-xs text-slate-500">{note.marketplaceLinks?.salesOrderNumber} · {note.marketplaceLinks?.amazonOrderId}</div></td>
                <td className={`${td} max-w-[280px] text-xs`}>{note.reason}</td>
                <td className={td}>{inr(note.amount)}</td>
                <td className={td}><Pill tone={note.status === "approved" ? "ok" : "wait"}>{note.status === "approved" ? "reviewed" : "awaiting review"}</Pill></td>
                <td className={`${td} text-right`}>{finance && note.status !== "approved" && (
                  <button type="button" className={primary} disabled={act.isPending}
                    onClick={() => act.mutate({ run: () => api.easyShip.reviewCreditNote(note.id), done: `${note.noteNumber} reviewed` })}>Mark reviewed</button>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Settlement tracking</h3>
            <p className="text-xs text-slate-500">Amazon settlement reports broken down per order and matched with Sales Orders, invoices, refunds and Credit Notes. A delivered order is not settled until Finance matches the payout with the bank credit.</p>
          </div>
          {finance && <button type="button" className={secondary} disabled={sync.isPending} onClick={() => sync.mutate()}>{sync.isPending ? "Reading…" : "Sync settlements"}</button>}
        </div>
        {settlements.data && !settlements.data.enabled && <p className="text-xs text-amber-700">Settlement reads are switched off on the server. Nothing is fetched from Amazon until they are enabled.</p>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead className="border-y border-slate-200 dark:border-slate-800">
              <tr>{["Settlement", "Gross sales", "Fees", "Shipping", "Refunds", "Adjustments", "Net payout", "Orders", "Flagged"].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
            </thead>
            <tbody>
              {(settlements.data?.settlements ?? []).length === 0 && <tr><td className={td} colSpan={9}>No settlement has been tracked yet.</td></tr>}
              {(settlements.data?.settlements ?? []).map((row) => (
                <tr key={row.settlementId} className="border-b border-slate-100 dark:border-slate-800/60">
                  <td className={td}><div className="font-medium">{row.settlementId}</div><div className="text-xs text-slate-500">Deposit {row.depositDate ?? "—"}{row.balanced ? "" : " · rows do not add up"}</div></td>
                  <td className={td}>{paise(row.grossPaise)}</td>
                  <td className={td}>{paise(row.feesPaise)}</td>
                  <td className={td}>{paise(row.shippingPaise)}</td>
                  <td className={td}>{paise(row.refundPaise)}</td>
                  <td className={td}>{paise(row.adjustmentPaise + row.promotionPaise + row.accountPaise)}</td>
                  <td className={td}>{paise(row.payoutPaise)}</td>
                  <td className={td}>{row.orderCount}</td>
                  <td className={td}>{row.flaggedCount ? <Pill tone="bad">{row.flaggedCount}</Pill> : <Pill tone="ok">0</Pill>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {flagged.length > 0 && (
          <div className="overflow-x-auto">
            <h4 className="mb-1 text-sm font-semibold">Flagged for Finance review</h4>
            <table className="w-full min-w-[900px]">
              <thead className="border-y border-slate-200 dark:border-slate-800">
                <tr>{["Order", "Settlement", "Net", "Invoice", "Refund / Credit Notes", "Why", ""].map((head) => <th key={head} className={th}>{head}</th>)}</tr>
              </thead>
              <tbody>
                {flagged.map((line) => (
                  <tr key={`${line.settlementId}-${line.orderId}`} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className={td}>{line.orderId}<div className="text-xs text-slate-500">{line.soNumber ?? "no Sales Order"}</div></td>
                    <td className={td}>{line.settlementId}</td>
                    <td className={td}>{paise(line.netPaise)}</td>
                    <td className={td}>{line.invoiceNumber ?? "—"}<div className="text-xs text-slate-500">{line.invoicePaise === null ? "" : paise(line.invoicePaise)}</div></td>
                    <td className={td}>{paise(line.refundPaise)} / {paise(line.creditNotePaise)}</td>
                    <td className={`${td} max-w-[280px] text-xs`}>{line.flags.map((flag) => SETTLEMENT_FLAG_LABEL[flag] ?? flag).join("; ")}
                      {line.reviewNote && <div className="text-slate-500">Reviewed by {line.reviewedBy}: {line.reviewNote}</div>}</td>
                    <td className={`${td} text-right`}>{line.status === "reviewed" ? <Pill tone="info">reviewed</Pill>
                      : finance && <button type="button" className={primary} disabled={act.isPending} onClick={() => review(line)}>Review</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Shared inventory ─────────────────────────────────────────────────────────

function InventoryView() {
  const inventory = useQuery({ queryKey: ["easy-ship-inventory"], queryFn: api.easyShip.inventory });
  const data = inventory.data;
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
            {(data?.products ?? []).map((row) => (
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
            {(data?.channelQueue ?? []).map((row, index) => (
              <tr key={`${row.createdAt}-${index}`} className="border-b border-slate-100 dark:border-slate-800/60">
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
      </div>
    </div>
  );
}

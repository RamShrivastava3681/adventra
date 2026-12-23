/**
 * "Generate credit note" on the Amazon and Flipkart Returns tabs: the employee enters how many
 * units came back good and how many damaged, and a Credit Note goes to the checker for approval.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import api, { type ReturnRef } from "@/lib/api-client";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/auth-context";

const GST_RATES = [0, 5, 12, 18, 28, 40];
const inr = (value: number) => value.toLocaleString("en-IN", { style: "currency", currency: "INR" });
const field = "mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary";
const button = "whitespace-nowrap rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:border-primary hover:text-primary";

export function ReturnCreditNoteCell({ target, shipped = true, cancelled = false }: { target: ReturnRef; shipped?: boolean; cancelled?: boolean }) {
  const { isAdmin, isSuperAdmin, isOperations, isTreasury } = useAuth();
  const [open, setOpen] = useState(false);
  const notes = useQuery({ queryKey: ["easy-ship-credit-notes"], queryFn: api.easyShip.creditNotes, staleTime: 60_000 });
  const mine = (notes.data ?? []).filter((note: any) => {
    const links = note.marketplaceLinks ?? {};
    if (["rejected", "cancelled"].includes(note.status) || (links.channel ?? "Amazon") !== target.channel) return false;
    return links.orderItemIds?.length && target.orderItemId ? links.orderItemIds.includes(target.orderItemId) : links.amazonOrderId === target.orderId;
  });
  if (mine.length) {
    return (
      <div className="space-y-1">
        {mine.map((note: any) => (
          <div key={note.id} className="whitespace-nowrap text-xs">
            <span className="font-medium">{note.noteNumber}</span> · {inr(Number(note.amount) || 0)}
            <div className="text-[11px] text-muted-foreground">{note.status === "pending" ? "Waiting for approval" : note.status}</div>
          </div>
        ))}
      </div>
    );
  }
  if (!shipped) return <span className="text-xs text-muted-foreground">Order not shipped</span>;
  if (cancelled) return <span className="text-xs text-muted-foreground">Return cancelled</span>;
  if (!(isAdmin || isSuperAdmin || isOperations || isTreasury)) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <>
      <button type="button" className={button} onClick={() => setOpen(true)}>Generate credit note</button>
      {open && <CreditNoteDialog target={target} onClose={() => setOpen(false)} />}
    </>
  );
}

type Entry = { good: string; damaged: string; gst: string };

function CreditNoteDialog({ target, onClose }: { target: ReturnRef; onClose: () => void }) {
  const qc = useQueryClient();
  const [entries, setEntries] = useState<Record<number, Entry>>({});
  const [reason, setReason] = useState("");
  const preview = useQuery({
    queryKey: ["return-credit-preview", target.channel, target.orderId, target.orderItemId ?? ""],
    queryFn: () => api.easyShip.returnCreditPreview(target), gcTime: 0, retry: false,
  });
  const data = preview.data;
  const entry = (lineNo: number): Entry => entries[lineNo] ?? { good: "", damaged: "", gst: "" };
  const set = (lineNo: number, patch: Partial<Entry>) => setEntries((all) => ({ ...all, [lineNo]: { ...entry(lineNo), ...patch } }));
  const rows = (data?.lines ?? []).map((line) => {
    const typed = entry(line.lineNo);
    const good = Number(typed.good || 0);
    const damaged = Number(typed.damaged || 0);
    const whole = [good, damaged].every((qty) => Number.isInteger(qty) && qty >= 0);
    const units = good + damaged;
    return { ...line, good, damaged, units, tooMany: whole && units > line.maxQty, whole,
      needsGst: !data?.movesStock && line.gstRate === null && units > 0 && typed.gst === "" };
  });
  const units = rows.reduce((sum, row) => sum + row.units, 0);
  const total = rows.reduce((sum, row) => sum + row.units * row.unitPrice, 0);
  const ready = units > 0 && rows.every((row) => row.whole && !row.tooMany && !row.needsGst);
  const save = useMutation({
    mutationFn: () => api.easyShip.generateReturnCreditNote({ ...target, reason: reason.trim() || undefined,
      lines: rows.filter((row) => row.units > 0).map((row) => ({ lineNo: row.lineNo, goodQty: row.good, damagedQty: row.damaged,
        gstRate: row.gstRate ?? (entry(row.lineNo).gst === "" ? null : Number(entry(row.lineNo).gst)) })) }),
    onSuccess: (result) => {
      toast.success(`Credit note ${result.noteNumber} for ${inr(result.amount)} sent for approval`);
      for (const key of ["amazon-returns", "easy-ship-credit-notes", "easy-ship-returns", "easy-ship-inventory", "credit-debit-notes", "checker-notes", "workflow-tasks"]) {
        qc.invalidateQueries({ queryKey: [key] });
      }
      onClose();
    },
    onError: (err: Error) => { toast.error(err.message); preview.refetch(); },
  });
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen && !save.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Generate credit note</DialogTitle>
          <DialogDescription>{target.channel} order {target.orderId}{data?.invoiceNumber ? ` · invoice ${data.invoiceNumber}` : ""}</DialogDescription>
        </DialogHeader>
        {preview.isLoading && <p className="py-6 text-center text-sm text-muted-foreground">Loading order…</p>}
        {preview.isError && <p role="alert" className="py-4 text-sm text-destructive">{(preview.error as Error).message}</p>}
        {data?.blocked && <p role="alert" className="rounded-md border border-border bg-muted/40 p-3 text-sm">{data.blocked}</p>}
        {data && data.creditNotes.length > 0 && (
          <p className="text-xs text-muted-foreground">Credit notes of this order: {data.creditNotes.map((note) => `${note.noteNumber} (${inr(note.amount)}, ${note.status})`).join(", ")}</p>
        )}
        {data && !data.blocked && (
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (ready && !save.isPending) save.mutate(); }}>
            {data.warning && <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">{data.warning}</p>}
            {rows.map((row) => (
              <fieldset key={row.lineNo} className="rounded-md border border-border p-3" disabled={row.maxQty === 0}>
                <div className="text-sm font-medium">{row.name}</div>
                <div className="text-xs text-muted-foreground">{row.sku} · {inr(row.unitPrice)} each · up to {row.maxQty} unit{row.maxQty === 1 ? "" : "s"}</div>
                <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <label className="text-xs">Good quantity
                    <input type="number" min={0} max={row.maxQty} step={1} inputMode="numeric" placeholder="0" className={field}
                      value={entry(row.lineNo).good} onChange={(event) => set(row.lineNo, { good: event.target.value })} /></label>
                  <label className="text-xs">Damaged quantity
                    <input type="number" min={0} max={row.maxQty} step={1} inputMode="numeric" placeholder="0" className={field}
                      value={entry(row.lineNo).damaged} onChange={(event) => set(row.lineNo, { damaged: event.target.value })} /></label>
                  {!data.movesStock && (row.gstRate === null ? (
                    <label className="text-xs">GST rate
                      <select className={field} value={entry(row.lineNo).gst} onChange={(event) => set(row.lineNo, { gst: event.target.value })}>
                        <option value="">Choose…</option>
                        {GST_RATES.map((rate) => <option key={rate} value={rate}>{rate}%</option>)}
                      </select></label>
                  ) : <div className="text-xs">GST rate<div className="mt-1 py-1.5 text-sm">{row.gstRate}%</div></div>)}
                </div>
                {(row.tooMany || !row.whole) && <p className="mt-2 text-xs text-destructive">{row.whole ? `At most ${row.maxQty} can be credited.` : "Enter whole numbers."}</p>}
              </fieldset>
            ))}
            <label className="block text-xs">Reason (optional)
              <input className={field} maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <p className="text-xs text-muted-foreground">{data.movesStock
              ? "Good units go back to stock and damaged units to quarantine."
              : "This order was not dispatched from WhizUnik, so stock does not change."} A checker approves the credit note.</p>
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm">Credit amount <strong className="num">{inr(total)}</strong></div>
              <div className="flex gap-2">
                <button type="button" className={button} onClick={onClose} disabled={save.isPending}>Cancel</button>
                <button type="submit" disabled={!ready || save.isPending}
                  className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
                  {save.isPending ? "Generating…" : "Generate credit note"}</button>
              </div>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

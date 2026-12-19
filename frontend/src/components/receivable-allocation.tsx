import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import api from "@/lib/api-client";
import { DialogWithStickyFooter, inputBase } from "@/components/dialog";
import { fmtMoney } from "@/components/ledger-ui";

/** All desks must see the same remaining credit and invoice balance after a posting. */
export function refreshReceivables(qc: QueryClient) {
  for (const key of [
    "invoices",
    "invoices-for-debtors",
    "credit-debit-notes",
    "credit-debit-notes-list",
    "checker-notes",
    "queue-notes",
    "queue-sales",
    "queue-receipts",
    "allocation-invoices",
    "workflow-tasks",
    "tally-records",
    "tally-overview",
    "bulk-payment-credits",
    "bulk-payment-invoices",
    "party-ledger",
    "bulk-payment-history",
    "easy-ship-credit-notes",
    "easy-ship-returns",
    "sales-workbench-invoices",
  ]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

export type Posting = { kind: "verify" | "allocate" | "credit" | "refund" | "reject"; row: any };

const labels: Record<Posting["kind"], string> = {
  verify: "Verify and record payment",
  allocate: "Allocate remaining payment",
  credit: "Apply credit",
  refund: "Record completed refund",
  reject: "Reject proof",
};

export function receiptStatus(row: any): string {
  if (row.status === "submitted") return "Proof submitted";
  if (row.status === "rejected") return "Rejected";
  if (!row.payment_id) return "Proof verified";
  if (row.allocation_status === "partially_allocated") return "Partially allocated";
  if (row.allocation_status === "fully_allocated") return "Fully allocated";
  if (row.allocation_status === "unallocated") return "Unallocated";
  return "Payment recorded";
}

function outstanding(i: any) {
  const net = Number(i.amount ?? Number(i.grand_total) - Number(i.advance_deducted || 0));
  return Math.max(
    0,
    Math.round((net - Number(i.amount_received || 0) - Number(i.credit_applied || 0)) * 100) / 100,
  );
}

export function PostingDialog({ posting, onClose }: { posting: Posting; onClose: () => void }) {
  const { kind, row } = posting;
  const qc = useQueryClient();
  const [mode, setMode] = useState<"full" | "other">("full");
  const [other, setOther] = useState("");
  const [date, setDate] = useState(new Date().toLocaleDateString("en-CA"));
  const [evidence, setEvidence] = useState("");
  const [unallocated, setUnallocated] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const proforma = kind === "verify" && !!row.proforma_id;
  const choose = !proforma && ["credit", "verify", "allocate"].includes(kind);
  const limit = Number(kind === "allocate" ? row.remaining : (row.remaining_credit ?? row.amount));
  const amount = mode === "other" ? Number(other) : limit;
  const amountOk =
    amount > 0 && amount <= limit && (mode === "full" || /^\d+(?:\.\d{1,2})?$/.test(other));
  const invoices = useQuery({
    queryKey: ["allocation-invoices"],
    queryFn: () => api.invoices.list(),
    enabled: choose,
  });
  const list = invoices.data ?? [];
  const debtorId = row.debtor_id ?? list.find((i) => i.id === row.invoice_id)?.debtor_id;
  const eligible = list.filter(
    (i: any) =>
      debtorId &&
      i.debtor_id === debtorId &&
      ["approved", "issued", "pending", "partially_paid", "funded", "advanced", "overdue"].includes(
        i.status,
      ) &&
      (!i.marketplace || i.marketplace.verification === "finalized") &&
      outstanding(i) > 0,
  );
  let remaining = amountOk ? amount : 0;
  const preview = new Map<string, number>();
  if (choose && !unallocated) {
    for (const id of selected) {
      const invoice = eligible.find((i) => i.id === id);
      const use = invoice ? Math.min(remaining, outstanding(invoice)) : 0;
      preview.set(id, use);
      remaining = Math.round((remaining - use) * 100) / 100;
    }
  }
  const valid =
    kind === "reject" || kind === "refund"
      ? !!evidence.trim()
      : amountOk &&
        (kind !== "verify" || !!date) &&
        (!choose ||
          unallocated ||
          (selected.length > 0 && [...preview.values()].every((v) => v > 0)));
  const save = useMutation({
    mutationFn: async () => {
      if (kind === "credit") return api.creditDebitNotes.apply(row.id, selected);
      if (kind === "refund") return api.creditDebitNotes.recordRefund(row.id, evidence.trim());
      if (kind === "reject") return api.paymentReceipts.reject(row.id, evidence.trim());
      if (kind === "allocate")
        return api.paymentReceipts.allocate(row.id, selected, row.updated_at);
      return api.paymentReceipts.verify(row.id, {
        receiptDate: date,
        amountMode: mode,
        ...(mode === "other" && { otherAmount: amount }),
        ...(choose && (unallocated ? { unallocated: true } : { invoiceIds: selected })),
      });
    },
    onSuccess: (result) => {
      refreshReceivables(qc);
      toast.success(
        kind === "credit"
          ? "Credit applied — no cash posted"
          : kind === "refund"
            ? "Refund recorded"
            : kind === "reject"
              ? "Proof rejected"
              : `Payment recorded · ${receiptStatus(result)}`,
      );
      onClose();
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not save"),
  });
  return (
    <DialogWithStickyFooter
      onClose={onClose}
      title={labels[kind]}
      subtitle={[
        row.note_number,
        row.counterparty,
        row.invoice_number,
        row.proforma_number,
        row.utr,
      ]
        .filter(Boolean)
        .join(" · ")}
      footer={
        <>
          <button type="button" className="rounded-md border px-4 py-2 text-sm" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50"
            onClick={() => save.mutate()}
            disabled={!valid || save.isPending}
          >
            {save.isPending ? "Saving…" : labels[kind]}
          </button>
        </>
      }
    >
      <div className="rounded-xl border bg-card p-4">
        <div className="text-xs text-muted-foreground">
          {kind === "allocate"
            ? "Remaining payment"
            : kind === "refund" || kind === "credit"
              ? "Available credit"
              : "Payment proof amount"}
        </div>
        <div className="num mt-1 text-2xl font-semibold">{fmtMoney(limit)}</div>
        {row.proof_name && <p className="mt-2 text-xs">{row.proof_name}</p>}
        {typeof row.proof_url === "string" && /^https:\/\//i.test(row.proof_url) && (
          <a
            href={row.proof_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline"
          >
            View submitted proof
          </a>
        )}
      </div>
      {kind === "verify" && (
        <fieldset className="space-y-3">
          <legend className="mb-2 font-medium">Amount to record</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="payment-amount"
              checked={mode === "full"}
              onChange={() => setMode("full")}
            />
            Full amount — {fmtMoney(limit)}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="payment-amount"
              checked={mode === "other"}
              onChange={() => setMode("other")}
            />
            Other amount
          </label>
          {mode === "other" && (
            <div>
              <input
                type="number"
                required
                autoFocus
                aria-label="Actual amount received"
                min="0.01"
                step="0.01"
                max={limit}
                className={inputBase}
                value={other}
                placeholder="Actual amount received"
                onChange={(event) => setOther(event.target.value)}
              />
              {!amountOk && (
                <p className="mt-1 text-xs text-destructive">
                  Enter a positive amount no greater than the proof amount.
                </p>
              )}
            </div>
          )}
          <label className="block">
            Receipt date
            <input
              type="date"
              className={inputBase}
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          {proforma && <p>This advance will be recorded against the linked proforma.</p>}
        </fieldset>
      )}
      {choose && (
        <fieldset className="space-y-2">
          <legend className="mb-1 font-medium">Select invoices</legend>
          <p className="text-xs text-muted-foreground">
            Allocated in the order selected, up to each outstanding balance.
          </p>
          {invoices.isLoading ? (
            <p>Loading outstanding invoices…</p>
          ) : invoices.isError ? (
            <p>Could not load invoices.</p>
          ) : !eligible.length ? (
            <p>No outstanding invoices for this customer.</p>
          ) : (
            <div className="max-h-56 divide-y overflow-auto rounded-lg border bg-card">
              {eligible.map((invoice: any) => (
                <label key={invoice.id} className="flex cursor-pointer items-center gap-2 p-3">
                  <input
                    type="checkbox"
                    checked={selected.includes(invoice.id)}
                    disabled={unallocated}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? [...selected, invoice.id]
                          : selected.filter((id) => id !== invoice.id),
                      )
                    }
                  />
                  <span className="flex-1">
                    {invoice.invoice_number}
                    {row.invoice_id === invoice.id && " · linked"}
                  </span>
                  <span className="num text-xs text-muted-foreground">
                    {fmtMoney(outstanding(invoice))} due
                  </span>
                  {preview.has(invoice.id) && (
                    <strong className="num">{fmtMoney(preview.get(invoice.id)!)}</strong>
                  )}
                </label>
              ))}
            </div>
          )}
          {kind === "verify" && (
            <label className="flex items-center gap-2 py-1">
              <input
                type="checkbox"
                checked={unallocated}
                onChange={(event) => {
                  setSelected([]);
                  setUnallocated(event.target.checked);
                }}
              />
              Leave unallocated for Finance review
            </label>
          )}
          {amountOk && remaining > 0 && (
            <p className="text-xs text-sem-attention">
              {fmtMoney(remaining)}{" "}
              {kind === "credit"
                ? "will remain available as credit."
                : "will appear in Finance exceptions."}
            </p>
          )}
          {[...preview.values()].some((v) => !v) && (
            <p className="text-xs text-destructive">Deselect invoices with a zero allocation.</p>
          )}
        </fieldset>
      )}
      {(kind === "reject" || kind === "refund") && (
        <label className="block space-y-2">
          <span>
            {kind === "refund"
              ? "Enter the transaction reference for the money already returned. This does not send money."
              : "Reason for rejection"}
          </span>
          <input
            className={inputBase}
            value={evidence}
            required
            maxLength={100}
            onChange={(e) => setEvidence(e.target.value)}
          />
        </label>
      )}
    </DialogWithStickyFooter>
  );
}

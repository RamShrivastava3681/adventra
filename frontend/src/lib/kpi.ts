/**
 * One definition of "open", "outstanding" and "overdue" for every KPI card, so
 * the same figure reads the same on every page. Accepts the API's snake_case.
 */
type Row = Record<string, any>;

const statusOf = (row: Row) => String(row?.status ?? "").toLowerCase();
const round2 = (value: number) => Math.round(value * 100) / 100;

const CLOSED_SALES_ORDERS = new Set(["cancelled", "rejected", "completed", "fully_dispatched"]);
const OPEN_PURCHASE_ORDERS = new Set([
  "draft",
  "pending_review",
  "approved",
  "sent",
  "partially_received",
]);
const CLOSED_INVOICES = new Set(["draft", "paid", "cancelled", "rejected"]);
const CLOSED_DISPATCHES = new Set(["delivered", "cancelled", "returned"]);

/** Everything that is not finished: includes partly dispatched orders. */
export const isOpenSalesOrder = (order: Row) => !CLOSED_SALES_ORDERS.has(statusOf(order));

/** Everything still to be received: includes partly received orders. */
export const isOpenPurchaseOrder = (order: Row) => OPEN_PURCHASE_ORDERS.has(statusOf(order));

/** Money is still owed: drafts are not billed yet, paid ones are settled. */
export const isOpenInvoice = (invoice: Row) => !CLOSED_INVOICES.has(statusOf(invoice));

export const isActiveDispatch = (dispatch: Row) => !CLOSED_DISPATCHES.has(statusOf(dispatch));

/** What the customer still owes on one sales invoice. */
export function salesInvoiceBalance(invoice: Row): number {
  if (!isOpenInvoice(invoice)) return 0;
  const net = Number(invoice.amount ?? invoice.grand_total ?? 0) || 0;
  return round2(
    Math.max(
      0,
      net - (Number(invoice.amount_received) || 0) - (Number(invoice.credit_applied) || 0),
    ),
  );
}

/** What we still owe on one supplier invoice (after part payments and credit). */
export function purchaseInvoiceBalance(invoice: Row): number {
  if (!isOpenInvoice(invoice)) return 0;
  if (invoice.balance_due != null) return round2(Math.max(0, Number(invoice.balance_due) || 0));
  const net = Number(invoice.amount ?? invoice.grand_total ?? 0) || 0;
  return round2(
    Math.max(0, net - (Number(invoice.amount_paid) || 0) - (Number(invoice.credit_adjusted) || 0)),
  );
}

export function localToday(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${String(now.getDate()).padStart(2, "0")}`;
}

export function isPastDue(invoice: Row, today = localToday()): boolean {
  const due = String(invoice?.due_date ?? "").slice(0, 10);
  return Boolean(due) && due < today;
}

export type DispatchStage =
  "draft" | "preparing" | "on_the_way" | "delivered" | "returned" | "cancelled";

/** Every dispatch lands in exactly one stage, so the cards add up to the list. */
export function dispatchStage(dispatch: Row): DispatchStage {
  const status = statusOf(dispatch);
  if (["draft", "delivered", "returned", "cancelled"].includes(status)) {
    return status as DispatchStage;
  }
  if (status === "partially_delivered") return "on_the_way";
  const shipping = String(dispatch.shipping_status ?? "").toLowerCase();
  if (["dispatched", "in_transit", "delivered"].includes(shipping)) return "on_the_way";
  // Older confirmed dispatches have no shipping step: their goods already left.
  if (status === "confirmed" && !shipping) return "on_the_way";
  return "preparing";
}

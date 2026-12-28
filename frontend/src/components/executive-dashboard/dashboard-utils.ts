import {
  addDays,
  differenceInCalendarDays,
  endOfMonth,
  format,
  startOfMonth,
  startOfQuarter,
  startOfWeek,
  startOfYear,
  subMonths,
} from "date-fns";

export type ApiRow = Record<string, unknown>;

export function isRow(value: unknown): value is ApiRow {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function pick(obj: unknown, ...keys: string[]): unknown {
  if (!isRow(obj)) return undefined;
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
}

export function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function str(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

export function arr(value: unknown): ApiRow[] {
  return Array.isArray(value) ? (value.filter(isRow) as ApiRow[]) : [];
}

export function humanize(value: string | null | undefined): string {
  return str(value)
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim();
}

export function todayYmd(): string {
  return ymd(new Date());
}

export function ymd(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

export function parseYmd(value: unknown): Date | null {
  const text = str(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function addDaysYmd(value: string, days: number): string {
  const date = parseYmd(value);
  if (!date) return value;
  return ymd(addDays(date, days));
}

export function diffDays(from: string, to: string): number {
  const start = parseYmd(from);
  const end = parseYmd(to);
  if (!start || !end) return 0;
  return differenceInCalendarDays(end, start);
}

export function daysPast(dueDate: unknown, asOf: string): number {
  const due = parseYmd(dueDate);
  const end = parseYmd(asOf);
  if (!due || !end) return 0;
  return Math.max(0, differenceInCalendarDays(end, due));
}

export type DatePreset =
  "today" | "last7" | "last30" | "week" | "month" | "lastMonth" | "quarter" | "year" | "custom";

export const DATE_PRESETS: ReadonlyArray<{ key: DatePreset; label: string }> = [
  { key: "today", label: "Today" },
  { key: "last7", label: "Last 7 Days" },
  { key: "last30", label: "Last 30 Days" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
  { key: "lastMonth", label: "Last Month" },
  { key: "quarter", label: "This Quarter" },
  { key: "year", label: "This Year" },
];

export interface DateRange {
  preset: DatePreset;
  from: string;
  to: string;
  label: string;
}

function rangeLabel(from: Date, to: Date): string {
  if (ymd(from) === ymd(to)) return format(from, "d MMM yyyy");
  return `${format(from, "d MMM yyyy")} - ${format(to, "d MMM yyyy")}`;
}

export function resolveDateRange(
  preset: DatePreset,
  customFrom?: string,
  customTo?: string,
): DateRange {
  const today = new Date();
  let from = today;
  let to = today;

  switch (preset) {
    case "last7":
      from = addDays(today, -6);
      break;
    case "last30":
      from = addDays(today, -29);
      break;
    case "week":
      from = startOfWeek(today, { weekStartsOn: 1 });
      break;
    case "month":
      from = startOfMonth(today);
      break;
    case "lastMonth": {
      const lastMonth = subMonths(today, 1);
      from = startOfMonth(lastMonth);
      to = endOfMonth(lastMonth);
      break;
    }
    case "quarter":
      from = startOfQuarter(today);
      break;
    case "year":
      from = startOfYear(today);
      break;
    case "custom": {
      from = parseYmd(customFrom) ?? today;
      to = parseYmd(customTo) ?? today;
      break;
    }
    case "today":
    default:
      break;
  }

  if (from.getTime() > to.getTime()) {
    const swap = from;
    from = to;
    to = swap;
  }

  return { preset, from: ymd(from), to: ymd(to), label: rangeLabel(from, to) };
}

export function previousRange(range: DateRange): { from: string; to: string } {
  const days = diffDays(range.from, range.to) + 1;
  const prevTo = addDaysYmd(range.from, -1);
  const prevFrom = addDaysYmd(prevTo, -(days - 1));
  return { from: prevFrom, to: prevTo };
}

export type Granularity = "day" | "week" | "month" | "quarter";
export type ComparisonGranularity = "weekly" | "monthly" | "quarterly";

export interface Bucket {
  key: string;
  label: string;
  start: string;
  end: string;
}

export function comparisonToGranularity(value: ComparisonGranularity): Granularity {
  if (value === "weekly") return "week";
  if (value === "quarterly") return "quarter";
  return "month";
}

function bucketStart(date: Date, granularity: Granularity): Date {
  switch (granularity) {
    case "week":
      return startOfWeek(date, { weekStartsOn: 1 });
    case "month":
      return startOfMonth(date);
    case "quarter":
      return startOfQuarter(date);
    case "day":
    default:
      return date;
  }
}

function bucketLabel(date: Date, granularity: Granularity): string {
  switch (granularity) {
    case "week":
      return `W/c ${format(date, "d MMM")}`;
    case "month":
      return format(date, "MMM yy");
    case "quarter":
      return `Q${Math.floor(date.getMonth() / 3) + 1} ${format(date, "yy")}`;
    case "day":
    default:
      return format(date, "d MMM");
  }
}

function bucketKey(date: Date, granularity: Granularity): string {
  const start = bucketStart(date, granularity);
  if (granularity === "quarter") {
    return `${format(start, "yyyy")}-Q${Math.floor(start.getMonth() / 3) + 1}`;
  }
  return ymd(start);
}

export function bucketKeyForDate(value: unknown, granularity: Granularity): string | null {
  const date = parseYmd(value);
  if (!date) return null;
  return bucketKey(date, granularity);
}

export function buildBuckets(from: string, to: string, granularity: Granularity): Bucket[] {
  const start = parseYmd(from);
  const end = parseYmd(to);
  if (!start || !end) return [];
  const buckets = new Map<string, Bucket>();

  for (let cursor = start; cursor.getTime() <= end.getTime(); cursor = addDays(cursor, 1)) {
    const startDate = bucketStart(cursor, granularity);
    const key = bucketKey(cursor, granularity);
    const existing = buckets.get(key);
    if (existing) {
      existing.end = ymd(cursor);
    } else {
      const bucketStartYmd = ymd(startDate);
      buckets.set(key, {
        key,
        label: bucketLabel(startDate, granularity),
        start: bucketStartYmd < from ? from : bucketStartYmd,
        end: ymd(cursor),
      });
    }
  }

  return Array.from(buckets.values());
}

export function autoGranularity(from: string, to: string): Granularity {
  const days = diffDays(from, to) + 1;
  if (days <= 31) return "day";
  if (days <= 120) return "week";
  return "month";
}

export function fmtFull(value: number | null | undefined): string {
  const n = Math.round(Number(value ?? 0));
  return `${n < 0 ? "-" : ""}₹${Math.abs(n).toLocaleString("en-IN")}`;
}

export function fmtCompact(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 10000000) return `${sign}₹${(abs / 10000000).toFixed(2)}Cr`;
  if (abs >= 100000) return `${sign}₹${(abs / 100000).toFixed(1)}L`;
  if (abs >= 1000) return `${sign}₹${(abs / 1000).toFixed(1)}K`;
  return `${sign}₹${Math.round(abs).toLocaleString("en-IN")}`;
}

export function fmtQty(value: number | null | undefined): string {
  return Number(value ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

export function fmtPct(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  return `${value.toFixed(digits)}%`;
}

export function fmtDateShort(value: unknown): string {
  const date = parseYmd(value);
  return date ? format(date, "d MMM yyyy") : "-";
}

export function fmtDateTime(value: unknown): string {
  if (!value) return "Time unavailable";
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return "Time unavailable";
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function changePct(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export const NON_LIVE_INVOICE_STATUSES = new Set(["draft", "cancelled", "rejected"]);
export const NON_LIVE_PURCHASE_STATUSES = new Set(["draft", "cancelled"]);

export function isLiveInvoice(invoice: unknown): boolean {
  const status = str(pick(invoice, "status")).toLowerCase();
  return !NON_LIVE_INVOICE_STATUSES.has(status);
}

export function isLivePurchase(invoice: unknown): boolean {
  const status = str(pick(invoice, "status")).toLowerCase();
  return !NON_LIVE_PURCHASE_STATUSES.has(status);
}

export function invoiceDate(invoice: unknown): string {
  return str(
    pick(
      invoice,
      "issueDate",
      "issue_date",
      "invoiceDate",
      "invoice_date",
      "createdAt",
      "created_at",
    ),
  ).slice(0, 10);
}

export function invoicePaymentDate(invoice: unknown): string {
  return str(
    pick(
      invoice,
      "receiptDate",
      "receipt_date",
      "paidDate",
      "paid_date",
      "paymentDate",
      "payment_date",
    ),
  ).slice(0, 10);
}

export function purchaseDate(invoice: unknown): string {
  return str(
    pick(
      invoice,
      "issueDate",
      "issue_date",
      "receivedDate",
      "received_date",
      "createdAt",
      "created_at",
    ),
  ).slice(0, 10);
}

export function purchasePaymentDate(invoice: unknown): string {
  return str(pick(invoice, "paidDate", "paid_date", "paymentDate", "payment_date")).slice(0, 10);
}

export function invoiceValue(invoice: unknown): number {
  const amount = num(pick(invoice, "amount"));
  if (amount > 0) return amount;
  const grandTotal = num(pick(invoice, "grandTotal", "grand_total"));
  const advance = num(pick(invoice, "advanceDeducted", "advance_deducted"));
  return Math.max(0, grandTotal - advance);
}

export function purchaseValue(invoice: unknown): number {
  return (
    num(pick(invoice, "amount")) ||
    num(pick(invoice, "grandTotal", "grand_total")) ||
    num(pick(invoice, "subtotal"))
  );
}

export function invoiceReceived(invoice: unknown): number {
  const net = invoiceValue(invoice);
  const status = str(pick(invoice, "status")).toLowerCase();
  let received = Math.min(
    net,
    Math.max(0, num(pick(invoice, "amountReceived", "amount_received"))),
  );
  if (status === "paid" && received <= 0) received = net;
  return Math.min(net, received);
}

export function invoiceOutstanding(invoice: unknown): number {
  const credit = Math.max(0, num(pick(invoice, "creditApplied", "credit_applied")));
  return Math.max(0, invoiceValue(invoice) - invoiceReceived(invoice) - credit);
}

export function purchaseOutstanding(invoice: unknown): number {
  const balance = num(pick(invoice, "balanceDue", "balance_due"));
  if (balance > 0) return balance;
  const status = str(pick(invoice, "status")).toLowerCase();
  if (status === "paid") return 0;
  const net = purchaseValue(invoice);
  const paid = Math.max(0, num(pick(invoice, "amountPaid", "amount_paid")));
  const credit = Math.max(0, num(pick(invoice, "creditAdjusted", "credit_adjusted")));
  return Math.max(0, net - paid - credit);
}

export function purchasePaidAmount(invoice: unknown): number {
  const net = purchaseValue(invoice);
  const status = str(pick(invoice, "status")).toLowerCase();
  let paid = Math.min(net, Math.max(0, num(pick(invoice, "amountPaid", "amount_paid"))));
  if (status === "paid" && paid <= 0) paid = net;
  return Math.min(net, paid);
}

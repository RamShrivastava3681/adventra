// ===========================================================================
// TransactionFilters — shared filter bar for the transaction list pages
// (invoices, orders, GRN, quotations, dispatches, proformas, notes, advances,
// expenses). Provides four controls in one bar:
//   1. Search        — free-text match against page-configured fields
//   2. Status        — dropdown of every status (with counts), replaces chips
//   3. From / To     — date range on the document's main date
//   4. Arrange by    — sort by the dates that exist for that document type
//                      (created / issue / due …), newest or oldest first
// All filtering/sorting happens client-side; the component hands the filtered
// result to `children` so pages keep rendering their own table.
// ===========================================================================

import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";

export type TxSortField<T> = {
  /** Stable id, e.g. "created" — combined with "-asc"/"-desc" for the select. */
  value: string;
  /** Human label, e.g. "Created date". */
  label: string;
  /** Returns the row's date value for this field (YYYY-MM-DD or ISO). */
  get: (item: T) => string | null | undefined;
};

export type TxFiltersConfig<T> = {
  searchPlaceholder?: string;
  /** Return every searchable string for a row (numbers, debtor, supplier…). */
  search: (item: T) => Array<string | null | undefined>;
  /** Status dimension. Omit (or leave null) to hide the status dropdown. */
  statusField?: (item: T) => string | null | undefined;
  /** Label map for status values (falls back to the raw value). */
  statusLabel?: Record<string, string>;
  /** Preferred ordering of status values in the dropdown. */
  statusOrder?: string[];
  /** The document's main date — used by the From/To range filter. */
  dateField: (item: T) => string | null | undefined;
  /** Label for the main date, e.g. "Issue date". */
  dateLabel?: string;
  /** Dates available for sorting — each becomes newest-first + oldest-first. */
  sortFields: TxSortField<T>[];
  /** Default sort, e.g. "issue-desc". Defaults to first sort field, desc. */
  defaultSort?: string;
};

const inputCls =
  "w-full rounded-[10px] border border-border bg-input px-3 py-2 text-sm text-foreground shadow-xs outline-none transition-all placeholder:text-muted-foreground/60 focus:border-primary/60 focus:ring-[3px] focus:ring-primary/15";
const labelCls =
  "mb-1.5 block text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground";

export function TransactionFilters<T>({
  data,
  config,
  children,
}: {
  data: T[];
  config: TxFiltersConfig<T>;
  children: (filtered: T[]) => ReactNode;
}) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sort, setSort] = useState(
    config.defaultSort ?? `${config.sortFields[0]?.value ?? "created"}-desc`,
  );

  // Status options are derived from the data so every status that actually
  // exists shows up, with its count, in the configured order.
  const statusOptions = (() => {
    if (!config.statusField) return [];
    const counts = new Map<string, number>();
    for (const item of data) {
      const s = config.statusField(item);
      if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    const order = config.statusOrder ?? [];
    const known = order.filter((v) => counts.has(v));
    const rest = [...counts.keys()]
      .filter((v) => !order.includes(v))
      .sort((a, b) => a.localeCompare(b));
    return [...known, ...rest].map((v) => ({
      value: v,
      label: `${config.statusLabel?.[v] ?? v} (${counts.get(v)})`,
    }));
  })();

  const sortOptions = config.sortFields.flatMap((f) => [
    { value: `${f.value}-desc`, label: `${f.label} · newest first` },
    { value: `${f.value}-asc`, label: `${f.label} · oldest first` },
  ]);

  let filtered = data;
  const query = q.trim().toLowerCase();
  if (query) {
    filtered = filtered.filter((item) =>
      config.search(item).some((s) => (s ?? "").toString().toLowerCase().includes(query)),
    );
  }
  if (config.statusField && status !== "all") {
    filtered = filtered.filter((item) => config.statusField!(item) === status);
  }
  if (dateFrom || dateTo) {
    // Compare YYYY-MM-DD only — some dates arrive as full ISO timestamps
    // ("2026-09-10T08:30:00Z"), which would fail the inclusive "to" check
    // ("…T08:30:00Z" > "2026-09-10") and make the date filter look broken.
    filtered = filtered.filter((item) => {
      const d = String(config.dateField(item) ?? "").slice(0, 10);
      if (!d) return false;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
      return true;
    });
  }
  const [field, dir] = sort.split("-");
  const sf = config.sortFields.find((f) => f.value === field);
  if (sf) {
    const sign = dir === "asc" ? 1 : -1;
    filtered = [...filtered].sort((a, b) => {
      const av = sf.get(a) ?? "";
      const bv = sf.get(b) ?? "";
      return av.localeCompare(bv) * sign;
    });
  }

  const hasFilters = q !== "" || status !== "all" || dateFrom !== "" || dateTo !== "";

  const clear = () => {
    setQ("");
    setStatus("all");
    setDateFrom("");
    setDateTo("");
  };

  return (
    <div>
      <div className="toolbar shrink-0 overflow-x-auto">
        <div className="min-w-[220px] flex-1">
          <span className={labelCls}>Search</span>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              className={`${inputCls} pl-9`}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={config.searchPlaceholder ?? "Search…"}
            />
          </div>
        </div>

        {statusOptions.length > 0 && (
          <div className="w-52">
            <span className={labelCls}>Status</span>
            <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              {statusOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="w-44">
          <span className={labelCls}>
            {config.dateLabel ? `${config.dateLabel} · from` : "From"}
          </span>
          <input
            type="date"
            className={inputCls}
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
          />
        </div>

        <div className="w-44">
          <span className={labelCls}>{config.dateLabel ? `${config.dateLabel} · to` : "To"}</span>
          <input
            type="date"
            className={inputCls}
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
          />
        </div>

        <div className="w-56">
          <span className={labelCls}>Arrange by</span>
          <select className={inputCls} value={sort} onChange={(e) => setSort(e.target.value)}>
            {sortOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>

        {hasFilters && (
          <button
            onClick={clear}
            className="inline-flex items-center gap-1.5 rounded-[10px] border border-border bg-card px-3 py-2 text-xs font-semibold text-muted-foreground shadow-xs transition hover:-translate-y-px hover:border-destructive/50 hover:text-destructive hover:shadow-sm"
            title="Clear all filters"
          >
            <X className="h-3.5 w-3.5" /> Clear
          </button>
        )}
      </div>
      <div className="mt-4">{children(filtered)}</div>
    </div>
  );
}

export function TransactionPagination<T>({
  data,
  getKey,
  children,
}: {
  data: T[];
  getKey: (item: T) => string;
  children: (pageData: T[]) => ReactNode;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const dataKey = JSON.stringify(data.map(getKey));
  const totalPages = Math.max(1, Math.ceil(data.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageData = data.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => {
    setPage(1);
  }, [dataKey, pageSize]);

  return (
    <>
      {children(pageData)}
      <div className="mt-4 flex flex-col gap-3 border-t border-border pt-4 text-sm sm:flex-row sm:items-center sm:justify-between">
        <span className="text-muted-foreground">
          Showing {(safePage - 1) * pageSize + 1}–
          {Math.min(safePage * pageSize, data.length)} of {data.length}
        </span>
        <div className="flex items-center justify-between gap-3 sm:justify-end">
          <label className="flex items-center gap-2 text-muted-foreground">
            Rows
            <select
              value={pageSize}
              onChange={(event) => setPageSize(Number(event.target.value))}
              aria-label="Rows per page"
              className="rounded-md border border-border bg-card px-2 py-1 text-sm text-foreground"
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
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={safePage <= 1}
              aria-label="Previous page"
              className="rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="min-w-16 text-center text-xs text-muted-foreground">
              Page {safePage} of {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
              disabled={safePage >= totalPages}
              aria-label="Next page"
              className="rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export default TransactionFilters;

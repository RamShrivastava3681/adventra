import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const DEFAULT_PAGE_SIZE = 20;

export interface PaginationState<T> {
  page: number;
  setPage: (page: number) => void;
  totalPages: number;
  total: number;
  start: number;
  pageSize: number;
  pageRows: T[];
}

/**
 * Client-side pagination for a list that is already in memory.
 * Pass the filters/search/tab that shape `rows` as `resetKey`: when it changes the list goes back to page 1.
 * If the list shrinks (refetch, row removed) the page is clamped instead of showing an empty page.
 */
export function usePagination<T>(rows: readonly T[] | null | undefined, pageSize = DEFAULT_PAGE_SIZE, resetKey?: unknown): PaginationState<T> {
  const list = rows ?? [];
  const [page, setPage] = useState(1);
  const key = typeof resetKey === "object" && resetKey !== null ? JSON.stringify(resetKey) : resetKey;
  useEffect(() => setPage(1), [key]);
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), totalPages);
  const start = (current - 1) * pageSize;
  return { page: current, setPage, totalPages, total, start, pageSize, pageRows: list.slice(start, start + pageSize) };
}

/** Page numbers to show: first, last, and a window around the current page, with null for a gap. */
function pageWindow(page: number, totalPages: number): (number | null)[] {
  const pages = new Set([1, totalPages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= totalPages));
  const sorted = [...pages].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push(null);
    out.push(p);
  });
  return out;
}

export function TablePagination<T>({
  pagination,
  label = "rows",
  className,
}: {
  pagination: PaginationState<T>;
  /** What the rows are, for the "Showing 1–20 of 120 orders" line. */
  label?: string;
  className?: string;
}) {
  const { page, setPage, totalPages, total, start, pageRows } = pagination;
  if (total === 0) return null;
  const nav = (disabled: boolean) =>
    cn(buttonVariants({ variant: "ghost", size: "sm" }), "gap-1 px-2", disabled && "pointer-events-none opacity-40");
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 px-1 py-2", className)}>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Showing {start + 1}–{start + pageRows.length} of {total} {label}
      </p>
      {totalPages > 1 && (
        <nav aria-label="Pagination" className="flex items-center gap-1">
          <button type="button" className={nav(page <= 1)} disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">
            <ChevronLeft className="h-4 w-4" />
            <span className="hidden sm:inline">Previous</span>
          </button>
          {pageWindow(page, totalPages).map((p, i) =>
            p === null ? (
              <span key={`gap-${i}`} className="px-1 text-xs text-slate-400" aria-hidden>
                …
              </span>
            ) : (
              <button
                key={p}
                type="button"
                aria-label={`Page ${p}`}
                aria-current={p === page ? "page" : undefined}
                onClick={() => setPage(p)}
                className={cn(buttonVariants({ variant: p === page ? "outline" : "ghost", size: "sm" }), "h-8 min-w-8 px-2")}
              >
                {p}
              </button>
            ),
          )}
          <button
            type="button"
            className={nav(page >= totalPages)}
            disabled={page >= totalPages}
            onClick={() => setPage(page + 1)}
            aria-label="Next page"
          >
            <span className="hidden sm:inline">Next</span>
            <ChevronRight className="h-4 w-4" />
          </button>
        </nav>
      )}
    </div>
  );
}

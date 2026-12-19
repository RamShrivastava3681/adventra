import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { toast } from "sonner";

export const recordViewSearch = (search: Record<string, unknown>): { view?: string } => ({
  view: typeof search.view === "string" ? search.view : undefined,
});

/** Open a source record once the query finishes. Embedded workbench tabs must
 * not consume the host page's search params or reopen a drawer on refetch. */
export function useReportRecord<T extends { id: string }>(
  path: string,
  rows: readonly T[] | undefined,
  open: (row: T) => void,
) {
  const navigate = useNavigate();
  const location = useLocation();
  const id = location.pathname === path ? recordViewSearch(location.search).view : undefined;
  useEffect(() => {
    if (!id || !rows) return;
    const record = rows.find((row) => row.id === id);
    if (record) open(record);
    else toast.error("This source record is no longer available.");
    void navigate({ to: path, search: {}, replace: true });
  }, [id, rows, open, navigate, path]);
}

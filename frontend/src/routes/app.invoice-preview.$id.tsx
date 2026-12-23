import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import api from "@/lib/api-client";
import { ArrowLeft, Download, Loader2, Printer } from "lucide-react";

const API_URL = import.meta.env.VITE_API_URL || "/api";

export const Route = createFileRoute("/app/invoice-preview/$id")({
  component: PreviewPage,
});

/**
 * Invoice preview renders the server-generated Tally-style tax-invoice PDF
 * only (no HTML replica) — the same document the Download button produces.
 */
function PreviewPage() {
  const { id } = Route.useParams();
  const [downloading, setDownloading] = useState(false);

  const invQ = useQuery({
    queryKey: ["invoice-preview", id],
    queryFn: async () => api.invoices.get(id),
  });

  // Fetched rather than linked, so a refused PDF shows its reason instead of raw JSON.
  const pdfQ = useQuery({
    queryKey: ["invoice-preview-pdf", id],
    enabled: Boolean(invQ.data),
    retry: false,
    queryFn: async () => {
      const res = await fetch(`${API_URL}/invoices/${id}/pdf`, { credentials: "include" });
      if (!res.ok) {
        const err: any = await res.json().catch(() => ({}));
        throw new Error(err.error || "Could not load the PDF preview.");
      }
      return res.blob();
    },
  });
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!pdfQ.data) return setPdfUrl(null);
    const url = URL.createObjectURL(pdfQ.data);
    setPdfUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pdfQ.data]);

  const number = (invQ.data as any)?.invoice_number ?? "invoice";

  const download = async () => {
    setDownloading(true);
    try {
      await api.invoices.downloadPdf(id, String(number));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not download PDF");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-muted/30">
      {/* Toolbar */}
      <div className="sticky top-0 z-10 border-b border-border bg-card/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <Link
            to="/app/invoices"
            className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" /> Back
          </Link>
          <div className="text-xs uppercase tracking-widest text-muted-foreground">
            Tax invoice · {invQ.isLoading ? "loading…" : String(number)}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 rounded-md border border-border px-4 py-2 text-sm"
            >
              <Printer className="h-4 w-4" /> Print
            </button>
            <button
              onClick={download}
              disabled={downloading}
              className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md disabled:opacity-60"
            >
              {downloading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              Download PDF
            </button>
          </div>
        </div>
      </div>

      {/* PDF frame */}
      <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        {invQ.isLoading ? (
          <div className="grid min-h-[60vh] place-items-center text-sm text-muted-foreground">
            Loading invoice…
          </div>
        ) : !invQ.data ? (
          <div className="grid min-h-[60vh] place-items-center text-sm text-muted-foreground">
            Invoice not found.
          </div>
        ) : pdfQ.isError ? (
          <div className="grid min-h-[60vh] place-items-center px-6 text-center text-sm text-muted-foreground">
            {pdfQ.error.message}
          </div>
        ) : !pdfUrl ? (
          <div className="grid min-h-[60vh] place-items-center text-sm text-muted-foreground">
            Loading PDF…
          </div>
        ) : (
          <iframe
            title={`Invoice ${String(number)}`}
            src={pdfUrl}
            className="h-[80vh] w-full rounded-lg border border-border bg-white shadow-2xl"
          />
        )}
      </div>
    </div>
  );
}

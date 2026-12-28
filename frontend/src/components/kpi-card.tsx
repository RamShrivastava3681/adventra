import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";

export type KpiTone = "neutral" | "blue" | "green" | "amber" | "red" | "violet";

const ICON: Record<KpiTone, string> = {
  neutral: "bg-slate-100 text-slate-600 dark:bg-slate-500/20 dark:text-slate-300",
  blue: "bg-sem-info/10 text-sem-info dark:bg-sem-info/15",
  green: "bg-sem-success/10 text-sem-success dark:bg-sem-success/15",
  amber: "bg-sem-attention/10 text-sem-attention dark:bg-sem-attention/15",
  red: "bg-sem-critical/10 text-sem-critical dark:bg-sem-critical/15",
  violet: "bg-violet-500/10 text-violet-600 dark:bg-violet-500/20 dark:text-violet-300",
};

/** "0", "₹0", "₹0.00": nothing is waiting, so the card should not raise an alarm. */
function isZero(value: ReactNode): boolean {
  if (typeof value === "number") return value === 0;
  return typeof value === "string" && /\d/.test(value) && !/[1-9]/.test(value);
}

/**
 * The one KPI card used across the app: name and icon on top, the number, then
 * a line that says what the number counts. Red cards are tinted only when the
 * number is not zero, so colour always means "look at this".
 */
export function KpiCard({
  label,
  value,
  unit,
  hint,
  icon,
  tone = "neutral",
  active = false,
  loading = false,
  footer,
  id,
  className,
  onClick,
}: {
  label: string;
  value: ReactNode;
  /** Small text after the number, e.g. "/ 20 SKUs". */
  unit?: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  tone?: KpiTone;
  /** Selected, when the card also works as a filter. */
  active?: boolean;
  /** Show a placeholder until the data arrives, never a misleading 0. */
  loading?: boolean;
  /** Replaces the hint line when a card needs more, e.g. a trend. */
  footer?: ReactNode;
  id?: string;
  className?: string;
  onClick?: () => void;
}) {
  const alert = tone === "red" && !loading && !isZero(value);
  const quiet = (tone === "red" || tone === "amber") && !loading && isZero(value);
  const shell = cn(
    "group flex h-full w-full min-w-0 flex-col rounded-2xl border bg-card p-4 text-left shadow-[var(--shadow-sm)] sm:p-5",
    alert ? "border-sem-critical/30 bg-sem-critical/[0.04]" : "border-border",
    active && "border-primary ring-2 ring-primary/20",
    onClick &&
      "cursor-pointer transition hover:border-primary/40 hover:shadow-[var(--shadow-md)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
    className,
  );
  const body = (
    <>
      <span className="flex min-h-10 w-full items-start justify-between gap-2">
        <span className="pt-0.5 text-[13px] font-medium leading-snug text-foreground/75">{label}</span>
        {icon ? (
          <span
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl [&_svg]:h-[18px] [&_svg]:w-[18px]",
              ICON[quiet ? "neutral" : tone],
            )}
            aria-hidden
          >
            {icon}
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          "mt-1.5 block font-sans font-semibold leading-tight tracking-[-0.02em] tabular-nums [overflow-wrap:anywhere]",
          // Long rupee amounts must stay on one line in a two-column phone grid.
          typeof value === "string" && value.length > 7
            ? "text-[17px] leading-[30px] sm:text-[24px] sm:leading-tight xl:text-[28px]"
            : "text-[24px] sm:text-[28px]",
          alert ? "text-sem-critical" : "text-foreground",
        )}
      >
        {loading ? (
          <span className="my-1 block h-7 w-20 animate-pulse rounded-md bg-muted" aria-label="Loading" />
        ) : (
          <>
            {value}
            {unit ? (
              <span className="ml-1.5 text-[13px] font-medium tracking-normal text-muted-foreground">{unit}</span>
            ) : null}
          </>
        )}
      </span>
      {footer || hint ? (
        <span className="mt-auto block w-full pt-3">
          <span className="flex items-end justify-between gap-2 border-t border-border/70 pt-2.5 text-xs leading-snug text-muted-foreground">
            {footer ?? <span className="min-w-0">{hint}</span>}
            {onClick ? (
              <ArrowUpRight
                className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition group-hover:text-primary"
                aria-hidden
              />
            ) : null}
          </span>
        </span>
      ) : null}
    </>
  );
  return onClick ? (
    <button type="button" id={id} onClick={onClick} aria-pressed={active || undefined} className={shell}>
      {body}
    </button>
  ) : (
    <div id={id} className={shell}>
      {body}
    </div>
  );
}

import { Link } from "@tanstack/react-router";

type PipelineCounterProps =
  | {
      label: string;
      value: number;
      to: "/app/sales-orders";
      search?: { pipeline?: "confirmed" | "ready_to_dispatch" };
    }
  | {
      label: string;
      value: number;
      to: "/app/invoices";
      search?: { status?: string };
    };

export function PipelineCounter(props: PipelineCounterProps) {
  const content = (
    <>
      <span className="block truncate text-xs font-medium text-muted-foreground">
        {props.label}
      </span>
      <span className="num mt-1 block text-lg font-semibold text-foreground">{props.value}</span>
    </>
  );
  const className =
    "block min-w-0 rounded-xl border border-border px-3 py-2.5 transition hover:border-primary/30 hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2";

  if (props.to === "/app/sales-orders") {
    return (
      <Link to="/app/sales-orders" search={props.search} className={className}>
        {content}
      </Link>
    );
  }
  return (
    <Link to="/app/invoices" search={props.search} className={className}>
      {content}
    </Link>
  );
}

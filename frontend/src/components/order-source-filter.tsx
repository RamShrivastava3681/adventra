import { useMemo } from "react";

/** "channel:<name>" narrows to one marketplace, e.g. "channel:Amazon". */
export type OrderSource = "all" | "b2b" | "marketplace" | `channel:${string}`;

type SourcedOrder = { channel?: string | null };

function channelOf(order: SourcedOrder): string {
  return order.channel?.trim() ?? "";
}

/** B2B orders are entered in WhizUnik; marketplace orders carry the channel they came from. */
export function matchesOrderSource(order: SourcedOrder, source: OrderSource): boolean {
  const channel = channelOf(order);
  if (source === "all") return true;
  if (source === "b2b") return !channel;
  if (source === "marketplace") return channel !== "";
  return channel === source.slice("channel:".length);
}

export function OrderSourceFilter({
  orders,
  value,
  onChange,
}: {
  orders: SourcedOrder[];
  value: OrderSource;
  onChange: (source: OrderSource) => void;
}) {
  const options = useMemo(() => {
    const channelCounts = new Map<string, number>();
    let b2b = 0;
    for (const order of orders) {
      const channel = channelOf(order);
      if (!channel) {
        b2b += 1;
        continue;
      }
      channelCounts.set(channel, (channelCounts.get(channel) ?? 0) + 1);
    }
    // Keep a selected marketplace visible even after its last order leaves the list.
    if (value.startsWith("channel:")) {
      const selected = value.slice("channel:".length);
      if (!channelCounts.has(selected)) channelCounts.set(selected, 0);
    }
    const marketplaceTotal = orders.length - b2b;
    return [
      { value: "all" as OrderSource, label: "All", count: orders.length },
      { value: "b2b" as OrderSource, label: "B2B", count: b2b },
      { value: "marketplace" as OrderSource, label: "Marketplace", count: marketplaceTotal },
      ...[...channelCounts.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([channel, count]) => ({ value: `channel:${channel}` as OrderSource, label: channel, count })),
    ];
  }, [orders, value]);

  return (
    <div role="group" aria-label="Order source" className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">Source</span>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition ${
              active
                ? "border-primary bg-primary/10 text-primary"
                : "border-border text-muted-foreground hover:text-foreground"
            }`}
          >
            {option.label}
            <span className={`rounded-full px-1.5 text-[10px] ${active ? "bg-primary/15" : "bg-muted"}`}>{option.count}</span>
          </button>
        );
      })}
    </div>
  );
}

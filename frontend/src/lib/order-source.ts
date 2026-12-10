/** "channel:<name>" narrows to one marketplace, e.g. "channel:Amazon". */
export type OrderSource = "all" | "b2b" | "marketplace" | `channel:${string}`;

export type SourcedOrder = { channel?: string | null };

export function channelOf(order: SourcedOrder): string {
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

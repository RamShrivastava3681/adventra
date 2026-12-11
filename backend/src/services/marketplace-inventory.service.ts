/**
 * Shared inventory view for marketplace orders (plan v1.3 §15): available, reserved,
 * damaged and returned quantities per product, taken from the same stock ledger and
 * reservation engine every sales channel uses, plus the queue of inventory updates for
 * the other connected channels.
 */
import * as Locations from "../models/stock-location.js";
import * as StockMovement from "../models/stock-movement.js";
import { listChannelUpdates } from "../models/inventory-channel-update.js";
import { availableStockByProduct } from "./stock-availability.js";

const isQuarantine = (location: { name: string }) => /quarantine|damaged|inspection/i.test(location.name);

export async function sharedInventorySummary(clientId: string) {
  const locations = (await Locations.list(clientId)).filter((l) => l.clientId === clientId && l.status === "active");
  const quarantine = new Set(locations.filter(isQuarantine).map((l) => l.id));
  const rows = new Map<string, { productId: string; sku: string | null; name: string; available: number; reserved: number; damaged: number; returned: number }>();
  const row = (productId: string) => {
    if (!rows.has(productId)) rows.set(productId, { productId, sku: null, name: productId, available: 0, reserved: 0, damaged: 0, returned: 0 });
    return rows.get(productId)!;
  };
  for (const location of locations) {
    if (quarantine.has(location.id) || location.locationType === "transit") continue;
    const { reserved, available } = await availableStockByProduct(clientId, location.id);
    for (const [productId, quantity] of available) row(productId).available += quantity;
    for (const [productId, quantity] of reserved) row(productId).reserved += quantity;
  }
  for (const movement of await StockMovement.list(clientId)) {
    if (!movement.productId || movement.status !== "confirmed") continue;
    const entry = row(movement.productId);
    entry.sku = entry.sku ?? movement.sku;
    if (entry.name === movement.productId) entry.name = movement.itemName;
    // Damaged stock is whatever sits in a quarantine location; it is never part of the available quantity.
    if (movement.direction === "in" && quarantine.has(movement.destinationLocationId ?? "")) entry.damaged += movement.quantity;
    if (movement.direction === "out" && quarantine.has(movement.sourceLocationId ?? "")) entry.damaged -= movement.quantity;
    if (movement.direction === "in" && movement.dispatchType === "customer_return" && !quarantine.has(movement.destinationLocationId ?? "")) {
      entry.returned += movement.quantity;
    }
  }
  const products = [...rows.values()]
    .filter((entry) => entry.available || entry.reserved || entry.damaged || entry.returned)
    .sort((a, b) => String(a.sku ?? a.name).localeCompare(String(b.sku ?? b.name)));
  return { products, channelQueue: await listChannelUpdates(clientId, 50) };
}

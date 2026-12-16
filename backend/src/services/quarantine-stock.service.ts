/**
 * Damaged stock held in the returns quarantine location: write it off, or
 * release it back to a sellable warehouse after repair / re-inspection.
 * Both are confirmed stock movements written in one transaction, never more
 * than the quarantine actually holds.
 */
import { randomUUID } from "node:crypto";
import * as db from "../dynamodb.js";
import * as Locations from "../models/stock-location.js";
import * as Product from "../models/product.js";
import { buildMovement } from "../models/stock-movement.js";
import { stockBalanceByProduct } from "./stock-availability.js";
import { MarketplaceConflict } from "./marketplace-order-store.js";

export const QUARANTINE_NAME = /quarantine|damaged|inspection/i;
const guardPk = (clientId: string) => `QUARANTINE_GUARD#${clientId}`;

export type QuarantineAction = "write_off" | "release";

/** Quarantine locations in scope (undefined = whole shared database). Each belongs to the client that owns it. */
export async function quarantineLocations(scope?: string) {
  return (await Locations.list(scope)).filter((l) => l.status === "active" && QUARANTINE_NAME.test(l.name));
}

/** What each quarantine location holds, per product (only products with stock). */
export async function quarantineStock(scope?: string) {
  const out: { locationId: string; locationName: string; clientId: string; productId: string; quantity: number }[] = [];
  for (const loc of await quarantineLocations(scope)) {
    for (const [productId, quantity] of await stockBalanceByProduct(loc.clientId, loc.id)) {
      if (quantity > 0) out.push({ locationId: loc.id, locationName: loc.name, clientId: loc.clientId, productId, quantity });
    }
  }
  return out;
}

export async function resolveQuarantineStock(
  input: { locationId: string; productId: string; quantity: number; action: QuarantineAction; note: string; targetLocationId?: string | null },
  actor: { id: string; email: string | null },
) {
  const quantity = Number(input.quantity);
  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new MarketplaceConflict("Quantity must be a whole number above zero");
  if (input.action !== "write_off" && input.action !== "release") throw new MarketplaceConflict("Action must be write_off or release");
  const note = String(input.note ?? "").trim().slice(0, 500);
  if (!note) throw new MarketplaceConflict("Add a note: why the stock is written off or released");

  const quarantine = await Locations.get(input.locationId).catch(() => null);
  if (!quarantine || quarantine.status !== "active" || !QUARANTINE_NAME.test(quarantine.name)) throw new MarketplaceConflict("Choose a quarantine location");
  const clientId = quarantine.clientId;
  const locations = await Locations.list(clientId);
  let target: (typeof locations)[number] | undefined;
  if (input.action === "release") {
    const sellable = locations.filter((l) => l.clientId === clientId && l.status === "active" && !QUARANTINE_NAME.test(l.name) && l.locationType !== "transit");
    target = input.targetLocationId
      ? sellable.find((l) => l.id === input.targetLocationId)
      : sellable.find((l) => l.locationType === "central_warehouse") ?? sellable[0];
    if (!target) throw new MarketplaceConflict("Choose an active sellable warehouse to release the stock to");
  }
  const product = await Product.get(input.productId);
  if (!product || (product as any).clientId !== clientId) throw new MarketplaceConflict("Product not found");

  for (let attempt = 0; attempt < 4; attempt++) {
    // The guard row serialises changes to one product's quarantine stock.
    const guard = await db.getItem(guardPk(clientId), `${quarantine.id}#${product.id}`, true);
    const held = (await stockBalanceByProduct(clientId, quarantine.id)).get(product.id) ?? 0;
    if (quantity > held) throw new MarketplaceConflict(`Only ${held} unit(s) of ${product.sku ?? product.name} are in ${quarantine.name}`);
    const now = new Date().toISOString();
    const base = { clientId, productId: product.id, sku: product.sku ?? null, itemName: product.name, unit: (product as any).unit || "unit",
      quantity, status: "confirmed" as const, createdById: actor.id, createdByName: actor.email, confirmedById: actor.id,
      confirmedByName: actor.email, confirmedAt: now, linkedDocumentType: "Quarantine" };
    const ref = `QRN-${randomUUID().slice(0, 8).toUpperCase()}`;
    const movements = input.action === "write_off"
      ? [buildMovement({ ...base, direction: "out", sourceLocationId: quarantine.id, warehouse: quarantine.name,
          reason: "Damage", linkedDocumentNumber: ref, notes: `Written off from ${quarantine.name}: ${note}` } as any, randomUUID(), now)]
      : [buildMovement({ ...base, direction: "out", sourceLocationId: quarantine.id, warehouse: quarantine.name,
          reason: "Stock transfer", linkedDocumentNumber: ref, notes: `Released from ${quarantine.name} to ${target!.name}: ${note}` } as any, randomUUID(), now),
         buildMovement({ ...base, direction: "in", destinationLocationId: target!.id, warehouse: target!.name,
          reason: "Stock transfer", linkedDocumentNumber: ref, notes: `Released from ${quarantine.name} after re-inspection: ${note}` } as any, randomUUID(), now)];
    const saved = await db.transactReplacements([
      { item: { pk: guardPk(clientId), sk: `${quarantine.id}#${product.id}`, entityType: "QuarantineGuard", clientId,
          revision: randomUUID(), updatedAt: now }, expected: guard ? { revision: String(guard.revision) } : null },
      ...movements.map((item) => ({ item, expected: null })),
    ]);
    if (saved) return { reference: ref, action: input.action, quantity, product: { id: product.id, sku: product.sku, name: product.name },
      from: { id: quarantine.id, name: quarantine.name }, to: target ? { id: target.id, name: target.name } : null,
      remainingInQuarantine: held - quantity, movementIds: movements.map((m) => m.id) };
  }
  throw new MarketplaceConflict("Quarantine stock changed while saving. Refresh and retry.");
}

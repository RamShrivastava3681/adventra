/**
 * Set the stock of one SKU on Flipkart from WhizUnik. Someone chooses the quantity on the Flipkart dashboard;
 * nothing here runs on a schedule. Needs FLIPKART_ENABLE_WRITES and FLIPKART_ENABLE_INVENTORY_WRITE.
 */
import { config } from "../config.js";
import * as FlipkartApi from "./flipkart-api.service.js";
import * as FlipkartListings from "../models/marketplace-flipkart-listing.js";

const MAX_QUANTITY = 99999;

export class FlipkartStockError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export interface FlipkartStockResult { sku: string; locationId: string; previous: number; quantity: number; warning: string | null }

export async function updateFlipkartStock(clientId: string, input: { sku?: unknown; locationId?: unknown; quantity?: unknown }): Promise<FlipkartStockResult> {
  const { enableWrites, enableInventoryWrite } = config.flipkart;
  if (!enableWrites || !enableInventoryWrite) {
    throw new FlipkartStockError("Flipkart stock updates are switched off on the server. Change the stock on Flipkart Seller Hub.", 403);
  }
  const sku = String(input.sku ?? "").trim();
  const quantity = input.quantity;
  if (!sku) throw new FlipkartStockError("Choose a SKU");
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY) {
    throw new FlipkartStockError(`Enter a whole number from 0 to ${MAX_QUANTITY}`);
  }
  const stored = (await FlipkartListings.listFromApi(clientId)).find((row) => row.sku === sku);
  if (!stored) throw new FlipkartStockError(`${sku} is not in the Flipkart listings read so far`, 404);

  // Read the listing now: its product id, locations and stock can have changed since the last sync.
  const [live] = (await FlipkartApi.listingsBySku([sku])).listings;
  if (!live?.fsn) throw new FlipkartStockError(`Flipkart has no listing for ${sku}`, 404);
  if (live.fulfillmentProfile === "FBF") throw new FlipkartStockError("Flipkart manages the stock of this listing (FBF); it cannot be changed here", 409);
  const enabled = live.locations.filter((loc) => loc.status === "ENABLED");
  const wanted = String(input.locationId ?? "").trim();
  const location = wanted ? enabled.find((loc) => loc.id === wanted) : enabled.length === 1 ? enabled[0] : undefined;
  if (!location) throw new FlipkartStockError(wanted ? "This location is not enabled for the SKU on Flipkart" : "Choose the Flipkart location to update");

  const sent = await FlipkartApi.updateListingStock({ sku, fsn: live.fsn, locationId: location.id, quantity });
  if (!sent.ok) throw new FlipkartApi.FlipkartApiError(`Flipkart did not update ${sku}: ${sent.message}`, 0);

  // Show the accepted quantity at once; the next listings sync reads Flipkart's own figure again.
  const locations = live.locations.map((loc) => (loc.id === location.id ? { ...loc, inventory: quantity } : loc));
  await FlipkartListings.upsertFromApi({ ...stored, fsn: live.fsn, listingStatus: live.status, locations,
    stockCount: locations.filter((loc) => loc.status === "ENABLED").reduce((sum, loc) => sum + loc.inventory, 0) }, stored)
    .catch((err) => console.error(`  ⚠ Flipkart stock of ${sku} was updated but not saved locally:`, err?.message ?? err));
  return { sku, locationId: location.id, previous: location.inventory, quantity, warning: sent.message };
}

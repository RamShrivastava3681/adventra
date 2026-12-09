/**
 * Marketplace demo data for walkthroughs on the normal screens: demo catalogue
 * products, opening stock, Amazon SKU mappings and 25 labelled DEMO sales orders
 * (5 each for Amazon, Flipkart, Myntra, AJIO and Shopify) at warehouse_pending.
 *
 * Every record has a deterministic key and `demoSeed: DEMO_SEED`, so a re-run never
 * duplicates and `remove` deletes exactly what was created, plus the records the
 * warehouse/finance demo flow wrote for those orders (holds, dispatch notes,
 * stock-outs, timeline entries). Writes happen only when `apply` is true.
 * CLI: scripts/seed-marketplace-demo.ts.
 */
import * as db from "../dynamodb.js";
import * as Product from "../models/product.js";
import * as StockLocation from "../models/stock-location.js";
import * as SkuMapping from "../models/marketplace-amazon-sku-mapping.js";
import { buildMovement } from "../models/stock-movement.js";
import { buildSalesOrder, type GoodsSalesOrder, type GoodsSalesOrderLine } from "../models/goods-sales-order.js";
import { DEMO_CHANNEL_CODES } from "./marketplace-warehouse.service.js";
import { marketplaceHoldsPk } from "./stock-availability.js";

export const DEMO_SEED = "marketplace-demo-v1";
const ID = "demo-mkt-v1";
/** Opening stock per product: far more than the 25 demo orders can use. */
export const DEMO_OPENING_QTY = 100;

interface DemoProduct {
  key: string; sku: string; name: string; brand: string; category: string; color: string; size: string;
  unit: string; hsn: string; gstRate: number; mrp: number; price: number;
}

// GST: apparel and footwear up to Rs. 2,500 a piece at 5%, above that 18%.
export const DEMO_PRODUCTS: DemoProduct[] = [
  { key: "tee-blk-m", sku: "DEMO-TEE-BLK-M", name: "Cotton Crew Neck T-Shirt", brand: "Adventra", category: "T-Shirts", color: "Black", size: "M", unit: "piece", hsn: "6109", gstRate: 5, mrp: 999, price: 699 },
  { key: "tee-wht-l", sku: "DEMO-TEE-WHT-L", name: "Cotton Crew Neck T-Shirt", brand: "Adventra", category: "T-Shirts", color: "White", size: "L", unit: "piece", hsn: "6109", gstRate: 5, mrp: 999, price: 699 },
  { key: "polo-nvy-l", sku: "DEMO-POLO-NVY-L", name: "Pique Polo T-Shirt", brand: "Adventra", category: "T-Shirts", color: "Navy Blue", size: "L", unit: "piece", hsn: "6105", gstRate: 5, mrp: 1499, price: 999 },
  { key: "shirt-oxf-blu-40", sku: "DEMO-SHIRT-OXF-BLU-40", name: "Oxford Cotton Shirt", brand: "Adventra", category: "Shirts", color: "Light Blue", size: "40", unit: "piece", hsn: "6205", gstRate: 5, mrp: 1899, price: 1299 },
  { key: "jeans-slm-ind-32", sku: "DEMO-JEANS-SLM-IND-32", name: "Slim Fit Stretch Jeans", brand: "Adventra", category: "Jeans", color: "Indigo", size: "32", unit: "piece", hsn: "6203", gstRate: 5, mrp: 2499, price: 1799 },
  { key: "jog-gry-m", sku: "DEMO-JOG-GRY-M", name: "Fleece Jogger Pants", brand: "Adventra", category: "Trackpants", color: "Grey Melange", size: "M", unit: "piece", hsn: "6103", gstRate: 5, mrp: 1299, price: 899 },
  { key: "snkr-wht-uk8", sku: "DEMO-SNKR-WHT-UK8", name: "Canvas Low-Top Sneakers", brand: "Adventra", category: "Footwear", color: "White", size: "UK 8", unit: "pair", hsn: "6404", gstRate: 5, mrp: 2299, price: 1599 },
  { key: "run-blk-uk9", sku: "DEMO-RUN-BLK-UK9", name: "Lightweight Running Shoes", brand: "Adventra", category: "Footwear", color: "Black", size: "UK 9", unit: "pair", hsn: "6404", gstRate: 18, mrp: 3999, price: 2799 },
];

export const DEMO_SEED_CHANNELS = ["Amazon", "Flipkart", "Myntra", "AJIO", "Shopify"] as const;

const ADDRESSES = [
  { line: "Flat 12B, Sea Breeze Apartments, Hill Road, Bandra West", city: "Mumbai", state: "Maharashtra", pin: "400050" },
  { line: "45, 12th Main Road, HAL 2nd Stage, Indiranagar", city: "Bengaluru", state: "Karnataka", pin: "560038" },
  { line: "C-214, Defence Colony", city: "New Delhi", state: "Delhi", pin: "110024" },
  { line: "Plot 88, Road No. 36, Jubilee Hills", city: "Hyderabad", state: "Telangana", pin: "500033" },
  { line: "7, Second Avenue, Anna Nagar", city: "Chennai", state: "Tamil Nadu", pin: "600040" },
  { line: "B-302, Kumar Pacific, Kalyani Nagar", city: "Pune", state: "Maharashtra", pin: "411006" },
  { line: "22/1, Ballygunge Circular Road", city: "Kolkata", state: "West Bengal", pin: "700019" },
  { line: "11, Shivalik Bungalows, Satellite", city: "Ahmedabad", state: "Gujarat", pin: "380015" },
  { line: "C-9, Bhagat Singh Marg, C-Scheme", city: "Jaipur", state: "Rajasthan", pin: "302001" },
  { line: "3/45, Vipul Khand, Gomti Nagar", city: "Lucknow", state: "Uttar Pradesh", pin: "226010" },
  { line: "Door 41/1520, Panampilly Nagar", city: "Kochi", state: "Kerala", pin: "682036" },
  { line: "House 1120, Sector 21-B", city: "Chandigarh", state: "Chandigarh", pin: "160022" },
  { line: "58, Scheme No. 54, Vijay Nagar", city: "Indore", state: "Madhya Pradesh", pin: "452010" },
  { line: "Tower 4, Flat 901, DLF Phase 5", city: "Gurugram", state: "Haryana", pin: "122002" },
  { line: "Plot 230, Saheed Nagar", city: "Bhubaneswar", state: "Odisha", pin: "751007" },
];

function externalOrderId(channel: string, n: number) {
  const nn = String(n).padStart(2, "0");
  switch (channel) {
    case "Amazon": return `DEMO-171-83505${nn}-44702${nn}`;
    case "Flipkart": return `DEMO-OD33417${nn}5578`;
    case "Myntra": return `DEMO-MYN-119033${nn}`;
    case "AJIO": return `DEMO-FN588404${nn}`;
    default: return `DEMO-SH-10${nn}`;
  }
}

/** Amazon seller SKU for a demo product: DEMO-TEE-BLK-M → DEMO-AMZ-TEE-BLK-M. */
export const demoAmazonSku = (sku: string) => sku.replace(/^DEMO-/, "DEMO-AMZ-");

const productId = (p: DemoProduct) => `${ID}-prod-${p.key}`;
const soId = (channel: string, n: number) => `${ID}-so-${DEMO_CHANNEL_CODES[channel].toLowerCase()}-${String(n).padStart(3, "0")}`;

export interface SeedRecord { kind: string; label: string; item: Record<string, any> }
export interface SeedOptions { clientId: string; apply?: boolean; remove?: boolean; log?: (line: string) => void; now?: string }

function productRecord(p: DemoProduct, clientId: string, now: string): Record<string, any> {
  const id = productId(p);
  return {
    pk: `PRODUCT#${id}`, sk: `PRODUCT#${id}`, gsi1pk: `CLIENT#${clientId}`, gsi1sk: `Product#${now}`,
    gsi2pk: "Product", gsi2sk: `Product#${id}`, entityType: "Product", id, clientId,
    parentId: null, skuLevel: null, categoryMasterId: null, genderMasterId: null, colorMasterId: null, sizeMasterId: null,
    sizeSystem: p.unit === "pair" ? "UK" : null, sku: p.sku, name: p.name,
    description: `DEMO catalogue item for the marketplace walkthrough (${p.color}, ${p.size}).`,
    category: p.category, subcategory: null, gender: "Unisex", brand: p.brand, size: p.size, color: p.color,
    model: p.sku, unitOfMeasure: p.unit, season: "all", barcode: null, barcodeType: null, unitsPerCarton: null,
    unitPrice: p.price, unitCost: Math.round(p.price * 0.55), mrp: p.mrp, ecommercePrice: p.price,
    retailerPrice: null, distributorPrice: null, flexiblePrice: null, minimumGrossMarginPercentage: null,
    reorderLevel: 0, maxStock: 0, leadTimeDays: 30, safetyStockDays: 30, supplierId: null, supplierProductCode: null,
    minimumOrderQuantity: null, orderMultiple: null, hsnCode: p.hsn, gstRate: p.gstRate, imageUrl: null,
    status: "active", createdAt: now, updatedAt: now, demoSeed: DEMO_SEED,
  };
}

function orderLines(channel: string, c: number, i: number): GoodsSalesOrderLine[] {
  const count = 1 + ((i + c) % 3);
  const picked: DemoProduct[] = [];
  for (let k = 0; picked.length < count; k++) {
    const p = DEMO_PRODUCTS[(c * 3 + i * 2 + k * 3) % DEMO_PRODUCTS.length];
    if (!picked.includes(p)) picked.push(p);
  }
  return picked.map((p, k) => {
    const marketplaceSku = channel === "Amazon" ? demoAmazonSku(p.sku) : p.sku;
    return {
      productId: productId(p), marketplaceSku, sku: p.sku, name: p.name, unit: p.unit,
      orderedQty: 1 + ((i + k) % 2), dispatchedQty: 0, unitPrice: p.price, discountPct: null, gstRate: p.gstRate,
      color: p.color, size: p.size, productCode: p.sku, mrp: p.mrp, hsnCode: p.hsn, lineTotal: 0,
      notes: `${channel} SKU ${marketplaceSku}`,
    };
  });
}

/** The full, deterministic set of records (location id may be a placeholder in a dry run). */
export function planDemoRecords(clientId: string, locationId: string, now: string): SeedRecord[] {
  const records: SeedRecord[] = [];
  for (const p of DEMO_PRODUCTS) {
    records.push({ kind: "Product", label: `${p.sku} · ${p.name} (${p.color}, ${p.size}) · HSN ${p.hsn} · GST ${p.gstRate}% · MRP ${p.mrp} · price ${p.price}`,
      item: productRecord(p, clientId, now) });
  }
  for (const p of DEMO_PRODUCTS) {
    const id = `${ID}-open-${p.key}`;
    records.push({ kind: "StockMovement", label: `Opening stock +${DEMO_OPENING_QTY} ${p.unit} ${p.sku}`,
      item: { ...buildMovement({ clientId, productId: productId(p), sku: p.sku, itemName: p.name, unit: p.unit,
        quantity: DEMO_OPENING_QTY, unitCost: Math.round(p.price * 0.55), direction: "in", status: "confirmed",
        destinationLocationId: locationId, reason: "Opening stock", notes: "DEMO opening stock for the marketplace walkthrough",
        movementNumber: `MOV-DEMO-${p.key.toUpperCase()}`, createdByName: "Marketplace demo seed", confirmedByName: "Marketplace demo seed",
        confirmedAt: now, movementDate: now.slice(0, 10) }, id, now), demoSeed: DEMO_SEED } });
  }
  DEMO_PRODUCTS.forEach((p, idx) => {
    const id = `${ID}-map-${p.key}`;
    records.push({ kind: "MarketplaceAmazonSkuMapping", label: `${demoAmazonSku(p.sku)} → ${p.sku} (Active)`,
      item: { pk: `MARKETPLACE_AMAZON_SKU_MAPPING#${id}`, sk: `MARKETPLACE_AMAZON_SKU_MAPPING#${id}`,
        gsi1pk: `CLIENT#${clientId}`, gsi1sk: `MarketplaceAmazonSkuMapping#${now}`, entityType: "MarketplaceAmazonSkuMapping",
        id, clientId, channelSku: demoAmazonSku(p.sku), listingId: `DEMOASIN${String(idx + 1).padStart(2, "0")}`,
        whizunikSku: p.sku, colour: p.color, size: p.size, productName: p.name, variant: `${p.color} / ${p.size}`,
        warehouse: "Central Warehouse", mrp: p.mrp, sellingPrice: p.price, hsn: p.hsn, gstRate: p.gstRate,
        status: "Active", safetyStock: 0, createdAt: now, updatedAt: now, demoSeed: DEMO_SEED } });
  });
  DEMO_SEED_CHANNELS.forEach((channel, c) => {
    for (let i = 0; i < 5; i++) {
      const n = i + 1;
      const address = ADDRESSES[(c * 5 + i) % ADDRESSES.length];
      const ext = externalOrderId(channel, n);
      const full = `${address.line}, ${address.city}, ${address.state} ${address.pin}`;
      const soNumber = `DEMO-${DEMO_CHANNEL_CODES[channel]}-${String(n).padStart(3, "0")}`;
      const orderDate = new Date(Date.parse(now) - (5 - i) * 86_400_000).toISOString().slice(0, 10);
      const so: GoodsSalesOrder = buildSalesOrder({
        clientId, soNumber, orderDate, customerName: `DEMO ${channel}`, customerType: "Others",
        billingAddress: full, deliveryAddress: full, state: address.state, city: address.city, buyerOrderNo: ext,
        referenceNo: `${channel} · DEMO`, paymentTerms: `Collected by ${channel}; paid in the marketplace settlement`,
        notes: `DEMO ${channel} order ${ext} for the marketplace walkthrough. Prices include GST. Remove with scripts/seed-marketplace-demo.ts --remove --apply.`,
        channel, externalOrderId: ext, demo: true, status: "warehouse_pending", workflowStatus: "warehouse_pending",
        currentOwnerRole: "warehouse", nextRequiredAction: "Check stock for warehouse approval",
        lines: orderLines(channel, c, i),
      }, soId(channel, n), now);
      records.push({ kind: "GoodsSalesOrder", label: `${soNumber} · ${channel} ${ext} · ${address.city}, ${address.state} · ` +
        `${so.lines.map((l) => `${l.orderedQty}× ${l.sku}`).join(", ")} · Rs. ${so.grandTotal}`,
        item: { ...so, demoSeed: DEMO_SEED } });
    }
  });
  return records;
}

async function defaultLocation(clientId: string, apply: boolean) {
  const locations = await StockLocation.list(clientId);
  const central = locations.find((l) => l.locationType === "central_warehouse" && l.status === "active");
  if (central) return { id: central.id, name: central.name, created: false };
  if (!apply) return { id: "(new Central Warehouse)", name: "Central Warehouse (would be created)", created: true };
  const created = await StockLocation.getDefaultLocation(clientId);
  return { id: created.id, name: created.name, created: true };
}

/** Records the demo workflow wrote for one seeded SO (never anything without a link to it). */
async function workflowArtifacts(so: GoodsSalesOrder): Promise<{ pk: string; sk: string; label: string }[]> {
  const found: { pk: string; sk: string; label: string }[] = [];
  if (so.dispatchLocation) {
    const hold = await db.getItem(marketplaceHoldsPk(so.clientId, so.dispatchLocation), so.id, true);
    if (hold?.salesOrderId === so.id) found.push({ pk: hold.pk, sk: hold.sk, label: `hold (${hold.state})` });
  }
  for (const dispatchId of [`amz-${so.id}`, `mkt-${so.id}`]) {
    const note = await db.getItem(`GOODS_DISPATCH#${dispatchId}`, undefined, true);
    if (note?.goodsSalesOrderId !== so.id) continue;
    found.push({ pk: note.pk, sk: note.sk, label: `dispatch note ${note.dispatchNumber}` });
    for (let n = 1; n <= (note.lines?.length ?? 0); n++) {
      const movement = await db.getItem(`STOCK_MOVEMENT#${dispatchId}-line-${n}`, undefined, true);
      if (movement?.salesOrderId === so.id) found.push({ pk: movement.pk, sk: movement.sk, label: `stock-out line ${n}` });
    }
  }
  const entries = await db.queryAllByPk(`TIMELINE#sales_order#${so.id}`, { consistentRead: true });
  for (const entry of entries) if (entry.docId === so.id) found.push({ pk: entry.pk, sk: entry.sk, label: "timeline entry" });
  return found;
}

export async function runMarketplaceDemoSeed(options: SeedOptions) {
  const { clientId, apply = false, remove = false } = options;
  const log = options.log ?? ((line: string) => console.log(line));
  if (!clientId) throw new Error("clientId is required");
  const now = options.now ?? db.nowISO();
  const mode = `${remove ? "REMOVE" : "SEED"} ${apply ? "(APPLY: writing)" : "(DRY RUN: nothing is written)"}`;
  log(`Marketplace demo ${mode} · client ${clientId} · marker demoSeed=${DEMO_SEED}`);
  const summary = { created: 0, existing: 0, conflicts: 0, deleted: 0, wouldCreate: 0, wouldDelete: 0 };

  if (remove) {
    const plan = planDemoRecords(clientId, "(any)", now);
    for (const record of plan) {
      const current = await db.getItem(record.item.pk, record.item.sk, true);
      if (!current) continue;
      if (current.demoSeed !== DEMO_SEED || current.clientId !== clientId) {
        summary.conflicts++;
        log(`! keep ${record.kind} ${record.item.pk}: not created by this seed for this client`);
        continue;
      }
      const extra = record.kind === "GoodsSalesOrder" ? await workflowArtifacts(current as GoodsSalesOrder) : [];
      for (const target of [...extra, { pk: current.pk, sk: current.sk, label: `${record.kind} ${record.label.split(" · ")[0]}` }]) {
        if (apply) { await db.deleteItem(target.pk, target.sk); summary.deleted++; } else summary.wouldDelete++;
        log(`${apply ? "- deleted" : "- would delete"} ${target.label} (${target.pk})`);
      }
    }
    log(`Done: ${apply ? `${summary.deleted} deleted` : `${summary.wouldDelete} would be deleted`}, ${summary.conflicts} kept (not ours). ` +
      "The stock location and its reservation version row are kept.");
    return summary;
  }

  const location = await defaultLocation(clientId, apply);
  log(`Opening stock location: ${location.name} (${location.id})${location.created ? " · new" : ""}`);
  const plan = planDemoRecords(clientId, location.id, now);
  // The catalogue is global by SKU: never create a second product with a demo SKU.
  const catalogue = await Product.list();
  const mappings = await SkuMapping.list(clientId);
  for (const record of plan) {
    const { pk, sk } = record.item;
    const current = await db.getItem(pk, sk, true);
    if (current) {
      summary.existing++;
      log(`= exists ${record.kind}: ${record.label}`);
      continue;
    }
    const clash = record.kind === "Product"
      ? catalogue.find((p) => p.sku?.toUpperCase() === record.item.sku.toUpperCase() && p.id !== record.item.id)
      : record.kind === "MarketplaceAmazonSkuMapping"
        ? mappings.find((m) => m.channelSku?.trim().toUpperCase() === record.item.channelSku.toUpperCase() && m.id !== record.item.id)
        : null;
    if (clash) {
      summary.conflicts++;
      log(`! skip ${record.kind}: ${record.label} — another record already uses this SKU (${clash.id})`);
      continue;
    }
    if (!apply) {
      summary.wouldCreate++;
      log(`+ would create ${record.kind}: ${record.label}`);
      continue;
    }
    if (await db.putItemIfAbsent(record.item)) {
      summary.created++;
      log(`+ created ${record.kind}: ${record.label}`);
    } else {
      summary.existing++;
      log(`= exists ${record.kind}: ${record.label}`);
    }
  }
  const counts = plan.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.kind]: (acc[r.kind] ?? 0) + 1 }), {});
  log(`Plan: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}`);
  log(`Done: ${apply ? `${summary.created} created` : `${summary.wouldCreate} would be created`}, ${summary.existing} already present, ${summary.conflicts} skipped.`);
  return summary;
}

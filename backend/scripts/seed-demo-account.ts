import * as db from "../src/dynamodb.js";
import * as Product from "../src/models/product.js";
import * as SkuMaster from "../src/models/sku-master.js";
import * as Debtor from "../src/models/debtor.js";
import * as Supplier from "../src/models/supplier.js";
import * as StockMovement from "../src/models/stock-movement.js";
import * as Invoice from "../src/models/invoice.js";
import * as PurchaseOrder from "../src/models/purchase-order.js";
import * as GoodsPO from "../src/models/goods-purchase-order.js";
import * as GoodsSO from "../src/models/goods-sales-order.js";
import * as AmazonOrder from "../src/models/marketplace-amazon-order.js";
import * as AmazonInventory from "../src/models/marketplace-amazon-inventory.js";
import * as AmazonListing from "../src/models/marketplace-amazon-listing.js";
import { splitGstInclusive } from "../src/lib/gst.js";
import { config } from "../src/config.js";

const CLIENT_ID = process.env.SEED_CLIENT_ID || "44fe23a0-af9f-40d1-b9a3-87fde23a72e8";
const ACTOR = { id: CLIENT_ID, email: "demo@whizunik.com" };
const TODAY = db.todayDate();

let count = 0;
function log(s: string) { console.log(s); count++; }

/* ─── SKU Masters (category, gender, color, size) ─── */

type SkuMasterDef = { type: SkuMaster.SkuMasterType; name: string; code: string; sizeSystem?: string | null };
type SkuMasterRef = { id: string; name: string; code: string; type: SkuMaster.SkuMasterType };

const SKU_MASTERS: SkuMasterDef[] = [
  // Categories
  { type: "category", name: "Backpacks", code: "DEMO-CAT-BACKPACKS" },
  { type: "category", name: "Apparel", code: "DEMO-CAT-APPAREL" },
  { type: "category", name: "Accessories", code: "DEMO-CAT-ACCESSORIES" },
  // Genders
  { type: "gender", name: "Unisex", code: "DEMO-GENDER-UNISEX" },
  { type: "gender", name: "Men", code: "DEMO-GENDER-MEN" },
  { type: "gender", name: "Women", code: "DEMO-GENDER-WOMEN" },
  // Colors
  { type: "color", name: "Slate Grey", code: "DEMO-COLOR-SLATE-GREY" },
  { type: "color", name: "Navy", code: "DEMO-COLOR-NAVY" },
  { type: "color", name: "Olive", code: "DEMO-COLOR-OLIVE" },
  { type: "color", name: "Steel", code: "DEMO-COLOR-STEEL" },
  { type: "color", name: "Black", code: "DEMO-COLOR-BLACK" },
  // Sizes
  { type: "size", name: "35L", code: "DEMO-SIZE-35L", sizeSystem: "Custom" },
  { type: "size", name: "M", code: "DEMO-SIZE-M", sizeSystem: "Custom" },
  { type: "size", name: "L", code: "DEMO-SIZE-L", sizeSystem: "Custom" },
  { type: "size", name: "750ml", code: "DEMO-SIZE-750ML", sizeSystem: "Custom" },
  { type: "size", name: "One Size", code: "DEMO-SIZE-ONE-SIZE", sizeSystem: "Custom" },
];

let mastersByType: Record<SkuMaster.SkuMasterType, SkuMasterRef[]> = {
  category: [], gender: [], color: [], size: [],
};

async function seedSkuMasters() {
  log("--- Seeding SKU Masters ---");
  const existing = await SkuMaster.list(CLIENT_ID);
  const existingCodes = new Set((existing as any[]).map((m: any) => m.code));

  for (const def of SKU_MASTERS) {
    if (existingCodes.has(def.code)) {
      log(`  skip: ${def.code} already exists`);
      const m = (existing as any[]).find((x: any) => x.code === def.code);
      mastersByType[def.type].push({ id: m.id, name: m.name, code: m.code, type: def.type });
      continue;
    }
    const created = await SkuMaster.create({
      clientId: CLIENT_ID,
      masterType: def.type,
      name: def.name,
      code: def.code,
      sizeSystem: def.sizeSystem,
    });
    mastersByType[def.type].push({ id: created.id, name: created.name, code: created.code, type: def.type });
    log(`  created: ${def.type} ${def.code} — ${def.name}`);
  }
}

/* ─── Products: Parent → Colour → Size hierarchy ─── */

type ProductHierarchy = {
  parentSku: string;
  parentName: string;
  categoryCode: string;
  genderCode: string;
  unitOfMeasure: string;
  unitCost: number;
  unitPrice: number;
  mrp: number;
  hsnCode: string;
  gstRate: number;
  reorderLevel: number;
  maxStock: number;
  leadTimeDays: number;
  safetyStockDays: number;
  colours: Array<{
    colorCode: string;
    colorName: string;
    sizes: Array<{ sizeCode: string; sizeName: string; qty: number }>;
  }>;
};

const HIERARCHY: ProductHierarchy[] = [
  {
    parentSku: "DEMO-BACKPACK-35",
    parentName: "Demo Ridgeback 35L Trekking Backpack",
    categoryCode: "DEMO-CAT-BACKPACKS",
    genderCode: "DEMO-GENDER-UNISEX",
    unitOfMeasure: "piece",
    unitCost: 1400,
    unitPrice: 2450,
    mrp: 3299,
    hsnCode: "42029200",
    gstRate: 18,
    reorderLevel: 20,
    maxStock: 300,
    leadTimeDays: 15,
    safetyStockDays: 30,
    colours: [
      {
        colorCode: "DEMO-COLOR-SLATE-GREY",
        colorName: "Slate Grey",
        sizes: [{ sizeCode: "DEMO-SIZE-35L", sizeName: "35L", qty: 226 }],
      },
    ],
  },
  {
    parentSku: "DEMO-JACKET-NAVY",
    parentName: "Demo Stormproof Shell Jacket",
    categoryCode: "DEMO-CAT-APPAREL",
    genderCode: "DEMO-GENDER-UNISEX",
    unitOfMeasure: "piece",
    unitCost: 2200,
    unitPrice: 3899,
    mrp: 4999,
    hsnCode: "62014090",
    gstRate: 18,
    reorderLevel: 15,
    maxStock: 200,
    leadTimeDays: 20,
    safetyStockDays: 30,
    colours: [
      {
        colorCode: "DEMO-COLOR-NAVY",
        colorName: "Navy",
        sizes: [{ sizeCode: "DEMO-SIZE-M", sizeName: "M", qty: 174 }],
      },
    ],
  },
  {
    parentSku: "DEMO-SHIRT-OLIVE",
    parentName: "Demo Quick-Dry Trekking Shirt",
    categoryCode: "DEMO-CAT-APPAREL",
    genderCode: "DEMO-GENDER-UNISEX",
    unitOfMeasure: "piece",
    unitCost: 450,
    unitPrice: 899,
    mrp: 1199,
    hsnCode: "61099090",
    gstRate: 5,
    reorderLevel: 40,
    maxStock: 500,
    leadTimeDays: 10,
    safetyStockDays: 30,
    colours: [
      {
        colorCode: "DEMO-COLOR-OLIVE",
        colorName: "Olive",
        sizes: [{ sizeCode: "DEMO-SIZE-L", sizeName: "L", qty: 200 }],
      },
    ],
  },
  {
    parentSku: "DEMO-BOTTLE-750",
    parentName: "Demo Insulated Steel Bottle 750ml",
    categoryCode: "DEMO-CAT-ACCESSORIES",
    genderCode: "DEMO-GENDER-UNISEX",
    unitOfMeasure: "piece",
    unitCost: 320,
    unitPrice: 649,
    mrp: 899,
    hsnCode: "73239390",
    gstRate: 18,
    reorderLevel: 50,
    maxStock: 600,
    leadTimeDays: 12,
    safetyStockDays: 30,
    colours: [
      {
        colorCode: "DEMO-COLOR-STEEL",
        colorName: "Steel",
        sizes: [{ sizeCode: "DEMO-SIZE-750ML", sizeName: "750ml", qty: 230 }],
      },
    ],
  },
  {
    parentSku: "DEMO-CAP-BLACK",
    parentName: "Demo Trekking Cap",
    categoryCode: "DEMO-CAT-ACCESSORIES",
    genderCode: "DEMO-GENDER-UNISEX",
    unitOfMeasure: "piece",
    unitCost: 150,
    unitPrice: 349,
    mrp: 499,
    hsnCode: "65050090",
    gstRate: 18,
    reorderLevel: 60,
    maxStock: 800,
    leadTimeDays: 10,
    safetyStockDays: 30,
    colours: [
      {
        colorCode: "DEMO-COLOR-BLACK",
        colorName: "Black",
        sizes: [{ sizeCode: "DEMO-SIZE-ONE-SIZE", sizeName: "One Size", qty: 231 }],
      },
    ],
  },
];

async function seedProducts() {
  log("--- Seeding Products (Parent → Colour → Size hierarchy) ---");
  const existing = await Product.list(CLIENT_ID);
  const existingSkus = new Set((existing as any[]).map((p: any) => p.sku?.toUpperCase()));

  for (const h of HIERARCHY) {
    const category = mastersByType.category.find((m) => m.code === h.categoryCode);
    const gender = mastersByType.gender.find((m) => m.code === h.genderCode);

    // ── Parent product ──
    if (existingSkus.has(h.parentSku.toUpperCase())) {
      log(`  skip: parent ${h.parentSku} already exists`);
      continue;
    }

    const parent = await Product.create({
      clientId: CLIENT_ID,
      sku: h.parentSku,
      name: h.parentName,
      description: `${h.parentName} — master SKU (add colours and sizes below)`,
      category: category?.name || h.categoryCode,
      gender: gender?.name || h.genderCode,
      brand: "DemoOutdoors",
      unitOfMeasure: h.unitOfMeasure,
      barcode: `8901234501${HIERARCHY.indexOf(h) + 1}0`,
      barcodeType: "EAN-13",
      unitsPerCarton: 10,
      unitPrice: h.unitPrice,
      unitCost: h.unitCost,
      mrp: h.mrp,
      hsnCode: h.hsnCode,
      gstRate: h.gstRate,
      reorderLevel: h.reorderLevel,
      maxStock: h.maxStock,
      leadTimeDays: h.leadTimeDays,
      safetyStockDays: h.safetyStockDays,
      status: "active",
      skuLevel: "parent",
      categoryMasterId: category?.id || null,
      genderMasterId: gender?.id || null,
    }, ACTOR);
    log(`  created parent: ${h.parentSku} — ${h.parentName}`);

    // ── Colour variants under parent ──
    for (const c of h.colours) {
      const colorMaster = mastersByType.color.find((m) => m.code === c.colorCode);
      const colorSku = `${h.parentSku}-${c.colorName.toUpperCase().replace(/\s+/g, "")}`;
      if (existingSkus.has(colorSku.toUpperCase())) {
        log(`    skip: colour ${colorSku} already exists`);
        continue;
      }
      const colourProduct = await Product.create({
        clientId: CLIENT_ID,
        sku: colorSku,
        name: `${h.parentName} — ${c.colorName}`,
        description: `${h.parentName} in ${c.colorName}`,
        category: category?.name || h.categoryCode,
        gender: gender?.name || h.genderCode,
        brand: "DemoOutdoors",
        color: c.colorName,
        unitOfMeasure: h.unitOfMeasure,
        barcode: `8901234501${HIERARCHY.indexOf(h) + 1}1`,
        barcodeType: "EAN-13",
        unitsPerCarton: 10,
        unitPrice: h.unitPrice,
        unitCost: h.unitCost,
        mrp: h.mrp,
        hsnCode: h.hsnCode,
        gstRate: h.gstRate,
        reorderLevel: h.reorderLevel,
        maxStock: h.maxStock,
        leadTimeDays: h.leadTimeDays,
        safetyStockDays: h.safetyStockDays,
        status: "active",
        skuLevel: "color",
        parentId: parent.id,
        categoryMasterId: category?.id || null,
        genderMasterId: gender?.id || null,
        colorMasterId: colorMaster?.id || null,
      }, ACTOR);
      log(`    created colour: ${colorSku} — ${c.colorName}`);

      // ── Size variants under colour ──
      for (const s of c.sizes) {
        const sizeMaster = mastersByType.size.find((m) => m.code === s.sizeCode);
        const sizeSku = `${colorSku}-${s.sizeName.toUpperCase().replace(/\s+/g, "")}`;
        if (existingSkus.has(sizeSku.toUpperCase())) {
          log(`      skip: size variant ${sizeSku} already exists`);
          continue;
        }
        const sizeVariant = await Product.create({
          clientId: CLIENT_ID,
          sku: sizeSku,
          name: `${h.parentName} — ${c.colorName} / ${s.sizeName}`,
          description: `${h.parentName} in ${c.colorName}, size ${s.sizeName}`,
          category: category?.name || h.categoryCode,
          gender: gender?.name || h.genderCode,
          brand: "DemoOutdoors",
          color: c.colorName,
          size: s.sizeName,
          unitOfMeasure: h.unitOfMeasure,
          barcode: `8901234501${HIERARCHY.indexOf(h) + 1}2`,
          barcodeType: "EAN-13",
          unitsPerCarton: 10,
          unitPrice: h.unitPrice,
          unitCost: h.unitCost,
          mrp: h.mrp,
          hsnCode: h.hsnCode,
          gstRate: h.gstRate,
          reorderLevel: h.reorderLevel,
          maxStock: h.maxStock,
          leadTimeDays: h.leadTimeDays,
          safetyStockDays: h.safetyStockDays,
          status: "active",
          skuLevel: "variant",
          parentId: colourProduct.id,
          categoryMasterId: category?.id || null,
          genderMasterId: gender?.id || null,
          colorMasterId: colorMaster?.id || null,
          sizeMasterId: sizeMaster?.id || null,
        }, ACTOR);
        log(`      created size variant: ${sizeSku} — ${s.sizeName}`);

        // Opening stock for the size variant
        const existingMovements = await StockMovement.list(CLIENT_ID);
        const hasOpening = existingMovements.some(
          (m: any) => m.productId === sizeVariant.id && m.reason === "Opening stock" && m.status === "confirmed"
        );
        if (!hasOpening) {
          await StockMovement.create({
            clientId: CLIENT_ID,
            productId: sizeVariant.id,
            direction: "in",
            itemName: sizeVariant.name,
            sku: sizeVariant.sku,
            quantity: s.qty,
            unit: h.unitOfMeasure,
            unitCost: h.unitCost,
            warehouse: "Central Warehouse",
            reason: "Opening stock",
            linkedDocumentNumber: `OPEN-${sizeSku}`,
            status: "confirmed",
            notes: "Opening stock for demo account",
            movementDate: TODAY,
            createdById: ACTOR.id,
            createdByName: ACTOR.email,
            confirmedById: ACTOR.id,
            confirmedByName: ACTOR.email,
            confirmedAt: db.nowISO(),
          });
          log(`        opening stock: ${s.qty} x ${sizeSku}`);
        }
      }
    }
  }
}

/* ─── Debtors (Customers) ─── */

const DEBTORS = [
  { name: "Trendline Fashion House", contact: "Vikram Malhotra", email: "vikram@trendlinefashion.in", phone: "+91 98110 22014", gstin: "07AAACT1234B1Z5", city: "Delhi", state: "Delhi", postalCode: "110001", customerType: "Dealer", creditLimit: 500000, paymentTermsDays: 30 },
  { name: "Nair Textiles & Co.", contact: "Priya Nair", email: "priya@nairtextiles.co.in", phone: "+91 98220 44711", gstin: "27AABCN5678C1Z9", city: "Mumbai", state: "Maharashtra", postalCode: "400001", customerType: "Distributor", creditLimit: 750000, paymentTermsDays: 45 },
  { name: "MetroMart Retail Pvt Ltd", contact: "Arjun Mehta", email: "arjun.mehta@metromart.in", phone: "+91 99870 11933", gstin: "29AADCM9012D1Z7", city: "Bengaluru", state: "Karnataka", postalCode: "560001", customerType: "Retailer", creditLimit: 1200000, paymentTermsDays: 30 },
  { name: "UrbanKart Styles", contact: "Sana Sheikh", email: "sana@urbankart.in", phone: "+91 91670 55402", gstin: "36AAEFU3456F1Z3", city: "Hyderabad", state: "Telangana", postalCode: "500001", customerType: "Retailer", creditLimit: 310000, paymentTermsDays: 15 },
  { name: "Sharma Garments", contact: "Divya Sharma", email: "divya@sharmagarments.com", phone: "+91 90040 81122", gstin: "08ABCFS7890G1Z1", city: "Jaipur", state: "Rajasthan", postalCode: "302001", customerType: "Distributor", creditLimit: 640000, paymentTermsDays: 30 },
];

async function seedDebtors() {
  log("--- Seeding Debtors ---");
  const existing = await Debtor.list(CLIENT_ID);
  const existingNames = new Set((existing as any[]).map((d: any) => d.name));
  for (const d of DEBTORS) {
    if (existingNames.has(d.name)) {
      log(`  skip: ${d.name} already exists`);
      continue;
    }
    await Debtor.create({
      clientId: CLIENT_ID,
      name: d.name,
      contactName: d.contact,
      contactEmail: d.email,
      contactPhone: d.phone,
      city: d.city,
      state: d.state,
      country: "India",
      postalCode: d.postalCode,
      customerType: d.customerType,
      paymentTermsDays: d.paymentTermsDays,
      paymentTermsType: "credit",
      creditLimit: d.creditLimit,
      enforceCreditLimit: true,
      gstin: d.gstin,
      stateCode: d.gstin ? d.gstin.slice(0, 2) : null,
      notes: `Demo customer seeded for ${CLIENT_ID}`,
    });
    log(`  created: ${d.name}`);
  }
}

/* ─── Suppliers ─── */

const SUPPLIERS = [
  { companyName: "Himalayan Outdoors Pvt Ltd", contact: "Ramesh Thapa", email: "ramesh@himalayanoutdoors.in", phone: "+91 98110 33044", addressLine: "Shop 12, MG Road", city: "Dehradun", state: "Uttarakhand", postalCode: "248001", gstin: "05AAACH1111B1Z2", industry: "Outdoor Gear", status: "active", paymentTermsDays: 30 },
  { companyName: "Coimbatore Textile Mills", contact: "Lakshmi Narayan", email: "lakshmi@ctmills.in", phone: "+91 98420 55213", addressLine: "Avinashi Road", city: "Coimbatore", state: "Tamil Nadu", postalCode: "641001", gstin: "33AABCC2222C1Z8", industry: "Fabrics", status: "active", paymentTermsDays: 45 },
  { companyName: "Delhi Metal Works", contact: "Amit Singh", email: "amit@delhimetal.in", phone: "+91 98110 77120", addressLine: "Okhla Industrial Area", city: "New Delhi", state: "Delhi", postalCode: "110020", gstin: "07AAADD3333D1Z9", industry: "Metal Accessories", status: "active", paymentTermsDays: 30 },
];

async function seedSuppliers() {
  log("--- Seeding Suppliers ---");
  const existing = await Supplier.list(CLIENT_ID);
  const existingNames = new Set((existing as any[]).map((s: any) => s.companyName));
  for (const s of SUPPLIERS) {
    if (existingNames.has(s.companyName)) {
      log(`  skip: ${s.companyName} already exists`);
      continue;
    }
    await Supplier.create({
      clientId: CLIENT_ID,
      companyName: s.companyName,
      contactName: s.contact,
      contactEmail: s.email,
      contactPhone: s.phone,
      addressLine: s.addressLine,
      city: s.city,
      country: "India",
      postalCode: s.postalCode,
      status: s.status,
      industry: s.industry,
      paymentTermsDays: s.paymentTermsDays,
      paymentTermsType: "credit",
      gstin: s.gstin,
      stateCode: s.gstin ? s.gstin.slice(0, 2) : null,
      notes: `Demo supplier seeded for ${CLIENT_ID}`,
    });
    log(`  created: ${s.companyName}`);
  }
}

/* ─── Opening Stock Movements ─── */

async function seedOpeningStock(products: any[]) {
  log("--- Seeding Opening Stock ---");
  const movements = await StockMovement.list(CLIENT_ID);
  for (const p of products) {
    const existing = movements.find((m: any) => m.productId === p.id && m.reason === "Opening stock" && m.status === "confirmed");
    if (existing) {
      log(`  skip: opening stock for ${p.sku} already exists`);
      continue;
    }
    const qty = 100 + Math.floor(Math.random() * 150);
    await StockMovement.create({
      clientId: CLIENT_ID,
      productId: p.id,
      direction: "in",
      itemName: p.name,
      sku: p.sku,
      quantity: qty,
      unit: p.unitOfMeasure,
      unitCost: p.unitCost,
      warehouse: "Central Warehouse",
      reason: "Opening stock",
      linkedDocumentNumber: `OPEN-${p.sku}`,
      status: "confirmed",
      notes: "Opening stock for demo account",
      movementDate: TODAY,
      createdById: ACTOR.id,
      createdByName: ACTOR.email,
      confirmedById: ACTOR.id,
      confirmedByName: ACTOR.email,
      confirmedAt: db.nowISO(),
    });
    log(`  created: opening stock ${qty} x ${p.sku}`);
  }
}

/* ─── Purchase Orders (proforma) ─── */

async function seedPurchaseOrders(suppliers: any[], products: any[]) {
  log("--- Seeding Purchase Orders ---");
  const existing = await PurchaseOrder.list(CLIENT_ID);
  const poCount = Math.min(3, suppliers.length);
  for (let i = 0; i < poCount; i++) {
    const supplier = suppliers[i];
    const lines = products.slice(0, 2).map((p: any) => ({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      hsnCode: p.hsnCode,
      unit: p.unitOfMeasure,
      quantity: 10,
      unitPrice: p.unitCost,
      gstRate: p.gstRate,
    }));
    const freight = 500;
    const totals = (await import("../src/lib/gst.js")).inclusiveTotals(
      lines.map((l) => ({ amount: l.quantity * l.unitPrice, gstRate: l.gstRate })),
      freight,
    );
    await PurchaseOrder.create({
      clientId: CLIENT_ID,
      side: "purchase",
      poNumber: `PO-DEMO-${String(i + 1).padStart(3, "0")}`,
      amount: totals.grandTotal,
      status: "confirmed",
      vendorId: supplier.id,
      supplierContact: supplier.contactName,
      supplierGstin: supplier.gstin,
      issueDate: TODAY,
      expectedDeliveryDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
      paymentTerms: "Net 30",
      paymentTermsType: "credit",
      expectedDeliveryDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
      freight,
      lines,
      ...totals,
      notes: `Demo purchase order from ${supplier.companyName}`,
    }, ACTOR);
    log(`  created: PO-DEMO-${String(i + 1).padStart(3, "0")} — ₹${totals.grandTotal}`);
  }
}

/* ─── Goods Purchase Orders ─── */

async function seedGoodsPOs(suppliers: any[], products: any[]) {
  log("--- Seeding Goods Purchase Orders ---");
  const existing = await GoodsPO.list(CLIENT_ID);
  const poCount = Math.min(3, suppliers.length);
  for (let i = 0; i < poCount; i++) {
    const supplier = suppliers[i];
    const lines = products.slice(0, 2).map((p: any) => ({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      unit: p.unitOfMeasure,
      orderedQty: 15,
      unitPrice: p.unitCost,
      gstRate: p.gstRate,
      hsnCode: p.hsnCode,
      receivedQty: 0,
    }));
    const freight = 300;
    const totals = (await import("../src/lib/gst.js")).inclusiveTotals(
      lines.map((l) => ({ amount: l.orderedQty * l.unitPrice, gstRate: l.gstRate })),
      freight,
    );
    await GoodsPO.create({
      clientId: CLIENT_ID,
      poNumber: `GPO-DEMO-${String(i + 1).padStart(3, "0")}`,
      poDate: TODAY,
      supplierId: supplier.id,
      supplierName: supplier.companyName,
      warehouse: "Central Warehouse",
      expectedDeliveryDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
      paymentTerms: "Net 30",
      paymentTermsType: "credit",
      buyerId: ACTOR.id,
      buyerName: ACTOR.email,
      notes: `Demo goods PO from ${supplier.companyName}`,
      lines,
      subtotal: totals.subtotal,
      gstTotal: totals.gstTotal,
      freight: totals.freight,
      grandTotal: totals.grandTotal,
    }, ACTOR);
    log(`  created: GPO-DEMO-${String(i + 1).padStart(3, "0")} — ₹${totals.grandTotal}`);
  }
}

/* ─── Goods Sales Orders ─── */

async function seedGoodsSOs(debtors: any[], products: any[]) {
  log("--- Seeding Goods Sales Orders ---");
  const existing = await GoodsSO.list(CLIENT_ID);
  const soCount = Math.min(4, debtors.length);
  for (let i = 0; i < soCount; i++) {
    const debtor = debtors[i];
    const lines = products.slice(0, 2).map((p: any) => ({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      unit: p.unitOfMeasure,
      orderedQty: 5,
      unitPrice: p.unitPrice,
      gstRate: p.gstRate,
      hsnCode: p.hsnCode,
      color: p.color,
      size: p.size,
    }));
    const freight = 200;
    const totals = (await import("../src/lib/gst.js")).inclusiveTotals(
      lines.map((l) => ({ amount: l.orderedQty * l.unitPrice, gstRate: l.gstRate })),
      freight,
    );
    await GoodsSO.create({
      clientId: CLIENT_ID,
      orderDate: TODAY,
      customerId: debtor.id,
      customerName: debtor.name,
      customerType: debtor.customerType,
      contactPerson: debtor.contactName,
      billingAddress: debtor.billingAddress || `${debtor.city}, ${debtor.state}`,
      deliveryAddress: debtor.shippingAddress || `${debtor.city}, ${debtor.state}`,
      state: debtor.state,
      city: debtor.city,
      billGstin: debtor.gstin,
      shipGstin: debtor.gstin,
      salespersonId: ACTOR.id,
      salespersonName: ACTOR.email,
      paymentTerms: `Net ${debtor.paymentTermsDays}`,
      paymentTermsType: "credit",
      advancePct: null,
      balancePct: null,
      dispatchCondition: "on_confirmation",
      expectedDispatchDate: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
      expectedDeliveryDate: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
      notes: `Demo sales order for ${debtor.name}`,
      status: "confirmed",
      manualStatus: "confirmed",
      lines,
      subtotal: totals.subtotal,
      totalDiscount: totals.gstTotal > 0 ? 0 : 0,
      gstTotal: totals.gstTotal,
      freight: totals.freight,
      grandTotal: totals.grandTotal,
    }, ACTOR);
    log(`  created: SO for ${debtor.name} — ₹${totals.grandTotal}`);
  }
}

/* ─── Invoices ─── */

async function seedInvoices(debtors: any[], products: any[]) {
  log("--- Seeding Invoices ---");
  const existing = await Invoice.list(CLIENT_ID);
  const invCount = Math.min(5, debtors.length);
  for (let i = 0; i < invCount; i++) {
    const debtor = debtors[i];
    const lines = products.slice(0, 2).map((p: any) => {
      const { taxableValue, gstAmount } = splitGstInclusive(p.unitPrice, p.gstRate);
      return {
        productId: p.id,
        sku: p.sku,
        name: p.name,
        unit: p.unitOfMeasure,
        quantity: 3,
        unitPrice: p.unitPrice,
        discountPct: null,
        gstRate: p.gstRate,
        hsnCode: p.hsnCode,
        lineTotal: p.unitPrice * 3,
        rateInclTax: p.unitPrice,
        taxableValue: round2(taxableValue * 3),
        gstAmount: round2(gstAmount * 3),
        cgstAmount: p.gstRate > 0 ? round2((gstAmount / 2) * 3) : 0,
        sgstAmount: p.gstRate > 0 ? round2((gstAmount / 2) * 3) : 0,
        igstAmount: p.gstRate > 0 ? 0 : round2(gstAmount * 3),
        priceSource: "LISTED",
      };
    });
    const freight = 100;
    const totals = (await import("../src/lib/gst.js")).inclusiveTotals(
      lines.map((l) => ({ amount: l.lineTotal, gstRate: l.gstRate })),
      freight,
    );
    const dueDate = new Date(Date.now() + debtor.paymentTermsDays * 86400000).toISOString().slice(0, 10);
    const invoiceNumber = `ADV-${fyTag(TODAY)}-SI-${String(i + 1).padStart(3, "0")}`;
    await Invoice.create({
      clientId: CLIENT_ID,
      debtorId: debtor.id,
      invoiceNumber,
      amount: totals.grandTotal,
      issueDate: TODAY,
      dueDate,
      expectedDate: dueDate,
      status: i < 3 ? "approved" : "draft",
      advanceRate: 0.80,
      feeRate: 0.025,
      poNumber: `SO-DEMO-${String(i + 1).padStart(3, "0")}`,
      poDate: TODAY,
      poAmount: totals.grandTotal,
      supplierId: null,
      lineItems: lines,
      subtotal: totals.subtotal,
      taxRate: 0,
      taxAmount: totals.gstTotal,
      notes: `Demo invoice for ${debtor.name}`,
      documents: [],
      customerContact: debtor.contactName,
      billingAddress: debtor.billingAddress || `${debtor.city}, ${debtor.state}`,
      deliveryAddress: debtor.shippingAddress || `${debtor.city}, ${debtor.state}`,
      buyerGstin: debtor.gstin,
      buyerState: debtor.state,
      buyerStateCode: debtor.gstin ? debtor.gstin.slice(0, 2) : null,
      placeOfSupply: debtor.state,
      paymentTerms: `Net ${debtor.paymentTermsDays}`,
      paymentTermsType: "credit",
      lines,
      subtotalGoods: totals.subtotal,
      totalDiscount: 0,
      gstTotal: totals.gstTotal,
      freight: totals.freight,
      grandTotal: totals.grandTotal,
      advanceDeducted: 0,
    });
    log(`  created: ${invoiceNumber} — ₹${totals.grandTotal} (${debtor.name})`);
  }
}

function round2(n: number): number { return Math.round((Number(n) || 0) * 100) / 100; }
function fyTag(dateStr: string): string {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(5, 7));
  const fyStart = m >= 4 ? y : y - 1;
  const fyEnd = fyStart + 1;
  return `${String(fyStart).slice(2)}/${String(fyEnd).slice(2)}`;
}

/* ─── Marketplace Amazon Data ─── */

async function seedAmazonData(products: any[]) {
  log("--- Seeding Amazon Marketplace Data ---");
  const marketplaceId = config.amazon.marketplaceId || "A21TJRUUN4KGV";

  // Amazon Listings
  const listings = [
    { sellerSku: "DEMO-BACKPACK-35", asin: "B09XYZ1234", productName: "Demo Ridgeback 35L Trekking Backpack", fulfilmentChannel: "FBA" as const, availableQuantity: 50, reservedQuantity: 5, inboundQuantity: 0, unfulfillableQuantity: 0 },
    { sellerSku: "DEMO-JACKET-NAVY", asin: "B09XYZ5678", productName: "Demo Stormproof Shell Jacket Navy", fulfilmentChannel: "FBA" as const, availableQuantity: 30, reservedQuantity: 10, inboundQuantity: 0, unfulfillableQuantity: 0 },
    { sellerSku: "DEMO-SHIRT-OLIVE", asin: "B09XYZ9012", productName: "Demo Quick-Dry Trekking Shirt Olive", fulfilmentChannel: "FBM" as const, availableQuantity: 100, reservedQuantity: 0, inboundQuantity: 20, unfulfillableQuantity: 0 },
    { sellerSku: "DEMO-BOTTLE-750", asin: "B09XYZ3456", productName: "Demo Insulated Steel Bottle 750ml", fulfilmentChannel: "FBA" as const, availableQuantity: 200, reservedQuantity: 15, inboundQuantity: 0, unfulfillableQuantity: 0 },
    { sellerSku: "DEMO-CAP-BLACK", asin: "B09XYZ7890", productName: "Demo Trekking Cap Black", fulfilmentChannel: "FBM" as const, availableQuantity: 150, reservedQuantity: 0, inboundQuantity: 0, unfulfillableQuantity: 0 },
  ];

  for (const l of listings) {
    const existing = await AmazonInventory.findBySku(CLIENT_ID, l.sellerSku);
    if (existing) {
      log(`  skip: inventory ${l.sellerSku} already exists`);
      continue;
    }
    await AmazonInventory.upsert({
      clientId: CLIENT_ID,
      marketplaceId,
      sellerSku: l.sellerSku,
      asin: l.asin,
      productName: l.productName,
      fulfilmentChannel: l.fulfilmentChannel,
      availableQuantity: l.availableQuantity,
      reservedQuantity: l.reservedQuantity,
      inboundQuantity: l.inboundQuantity,
      unfulfillableQuantity: l.unfulfillableQuantity,
    });
    log(`  created: inventory ${l.sellerSku} — ${l.availableQuantity} available`);
  }

  // Amazon Orders
  const amazonOrders = [
    { amazonOrderId: "AMZ-DEMO-001", amazonSku: "DEMO-BACKPACK-35", productName: "Demo Ridgeback 35L Trekking Backpack", quantity: 2, sellingPrice: 2450, discount: 0, fulfilmentType: "EasyShip", amazonOrderStatus: "Shipped" as const, invoiceStatus: "Pending" as const },
    { amazonOrderId: "AMZ-DEMO-002", amazonSku: "DEMO-JACKET-NAVY", productName: "Demo Stormproof Shell Jacket Navy", quantity: 1, sellingPrice: 3899, discount: 0, fulfilmentType: "FBA", amazonOrderStatus: "Delivered" as const, invoiceStatus: "Fulfilled" as const },
    { amazonOrderId: "AMZ-DEMO-003", amazonSku: "DEMO-SHIRT-OLIVE", productName: "Demo Quick-Dry Trekking Shirt Olive", quantity: 3, sellingPrice: 899, discount: 0, fulfilmentType: "FBM", amazonOrderStatus: "Pending" as const, invoiceStatus: "Pending" as const },
    { amazonOrderId: "AMZ-DEMO-004", amazonSku: "DEMO-BOTTLE-750", productName: "Demo Insulated Steel Bottle 750ml", quantity: 5, sellingPrice: 649, discount: 0, fulfilmentType: "EasyShip", amazonOrderStatus: "PartiallyShipped" as const, invoiceStatus: "AwaitingAmazonInvoice" as const },
  ];

  for (const o of amazonOrders) {
    const existing = await AmazonOrder.list(CLIENT_ID);
    const already = existing.find((e: any) => e.amazonOrderId === o.amazonOrderId);
    if (already) {
      log(`  skip: order ${o.amazonOrderId} already exists`);
      continue;
    }
    const taxable = splitGstInclusive(o.sellingPrice, 18);
    await AmazonOrder.create({
      clientId: CLIENT_ID,
      amazonOrderId: o.amazonOrderId,
      amazonSku: o.amazonSku,
      productName: o.productName,
      colour: null,
      size: null,
      quantity: o.quantity,
      sellingPrice: o.sellingPrice,
      discount: o.discount,
      taxInformation: { taxableAmount: round2(taxable.taxableValue * o.quantity), taxAmount: round2(taxable.gstAmount * o.quantity), taxRate: 18 },
      deliveryAddress: { addressLine1: "Demo Customer Address", addressLine2: null, city: "Delhi", state: "Delhi", postalCode: "110001", country: "India" },
      shippingMethod: o.fulfilmentType === "EasyShip" ? "Amazon Easy Ship" : "Standard",
      fulfilmentType: o.fulfilmentType as any,
      expectedDispatchDate: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10),
      amazonOrderStatus: o.amazonOrderStatus,
      invoiceStatus: o.invoiceStatus,
      amazonLastUpdatedAt: db.nowISO(),
      itemsSyncedAt: db.nowISO(),
      whizunikStatus: "Pending",
    });
    log(`  created: order ${o.amazonOrderId} — ${o.productName} x${o.quantity}`);
  }

  // Amazon Invoice Records
  const invoiceRecords = [
    { amazonOrderId: "AMZ-DEMO-002", invoiceNumber: "INV-AMZ-001", status: "InvoiceReceived" as const },
  ];
  for (const r of invoiceRecords) {
    await db.putItem({
      pk: `MARKETPLACE_AMAZON_INVOICE_RECORD#${r.amazonOrderId}`,
      sk: `MARKETPLACE_AMAZON_INVOICE_RECORD#${r.amazonOrderId}`,
      gsi1pk: `CLIENT#${CLIENT_ID}`,
      gsi1sk: `MarketplaceAmazonInvoiceRecord#${r.amazonOrderId}`,
      entityType: "MarketplaceAmazonInvoiceRecord",
      id: r.amazonOrderId,
      clientId: CLIENT_ID,
      amazonOrderId: r.amazonOrderId,
      invoiceNumber: r.invoiceNumber,
      invoiceStatus: r.status,
      receivedAt: db.nowISO(),
    });
    log(`  created: invoice record ${r.invoiceNumber} for ${r.amazonOrderId}`);
  }
}

async function main() {
  console.log(`Seeding demo data for client ${CLIENT_ID}\n`);

  await seedSkuMasters();
  await seedProducts();
  await seedDebtors();
  await seedSuppliers();

  const products = (await Product.list(CLIENT_ID)) as any[];
  const debtors = (await Debtor.list()) as any[];
  const suppliers = (await Supplier.list()) as any[];

  // Opening stock is created inside seedProducts() for each size variant.
  await seedPurchaseOrders(suppliers, products);
  await seedGoodsPOs(suppliers, products);
  await seedGoodsSOs(debtors, products);
  await seedInvoices(debtors, products);
  await seedAmazonData(products);

  console.log(`\n✅ Seeding complete. ${count} records created for client ${CLIENT_ID}.`);
  console.log(`   Login: demo@whizunik.com / Demo@1234`);
  process.exit(0);
}

main().catch((err) => {
  console.error("SEED ERROR:", err);
  process.exit(1);
});

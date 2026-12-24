import * as db from "../src/dynamodb.js";
import * as Debtor from "../src/models/debtor.js";
import * as Supplier from "../src/models/supplier.js";

const CLIENT_ID = process.env.SEED_CLIENT_ID || "44fe23a0-af9f-40d1-b9a3-87fde23a72e8";

const DEBTOR_NAMES = [
  "Trendline Fashion House",
  "Nair Textiles & Co.",
  "MetroMart Retail Pvt Ltd",
  "UrbanKart Styles",
  "Sharma Garments",
];

const SUPPLIER_NAMES = [
  "Himalayan Outdoors Pvt Ltd",
  "Coimbatore Textile Mills",
  "Delhi Metal Works",
];

async function main() {
  // Backfill debtors without clientId that match our seeded names
  const allDebtors = await Debtor.list();
  for (const d of allDebtors as any[]) {
    if (d.clientId) continue; // already has clientId
    if (!DEBTOR_NAMES.includes(d.name)) continue; // not ours, leave alone
    const now = db.nowISO();
    await db.updateItem(`DEBTOR#${d.id}`, `DEBTOR#${d.id}`, {
      clientId: CLIENT_ID,
      gsi1pk: `CLIENT#${CLIENT_ID}`,
      gsi1sk: `Debtor#${now}`,
      updatedAt: now,
    });
    console.log(`Updated debtor: ${d.name} → clientId ${CLIENT_ID}`);
  }

  // Backfill suppliers without clientId that match our seeded names
  const allSuppliers = await Supplier.list();
  for (const s of allSuppliers as any[]) {
    if (s.clientId) continue;
    if (!SUPPLIER_NAMES.includes(s.companyName)) continue;
    const now = db.nowISO();
    await db.updateItem(`SUPPLIER#${s.id}`, `SUPPLIER#${s.id}`, {
      clientId: CLIENT_ID,
      gsi1pk: `CLIENT#${CLIENT_ID}`,
      gsi1sk: `Supplier#${now}`,
      updatedAt: now,
    });
    console.log(`Updated supplier: ${s.companyName} → clientId ${CLIENT_ID}`);
  }

  console.log("Backfill complete.");
}

main().catch((err) => {
  console.error("Backfill failed:", err);
  process.exit(1);
});

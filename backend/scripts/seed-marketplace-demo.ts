// Seed (or remove) labelled DEMO marketplace orders for walkthroughs on the normal screens:
// 8 DEMO- catalogue products, opening stock at the client's Central Warehouse, Amazon SKU
// mappings and 25 DEMO sales orders (5 each: Amazon, Flipkart, Myntra, AJIO, Shopify).
//
// DRY RUN by default — prints what it would do and writes nothing.
//   cd backend && npx tsx scripts/seed-marketplace-demo.ts [--clientId=<userId>]
//   cd backend && npx tsx scripts/seed-marketplace-demo.ts --apply
//   cd backend && npx tsx scripts/seed-marketplace-demo.ts --remove            (dry run)
//   cd backend && npx tsx scripts/seed-marketplace-demo.ts --remove --apply
// Client id defaults to AMAZON_SHARED_CLIENT_ID. Idempotent: deterministic ids; every record
// carries demoSeed="marketplace-demo-v1" so --remove deletes only what this seed (and the demo
// workflow on those orders) created.

import { config } from "../src/config.js";
import { runMarketplaceDemoSeed } from "../src/services/marketplace-demo-seed.js";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)=(.*)$/);
    return m ? [m[1], m[2]] : [a.replace(/^--/, ""), "true"];
  }),
);

const clientId = String(args.clientId ?? args.client ?? config.amazon.sharedClientId ?? "").trim();
if (!clientId) {
  console.error("Usage: npx tsx scripts/seed-marketplace-demo.ts [--clientId=<userId>] [--apply] [--remove]");
  console.error("No --clientId given and AMAZON_SHARED_CLIENT_ID is not set.");
  process.exit(1);
}

try {
  await runMarketplaceDemoSeed({ clientId, apply: args.apply === "true", remove: args.remove === "true" });
  if (args.apply !== "true") console.log("\nDry run only. Re-run with --apply to write.");
} catch (err: any) {
  console.error("Marketplace demo seed failed:", err?.message ?? err);
  process.exit(1);
}

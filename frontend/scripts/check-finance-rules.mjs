/** Local regression checks for the confirmed client workflows. Run from the
 * frontend directory with installed dependencies and Edge. API responses are
 * synthetic, network egress is blocked, and no screenshots are taken. */
import assert from "node:assert/strict";
import { build } from "vite";
import { chromium } from "playwright-core";

const output = await build({
  logLevel: "error",
  envDir: false,
  build: { write: false, reportCompressedSize: false },
  define: { "import.meta.env.VITE_API_URL": JSON.stringify("/api") },
});
const bundles = Array.isArray(output) ? output : [output];
const assets = new Map(
  bundles.flatMap((bundle) => bundle.output.map((file) => [file.fileName, file])),
);
console.log("Production build in memory:", assets.size, "assets");
assert.ok(assets.has("index.html"));
const browser = await chromium.launch({ channel: "msedge", headless: true });
const origin = "http://127.0.0.1:49163";
const ctx = await browser.newContext({
  viewport: { width: 1480, height: 940 },
  serviceWorkers: "block",
});
let actor = {
  id: "admin",
  contact_name: "QA User",
  email: "qa@example.test",
  roles: ["factor_admin"],
};
const date = new Date().toISOString().slice(0, 10);
const stamp = new Date().toISOString();
const debtor = {
  id: "buyer1",
  name: "Test Studio",
  contact_email: "buyer@example.test",
  reminders_disabled: true,
};
const invoice = {
  id: "i1",
  invoice_number: "TEST-INV-500",
  amount: 750,
  amount_received: 20,
  outstanding: 730,
  debtor_id: debtor.id,
  status: "issued",
  issue_date: date,
  due_date: date,
  created_at: stamp,
  debtor: debtor.name,
  client: "North",
  lines: [],
  line_items: [],
};

const purchase = {
  ...invoice,
  id: "p1",
  invoice_number: "PI-901",
  supplier_name: "QA supplier",
  status: "verified",
};
const product = {
  id: "product1",
  name: "Test Product",
  sku: "SKU-555",
  unit_price: 300,
  status: "active",
  unit_of_measure: "pcs",
};

const proof = {
  id: "proof1",
  invoice_id: invoice.id,
  invoice_number: invoice.invoice_number,
  debtor_id: debtor.id,
  amount: 520,
  utr: "SYNTHETIC-UTR",
  status: "submitted",
  submitted_at: stamp,
  submitted_by: "Sales",
};
const credit = {
  id: "note1",
  kind: "credit",
  note_number: "CN-DEMO",
  amount: 900,
  remaining_credit: 900,
  invoice_id: invoice.id,
  debtor_id: debtor.id,
  status: "approved",
  created_by: "editor",
  client_id: "editor",
  counterparty: debtor.name,
  invoice: { id: invoice.id, invoice_number: invoice.invoice_number, amount: 730 },
  created_at: stamp,
  note_date: date,
  reason: "Test correction",
  line_items: [],
};
const secondInvoice = { ...invoice, id: "i2", invoice_number: "TEST-INV-501" };
let sampleProofs = [proof];
let sampleNotes = [credit];
let lastPost = null;
const recent = () => lastPost;

const bodyFor = (url, request) => {
  const path = url.pathname.slice(4);
  switch (path) {
    case "/auth/me":
      return actor;
    case "/debtors":
      return [debtor];
    case "/products":
      return [product];
    case "/purchase-invoices":
      return [purchase];
    case "/invoice-templates":
      return { bank_ac_no: "******4395", bank_name: "Test bank" };
    case "/payment-receipts":
      return sampleProofs;
    case "/payment-receipts/proof1/verify":
    case "/payment-receipts/proof1/allocate":
      lastPost = request.postDataJSON();
      return {
        ...proof,
        status: "verified",
        payment_id: "pay",
        allocation_status: "fully_allocated",
      };
    case "/credit-debit-notes":
      return sampleNotes;
    case "/credit-debit-notes/note1/apply":
    case "/credit-debit-notes/note1":
    case "/purchase-invoices/p1":
      lastPost = request.postDataJSON();
      return { status: "approved" };
    case "/invoices":
      return [
        { ...invoice, debtor },
        { ...secondInvoice, debtor },
      ];
    default:
      return [];
  }
};
await ctx.route("**/*", async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  if (url.origin !== origin) return route.abort();
  if (url.pathname.startsWith("/api/")) return route.fulfill({ json: bodyFor(url, req) });
  const asset =
    assets.get(url.pathname.slice(1)) ??
    (req.resourceType() === "document" ? assets.get("index.html") : null);
  if (!asset) return route.fulfill({ status: 404, body: "" });
  const mime = asset.fileName.endsWith(".js")
    ? "application/javascript"
    : asset.fileName.endsWith(".css")
      ? "text/css"
      : "text/html";
  return route.fulfill({ contentType: mime + "; charset=utf-8", body: asset.code ?? asset.source });
});
const page = await ctx.newPage();
page.setDefaultTimeout(4200);
const errors = [];
const downloads = [];
page.on("pageerror", (err) => errors.push(err.message));
page.on("download", (file) => downloads.push(file.suggestedFilename()));
const go = async (path) => page.goto(origin + "/app/" + path, { waitUntil: "domcontentloaded" });
const button = (name) => page.getByRole("button", { name });
const visible = async (locator) => locator.first().waitFor({ state: "visible" });
let failures = 0;
let passes = 0;
async function check(name, run) {
  const before = errors.length;
  try {
    await run();
    assert.deepEqual(errors.slice(before), []);
    console.log("PASS", name);
    passes++;
  } catch (err) {
    console.log("FAIL", name, err.message.slice(0, 410), errors.slice(before).slice(0, 2));

    failures++;
  }
}

const exactButton = (name) => page.getByRole("button", { name, exact: true });
const dialog = page.getByRole("dialog");
const verify = exactButton("Verify and record payment");
const pick = async (name) => dialog.getByRole("checkbox", { name }).check();
const waitSubmit = async (target) => {
  lastPost = null;
  await target.click();
  for (let i = 0; i < 35 && !recent(); i++) await page.waitForTimeout(60);
  assert.ok(recent());
  return recent();
};
await check("Full proof is the default, no retyping needed", async () => {
  actor = { ...actor, roles: ["treasury"] };
  await go("queue");
  await exactButton("Verify proof").click();
  await visible(dialog);
  assert.ok(await dialog.getByRole("radio", { name: /Full amount/ }).isChecked());
  assert.equal(await dialog.getByRole("spinbutton").count(), 0);
  assert.ok(await verify.isDisabled());
  await pick(/TEST-INV-500/);
  const data = await waitSubmit(verify);
  assert.equal(data.amountMode, "full");
  assert.equal(data.otherAmount, undefined);
  assert.deepEqual(data.invoiceIds, ["i1"]);
});
await check("Other amount required, rejects overpayment then accepts partial payment", async () => {
  await go("queue");
  await exactButton("Verify proof").click();
  await dialog.getByRole("radio", { name: "Other amount" }).check();
  await pick(/TEST-INV-500/);
  const field = dialog.getByRole("spinbutton");
  assert.ok(await verify.isDisabled());
  await field.fill("521");
  assert.ok(await verify.isDisabled());
  await field.fill("13.25");
  const data = await waitSubmit(verify);
  assert.equal(data.otherAmount, 13.25);
  assert.equal(data.amountMode, "other");
});
await check("Finance exception queue allocates without another verification", async () => {
  sampleProofs = [
    {
      ...proof,
      payment_id: "P-1",
      allocation_status: "unallocated",
      status: "verified",
      remaining: 520,
      updated_at: stamp,
    },
  ];
  await go("queue");
  await visible(page.getByText(/Finance exceptions/));
  await exactButton("Allocate payment").click();
  await pick(/TEST-INV-501/);
  const data = await waitSubmit(exactButton("Allocate remaining payment"));
  assert.deepEqual(data.invoiceIds, ["i2"]);
  assert.equal(data.version, stamp);
});
await check("Customer credit selects two invoices", async () => {
  actor = { ...actor, roles: ["factor_admin"] };
  await go("notes");
  await exactButton("Apply credit").first().click();
  await pick(/TEST-INV-500/);
  await pick(/TEST-INV-501/);
  const data = await waitSubmit(dialog.getByRole("button", { name: "Apply credit" }));
  assert.deepEqual(data.invoiceIds, ["i1", "i2"]);
});
await check("An admin may approve another user, never their own credit", async () => {
  sampleNotes = [
    { ...credit, status: "pending", remaining_credit: 0 },
    {
      ...credit,
      id: "own",
      note_number: "OWN-CN",
      status: "pending",
      created_by: actor.id,
      remaining_credit: 0,
    },
  ];
  await go("notes");
  await visible(exactButton("Approve"));
  assert.equal(await exactButton("Approve").count(), 1);
  const data = await waitSubmit(exactButton("Approve"));
  assert.equal(data.status, "approved");
});
await check("Issued invoice offers credit note correction instead of cancel", async () => {
  await go("invoices");
  const row = page.locator("tbody tr").filter({ hasText: "TEST-INV-500" }).first();
  await visible(row);
  assert.equal(await row.getByRole("button", { name: "Cancel" }).count(), 0);
  await row.getByRole("link", { name: "Create credit note" }).click();
  await visible(page.getByText("Note number *", { exact: true }));
  assert.ok(page.url().includes("invoice=i1"));
});
await check("Purchase invoice approval goes directly to payment", async () => {
  actor = { ...actor, roles: ["procurement"] };
  await go("purchases");
  const data = await waitSubmit(button("Approve for payment").first());
  assert.equal(data.status, "approved_for_payment");
});
for (const role of [
  "factor_admin",
  "procurement",
  "warehouse",
  "sales_rep",
  "treasury",
  "client",
  "operations",
]) {
  await check(`Catalogue buttons ${role}`, async () => {
    actor = { ...actor, roles: [role] };
    await go("products");
    if (role === "sales_rep") {
      await page.waitForURL("**/app/crm");
      assert.equal(await button("New Master SKU").count(), 0);
      return;
    }
    await visible(button("Export"));
    assert.equal(
      await button("New Master SKU").count(),
      ["factor_admin", "procurement", "warehouse"].includes(role) ? 1 : 0,
    );
  });
}
for (const role of ["client", "factor_admin"]) {
  await check(`Masked Settings and reveal permissions ${role}`, async () => {
    actor = { ...actor, roles: [role] };
    await go("settings");
    await visible(page.getByText("Account number: ******4395", { exact: true }));
    const reveal = button("Reveal bank details");
    assert.equal(await reveal.count(), role === "factor_admin" ? 1 : 0);
    if (role === "factor_admin") {
      await reveal.click();
      await visible(page.getByLabel("Administrator password"));
    }
  });
}

await check("A draft shows Cancel, and issued invoices do not", async () => {
  secondInvoice.status = "draft";
  await go("invoices");
  const draft = page.locator("tbody tr").filter({ hasText: "TEST-INV-501" }).first();
  await visible(draft.getByRole("button", { name: "Cancel", exact: true }));
  assert.equal(
    await page.locator("tbody").getByRole("button", { name: "Cancel", exact: true }).count(),
    1,
  );
});
await check("The checker queue does not collect purchase invoices", async () => {
  actor = { ...actor, roles: ["checker"] };
  await go("checker");
  await visible(page.getByText("CN-DEMO", { exact: true }));
  assert.equal(await page.getByText("PI-901", { exact: true }).count(), 0);
});
console.log("Checks passed:", passes, "failed:", failures, "downloads:", downloads.length);
await browser.close();
if (failures) process.exitCode = 1;

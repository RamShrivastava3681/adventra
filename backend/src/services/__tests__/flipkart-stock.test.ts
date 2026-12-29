/** Stock update of one Flipkart SKU, and the internal-email switch. Flipkart and DynamoDB are fakes; nothing leaves the process. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));
const sendMail = vi.fn(async (_mail: any) => ({}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const fake = await import("./helpers/fake-dynamo.js");
const { config } = await import("../../config.js");
const Api = await import("../flipkart-api.service.js");
const Listings = await import("../../models/marketplace-flipkart-listing.js");
const { updateFlipkartStock } = await import("../flipkart-stock.service.js");
const Email = await import("../../email.js");

const CLIENT = "client-1";
const settings = { ...config.flipkart };
const smtp = { ...config.smtp };
const admin = { ...config.admin };
let posts: { url: string; body: any }[];
let live: any;
let answer: any;

beforeEach(async () => {
  fake.table.clear(); Api.resetTokenCache(); posts = []; sendMail.mockClear();
  Object.assign(config.flipkart, { appId: "a", appSecret: "b", isConfigured: true, apiEndpoint: "https://api.flipkart.net/sellers", enableWrites: true, enableInventoryWrite: true });
  live = { listing_id: "L1", product_id: "FSN0000000001", listing_status: "ACTIVE", fulfillment_profile: "NON_FBF",
    locations: [{ id: "LOC1", status: "ENABLED", inventory: 18 }, { id: "LOC2", status: "DISABLED", inventory: 5 }] };
  answer = { "SKU-1": { status: "success" } };
  await Listings.upsertFromApi({ clientId: CLIENT, sku: "SKU-1", fsn: "FSN0000000001", title: "Jacket", listingStatus: "ACTIVE", mrp: 10, sellingPrice: 9, stockCount: 20,
    procurementType: "REGULAR", flipkartAssured: false, locations: [{ id: "LOC1", status: "ENABLED", inventory: 20 }] }, null);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init: any = {}) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.includes("/oauth/token")) return json({ access_token: "t", expires_in: 5184000 });
    if (init.method === "POST") { posts.push({ url, body: JSON.parse(init.body) }); return json(answer); }
    return json({ available: { "SKU-1": live } });
  });
});
afterEach(() => {
  Object.assign(config.flipkart, settings); Object.assign(config.smtp, smtp); Object.assign(config.admin, admin);
  Object.assign(config, { internalEmailsEnabled: false }); vi.restoreAllMocks();
});

const stored = async () => (await Listings.listFromApi(CLIENT))[0].stockCount;

describe("Flipkart stock update", () => {
  it("sends one SKU, location and quantity, and saves the accepted stock", async () => {
    expect(await updateFlipkartStock(CLIENT, { sku: "SKU-1", quantity: 25 })).toEqual({ sku: "SKU-1", locationId: "LOC1", previous: 18, quantity: 25, warning: null });
    expect(posts).toEqual([{ url: "https://api.flipkart.net/sellers/listings/v3/update/inventory",
      body: { "SKU-1": { product_id: "FSN0000000001", locations: [{ id: "LOC1", inventory: 25 }] } } }]);
    expect(await stored()).toBe(25);
  });

  it("sends nothing while either switch is off", async () => {
    for (const off of [{ enableWrites: false }, { enableInventoryWrite: false }]) {
      Object.assign(config.flipkart, { enableWrites: true, enableInventoryWrite: true }, off);
      await expect(updateFlipkartStock(CLIENT, { sku: "SKU-1", quantity: 1 })).rejects.toThrow("switched off");
      await expect(Api.updateListingStock({ sku: "SKU-1", fsn: "F", locationId: "LOC1", quantity: 1 })).rejects.toThrow("switched off");
    }
    expect(posts).toEqual([]);
  });

  it("refuses bad quantities, unknown SKUs, disabled locations and FBF listings", async () => {
    for (const quantity of [-1, 1.5, "7", null, 100000, NaN]) await expect(updateFlipkartStock(CLIENT, { sku: "SKU-1", quantity })).rejects.toThrow("whole number");
    await expect(updateFlipkartStock(CLIENT, { sku: "OTHER", quantity: 1 })).rejects.toThrow("not in the Flipkart listings");
    await expect(updateFlipkartStock(CLIENT, { sku: "SKU-1", locationId: "LOC2", quantity: 1 })).rejects.toThrow("not enabled");
    live.fulfillment_profile = "FBF";
    await expect(updateFlipkartStock(CLIENT, { sku: "SKU-1", quantity: 1 })).rejects.toThrow("FBF");
    expect(posts).toEqual([]);
  });

  it("asks for the location when the SKU has more than one", async () => {
    live.locations[1].status = "ENABLED";
    await expect(updateFlipkartStock(CLIENT, { sku: "SKU-1", quantity: 1 })).rejects.toThrow("Choose the Flipkart location");
    await updateFlipkartStock(CLIENT, { sku: "SKU-1", locationId: "LOC2", quantity: 7 });
    expect(await stored()).toBe(25);
  });

  it("keeps the old stock when Flipkart refuses the SKU", async () => {
    answer = { "SKU-1": { status: "failure", errors: [{ severity: "ERROR", code: "1", description: "Listing is blocked" }] } };
    await expect(updateFlipkartStock(CLIENT, { sku: "SKU-1", quantity: 3 })).rejects.toThrow("Listing is blocked");
    expect(await stored()).toBe(20);
  });
});

describe("internal staff emails", () => {
  const all = async () => {
    await Email.notifyPendingApprovers({ stage: "checker", kind: "purchase_order", number: "PO-1", amount: 1 });
    await Email.notifySecondChecker({ number: "PO-1", amount: 1, firstCheckerName: "A" });
    await Email.notifyWorkflowTask({ taskName: "T", docNumber: "PO-1", requiredAction: "R", ownerRole: "treasury" });
    await Email.sendWorkflowReminderEmail({ to: ["a@local.test"], subject: "S", html: "H" });
    await Email.sendSubmissionEmail({ type: "new_request", submissionType: "leave", submitterName: "A", submitterEmail: "a@local.test", recipientEmail: "b@local.test", recipientName: "B", data: {}, submissionId: "1" });
  };
  it("go out only with INTERNAL_EMAILS_ENABLED=true", async () => {
    Object.assign(config.smtp, { host: "h", user: "u@local.test", pass: "p" }); Object.assign(config.admin, { email: "admin@local.test" });
    fake.table.set("USER#1|USER#1", { pk: "USER#1", sk: "USER#1", entityType: "User", email: "staff@local.test", roles: ["checker", "treasury"] } as any);
    Object.assign(config, { internalEmailsEnabled: false });
    await all();
    expect(sendMail).not.toHaveBeenCalled();
    Object.assign(config, { internalEmailsEnabled: true });
    await Email.sendWorkflowReminderEmail({ to: ["a@local.test"], subject: "S", html: "H" });
    expect(sendMail).toHaveBeenCalledOnce();
  });
});

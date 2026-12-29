/** Local-only regression checks: no real database, mail transport or marketplace calls. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));
const mail = vi.hoisted(() => ({
  isEmailConfigured: vi.fn(() => true),
  sendInvoiceReminder: vi.fn(async () => true),
  sendDebtorReminder: vi.fn(async () => true),
  notifyPendingApprovers: vi.fn(async () => true),
  notifyWorkflowTask: vi.fn(async () => ({ sent: false, recipients: [] })),
  sendPaymentPaidEmail: vi.fn(async () => true),
}));
vi.mock("../../email.js", () => mail);
const actor = vi.hoisted(() => ({ userId: "admin", email: "admin@example.test", roles: ["factor_admin"] }));
vi.mock("../../middleware/auth.js", async (load) => ({
  ...await load<typeof import("../../middleware/auth.js")>(),
  authMiddleware: (req: Request, _res: Response, next: NextFunction) => {
    req.user = actor;
    next();
  },
}));

import { config } from "../../config.js";
import * as fake from "./helpers/fake-dynamo.js";
import * as db from "../../dynamodb.js";
import * as Alert from "../../models/alert.js";
import * as Invoice from "../../models/invoice.js";
import * as Receipt from "../../models/payment-receipt.js";
import * as Payments from "../bulk-payment.service.js";
import * as Debtor from "../../models/debtor.js";
import * as Log from "../../models/reminder-log.js";
import * as Task from "../../models/workflow-task.js";
import * as Settings from "../../models/reminder-settings.js";
import * as Reminders from "../../invoice-reminder.js";
import { camelCaseToSnakeCase, snakeCaseToCamelCase } from "../../middleware/transform.js";
import routes from "../../routes/index.js";

let server: Server;
let url: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json(), snakeCaseToCamelCase, camelCaseToSnakeCase, routes);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server?.close());
beforeEach(() => {
  fake.table.clear();
  vi.clearAllMocks();
  Object.assign(config, { internalEmailsEnabled: true });
  actor.userId = "admin";
  actor.email = "admin@example.test";
  actor.roles = ["factor_admin"];
  mail.isEmailConfigured.mockReturnValue(true);
  mail.sendInvoiceReminder.mockResolvedValue(true);
  mail.sendDebtorReminder.mockResolvedValue(true);
});

function request(path: string, method = "GET", body?: unknown) {
  return fetch(`${url}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function seedInvoice() {
  const debtor = await Debtor.create({ name: "Test customer", contactEmail: "buyer@example.test" });
  await db.putItem({
    pk: "INVOICE#inv", sk: "INVOICE#inv", entityType: "Invoice", id: "inv", invoiceNumber: "INV-100",
    clientId: "admin", debtorId: debtor.id, status: "issued", issueDate: "2025-01-10",
    dueDate: db.todayDate(), debtorReminderToken: "test-forward", amount: 100, amountReceived: 30,
    notes: "Internal only", createdAt: db.nowISO(),
  });
  return debtor;
}

describe("Reminder delivery", () => {
  it("logs an SMTP failure, allows a retry, and keeps both attempts without resending the original", async () => {
    await seedInvoice();
    mail.isEmailConfigured.mockReturnValue(false);
    expect((await Reminders.sendReminderForInvoice("inv", "sales")).success).toBe(false);
    const [first] = await Log.list();
    expect(first.status).toBe("failed");
    mail.isEmailConfigured.mockReturnValue(true);
    const retry = () => request(`/reminder-logs/${first.id}/retry`, "POST");
    const responses = await Promise.all([retry(), retry()]);
    expect(responses.filter((r) => r.ok)).toHaveLength(1);
    expect(mail.sendInvoiceReminder).toHaveBeenCalledOnce();
    expect(mail.sendDebtorReminder).not.toHaveBeenCalled();
    expect(await Log.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, retriedAt: expect.any(String), status: "failed" }),
      expect.objectContaining({ retryOf: first.id, status: "sent", recipient: "admin" }),
    ]));
  });

  it("logs scheduled failures and only retries the intended recipient using the current balance", async () => {
    await seedInvoice();
    await Settings.update({ sendToCustomer: true });
    mail.sendInvoiceReminder.mockResolvedValueOnce(false);
    mail.sendDebtorReminder.mockResolvedValueOnce(false);
    await Reminders.runDueDateReminders();
    const failed = (await Log.list()).filter((item) => item.status === "failed");
    expect(failed).toHaveLength(2);
    const customer = failed.find((item) => item.recipient === "debtor")!;
    expect((await Reminders.retryFailedReminder(customer.id)).success).toBe(true);
    expect(mail.sendInvoiceReminder).toHaveBeenCalledOnce();
    expect(mail.sendDebtorReminder).toHaveBeenLastCalledWith(expect.objectContaining({
      counterpartyEmail: "buyer@example.test", amount: 70, notes: null,
    }));
    expect(await Log.list()).toContainEqual(expect.objectContaining({ retryOf: customer.id, status: "sent" }));
  });

  it("with internal emails paused, still reminds the customer and logs nothing for the admin", async () => {
    await seedInvoice();
    await Settings.update({ sendToCustomer: true });
    Object.assign(config, { internalEmailsEnabled: false });
    await Reminders.runDueDateReminders();
    await Reminders.runDueDateReminders();
    await Reminders.autoSendReminderOnChange("inv", "sales");
    expect(mail.sendInvoiceReminder).not.toHaveBeenCalled();
    expect(mail.sendDebtorReminder).toHaveBeenCalledOnce();
    expect(await Log.list()).toEqual([expect.objectContaining({ recipient: "debtor", status: "sent" })]);
  });

  it("honours the customer opt-out on the schedule, old forward links and retries, retaining admin copies", async () => {
    const debtor = await seedInvoice();
    await Settings.update({ sendToCustomer: true });
    mail.sendDebtorReminder.mockResolvedValueOnce(false);
    await Reminders.sendReminderToDebtor("inv", "test-forward");
    const [failure] = await Log.list();
    const update = await request(`/debtors/${debtor.id}`, "PUT", { reminders_disabled: true });
    expect((await update.json()).reminders_disabled).toBe(true);
    await Reminders.runDueDateReminders();
    expect((await Reminders.sendReminderToDebtor("inv", "test-forward")).success).toBe(false);
    expect((await Reminders.retryFailedReminder(failure.id)).success).toBe(false);
    expect(mail.sendDebtorReminder).toHaveBeenCalledOnce();
    expect(mail.sendInvoiceReminder).toHaveBeenCalledWith(expect.objectContaining({ debtorReminderToken: null }));
    await Debtor.update(debtor.id, { remindersDisabled: false });
    expect((await Reminders.retryFailedReminder(failure.id)).success).toBe(true);
  });

  it("does not retry notices of assignment or already paid invoices", async () => {
    await seedInvoice();
    const failed = {
      invoiceId: "inv", invoiceNumber: "INV-100", type: "sales", recipient: "admin",
      recipientEmail: actor.email, daysUntilDue: 0, isOverdue: false, status: "failed", counterpartyName: "Buyer",
    } as const;
    const noa = await Log.create({ ...failed, kind: "noa" });
    expect((await Reminders.retryFailedReminder(noa.id)).success).toBe(false);
    await db.updateItem("INVOICE#inv", "INVOICE#inv", { status: "paid" });
    const ordinary = await Log.create(failed);
    expect((await Reminders.retryFailedReminder(ordinary.id)).success).toBe(false);
    expect(mail.sendInvoiceReminder).not.toHaveBeenCalled();
  });
});

describe("Active alerts and task queues", () => {
  it("keeps read alerts active and retains the resolver after resolution", async () => {
    const alert = await Alert.create({ type: "payment_due", message: "Due" });
    await Alert.markRead(alert.id, actor.userId);
    expect(await (await request("/alerts")).json()).toHaveLength(1);
    expect((await request(`/alerts/${alert.id}/resolve`, "PUT")).ok).toBe(true);
    expect(await (await request("/alerts")).json()).toEqual([]);
    const [history] = await (await request("/alerts?status=resolved")).json();
    expect(history).toMatchObject({ resolved_by: actor.userId, resolved_at: expect.any(String) });
    expect(await Alert.resolve("missing", actor.userId)).toBeNull();
    expect(await Alert.list()).toHaveLength(1);
  });

  it("uses due dates for both queue filters, permits assignment and rejects a closed task", async () => {
    await db.putItem({ pk: "USER#admin", sk: "USER#admin", entityType: "User", id: "admin", email: actor.email });
    const open = (docId: string, dueDate: string | null) => Task.openTask({
      clientId: "admin", workflowType: "dispatch", docType: "dispatch", docId, ownerRole: "operations",
      requiredAction: "Review", stage: "prepare_dispatch", dueDate,
    });
    const { task } = await open("future", "2099-12-31");
    await open("due", db.todayDate());
    await open("late", "2000-01-01");
    await open("undated", null);
    const queue = async (filter: string) => (await (await request(`/workflow-tasks?filter=${filter}`)).json())
      .map((row: { doc_id: string }) => row.doc_id);
    expect(await queue("due_today")).toEqual(["due"]);
    expect(await queue("overdue")).toEqual(["late"]);
    const assign = (userId: string | null) => request(`/workflow-tasks/${task.id}/assign`, "PUT", { userId });
    expect((await assign("missing")).status).toBe(404);
    expect((await assign("admin")).ok).toBe(true);
    expect(await queue("mine")).toEqual(["future"]);
    expect((await assign(null)).ok).toBe(true);
    expect(await queue("mine")).toEqual([]);
    await Task.closeTasksForDoc("dispatch", "future");
    expect((await assign("admin")).status).toBe(409);
  });
});

describe("Reports and marketplace status", () => {
  it("filters advances by their transaction dates and includes source IDs", async () => {
    await db.putItem({
      pk: "ADVANCE#a1", sk: "ADVANCE#a1", id: "a1", entityType: "Advance", amount: 90,
      advanceDate: "2025-02-02", side: "sales", status: "open",
    });
    const lines = async (day: string) => {
      const result = await request(`/reports/balance-sheet?as_of=${day}`);
      const statement = await result.json();
      expect(statement.as_of).toBe(day);
      return statement.assets.flatMap((section: { items: unknown[] }) => section.items);
    };
    const linked = expect.objectContaining({ id: "a1", source: "advances", amount: 90 });
    expect(await lines("2025-02-01")).not.toContainEqual(linked);
    expect(await lines("2025-02-02")).toContainEqual(linked);
  });

  it("does not seed orders on a Flipkart read or claim that preview data synchronized", async () => {
    const orders = await (await request("/flipkart/orders")).json();
    expect(orders).toMatchObject({ orders: [] });
    expect(fake.allItems()).toHaveLength(0);
    const status = await (await request("/flipkart/sync-status")).json();
    expect(status.sync_status.length).toBeGreaterThan(0);
    expect(status.sync_status.some((m: { status: string }) => m.status === "SYNCHRONIZED")).toBe(false);
  });

  it("reserves channel synchronization for operations and administrator roles", async () => {
    actor.roles = ["sales_rep"];
    for (const path of ["/channels/shopify/sync", "/amazon/sync", "/myntra/inventory/search", "/flipkart/sync"]) {
      expect((await request(path, "POST")).status).toBe(403);
    }
  });
});

// Confirmed finance, product, and permission rules (client checklist, section 9).
function asUser(id: string, role: string) {
  actor.userId = id;
  actor.email = `${id}@example.test`;
  actor.roles = [role];
}

function events(action: string) {
  return fake.allItems("AuditLog").filter((row) => row.action === action);
}

async function jsonOk(path: string, method = "GET", data?: unknown) {
  const response = await request(path, method, data);
  const result = await response.json();
  if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}: ${result.error}`);
  return result;
}

async function extraInvoice(debtorId: string, id = "inv2", status = "approved") {
  const key = `INVOICE#${id}`;
  await db.putItem({
    pk: key, sk: key, entityType: "Invoice", id, invoiceNumber: `SALE-${id}`,
    clientId: "seller", debtorId, status, amount: 100, amountReceived: null,
    issueDate: db.todayDate(), dueDate: db.todayDate(), createdAt: db.nowISO(), updatedAt: db.nowISO(),
  });
}

async function raiseCredit(amount = 40, status = "pending") {
  return jsonOk("/credit-debit-notes", "POST", {
    kind: "credit", invoice_id: "inv", note_number: "CN-001", reason: "Price correction", amount, status,
    created_by: "ignored", applied_amount: 50, approved_by: "ignored",
  });
}

async function approveCredit(amount: number, role = "factor_admin") {
  const pending = await raiseCredit(amount);
  expect(pending).toMatchObject({ created_by: "admin", approved_by: null, applied_amount: 0, status: "pending" });
  asUser("reviewer", role);
  return jsonOk(`/credit-debit-notes/${pending.id}`, "PUT", { status: "approved" });
}

describe("Invoice cancellation and customer credits", () => {
  it("cancels a draft once, retaining the original document and audited decision", async () => {
    await extraInvoice("customer", "draft", "draft");
    const result = await jsonOk("/invoices/draft", "PUT", { status: "cancelled", amount: 1 });
    expect(result).toMatchObject({ status: "cancelled", amount: 100, cancelled_by: "admin", cancelled_at: expect.any(String) });
    expect(events("invoice.cancelled")).toMatchObject([{ target: "draft", actorId: "admin" }]);
    expect((await request("/invoices/draft", "PUT", { status: "approved" })).status).toBe(409);
    expect((await Invoice.get("draft"))?.status).toBe("cancelled");
  });

  it.each(["pending", "issued", "approved", "paid"])("protects a %s invoice against deletion, reset or direct correction", async (status) => {
    await extraInvoice("customer", "inv", status);
    const original = await Invoice.get("inv");
    for (const patch of [{ status: "cancelled" }, { status: "draft" }, { amount: 0 }]) {
      const result = await request("/invoices/inv", "PUT", patch);
      expect(result.status).toBe(409);
      expect((await result.json()).error).toMatch(/credit note or reversal/i);
    }
    expect((await request("/invoices/inv", "DELETE")).status).toBe(409);
    expect(await Invoice.get("inv")).toEqual(original);
  });

  it.each(["factor_admin", "checker", "super_admin"])("%s approval posts credit immediately, not a refund or cash receipt", async (role) => {
    const debtor = await seedInvoice();
    const original = await Invoice.get("inv");
    const note = await approveCredit(40, role);
    expect(note).toMatchObject({ debtor_id: debtor.id, status: "approved", approved_by: "reviewer", approved_at: expect.any(String) });
    expect(events("credit_note.approved")).toMatchObject([{ actorId: "reviewer", detail: {
      reason: "Price correction", createdBy: "admin", approvedBy: "reviewer", approvedAt: note.approved_at,
    } }]);
    expect((await Payments.partyLedger(debtor.id)).totals).toMatchObject({ balance: 30, received: 30, refunds: 0, outstandingOnInvoices: 70 });
    expect((await jsonOk("/reports/debtors"))[0]).toMatchObject({ outstanding: 30, unapplied_credit: 40 });
    expect(await Invoice.get("inv")).toEqual(original);
    expect(fake.allItems("CustomerRefund")).toHaveLength(0);
  });

  it("requires a reason and independent approval, even for an admin; allows submission and cancellation", async () => {
    await seedInvoice();
    const invalid = { kind: "credit", invoiceId: "inv", noteNumber: "CN-X", amount: 5 };
    expect((await request("/credit-debit-notes", "POST", invalid)).status).toBe(400);
    expect((await request("/credit-debit-notes", "POST", { ...invalid, reason: "Correction", status: "approved" })).status).toBe(400);
    const note = await raiseCredit(5, "draft");
    const path = `/credit-debit-notes/${note.id}`;
    expect((await jsonOk(path, "PUT", { action: "submit" })).status).toBe("pending");
    expect((await request(path, "PUT", { status: "approved" })).status).toBe(403);
    asUser("treasury", "treasury");
    expect((await request(path, "PUT", { status: "approved" })).status).toBe(403);
    asUser("admin", "factor_admin");
    expect((await jsonOk(path, "DELETE")).status).toBe("cancelled");
    expect(fake.allItems("CreditDebitNote")).toHaveLength(1);
    expect(events("credit_note.approved")).toHaveLength(0);
  });

  it("corrects an issued invoice with a credit, preserving face value and avoiding a second balance deduction", async () => {
    const debtor = await seedInvoice();
    const note = await approveCredit(70);
    const path = `/credit-debit-notes/${note.id}/apply`;
    const posted = await jsonOk(path, "POST", { invoice_ids: ["inv"] });
    expect(posted).toMatchObject({ status: "applied", applied_amount: 70, applied_invoice_id: "inv" });
    expect(await Invoice.get("inv")).toMatchObject({ amount: 100, creditApplied: 70, amountReceived: 30, status: "paid" });
    expect((await Payments.partyLedger(debtor.id)).totals).toMatchObject({ received: 30, balance: 0, outstandingOnInvoices: 0 });
    expect((await request(path, "POST", { invoice_ids: ["inv"] })).status).toBe(409);
    expect((await request(`/credit-debit-notes/${note.id}`, "DELETE")).status).toBe(409);
    expect(events("credit_note.applied")).toHaveLength(1);
  });

  it("splits credit atomically across two invoices and refuses cross-customer allocation", async () => {
    const debtor = await seedInvoice();
    await extraInvoice(debtor.id);
    await extraInvoice("another", "wrong");
    const note = await approveCredit(60);
    const path = `/credit-debit-notes/${note.id}/apply`;
    expect((await request(path, "POST", { invoice_ids: ["wrong"] })).status).toBe(400);
    const split = [{ invoice_id: "inv", amount: 20 }, { invoice_id: "inv2", amount: 40 }];
    const result = await jsonOk(path, "POST", { allocations: split });
    expect(result.allocations).toMatchObject(split);
    expect(Invoice.balanceOutstanding((await Invoice.get("inv"))!)).toBe(50);
    expect(Invoice.balanceOutstanding((await Invoice.get("inv2"))!)).toBe(60);
    expect((await Payments.partyLedger(debtor.id)).totals.balance).toBe(110);
    expect((await jsonOk("/reports/debtors"))[0]).toMatchObject({ outstanding: 110, unapplied_credit: 0 });
  });

  it("requires a real transaction reference to record a refund; only the remaining credit can be refunded", async () => {
    const debtor = await seedInvoice();
    const note = await approveCredit(60);
    const path = `/credit-debit-notes/${note.id}`;
    await jsonOk(`${path}/apply`, "POST", { allocations: [{ invoice_id: "inv", amount: 20 }] });
    expect((await request(path, "PUT", { status: "refunded" })).status).toBe(400);
    expect((await request(`${path}/refund`, "POST", {})).status).toBe(400);
    expect(fake.allItems("CustomerRefund")).toHaveLength(0);
    const refunded = await jsonOk(`${path}/refund`, "POST", { reference: "REFUND-1" });
    expect(refunded).toMatchObject({ status: "refunded", refund: { reference: "REFUND-1", amount: 40 } });
    expect(fake.allItems("CustomerRefund")).toHaveLength(1);
    expect((await Payments.partyLedger(debtor.id)).totals).toMatchObject({ balance: 50, received: 30, refunds: 40 });
    expect((await request(`${path}/refund`, "POST", { reference: "REFUND-1" })).status).toBe(409);
  });

  it("keeps credit distinct from cash during bulk allocation and reversal", async () => {
    const debtor = await seedInvoice();
    const note = await approveCredit(20);
    const result = await Payments.processCustomerPayment({
      debtorId: debtor.id, paymentDate: db.todayDate(), amount: 50, mode: "manual", clientId: actor.userId,
      actor: actor.email, selectedInvoiceIds: ["inv"], settleCreditNoteIds: [note.id],
    });
    expect(await Invoice.get("inv")).toMatchObject({ amountReceived: 80, creditApplied: 20, status: "paid" });
    expect((await Payments.partyLedger(debtor.id)).totals).toMatchObject({ received: 80, balance: 0 });
    await Payments.reverseBulkPayment(result.paymentId, actor.email);
    expect((await Payments.partyLedger(debtor.id)).totals).toMatchObject({ received: 30, balance: 50 });
    expect((await jsonOk("/credit-debit-notes"))[0]).toMatchObject({ status: "approved", remaining_credit: 20 });
  });
});

describe("Purchase invoice approval", () => {
  it("allows the recorder to approve the same invoice for payment, with no checker queue", async () => {
    asUser("recorder", "procurement");
    const line = { productId: "sku", name: "Stock", unitPrice: 100, orderedQty: 1, invoiceQty: 1, gstRate: 0 };
    await db.putItem({ pk: "GOODS_PO#po", sk: "GOODS_PO#po", entityType: "GoodsPurchaseOrder", id: "po",
      poNumber: "PO-1", status: "approved", clientId: actor.userId, vendorId: "vendor", lines: [line] });
    const invoice = await jsonOk("/purchase-invoices", "POST", {
      vendor_id: "vendor", supplier_name: "Local supplier", invoice_number: "SUP-01", goods_purchase_order_id: "po", lines: [line],
    });
    expect(invoice).toMatchObject({ status: "draft", created_by: actor.userId, created_at: expect.any(String) });
    const path = `/purchase-invoices/${invoice.id}`;
    const approved = await jsonOk(path, "PUT", { status: "approved_for_payment", approved_by: "ignored" });
    expect(approved).toMatchObject({ approved_by: "recorder", created_by: "recorder", approved_at: expect.any(String),
      ready_for_payment_at: expect.any(String), status: "approved_for_payment" });
    expect(events("purchase_invoice.created")).toHaveLength(1);
    expect(events("purchase_invoice.approved")).toMatchObject([{ actorId: "recorder", detail: { createdBy: "recorder" } }]);
    await vi.waitFor(() => expect(fake.allItems("WorkflowTask").some((t) => t.ownerRole === "treasury")).toBe(true));
    expect(fake.allItems("WorkflowTask").some((t) => t.ownerRole === "checker")).toBe(false);
    expect(mail.notifyPendingApprovers).toHaveBeenCalledWith(expect.objectContaining({ stage: "treasury" }));
    expect(mail.notifyPendingApprovers).not.toHaveBeenCalledWith(expect.objectContaining({ stage: "checker" }));
  });
});

async function submitProof(amount = 70, utr = "SYNTHETIC-UTR-1") {
  const result = await jsonOk("/payment-receipts", "POST", { invoice_id: "inv", amount, utr });
  expect(result).toMatchObject({ status: "submitted", amount });
  return `/payment-receipts/${result.id}`;
}

describe("Payment proof, recording and allocation", () => {
  it("uses the stored full amount, records once, and updates the invoice and audit trail", async () => {
    const debtor = await seedInvoice();
    const path = await submitProof();
    asUser("finance", "treasury");
    const result = await jsonOk(`${path}/verify`, "POST", { amount_mode: "full", invoice_ids: ["inv"], other_amount: 1 });
    expect(result).toMatchObject({ status: "verified", recorded_amount: 70, payment_status: "recorded", allocation_status: "fully_allocated", remaining: 0 });
    expect(fake.allItems("BulkPayment")).toMatchObject([{ id: result.payment_id, amount: 70, debtorId: debtor.id, remaining: 0 }]);
    expect(await Invoice.get("inv")).toMatchObject({ amountReceived: 100, status: "paid" });
    expect((await Payments.partyLedger(debtor.id)).totals).toMatchObject({ balance: 0, received: 100 });
    for (const action of ["payment.proof_verified", "payment.recorded", "payment.allocation"]) {
      expect(events(action)).toMatchObject([{ actorId: "finance", createdAt: expect.any(String) }]);
    }
  });

  it("uses the Other amount for a partial invoice payment without replacing the evidence", async () => {
    await seedInvoice();
    const path = await submitProof(100);
    const result = await jsonOk(`${path}/verify`, "POST", { amount_mode: "other", other_amount: 12.34, invoice_ids: ["inv"] });
    expect(result).toMatchObject({ amount: 100, recorded_amount: 12.34, allocation_status: "fully_allocated" });
    expect(await Receipt.verifiedTotalForInvoice("inv")).toBe(12.34);
    expect(await Invoice.get("inv")).toMatchObject({ amountReceived: 42.34, status: "partially_paid" });
    expect(Invoice.balanceOutstanding((await Invoice.get("inv"))!)).toBe(57.66);
  });

  it("rejects missing, invalid, excessive, mismatched or repeated allocations without a partial posting", async () => {
    await seedInvoice();
    await extraInvoice("other-customer", "wrong");
    const path = await submitProof();
    for (const value of [undefined, -10, 0, 70.01, 0.001, "bad"]) {
      const response = await request(`${path}/verify`, "POST", { amount_mode: "other", other_amount: value, invoice_ids: ["inv"] });
      expect(response.status).toBe(400);
    }
    for (const ids of [[], ["inv", "inv"], ["wrong"], ["missing"]]) {
      expect((await request(`${path}/verify`, "POST", { invoice_ids: ids })).status).toBe(400);
    }
    expect((await request(`${path}/verify`, "POST", { allocations: [{ invoice_id: "inv", amount: 71 }] })).status).toBe(400);
    expect(fake.allItems("BulkPayment")).toHaveLength(0);
    expect(fake.allItems("PaymentReceipt")[0].status).toBe("submitted");
    expect((await Invoice.get("inv"))?.amountReceived).toBe(30);
  });

  it("splits a payment across the selected invoices, posts no cash to any other invoice", async () => {
    const debtor = await seedInvoice();
    await extraInvoice(debtor.id);
    const path = await submitProof(100);
    const result = await jsonOk(`${path}/verify`, "POST", { amount_mode: "full", invoice_ids: ["inv", "inv2"] });
    expect(result.allocations).toMatchObject([{ invoice_id: "inv", amount: 70 }, { invoice_id: "inv2", amount: 30 }]);
    expect(await Receipt.verifiedTotalForInvoice("inv")).toBe(70);
    expect(await Receipt.verifiedTotalForInvoice("inv2")).toBe(30);
    expect((await Payments.partyLedger(debtor.id)).totals.balance).toBe(70);
  });

  it("lists unallocated and partially allocated exceptions, then clears the exception without another receipt", async () => {
    const debtor = await seedInvoice();
    await extraInvoice(debtor.id);
    const path = await submitProof(100);
    const result = await jsonOk(`${path}/verify`, "POST", { amount_mode: "full", unallocated: true });
    expect(result).toMatchObject({ allocation_status: "unallocated", remaining: 100 });
    const [exception] = await jsonOk("/payment-receipts");
    expect(exception).toMatchObject({ payment_id: result.payment_id, allocation_status: "unallocated", remaining: 100 });
    const partial = await jsonOk(`${path}/allocate`, "POST", { invoice_ids: ["inv"], version: result.updated_at });
    expect(partial).toMatchObject({ allocation_status: "partially_allocated", remaining: 30 });
    expect((await request(`${path}/allocate`, "POST", { invoice_ids: ["inv2"], version: result.updated_at })).status).toBe(409);
    const complete = await jsonOk(`${path}/allocate`, "POST", { invoice_ids: ["inv2"], version: partial.updated_at });
    expect(complete).toMatchObject({ allocation_status: "fully_allocated", remaining: 0 });
    expect(fake.allItems("BulkPayment")).toMatchObject([{ amount: 100, remaining: 0, id: result.payment_id }]);
    expect((await Payments.partyLedger(debtor.id)).totals).toMatchObject({ balance: 70, received: 130, unappliedPayments: 0 });
  });

  it("handles concurrent verification, refresh and duplicate references without duplicate payments", async () => {
    const debtor = await seedInvoice();
    await extraInvoice(debtor.id);
    const path = await submitProof(10);
    const retry = () => jsonOk(`${path}/verify`, "POST", { invoice_ids: ["inv"] });
    const [first, second] = await Promise.all([retry(), retry()]);
    expect(first.payment_id).toBe(second.payment_id);
    expect((await retry()).payment_id).toBe(first.payment_id);
    const dup = await submitProof(10);
    expect((await request(`${dup}/verify`, "POST", { invoice_ids: ["inv2"] })).status).toBe(409);
    expect(fake.allItems("BulkPayment")).toHaveLength(1);
    expect((await Invoice.get("inv"))?.amountReceived).toBe(40);
    expect((await Invoice.get("inv2"))?.amountReceived).toBeNull();
    expect(events("payment.recorded")).toHaveLength(1);
    expect((await request(`${path}/reject`, "POST", { reason: "late rejection" })).status).toBe(400);
  });

  it("prevents a rejected or unverified submission from posting", async () => {
    await seedInvoice();
    const path = await submitProof();
    actor.roles = ["sales_rep"];
    expect((await request(`${path}/verify`, "POST", { invoice_ids: ["inv"] })).status).toBe(403);
    asUser("review", "treasury");
    expect((await jsonOk(`${path}/reject`, "POST", { reason: "Incorrect reference" })).status).toBe("rejected");
    expect((await request(`${path}/verify`, "POST", { invoice_ids: ["inv"] })).status).toBe(409);
    expect(fake.allItems("BulkPayment")).toHaveLength(0);
  });
});

describe("Catalogue authorisation and field audit", () => {
  const product = { sku: "SAMPLE", name: "Local item", hsn_code: "1234", unit_price: 100 };
  it.each(["factor_admin", "super_admin", "procurement", "warehouse"])("%s creates and edits audited products", async (role) => {
    asUser("editor", role);
    const item = await jsonOk("/products", "POST", product);
    const path = `/products/${item.id}`;
    await jsonOk(path, "PUT", { sku: "UPDATED", reason: "Correct supplier SKU" });
    await jsonOk(path, "PATCH", { description: "Edited", gst_rate: 5, reorder_level: 25 });
    expect(events("product.created")).toMatchObject([{ actorId: "editor", target: item.id, detail: { sku: product.sku } }]);
    const updates = events("product.updated");
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ createdAt: expect.any(String), actorId: "editor", detail: {
      sku: "UPDATED", reason: "Correct supplier SKU", changes: [{ field: "sku", oldValue: product.sku, newValue: "UPDATED" }],
    } });
    expect(updates[1].detail.changes.map((c: any) => c.field)).toEqual(expect.arrayContaining(["description", "gstRate", "reorderLevel"]));
  });

  it.each(["client", "sales_rep", "treasury", "checker", "reporting_manager", "operations", "general"])("%s cannot write through direct product APIs", async (role) => {
    asUser("viewer", role);
    for (const path of ["/products", "/products/create-hierarchy", "/products/bulk-variants"]) {
      expect((await request(path, "POST", product)).status).toBe(403);
    }
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      expect((await request("/products/item", method, product)).status).toBe(403);
    }
    expect(fake.allItems("Product")).toHaveLength(0);
  });

  it("restricts archival to administrators and keeps the historical SKU", async () => {
    const productRow = await jsonOk("/products", "POST", product);
    const path = `/products/${productRow.id}`;
    actor.roles = ["warehouse"];
    expect((await request(path, "DELETE")).status).toBe(403);
    expect((await request(path, "PATCH", { status: "inactive" })).status).toBe(403);
    actor.roles = ["factor_admin"];
    await jsonOk(path, "DELETE");
    expect(fake.allItems("Product")).toMatchObject([{ status: "inactive", archivedBy: "admin" }]);
    expect(events("product.archived")).toHaveLength(1);
    expect(await jsonOk("/products")).toHaveLength(0);
  });
});

describe("Per-user alerts and bank privacy", () => {
  it("stores one read receipt per reader while retaining global resolution", async () => {
    const alert = await Alert.create({ type: "low_stock", message: "Read per user" });
    const read = () => jsonOk(`/alerts/${alert.id}/read`, "PUT");
    const first = await read();
    expect(first).toMatchObject({ is_read: true, read_at: expect.any(String) });
    expect((await read()).read_at).toBe(first.read_at);
    expect(fake.allItems("AlertRead")).toHaveLength(1);
    asUser("second", "client");
    expect(await jsonOk("/alerts")).toMatchObject([{ is_read: false, read_at: null }]);
    asUser("admin", "factor_admin");
    expect(await jsonOk("/alerts")).toMatchObject([{ is_read: true, read_at: first.read_at }]);
    await jsonOk(`/alerts/${alert.id}/resolve`, "PUT");
    asUser("second", "client");
    expect(await jsonOk("/alerts")).toEqual([]);
    expect(await jsonOk("/alerts?status=resolved")).toMatchObject([{ is_read: false, resolved_by: "admin" }]);
  });

  it("masks Settings on read and save, reauthenticates admins, and never audits full bank data", async () => {
    const password = randomUUID();
    const account = Array.from({ length: 10 }, () => Math.floor(Math.random() * 10)).join("") + "4395";
    await db.putItem({ pk: "USER#admin", sk: "USER#admin", entityType: "User", id: "admin", roles: ["factor_admin"],
      passwordHash: await bcrypt.hash(password, 4) });
    const saved = await jsonOk("/invoice-templates", "PUT", { bank_ac_no: account, bank_details: `Account ${account}` });
    expect(saved.bank_ac_no === "******4395").toBe(true);
    expect(JSON.stringify(saved).includes(account)).toBe(false);
    const reveal = (value: string) => request("/invoice-templates/reveal-bank", "POST", { password: value });
    actor.roles = ["client"];
    const masked = await jsonOk("/invoice-templates");
    expect(masked.bank_ac_no === "******4395").toBe(true);
    expect(JSON.stringify(masked).includes(account)).toBe(false);
    expect((await reveal(password)).status).toBe(403);
    actor.roles = ["factor_admin"];
    await jsonOk("/invoice-templates", "PUT", { bank_ac_no: masked.bank_ac_no, bank_details: masked.bank_details, terms: "Local test" });
    expect((await reveal("incorrect")).status).toBe(403);
    const allowed = await reveal(password);
    expect(allowed.ok).toBe(true);
    expect(allowed.headers.get("cache-control")).toContain("no-store");
    expect((await allowed.json()).bank_ac_no === account).toBe(true);
    expect(events("settings.bank_changed")).toHaveLength(1);
    expect(events("settings.bank_revealed")).toHaveLength(1);
    const log = JSON.stringify(fake.allItems("AuditLog"));
    expect(log.includes(account) || log.includes(password)).toBe(false);
  });
});

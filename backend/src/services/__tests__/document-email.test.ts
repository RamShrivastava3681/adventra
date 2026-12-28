/** Which emailed documents ask for a decision: only a purchase order carries an approval link. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn(async (_mail: any) => ({})) }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("../../dynamodb.js", () => ({ scanByType: vi.fn(async () => []) }));

import { config } from "../../config.js";
import { sendDocumentEmail, type EmailedDocument } from "../../email.js";

const send = (kind: EmailedDocument) => sendDocumentEmail({
  kind, number: "DOC-1", grandTotal: 1000, date: "2027-01-10", customerName: "Party", customerEmail: "party@local.test",
  companyName: "Adventra", pdfBuffer: Buffer.from("%PDF"), pdfFilename: "DOC-1.pdf", approvalUrl: "https://app.test/approve/token",
});

describe("document emails", () => {
  beforeEach(() => {
    sendMail.mockClear();
    Object.assign(config.smtp, { host: "local", user: "qa@local.test", pass: "x" });
    Object.assign(config.admin, { email: "admin@local.test" });
  });

  it.each(["sales_order", "sales_invoice", "purchase_invoice"] as const)("%s is sent with its PDF and no approval link", async (kind) => {
    expect(await send(kind)).toBe(true);
    const mail = sendMail.mock.calls[0][0];
    expect(mail.html).not.toContain("/approve/");
    expect(mail.subject).not.toMatch(/approve/i);
    expect(mail.attachments).toHaveLength(1);
  });

  it("a purchase order asks the supplier to approve or reject", async () => {
    expect(await send("purchase_order")).toBe(true);
    const mail = sendMail.mock.calls[0][0];
    expect(mail.html).toContain("https://app.test/approve/token");
    expect(mail.subject).toContain("please review and approve");
  });
});

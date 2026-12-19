import * as ExpectedInflow from "../models/expected-inflow.js";
import type { ExpectedInflow as InflowType, InflowStatus } from "../models/expected-inflow.js";
import * as ExpectedOutflow from "../models/expected-outflow.js";
import type { ExpectedOutflow as OutflowType, OutflowStatus } from "../models/expected-outflow.js";
import * as Debtor from "../models/debtor.js";
import * as Vendor from "../models/vendor.js";

// ---------------------------------------------------------------------------
// Sales Invoice → Expected Inflow sync
// ---------------------------------------------------------------------------

/**
 * When a sales invoice is created, create or update the linked expected inflow.
 * Uses deterministic linking via source="invoice" + sourceId=invoiceId.
 */
export async function syncInvoiceToInflow(invoice: any): Promise<void> {
  const clientId = invoice.clientId;
  const invoiceId = invoice.id;

  // Cash outstanding is net of advances and identified credit allocations.
  const grandTotal = Number(invoice.grandTotal) || Number(invoice.amount) || 0;
  const advanceDeducted = Number(invoice.advanceDeducted) || 0;
  const amountReceived = Number(invoice.amountReceived) || 0;
  const outstanding = Math.max(0, grandTotal - advanceDeducted - amountReceived - Number(invoice.creditApplied ?? 0));

  if (outstanding <= 0) return; // Fully paid or zero-value invoice

  // Resolve customer details from debtor (for name + credit period)
  let customerName: string | null = null;
  let creditPeriodDays = 30; // default
  if (invoice.debtorId) {
    try {
      const debtor = await Debtor.get(invoice.debtorId);
      customerName = debtor?.name || null;
      if (debtor?.paymentTermsDays && debtor.paymentTermsDays > 0) {
        creditPeriodDays = debtor.paymentTermsDays;
      }
    } catch {
      // Swallow — don't block invoice creation
    }
  }

  // Determine expected date: the invoice due date (paid amounts are tracked
  // on the paid date by the caller/engine). Falls back to issue date +
  // customer credit period when no due date is set.
  let expectedDate = invoice.dueDate || null;
  if (!expectedDate && invoice.issueDate) {
    const d = new Date(invoice.issueDate + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + creditPeriodDays);
    expectedDate = d.toISOString().slice(0, 10);
  }

  if (!expectedDate) return; // No date → can't forecast

  // Upsert: find existing inflow for this invoice, or create new
  const existing = await ExpectedInflow.findBySource(clientId, "invoice", invoiceId);

  if (existing) {
    // Update existing inflow if invoice details changed
    const updates: Partial<InflowType> = {};
    if (existing.amount !== outstanding) updates.amount = outstanding;
    if (existing.expectedDate !== expectedDate) updates.expectedDate = expectedDate;
    if (customerName && existing.customerName !== customerName) updates.customerName = customerName;

    // If invoice is now paid, mark inflow as received
    const invoiceStatus = invoice.status;
    if (invoiceStatus === "paid") {
      updates.status = "RECEIVED";
    } else if (invoiceStatus === "partially_paid") {
      updates.status = "PARTIALLY_RECEIVED";
    }

    if (Object.keys(updates).length > 0) {
      await ExpectedInflow.update(existing.id, updates);
    }
  } else {
    // Determine status from invoice status
    let status: InflowStatus = "EXPECTED";
    if (invoice.status === "paid") status = "RECEIVED";
    else if (invoice.status === "partially_paid") status = "PARTIALLY_RECEIVED";

    await ExpectedInflow.create({
      clientId,
      type: "CUSTOMER_COLLECTION",
      source: "invoice",
      sourceId: invoiceId,
      customerId: invoice.debtorId || null,
      customerName,
      amount: outstanding,
      expectedDate,
      confidence: invoice.collectionConfidence || 80,
      status,
      ownerId: invoice.followUpOwner || null,
      ownerName: null,
      notes: invoice.collectionNotes || `Invoice ${invoice.invoiceNumber}`,
    });
  }
}

/**
 * When a customer payment is recorded on an invoice, update the linked inflow.
 */
export async function syncInvoicePaymentToInflow(
  invoice: any,
  paymentAmount: number
): Promise<void> {
  const clientId = invoice.clientId;

  // Find the linked inflow
  const existing = await ExpectedInflow.findBySource(clientId, "invoice", invoice.id);
  if (!existing) {
    // No inflow exists yet — create one with the remaining balance
    await syncInvoiceToInflow(invoice);
    return;
  }

  // Recompute outstanding
  const grandTotal = Number(invoice.grandTotal) || Number(invoice.amount) || 0;
  const advanceDeducted = Number(invoice.advanceDeducted) || 0;
  // After the payment was recorded, amountReceived on the invoice is already updated
  const totalReceived = Number(invoice.amountReceived) || 0;
  const outstanding = Math.max(0, grandTotal - advanceDeducted - totalReceived - Number(invoice.creditApplied ?? 0));

  if (outstanding <= 0.01) {
    // Fully paid → mark inflow as received, remove from forecast
    await ExpectedInflow.update(existing.id, { status: "RECEIVED" });
  } else {
    // Partial payment → update amount
    await ExpectedInflow.update(existing.id, {
      amount: outstanding,
      status: "PARTIALLY_RECEIVED",
    });
  }
}

/**
 * When a sales invoice is cancelled, its expected inflow must leave the forecast.
 */
export async function cancelInvoiceInflow(invoice: any): Promise<void> {
  const existing = await ExpectedInflow.findBySource(invoice.clientId, "invoice", invoice.id);
  if (existing && existing.status !== "CANCELLED") {
    await ExpectedInflow.update(existing.id, { status: "CANCELLED" });
  }
}

// ---------------------------------------------------------------------------
// Purchase Invoice → Expected Outflow sync
// ---------------------------------------------------------------------------

/**
 * When a purchase invoice is created, create or update the linked expected outflow.
 */
export async function syncPurchaseInvoiceToOutflow(pi: any): Promise<void> {
  const clientId = pi.clientId;
  const piId = pi.id;

  // Compute outstanding: grandTotal − advanceDeducted − amountPaid
  const grandTotal = Number(pi.grandTotal) || Number(pi.amount) || 0;
  const advanceDeducted = Number(pi.advanceDeducted) || 0;
  const amountPaid = Number(pi.amountPaid) || 0;
  const outstanding = Math.max(0, grandTotal - advanceDeducted - amountPaid);

  if (outstanding <= 0) return; // Fully paid

  // Resolve supplier details (for name + credit period)
  let supplierName: string | null = pi.supplierName || null;
  let creditPeriodDays = 30; // default
  if (pi.vendorId) {
    try {
      const vendor = await Vendor.get(pi.vendorId);
      if (!supplierName) supplierName = vendor?.name || null;
      if (vendor?.paymentTermsDays && vendor.paymentTermsDays > 0) {
        creditPeriodDays = vendor.paymentTermsDays;
      }
    } catch {
      // Swallow
    }
  }

  // Determine expected date per priority chain:
  // 1. Agreed payment date (if entered)
  // 2. Supplier invoice due date
  // 3. Purchase invoice date + supplier credit period
  let expectedDate = pi.expectedDate || pi.agreedPaymentDate || pi.dueDate || null;
  if (!expectedDate && pi.issueDate) {
    const d = new Date(pi.issueDate + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + creditPeriodDays);
    expectedDate = d.toISOString().slice(0, 10);
  }
  if (!expectedDate) return;

  const existing = await ExpectedOutflow.findBySource(clientId, "purchase_invoice", piId);

  if (existing) {
    const updates: Partial<OutflowType> = {};
    if (existing.amount !== outstanding) updates.amount = outstanding;
    if (existing.expectedDate !== expectedDate) updates.expectedDate = expectedDate;
    if (supplierName && existing.supplierName !== supplierName) updates.supplierName = supplierName;

    if (pi.status === "paid") {
      updates.status = "PAID";
    } else if (pi.status === "partially_paid") {
      updates.status = "PARTIALLY_PAID";
    }

    if (Object.keys(updates).length > 0) {
      await ExpectedOutflow.update(existing.id, updates);
    }
  } else {
    let status: OutflowStatus = "PLANNED";
    if (pi.status === "paid") status = "PAID";
    else if (pi.status === "partially_paid") status = "PARTIALLY_PAID";
    else if (pi.status === "approved_for_payment") status = "APPROVED";

    await ExpectedOutflow.create({
      clientId,
      type: "SUPPLIER_PAYMENT",
      source: "purchase_invoice",
      sourceId: piId,
      supplierId: pi.vendorId || null,
      supplierName,
      amount: outstanding,
      expectedDate,
      priority: "NORMAL",
      status,
      notes: `Purchase invoice ${pi.invoiceNumber}`,
    });
  }
}

// ---------------------------------------------------------------------------
// Marketplace Dispatch / Sale → Marketplace Settlement sync
// ---------------------------------------------------------------------------

/**
 * When a goods dispatch note of type marketplace_sale is confirmed/created,
 * automatically create or update an expected Marketplace Settlement.
 */
export async function syncMarketplaceDispatchToSettlement(dispatch: any): Promise<void> {
  const clientId = dispatch.clientId;
  if (!clientId || dispatch.dispatchType !== "marketplace_sale") return;

  const dispatchRef = `DISPATCH-${dispatch.id}`;
  const marketplaceName =
    dispatch.channel ||
    dispatch.customerName ||
    "Marketplace";

  // Calculate gross value of the dispatch from lines
  let grossSales = 0;
  if (Array.isArray(dispatch.lines)) {
    for (const ln of dispatch.lines) {
      const qty = Number(ln.dispatchedQty ?? ln.dispatchQty ?? ln.quantity ?? ln.qty) || 0;
      const rate = Number(ln.unitPrice ?? ln.rate ?? ln.price) || 0;
      grossSales += qty * rate;
    }
  }
  if (grossSales <= 0 && dispatch.totalValue) {
    grossSales = Number(dispatch.totalValue) || 0;
  }
  if (grossSales <= 0) grossSales = 0;

  // Expected settlement date: 7 days from dispatch date or today
  const dispatchDate = dispatch.dispatchDate || new Date().toISOString().slice(0, 10);
  const d = new Date(dispatchDate + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 7);
  const expectedSettlementDate = d.toISOString().slice(0, 10);

  // Estimate 15% marketplace fees
  const estFees = Math.round(grossSales * 0.15 * 100) / 100;

  const { findByReference, create: createSettlement, update: updateSettlement } = await import(
    "../models/marketplace-settlement.js"
  );

  const existing = await findByReference(clientId, dispatchRef);
  if (existing) {
    await updateSettlement(existing.id, {
      grossSales,
      marketplaceFees: estFees,
      expectedSettlementDate,
      marketplaceName,
      status: dispatch.status === "cancelled" ? "DISPUTED" : "EXPECTED",
    });
  } else if (grossSales > 0) {
    await createSettlement({
      clientId,
      marketplaceName,
      grossSales,
      marketplaceFees: estFees,
      deductions: 0,
      refundsReturns: 0,
      expectedSettlementDate,
      settlementReference: dispatchRef,
      settlementPeriod: dispatch.soNumber ? `SO #${dispatch.soNumber}` : undefined,
      notes: `Auto-generated from dispatch ${dispatch.dispatchNumber || dispatch.id.slice(0, 8)}`,
      status: "EXPECTED",
    });
  }
}

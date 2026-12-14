# 07 — Database and Data Integrity Audit

## 1. Technology and design

- **AWS DynamoDB, single table.** Default table name `adventra` (`DYNAMODB_TABLE`).
- Access through `DynamoDBDocumentClient` (`backend/src/dynamodb.ts`).
- Key pattern:

| Attribute | Meaning |
|---|---|
| `pk` | Primary key (usually `ENTITY#id`, `USER#id`, `USEREMAIL#email`) |
| `sk` | Sort key (usually equal to `pk`) |
| `gsi1pk` | `CLIENT#{clientId}` |
| `gsi1sk` | `EntityType#{date}` or `User#date` |
| `gsi2pk` | `entityType` |
| `gsi2sk` | `EntityType#{date|id}` |
| `entityType` | Discriminator used by every list query |
| `isDemoData`, `tenantId` | Demo-tenant isolation |

- Entity reads use GSI2 (`scanByType` → `readAllByEntityType` with caps). Tally export uses `listAllByType` (uncapped). Keys-only GSI mode is supported and hydrates with BatchGet.
- No migrations framework. Index creation is a script (`create-indexes.mjs`), GSI backfill is `lib/backfill-runner.ts` + scripts, TTL is enabled by `enable-ttl.mjs`.

## 2. Entity catalogue (69 model files)

| Model file | entityType | Domain | Key fields / purpose |
|---|---|---|---|
| `user.ts` | User, UserEmail | Identity | email, passwordHash, roles, reportingManagerId, lastSeen*, photoUrl |
| `audit-log.ts` | AuditLog | Audit | actor, action, target, detail, ip, statusCode |
| `domain-event.ts` | DomainEvent | Audit/eventing | event name, payload |
| `doc-timeline.ts` | DocTimeline | Audit | docType, docId, kind, actor, prev/new status |
| `notification-log.ts` | NotificationLog | Messaging | kind, taskId, recipients, sent, error |
| `reminder-log.ts` | ReminderLog | Messaging | invoice/purchase reminder history |
| `reminder-settings.ts` | ReminderSettings | Config | reminder toggles |
| `workflow-task.ts` | WorkflowTask | Workflow | stage, ownerRole, status, dueDate, linkedDocs |
| `workflow-settings.ts` | WorkflowSettings | Config | email toggles, escalation |
| `submission.ts` | Submission | Workflow | workspace submissions |
| `alert.ts` | Alert | Ops | type, message, read flag |
| `product.ts` | Product | Catalogue | sku, name, category, HSN, GST, prices, stock fields |
| `sku-master.ts` | SkuMaster | Catalogue | category/gender/colour/size masters |
| `catalogue-settings.ts` | CatalogueSettings | Config | default minimum margin |
| `stock-movement.ts` | StockMovement | Inventory | product, qty, direction, reason, status, location |
| `stock-location.ts` | StockLocation | Inventory | location master |
| `inventory-channel-update.ts` | InventoryChannelUpdate | Marketplace | channel inventory push events |
| `marketplace-allocation.ts` | MarketplaceAllocation | Inventory | channel reservations |
| `debtor.ts` | Debtor | Party | name, GSTIN/PAN, addresses, credit limit, terms |
| `debtor-payment-term.ts` | DebtorPaymentTerm | Party | type, days, advance %, default |
| `supplier.ts` | Supplier | Party | company, GSTIN/PAN, bank, terms |
| `vendor.ts` | Vendor | Party | **duplicate** of Supplier |
| `transporter.ts` | Transporter | Party | carrier master |
| `invoice.ts` | Invoice | Sales | amount, lines, status, IRN/EWB, Tally, payments, NOA |
| `purchase-invoice.ts` | PurchaseInvoice | Purchase | supplier, PO snapshot, line qty/price, approval |
| `purchase-order.ts` | PurchaseOrder | Purchase/Sales | proforma with `side: sales \| purchase` |
| `goods-purchase-order.ts` | GoodsPurchaseOrder | Procurement | catalogue PO, checker approvals |
| `goods-receipt.ts` | GoodsReceipt | Procurement | GRN, credits stock on confirm |
| `goods-sales-order.ts` | GoodsSalesOrder | Sales | catalogue SO, workflow, marketplace links |
| `goods-dispatch.ts` | GoodsDispatch | Warehouse | dispatch pipeline, stock debit |
| `purchase-return.ts` | PurchaseReturn | Purchase | return to supplier, credit |
| `credit-debit-note.ts` | CreditDebitNote | Finance | customer/supplier notes |
| `advance.ts` | Advance | Finance | customer/supplier advances |
| `payment-receipt.ts` | PaymentReceipt | Finance | receipt, verify/reject |
| `bulk-payment.ts` | BulkPayment | Finance | batch allocations/reversals |
| `expense.ts` | Expense | Finance | category, amount, link |
| `recurring-expense.ts` | RecurringExpense | Finance | recurrence |
| `cash-account.ts` | CashAccount | Treasury | bank/cash account, reconcile |
| `cash-flow-settings.ts` | CashFlowSettings | Config | buffer, base currency |
| `expected-inflow.ts` / `expected-outflow.ts` | ExpectedInflow/Outflow | Treasury | forecast items |
| `purchase-commitment.ts` | PurchaseCommitment | Treasury | committed outflow |
| `marketplace-settlement.ts` | MarketplaceSettlement | Treasury | channel payouts |
| `chart-of-account.ts` | ChartOfAccount | Accounting | ledger accounts |
| `journal.ts` | Journal | Accounting | journal entries |
| `models-combined.ts` | ManualBalanceEntry | Accounting | manual balance sheet entries |
| `po-clause.ts` | POClause | Procurement | reusable clause text |
| `tally.ts` | TallyConfig + batches | Integration | Tally environment/batches |
| `eway-bill.ts` | EwayBill | Compliance | EWB number, validity, vehicle |
| `forecast-variable.ts` | ForecastVariable | Planning | forecast parameters/snapshots |
| `marketplace-channel.ts` | MarketplaceChannelOrder | Marketplace | generic channel order |
| `marketplace-demo.ts` | MarketplaceDemoOrder | Marketplace | demo orders |
| `marketplace-return-request.ts` | MarketplaceReturnRequest | Marketplace | returns |
| `marketplace-amazon-order.ts` | MarketplaceAmazonOrder | Amazon | order + TTL |
| `marketplace-amazon-order` (items) | AmazonOrderItem (same file/pattern) | Amazon | line items |
| `marketplace-amazon-sku-mapping.ts` | MarketplaceAmazonSkuMapping | Amazon | SKU mapping |
| `marketplace-amazon-listing.ts` | MarketplaceAmazonListing | Amazon | listings |
| `marketplace-amazon-inventory.ts` | MarketplaceAmazonInventory | Amazon | FBA/inventory |
| `marketplace-amazon-invoice-record.ts` | MarketplaceAmazonInvoiceRecord | Amazon | invoice state |
| `marketplace-amazon-shipment.ts` | MarketplaceAmazonShipment | Amazon | shipment |
| `marketplace-amazon-return.ts` | MarketplaceAmazonReturn | Amazon | return |
| `marketplace-amazon-refund.ts` | MarketplaceAmazonRefund | Amazon | refund |
| `marketplace-amazon-settlement.ts` | MarketplaceAmazonSettlement | Amazon | settlement |
| `marketplace-amazon-exception.ts` | MarketplaceAmazonException | Amazon | failed sync |
| `marketplace-amazon-sync-status.ts` | MarketplaceAmazonSyncStatus | Amazon | sync cursor/status |
| `marketplace-flipkart-order.ts` | MarketplaceFlipkartOrder | Flipkart | order |
| `marketplace-flipkart-inventory.ts` | MarketplaceFlipkartInventory | Flipkart | inventory |
| `marketplace-flipkart-listing.ts` | MarketplaceFlipkartListing | Flipkart | listing |
| `marketplace-flipkart-return.ts` | MarketplaceFlipkartReturn | Flipkart | return |
| `marketplace-myntra.ts` | MarketplaceMyntraOrder | Myntra | order/inventory |

## 3. Relationship map (logical, not enforced)

```
User 1─N WorkflowTask, Submission, AuditLog, NotificationLog
Debtor 1─N Address (embedded), DebtorPaymentTerm, Invoice, GoodsSalesOrder, Advance, CreditDebitNote
Supplier 1─N GoodsPurchaseOrder, PurchaseInvoice, PurchaseReturn, Advance
Vendor 1─N PurchaseInvoice (legacy path)          ← duplicate party
GoodsSalesOrder 1─N lines, GoodsDispatch, Invoice (marketplace), MarketplaceAllocation,
                     MarketplaceReturnRequest, Amazon/Flipkart/Myntra order mirror
PurchaseOrder (proforma) 1─N lines; can convert to GoodsSalesOrder
GoodsPurchaseOrder 1─N lines, GoodsReceipt, PurchaseInvoice
GoodsReceipt 1─N StockMovement (credit)
GoodsDispatch 1─N StockMovement (debit), EwayBill
Invoice 1─N lines, PaymentReceipt, CreditDebitNote, DocTimeline, WorkflowTask, EwayBill
PaymentReceipt / BulkPayment 1─N Invoice allocations
PurchaseInvoice 1─N PurchaseReturn, CreditDebitNote
CashAccount 1─N ExpectedInflow/Outflow, MarketplaceSettlement
ChartOfAccount 1─N Journal lines
StockMovement N─1 Product, StockLocation
```

There are **no foreign keys and no referential constraints**. Deletes rely on application code (`services/party-cascade.ts`, `cascade-delete-dialog.tsx`). A direct delete can orphan invoices, tasks, timeline entries and stock movements.

## 4. Financial data model

- All amounts are JavaScript `number` (IEEE-754 double). Rounding is done with `round2` in `lib/gst.ts` and duplicated helpers in `lib/purchase-returns.ts` (`roundReturn2`).
- GST convention is **inclusive**: `unitPrice` is the final price; `subtotal` is net of GST; `gstTotal` is informational; `grandTotal = Σ lineTotal + freight` (`backend/src/lib/gst.ts:1-16`).
- Invoice outstanding is not a stored field. It is recomputed from `amountReceived`, receipts, credit notes and bulk-payment allocations in different modules.
- Settlement amounts appear as paise in Amazon flows (`payoutPaise`) and rupees elsewhere, with conversion at the boundary.
- `GoodsSalesOrder` stores a `marketplaceSettlement` snapshot object, while `MarketplaceSettlement` and `MarketplaceAmazonSettlement` also exist. The same payout has up to three representations.

## 5. Integrity findings

| ID | Finding | Evidence | Severity |
|---|---|---|---|
| DB-01 | Supplier and Vendor are duplicate entities with overlapping fields and separate CRUD | `models/supplier.ts`, `models/vendor.ts` | High |
| DB-02 | No decimal/currency type; float arithmetic across financial documents | all models, `lib/gst.ts` | Medium |
| DB-03 | Document numbers are generated by reading existing numbers and adding one, with no atomic counter or conditional insert | `lib/doc-series.ts:39-58`; `models/invoice.ts` create path | High |
| DB-04 | No transactional boundary for multi-entity operations (dispatch + stock debit + task + timeline) | `services/dispatch-stock.ts`, route handlers | High |
| DB-05 | No foreign keys; deletes depend on application cascade, which is not used everywhere | `party-cascade.ts`, `components/cascade-delete-dialog.tsx` | Medium |
| DB-06 | `Debtor.list()` ignores `clientId` and scans all debtors | `models/debtor.ts:75` | Medium |
| DB-07 | Amazon order TTL is hard-coded to 7 days, while retention is configurable (`AMAZON_ORDER_RETENTION_DAYS`); raising retention does not extend existing TTLs | `models/marketplace-amazon-order.ts:207`, `config.ts:226` | Medium |
| DB-08 | Fire-and-forget audit and timeline writes can be lost silently | `models/audit-log.ts:30+`, `routes/index.ts:timelineStatus` | Medium |
| DB-09 | Three payout representations | `goods-sales-order.ts:283`, `marketplace-settlement.ts`, `marketplace-amazon-settlement.ts` | Medium |
| DB-10 | Two demo mechanisms: backend tenant flag and frontend fixture store | `lib/demo-context.ts`, `lib/marketplace-demo-store.ts` | Medium |
| DB-11 | GSI2 completeness depends on a manual backfill; config silently falls back only with an explicit flag | `config.ts:35-66`, `lib/backfill-runner.ts` | Medium |
| DB-12 | Denormalised snapshots (supplier name, address, GSTIN on documents) are good for audit but are never reconciled with the master | invoice/purchase models | Informational |
| DB-13 | `Product` carries stock-related fields while `StockMovement` is also the ledger; two sources for on-hand | `models/product.ts`, `models/stock-movement.ts` | Medium |
| DB-14 | No schema version field on records; additive changes only | all models | Informational |

## 6. Migration and operational risks

1. **GSI2 backfill** is a prerequisite for the default read path. If production is deployed before the backfill completes, entity lists are incomplete. The config requires `DYNAMODB_SCAN_SOURCE=scan` or `DYNAMODB_GSI2_VERIFIED=false` to roll back.
2. **Keys-only GSI mode** changes read cost characteristics and requires BatchGet hydration; the fallback is implemented but not exercised by a default test.
3. **No table-level schema** means type drift (string vs number) is only caught by code.
4. **Backup/restore**: `backend/backups` exists, but there is no documented restore procedure or PITR configuration in the repo.
5. **TTL** is enabled by script; if not enabled, Amazon orders accumulate.

## 7. Data that must be protected (and current exposure)

| Data | Where | Current exposure |
|---|---|---|
| Password hashes | `User.passwordHash` | Removed from profile responses (`getProfile`, `/users/:id`), good |
| GSTIN/PAN, addresses, contacts | Debtor, Supplier, Invoice | Globally readable by any authenticated user (SEC-01) |
| Bank details | Supplier | Globally readable |
| IP/geo presence | User.lastSeen* | Masked to self + super admin, good |
| e-Way Bill credentials | DB, encrypted | Not exposed via API; key management in `eway-bill-crypto.ts`/`credentials.ts` |
| Signed e-invoice QR | Invoice fields | Redacted to `[stored]` in JSON responses (`transform.ts:44-70`) |
| Audit log | AuditLog | Read via `/alerts`/`audit.activity`; admin page only in UI, no role guard on the endpoint (see 10) |

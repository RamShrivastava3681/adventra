# Database Architecture

## Database engine

Amazon DynamoDB, single-table design. Table name configured via
`DYNAMODB_TABLE` (default `adventra`). Region via `AWS_REGION` (default
`ap-south-1`). Local development can point `DYNAMODB_ENDPOINT` at DynamoDB
Local.

## Single-table design

All entities live in one DynamoDB table. Each item carries:

| Attribute | Purpose |
|---|---|
| `pk` | Partition key — unique entity identifier, e.g. `USER#<id>`, `PRODUCT#<id>`, `INVOICE#<id>` |
| `sk` | Sort key — usually same as `pk` for point gets; metadata for composite queries |
| `gsi1pk` | GSI1 partition key — `CLIENT#<clientId>` for client-scoped reads |
| `gsi1sk` | GSI1 sort key — `<EntityType>#<createdAt>` for recent-first ordering |
| `gsi2pk` | GSI2 partition key — entity type (`User`, `Product`, `Invoice`, …) for entity-wide reads |
| `gsi2sk` | GSI2 sort key — `<EntityType>#<id>` for stable ordering |
| `entityType` | Discriminator: `User`, `Product`, `Debtor`, `Supplier`, `Invoice`, `PurchaseInvoice`, `PurchaseOrder`, `GoodsPurchaseOrder`, `GoodsReceipt`, `GoodsSalesOrder`, `GoodsDispatch`, `StockMovement`, `Advance`, `Expense`, `ChartOfAccount`, `Journal`, `JournalLine`, `CreditDebitNote`, `ManualBalanceEntry`, `WorkflowTask`, `DocTimeline`, `NotificationLog`, `ReminderLog`, `ReminderSettings`, `Alert`, `CatalogueSettings`, `SkuMaster`, `StockLocation`, `DebtorPaymentTerm`, `EwayBill`, `EwbCredential`, `TallyConfig`, `TallyBatch`, `MarketplaceAllocation`, `MarketplaceAmazonOrder`, `MarketplaceAmazonListing`, `MarketplaceAmazonInventory`, `MarketplaceAmazonShipment`, `MarketplaceAmazonReturn`, `MarketplaceAmazonRefund`, `MarketplaceAmazonSettlement`, `MarketplaceAmazonInvoiceRecord`, `MarketplaceAmazonException`, `MarketplaceAmazonSkuMapping`, `MarketplaceAmazonSyncStatus`, `MarketplaceFlipkartOrder`, `MarketplaceFlipkartInventory`, `MarketplaceFlipkartListing`, `MarketplaceFlipkartReturn`, `MarketplaceChannel`, `MarketplaceDemo`, `Submission`, `CashAccount`, `ExpectedInflow`, `ExpectedOutflow`, `PurchaseCommitment`, `RecurringExpense`, `MarketplaceSettlement`, `MarketplaceAllocation`, `Vendor`, `Transporter`, `PoClause`, `Courier`, etc. |

## Global Secondary Indexes

| Index | Partition key | Sort key | Use |
|---|---|---|---|
| GSI1 | `gsi1pk` = `CLIENT#<clientId>` | `gsi1sk` = `<EntityType>#<ts>` | Client-scoped entity lists (recent first) |
| GSI2 | `gsi2pk` = `<entityType>` | `gsi2sk` = `<entityType>#<id>` | All records of a type (portfolio-wide) |

## Read path configuration

The entity read source is controlled by environment variables
(`DYNAMODB_SCAN_SOURCE`, `DYNAMODB_GSI2_VERIFIED`):

- Default: **GSI2 query** (`gsi2pk = <entityType>`) — normal workflows never
  full-scan the table.
- Escape hatches: `DYNAMODB_SCAN_SOURCE=scan` or
  `DYNAMODB_GSI2_VERIFIED=false` force legacy table scans with a
  `FilterExpression: entityType = :t`.

A staged `gsiKeysOnly` mode (`DYNAMODB_GSI_KEYS_ONLY=true`) returns only `pk`
and `sk` from GSI2 and hydrates full items via `BatchGetItem` (100-key batches,
up to 5 retries).

## Read safety caps

Every bounded read is capped so a runaway scan/query cannot drain the table.
Caps throw rather than silently truncate:

| Cap | Default | Env override |
|---|---|---|
| Max scan pages | 400 | `DYNAMODB_MAX_SCAN_PAGES` |
| Max scan items | 200,000 | `DYNAMODB_MAX_SCAN_ITEMS` |
| Scan timeout | 120,000 ms | `DYNAMODB_SCAN_TIMEOUT_MS` |
| Warn at pages | 20 | `DYNAMODB_WARN_SCAN_PAGES` |
| Warn at items | 10,000 | `DYNAMODB_WARN_SCAN_ITEMS` |

Tally exports use a dedicated uncapped helper (`listAllByType`) so exports are
never truncated.

## Entity key prefixes

| Entity | PK prefix | SK prefix | Notes |
|---|---|---|---|
| User | `USER#` | `USER#` | Login email lookup via `USEREMAIL#<email>` pointer |
| Debtor (customer) | `DEBTOR#` | `DEBTOR#` | `gsi1pk = GLOBAL` |
| Supplier | `SUPPLIER#` | `SUPPLIER#` | |
| Vendor | `VENDOR#` | `VENDOR#` | Legacy supplier master |
| Transporter | `TRANSPORTER#` | `TRANSPORTER#` | |
| Product | `PRODUCT#` | `PRODUCT#` | Catalogue; SKU unique globally |
| SkuMaster | `SKU_MASTER#` | `SKU_MASTER#` | category/gender/color/size masters |
| StockMovement | `STOCK_MOVEMENT#` | `STOCK_MOVEMENT#` | Inventory ledger |
| StockLocation | `STOCK_LOCATION#` | `STOCK_LOCATION#` | Warehouses |
| Invoice (sales) | `INVOICE#` | `INVOICE#` | Sales invoices |
| PurchaseInvoice | `PURCHASE_INVOICE#` | `PURCHASE_INVOICE#` | Supplier invoices |
| PurchaseOrder (proforma) | `PURCHASE_ORDER#` | `PURCHASE_ORDER#` | Proformas / purchase-side POs |
| GoodsPurchaseOrder | `GOODS_PO#` | `GOODS_PO#` | Catalogue-backed purchase orders |
| GoodsReceipt (GRN) | `GOODS_RECEIPT#` | `GOODS_RECEIPT#` | Goods receipt notes |
| GoodsSalesOrder | `GOODS_SO#` | `GOODS_SO#` | Catalogue-backed sales orders |
| GoodsDispatch | `GOODS_DISPATCH#` | `GOODS_DISPATCH#` | Dispatch notes |
| Advance | `ADVANCE#` | `ADVANCE#` | Customer/supplier advances |
| Expense | `EXPENSE#` | `EXPENSE#` | Expense entries |
| ChartOfAccount | `CHART_OF_ACCOUNT#` | `CHART_OF_ACCOUNT#` | COA |
| Journal | `JOURNAL#` | `JOURNAL#` | Journal headers |
| JournalLine | `JOURNAL_LINE#` | `JOURNAL_LINE#` | Journal lines |
| CreditDebitNote | `CREDIT_DEBIT_NOTE#` | `CREDIT_DEBIT_NOTE#` | Supplier debit / customer credit notes |
| ManualBalanceEntry | `MANUAL_BALANCE_ENTRY#` | `MANUAL_BALANCE_ENTRY#` | Manual ledger entries |
| WorkflowTask | `WORKFLOW_TASK#` | `WORKFLOW_TASK#` | Queue tasks |
| DocTimeline | `DOC_TIMELINE#` | `DOC_TIMELINE#` | Document timeline entries |
| NotificationLog | `NOTIFICATION_LOG#` | `NOTIFICATION_LOG#` | Notification log |
| ReminderLog | `REMINDER_LOG#` | `REMINDER_LOG#` | Reminder history |
| ReminderSettings | `REMINDER_SETTINGS#` | `REMINDER_SETTINGS#` | Reminder config |
| Alert | `ALERT#` | `ALERT#` | Low-stock / overdue alerts |
| CatalogueSettings | `CATALOGUE_SETTINGS#` | `CATALOGUE_SETTINGS#` | Default margin config |
| EwayBill | `EWB#` | `EWB#` | E-way bill records |
| EwbCredential | `EWB_CREDENTIAL#` | `EWB_CREDENTIAL#` | NIC/GSP credentials |
| TallyConfig | `TALLY_CONFIG#` | `TALLY_CONFIG#` | Tally company config |
| TallyBatch | `TALLY_BATCH#` | `TALLY_BATCH#` | Tally export batches |
| MarketplaceAllocation | `MARKETPLACE_ALLOCATION#` | `MARKETPLACE_ALLOCATION#` | Channel stock reservations |
| MarketplaceAmazonOrder | `MARKETPLACE_AMAZON_ORDER#` | `MARKETPLACE_AMAZON_ORDER#` | Amazon orders |
| MarketplaceAmazonListing | `MARKETPLACE_AMAZON_LISTING#` | `…` | Amazon listings |
| MarketplaceAmazonInventory | `MARKETPLACE_AMAZON_INVENTORY#` | `…` | Amazon inventory |
| MarketplaceAmazonShipment | `MARKETPLACE_AMAZON_SHIPMENT#` | `…` | Amazon shipments |
| MarketplaceAmazonReturn | `MARKETPLACE_AMAZON_RETURN#` | `…` | Amazon returns |
| MarketplaceAmazonRefund | `MARKETPLACE_AMAZON_REFUND#` | `…` | Amazon refunds |
| MarketplaceAmazonSettlement | `MARKETPLACE_AMAZON_SETTLEMENT#` | `…` | Amazon settlements |
| MarketplaceAmazonInvoiceRecord | `MARKETPLACE_AMAZON_INVOICE#` | `…` | Amazon invoice records |
| MarketplaceAmazonException | `MARKETPLACE_AMAZON_EXCEPTION#` | `…` | Amazon sync exceptions |
| MarketplaceAmazonSkuMapping | `MARKETPLACE_AMAZON_SKU_MAPPING#` | `…` | SKU ↔ channel mappings |
| MarketplaceAmazonSyncStatus | `MARKETPLACE_AMAZON_SYNC_STATUS#` | `…` | Sync status snapshots |
| MarketplaceFlipkartOrder | `MARKETPLACE_FLIPKART_ORDER#` | `…` | Flipkart orders |
| MarketplaceFlipkartInventory | `MARKETPLACE_FLIPKART_INVENTORY#` | `…` | Flipkart inventory |
| MarketplaceFlipkartListing | `MARKETPLACE_FLIPKART_LISTING#` | `…` | Flipkart listings |
| MarketplaceFlipkartReturn | `MARKETPLACE_FLIPKART_RETURN#` | `…` | Flipkart returns |
| ShopifyConnection | `SHOPIFY_CONNECTION#{userId}` | same | One OAuth-authorized Shopify store per Adventra user; tokens stay server-side |
| ShopifyOAuthState | `SHOPIFY_OAUTH_STATE#{sha256(state)}` | same | Short-lived, one-time OAuth state |
| MarketplaceChannel | `MARKETPLACE_CHANNEL#` | `…` | Customer-scoped Shopify channel data; AJIO channel state |
| MarketplaceDemo | `MARKETPLACE_DEMO#` | `…` | Demo marketplace orders |
| Submission | `SUBMISSION#` | `SUBMISSION#` | CRM/HR submissions |
| CashAccount | `CASH_ACCOUNT#` | `CASH_ACCOUNT#` | Bank/cash accounts |
| ExpectedInflow | `EXPECTED_INFLOW#` | `EXPECTED_INFLOW#` | Cash-flow inflows |
| ExpectedOutflow | `EXPECTED_OUTFLOW#` | `EXPECTED_OUTFLOW#` | Cash-flow outflows |
| PurchaseCommitment | `PURCHASE_COMMITMENT#` | `PURCHASE_COMMITMENT#` | PO payment commitments |
| RecurringExpense | `RECURRING_EXPENSE#` | `RECURRING_EXPENSE#` | Recurring expenses |
| MarketplaceSettlement | `MARKETPLACE_SETTLEMENT#` | `MARKETPLACE_SETTLEMENT#` | Channel settlements |
| PoClause | `PO_CLAUSE#` | `PO_CLAUSE#` | PO clause texts |
| DomainEvent | `DOMAIN_EVENT#` | `DOMAIN_EVENT#` | Append-only event log |
| AuditLog | `AUDIT_LOG#` | `AUDIT_LOG#` | Admin audit trail |

## Relationships

- **User → Debtor/Invoice/…**: every business record carries `clientId` = the
  creating user's id. In shared-DB mode all users see the same portfolio.
- **Product → StockMovement**: movements reference `productId`; deleting a
  product cascades to its movements and forecast snapshots (documents keep
  snapshot copies).
- **GoodsPurchaseOrder → GoodsReceipt → StockMovement**: a confirmed GRN
  creates `direction: "in"` movements linked by `goodsReceiptId` and folds
  accepted qty into the PO.
- **GoodsSalesOrder → GoodsDispatch → StockMovement**: a dispatch moved to
  `dispatched` creates `direction: "out"` movements linked by
  `goodsDispatchId` and debits the SO.
- **PurchaseOrder → PurchaseInvoice → PaymentReceipt**: invoices link to a PO;
  receipts link to invoices/proformas; payments accumulate in `amountPaid`.
- **PurchaseInvoice → PurchaseReturn → CreditDebitNote**: a return raises a
  supplier debit note; checker approval debits stock and applies the note to
  the source invoice.
- **Invoice → PaymentReceipt**: customer payments recorded against invoices;
  `amountReceived` accumulates; `status` transitions to `partially_paid` /
  `paid`.

## Status fields and lifecycle transitions

Key document lifecycles (as enforced server-side):

- **Sales order** (`GoodsSalesOrder`): `draft` → `pending_review` /
  `warehouse_pending` → `confirmed` → `sent_to_client` → (client accepts)
  `confirmed` / (client rejects) `draft`; warehouse sign-off
  `warehouse_pending` → `confirmed` (stock reserved) or `draft` (on hold).
  Dispatch requires `status` not `cancelled`/`draft`/`pending_review`/
  `fully_dispatched` and `warehouseStatus === "approved"`.
- **Sales invoice**: `draft` → `approved` (issue/checker) → `pending` (treasury
  queue) → `partially_paid` → `paid`; can be `cancelled` (draft/issued only)
  or `rejected`/`disputed` (checker). IRN recording locks content edits.
- **Purchase order** (`GoodsPurchaseOrder`): `draft` → `pending_review` →
  (two distinct checkers) `approved` → `sent` (supplier emailed). Cannot be
  directly PUT to `approved`; requires the checker-approve endpoint.
- **Goods receipt (GRN)**: `draft` → `confirmed` (credits stock) → `cancelled`
  (reverses stock if credited). Legacy status `received` = already credited.
- **Goods dispatch**: `draft` → `confirmed` (released for picking) → pipeline
  `picking` → `packed` → `awaiting_pick` → `dispatched` (debits stock) →
  `in_transit` → `delivered`; can be `cancelled` (reverses stock if debited)
  or `returned`.
- **Purchase invoice**: `draft` → `verified` (procurement) →
  `approved_for_payment` (checker) → `partially_paid` → `paid` (treasury);
  `cancelled` / `disputed` require a reason.
- **Purchase return**: `pending_approval` → `approved` (checker, debits stock
  + applies debit note) or `rejected` or `cancelled`.
- **Proforma** (`PurchaseOrder`, side sales/purchase): `draft` → `sent` /
  `approved` → `funded` (treasury) → applied to invoice; or `rejected`.
  `converted_to_so` / `converted_to_po` when converted.

## Demo tenant isolation

A demo mode (`lib/demo-context.ts`) tags writes with `isDemoData = true` and
filters reads so demo data is invisible outside demo mode and live data is
invisible inside it. The Amazon simulator routes run in a `MARKETPLACE-DEMO`
tenant and cannot read or change live data.

## Migrations and operational scripts

- `scripts/backfill-gsi2.ts` — backfills GSI2 for all entity types
- `scripts/migrate-gsi-projections.ts` — GSI projection migration
- `scripts/retain-amazon-orders.ts` — Amazon order retention job
- `scripts/myntra-mockify.ts` — Myntra Mockify contract test
- `create-indexes.mjs` — creates GSI1/GSI2
- `enable-ttl.mjs` — enables TTL on the table

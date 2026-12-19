# Data Models

All entities are stored in a single Amazon DynamoDB table (single-table design).
Every item carries `pk`, `sk`, `gsi1pk`, `gsi1sk`, `gsi2pk`, `gsi2sk`, and
`entityType`. See `architecture/database-architecture.md` for the key design.

Legend: `PK` = partition key prefix, `SK` = sort key prefix, `req` = required,
`opt` = optional, `ro` = read-only/server-set.

## User

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `USER#<id>` | PK | |
| sk | `USER#<id>` | SK | |
| gsi1pk | `CLIENT#<id>` | GSI1 PK | |
| gsi1sk | `User#<now>` | GSI1 SK | |
| gsi2pk | `User` | GSI2 PK | |
| gsi2sk | `User#<id>` | GSI2 SK | |
| entityType | `"User"` | | |
| id | string | ro | UUID |
| email | string | req | Unique login key (lowercased) |
| passwordHash | string | ro | bcrypt cost 12, never returned |
| companyName | string | opt | |
| contactName | string | opt | |
| photoUrl | string | opt | |
| address | string | opt | |
| phone | string | opt | |
| roles | string[] | req | Roles: client, sales_rep, operations, checker, treasury, reporting_manager, factor_admin, super_admin |
| reportingManagerId | string | opt | |
| createdAt | ISO string | ro | |
| updatedAt | ISO string | ro | |
| lastSeenAt | ISO string | opt | Presence; self + super admin only |
| lastSeenIp | string | opt | Presence; self + super admin only |
| lastSeenGeo | {country, region, city} | opt | Presence; self + super admin only |

Login email lookup pointer: `USEREMAIL#<email>` → `userId`.

Known roles: `client`, `sales_rep`, `operations`, `checker`, `treasury`,
`reporting_manager`, `factor_admin`, `super_admin`.

## Debtor (customer)

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `DEBTOR#<id>` | PK | |
| sk | `DEBTOR#<id>` | SK | |
| gsi1pk | `GLOBAL` | GSI1 PK | |
| gsi1sk | `Debtor#<now>` | GSI1 SK | |
| entityType | `"Debtor"` | | |
| id | string | ro | UUID |
| name | string | req | |
| debtorCode | string | ro | `BUY-XXXXXX` |
| industry | string | opt | |
| billingAddress / shippingAddress | string | opt | Legacy single address |
| billingAddresses / shippingAddresses | address[] | opt | Array of {label, address, city, state, postalCode} |
| city / country / state / postalCode | string | opt | |
| phone / website | string | opt | |
| contactName / contactEmail / contactDesignation / contactPhone | string | opt | |
| salesmanName / salesmanPhone / salesmanEmail | string | opt | |
| customerType | string | opt | `Dealer`, `Distributor`, `Retailer`, `Defence`, `Others` |
| paymentTermsDays | number | opt | Default 30 |
| paymentTermsType | string | opt | `credit`, `advance_full`, `advance_partial`, `on_delivery` |
| advancePct | number | opt | 1–99 |
| defaultPaymentTermId | string | opt | |
| creditLimit | number | opt | |
| enforceCreditLimit | boolean | opt | Default: true when limit > 0 |
| gstin | string | opt | 15-digit |
| panCardNo | string | opt | |
| stateCode | string | opt | 2-digit |
| documents | {path, name, type?, size?, uploaded_at?}[] | opt | S3 references |
| notes | string | opt | |
| createdAt / updatedAt | ISO string | ro | |

## Supplier

| Field | Type | Req | Description |
|---|---|---|---|
| id | string | ro | |
| companyName | string | req | |
| contactName / contactEmail / contactPhone | string | opt | |
| gstin / panCardNo | string | opt | |
| city / state / country | string | opt | |
| paymentTermsDays | number | opt | |
| creditLimit | number | opt | |
| status | string | opt | Default `prospect` |
| notes | string | opt | |
| createdAt / updatedAt | ISO string | ro | |

Vendor is a legacy supplier master with similar fields (`name`).

## Product

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `PRODUCT#<id>` | PK | |
| sk | `PRODUCT#<id>` | SK | |
| gsi1pk | `CLIENT#<clientId>` | GSI1 PK | |
| gsi1sk | `Product#<now>` | GSI1 SK | |
| gsi2pk | `Product` | GSI2 PK | |
| gsi2sk | `Product#<id>` | GSI2 SK | |
| entityType | `"Product"` | | |
| id | string | ro | UUID |
| clientId | string | req | |
| parentId | string | opt | Parent product for variants |
| skuLevel | `"parent"\|"color"\|"variant"\|null` | opt | |
| categoryMasterId / genderMasterId / colorMasterId / sizeMasterId | string | opt | |
| sizeSystem | string | opt | `EU`, `UK`, `US`, `Custom` |
| sku | string | req | Unique globally |
| name | string | req | |
| description | string | opt | |
| category / subcategory / gender / brand / model | string | opt | |
| size / color | string | opt | |
| unitOfMeasure | string | opt | Default `piece` |
| season | string | opt | Default `all` |
| barcode / barcodeType | string | opt | |
| unitsPerCarton | number | opt | |
| unitPrice / unitCost | number | req | |
| mrp / ecommercePrice / retailerPrice / distributorPrice / flexiblePrice | number | opt | |
| minimumGrossMarginPercentage | number | opt | 0.01–0.99 |
| reorderLevel / maxStock | number | opt | Default 0 |
| leadTimeDays / safetyStockDays | number | opt | Default 30 |
| supplierId / supplierProductCode | string | opt | |
| minimumOrderQuantity / orderMultiple | number | opt | |
| hsnCode | string | opt | |
| gstRate | number | opt | GST % |
| imageUrl | string | opt | |
| status | string | opt | Default `active` |
| createdAt / updatedAt | ISO string | ro | |

## SkuMaster

| Field | Type | Req | Description |
|---|---|---|---|
| id | string | ro | |
| masterType | `"category"\|"gender"\|"color"\|"size"` | req | |
| code | string | req | |
| name | string | req | |
| active | boolean | opt | |
| clientId | string | ro | |
| createdAt / updatedAt | ro | | |

## StockMovement

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `STOCK_MOVEMENT#<id>` | PK | |
| id | string | ro | UUID |
| clientId | string | req | |
| productId | string | opt | Catalogue product |
| itemName / sku / unit | string | ro | Snapshotted from product |
| direction | `"in"\|"out"` | req | |
| quantity | number | req | > 0 |
| unitCost | number | opt | |
| reason | string | opt | Manual: one of 6 reasons |
| notes | string | opt | |
| status | `"draft"\|"confirmed"` | opt | Default confirmed |
| warehouse | string | opt | |
| sourceLocationId / destinationLocationId | string | opt | |
| movementDate | ISO date | opt | |
| createdById / createdByName | string | ro | |
| confirmedById / confirmedByName / confirmedAt | string | ro | |
| goodsReceiptId / purchaseOrderId / goodsDispatchId / invoiceId / purchaseInvoiceId | string | opt | System-flow link |
| linkedDocumentType / linkedDocumentNumber | string | opt | |
| transferId | string | opt | Stock transfer link |
| dispatchType | string | opt | |
| createdAt | ISO string | ro | |

Manual movement reasons: `Opening stock`, `Stock adjustment`, `Damage`,
`Samples / internal use`, `Customer return`, `Supplier return`.

## StockLocation

| Field | Type | Req | Description |
|---|---|---|---|
| id | string | ro | |
| clientId | string | req | |
| name | string | req | |
| locationType | string | opt | e.g. `central_warehouse` |
| status | string | opt | Default `active` |
| createdAt / updatedAt | ro | | |

## Invoice (sales)

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `INVOICE#<id>` | PK | |
| id | string | ro | UUID |
| clientId | string | req | |
| invoiceNumber | string | ro | `ADV-<FY>-SI-NNN` |
| debtorId | string | req | |
| goodsSalesOrderId | string | req | |
| goodsSalesOrderNumber | string | ro | |
| lines | array | req | Catalogue lines: productId, sku, name, color, size, quantity, unitPrice, discountPct, gstRate, hsnCode, unit, lineTotal, rateInclTax |
| subtotal / subtotalGoods / totalDiscount / freight / taxAmount / gstTotal / grandTotal / amount | number | | `amount` is net of advanceDeducted |
| advanceDeducted | number | opt | Server-side from linked proforma |
| linkedCustomerProformaId / Number | string | opt | |
| status | string | opt | `draft`, `approved`, `pending`, `partially_paid`, `paid`, `cancelled`, `rejected`, `disputed` |
| issueDate / dueDate / paidDate / receiptDate | ISO date | opt | |
| amountReceived | number | opt | |
| irn / irnSource / irnAcknowledgementNumber / irnAcknowledgementDate | string | opt | E-invoice IRN |
| ewbNumber / ewbDate / ewbGeneratedAt | string | opt | e-Way Bill |
| signedQrPayload / signedQr / ... | string | opt | Signed QR |
| buyerGstin / buyerPan / buyerState / buyerStateCode / placeOfSupply | string | opt | |
| noaToken / noaStatus / noaSentAt / noaComments | string | opt | Notice of Assignment |
| paymentTerms / paymentTermsType | string | opt | |
| source | string | opt | `manual` or `auto` |
| notes / documents | string / array | opt | |
| createdAt / updatedAt | ISO string | ro | |

## PurchaseInvoice

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `PURCHASE_INVOICE#<id>` | PK | |
| id | string | ro | |
| clientId | string | req | |
| vendorId | string | req | |
| supplierName | string | ro | |
| invoiceNumber | string | req | Unique per supplier |
| goodsPurchaseOrderId | string | req | |
| goodsPoNumber | string | ro | |
| lines | array | req | From PO: productId, sku, name, unit, color, size, orderedQty, grnReceivedQty, invoiceQty, unitPrice, poUnitPrice, gstRate |
| amount / grandTotal | number | | |
| amountPaid | number | opt | Accumulated payments |
| balanceDue | number | derived | |
| status | string | opt | `draft`, `approved_for_payment`, `partially_paid`, `paid`, `cancelled`; `verified` remains optional |
| createdBy / approvedBy | string | ro | Recorder and approver may be the same person |
| approvedAt / readyForPaymentAt | ISO timestamp | ro | Set together at approval |
| issueDate / dueDate / paidDate / fundedDate | ISO date | opt | |
| paymentReference | string | opt | UTR |
| linkedSupplierProformaId / Number | string | opt | |
| advanceDeducted | number | opt | |
| billToSupplierId / billToName / billToContactPerson / billToAddress | string | opt | From PO snapshot |
| linkedGoodsReceiptId / Number | string | opt | GRN link |
| notes / documents | opt | | |
| createdAt / updatedAt | ro | | |

## PurchaseOrder (proforma)

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `PURCHASE_ORDER#<id>` | PK | |
| id | string | ro | |
| clientId | string | req | |
| side | `"sales"\|"purchase"` | req | |
| poNumber / proformaNumber | string | ro | |
| status | string | opt | `draft`, `sent`, `pending_review`, `approved`, `funded`, `rejected`, `converted_to_so`, `converted_to_po` |
| proformaStatus | string | opt | `draft`, `sent`, `approved`, `rejected`, `funded` |
| debtorId / vendorId | string | opt | Counterparty |
| debtorName / vendorName | string | ro | |
| lines | array | opt | Catalogue lines |
| advancePct | number | opt | 0–100 |
| poAmount / amount | number | opt | |
| advanceAmount | number | opt | |
| paymentTerms / paymentTermsType | string | opt | |
| advanceDueDate / proformaDate / expectedDate / validUntil | ISO date | opt | |
| linkedGoodsSoId / linkedGoodsPoId | string | opt | After conversion |
| bankDetails / upiDetails | string | opt | |
| createdAt / updatedAt | ro | | |

## GoodsPurchaseOrder

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `GOODS_PO#<id>` | PK | |
| id | string | ro | |
| clientId | string | req | |
| poNumber | string | ro | |
| supplierId / supplierName | string | opt | |
| buyerId / buyerName | string | ro | buyerId = creator |
| lines | array | req | productId, sku, name, unit, color, size, orderedQty, unitPrice, gstRate, hsnCode, fabric |
| status | string | opt | `draft`, `pending_review`, `approved`, `sent`, `fully_received`, `cancelled` |
| supplierApprovalStatus | string | opt | `pending`, `approved`, `rejected` |
| supplierApprovalToken / Email / SentAt / RespondedAt / Comments | string | opt | One-time supplier approval |
| expectedDeliveryDate / warehouse | string | opt | |
| grandTotal | number | ro | |
| notes / documents | opt | | |
| createdAt / updatedAt | ro | | |

## GoodsReceipt (GRN)

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `GOODS_RECEIPT#<id>` | PK | |
| id | string | ro | |
| clientId | string | req | |
| goodsPurchaseOrderId | string | req | |
| poNumber | string | ro | |
| receiptNumber | string | ro | |
| supplierId / supplierName | string | opt | |
| warehouse | string | opt | |
| receivedDate | ISO date | opt | |
| purchaseInvoiceId | string | opt | |
| challanNumber | string | opt | |
| receivedById / receivedBy | string | ro | |
| creditedBy / creditedAt | string | opt | |
| cancelledBy | string | opt | |
| receivingLocationId | string | opt | |
| status | string | opt | `draft`, `confirmed`, `cancelled` (legacy `received`) |
| stockCredited | boolean | opt | |
| lines | array | req | productId, sku, name, unit, orderedQty, receivedQty, acceptedQty, rejectedQty, unitCost, gstRate, lineValue, notes |
| allowOverReceipt / overReceiptApprovedBy | bool/string | opt | Checker/admin |
| notes / documents | opt | | |
| createdAt | ISO string | ro | |

## GoodsSalesOrder

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `GOODS_SO#<id>` | PK | |
| id | string | ro | |
| clientId | string | req | |
| soNumber | string | ro | |
| customerId / customerName | string | opt | |
| contactPerson | string | opt | |
| lines | array | req | productId, sku, name, unit, color, size, orderedQty, dispatchedQty, unitPrice, discountPct, gstRate, hsnCode, lineValue |
| status | string | opt | `draft`, `pending_review`, `warehouse_pending`, `confirmed`, `sent_to_client`, `fully_dispatched`, `cancelled` |
| manualStatus | string | opt | |
| warehouseStatus | string | opt | `null`, `approved`, `on_hold`, `pending` |
| warehouseApprovedBy / At / Notes | string | opt | |
| stockStatus | string | opt | `reserved`, `in_transit` |
| dispatchLocation | string | opt | |
| workflowStatus / currentOwnerRole / nextRequiredAction | string | opt | |
| debtorApprovalStatus / Token / SentAt / RespondedAt / Comments / Email | string | opt | One-time client approval |
| paymentTermId / paymentTermName / paymentTermsType / advancePct / balancePct / balanceDueDays / balanceDueBasis / advanceDueBasis / dispatchCondition | string/number | opt | Term snapshot |
| customerType | string | opt | GST segment |
| freight / grandTotal | number | opt | |
| createdAt / updatedAt | ro | | |

## GoodsDispatch

| Field | Type | Req | Description |
|---|---|---|---|
| pk | `GOODS_DISPATCH#<id>` | PK | |
| id | string | ro | |
| clientId | string | req | |
| dispatchNumber | string | ro | |
| goodsSalesOrderId | string | req | |
| soNumber | string | ro | |
| customerId / customerName / contactPerson | string | opt | |
| deliveryAddress | string | opt | |
| warehouse | string | opt | Central Warehouse |
| dispatchDate | ISO date | opt | |
| transporterName / trackingNumber / deliveryChallanNumber | string | opt | |
| linkedCustomerProformaId / Number | string | opt | |
| linkedSalesInvoiceId / Number | string | opt | |
| dispatchedById / dispatchedBy | string | ro | |
| status | string | opt | `draft`, `confirmed`, `cancelled`, `returned` |
| shippingStatus | string | opt | `picking`, `packed`, `awaiting_pick`, `dispatched`, `in_transit`, `delivered` |
| shippingStatusAt / By / Notes | string | opt | |
| stockDebited | boolean | opt | |
| actualDispatchedAt / actualVehicleNumber / actualPackedQty / lrNumber | string/number | opt | |
| transporter details: transportMode, transporterId, distanceKm, vehicleNumber, vehicleType, transportDocType/Number/Date, driverName/Mobile, plannedDispatchAt, deliveryCity/State/Pincode | | opt | |
| lines | array | req | productId, sku, name, unit, color, size, orderedQty, dispatchedQty, unitPrice, discountPct, gstRate, lineValue, notes |
| notes / documents / channel / dispatchType | opt | | |
| createdAt / updatedAt | ro | | |

## PaymentReceipt

| Field | Type | Req | Description |
|---|---|---|---|
| id | string | ro | |
| clientId | string | req | |
| salesOrderId / salesOrderNumber | string | opt | |
| proformaId / proformaNumber | string | opt | |
| invoiceId / invoiceNumber | string | opt | |
| amount | number | req | Original proof amount, retained on verification |
| recordedAmount / paymentId | number / string | ro | Actual cash received and reference to the posted payment |
| paymentStatus / allocationStatus | string | ro | `recorded`; `unallocated`, `partially_allocated` or `fully_allocated` |
| allocations / remaining | array / number | ro | Invoice references and amounts, plus the balance in Finance exceptions |
| utr | string | opt | |
| paymentMode | string | opt | |
| proofName / proofUrl | string | opt | |
| submittedBy | string | ro | |
| status | string | opt | `submitted`, `verified`, `rejected` |
| receiptDate / collectionAccount / verifiedBy | string | opt | |
| createdAt / updatedAt | ro | | |

## Advance

| Field | Type | Req | Description |
|---|---|---|---|
| id | string | ro | |
| clientId | string | req | |
| side | `"sales"\|"purchase"` | req | |
| amount | number | req | |
| purchaseOrderId | string | opt | Linked proforma |
| invoiceId | string | opt | |
| purchaseInvoiceId | string | opt | |
| status | string | opt | `open`, `refunded` |
| advanceDate / paymentRef / reference | string | opt | |
| notes | string | opt | |
| createdAt / updatedAt | ro | | |

## CreditDebitNote

| Field | Type | Req | Description |
|---|---|---|---|
| id | string | ro | |
| clientId | string | req | |
| kind | `"credit"\|"debit"` | req | |
| noteNumber | string | ro | `ADV-<FY>-DN-` / `CN-` |
| noteDate | ISO date | opt | |
| amount | number | req | |
| reason | string | opt | |
| status | string | opt | `pending`, `approved`, `rejected`, `cancelled`, `applied` |
| purchaseInvoiceId / invoiceId | string | opt | |
| supplierId | string | opt | |
| counterparty | string | ro | Resolved name |
| purchaseReturnId / Number | string | opt | |
| source | string | opt | `purchase_return` |
| lineItems | array | opt | |
| subtotal / taxRate / taxAmount | number | opt | |
| approvedBy / approvedAt / rejectedBy / rejectedAt | string | opt | |
| createdAt / updatedAt | ro | | |

## PurchaseReturn

| Field | Type | Req | Description |
|---|---|---|---|
| id | string | ro | |
| clientId | string | req | |
| purchaseInvoiceId | string | req | |
| invoiceNumber | string | ro | |
| supplierId / supplierName | string | opt | |
| goodsPurchaseOrderId | string | opt | |
| returnNumber | string | ro | |
| returnDate | ISO date | opt | |
| reason | string | req | |
| status | string | opt | `pending_approval`, `approved`, `rejected`, `cancelled` |
| lines | array | req | productId, sku, name, unit, invoiceQty, unitPrice, gstRate, returnQty, lineTotal |
| subtotal / gstTotal / totalAmount | number | | |
| debitNoteId / debitNoteNumber | string | opt | |
| approvedBy / approvedAt / rejectedBy / rejectedAt | string | opt | |
| appliedAmount / supplierCredit | number | opt | |
| stockAppliedAt | ISO string | opt | |
| warehouse / notes / documents | opt | | |
| createdAt | ro | | |

## StockLocation / MarketplaceAllocation

MarketplaceAllocation: `id`, `clientId`, `allocationNumber`, `marketplace`
(`amazon`/`flipkart`/`myntra`/`ajio`/`shopify`/`meesho`), `marketplaceName`,
`productId`, `sku`, `productName`, `unit`, `quantity`, `sourceLocationId`,
`sourceLocationName`, `notes`, `createdById/Name`, `status` (`active`),
`createdAt`.

## ChartOfAccount / Journal / JournalLine

ChartOfAccount: `id`, `clientId`, `name`, `type` (`asset`/`liability`/`equity`/`expense`/`other_expense`/`other_income`), `subtype`, `isSystem`.
Journal: `id`, `clientId`, `journalDate`, `status` (`posted`), `source`, `notes`.
JournalLine: `id`, `journalId`, `accountId`, `lineNo`, `debit`, `credit`.

## Cash flow models

CashAccount: `id`, `clientId`, `accountName`, `accountType`, `currentBalance`,
`restrictedBalance`, `status`, `lastUpdatedBy`.
ExpectedInflow/ExpectedOutflow: `id`, `clientId`, `type`, `amount`,
`expectedDate`, `customerId/Name` or `supplierId/Name`, `marketplaceName`,
`source`, `sourceId`, `confidence`, `priority`, `notes`, `ownerId/Name`,
`status`, `createdAt/updatedAt`.
PurchaseCommitment: `id`, `clientId`, `expectedPaymentAmount`,
`expectedPaymentDate`, `linkedPO`, `supplierId/Name`, `advancePaymentRequired`,
`criticalStockDependency`, `notes`, `status`.
RecurringExpense: `id`, `clientId`, `category`, `description`, `amount`,
`frequency` (`WEEKLY`/`MONTHLY`/`QUARTERLY`/`ANNUAL`), `paymentDay`,
`startDate`, `endDate`, `status`.
MarketplaceSettlement: `id`, `clientId`, `marketplaceName`, `grossSales`,
`marketplaceFees`, `deductions`, `refundsReturns`, `netSettlementExpected`,
`expectedSettlementDate`, `settlementReference`, `settlementPeriod`, `notes`,
`status`.

## Marketplace models

MarketplaceAmazonOrder / Listing / Inventory / Shipment / Return / Refund /
Settlement / InvoiceRecord / Exception / SkuMapping / SyncStatus — store
Amazon SP-API synced data keyed by Amazon ids. MarketplaceFlipkart* mirror
Flipkart data. MarketplaceChannel (`shopify`/`ajio`) stores sync state.

## Tally models

TallyConfig (`shared`): company name and field mappings. TallyBatch: batch
metadata + exported records.

## Workflow models

WorkflowTask: queue tasks (`workflowType`, `stage`, `docType`, `docId`,
`docNumber`, `ownerRole`, `requiredAction`, `status`). DocTimeline: document
timeline entries. NotificationLog: notification log. ReminderLog /
ReminderSettings: reminder history and config. Alert: low-stock / overdue
alerts. DomainEvent / AuditLog: append-only logs.

## Relationships summary

- User → all business records via `clientId` (shared-DB: all users see all)
- Product → StockMovement (cascade on delete; documents keep snapshots)
- GoodsPurchaseOrder → GoodsReceipt → StockMovement (GRN credits stock)
- GoodsSalesOrder → GoodsDispatch → StockMovement (dispatch debits stock)
- PurchaseOrder → PurchaseInvoice → PaymentReceipt (payables)
- Invoice → PaymentReceipt (receivables)
- PurchaseInvoice → PurchaseReturn → CreditDebitNote (supplier returns)
- MarketplaceAllocation → reduces available stock in StockSummary

## Status value reference

| Document | Statuses |
|---|---|
| User roles | client, sales_rep, operations, checker, treasury, reporting_manager, factor_admin, super_admin |
| Product | active (default) |
| StockMovement | draft, confirmed |
| GoodsReceipt | draft, confirmed, cancelled (legacy: received) |
| GoodsDispatch | draft, confirmed, cancelled, returned; shippingStatus: picking, packed, awaiting_pick, dispatched, in_transit, delivered |
| GoodsSalesOrder | draft, pending_review, warehouse_pending, confirmed, sent_to_client, fully_dispatched, cancelled |
| Invoice | draft, approved, pending, partially_paid, paid, cancelled, rejected, disputed |
| PurchaseInvoice | draft, verified, approved_for_payment, partially_paid, paid, cancelled, disputed |
| PurchaseOrder/proforma | draft, sent, pending_review, approved, funded, rejected, converted_to_so, converted_to_po; proformaStatus: draft, sent, approved, rejected, funded |
| GoodsPurchaseOrder | draft, pending_review, approved, sent, fully_received, cancelled |
| PurchaseReturn | pending_approval, approved, rejected, cancelled |
| CreditDebitNote | pending, approved, rejected, cancelled, applied |
| PaymentReceipt | submitted, verified, rejected |
| Advance | open, refunded |
| MarketplaceAllocation | active, reversed |

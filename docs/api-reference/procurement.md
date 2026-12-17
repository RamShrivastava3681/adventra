# API Reference — Procurement (POs, Purchase Invoices, GRN, Returns)

Base paths: `/api/purchase-orders/*`, `/api/purchase-invoices/*`,
`/api/goods-purchase-orders/*`, `/api/goods-receipts/*`,
`/api/purchase-returns/*`, `/api/credit-debit-notes/*`,
`/api/po-clauses/*`.

## Purchase orders / proformas

`PurchaseOrder` is used both for sales-side proformas (customer quotations) and
purchase-side proformas (supplier quotations), distinguished by the `side`
field.

Lifecycle: `draft` → `sent` (sales) / `pending_review` → `approved` →
`funded` (treasury). Can be `rejected`. `converted_to_so` / `converted_to_po`
when converted to an order (requires `proformaStatus === "approved"`).

### GET /purchase-orders

**Purpose:** List all purchase orders/proformas.

**Auth:** JWT

**Success response (200):** Array of `PurchaseOrder` records.

### POST /purchase-orders

**Purpose:** Create a proforma (draft). Lines validated against the catalogue.
`advancePct` must be 0–100.

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| side | string | No | `sales` or `purchase` |
| lines | array | No | Catalogue lines |
| debtorId / vendorId | string | No | Counterparty |
| advancePct | number | No | 0–100 |
| poAmount / amount | number | No | |
| proformaNumber | string | No | |
| ... | | | |

**Success response (201):** Created `PurchaseOrder` (status `draft`,
`proformaStatus: "draft"`).

### PUT /purchase-orders/:id

**Purpose:** Update a proforma. Maker–treasury funding workflow enforced
server-side:
- `draft` → `approved`/`rejected`: maker, operations, checker, or admin
- `approved` → `funded`: treasury or admin only
- Content frozen once in `pending_review`/`approved`/`funded` (rejection
  reopens)

**Auth:** JWT

**Path parameters:** `id`

**Body:** `{ proformaStatus: "approved|rejected|funded", ... }` or content
fields (if not frozen)

**Errors:**
- `403` — role not permitted for transition
- `400` — already funded, must be approved before funded, content frozen
- `404` — `{ error: "Proforma not found" }`

### DELETE /purchase-orders/:id

**Purpose:** Delete a proforma.

**Auth:** JWT

**Success response (200):** `{ success: true }`

### GET /proformas/:id/pdf

**Purpose:** Download the proforma PDF. Sales-side uses the proforma template;
purchase-side reuses the Tally tax-invoice template titled "PROFORMA INVOICE".

**Auth:** JWT

**Response:** `application/pdf`

### POST /purchase-orders/:id/convert-to-so

**Purpose:** Convert a sales proforma to a DRAFT sales order. Requires status
`reviewed`/`received` and `proformaStatus === "approved"`.

**Auth:** JWT

**Path parameters:** `id`

**Success response (201):**
```json
{ "success": true, "salesOrder": { ... } }
```

**Errors:**
- `400` — not a sales proforma, already converted, not reviewed, not approved

### POST /purchase-orders/from-sales-order

**Purpose:** Finance creates an Advance Proforma from an accepted Sales Order
(treasury/factor_admin only). Advance amount = SO value × advance %. Creates
no stock/invoice/IRN — only an expected advance receipt for forecasting.

**Auth:** JWT + `treasury`/`factor_admin`

**Body:** `{ salesOrderId }`

**Errors:**
- `400` — client must accept SO first, no advance needed, proforma exists
- `404` — SO not found

### POST /purchase-orders/:id/send

**Purpose:** Finance sends a sales advance proforma to the client
(`draft` → `sent`). Treasury/factor_admin only.

**Auth:** JWT + `treasury`/`factor_admin`

---

## Goods Purchase Orders (catalogue-backed POs)

Distinct from proformas: a goods PO is a purchase request referencing catalogue
SKUs. Never creates inventory — only a GRN credits stock.

### GET /goods-purchase-orders

**Purpose:** List all goods POs.

**Auth:** JWT

### GET /goods-purchase-orders/pending-invoices

**Purpose:** List approved, supplier-approved POs with no invoice yet.

**Auth:** JWT

### GET /goods-purchase-orders/proforma-pending

**Purpose:** List approved POs whose supplier has advance terms (eligible for
purchase proforma).

**Auth:** JWT

### POST /goods-purchase-orders

**Purpose:** Create a goods PO (draft). Lines validated against the catalogue.
Enters the unified workflow queue immediately.

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| supplierId | string | No | |
| supplierName | string | No | |
| lines | array | Yes | `[{ productId, orderedQty, unitPrice, gstRate, hsnCode, fabric? }]` |
| buyerName | string | No | Defaults to user email |
| poNumber | string | No | |
| expectedDeliveryDate | string | No | |
| warehouse | string | No | |
| notes | string | No | |

**Success response (201):** Created `GoodsPurchaseOrder` (status `draft`).

### PUT /goods-purchase-orders/:id

**Purpose:** Update a goods PO. Direct PUT cannot approve (`status:
"approved"` returns 403 — requires the two-checker endpoint).

**Auth:** JWT

**Path parameters:** `id`

**Errors:**
- `403` — PO approval requires two checkers

### POST /goods-purchase-orders/:id/checker-approve

**Purpose:** Two-checker approval. Only `checker` role. First sign-off records
the checker and keeps `pending_review`; second distinct checker advances to
`approved`, emails the PO to the supplier, and opens workflow tasks.

**Auth:** JWT + `checker`

**Path parameters:** `id`

**Body:** `{ action: "approve|reject", notes? }`

**Errors:**
- `404` — PO not found
- `409` — not awaiting approval, already signed by this checker
- `400` — invalid action

### DELETE /goods-purchase-orders/:id

**Purpose:** Delete a PO. Blocked if it has confirmed GRNs.

**Auth:** JWT

**Errors:**
- `409` — PO has confirmed GRNs

### GET /goods-purchase-orders/:id/pdf

**Purpose:** Download the garment-style PO PDF. Requires `approved` status.

**Auth:** JWT (owner or staff)

**Errors:**
- `403` — PO not approved

### POST /goods-purchase-orders/:id/send-to-supplier

**Purpose:** Email the PO PDF to the supplier for approval (requires
`approved`). Sets `supplierApprovalStatus: pending` and a one-time token.

**Auth:** JWT

**Errors:**
- `400` — PO not approved, no supplier email, SMTP not configured

---

## Purchase Invoices

A purchase invoice records a supplier payable. **Never creates stock** — only a
confirmed GRN credits inventory. Lines come from the linked goods PO.

Lifecycle: `draft` → `approved_for_payment` → `partially_paid` → `paid` (Treasury).
The recorder may approve directly. `verified` is optional and never creates a checker task. `cancelled`/`disputed`
require a reason.

### GET /purchase-invoices

**Purpose:** List all purchase invoices.

**Auth:** JWT

**Query parameters:** `scope=all` for portfolio-wide

### POST /purchase-invoices

**Purpose:** Create a purchase invoice. Requires a linked approved (not
draft/pending_review/cancelled) goods PO. Supplier invoice number must be
unique per supplier.

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| vendorId | string | Yes | Supplier |
| invoiceNumber | string | Yes | Unique per supplier |
| goodsPurchaseOrderId | string | Yes | Linked PO |
| lines | array | Yes | From PO: invoiceQty, unitPrice, gstRate |
| billToSupplierId / billToName / ... | string | No | From PO snapshot |
| dueDate | string | No | |
| purchaseInvoiceId (for GRN link) | string | No | |

**Success response (201):** `{ ...item, creditApplied, creditError }`

**Errors:**
- `400` — missing supplier/invoice number/PO/lines, duplicate number, PO not
  approved, line validation
- `404` — PO not found, debit note not found

**Side effects:**
- Cash-flow sync: expected supplier outflow
- Closes `record_supplier_invoice` task on the PO
- Opens purchase-invoice workflow task for procurement

### PUT /purchase-invoices/:id

**Purpose:** Update a purchase invoice. Status transitions are role-gated:
- `cancelled`: admin or creator
- `paid`/`partially_paid`: admin or treasury (requires UTR/payment reference)
- `approved_for_payment`: creator, procurement, operations, admin or checker
- `verified`: optional; admin, creator, procurement or operations
- `draft`: admin/creator/checker

Payments can only be recorded by treasury/admin and require a UTR.

**Auth:** JWT

**Errors:**
- `403` — role not permitted / only treasury can record payments
- `400` — UTR required, frozen status, duplicate number

### DELETE /purchase-invoices/:id

**Purpose:** Delete a purchase invoice.

**Auth:** JWT

**Success response (200):** `{ success: true }`

### GET /purchase-invoices/:id/pdf

**Purpose:** Download the purchase invoice PDF.

**Auth:** JWT (owner or staff)

**Response:** `application/pdf`

### POST /purchase-invoices/:id/apply-credit

**Purpose:** Apply an existing supplier debit note to an open purchase invoice.

**Auth:** JWT

**Body:** `{ noteId, amount? }`

**Errors:**
- `400` — no note selected, invoice not found, application error

---

## Goods Receipts (GRN)

The GRN is the **only** document that credits inventory. Lifecycle:
`draft` → `confirm` (credits accepted qty, folds into PO) → `cancelled`
(reverses if stock was credited). Legacy status `received` = already credited.

### GET /goods-receipts

**Purpose:** List all GRNs.

**Auth:** JWT

### POST /goods-receipts

**Purpose:** Create a DRAFT GRN (no stock impact). Requires a non-cancelled PO.
Over-receipt only with checker/admin approval.

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| goodsPurchaseOrderId | string | Yes | |
| lines | array | Yes | `[{ productId, receivedQty, acceptedQty?, rejectedQty?, unitCost? }]` |
| receivedDate | string | No | |
| purchaseInvoiceId | string | No | |
| challanNumber | string | No | |
| warehouse | string | No | Central Warehouse |
| notes | string | No | |
| allowOverReceipt | boolean | No | Checker/admin only |

**Validation:** acceptedQty <= receivedQty; accepted + rejected <= received;
accepted cannot exceed PO pending qty (unless over-receipt approved).

**Success response (201):** Created `GoodsReceipt` (status `draft`).

**Errors:**
- `400` — PO not found/cancelled, validation errors

### POST /goods-receipts/:id/confirm

**Purpose:** Confirm a draft GRN — credits stock with accepted qty, folds into
PO. Idempotent (race-safe). Variance vs PO pending requires a warehouse note.

**Auth:** JWT

**Path parameters:** `id`

**Body:** `{ varianceNote?, allowOverReceipt? }`

**Errors:**
- `400` — PO not receivable, variance without note, stock checks

### POST /goods-receipts/:id/cancel

**Purpose:** Cancel a GRN. Reverses stock (if credited) with a stock-negative
guard (refuses if reversal would make stock negative).

**Auth:** JWT

**Body:** `{ reason? }`

**Errors:**
- `400` — stock-negative guard, already cancelled

### PUT /goods-receipts/:id

**Purpose:** Edit a DRAFT GRN only.

**Auth:** JWT

**Errors:**
- `400` — only drafts can be edited

### DELETE /goods-receipts/:id

**Purpose:** Delete a DRAFT GRN only.

**Auth:** JWT

**Success response (200):** `{ success: true }`

**Database entities:** `GoodsReceipt`, `GoodsPurchaseOrder`, `StockMovement`,
`PurchaseInvoice` (linked sync)

---

## Purchase Returns

Raise a purchase return against a purchase invoice. Creates the return
(pending checker approval) and a supplier debit note in one step. No stock
moves until approval.

### GET /purchase-returns

**Purpose:** List purchase returns. Filter by `?purchaseInvoiceId=`.

**Auth:** JWT

### GET /purchase-returns/:id

**Purpose:** Get a purchase return.

**Auth:** JWT

**Errors:**
- `404` — `{ error: "Purchase return not found" }`

### POST /purchase-returns

**Purpose:** Raise a return. Validates return quantities against previously
returned quantities (cannot exceed invoice qty).

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| purchaseInvoiceId | string | Yes | |
| reason | string | Yes | |
| lines | array | Yes | Return lines with returnQty |
| warehouse | string | No | |
| returnDate | string | No | |
| notes | string | No | |
| documents | array | No | |

**Success response (201):**
```json
{ "return": { ... }, "note": { ...debit note... } }
```

**Errors:**
- `400` — missing invoice/reason/lines, cancelled invoice, over-return

### POST /purchase-returns/:id/approve

**Purpose:** Checker approval. Reduces stock once (guarded by
`stockAppliedAt`), approves the debit note, applies it to the source invoice.
Idempotent.

**Auth:** JWT + `checker`

**Errors:**
- `404` — return not found
- `409` — already approved / wrong status

### POST /purchase-returns/:id/reject

**Purpose:** Reject a pending return. Cancels the debit note.

**Auth:** JWT + `checker`

### POST /purchase-returns/:id/cancel

**Purpose:** Cancel a pending return.

**Auth:** JWT

**Errors:**
- `409` — only pending returns can be cancelled

---

## Credit/Debit Notes

### GET /credit-debit-notes

**Purpose:** List all credit/debit notes with resolved counterparty names.

**Auth:** JWT

### POST /credit-debit-notes

**Purpose:** Create a credit/debit note.

**Auth:** JWT

**Success response (201):** Created note.

### PUT /credit-debit-notes/:id

**Purpose:** Approve or reject a pending note (checker only).

**Auth:** JWT + `checker`

**Body:** `{ action: "approve|reject", notes? }`

### DELETE /credit-debit-notes/:id

**Purpose:** Delete a note.

**Auth:** JWT

**Success response (200):** `{ success: true }`

**Database entities:** `CreditDebitNote`, `PurchaseInvoice`, `Invoice`,
`PurchaseReturn`

---

## PO Clauses

Reusable PO clause texts (packaging, delivery terms, …).

### GET /po-clauses

**Purpose:** List PO clauses, optionally filtered by `?kind=`.

**Auth:** JWT

### POST /po-clauses

**Purpose:** Create/upsert a clause.

**Auth:** JWT

**Body:** `{ kind, value }`

### DELETE /po-clauses/:id

**Purpose:** Delete a clause (owner or staff).

**Auth:** JWT

**Database entities:** `PoClause`

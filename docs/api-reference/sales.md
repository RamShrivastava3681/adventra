# API Reference — Sales (Orders, Invoices, Dispatches)

Base paths: `/api/goods-sales-orders/*`, `/api/invoices/*`,
`/api/goods-dispatches/*`.

## Goods Sales Orders (catalogue-backed SOs)

A sales order records a customer's confirmed order against the catalogue. It
**never debits inventory** — stock only reduces after a confirmed dispatch
note.

Lifecycle: `draft` → `pending_review`/`warehouse_pending` → `confirmed` →
`sent_to_client` → client accepts (`confirmed`) or rejects (`draft`). Warehouse
sign-off (`warehouse_status === "approved"`) is a hard gate before dispatch.

### GET /goods-sales-orders

**Purpose:** List all sales orders.

**Auth:** JWT

**Success response (200):** Array of `GoodsSalesOrder` records.

### GET /goods-sales-orders/next-buyer-order-no

**Purpose:** Get the next buyer order number for a customer (001, 002, …).

**Auth:** JWT

**Query parameters:**
| Parameter | Type | Description |
|---|---|---|
| customerId | string | No |

**Success response (200):** `{ buyerOrderNo: "001" }`

### GET /goods-sales-orders/pending-invoices

**Purpose:** List confirmed SOs with warehouse sign-off that have no invoice
yet (eligible for invoicing).

**Auth:** JWT

**Success response (200):** Array of SO records.

### GET /goods-sales-orders/proforma-pending

**Purpose:** List approved SOs whose customer has advance terms (eligible for
advance proforma).

**Auth:** JWT

**Success response (200):** Array of SO records.

### POST /goods-sales-orders

**Purpose:** Create a sales order (draft). GST lines are resolved per customer
segment via the central rule table. A payment term snapshot is copied from the
customer's default/selected approved term.

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| customerId | string | No | Debtor id |
| customerName | string | No | |
| contactPerson | string | No | |
| lines | array | Yes | `[{ productId, orderedQty, unitPrice, discountPct?, ... }]` |
| paymentTermId | string | No | Approved term for this customer |
| paymentTerms | string | No | |
| advancePct | number | No | |
| freight | number | No | |
| expectedDeliveryDate | string | No | |
| notes | string | No | |
| documents | array | No | |
| customerType | string | No | Segment for GST |
| dispatchLocation | string | No | Defaults to Central Warehouse |

**Validation:** Every line must select a catalogue product; orderedQty > 0;
unitPrice >= 0; discountPct 0–100.

**Success response (201):** Created `GoodsSalesOrder` (status `draft`).

**Errors:**
- `400` — validation errors (catalogue, qty, price, term)
- `500` — `{ error: err.message }`

### PUT /goods-sales-orders/:id

**Purpose:** Update a sales order. Status changes (other than `cancelled`)
must go through dedicated workflow endpoints. Payment-term snapshot fields are
frozen once the SO leaves draft.

**Auth:** JWT (checkers restricted to approve/reject only)

**Path parameters:** `id`

**Errors:**
- `403` — checker may only approve/reject
- `404` — `{ error: "Sales order not found" }`

### DELETE /goods-sales-orders/:id

**Purpose:** Delete a sales order.

**Auth:** JWT

**Success response (200):** `{ success: true }`

### GET /goods-sales-orders/:id/pdf

**Purpose:** Download the Tally-style sales-order PDF.

**Auth:** JWT (owner or staff)

**Path parameters:** `id`

**Response:** `application/pdf`

**Errors:**
- `403` — not owner/staff
- `404` — `{ error: "Sales order not found" }`

### GET /goods-sales-orders/:id/stock-check

**Purpose:** Check stock availability and reservations for an SO.

**Auth:** JWT (owner or staff)

**Query parameters:**
| Parameter | Type | Description |
|---|---|---|
| locationId | string | No | Defaults to SO dispatch location |

**Success response (200):**
```json
{
  "sufficient": true,
  "shortLines": [],
  "lineChecks": [
    { "productId": "...", "name": "...", "required": 10, "available": 12,
      "onHand": 12, "reservedByOthers": 0, "sufficient": true }
  ]
}
```

### Sales order workflow actions

#### POST /goods-sales-orders/:id/sales-review

**Purpose:** Legacy submit/approve/reject/push. `submit`: draft→pending_review;
`approve`/`reject`: pending_review→warehouse_pending/draft (reporting manager
or admin); `push`: draft/pending_review→warehouse_pending (skips sales
approval).

**Auth:** JWT

**Body:** `{ action: "submit|approve|reject|push", notes?: string }`

**Errors:**
- `403` — approve/reject requires reporting manager or admin
- `409` — SO not in expected status

#### POST /goods-sales-orders/:id/warehouse-approve

**Purpose:** Warehouse sign-off: `warehouse_pending` → `confirmed` (approve) or
→ `draft` (reject). Can reduce line quantities to available stock
(`editedLines`). Blocks if insufficient stock (prevents overselling).

**Auth:** JWT + `operations`/`factor_admin`/`super_admin`

**Body:** `{ action: "approve|reject", stockStatus: "reserved|in_transit",
notes?, editedLines? }`

**Errors:**
- `400` — invalid action, insufficient stock, qty rules
- `409` — SO not in `warehouse_pending`

#### POST /goods-sales-orders/:id/checker-approve

**Purpose:** Checker confirmation: `checker_pending` → `confirmed` (approve)
or → `warehouse_pending` (reject). On approve, the SO is auto-emailed to the
client for acceptance (one-time token).

**Auth:** JWT + `checker`/`factor_admin`/`super_admin`

**Body:** `{ action: "approve|reject", notes? }` (reject requires a reason)

**Errors:**
- `400` — reject without reason, insufficient stock
- `409` — wrong status

#### POST /goods-sales-orders/:id/warehouse-signoff

**Purpose:** Warehouse accept/hold/reject sign-off (`approved`/`on_hold`/
`rejected`). Operations or admin only.

**Auth:** JWT + `operations`/`factor_admin`/`super_admin`

**Body:** `{ status: "approved|on_hold|rejected", notes? }`

#### POST /goods-sales-orders/:id/send-to-debtor

**Purpose:** Email the SO PDF to the customer with a one-time approval link.
Requires SO status `confirmed` and SMTP configured.

**Auth:** JWT

**Success response (200):**
```json
{ "success": true, "sentTo": "customer@example.com", "document": { ... } }
```

**Errors:**
- `400` — SO not confirmed, no contact email, SMTP not configured

---

## Public debtor/supplier approval links

### GET /approvals/:token

**Purpose:** Public, one-time token lookup for the approval page (debtor or
supplier views the document).

**Auth:** Public token (`publicTokenLimiter`)

**Path parameters:**
| Parameter | Type | Description |
|---|---|---|
| token | string | One-time approval token |

**Success response (200):**
```json
{
  "kind": "sales_order",
  "document": { ...whitelisted public summary... },
  "debtor": { "name": "...", "contactName": "...", "contactEmail": "..." }
}
```

### POST /approvals/:token/respond

**Purpose:** Record the party's decision (approved/rejected). One-time,
atomic: exactly one concurrent response wins.

**Auth:** Public token

**Body:**
| Field | Type | Required | Validation |
|---|---|---|---|
| decision | string | Yes | `approved` or `rejected` |
| comments | string | No | Max 2000 chars; required on rejection |

**Success response (200):**
```json
{ "success": true, "decision": "approved", "status": "confirmed" }
```

**Errors:**
- `400` — invalid decision, comments too long, reason required on rejection
- `404` — token invalid or already used

**Business effects:**
- Sales order approved → `confirmed`, finance task opened (create advance
  proforma if advance% > 0, else create final invoice); may auto-create
  invoice + dispatch draft.
- Sales order rejected → back to `draft`, stock-check task reopened.
- Purchase order approved → `sent`; supplier response task closed.
- Purchase order rejected → `draft`, rework task opened.

---

## Sales Invoices

### GET /invoices

**Purpose:** List sales invoices (`?scope=all` for portfolio-wide).

**Auth:** JWT

**Query parameters:**
| Parameter | Type | Description |
|---|---|---|
| scope | string | No | `all` = every client's invoices |

**Success response (200):** Array of `Invoice` records.

### GET /invoices/:id

**Purpose:** Get a sales invoice.

**Auth:** JWT

**Path parameters:** `id`

**Success response (200):** `Invoice` record.

**Errors:**
- `404` — `{ error: "Not found" }`

### GET /invoices/:id/pdf

**Purpose:** Download the Tally-style tax-invoice PDF.

**Auth:** JWT (owner or staff)

**Response:** `application/pdf`

### GET /invoices/:id/qr

**Purpose:** Generate the e-invoice QR PNG.

**Auth:** JWT (owner or staff)

**Response:** `image/png`

### GET /invoices/:id/tally-xml

**Purpose:** Download the invoice in Tally ERP 9 XML import format.

**Auth:** JWT (owner or staff)

**Response:** `application/xml`

### POST /invoices

**Purpose:** Create a sales invoice (draft by default). Creating an invoice
**never reduces stock** — stock is debited only on confirmed dispatch.

**Requirements:**
- `debtorId` (customer) required
- `lines` (>= 1) validated against the catalogue
- `goodsSalesOrderId` mandatory — one invoice per sales order
- SO must be confirmed/open, not draft/cancelled, with warehouse sign-off
- Invoice lines must come from the SO; qty cannot exceed ordered qty
- Payment-condition gate if SO has a payment term snapshot
- Credit-limit gate if debtor has enforcement on

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| debtorId | string | Yes | Customer id |
| lines | array | Yes | Catalogue lines with quantity, unitPrice, discountPct, gstRate, hsnCode |
| goodsSalesOrderId | string | Yes | Linked SO |
| goodsSalesOrderNumber | string | No | Defaults to SO number |
| invoiceNumber | string | No | Auto-generated `ADV-<FY>-SI-NNN` |
| issueDate | string | No | |
| dueDate | string | No | |
| freight | number | No | |
| status | string | No | Default `draft` |
| linkedCustomerProformaId / poNumber | string | No | Advance proforma link (server-side advance deduction) |
| advanceDeducted | number | No | Computed server-side |

**Success response (201):** Created `Invoice` record.

**Errors:**
- `400` — missing customer/lines/SO, SO match failures, payment condition,
  credit limit exceeded, duplicate invoice for SO
- `404` — linked SO not found
- `409` — SO already has a live invoice
- `500` — `{ error: err.message }`

**Side effects:**
- Opens `tally_create_invoice` workflow task
- Cash-flow sync: expected customer collection
- Instant reminder check if due date is near/past

### POST /invoices/:id/issue

**Purpose:** Issue a draft invoice straight to the funding queue (status
`approved`). Skips checker approval. Requires a linked confirmed SO.

**Auth:** JWT

**Path parameters:** `id`

**Success response (200):** Updated invoice (status `approved`).

**Errors:**
- `400` — cancelled/paid invoice, no SO link, cancelled/draft SO
- `404` — invoice not found

### POST /invoices/:id/irn

**Purpose:** Record the IRN (and e-Way Bill) from Tally. Locks content edits.
Only finance/checker/admin/treasury.

**Auth:** JWT + `factor_admin`/`checker`/`treasury`/`super_admin`

**Path parameters:** `id`

**Body:** `{ irn, ackNo, ackDate, ewbNumber, source: "manual"|"tally",
signedQrPayload, ... }`

**IRN validation:** 64-character hex string.

**Success response (200):** Updated invoice; auto-creates dispatch draft.

**Errors:**
- `403` — not allowed role
- `404` — invoice not found
- `409` — IRN already recorded
- `400` — invalid IRN

### DELETE /invoices/:id/irn

**Purpose:** Clear a manually-entered IRN (same-day correction). Blocked if a
dispatch references the invoice.

**Auth:** JWT + finance roles

**Errors:**
- `400` — dispatch references invoice
- `403` — not allowed role

### POST /invoices/:id/payment

**Purpose:** Record a customer payment (treasury/admin only). Updates
`amountReceived` and status.

**Auth:** JWT + `factor_admin`/`treasury`

**Body:** `{ amountReceived, receiptDate? }`

**Errors:**
- `403` — not treasury/admin
- `400` — draft/cancelled/paid invoice, invalid amount

### POST /invoices/:id/send-noa

**Purpose:** Email the Notice of Assignment to the buyer with the invoice PDF
attached. Requires `noaToken` and SMTP.

**Auth:** JWT (invoice owner or admin)

**Errors:**
- `400` — no debtor email, no NOA token, SMTP not configured
- `403` — not owner/admin

### POST /invoices/:id/tally-confirm

**Purpose:** Confirm the invoice was created in Tally; opens the
`record_irn_ewb` task.

**Auth:** JWT + finance roles

**Errors:**
- `403` — not finance/checker/admin/treasury

### POST /invoices/:id/record-irn-ewb

**Purpose:** Record IRN and e-Way Bill number from Tally, then advance to
dispatch workflow.

**Auth:** JWT + finance roles

**Body:** `{ irn, ackNo, ackDate, ewbNumber, ewbDate, ... }`

**Errors:**
- `409` — IRN already recorded
- `400` — IRN/EWB required, invalid IRN format

### POST /invoices/:id/send-reminder

**Purpose:** Manually send a reminder for a sales invoice (admin only).

**Auth:** JWT + `requireAdmin` + `auditAdminAction`

### DELETE /invoices/:id

**Purpose:** Cancel a draft while keeping the original record and audit history. Issued invoices cannot be deleted or cancelled. Use a credit note or reversal document instead.

**Auth:** JWT, creator or admin.

**Success response (200):** Cancelled draft with `success: true`. Returns `409` for non-drafts.

### PUT /invoices/:id

**Purpose:** Update a sales invoice. Status changes to `approved`/`rejected`/
`disputed` require a checker or admin; `cancelled` requires a draft and its creator or admin. Once IRN is
recorded, content edits are blocked (only status/payment/NOA/EWB/print fields
stay editable). Paid/cancelled invoices are frozen for content.

**Auth:** JWT

**Errors:**
- `403` — checker/admin only for status changes
- `400` — IRN locked, frozen status, credit limit, SO match
- `409` — SO already has another live invoice

**Database entities:** `Invoice`, `GoodsSalesOrder`, `Debtor`, `PurchaseOrder`
(proforma), `PaymentReceipt`, `GoodsDispatch`, `WorkflowTask`, `DocTimeline`,
`NotificationLog`

**Related endpoints:**
- `GET /goods-sales-orders/*`, `POST /payment-receipts`,
- `GET /invoices/:id/pdf`, `GET /invoices/:id/tally-xml`

---

## Goods Dispatches

A dispatch note is the **only** document that debits inventory for sales
orders. Lifecycle: `draft` → `confirmed` → shipping pipeline
`picking` → `packed` → `awaiting_pick` → `dispatched` (debits stock) →
`in_transit` → `delivered`. Can be `cancelled` (reverses stock if debited)
or `returned` (credits stock back).

IRN gate: customer-goods dispatches require a sales invoice with IRN uploaded
before stock can be dispatched.

### GET /goods-dispatches

**Purpose:** List all dispatches.

**Auth:** JWT

**Success response (200):** Array of `GoodsDispatch` records.

### GET /goods-dispatches/:id

**Purpose:** Get a dispatch.

**Auth:** JWT

**Errors:**
- `404` — `{ error: "Dispatch note not found" }`

### POST /goods-dispatches

**Purpose:** Create a DRAFT dispatch note (no stock impact). One dispatch per
sales order. IRN gate and warehouse sign-off checked at creation.

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| goodsSalesOrderId | string | Yes | |
| lines | array | Yes | `[{ productId, dispatchedQty, ... }]` |
| linkedSalesInvoiceId | string | No | |
| linkedCustomerProformaId | string | No | |
| dispatchDate | string | No | |
| transporterName | string | No | |
| trackingNumber | string | No | |
| deliveryChallanNumber | string | No | |
| notes | string | No | |
| documents | array | No | |
| dispatchType | string | No | `customer_sale`, `marketplace_sale`, `pos_sale` |
| channel | string | No | |
| destinationLocationId | string | No | |

**Success response (201):** Created `GoodsDispatch` (status `draft`).

**Errors:**
- `400` — missing SO, IRN blocker, no warehouse sign-off, validation
- `404` — SO not found
- `409` — SO already has a live dispatch

### PUT /goods-dispatches/:id

**Purpose:** Edit a DRAFT dispatch only.

**Auth:** JWT

**Errors:**
- `400` — only drafts can be edited

### DELETE /goods-dispatches/:id

**Purpose:** Delete a DRAFT dispatch only.

**Auth:** JWT

**Success response (200):** `{ success: true }`

### POST /goods-dispatches/:id/confirm

**Purpose:** Confirm a draft dispatch (released for picking). No stock impact
yet. Re-checks IRN gate, SO dispatchability, stock availability, credit limit.

**Auth:** JWT

**Path parameters:** `id`

**Body:** `{ allowOverDispatch?: boolean }` (checker/admin only)

**Success response (200):** Confirmed dispatch.

**Errors:**
- `400` — not ready, IRN blocker, credit limit, insufficient stock

### POST /goods-dispatches/:id/cancel

**Purpose:** Cancel a dispatch. If stock was debited, reverses it.

**Auth:** JWT

**Body:** `{ reason?, ewbCancelled?: boolean }` (required if EWB exists)

**Errors:**
- `400` — EWB exists and not cancelled, already returned

### POST /goods-dispatches/:id/submit-to-finance

**Purpose:** Warehouse submits packing + transport details (draft →
`details_submitted`). Opens the Finance "Generate E-Way Bill" task.

**Auth:** JWT + `operations`/`factor_admin`

**Body:** Transport fields (transportMode, transporterName, vehicleNumber or
transportDocNumber, etc.)

**Errors:**
- `400` — missing required dispatch details
- `403` — not operations/admin

### POST /goods-dispatches/:id/send-back

**Purpose:** Finance returns a submitted dispatch for correction (reason
mandatory).

**Auth:** JWT + `treasury`/`factor_admin`

### POST /goods-dispatches/:id/shipping-status

**Purpose:** Move the warehouse pipeline forward
(`picking` → `packed` → `awaiting_pick` → `dispatched` → `in_transit` →
`delivered`). `dispatched` is the **only** move that debits inventory (once,
guarded by `stockDebited`). `awaiting_pick` requires transporter details and is
the Finance handoff.

**Auth:** JWT

**Body:** `{ status, carrier?, trackingNumber?, notes?, lrNumber?,
actualDispatchedAt?, ... }`

**Errors:**
- `400` — invalid transition, missing transporter details (awaiting_pick),
  insufficient stock (dispatched), IRN blocker

### POST /goods-dispatches/:id/deliver

**Purpose:** Record per-line delivered qty + delivery date. Requires stock
already debited.

**Auth:** JWT

**Body:** `{ lines: [{ productId, deliveredQty }], deliveryDate? }`

**Errors:**
- `400` — draft/cancelled/returned, not dispatched, already delivered, over-deliver

### POST /goods-dispatches/:id/return

**Purpose:** Record per-line returns, credit stock back, revoke SO dispatched
qty. No lines = full return.

**Auth:** JWT

**Body:** `{ lines: [{ productId, returnedQty }] }`

**Errors:**
- `400` — draft/cancelled/returned, not dispatched, nothing to return

### GET /goods-dispatches/:id/packing-slip

**Purpose:** Download the Packing Slip PDF.

**Auth:** JWT (owner or staff)

**Response:** `application/pdf`

### GET /goods-dispatches/:id/pdf

**Purpose:** Alias for packing slip PDF.

**Auth:** JWT (owner or staff)

**Database entities:** `GoodsDispatch`, `GoodsSalesOrder`, `Invoice`,
`StockMovement`, `WorkflowTask`, `DocTimeline`

**Related endpoints:**
- `GET /goods-sales-orders/:id/stock-check`
- `POST /invoices` (IRN required before dispatch)
- `GET /eway-bills/dispatch/:dispatchId`

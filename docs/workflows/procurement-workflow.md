# Workflow — Procurement (PO → GRN → Purchase Invoice → Payment)

Implemented in `backend/src/routes/index.ts` (purchase-invoice, goods-purchase-order,
goods-receipt, purchase-returns blocks).

## Supported workflow (current implementation)

### Step 1 — Create supplier / vendor
```
POST /api/suppliers
{ "companyName": "...", "contactEmail": "...", "gstin": "...", ... }
```

### Step 2 — Create a purchase proforma (supplier quotation)
```
POST /api/purchase-orders
{ "side": "purchase", "vendorId": "<supplierId>", "lines": [...], "advancePct": 30 }
```
Result: `PurchaseOrder` status `draft`, `proformaStatus: "draft"`. Enters the
`maker_draft` workflow task (procurement queue).

### Step 3 — Approve / fund proforma
```
PUT /api/purchase-orders/:id
{ "proformaStatus": "approved" }   # maker/operations/checker/admin
PUT /api/purchase-orders/:id
{ "proformaStatus": "funded" }      # treasury/factor_admin only; requires approved first
```
Content is frozen once in `pending_review`/`approved`/`funded`.

### Step 4 — Create a goods PO
```
POST /api/goods-purchase-orders
{ "supplierId": "...", "lines": [{ "productId": "...", "orderedQty": 100, "unitPrice": 400 }] }
```
Lines validated against the catalogue. Result: `GoodsPurchaseOrder` status
`draft`, enters `draft_submission` workflow task.

### Step 5 — Submit to checker → two-checker approval
```
PUT /api/goods-purchase-orders/:id
{ "status": "pending_review" }   # → checker queue
POST /api/goods-purchase-orders/:id/checker-approve
{ "action": "approve" }          # checker #1: records sign-off, stays pending_review
POST /api/goods-purchase-orders/:id/checker-approve
{ "action": "approve" }          # checker #2 (distinct): → approved → sent (PO emailed to supplier)
```
A direct PUT to `status: "approved"` is rejected (403) — two distinct checkers
are mandatory. On second approval the PO is emailed to the supplier with a
one-time approval token and `await_supplier_response` + `record_supplier_invoice`
tasks are opened.

### Step 6 — Supplier approval (public token)
```
POST /api/approvals/:token
{ "decision": "approved" }
```
Approved → `sent`; response task closed, invoice task stays open. Rejected →
`draft`, rework task opened.

### Step 7 — Create a GRN (goods receipt)
```
POST /api/goods-receipts
{ "goodsPurchaseOrderId": "<poId>", "lines": [{ "productId": "...", "receivedQty": 100, "acceptedQty": 95 }] }
```
Draft only; no stock impact yet.

```
POST /api/goods-receipts/:id/confirm
```
Credits `acceptedQty` to stock (`direction: "in"` `StockMovement` linked to the
GRN), folds accepted qty into the PO. Over-receipt requires checker/admin
approval. Variance vs PO pending quantity requires a warehouse note. On full
receipt, the PO's `await_goods` task closes.

### Step 8 — Create a purchase invoice
```
POST /api/purchase-invoices
{ "vendorId": "<supplierId>", "invoiceNumber": "SUPP-INV-001",
  "goodsPurchaseOrderId": "<poId>",
  "lines": [{ "productId": "...", "invoiceQty": 95, "unitPrice": 400, "gstRate": 18 }] }
```
- Never creates stock
- PO must be approved/sent (not draft/pending_review/cancelled)
- Supplier invoice number unique per supplier
- Lines from the PO; `grnReceivedQty` back-filled when linked to a GRN
- Optional supplier proforma link → advance deduction (server-side)
- Optional supplier debit note applied at creation

Result: `PurchaseInvoice` status `draft`, opens `record_supplier_invoice`
workflow task, cash-flow sync for expected outflow.

### Step 9 — Approve for payment → pay
The user who recorded the invoice may approve it directly. The invoice then enters Treasury's payment queue. A separate checker is not required. The earlier `verified` state is optional for existing records.
```
PUT /api/purchase-invoices/:id   { "status": "approved_for_payment" }  # creator/procurement/operations/admin or checker
PUT /api/purchase-invoices/:id   { "status": "paid", "amountPaid": 38000, "paymentReference": "<UTR>" }  # treasury/admin
```
Payment recording requires a UTR/payment reference. `paid` closes the payable.
`disputed`/`cancelled` require a reason.

### Step 10 — Supplier return (optional)
```
POST /api/purchase-returns
{ "purchaseInvoiceId": "<piId>", "reason": "...",
  "lines": [{ "productId": "...", "returnQty": 5, ... }] }
```
Creates the return (`pending_approval`) and a supplier `CreditDebitNote` (kind
`debit`).

```
POST /api/purchase-returns/:id/approve   # checker only
```
Debits stock (`direction: "out"`, reason `Supplier return`), approves the debit
note, applies it to the source purchase invoice (or holds as supplier credit).
Reject cancels the debit note.

## State transitions

| Document | States |
|---|---|
| PurchaseOrder (proforma) | draft, sent, pending_review, approved, funded, rejected, converted_to_so/converted_to_po |
| GoodsPurchaseOrder | draft, pending_review, approved, sent, fully_received, cancelled |
| GoodsReceipt | draft, confirmed, cancelled (legacy: received) |
| PurchaseInvoice | draft, verified, approved_for_payment, partially_paid, paid, cancelled, disputed |
| PurchaseReturn | pending_approval, approved, rejected, cancelled |
| CreditDebitNote | pending, approved, rejected, cancelled, applied |

## Side effects

- Purchase invoice tasks: Procurement → Treasury → Operations. Purchase orders and returns retain their separate review rules.
- `DocTimeline` entries for status changes
- `NotificationLog` emails on queue assignment
- Cash-flow sync (`syncPurchaseInvoiceToOutflow`)
- Forecast recompute on GRN confirm/cancel
- `StockMovement` credit entries on GRN confirm; debit entries on return approval

## Failure scenarios

| Failure | Result |
|---|---|
| Direct PUT to approve a PO | 403 "Purchase orders are approved only by two checkers" |
| Same checker signs twice | 409 |
| GRN confirm with variance, no note | 400 "add a warehouse note first" |
| Cancel GRN that would make stock negative | 400 stock-negative guard |
| Duplicate supplier invoice number | 400 |
| Return qty exceeds invoice qty | 400 |
| Cancel PO with confirmed GRNs | 409 |

## Related endpoints

`GET /suppliers/:id/credits`, `POST /purchase-invoices/:id/apply-credit`,
`GET /goods-purchase-orders/pending-invoices`

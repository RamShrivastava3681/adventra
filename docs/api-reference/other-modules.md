# API Reference — Other Modules

Base paths: `/api/tally/*`, `/api/reports/*`, `/api/crm/*`, `/api/alerts/*`,
`/api/submissions/*`, `/api/requests/*`, `/api/noa/*`, `/api/upload/*`.

## Tally ERP 9 integration

Base path: `/api/tally`. Exports require `factor_admin`/`super_admin`/
`operations`/`treasury`/`checker` (`CAN_EXPORT`). Tally setup is shared
(`clientId = "shared"`); business records remain user-scoped.

### Configuration

| Method | Path | Purpose |
|---|---|---|
| GET | `/tally/config` | Get Tally configuration |
| PUT | `/tally/config` | Save Tally configuration (CAN_EXPORT) |

### Overview

| Method | Path | Purpose |
|---|---|---|
| GET | `/tally/overview` | Dashboard overview |
| GET | `/tally/dashboard` | Alias for overview |

### Master export

| Method | Path | Purpose |
|---|---|---|
| GET | `/tally/masters/customers` | List selectable customer masters |
| GET | `/tally/masters/suppliers` | List selectable supplier masters |
| GET | `/tally/masters/stock-items` | List selectable stock-item masters |
| GET | `/tally/masters/units` | List selectable unit masters |
| GET | `/tally/masters/ledgers` | List selectable account ledger masters |
| POST | `/tally/masters/export` | Export masters to Tally XML (CAN_EXPORT) |

Export types: `customers`, `suppliers`, `stock-items`, `units`, `ledgers`.
Body: `{ masterType|exportType, ids[], force? }`. Returns 422 on validation
failure with the highlighted records.

### Transaction export

| Method | Path | Purpose |
|---|---|---|
| GET | `/tally/transactions/sales` | List selectable sales invoices |
| GET | `/tally/transactions/purchases` | List selectable purchase invoices |
| GET | `/tally/transactions/receipts` | List selectable receipts |
| GET | `/tally/transactions/payments` | List selectable payments |
| GET | `/tally/transactions/credit-notes` | List selectable credit notes |
| GET | `/tally/transactions/debit-notes` | List selectable debit notes |
| POST | `/tally/transactions/export` | Export transactions to Tally XML (CAN_EXPORT) |

Export types: `sales`, `purchases`, `receipts`, `payments`, `credit-notes`,
`debit-notes`.

### General selection / validation / export

| Method | Path | Purpose |
|---|---|---|
| GET | `/tally/records/:exportType` | List selectable records for any export type |
| POST | `/tally/validate` | Validate records before export (CAN_EXPORT) |
| POST | `/tally/export` | Generic export endpoint (CAN_EXPORT) |

### Batches

| Method | Path | Purpose |
|---|---|---|
| GET | `/tally/batches` | List batch summaries |
| GET | `/tally/batches/:id` | Get a batch |
| GET | `/tally/batches/:id/xml` | Get batch XML (inline) |
| GET | `/tally/batches/:id/download` | Download batch XML (attachment) |
| GET | `/tally/batches/:id/manifest` | Get manifest CSV |
| GET | `/tally/batches/:id/errors` | Get error report CSV |
| POST | `/tally/batches/:id/confirm-import` | Confirm Tally import counts (CAN_EXPORT) |
| POST | `/tally/batches/:id/retry` | Retry failed records (CAN_EXPORT) |

### Reverse import from Tally XML

| Method | Path | Purpose |
|---|---|---|
| POST | `/tally/reverse-import/parse` | Parse and classify Tally XML (masters + transactions) |
| POST | `/tally/reverse-import/commit` | Commit parsed Tally XML into the platform (CAN_EXPORT) |
| POST | `/tally/reverse-import/eway-bill` | Fetch e-Way Bill from NIC and enter into invoice (CAN_EXPORT) |

### Import instructions

| Method | Path | Purpose |
|---|---|---|
| GET | `/tally/instructions` | Step-by-step Tally import instructions |

**Database entities:** `TallyConfig`, `TallyBatch`

---

## Reports

Base path: `/api/reports`. All require JWT. Field names in report responses
are `snake_case` (the response transform middleware snake-codes JSON bodies).
Sales/purchase invoices and aging are server-paginated
(`{ data, total, totalPages, page, limit }`); other reports return the full
set.

| Method | Path | Pagination | Purpose |
|---|---|---|---|
| GET | `/reports/buyers` | No | Buyer dropdown options |
| GET | `/reports/sales-invoices` | Yes | Sales invoices (filters: status, buyer, payment_type, search, from/to) |
| GET | `/reports/purchase-invoices` | Yes | Purchase invoices |
| GET | `/reports/aging` | Yes | Debtor aging buckets (current, d1_30, d31_60, d61_90, d91_120, d120) |
| GET | `/reports/proformas` | No | Proformas |
| GET | `/reports/debtors` | No | Debtor aggregates (outstanding, paid, pay days stats) |
| GET | `/reports/suppliers` | No | Supplier list |
| GET | `/reports/advances` | No | Advances |
| GET | `/reports/expenses` | No | Expenses |
| GET | `/reports/inventory` | No | Inventory by confirmed movements |
| GET | `/reports/portfolio` | No | Portfolio summary + per-buyer table |
| GET | `/reports/balance-sheet` | No | Balance sheet as of a date |
| GET | `/reports/profit-loss` | No | P&L for a period |

**Common query parameters:** `from`, `to` (dates), `page`, `limit` (max 5000),
`search`, `status` (`all\|open\|closed`), `buyer_id`, `bucket` (aging).

**Balance sheet query:** `?as_of=YYYY-MM-DD`. **P&L query:** `?from=` & `?to=`
(defaults to month-start → today).

**Database entities:** All document types (scanned via `loadDataset`).

---

## CRM (leads, opportunities, activities)

Base path: `/api/crm`. All require JWT.

| Method | Path |
|---|---|
| GET | `/crm/leads` |
| POST | `/crm/leads` |
| PUT | `/crm/leads/:id` |
| DELETE | `/crm/leads/:id` |
| GET | `/crm/opportunities` |
| POST | `/crm/opportunities` |
| PUT | `/crm/opportunities/:id` |
| DELETE | `/crm/opportunities/:id` |
| GET | `/crm/activities` |
| POST | `/crm/activities` |
| PUT | `/crm/activities/:id` |
| DELETE | `/crm/activities/:id` |

**Database entities:** `Lead`, `Opportunity`, `Activity` (via `Combined` model)

---

## Alerts

| Method | Path | Auth |
|---|---|---|
| GET | `/alerts` | JWT |
| PUT | `/alerts/:id/read` | JWT; records the first read only for the current user |
| PUT | `/alerts/:id/resolve` | Administrator; closes the alert globally and retains history |
| POST | `/alerts/generate` | JWT + `factor_admin` + `auditAdminAction` |

Generate raises low-stock alerts, payment-due/overdue alerts, and daily
overdue signals (1–6 days past due).

**Database entities:** `Alert`, `Invoice`, `Product`

---

## Submissions & requests

Base paths: `/api/submissions`, `/api/requests`. All require JWT.

| Method | Path | Purpose |
|---|---|---|
| POST | `/submissions` | Create a submission (visits/travel/expenses/leave) |
| GET | `/submissions` | List submissions |
| PUT | `/submissions/:id` | Update a submission |
| DELETE | `/submissions/:id` | Delete a submission |
| GET | `/requests` | Reporting manager: team requests |
| PUT | `/requests/:id/status` | Update request status |

**Database entities:** `Submission`

---

## NOA (Notice of Assignment)

Public token-based endpoints (`publicTokenLimiter`), no JWT.

| Method | Path | Purpose |
|---|---|---|
| GET | `/noa/:token` | Get invoice + debtor for the NOA page |
| POST | `/noa/:token/respond` | Record the debtor's decision (max 30 chars) |

**Database entities:** `Invoice`, `Debtor`

---

## File upload

Base path: `/api/upload`. All require JWT. Multer memory storage, 15 MB max,
single file (field name `file`).

| Method | Path | Purpose |
|---|---|---|
| POST | `/upload` | Upload a file to S3 (magic-byte validated; key scoped to user folder) |
| POST | `/document-extract` | Upload + extract structured invoice/proforma data |
| GET | `/upload/*/url` | Get a short-lived signed download URL (120s default TTL) |
| DELETE | `/upload/*` | Delete a stored object |

**POST /upload body (multipart):** `file`, optional `path` (S3 key),
optional `scope`. Key must start with `${userId}/`.

**POST /document-extract body (multipart):** `file`, `scope`
(`purchase_invoices` or `proformas`). Returns `{ file, extracted, warning? }`.

Allowed file types (magic-byte detected, never client-trusted): JPEG, PNG,
WebP, GIF, PDF, office documents (zip/OLE), plain text. HTML/SVG and
executables are rejected.

**Database entities:** None (S3 objects only).

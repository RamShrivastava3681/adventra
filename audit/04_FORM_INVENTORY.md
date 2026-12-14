# 04 — Form and Workflow Inventory

## 1. Summary

- **30 files** contain a `<form>` or `onSubmit` handler.
- Forms are modal/dialog based, built from shared helpers in `components/dialog` and `components/ledger-ui.tsx`.
- State is local: a single form object (`f`) plus line arrays. There is no shared form library in use on the audited pages, although `react-hook-form` and `zod` are dependencies. Frontend Zod usage: 1 file.
- **Draft persistence** is implemented for several document forms with `useFormDraft` (`lib/form-draft.tsx`): localStorage mirror plus an optional server-side draft row created on pagehide/unmount.
- **Server-side validation** is manual. Only `routes/bulk-payments.ts` uses Zod. User/auth validation has explicit helpers.
- Duplicate-submit protection is per page (`disabled={loading}` or an equivalent), not systematic.

## 2. Form index

| # | Form | Page/Component | Submit API | Required fields | Notes |
|---|---|---|---|---|---|
| F-01 | Sign in | `routes/auth.tsx` | `POST /auth/login` | email, password | No reset flow |
| F-02 | Sign up | `routes/auth.tsx` | `POST /auth/signup` | email, password | Creates `client` role only |
| F-03 | Profile | `app.profile.tsx`, `app.settings.tsx` | `PUT /auth/profile` | email, names | Server clamps lengths |
| F-04 | Customer create/edit | `app.debtors.tsx` | `POST/PUT /debtors` | name | 4-tab dialog |
| F-05 | Customer payment term | `app.debtors.tsx` | `POST/PUT /debtors/:id/payment-terms` | type, days/pct | one default |
| F-06 | Supplier create/edit | `app.suppliers.tsx` | `POST/PUT /suppliers` | company name | bank details |
| F-07 | Vendor create/edit | `app.vendors.tsx` | `POST/PUT /vendors` | name | duplicate concept |
| F-08 | Transporter create/edit | `app.warehouse-workbench.tsx` | `POST/PUT /transporters` | see server | — |
| F-09 | Product create/edit | `app.products.tsx`, `product-quick-create.tsx` | `POST/PUT /products` | product name, HSN | many price fields |
| F-10 | Product hierarchy / variants | `sku-*-modal.tsx` | `POST /products/create-hierarchy`, `/products/bulk-variants` | category/gender/colours/sizes | — |
| F-11 | Sales order create/edit | `app.sales-orders.tsx` | `POST/PUT /goods-sales-orders` | billing customer, lines | draft support |
| F-12 | Sales order review | `app.checker.tsx`, `app.sales-orders.tsx` | `POST /goods-sales-orders/:id/sales-review` | action | approve/reject/push |
| F-13 | Proforma (sales/purchase) | `app.proformas.tsx` | `POST/PUT /purchase-orders` | party, lines | one model, two sides |
| F-14 | Purchase order (catalogue) | `app.purchase-orders.tsx` | `POST/PUT /goods-purchase-orders` | supplier, lines | two-checker approval |
| F-15 | GRN | `app.grn.tsx` | `POST/PUT /goods-receipts`, `/confirm`, `/cancel` | PO, quantities | credits stock on confirm |
| F-16 | Purchase invoice | `app.purchases.tsx` | `POST/PUT /purchase-invoices` | supplier, invoice no., linked PO | line snapshots |
| F-17 | Purchase return | `components/purchase-return-modal.tsx` | `POST /purchase-returns` | invoice, lines | approve/reject/cancel |
| F-18 | Sales invoice | `app.invoices.tsx` | `POST/PUT /invoices` | customer, lines | Tally + IRN/EWB fields |
| F-19 | Invoice IRN | `app.invoices.tsx` | `POST /invoices/:id/irn` | irn | manual compliance data |
| F-20 | Invoice IRN + EWB from Tally | `app.tasks.tsx`, `app.invoices.tsx` | `POST /invoices/:id/record-irn-ewb` | irn, ewbNumber | — |
| F-21 | UTR / payment at approval | `app.invoices.tsx`, `app.checker.tsx` | `POST /invoices/:id/payment` | amount | treasury/admin expected |
| F-22 | NOA response (public) | `noa.$token.tsx` | `POST /noa/:token/respond` | decision | token rate-limited |
| F-23 | Approval response (public) | `approve.$token.tsx` | `POST /approvals/:token/respond` | decision | token rate-limited |
| F-24 | Dispatch create | `app.dispatches.tsx` | `POST /goods-dispatches` | SO, lines | 8 forms on page |
| F-25 | Dispatch shipping status | `app.dispatches.tsx`, `app.warehouse.tsx` | `POST /goods-dispatches/:id/shipping-status` | status | stock debit at dispatched |
| F-26 | Pick & pack | `app.warehouse.tsx` | `POST /goods-sales-orders/:id/marketplace-pick-pack` | lines, package | discrepancy capture |
| F-27 | Manual stock movement | `app.inventory.tsx`, `app.warehouse.tsx` | `POST /stock-movements/manual` | product, qty, direction, reason | — |
| F-28 | Bulk stock movements | `app.inventory.tsx` | `POST /stock-movements/bulk` | product, movements[] | — |
| F-29 | Stock transfer | `app.stock-allocation.tsx` | `POST /stock-transfers` | from/to, lines | receive endpoint |
| F-30 | Marketplace allocation | `app.stock-allocation.tsx` | `POST /marketplace-allocations` | channel, lines | reverse/consume |
| F-31 | Expense | `app.expenses.tsx` | `POST /expenses` | amount | optional link |
| F-32 | Advance | `app.advances.tsx` | `POST /advances` | amount, purchase order | — |
| F-33 | Credit / debit note | `app.notes.tsx` | `POST/PUT /credit-debit-notes` | party, amount | — |
| F-34 | Sample distribution | `app.sample-distribution.tsx` | `POST /stock-movements` | product, qty, user | — |
| F-35 | Checker approve/reject | `app.checker.tsx` | 15 endpoints | action, notes | role-gated |
| F-36 | Payment receipt create/verify | `app.bulk-payments.tsx` (via API) | `/payment-receipts`, `/:id/verify`, `/:id/reject` | invoice, amount | — |
| F-37 | Bulk payment processing | `app.bulk-payments.tsx` | `/bulk-payments/process`, `/process-purchase`, `/reverse` | rows | Zod validated |
| F-38 | Cash account / inflow / outflow / commitment / recurring / settlement | `app.cash-flow.tsx` | `/cash-accounts`, `/cash-flow/*` | see server | six CRUD groups |
| F-39 | Chart of accounts / journal | `app.accounting.tsx`, `app.balance-sheet.tsx` | `/chart-of-accounts`, `/journals`, `/balance-entries` | code, lines | double-entry not enforced? |
| F-40 | Invoice template | `app.template.tsx` | `PUT /invoice-templates` | template body | print config |
| F-41 | Tally configuration | `app.tally-connector.tsx` | `PUT /tally/config` | env, company | — |
| F-42 | Tally reverse import | `app.tally-connector.tsx` | `/tally/reverse-import/parse`, `/commit` | XML | 50 MB body |
| F-43 | CRM lead / opportunity / activity | `app.crm.tsx` | `/crm/*` | name/title | generic stores |
| F-44 | Reminder settings and run | `app.reminders.tsx` | `/reminder-settings`, `/reminders/*` | toggles | — |
| F-45 | Admin create user / role / manager | `app.admin.tsx` | `/admin/users/*` | email, role | super-admin only |
| F-46 | View-as selector | `app.reports.tsx` | GET with `viewAsUserId` | target | RPM only |

## 3. Deep field inventory

### F-01 / F-02 — Sign in / Sign up

| Field | Type | Default | Required | Validation (client / server) | Destination | Transform |
|---|---|---|---|---|---|---|
| mode | toggle | `signin` | — | — | local | — |
| companyName | text | `""` | No (signup) | server max 200 | `User.companyName` | trimmed? server stores as given |
| email | email | `""` | Yes | browser type; server regex `^[^\s@]+@[^\s@]+\.[^\s@]+$`, max 254, lowercased | `User.email` + `UserEmail` pointer | lowercased |
| password | password | `""` | Yes | client none; server 6–128 chars, bcrypt 12 | `User.passwordHash` | hashed |
| submit | button | — | — | disabled while `loading` | `POST /auth/login` or `/signup` | — |

Outcomes:

- Login success: cookie set, `{ user }` returned. Failure: 401 "Invalid credentials" (opaque). Rate limited per IP and per IP+email on failed attempts.
- Signup success: 201 with user, **no session**. Failure: 400/409/429/500. Form is not reset on failure.
- Duplicate protection: signup uses an email pointer (`putItemIfAbsent`), so concurrent signups resolve to one winner. Login has no lockout inside the handler; it relies on middleware.

### F-04 — Customer create/edit

| Field | Type | Required | Validation | Notes |
|---|---|---|---|---|
| name | text | Yes | server/UI `*` | — |
| industry, priceTier, website, phone, country | text/select | No | website not validated | — |
| gstin | text | No | placeholder 15-digit; no visible regex in page | server stores as-is |
| pan | text | No | placeholder 10-char; no visible regex | — |
| billing addresses[] | group | No | label/street/state/city/pin | multi-address |
| shipping addresses[] | group | No | same | — |
| contact name/designation/email/phone | inputs | No | email not validated | — |
| salesman name/phone/email | inputs | No | — | — |
| creditLimit | number | No | blank = no limit | — |
| terms type + days/advance % | select/number | No | server `normalizePaymentTermsType`, `normalizeAdvancePct` | — |
| documents[] | upload | No | magic bytes server-side | GST/PAN certificates |

- Submit: `POST /debtors` or `PUT /debtors/:id`.
- Success: toast, list refetch, dialog closes. Failure: toast with server message; dialog stays open.
- Reset: new form state on open. Draft: `useFormDraft` banner if unsaved work exists.
- Edit prefill: from selected debtor.

### F-05 — Customer payment terms

| Field | Type | Required | Validation |
|---|---|---|---|
| type | select (`credit`, `advance_full`, `advance_partial`, `on_delivery`) | Yes | server normaliser |
| days | number | credit only | — |
| advancePct | number | advance_partial | 1–99 server |
| isDefault | action | — | only one default (set-default endpoint) |

Submit endpoints: `POST /debtors/:id/payment-terms`, `PUT .../:termId`, `POST .../set-default`, `DELETE .../:termId`.

### F-11 — Sales order

Fields verified in `app.sales-orders.tsx`:

`soNumber`, `orderDate`, `billingCustomer`, `priceTier`, `shippingCustomer`, `contactPerson`, billing address, bill-to GSTIN/PAN, shipping address, ship-to GSTIN/PAN, `state`, `city`, `salesperson`, `paymentTerms`, `notes`, `buyerOrderNo`, `referenceNoAndDate`, `deliveryNote`, `dispatchDocNo`, `dispatchedThrough`, `remarks`, plus lines (product, quantity, price, discount, GST).

- Required: billing customer, at least one line (server-side).
- Validation: stock check via `GET /goods-sales-orders/:id/stock-check`; server re-checks on save.
- Submit: `POST /goods-sales-orders` / `PUT /:id`; then `sales-review` to submit.
- Draft: local + server draft (pagehide).
- Duplicate protection: button disabled while pending; no idempotency key.
- Numbering: server `nextInSeries` from existing numbers (race window; see F-18).

### F-16 — Purchase invoice

| Field | Type | Required | Validation |
|---|---|---|---|
| supplier | select | Yes | — |
| supplierInvoiceNumber | text | Yes | — |
| paymentTerms | select | No | server normaliser |
| paymentDueDate, invoiceDate, receivedDate | dates | No | — |
| purchaseOrderId | select | Yes | lines snapshotted from PO |
| lines[].orderedQty | read-only | — | snapshot |
| lines[].grnReceivedQty | read-only | — | snapshot |
| lines[].invoiceQty | number | Yes (per line) | must be > 0 (server) |
| lines[].unitPrice | number | Yes | price-difference check vs PO |
| lines[].gstRate | number | No | from catalogue |
| linkedProformaId | select | No | deducts paid advances |
| poNumber | text | No | manual reference |
| notes | textarea | No | — |
| priceDifferenceNote | textarea | Recommended | not enforced |

- Submit: `POST /purchase-invoices` / `PUT /:id`. Approval separate.
- Stock effect: **none**. Only a confirmed GRN credits stock (documented in `models/purchase-invoice.ts:7-14`).
- Failure: toast; dialog remains.

### F-18 — Sales invoice

Largest form. Verified labels include customer, invoice number, issue/due/expected dispatch dates, PO number/date/amount, linked sales order, linked proforma, billing/shipping addresses, contact, payment terms, transporter, LR/doc ref, vehicle, place of supply, lines (product, qty, unit price, discount %, GST %, line total, rate incl. tax), subtotal/GST/grand total, advance deducted, notes, Tally voucher/invoice numbers, IRN/ack fields, EWB fields, UTR/payment amount.

- Required: customer and lines.
- Validation: GST rates and totals recomputed with `lib/gst`.
- Submit: `POST /invoices` / `PUT /:id`.
- Numbering: `nextInSeries(prefix, usedNumbers)` in `models/invoice.ts`. `nextInSeries` scans existing numbers and returns max+1 (`backend/src/lib/doc-series.ts:39-58`). **No atomic counter and no conditional insert on the number**, so two concurrent creates can receive the same number.
- Duplicate protection: UI disable only. No idempotency key on the API.
- Reset: after success, dialog closes and list refetches; draft is cleared.

### F-27 / F-28 — Stock movements

| Field | Type | Required | Notes |
|---|---|---|---|
| productId | select | Yes | `products.list` |
| quantity | number | Yes | > 0 |
| direction | in/out | Yes | manual form |
| reason | select/text | Yes | manual form |
| notes | text | No | — |
| warehouse/location | select | No | `stockLocations.list` |
| status | draft/confirmed | No | draft requires confirm |
| movements[] | array | Yes (bulk) | date, direction, quantity, reason |

- Submit: `POST /stock-movements/manual` or `/bulk`; confirm `POST /:id/confirm`; cancel `/cancel`.
- Server enforces non-negative availability? `assertSOStockAvailable` exists for SO; manual out may not be guarded — not verified.

### F-31 / F-32 / F-33 — Expense, advance, note

| Form | Fields | Submit |
|---|---|---|
| Expense | amount*, category, date, description, linked transaction | `POST /expenses` |
| Advance | amount*, purchase order*, date, reference, notes | `POST /advances` |
| Credit/debit note | party, invoice reference, amount, reason, lines | `POST /credit-debit-notes` |

All three accept any authenticated role at the API layer (no role guard).

### F-38 — Cash-flow forms (six CRUD groups)

Fields vary but follow the same shape: amount, date, type, account, description, recurrence. All mutations except reads require `requireCashFlowAdmin` or `requireCashFlowWrite` (roles: treasury/admin, see `cash-flow.ts`). GETs are behind router-level auth only.

### F-45 — Admin user management

| Field | Required | Validation | Notes |
|---|---|---|---|
| email | Yes | server email regex | super-admin only |
| password | create only | 6–128 | bcrypt 12 |
| roles | Yes | `ASSIGNABLE_ROLES` excludes `super_admin` | — |
| reportingManagerId | No | must be a manager | assign-manager endpoint |

## 4. Cross-form behaviour

| Concern | Finding | Severity |
|---|---|---|
| Document numbering | `nextInSeries` is read-then-write with no lock; concurrent creates can duplicate a number | High |
| Idempotency | No `Idempotency-Key` or equivalent anywhere; retries can duplicate documents | High |
| Draft-to-server | `useFormDraft` can create a real server draft on unmount/pagehide; combined with a manual save in the same session this can leave an extra draft row | Medium (source-verified mechanism, runtime unverified) |
| Validation | Frontend and backend duplicate rules; no shared schema | Medium |
| Error display | Toast-only on most forms; field-level errors are not bound | Medium |
| Reset | Varies; some dialogs keep stale values after a failed submit | Low |
| Permissions | Form buttons are shown/hidden by role flags, but the API does not enforce the same roles for most document forms | High |

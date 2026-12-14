# 09 — Redundancy and Repetition Analysis

This file separates **intentional** redundancy (audit snapshots, demo isolation) from **accidental** redundancy (parallel generations, copy-paste). Removing the latter is not automatically safe: several "duplicates" are reached by different roles and may be the only working path for that role.

## 1. UI duplication

### 1.1 Four finance routes are 6-line re-exports

| Route | File | Component |
|---|---|---|
| `/app/finance-sales-orders` | `app.finance-sales-orders.tsx` | `SalesOrdersPage` from `app.sales-orders.tsx` |
| `/app/finance-invoices` | `app.finance-invoices.tsx` | `InvoicesPage` |
| `/app/finance-proformas` | `app.finance-proformas.tsx` | `ProformasPage` |
| `/app/finance-purchases` | `app.finance-purchases.tsx` | `PurchasesPage` |

- **Why it exists:** Finance needed the same screens under its own URL space, and the workbench pattern replaced direct links.
- **Intentional?** The wrappers are intentional; the duplication of URLs is not necessary.
- **Consequence:** Four extra URLs, no distinct behaviour, confusing analytics and permissions. `finance-dispatches` is a *separate* implementation, so the pattern is not even consistent.
- **Recommendation:** Keep the URLs as aliases that redirect, or delete them after analytics confirm no use.
- **Risk:** Bookmarks and emailed links break.

### 1.2 Workbench tabs duplicate standalone pages

`sales-workbench`, `finance-workbench`, `procurement-workbench`, `warehouse-workbench` host tabs that render or link to the standalone document pages. Some tabs render the page component; others implement a second view.

- **Why:** Sidebar simplification.
- **Consequence:** Two navigation models, two places to change a workflow, and role-wall gaps (the workbench is allowed while the tab target is not).
- **Recommendation:** One component per document; the workbench only arranges links/tabs.

### 1.3 Supplier vs Vendor page

`/app/suppliers` and `/app/vendors` are two master-data pages. `app.vendors.tsx:81` and `app.suppliers.tsx:282` both use the title **"Suppliers"**. Vendors is not linked from the sidebar and not allowed by the route wall.

- **Consequence:** Two supplier records for the same company can exist; purchase invoices may reference either; exposure and credit calculations split.
- **Recommendation:** Choose one entity. Migrate the other's records and fields, then remove the page.
- **Risk:** Existing `vendorId` references on purchase invoices.

### 1.4 Marketplace dashboards

- `amazon-dashboard` (3,634 lines) has its own layout.
- `flipkart-dashboard` (1,562) and `myntra-dashboard` (1,770) repeat the same pattern with different APIs.
- `ajio-dashboard` and `shopify-dashboard` are 6-line wrappers around `ChannelDashboard`.
- `marketplace` (4,219) implements a fifth, demo-oriented view.

- **Consequence:** Five layouts, five status vocabularies, five empty states.
- **Recommendation:** One `ChannelDashboard` contract with per-channel adapters.
- **Risk:** Channel-specific features (Amazon Easy Ship, Myntra returns) must remain.

### 1.5 Repeated UI patterns

| Pattern | Duplication |
|---|---|
| Empty states | Custom JSX on every page; warehouse alone has 12 variants |
| Status pills | `StatusPill`, `status-badge`, inline colour maps, `doc-impact.ts` labels |
| Tables | `ledger-ui`, `catalogue-tables`, raw `<table>` in dashboard pages |
| Money formatting | `fmtMoney`, `fmtCompact`, `fmtFull`, inline `toLocaleString` |
| Confirmation dialogs | `cascade-delete-dialog`, `alert-dialog`, inline `confirm()` |
| Document action bars | `document-view`, `document-status-strip`, per-page buttons |

## 2. Code duplication

| Item | Copies | Evidence | Assessment |
|---|---|---|---|
| Forecast engine | 2,025 backend + 2,022 frontend, with an explicit "KEEP IN SYNC" comment | `backend/src/lib/forecast-engine.ts:1`, `frontend/src/lib/forecast-engine.ts` | Deliberate but fragile; 446 normalised diff lines (mostly formatting) |
| GST helpers | `backend/src/lib/gst.ts` and `frontend/src/lib/gst.ts` | both files | Same rounding/inclusive logic; two implementations |
| Payment terms normaliser | backend `lib/payment-terms.ts` (208); frontend has its own shape handling | `lib/payment-terms.ts` | Partial duplication |
| Naming transform | Server middleware and client `camelizeResponse` | `transform.ts`, `api-client.ts:8-28` | Inverted duplication caused by the global transform |
| PDF downloads | Seven near-identical `fetch → blob → anchor → revoke` blocks in `api-client.ts` | `api-client.ts` (`downloadPdf`, `downloadTallyXml`, packing slip, marketplace documents, …) | Extract one helper |
| Table skeletons | `TableSkeleton` plus page-specific loading text | `components/skeletons.tsx` + pages | Consolidate |
| Role flags | `auth-context.tsx`, `app.tsx`, `roles.ts`, pages | multiple | Single permission module |
| `nextInSeries` callers | Every document route builds its own prefix and used-number list | `routes/index.ts` | Extract a document-number service |
| Amazon order mapping | `amazon-integration`, `amazon-live-workflow`, `amazon-simulator`, `amazon-easy-ship`, `amazon-sync` | services | Four paths create orders |

## 3. Business logic duplication

| Operation | Implementations | Consequence |
|---|---|---|
| Create a sales order | `POST /goods-sales-orders`; `POST /purchase-orders` with `side=sales`; marketplace import creates SO; Amazon simulator creates a demo SO | Different status models, different numbering, different validation |
| Create a purchase document | `PurchaseOrder` (proforma), `GoodsPurchaseOrder`, `PurchaseInvoice` | Three lifecycles; users must know which to use |
| Record a payment | Four paths (§2.4 of workflow audit) | Balance can diverge |
| Compute outstanding | Invoice model, bulk-payment ledger, reports, UI | Small differences in rounding/timing |
| Approve a document | `checker` endpoint per document type (sales, purchase, notes, returns, dispatch) | Five approval implementations |
| Issue a credit note | Sales return modal, purchase return, marketplace credit note, manual note | Four note pipelines |
| Derive status | Model `recompute*` functions + page label maps | Labels and states drift |

**Intentional complexity vs accidental complexity:**

- *Intentional:* GST-inclusive maths, FY series, demo isolation, Amazon Easy Ship lifecycle, per-GSTIN e-Way Bill credentials.
- *Accidental:* three purchase models, supplier/vendor split, two workflow queues, two demo mechanisms, four payment paths.

## 4. Data duplication

| Data | Copies | Risk |
|---|---|---|
| Supplier master | Supplier, Vendor | Split credit/exposure |
| Purchase document | PurchaseOrder, GoodsPurchaseOrder, PurchaseInvoice | Three numbers for one commercial event |
| Marketplace order | Amazon order model, generic channel order, demo order, GoodsSalesOrder mirror | Four records per order |
| Settlement | MarketplaceSettlement, MarketplaceAmazonSettlement, GoodsSalesOrder snapshot | Three payout values |
| Stock on hand | Product fields, StockMovement ledger, StockLocation summary, allocation reserved qty | Drift between views |
| Customer name/address | Debtor master + snapshot on each invoice/SO | Stale prints, intentional for audit |
| Status label | Backend string + `doc-impact.ts` map + page inline map | Inconsistent labels |
| Warehouse names | `stockLocations` + `marketplace-warehouse.service` constants + UI lists | Divergent options |

## 5. API duplication

| Duplicate pair | Notes |
|---|---|
| `vendors.*` vs `suppliers.*` | Same CRUD, different model |
| `purchaseOrders.*` vs `goodsPurchaseOrders.*` | Proforma vs catalogue PO |
| `amazonOrders.*`, `amazonShipments.*`, `amazonReturns.*` vs `easyShip.*` and `/amazon/live` | Overlapping order lifecycles |
| `invoices.*` vs `marketplace-invoices` | Sales invoice vs marketplace invoice record |
| `/payment-receipts` vs `/bulk-payments` vs `/invoices/:id/payment` | Same money movement |
| `/stock-movements` vs `/stock-transfers` vs `/marketplace-allocations` | Same inventory quantity moved by different documents |
| `/reports/*` vs `/dashboard` vs `/command-summary` | Three aggregation surfaces |

## 6. Consolidation recommendations and risks

| Consolidation | Benefit | Risk / dependency |
|---|---|---|
| Merge Vendor into Supplier | One party master | Purchase invoices and bulk payments reference both; needs migration |
| One purchase document model (draft → approved → received → invoiced) | One lifecycle, one number series | Largest refactor; touches GRN, stock, Tally, reports |
| One payment ledger | Single outstanding calculation | Four existing write paths must be migrated |
| One workflow queue | One source of truth for tasks | Legacy `/app/queue` and document statuses must be mapped |
| One demo mechanism | Less code, clearer data | Simulator and PoC have different UX goals; confirm which is retained |
| One marketplace dashboard | Consistent UX | Channel-specific rules must be modelled as adapters |
| One forecast engine (server as source of truth) | No drift | Frontend needs an API for live preview; current engine runs client-side |
| One permission matrix | Fixes AUTH-01 permanently | Requires agreement on the intended role model |
| One API naming convention | Simpler client | Breaking change for every consumer; needs versioning |

**Do not remove apparent duplicates without checking role reachability.** For example, `/app/queue` is legacy but treasury's redirect home is `/app/queue`, so deleting it would break that role's landing page.

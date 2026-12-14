# 03 — UI Element Inventory

## 1. Method and coverage

- Global shell and 10 high-traffic pages were read at element level.
- Element labels below are copied from the source (`label=`, table headers, button text, `title=`, `aria-label=`).
- Where a handler could not be confirmed, the row says so. No behaviour is inferred from a label.
- Runtime status is **not verified** for every row. "Wired" means the handler and API call exist in source.

Element-type totals in the audited surface (measured by search, not hand-counted):

| Element class | Count / coverage |
|---|---|
| Route pages | 69 registered route entries (65 `app.*` page files) |
| Files containing `<form>` or `onSubmit` | 30 of 71 route/component files |
| `useState` declarations in route files | ~700 across 65 files |
| Raw `fetch()` calls outside `api-client.ts` | 34 in 13 files |
| Loading states | `TableSkeleton`/`Skeleton` used in ~15 pages; many pages use only text |
| Empty states | Custom per page; no shared component |
| Error states | Mostly `toast.error`; some pages render nothing |
| Confirmation dialogs | 4 shared components (`cascade-delete-dialog`, workflow dialogs) |
| Toast notifications | Sonner, used throughout |

## 2. Global shell elements

File: `frontend/src/routes/app.tsx`, `components/app-sidebar.tsx`, `components/app-topbar.tsx`, `components/view-as-banner.tsx`.

| Element | Type | State / handler | Effect | API | Status |
|---|---|---|---|---|---|
| Sidebar (desktop) | Navigation | `collapsed`, persisted in `localStorage("whizunik-sidebar-collapsed")` | Collapse/expand; builds items from `effectiveRoles` | none | Wired |
| Collapse / Expand sidebar | Icon button | `toggleCollapsed` | Writes localStorage | none | Wired |
| Mobile menu | Sheet | `mobileOpen` | Opens sidebar sheet | none | Wired |
| Current page pill | Label + icon | derived from `pathname` | Orientation only | none | Wired |
| Alerts bell | Icon link + badge | `alertsCount` from `api.alerts.list()` every 60 s | Badge shows unread count; links `/app/alerts` | `alerts.list` | Wired |
| Theme menu | Dropdown | `theme`, `setTheme` | Light/Dark, persisted by `ThemeProvider` | none | Wired |
| User menu | Dropdown | `user` | Profile, Settings, Sign out | none | Wired |
| Sign out | Menu item | `handleSignOut` | Calls `signOut()`, navigates `/auth` | `auth.logout` | Wired |
| View-as banner | Banner | `viewAsUserId` from URL | Shows impersonated user; exit navigates `/app/reports` | `admin.getUser` | Wired (RPM only on server) |
| Sidebar badge "Action Centre" | Badge | `openTasksQ` every 60 s | Count of open workflow tasks | `workflowTasks.list` | Wired but page blocked for non-admins |
| Sidebar badge "Checker" | Badge | derived from open tasks | Substring match on owner role/stage/status | same | Fragile (four vocabularies) |
| Role-based redirect | Effect | `useEffect` on `pathname` and role flags | Redirects to role home when path not allowed | none | Wired; contradicts nav |

**Dead / misleading shell elements**

| Element | Problem |
|---|---|
| "List" nav item | Target route missing → 404 |
| "Action Centre" nav item | Non-admin roles are redirected by the wall |
| "Exceptions" nav item | Only admins allowed |
| "Marketplace Hub" group (10 items) | Only admins allowed |
| "Reports" nav item | Sales reps are redirected |
| "Tally Integration" nav item | Only admins allowed |
| "My Workspace" | Allowed and wired |
| Theme menu "System" option | `THEME_OPTIONS` has only Light/Dark, although `ThemeMenu` imports `Monitor` and `Theme` may allow system — dead import |

## 3. `/auth` — sign in / sign up

File: `frontend/src/routes/auth.tsx`.

| Element | Type | State | Handler | API | Validation | Status |
|---|---|---|---|---|---|---|
| Sign in / Create account tabs | Toggle | `mode: "signin" \| "signup"` | `setMode` | none | — | Wired |
| Company name | Text input | `companyName` | — | sent on signup | None client-side | Wired |
| Email | Email input | `email` | — | `auth.login` / `auth.signup` | Browser email type only | Wired |
| Password | Password input | `password` | — | same | No visible minimum; server requires ≥ 6 | Wired |
| Submit | Button | `loading` | submit handler | `auth.login` / `auth.signup` | Server: email format, password 6–128, field lengths | Wired |
| Forgot password | Link/text | — | — | none | — | **No reset flow found in source** |
| Error message | Inline text | local error state | — | — | — | Wired |
| Loading label | Button text | `loading` | — | — | — | Wired |

Note: signup does **not** create a session (`models/user.ts:205-217`), so the UI must send the user back to sign-in.

## 4. `/app/dashboard` — Command Centre

Two implementations behind `VITE_COMMAND_CENTRE_ENABLED`: `CommandCentrePage` (new) and `LegacyDashboard`.

| Element | Type | Page/branch | Handler | API | Status |
|---|---|---|---|---|---|
| Greeting header | Heading | both | `greeting()` by local hour | none | Wired |
| Date / "Last synced" | Text + refresh icon | legacy | `d.refetch.cash` | `commandSummary.get` | Wired |
| Settings icon | Button | legacy | **no handler** | none | **Dead** |
| "Open Action Centre" | Link | both | navigate `/app/tasks` | none | Wired link, target blocked for non-admins |
| Business Health strip | Status labels | legacy | static "Healthy" / "+18.4%" | none | **Hard-coded** |
| KPI: Available Cash | Link card | legacy | computed from `useCommandData` | command summary | Wired |
| KPI: Receivables / Payables | Link cards | legacy | computed | command summary | Wired |
| KPI: Sales MTD | Link card | legacy | computed value, **hard-coded trend** | command summary | Partly hard-coded |
| KPI: Purchases MTD | Link card | legacy | `count * 150000` | command summary | **Fabricated value** |
| KPI: Gross Profit | Link card | legacy | `sales.acceptedValue * 0.347` | command summary | **Fabricated margin** |
| KPI: Inventory Value | Link card | legacy | literal `"₹18.4L"` | none | **Fabricated** |
| KPI: Attention | Link card | legacy | `attentionCount` | command summary | Wired |
| Tab: Sales / Purchases / Gross Profit / Cash Flow | Buttons | legacy | `setActiveTab` | none | Wired; "Gross Profit" tab shows made-up margin |
| Chart range 7D/30D/3M/6M/12M/YTD | Buttons | legacy | **no handler** | none | **Dead** |
| Business performance chart | Mock bars | legacy | static heights | none | **Fabricated** |
| Sales funnel | Funnel cards | legacy | mix of real counts and hard-coded 45/34 | command summary | Partly fabricated |
| Receivables aging bar | Static bar | legacy | fixed widths | none | **Fabricated** |
| Payables aging bar | Static bar | legacy | fixed widths | none | **Fabricated** |
| Inventory table "Reorder" | Button | legacy | **no handler** | none | **Dead** |
| Operations status counts 12/7/4 | Static text | legacy | none | none | **Fabricated** |
| "72% Whs Capacity" | Static | legacy | none | none | **Fabricated** |
| Cash projection SVG | Static path | legacy | none | none | **Fabricated** |
| "Min Threshold ₹7.5L" | Static | legacy | none | none | **Fabricated** |
| Command Insights cards | Static copy + links | legacy | links only | none | Partly hard-coded |
| Priority table | Table | legacy | filtered by role flags | command summary | Wired |
| Area filter (new Command Centre) | Tabs | new | `activeArea` | summary `actions` | Wired |
| Refresh | Icon button | new | query refetch | `commandSummary.get` | Wired |

## 5. `/app/debtors` — Customers

File: `frontend/src/routes/app.debtors.tsx` (1,359 lines).

| Element | Type | State/param | Handler | API | Validation | Status |
|---|---|---|---|---|---|---|
| Search | Input | `search` | client-side filter | `debtors.list` | none | Wired |
| New customer | Button | `open` dialog | opens form | none | — | Wired |
| Customer row | Table row | — | opens detail | `debtors.get` | — | Wired |
| Edit / Delete | Icon buttons | per row | `debtors.update` / `debtors.delete` | same | Delete has confirmation | Wired |
| Table: Open exposure | Column | derived from invoices | — | `invoices.list` | — | Wired |
| Name * | Text | `f.name` | form | `debtors.create/update` | Required | Wired |
| Industry | Select/text | `f.industry` | form | same | Optional | Wired |
| Price Tier | Select | `f.priceTier` | form | same | Optional | Wired |
| Website | URL text | `f.website` | form | same | Placeholder `https://`, not validated | Wired |
| Phone | Text | `f.phone` | form | same | none | Wired |
| Country | Select | `f.country` | form | same | none | Wired |
| GSTIN | Text | `f.gstin` | form | same | Placeholder `15-digit GSTIN`; no visible regex in page | Wired |
| PAN Card No | Text | `f.pan` | form | same | Placeholder `10-character PAN`; no visible regex | Wired |
| GST certificate upload | File | doc array | `DocumentUploader` | `/upload/*` | magic bytes server-side | Wired |
| PAN card upload | File | doc array | same | `/upload/*` | same | Wired |
| Billing addresses | Repeating group | `f.addresses` | add/remove | same | Label, street, state, city, PIN | Wired |
| Shipping addresses | Repeating group | `f.addresses` | add/remove | same | same | Wired |
| State select | Searchable select | `f.state` | `state-city-select` | none | India states | Wired |
| City select | Select | `f.city` | depends on state | none | Disabled until state | Wired |
| PIN | Text | `f.pin` | — | — | Placeholder only | Wired |
| Contact name / designation / email / phone | Inputs | `f.contact*` | — | same | none | Wired |
| Salesman name / phone / email | Inputs | `f.salesman*` | — | same | none | Wired |
| Credit limit | Number | `f.creditLimit` | — | same | Blank = no limit | Wired |
| Payment terms type | Select | `f.termsType` | — | `debtors.terms` | enforced by server normaliser | Wired |
| Add / Edit term | Dialog | term form | `terms.create/update` | same | server `normalizePaymentTermsType` | Wired |
| Set default term | Action | — | `terms.setDefault` | same | — | Wired |
| Delete term | Icon | — | `terms.delete` | same | — | Wired |
| Unsaved draft banner | Banner | `useFormDraft` | Resume/Discard | none | — | Wired |
| Empty state | Text | `debtors.length === 0` | — | — | — | Wired |

## 6. `/app/sales-orders`

File: `frontend/src/routes/app.sales-orders.tsx`.

| Element | Type | State | Handler | API | Validation/notes | Status |
|---|---|---|---|---|---|---|
| Stat tiles (Open, Order book, Dispatched, Fully dispatched) | Cards | derived | — | — | — | Wired |
| New sales order | Button | dialog open | opens form | — | — | Wired |
| Search / status filter | Input + select | local | client filter | `goodsSalesOrders.list` | — | Wired |
| Table / cards | List | data | row click opens detail | same | — | Wired |
| SO number | Text | `f.soNumber` | — | `goodsSalesOrders.create` | Placeholder "System-generated" | Wired |
| Order date | Date | `f.orderDate` | — | same | — | Wired |
| Billing customer * | Searchable select | `f.customerId` | prefills contact/address/terms | `debtors.list` | Required | Wired |
| Customer Type (Price Tier) | Select | `f.priceTier` | — | same | — | Wired |
| Shipping customer | Searchable select | `f.shipCustomerId` | — | `debtors.list` | Optional | Wired |
| Contact person | Text | `f.contact` | auto-filled | — | — | Wired |
| Billing address | Textarea + saved address picker | `f.billingAddress` | — | same | — | Wired |
| Bill-to GSTIN / PAN | Inputs | `f.gstin`, `f.pan` | — | same | not validated in page | Wired |
| Delivery address | Textarea + picker | `f.shippingAddress` | — | same | — | Wired |
| Ship-to GSTIN / PAN | Inputs | `f.*` | — | same | — | Wired |
| State / City | Selects | `f.state`, `f.city` | cascading | none | — | Wired |
| Salesperson / owner | Select | `f.owner` | — | `admin.users` (?) | — | Wired |
| Payment terms | Select | `f.terms` | — | `debtors.terms` | — | Wired |
| Lines | Line table/cards | `lines` | `multi-size-line-card` | `products.list` | Stock check via `goodsSalesOrders.checkStock` | Wired |
| Notes / buyer order / refs / transport fields | Inputs | `f.*` | — | same | — | Wired |
| Save | Button | submitting | create/update | `goodsSalesOrders.create/update` | Server validation | Wired |
| Submit for review | Action | — | `goodsSalesOrders.salesReview` | same | — | Wired |
| Download PDF | Icon | — | `downloadDocument`? | `goodsSalesOrders` PDF | — | Wired |
| Cancel | Button | — | closes dialog | — | — | Wired |
| Unsaved draft banner | Banner | `useFormDraft` | resume/discard | none | — | Wired |

## 7. `/app/purchases` — Purchase invoices

File: `frontend/src/routes/app.purchases.tsx`.

| Element | Type | Handler | API | Notes |
|---|---|---|---|---|
| Supplier * | Select | — | `suppliers.list` | Required |
| Supplier invoice number * | Text | — | `purchaseInvoices.create` | Required |
| Payment terms | Select | — | same | Server normaliser |
| Payment due date | Date | — | same | — |
| Invoice date / received date | Dates | — | same | — |
| Linked purchase order * | Select | loads PO lines | `purchaseOrders.list` / `goodsPurchaseOrders.list` | Required for line snapshot |
| Line table: Unit, Ordered, GRN recv, Invoice qty, Unit price, GST %, Line total | Grid inputs | — | same | Ordered/GRN are snapshots, invoice qty/price editable |
| Linked supplier proforma | Select | deducts paid advances | `purchaseOrders.list` | Optional |
| PO / proforma number | Text | — | same | Optional manual reference |
| Totals: Subtotal, GST, Grand total | Read-only rows | — | `lib/gst` | GST-inclusive math |
| Notes | Textarea | — | same | — |
| Price-difference explanation | Textarea | — | update/approval | Recommended before approval |
| Debit note apply | Select + amount | — | `purchaseInvoices.applyCredit` | Max computed from credit |
| Approve / Reject / Cancel | Buttons | — | status update | Role-checked server-side? Only auth (see SEC-02) |
| PDF | Download | — | `purchaseInvoices.downloadPdf` | — |

## 8. `/app/invoices`

File: `frontend/src/routes/app.invoices.tsx`.

| Element | Type | Handler | API | Notes |
|---|---|---|---|---|
| Customer / invoice number / dates / PO fields | Inputs | — | `invoices.create/update` | 40+ labelled fields |
| Linked sales order / proforma | Selects | prefills | `goodsSalesOrders.list`, `purchaseOrders.list` | — |
| Line editor (Product, Qty, GST %, Disc %, Line total) | Grid | — | `products.list` | — |
| Transport (Transporter, LR ref, vehicle) | Inputs | — | same | Printed on Tally format |
| IRN / Ack No. / Ack Date / IRN source | Inputs | `recordIrn` | `invoices.recordIrn` | 64-char IRN placeholder in tasks page |
| QR status | Status | — | `invoices.recordIrn` | Signed QR fields redacted server-side |
| EWB valid until | Display | — | compliance snapshot | — |
| Tally voucher no. / Tally invoice no. | Inputs | — | `invoices.confirmTally` | — |
| UTR / ref, Amount received | Dialog inputs | — | `invoices.recordPayment` | Checker approval flow |
| Issue invoice | Button | — | `invoices.issue` | — |
| Send NOA | Button | — | `invoices.sendNoa` | Email |
| Download PDF / Tally XML | Buttons | — | `invoices.downloadPdf`, `downloadTallyXml` | — |
| Bank reconciliation | Dialog | — | `bankReconciliation.*` | UTR matching |
| Reminder history | Table | — | `reminderLogs.list` | — |
| Status pill / document strip | Display | — | — | Status vocabulary varies |

## 9. `/app/products`

| Element | Type | Section | Notes |
|---|---|---|---|
| Search / category / status filters | Input + selects | list | — |
| New product | Button | list | Opens dialog |
| Quick create | Modal | list | `product-quick-create.tsx` |
| Variant picker | Modal | list | `product-variant-picker.tsx` |
| Colour / sellable / master modals | Modals | list | `sku-*-modal.tsx` |
| Product name * / SKU / description | Inputs | Basic | SKU auto if blank |
| Category / subcategory / brand / gender / season | Selects | Basic | `skuMasters.list` |
| Colour / size | Selects | Basic | — |
| HSN code * / GST rate / unit / MOQ / order multiple | Inputs | Buying/tax | — |
| MRP / cost / selling / distributor / retailer / e-commerce | Numbers | Pricing | Multiple price tiers |
| Minimum gross margin | Number | Pricing | Catalogue default fallback |
| Barcode number / type | Inputs | Barcode | — |
| Preferred supplier / supplier product code | Select/text | Buying | `suppliers.list` |
| Product image | Upload | Basic | S3 |
| Status | Select | Basic | — |
| Export to Excel | Button | list | `xlsx` client-side |
| Delete | Icon | row | Cascade dialog present |

## 10. `/app/warehouse`

| Element | Type | Notes |
|---|---|---|
| Tabs: Open orders, Pending, Reserved, Dispatches, Inventory, Movements, Activity | Tabs | 7 operational views |
| Refresh | Button | refetches queries |
| Manual stock movement | Dialog | product, qty, direction, reason, notes |
| Pick & pack | Action per reserved order | `easyShip.completePickPack` |
| Confirm pick / Confirm parcel is packed | Buttons | two-step or combined |
| Transporter details | Dialog | carrier, tracking, notes |
| Download packing slip | Icon | `goodsDispatches.downloadPackingSlip` |
| Edit carrier / tracking | Dialog | `goodsDispatches.shippingStatus` |
| Marketplace reserve / dispatch | Actions | `goodsSalesOrders.*` |
| Amazon delivery check | Action | `goodsSalesOrders.checkAmazonDelivery` |
| Empty states | 12 distinct texts | "No open orders", "No reserved orders", … |

## 11. `/app/tasks` — Action Centre

| Element | Type | Handler | API | Notes |
|---|---|---|---|---|
| Search | Input | client filter | `workflowTasks.list` | Placeholder "Search doc no., customer, action…" |
| Tabs/filters (All, Completed…) | Tabs | filter | same | — |
| Task cards/rows | List | open linked document | `taskTarget()` | Routes may be blocked by wall |
| IRN action | Dialog | confirm IRN | `invoices.recordIrnEwb` | 64-char hex, numeric EWB |
| Tally XML download | Action | download | `invoices.downloadTallyXml` | — |
| Confirm Tally | Action | advance | `invoices.confirmTally` | — |
| Empty state | Text | — | — | "Nothing here" |
| Pagination | Controls | — | `workflowTasks.listPaged` | Backend path differs (see API audit) |

## 12. `/app/tally-connector`

| Element | Type | Notes |
|---|---|---|
| Environment / company configuration | Form | saved via `tally.saveConfig`, `tally.getConfig` |
| Export scope selectors | Tabs/checks | masters, transactions, marketplace |
| Export | Button | `tally.export` |
| Batches table | Table | `tally.batches` |
| Download XML / errors / manifest | Buttons | `tally.downloadBatch`, `downloadErrors`, `downloadManifest` |
| Retry / confirm import | Actions | `tally.retryBatch`, `confirmImport` |
| Reverse import | Textarea + parse/commit | `reverseImportParse`, `reverseImportCommit` |
| Fetch e-Way Bill | Action | `reverseImportFetchEwayBill` |
| KPI cards: Awaiting Export, Failed Exports, Total Records, … | Cards | `tally.overview` |
| Empty/error states | Multiple | 12 distinct texts |

## 13. `/app/checker`

| Element | Type | Notes |
|---|---|---|
| Section tabs: Invoices, Purchase Orders, Sales Orders (+ notes) | Tabs | `label="Checker sections"` |
| Ageing filters: Overdue, Due Today, This Week | Buttons | — |
| Ageing panels: 4–7 days, >7 days | Panels | — |
| Approve / Reject | Buttons per document | 15 forms; typed notes |
| Pagination (Previous/Next) | Buttons | — |
| Lifecycle status | Display | — |
| Recent decisions | Table | — |
| Empty state | Panel | "You're all caught up" |

## 14. State handling observations

| Category | Observation | Evidence |
|---|---|---|
| Loading | Inconsistent: skeletons on some pages, bare text on others, no shared contract | `components/skeletons.tsx` used in ~15 of 66 pages |
| Empty | Custom per page; warehouse alone has 12 variants | `app.warehouse.tsx` |
| Error | Mostly `toast.error`; some pages swallow errors in `catch {}` | widespread |
| Disabled | Buttons rely on `disabled` props inconsistently; double-submit protection varies | forms |
| Validation | Browser-native plus per-page checks; Zod used on one backend route only | `bulk-payments.ts` |
| Accessibility | Many icon-only buttons rely on `title`; some have `aria-label`; table headers are semantic; colour-only status pills | `app-sidebar.tsx`, `app.warehouse.tsx` |
| Focus | Radix handles dialog focus; no skip-link | shell |
| Responsive | Mobile sidebar exists; many wide tables have no horizontal scroll wrapper | route pages |

## 15. Provably dead UI (static evidence)

| Element | Page | Evidence |
|---|---|---|
| "List" nav | all | no route/tree entry |
| Settings cog on legacy dashboard | `/app/dashboard` | button with no `onClick` |
| Chart range buttons | `/app/dashboard` | spans, no handler |
| "Reorder" in inventory table | `/app/dashboard` | button with no handler |
| "Filter" button above priorities | `/app/dashboard` | button with no handler |
| "Action Centre" for non-admins | shell | wall redirects |
| Marketplace group for non-admins | shell | wall redirects |
| Tally for non-admins | shell | wall redirects |
| Reports for sales reps | shell | wall redirects |
| Invoice/note preview for non-admins | document flow | wall redirects |

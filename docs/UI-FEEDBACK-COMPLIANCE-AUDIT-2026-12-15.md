# UI Feedback and Improvement Recommendations — Current Platform Audit

**Date:** 15 December 2026  
**Source feedback:** `UI Feedback and Improvement Recommendations .pdf` (5 pages, 10 review areas, release-blocker list)  
**Scope:** Current frontend source and every reachable frontend page, checked against the current API and current data.  
**Status:** Investigation only. No application source code was changed. No implementation has started.

---

## 1. Executive verdict

**The current platform does not yet meet the PDF release criteria.** Several PDF release blockers are confirmed in the running interface:

1. **Invalid values:** `/app/reminders` renders `Invalid Date`, `NaN days ago`, and `UNDEFINEDD LEFT` in all **449** reminder rows.
2. **Unprotected live actions:** the Amazon Simulator live workflow has financial and stock actions, but no confirmation step, no pre-action tenant/record/amount summary, and no backend role guard. The live warning is a green “LIVE PRODUCTION DATA” badge.
3. **Unclear failure states:** in a simulated API-500 test on 20 major pages, only the Command Centre showed a clear unavailable message with Retry. Most other pages showed empty tables, zero counts, or loading text instead.
4. **Broken routes:** `/app/naughty-list` is linked in navigation but returns Not Found. `/app/finance-dispatches` has no exported route and returns Not Found. `/app` renders an empty content area.
5. **Layout failures:** 5 pages overflow on mobile, 6 pages overflow on tablet, and the invoice-template preview table is clipped on desktop, tablet, and mobile.

The Command Centre, navigation active state, parent expansion, browser back/forward, mobile drawer sizing, and the main Amazon Simulator dialog passed the checks listed in this report. Those passes do not remove the blockers above.

---

## 2. Scope and method

### What was checked

- **84 URLs** at three viewport sizes: **1440×900 desktop, 768×1024 tablet, 390×844 mobile** = **252 page loads**.
- All **69 registered route declarations** were covered, including all primary routes, report pages, document previews, and public pages.
- Dynamic pages were opened with real existing IDs: one invoice, one credit/debit note, one dispatch, and all 12 reports. One unknown report slug was also checked.
- Missing/linked routes were checked directly: `/app/naughty-list`, `/app/finance-dispatches`, `/app`, and a random 404 URL.
- Public pages were checked without a signed-in session: `/`, `/auth`, `/approve/invalid-token`, `/noa/invalid-token`.
- **20 major pages** were re-tested with all GET API calls returning HTTP 500 to inspect server-error behaviour.
- All browser checks blocked every non-GET request. No create, update, delete, send, sync, refund, settlement, reset, or import action was executed.
- The local API launcher omitted the normal startup admin seed, schedulers, reminder jobs, Amazon sync, and forecast recompute.

### Test account and data

- Signed in as the current **factor_admin / super_admin / checker** account.
- Current live data was loaded through the local API on port 4040 and the local frontend on port 5173.
- Other roles were not signed in. Role-specific navigation findings below come from source inspection of the sidebar builder and route wall.

### Limitations

- The hosted production URL was not opened; the current code and current data were checked locally in read-only mode.
- Live financial/destructive actions were not executed. Audit-log completeness and end-to-end duplicate prevention during real actions therefore remain unverified.
- Contrast ratios, full keyboard traversal through every form/modal/table, and every validation-error state were not measured exhaustively.
- Only one modal was measured at all three viewport sizes (Amazon Simulator “Create / Import Live Order”).

---

## 3. Findings by PDF priority

### P1 — Must fix before release

#### UI-01 — Reminders show invalid date and relative time values

**PDF item:** 1 — Correct invalid display values; 4 — Release blockers: invalid dates, raw NaN/undefined.  
**Severity:** P1 release blocker.  
**Where:** `/app/reminders`.

**Confirmed in the live page:**

- All **449 of 449** reminder table rows contain `Invalid Date`.
- All **449** rows contain `NaN days ago`.
- All **449** rows contain `UNDEFINEDD LEFT` (the table applies uppercase styling).
- The page is **29,246 px** tall and has no pagination.
- Table text is produced by the local `fmtDate`, `fmtDateTime`, and `daysAgo` helpers in `frontend/src/routes/app.reminders.tsx`. They do not validate the input.

**Root cause found:**

- `/api/reminder-logs` returns snake_case keys: `sent_at`, `days_until_due`, `is_overdue`, `invoice_number`, `counterparty_name`, `invoice_id`.
- The page declares and reads camelCase fields: `sentAt`, `daysUntilDue`, `isOverdue`, `invoiceNumber`, `counterpartyName`, `invoiceId`.
- The shared formatter in `frontend/src/components/ledger-ui.tsx` has the same weakness: `fmtDate` only checks for a falsy value, so an invalid date string becomes `Invalid Date`.

**Expected from PDF:** valid date and relative time, or a controlled fallback such as “Date unavailable”; never raw NaN, undefined, null, or Invalid Date.

**Related:** The manual “Send Reminder” dialog in the same file renders amounts with a literal `$` rather than the platform’s rupee formatter.

---

#### UI-02 — Live production actions lack required safeguards

**PDF item:** 2 — Protect live production actions; 4 — Release blockers: unprotected live-data actions.  
**Severity:** P1 release blocker.  
**Where:** `/app/amazon-simulator`; `/api/amazon/live/*`; `backend/src/routes/amazon-live-workflow.ts`.

**Confirmed in the page and source:**

- The default mode is **Live Data Workflow**. It loads real tenant data: **931 orders**, **500 stock movements**, **59 inventory rows**, **40 returns**, and 10 tables in total.
- The production indicator is a **green** badge reading `⚡ LIVE PRODUCTION DATA`. It looks like a positive status, not a warning.
- Actions include **Create / Import Live Order**, **Create Return**, **Create Damaged Return**, **Record Refund**, **Process Settlement**, **Retry Failed Event**, **Confirm Dispatch**, **Mark Delivered**, etc.
- These actions run directly from `onClick`. Only the demo baseline reset uses a confirmation dialog. The live actions do not show a confirmation dialog and do not present the exact tenant, record, amount, and action before execution.
- “Live Records Protected” only disables demo-baseline reset in live mode. It does not protect the other live actions.
- Every `/api/amazon/live/*` route uses `authMiddleware` only. There is no `requireRole` or admin-only guard on the live mutation routes.
- The UI route wall prevents non-admin roles from opening the simulator page, but that is a UI redirect, not an API permission boundary.
- The live heading says **“Main inventory (demo tenant ledger)”** even in live mode. This wording conflicts with the live-production claim.

**What is already present (must not be misreported as missing):**

- The service writes audit entries through `AuditLog.writeAuditLog` with actor id, email, action, target, channel, and live detail.
- Server-side guards refuse duplicate order imports, duplicate returns, duplicate credit notes, duplicate refunds, and duplicate settlements with HTTP 409.
- The UI disables all action buttons while one request is busy, which reduces double-click submissions.

**Still missing or unverified:**

- Confirmation before each live financial/stock/destructive action, with tenant, record, amount, and action shown.
- Backend role restriction for those routes.
- A visible confirmation/audit summary in the UI.
- End-to-end proof that every live action writes a complete audit record with request and result. This was not executed in the audit.
- Prominent warning treatment for live mode.

**Related production-mail risk:** `/app/reminders` has “Run All Reminders” and per-invoice “Send Reminder” actions that send real email and have no confirmation step.

---

#### UI-03 — Error, empty, zero, and unavailable states are not clearly separated

**PDF item:** 3 — Make errors and unavailable states clear; 10 — Validate all UI states; 4 — Release blockers: misleading dashboard counts, unhandled error states.  
**Severity:** P1 release blocker.

**Confirmed by simulated server failure:** All API GETs except `/api/auth/me` returned HTTP 500. Only **1 of 20** major pages showed a clear failure message with a Retry action.

| Result | Pages observed |
|---|---|
| **Pass** | `/app/dashboard`: shows “Command Centre data is unavailable”, the error message, and **Retry**. |
| Empty table / page shell with no error or retry | `/app/invoices`, `/app/products`, `/app/accounting`, `/app/tally-connector` |
| Misleading zero counts/totals | `/app/purchases`, `/app/sales-orders`, `/app/warehouse`, `/app/reporting/inventory`, `/app/tasks`, `/app/checker`, `/app/cash-flow` |
| Loading/empty shell only | `/app/warehouse-workbench`, `/app/finance-workbench`, `/app/procurement-workbench`, `/app/sales-workbench`, `/app/amazon-simulator` |
| No explicit failure explanation | `/app/alerts`, `/app/reminders`, `/app/amazon-dashboard`, `/app/marketplace`, `/app/amazon-simulator` |

Specific issues:

- `/app/tasks` showed **0 open actions** plus loading text when the API failed.
- `/app/purchases` showed **₹0** total purchases and **₹0** open payables with no error.
- `/app/sales-orders` showed **0 OPEN ORDERS** and **₹0** order-book value with no error.
- `/app/reminders` changed its settings copy to **“Reminder emails are on”** when the settings request failed, because the local state defaults to `enabled = true` before data arrives.
- `/app/marketplace` — labelled “Multi-Channel PoC” — still showed **33 orders / ₹66,000** and **“Stock Sync State: Simulated OK”** while every API call was failing.
- Public invalid-token pages stay on **“Loading…”** during React Query retries: about 9–10 seconds for `/approve/invalid-token`; then they show the invalid-link message. This is better than a permanent failure, but the delay looks like a stuck page.
- The shared `fmtMoney` helper converts missing values to **0** because it uses `Number(n ?? 0)`. A missing financial value can therefore look like a legitimate zero.
- Static scan found **45 of 56 data-driven route files** do not reference `isError`; many still handle error text through local mutation messages or partial checks, so this is a coverage indicator, not a count of identical bugs.

**Expected from PDF:** distinct zero, empty, loading, unavailable, and failed states; a retry action; a reason for unavailability; no silent zeros.

---

#### UI-04 — Broken routes and navigation contracts

**PDF item:** 6 — Improve navigation clarity; 4 — Release blockers: broken navigation.  
**Severity:** P1 release blocker.

**Confirmed in the running page:**

- `/app/naughty-list` renders **“Not Found”** inside the app shell. The sidebar adds **Naughty List** for `sales_rep`, and the allowed-route list includes it.
- `/app/finance-dispatches` renders **“Not Found”**. The file `frontend/src/routes/app.finance-dispatches.tsx` exists but exports no Route; Vite logs a warning and excludes it from the route tree.
- `/app` renders the app shell with a **blank content area**. No `/app` index route exists.

**Source-confirmed sidebar vs route-wall mismatches:**

- `sales_rep` sees Action Centre, Marketplace Hub, and Reports in the sidebar, but those paths are not in the salesperson allowed list and redirect to `/app/crm`.
- `checker` and `treasury` see Tally Integration and Marketplace Hub; those paths are not in their allowed route lists. Action Centre is also shown but not allowed for these roles.
- `admin` sees **Tally Integration twice** when the System group is expanded (top-level and inside System).

---

### P2 — Usability improvements

#### UI-05 — Wide tables need better handling

**PDF item:** 4 — Improve wide tables.  
**Severity:** P2.

**Confirmed:**

- `/app/template` preview table is fixed at about **640 px** and clipped at every size:
  - Desktop: right edge **1646** against a **1440** viewport.
  - Tablet: right edge **1007** against **768**.
  - Mobile: right edge **722** against **390**.
- `/app/amazon-simulator` renders **10 tables**, including **931 order rows**, **500 stock-movement rows**, **59 inventory rows**, and **40 return rows**, with no pagination.
- Long product descriptions in the simulator wrap to many lines, making rows tall and hard to scan.
- No table column resizing, row expansion, or general “View details” treatment was found in the shared table patterns. Only `/app/queue` uses a sticky right action column.
- Most other tables have horizontal scroll wrappers. Desktop document overflow was not found outside the clipped template table.

**Expected from PDF:** sensible maximum widths, controlled wrapping, expandable rows or tooltips, key columns kept visible, and working horizontal scroll without layout damage.

---

#### UI-06 — Excessive scrolling on data-heavy pages

**PDF item:** 5 — Reduce excessive scrolling.  
**Severity:** P2.

**Confirmed measurements:**

| Page | Desktop page height | Main cause |
|---|---:|---|
| `/app/amazon-simulator` | **278,178 px** | 10 unpaginated tables, 931 orders and 500 stock movements |
| `/app/reminders` | **29,246 px** | 449 reminder rows, no pagination |
| `/app/alerts` | **19,029 px** | Long single-page alert list |
| `/app/inventory` | 4,134 px | 59-row product table |
| `/app/queue` | 4,060 px | Four tables on one page |
| `/app/reporting/inventory` | 3,206 px | 58-row report table |

Mobile simulator height was **294,062 px**. Report detail pages are more compact because they use 25-row server pagination, but the pages above have no section shortcuts, anchored navigation, collapsible groups, or pagination for the large lists.

---

#### UI-07 — Navigation clarity: passes and gaps

**PDF item:** 6 — Improve navigation clarity.  
**Severity:** P2 for the remaining gaps.

**Passed in the running app:**

- Active page is marked with `aria-current="page"` and visual highlight in both the top bar and sidebar.
- Selecting a child keeps its parent group expanded: on `/app/amazon-dashboard`, **Amazon Dashboard** was active and **Marketplace Hub** was expanded.
- Browser **Back** and **Forward** restored the expected page and heading after navigating Command Centre → Action Centre.
- The mobile drawer fits the 390 px viewport: drawer width **280 px**, no horizontal overflow from the drawer.
- A sampled keyboard Tab showed a visible focus ring on a sidebar link.

**Gaps:**

- No breadcrumb trail. The top bar only shows a single page pill.
- No navigation search.
- Duplicate Tally Integration link for admin.
- Sidebar links shown to roles that the route wall redirects away from (see UI-04).
- The mobile menu button has no accessible name (see UI-09).

---

### P3 — Accessibility and responsive behaviour

#### UI-08 — Responsive layout failures

**PDF item:** 7 — Verify responsive layouts; 4 — Release blockers: layout failures on supported screen sizes.  
**Severity:** P3, with release-blocking layout failures.

Every URL was rendered at desktop, tablet, and mobile. Root horizontal overflow was found on:

| Viewport | Page | Overflow width | First visible cause |
|---|---|---:|---|
| Mobile 390 | `/app/amazon-simulator` | 517 px | Inventory ledger section extends past viewport |
| Mobile 390 | `/app/dashboard` | 662 px | Operational summary / Sales pipeline block has a fixed ~596 px inner width |
| Mobile 390 | `/app/template` | 764 px | Company form + 640 px preview table width |
| Mobile 390 | `/app/workspace` | 397 px | “Leave” tab row pushes slightly past the viewport |
| Mobile 390 | `/app/reporting/balance-sheet` | 471 px | Statement card inner content has a minimum width |
| Tablet 768 | `/app/amazon-exceptions` | 770 px | Status filter row extends 2 px past viewport |
| Tablet 768 | `/app/amazon-simulator` | 794 px | Inventory ledger section |
| Tablet 768 | `/app/cash-flow` | 778 px | Quick Add control row |
| Tablet 768 | `/app/dashboard` | 955 px | Operational summary / Sales pipeline block |
| Tablet 768 | `/app/flipkart-dashboard` | 898 px | Refresh / Sync action row |
| Tablet 768 | `/app/template` | 1049 px | Two-column form/preview layout and preview table |

Other responsive checks:

- **Pass:** the Amazon Simulator “Create / Import Live Order” dialog fits at all sizes: 348×760 inside 390×844 mobile; 726×566 inside 768×1024 tablet; 672×526 inside 1440×900 desktop. It scrolls vertically.
- **Pass:** mobile navigation collapses into a drawer and the drawer closes on navigation.
- **Not verified:** all other modals, dropdowns, popovers, and overlays across the platform; only this one modal was measured.

---

#### UI-09 — Accessibility gaps

**PDF item:** 8 — Improve accessibility.  
**Severity:** P3.

**Confirmed:**

- The mobile hamburger button in `app.tsx` has **no aria-label/title/text**. It appears on every authenticated mobile page: **79 of 79** authenticated URLs had at least this unlabeled control.
- At desktop, **35 pages** contained **109 visible controls with no accessible name** in the automated check. Examples:
  - `/app/amazon-order-import`: **15** inputs have placeholders but no labels and no accessible names.
  - `/app/grn`: search, two date fields, and icon buttons.
  - `/app/invoices`, `/app/purchases`, `/app/sales-orders`, `/app/proformas`, `/app/purchase-orders`, `/app/notes`, `/app/dispatches`, `/app/expenses`, `/app/advances`: search/date/icon clear controls.
  - Report pages: icon-only back link and search/date inputs.
  - `/app/amazon-simulator`: two search/filter inputs.
  - `/app/finance-sales-orders` wrappers repeat the same unlabeled search/date controls.
- Across the whole frontend source, `aria-invalid` appears **once** and `aria-describedby` appears **once**. Field-level validation errors are therefore not systematically associated with their inputs.
- The sampled sidebar link showed a visible focus ring (box-shadow) when tabbed to.
- Status badges generally combine colour with text, so a blanket “colour-only status” failure was not confirmed.

**Not measured:** full contrast audit, full keyboard traversal of menus/tables/forms/modals, screen-reader labels on dynamically opened dialogs, and focus trap behaviour inside dialogs.

---

### P4 — Consistency and data presentation

#### UI-10 — Formatting is not standardised

**PDF item:** 9 — Standardise formatting.  
**Severity:** P4, with a P1 consequence in UI-01.

**Confirmed inconsistencies:**

- **Currency symbols:** shared `fmtMoney` uses INR; reminders modal uses a literal `$`; workspace summary cards use `$`; alerts use `$`. The same platform therefore shows `₹` and `$` for rupee amounts.
- **Decimal precision:** `fmtMoney` uses 0 decimal places; `fmtAccounting`, balance-sheet, and some marketplace views use 2 decimals; finance workbench uses default 2-decimal currency formatting.
- **Dates:** `fmtDate` uses `en-US` short format (“Dec 15, 2026”); admin, workspace, tally, template, and credit/debit notes use default browser `toLocaleDateString()`; other pages use `en-IN` or fixed formats. No time zone is specified in the shared formatter.
- **Missing values:** `fmtMoney(null)` returns `₹0`; `fmtDate` returns `—` for empty strings but `Invalid Date` for malformed strings. There is no central “Date unavailable”/“Not available” policy.
- **Empty states and status labels:** pages define their own wording and colours; there is no single status-label dictionary used by registers, dashboards, reports, alerts, and exports.
- **Cross-module consistency:** the same record was not compared across every dashboard, detail page, report, alert, and export. No automated consistency check exists.

---

#### UI-11 — UI-state validation is incomplete

**PDF item:** 10 — Validate all UI states; Developer acceptance criteria; 4 — Release blockers.  
**Severity:** P4, with P1 consequences in UI-01 to UI-03.

| State | Current evidence |
|---|---|
| Loading | Loading indicators/skeletons exist on most data pages; invalid-token public pages show a long loading delay before the invalid message. |
| Successful data | All pages loaded normal data in the admin pass. |
| Empty data | Many pages have local empty messages, but wording and treatment vary. |
| Zero values | Zero and missing are not distinguished: missing money can render `₹0`; failure tests produced zeros with no unavailable label. |
| Validation error | Not systematically associated with fields (`aria-invalid` 1, `aria-describedby` 1 in source); not exercised on every form. |
| Server error | Failed on 19 of 20 major pages tested (only Command Centre passed). |
| Permission denied | `/app/reports` and `/app/requests` show clear access-only messages for the admin account; other role-denied cases were not exercised in the browser. |
| Retry in progress | Command Centre has Retry; most other pages have none. |
| Completed action | Not exercised because no mutation was run. |
| Duplicate submission prevention | Simulator has server-side duplicate guards and busy-button disabling; other forms were not tested. |

**Developer acceptance criteria:** not met. There are no completed UI fixes, screenshots/recordings attached to fixes, or UI test cases marked Pass yet. This audit is the pre-implementation baseline.

---

## 4. Release-blocker check against the PDF

| PDF release blocker | Current status | Evidence |
|---|---|---|
| Invalid dates or raw NaN/undefined text | **FAIL** | All 449 reminder rows show Invalid Date / NaN days ago / UNDEFINEDD LEFT. |
| Incorrect financial or inventory values | **Not proven** | No live value mismatch was proven in this pass; formatting and missing-value masking create risk. |
| Misleading dashboard counts | **FAIL** | API-500 tests show zero counts and demo figures instead of unavailable states on multiple dashboards/registers. |
| Unprotected live-data actions | **FAIL** | No confirmation or pre-action detail on Simulator live actions; no backend role guard on `/api/amazon/live/*`. |
| Broken navigation or inaccessible controls | **FAIL** | `/app/naughty-list` and `/app/finance-dispatches` Not Found; sidebar/route-wall mismatches; unlabeled mobile menu and many controls. |
| Unhandled error states | **FAIL** | 19 of 20 major pages tested did not show an error/retry state on API 500. |
| Duplicate orders, refunds, payments, stock movements | **Partly mitigated** | Simulator service guards duplicate orders/returns/refunds/settlements; other workflows were not tested. |
| Layout failures on supported screen sizes | **FAIL** | Mobile, tablet, and template clipping overflow findings above. |

---

## 5. Recommended implementation order (after approval)

1. **Fix invalid display values first:** align the Reminders API fields and replace unsafe date/relative-time formatting with safe formatters and explicit fallbacks.
2. **Protect live actions:** add a confirmation dialog showing tenant, record, amount, and action; add backend role guards; make the live warning prominent; surface audit confirmation. Add confirmation to reminder bulk-send actions.
3. **Make failure states explicit:** add shared error/empty/unavailable/retry components and apply them to the pages that showed zeros or blank shells.
4. **Repair navigation:** remove or implement `/app/naughty-list` and `/app/finance-dispatches`; add `/app` handling; make one permission table drive both sidebar and route wall; remove duplicate Tally entry.
5. **Fix responsive/table defects:** template preview, Command Centre operational summary, simulator layout and pagination, workspace tab row, balance-sheet card, cash-flow Quick Add, Flipkart action row, Amazon Exceptions filter row.
6. **Accessibility pass:** label the mobile menu and all form/icon controls, associate validation errors with fields, then run contrast and keyboard checks.
7. **Standardise format helpers and status/empty wording.**
8. **Run the full state matrix** (all roles, loading, empty, zero, validation, server error, permission denied, retry, completed, duplicate) and attach screenshots/recordings plus Pass/Fail test records before release.

---

## 6. What remains unverified

- All non-admin role experiences in the browser.
- Real destructive/financial live actions and their end-to-end audit records.
- Full keyboard navigation and focus trapping in forms, tables, and modals.
- Colour-contrast measurements.
- All validation-error and permission-denied states on every page.
- Cross-module consistency of the same record across dashboards, detail pages, reports, alerts, and exports.
- The hosted production deployment; this audit used the current code and current data through a local read-only run.

---

## Appendix — Page-by-page verification register (84 URLs)

Notes:

- “Rendered” means the page produced its expected content and no browser-level defect was detected for that page at that viewport.
- Every authenticated mobile page carries the global unlabeled hamburger button; it is not repeated in each row. “M n extra unlabeled” notes additional unlabeled controls beyond the hamburger.
- D/T/M counts mean desktop/tablet/mobile unlabeled controls found by the automated visible-control check.
- Expected signed-out `/api/auth/me` 401s and invalid-token 404s are noted separately and are not counted as page defects.

| # | URL tested | Desktop 1440 | Tablet 768 | Mobile 390 | Evidence / page notes |
|---|---|---|---|---|---|
| 1 | `/` | Rendered | Rendered | Rendered | Public landing page. Signed-out `/auth/me` 401 is expected. |
| 2 | `/auth` | Rendered | Rendered | Rendered | Sign-in page. Signed-out `/auth/me` 401 is expected. |
| 3 | `/approve/invalid-token` | Invalid link | Invalid link | Invalid link | Invalid token: stays on Loading… for about 9–10 s (retries), then shows the invalid/used link message. |
| 4 | `/noa/invalid-token` | Invalid link | Invalid link | Invalid link | Invalid token: shows Loading… during retry, then the invalid/expired link message. |
| 5 | `/this-page-does-not-exist` | Rendered | Rendered | Rendered | 404 page with a return link; renders correctly. |
| 6 | `/app/finance-sales-orders` | Rendered | Rendered | Rendered | Re-export wrapper; rendered; same 3 unlabeled controls as Sales orders. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 7 | `/app/finance-workbench` | Rendered | Rendered | Rendered | Rendered; API 500 test: skeleton/heading only, no error/retry. |
| 8 | `/app/flipkart-dashboard` | Rendered | Rendered — overflow x1.17 | Rendered | Tablet overflow (898 px) at Refresh/Sync. Search input unlabeled. (D 1 unlabeled, T 1 unlabeled, M 1 extra unlabeled) |
| 9 | `/app/forecast` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. No explicit error handling found in source. |
| 10 | `/app/grn` | Rendered | Rendered | Rendered | Rendered; 6 unlabeled controls (search, dates, icon buttons). No explicit error state in source. (D 6 unlabeled, T 6 unlabeled, M 6 extra unlabeled) |
| 11 | `/app/inventory` | Rendered | Rendered | Rendered | 59-row table. 10 product-image URL requests returned 403 (broken thumbnails). API 500 test not needed. |
| 12 | `/app/invoices` | Rendered | Rendered | Rendered | Rendered; 3 unlabeled controls. API 500 test: empty table, no error/retry. Source has no Retry path. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 13 | `/app/marketplace` | Rendered | Rendered | Rendered | API 500 test still shows PoC data 33 orders / ₹66,000 and 'Stock Sync State: Simulated OK' (labelled Multi-Channel PoC). |
| 14 | `/app/myntra-dashboard` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. |
| 15 | `/app/notes` | Rendered | Rendered | Rendered | Rendered; 5 unlabeled controls. No explicit error state in source. (D 5 unlabeled, T 5 unlabeled, M 5 extra unlabeled) |
| 16 | `/app/procurement-workbench` | Rendered | Rendered | Rendered | Rendered; API 500 test: skeleton/heading only, no error/retry. |
| 17 | `/app/products` | Rendered | Rendered | Rendered | Rendered; API 500 test shows zero counts, no error/retry. 25-row table. |
| 18 | `/app/profile` | Rendered | Rendered | Rendered | Rendered account card; no browser-level defect in this pass. |
| 19 | `/app/proformas` | Rendered | Rendered | Rendered | Rendered; 3 unlabeled controls. No explicit error state in source. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 20 | `/app/purchase-orders` | Rendered | Rendered | Rendered | Rendered; 3 unlabeled controls. No explicit error state in source. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 21 | `/app/purchases` | Rendered | Rendered | Rendered | Rendered; 3 unlabeled controls. API 500 test shows ₹0 totals/empty table, no error/retry. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 22 | `/app/queue` | Rendered | Rendered | Rendered | Rendered; four tables (26/2/8/13 rows); only table with sticky right action column. |
| 23 | `/app/reminders` | Rendered — invalid values | Rendered — invalid values | Rendered — invalid values | P1 invalid values: all 449 rows show Invalid Date, NaN days ago, UNDEFINEDD LEFT. 449-row table, no pagination, 29,246 px. Search input unlabeled. API 500 test flips settings copy to 'emails are on' (default state). Run All / Send Reminder have no confirmation. (D 1 unlabeled, T 1 unlabeled, M 1 extra unlabeled) |
| 24 | `/app/reporting` | Rendered | Rendered | Rendered | Rendered; 12 report cards. No browser-level defect in this pass. |
| 25 | `/app/reporting/` | Rendered | Rendered | Rendered | Same index route as /app/reporting; rendered. |
| 26 | `/app/reports` | Access msg | Access msg | Access msg | Admin direct URL shows 'Reporting console access only.' Not linked for admin; sidebar 'My Reports' is reporting-manager only. |
| 27 | `/app/requests` | Access msg | Access msg | Access msg | Admin direct URL shows 'Reporting manager access only.' Not linked for admin. |
| 28 | `/app/sales-orders` | Rendered | Rendered | Rendered | Rendered; 3 unlabeled controls. API 500 test shows 0 OPEN ORDERS / ₹0, no error/retry. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 29 | `/app/sales-workbench` | Rendered | Rendered | Rendered | Rendered; API 500 test: skeleton/heading only, no error/retry. |
| 30 | `/app/sample-distribution` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. |
| 31 | `/app/settings` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. |
| 32 | `/app/shopify-dashboard` | Rendered | Rendered | Rendered | Rendered channel dashboard shell; no browser-level defect in this pass. |
| 33 | `/app/stock-allocation` | Rendered | Rendered | Rendered | Rendered; 3 unlabeled icon buttons. No explicit error state in source. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 34 | `/app/suppliers` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. |
| 35 | `/app/tally-connector` | Rendered | Rendered | Rendered | Rendered; 3 tables. API 500 test shows only shell tabs, no error/retry. |
| 36 | `/app/tasks` | Rendered | Rendered | Rendered | Rendered; search input unlabeled. API 500 test shows 0 open actions and loading text, no error/retry. (D 1 unlabeled, T 1 unlabeled, M 1 extra unlabeled) |
| 37 | `/app/template` | Rendered — clipped table | Rendered — overflow x1.37, clipped table | Rendered — overflow x1.96, clipped table | P2 broken table: 640 px invoice preview table is clipped (right edge 1646 on 1440 desktop; 1007 on 768 tablet; 722 on 390 mobile). Tablet + mobile overflow. Form itself has labels. |
| 38 | `/app/vendors` | Rendered | Rendered | Rendered | Orphaned duplicate titled 'Suppliers'; same page as Suppliers, not in sidebar. |
| 39 | `/app/warehouse-workbench` | Rendered | Rendered | Rendered | Rendered; API 500 test: skeleton/heading only, no error/retry. |
| 40 | `/app/warehouse` | Rendered | Rendered | Rendered | Rendered; search input unlabeled. API 500 test shows zero pipeline counts, no error/retry. (D 1 unlabeled, T 1 unlabeled, M 1 extra unlabeled) |
| 41 | `/app/workspace` | Rendered | Rendered | Rendered — overflow x1.02 | Mobile overflow (397 vs 390 px) at Leave tab. Source uses `$` for INR totals in workspace cards. API 500 test no explicit error. |
| 42 | `/app/reporting/balance-sheet` | Rendered | Rendered | Rendered — overflow x1.21 | Mobile overflow (471 vs 390 px) in statement card. No h1; report header rendered. (D 1 unlabeled, T 1 unlabeled, M 1 extra unlabeled) |
| 43 | `/app/reporting/profit-loss` | Rendered | Rendered | Rendered | Rendered; 3 unlabeled controls (icon link, two dates). (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 44 | `/app/reporting/portfolio` | Rendered | Rendered | Rendered | Rendered; icon back-link has no accessible name. (D 1 unlabeled, T 1 unlabeled, M 1 extra unlabeled) |
| 45 | `/app/reporting/sales-invoices` | Rendered | Rendered | Rendered | Rendered; 4 unlabeled controls (icon link, search, dates). (D 4 unlabeled, T 4 unlabeled, M 4 extra unlabeled) |
| 46 | `/app/reporting/purchase-invoices` | Rendered | Rendered | Rendered | Rendered; 4 unlabeled controls (icon link, search, dates). (D 4 unlabeled, T 4 unlabeled, M 4 extra unlabeled) |
| 47 | `/app/reporting/proformas` | Rendered | Rendered | Rendered | Rendered; 4 unlabeled controls (icon link, search, dates). (D 4 unlabeled, T 4 unlabeled, M 4 extra unlabeled) |
| 48 | `/app/reporting/aging` | Rendered | Rendered | Rendered | Rendered; 4 unlabeled controls (icon link, search, dates). (D 4 unlabeled, T 4 unlabeled, M 4 extra unlabeled) |
| 49 | `/app/reporting/debtors` | Rendered | Rendered | Rendered | Rendered; 2 unlabeled controls (icon link, search). (D 2 unlabeled, T 2 unlabeled, M 2 extra unlabeled) |
| 50 | `/app/reporting/suppliers` | Rendered | Rendered | Rendered | Rendered; 2 unlabeled controls (icon link, search). (D 2 unlabeled, T 2 unlabeled, M 2 extra unlabeled) |
| 51 | `/app/reporting/advances` | Rendered | Rendered | Rendered | Rendered; 4 unlabeled controls (icon link, search, dates). (D 4 unlabeled, T 4 unlabeled, M 4 extra unlabeled) |
| 52 | `/app/reporting/expenses` | Rendered | Rendered | Rendered | Rendered; 4 unlabeled controls (icon link, search, dates). Empty result has table absent. (D 4 unlabeled, T 4 unlabeled, M 4 extra unlabeled) |
| 53 | `/app/reporting/inventory` | Rendered | Rendered | Rendered | 58-row table; 2 unlabeled controls (icon link, search). API 500 test shows 0 rows, no error/retry. (D 2 unlabeled, T 2 unlabeled, M 2 extra unlabeled) |
| 54 | `/app/challan/c3a5e3fe-71b7-4339-80b3-01e78e791f7b` | Rendered | Rendered | Rendered | Valid dispatch id: challan rendered (one-row item table); no h1; no browser-level defect. |
| 55 | `/app/invoice-preview/08943d45-dadc-4e41-93fd-a1f5234d591b` | Rendered | Rendered | Rendered | Valid invoice id: PDF preview iframe + toolbar rendered; no h1; no browser-level defect. |
| 56 | `/app/note-preview/0e7b9893-323c-40d5-b688-2f6296cbb8fc` | Rendered | Rendered | Rendered | Valid note id: note preview rendered; no h1; no browser-level defect. |
| 57 | `/app/naughty-list` | Not Found | Not Found | Not Found | Not Found. Linked in sidebar for sales_rep and in allowed-route list; no route file exists. |
| 58 | `/app/finance-dispatches` | Not Found | Not Found | Not Found | Not Found. File exists but exports no Route; Vite logs a route warning. Not linked in sidebar. |
| 59 | `/app/reporting/not-a-report` | Rendered | Rendered | Rendered | Unknown report state renders an explanatory message and back link. |
| 60 | `/app` | Blank | Blank | Blank | Blank content area. No index route exists under `/app`. |
| 61 | `/app/accounting` | Rendered | Rendered | Rendered | API 500 test: shows 0 accounts and no error/retry. |
| 62 | `/app/admin` | Rendered | Rendered | Rendered | Rendered; two tables. No browser-level defect in this pass. |
| 63 | `/app/advances` | Rendered | Rendered | Rendered | Rendered; 4 unlabeled controls (search, two dates, clear icon). (D 4 unlabeled, T 4 unlabeled, M 4 extra unlabeled) |
| 64 | `/app/ajio-dashboard` | Rendered | Rendered | Rendered | Rendered channel dashboard shell; no browser-level defect in this pass. |
| 65 | `/app/alerts` | Rendered | Rendered | Rendered | 19,029 px page. API 500 test: no error/retry message. Search input unlabeled. `$` currency formatter in source. (D 1 unlabeled, T 1 unlabeled, M 1 extra unlabeled) |
| 66 | `/app/amazon-dashboard` | Rendered | Rendered | Rendered | Rendered; API 500 test shows Not Configured with dashes/Refresh, no explicit failure reason. |
| 67 | `/app/amazon-exceptions` | Rendered | Rendered — overflow x1.0 | Rendered | Tablet overflow (770 vs 768 px) in status filter row. No explicit error state found in source. |
| 68 | `/app/amazon-order-import` | Rendered | Rendered | Rendered | 15 form controls have no accessible name. No explicit server-error state found in source. (D 15 unlabeled, T 15 unlabeled, M 14 extra unlabeled) |
| 69 | `/app/amazon-returns-settlement` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. No explicit error/retry state in source. |
| 70 | `/app/amazon-simulator` | Rendered | Rendered — overflow x1.03 | Rendered — overflow x1.33 | P1 live-action gaps. 10 tables (931 orders, 500 stock movements, 59 inventory rows, 40 returns…), 278,178 px desktop / 294,062 px mobile. Tablet + mobile overflow. No pagination. Two unlabeled inputs. 'LIVE PRODUCTION DATA' is a green badge. (D 2 unlabeled, T 2 unlabeled, M 2 extra unlabeled) |
| 71 | `/app/amazon-sku-mappings` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. |
| 72 | `/app/balance-sheet` | Rendered | Rendered | Rendered | Rendered; one unlabeled date input. (D 1 unlabeled, T 1 unlabeled, M 1 extra unlabeled) |
| 73 | `/app/bulk-payments` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. No explicit error state found in source. |
| 74 | `/app/cash-flow` | Rendered | Rendered — overflow x1.01 | Rendered | Tablet overflow (778 vs 768 px) at Quick Add. API 500 test: only page header, no error/retry. |
| 75 | `/app/checker` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. |
| 76 | `/app/credit-debit-notes-workbench` | Rendered | Rendered | Rendered | No h1/h2 heading; table renders. No explicit error state or retry in source. |
| 77 | `/app/crm` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. |
| 78 | `/app/dashboard` | Rendered | Rendered — overflow x1.24 | Rendered — overflow x1.7 | Tablet overflow (955 px) and mobile overflow (662 px) in Operational summary / Sales pipeline. Passes unavailable + Retry state on simulated API 500. |
| 79 | `/app/debtors` | Rendered | Rendered | Rendered | Rendered; no browser-level defect in this pass. |
| 80 | `/app/dispatches` | Rendered | Rendered | Rendered | Rendered; 3 unlabeled controls. Static scan finds no .isError handling. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 81 | `/app/expenses` | Rendered | Rendered | Rendered | Rendered; 3 unlabeled controls. No explicit server-error state in source. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 82 | `/app/finance-invoices` | Rendered | Rendered | Rendered | Re-export wrapper; rendered; same 3 unlabeled controls as Invoices. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 83 | `/app/finance-proformas` | Rendered | Rendered | Rendered | Re-export wrapper; rendered; same 3 unlabeled controls as Proformas. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |
| 84 | `/app/finance-purchases` | Rendered | Rendered | Rendered | Re-export wrapper; rendered; same 3 unlabeled controls as Purchases. (D 3 unlabeled, T 3 unlabeled, M 3 extra unlabeled) |

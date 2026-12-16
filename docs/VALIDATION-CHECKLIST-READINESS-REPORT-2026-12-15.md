# WhizUnik Command — Validation Checklist Readiness Report

**Date:** 15 December 2026  
**Source checklist:** `WhizUnik Command — Complete Validation Checklist .pdf` (12 pages)  
**Scope:** Current platform against the checklist requirements.  
**Mode:** Read-only assessment. No application code, configuration, data, or tests were changed.  
**Basis:** Reuses the read-only browser evidence from the 15 December UI audit (84 URLs × 3 viewports; 20 major pages tested with simulated API 500 failures) plus source inspection.

---

## 1. Verdict

**Release gate: NOT APPROVED — BLOCKED.**

The PDF is an execution checklist. It requires every test to have an ID, actual result, source, status transition, queue transition, evidence, owner, and Pass/Fail/Blocked status. That execution record does not exist yet. This report is therefore a **readiness and gap assessment**, not a completed validation certificate.

Confirmed blockers from the current platform:

1. **Critical — Unauthorized production mutation risk:** live Amazon workflow API routes are protected by login only, not by role. The UI hides the simulator from non-admin roles, but the API routes do not enforce that restriction.
2. **High — Reminders fail correctness:** all 449 reminder rows show `Invalid Date`, `NaN days ago`, and `UNDEFINEDD LEFT`.
3. **High — Error and unavailable states fail:** in simulated API-500 tests, only 1 of 20 major pages showed a clear unavailable message with Retry. Most showed zeros, empty tables, or loading shells.
4. **High — Production safety gaps:** live Simulator actions have no confirmation step and no pre-action tenant/record/amount summary. The live badge is green and the live heading says “demo tenant ledger”.
5. **High — Broken routes and permission mismatch:** `/app/naughty-list` and `/app/finance-dispatches` return Not Found. Sidebar links and route-wall permissions do not agree for several roles.
6. **Medium — Layout and accessibility defects:** mobile/tablet overflow, clipped invoice-template preview, and unlabeled controls. The mobile menu button has no accessible name.

Items that require live mutations, cross-module reconciliation, exports, role testing, audit-log checks, and final sign-off are **Blocked**, not passed.

---

## 2. Checklist section status

The checklist permits only **Pass / Fail / Blocked** for each test. At section level this table shows the controlling status; where a section has both confirmed failures and untested tests, that is stated.

| Checklist section | Current status | Basis |
|---|---|---|
| 1. Purpose and test-record rules | **Fail** | No executed test register exists with test ID, actual result, evidence, tester/date, and defect ID. This report does not create that evidence pack. |
| 2. Source-of-truth requirement | **Blocked** | Route, API, model, and documentation inventories exist, but there is no per-screen/per-workflow source record covering every checklist test. |
| 3. Standard result rules | **Fail** | Invalid date/NaN/undefined values, missing money rendered as zero, inconsistent currency/date formatting, missing error recovery paths, and unverified audit/queue/status rules. |
| 4.1 Orders and Marketplace matrix | **Blocked** | The full order transition matrix was not executed. Duplicate guards exist in the marketplace service, but confirmation, API permission, status/queue evidence, and reconciliation are not verified. |
| 4.2 Inventory and Warehouse matrix | **Blocked** | Stock receive/adjust/reserve/release/pick/pack/dispatch/inspection transitions and quantity reconciliation were not executed. |
| 4.3 Returns and Refunds matrix | **Blocked** | Return/refund/credit-note transitions and amount reconciliation were not executed. Server-side duplicate guards exist; live UI protection fails. |
| 4.4 Invoices, Payments, and Finance | **Fail / Blocked** | API-failure tests show zero totals or empty shells instead of errors. Invoice/payment/ageing/reconciliation/export tests were not executed. |
| 4.5 Reminders and Alerts | **Fail** | Confirmed invalid date/relative-time values in all 449 reminder rows. Reminder settings can show “emails are on” after an API failure. Alert counts, read-state updates, source events, and pause/manual behavior were not verified. |
| 4.6 Reports and Exports | **Blocked** | All 12 report routes open, but filter, pagination, drill-down, Excel/PDF export, and reconciliation checks were not executed. Inventory report showed zero rows without an error on API failure. |
| 4.7 Settings, Permissions, and Administration | **Fail / Blocked** | Live-data API/role mismatch is confirmed. Template preview is clipped. Profile/template updates, masking, tenant isolation, validation/error states, and audit records were not executed. |
| 5. Command Centre | **Fail / Blocked** | Loads from the summary API and passes unavailable + Retry on API failure. Counts-to-records links, recent activity order, and action workflows were not fully verified; mobile operational-summary overflow is confirmed. |
| 5. Action Centre | **Fail / Blocked** | API-500 test showed `0 open actions` with loading text instead of a clear failure state. Search input is unlabeled. Queue transitions, permissions, failed-action routing, and audit entries were not executed. |
| 5. Checker | **Blocked** | Page rendered, but pending-item completeness, assignment, approve/reject/return/escalate actions, immediate queue changes, and Operations/report propagation were not executed. |
| 5. Sales | **Blocked** | Pages rendered, but CRM/orders/customers/suppliers consistency, status transitions, counts vs Reports, and recent-order totals were not executed. |
| 5. Procurement | **Blocked** | Pages rendered, but purchase request → order → receipt → invoice queues, supplier reconciliation, and visible overdue/failed items were not executed. |
| 5. Product Catalogue | **Blocked** | Pages rendered, but SKU create/update, channel mappings, availability vs inventory, and duplicate SKU handling were not executed. |
| 5. Warehouse Control | **Fail / Blocked** | API-500 test showed zero pipeline counts without an error state. Warehouse task generation, pick/pack/dispatch/return/inspection queues, status agreement, and stock audit tests were not executed. |
| 5. Marketplace Hub | **Fail / Blocked** | Live labels and actions fail production-safety checks: no confirmation, no backend role guard, green live badge, and a “demo tenant ledger” heading in live mode. Channel source, retry safety, and reconciliation checks were not executed. |
| 6. Cross-module reconciliation | **Blocked** | None of the 12 required reconciliation pairs has recorded execution evidence. This is the largest release-gate gap after the confirmed defects. |
| 7. Production safety | **Fail** | Live actions are not confirmed, API/UI permissions do not agree, and production/demo labelling is inconsistent. Idempotency, retry duplication, tenant isolation, sensitive-data protection, and audit-log immutability are not verified. |
| 8. Defect severity | **Open** | Confirmed defects exist at Critical, High, and Medium severity (see section 3). No written acceptance or owner resolution is recorded. |
| 9. Final release gate | **Fail / Blocked** | Mandatory tests have not been executed, Critical and High defects remain open, reconciliation is not recorded, and evidence is missing. |
| 10. Required sign-off | **Blocked** | No QA lead, engineering lead, product owner, or operations owner decision is recorded. |

---

## 3. Confirmed findings and severity

| Ref | Checklist rule | Finding | Severity | Evidence |
|---|---|---|---|---|
| VC-01 | 7 — API and UI permissions agree; Unauthorized production mutation is Critical | `/api/amazon/live/*` mutation routes use `authMiddleware` only. Any logged-in role can call them even though the UI route wall redirects non-admin users away from the simulator page. | **Critical** | `backend/src/routes/amazon-live-workflow.ts`; route-wall checks in `frontend/src/routes/app.tsx` |
| VC-02 | 7 — Live actions cannot be triggered accidentally; destructive actions require confirmation | Live Simulator actions (create/import order, return, damaged return, refund, settlement, dispatch, deliver, retry) run directly from buttons. Only the demo baseline reset has a confirmation dialog. No pre-action tenant/record/amount/action summary is shown. | **High** | `/app/amazon-simulator` actions; `frontend/src/routes/app.amazon-simulator.tsx` |
| VC-03 | 4.5 — No Invalid Date, NaN days ago, or UNDEFINED text | All **449 of 449** reminder rows contain `Invalid Date`, `NaN days ago`, and `UNDEFINEDD LEFT`. The API returns snake_case fields (`sent_at`, `days_until_due`) while the page reads camelCase fields (`sentAt`, `daysUntilDue`). | **High** | `/app/reminders`; `/api/reminder-logs` |
| VC-04 | 3 — No unexplained zero; every failed operation shows a useful error and recovery path | On simulated API-500 tests, **19 of 20** major pages did not show a clear failure with Retry. Examples: purchases showed ₹0 totals; sales orders showed 0 open orders; products showed zero counts; invoices/tasks/reports showed empty or loading shells. Missing money also formats as `₹0`. | **High** | API-500 test on 20 major pages; `fmtMoney` in `frontend/src/components/ledger-ui.tsx` |
| VC-05 | 7 — API and UI permissions agree; core navigation must work | `/app/naughty-list` is linked for `sales_rep` but has no route and shows Not Found. `/app/finance-dispatches` has no exported route and shows Not Found. `sales_rep`, `checker`, and `treasury` see sidebar entries that their route wall redirects away from. | **High** | Browser checks on both URLs; `frontend/src/routes/app.tsx`; Vite route warning for `app.finance-dispatches.tsx` |
| VC-06 | 5 — Marketplace Hub live-data labels accurate; 3 — status/format consistency | The live page badge reads `⚡ LIVE PRODUCTION DATA` in green, while the inventory heading still says “Main inventory (demo tenant ledger)”. Live and demo modes are distinguishable, but the wording conflicts. | **Medium** | `/app/amazon-simulator` desktop screenshot/text |
| VC-07 | 4.7 and standard result rules — consistent formatting | Currency and date formatting vary: shared money formatter uses `₹` and 0 decimals; reminders dialog, workspace summary cards, and alerts use `$`; date helpers mix `en-US`, `en-IN`, and browser-default locales with no shared time-zone rule. | **Medium** | Source inspection of reminders, workspace, alerts, and shared ledger formatters |
| VC-08 | 5 and standard result rules — layouts and accessible controls | Template preview table is clipped on desktop, tablet, and mobile. Mobile overflow occurs on 5 pages; tablet overflow occurs on 6 pages. The mobile menu button is unlabeled on every authenticated mobile page; 109 unlabeled controls were found across 35 desktop pages. | **Medium** | 84-page responsive audit; `/app/template`, `/app/dashboard`, `/app/amazon-simulator`, `/app/workspace`, `/app/reporting/balance-sheet` |
| VC-09 | 4.5 — Reminders and production safety | “Run All Reminders” and per-invoice “Send Reminder” can send real email with no confirmation. When the reminder settings API failed, the page copy changed to “Reminder emails are on” because the form defaults to enabled before data arrives. | **High** | `/app/reminders`; API-500 failure test |
| VC-10 | 3 — Every queue/status change identifies origin, actor, timestamp, reason | End-to-end audit records and queue/status transitions were not executed. The live workflow service contains audit helpers and duplicate guards, but coverage and UI traceability are not proven. | **Blocked** | No executed transition evidence; audit log and queue records not inspected end-to-end |

**Note on wrong amounts and stock quantities:** No live wrong financial amount or wrong stock quantity was proven in the read-only audit. Those checklist tests are **Blocked** because the required transitions and cross-module reconciliations were not executed. Missing-value masking and inconsistent formatting remain risks until tested.

---

## 4. What must be executed before sign-off

The PDF requires execution, not source review. At minimum:

1. **Fix VC-01 first.** Add role enforcement on every live mutation route and make the UI and API permission rules agree.
2. **Fix VC-02 and VC-09.** Add confirmation with exact tenant, record, amount, and action before live financial, stock, and production-mail actions.
3. **Fix VC-03 and VC-04.** Correct the Reminders field contract and shared formatters. Add explicit error, unavailable, empty, and zero states with Retry across all data pages.
4. **Fix VC-05.** Remove or implement broken routes. Make one permission source drive sidebar and route wall.
5. **Fix VC-06 to VC-08.** Correct live/demo copy and formatting; fix overflow and clipped tables; label controls and associate validation errors.
6. **Execute the mandatory test matrices.** For every item in sections 4.1–4.7 and section 5, record:
   - test ID, module/screen, frontend and API source, data source, status and queue source, permission source;
   - preconditions and test data;
   - initial status and queue → expected status and queue;
   - trigger, expected result, actual result, Pass/Fail/Blocked;
   - audit entry, queue record, API response, screenshot or recording;
   - tester, date, severity, owner, and defect ID.
7. **Execute all 12 cross-module reconciliations** in section 6 and document every mismatch.
8. **Verify production safety** for every role and every live action, including idempotency and audit-log immutability.
9. **Obtain sign-off** from QA lead, engineering lead, product owner, and operations owner.

A test may be marked Pass only when it was executed and evidence is attached. Source inspection alone is not a Pass.

---

## 5. Limitations of this report

- No new browser session was run for this report; it reuses the read-only audit evidence from the same date.
- No live mutations, exports, refunds, settlements, stock movements, or emails were executed.
- Only the admin/super-admin role was checked in the browser. Other-role results are source-level only.
- No test execution register, screenshots for each test, audit-log samples, queue records, or sign-off records were available.
- No application source code was changed by this report.

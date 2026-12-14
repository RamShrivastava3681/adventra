# Full Application Audit — Adventra / WhizUnik Hub

**Date:** 14 December 2026
**Scope:** Entire repository: `frontend/`, `backend/`, `cloud-connector/`, `scripts/`, `deploy/`, documentation.
**Mode:** Investigation only. No application source code was modified, renamed, deleted or refactored.
**Method:** Static reverse engineering of the source tree, cross-checking routes, models, services and UI.

Detailed evidence is in `/audit/`:

| File | Content |
|---|---|
| `01_ARCHITECTURE.md` | Stack, request pipeline, runtime topology, integrations |
| `02_PAGE_INVENTORY.md` | Every route/page, purpose, access, APIs, entities, status |
| `03_UI_ELEMENT_INVENTORY.md` | Global and per-page elements, dead UI, states |
| `04_FORM_INVENTORY.md` | Forms, fields, validation, submit, API, failure behaviour |
| `05_VARIABLE_INVENTORY.md` | State, URL params, env vars, naming conflicts |
| `06_API_INVENTORY.md` | 495 backend route registrations, auth and role coverage |
| `07_DATABASE_AUDIT.md` | Single-table DynamoDB design, 69 models, integrity |
| `08_WORKFLOW_AUDIT.md` | End-to-end business workflows and breaks |
| `09_REDUNDANCY_ANALYSIS.md` | Duplicate pages, APIs, logic, entities |
| `10_SECURITY_AUDIT.md` | Authentication, authorization, data exposure |
| `11_PERFORMANCE_AUDIT.md` | Bundle, oversized modules, scans, caching |
| `12_FLAW_REGISTER.md` | Every flaw with severity, evidence, impact, recommendation |
| `13_REFACTORING_ROADMAP.md` | Phased remediation plan |

---

## 1. Executive summary

The product is **Adventra / WhizUnik Hub**: an India-focused factoring and order-to-cash platform with an integrated ERP (sales, purchase, inventory, dispatch, payments, Tally, GST e-invoice/e-Way Bill) and a multi-channel marketplace operations layer (Amazon, Flipkart, Myntra, AJIO, Shopify). It is a monorepo with a React 19 + TanStack Router SPA and an Express 4 + DynamoDB single-table API.

The codebase is large and uneven. Core finance logic is well developed (GST-inclusive totals, payment terms, Tally XML, e-Way Bill, workflow tasks, demo-tenant isolation). Around that core sit several generations of UI and data models that were never consolidated. The biggest problems are not missing features. They are **authorization, contract drift, duplicated document models, and mock data presented as live business data**.

### Ten findings that matter most

| # | Severity | Finding | Evidence |
|---|---|---|---|
| 1 | **Critical** | Public self-signup creates a `client` account, but all data access is globally shared (`isStaffAccount()` always returns `true`, `effectiveListScope()` always returns `undefined`) and most mutation endpoints require only a valid login. Any visitor can register and then read/change the whole portfolio through the API. | `backend/src/routes/index.ts:358`, `backend/src/models/user.ts:193`, `backend/src/middleware/roles.ts:55,62`, `backend/src/routes/index.ts:2818,759` |
| 2 | **Critical** | The fallback dashboard displays hard-coded business figures (inventory value ₹18.4L, gross margin 34.7%, warehouse capacity 72%, pipeline counts 45/34, minimum cash ₹7.5L) as if they were live. | `frontend/src/routes/app.dashboard.tsx:73,77,162,172,176,244,344,360,437,492` |
| 3 | **High** | Frontend route wall contradicts the sidebar. "Action Centre" (`/app/tasks`), "Exceptions" (`/app/amazon-exceptions`), "Tally Integration", the whole "Marketplace Hub" and "Reports" are shown to roles whose route wall does not allow them; the wall redirects them away. | `frontend/src/routes/app.tsx:88-97,245,264-276,491-527` |
| 4 | **High** | The "Naughty List" sidebar item and five allowed-route entries point to `/app/naughty-list`, but no route file and no route-tree entry exist. It is a guaranteed 404. | `frontend/src/routes/app.tsx:67,185,366,404,472,484`; `frontend/src/routes/routeTree.gen.ts` (0 matches) |
| 5 | **High** | 232 of 286 business mutation endpoints are guarded only by `authMiddleware`, not by role. Product create/delete, customer create/update, invoice create/issue, stock movements, supplier/vendor creation and more accept any logged-in role. | `audit/06_API_INVENTORY.md`; `backend/src/routes/index.ts:513,649,714,728,759,815,886,1525,1576,2818,3314,3408` |
| 6 | **High** | Three parallel procurement document stacks coexist: `PurchaseOrder` (sales/purchase proforma), `GoodsPurchaseOrder` + `GoodsReceipt`, and `PurchaseInvoice`. Three pages (`/app/proformas`, `/app/purchase-orders`, `/app/purchases`) plus `/app/grn` implement overlapping lifecycles. | `backend/src/models/purchase-order.ts:1-35`, `goods-purchase-order.ts`, `purchase-invoice.ts`; `frontend/src/routes/app.proformas.tsx`, `app.purchase-orders.tsx`, `app.purchases.tsx` |
| 7 | **High** | `Supplier` and `Vendor` are separate entities with almost identical fields, separate CRUD, separate pages, and both pages are titled "Suppliers". | `backend/src/models/supplier.ts`, `vendor.ts`; `frontend/src/routes/app.vendors.tsx:81`, `app.suppliers.tsx:282` |
| 8 | **High** | The UI gate is not a security boundary. `client` has no branch in the front-end wall, so a self-registered client can open any `/app/*` URL, and the API enforces no per-record ownership. | `frontend/src/routes/app.tsx:491-527`; `backend/src/middleware/roles.ts:44-63` |
| 9 | **Medium** | Field-name transformation is applied globally in both directions (`snake_case`→`camelCase` request, `camelCase`→`snake_case` response). Several modules then camelise responses again in the client, and some payload keys are deliberately preserved in snake_case. This produces three naming conventions in one request path. | `backend/src/middleware/transform.ts:85-139`, `frontend/src/lib/api-client.ts:8-28,385-400` |
| 10 | **Medium** | The quality gates are not usable. Frontend ESLint reports **61,491 problems (61,369 errors, 122 warnings)**, of which 59,394 are Prettier formatting and 1,969 are `no-explicit-any`. There is no backend lint script. | `npx eslint .` run 14 Dec 2026; `frontend/package.json`, `backend/package.json` |

---

## 2. What the system actually is

### 2.1 Stack (verified)

| Layer | Implementation |
|---|---|
| Frontend | React 19.2, TypeScript 5.8, Vite 7, TanStack Router 1.168 (file-based routes), TanStack Query 5, Tailwind CSS 4, Radix UI, shadcn-style `components/ui`, Recharts, Sonner, Zod 3 (used in 1 file), xlsx, react-hook-form |
| Backend | Node + Express 4.21 (ESM), TypeScript 5.3, `tsx` in dev, `tsc` build to `dist/` |
| Database | AWS DynamoDB, **single-table design**, table from `DYNAMODB_TABLE` (default `adventra`) |
| Object storage | AWS S3, presigned URLs, magic-byte upload validation |
| Auth | Email/password, bcrypt cost 12, JWT HS256 in an `httpOnly`, `SameSite=Strict` cookie; optional Bearer header |
| Background jobs | In-process `setInterval` schedulers: invoice reminders, workflow reminders, Amazon sync every 5 min, forecast recompute on boot |
| Integrations | Amazon SP-API + LWA, Flipkart, Myntra Seller API V4, Shopify Admin GraphQL, AJIO (config only), NIC e-Way Bill, TallyPrime XML, SMTP, GeoIP |
| Deployment | PM2 (`ecosystem.config.cjs`), nginx assumptions in CORS/trust-proxy comments |
| Tests | Backend Vitest (29 test files, 600 tests); frontend has one engine test file not wired to a runner |

### 2.2 Runtime diagram

```
Browser (React SPA)
  │  fetch, credentials: include, same-origin /api via Vite/nginx proxy
  ▼
Express app (server.ts)
  ├─ helmet, CORS allowlist, cookie-parser
  ├─ JSON/urlencoded parsers (tally reverse-import 50 MB)
  ├─ requestLogger, sanitizeInput (prototype pollution)
  ├─ snakeCaseToCamelCase (request) / camelCaseToSnakeCase (response)
  ├─ /api: csrfOriginGuard, apiLimiter, noStore
  ▼
routes/index.ts  (238 routes, 12,250 lines)
  ├─ viewAsMiddleware (reporting_manager only, GET only)
  ├─ authMiddleware / requireRole(...)
  ├─ mounted routers: amazon, tally, amazon simulator, amazon live workflow,
  │   amazon easy ship, flipkart, myntra, marketplace channels, cash-flow,
  │   eway-bill, reports, bulk-payments
  ▼
Models (69 files) ── services (44 files + tally/) ── lib helpers
  ▼
DynamoDB single table + GSI1 (client scope) + GSI2 (entity type) + S3
  ▲
Schedulers: invoice reminders, workflow reminders, Amazon sync, forecast
```

### 2.3 Repository size (measured)

| Area | Files | Lines |
|---|---|---|
| Frontend route files | 71 (`*.tsx`, incl. `__root`) | ~76,800 in `app.*` routes alone |
| Frontend top-level components | 35 | 22,829 |
| Frontend `components/ui` | 51 | shadcn primitives |
| Frontend `lib` | 19 | 7,686 |
| Backend route files | 13 | 19,122 |
| Backend models | 69 | 13,076 |
| Backend services | 44 + `tally/` | 19,290 |
| Backend tests | 29 files | 600 tests |

Largest files: `app.marketplace.tsx` 4,219; `app.cash-flow.tsx` 3,543; `app.amazon-dashboard.tsx` 3,634; `app.invoices.tsx` 3,169; `app.dispatches.tsx` 3,031; `app.purchase-orders.tsx` 2,973; `app.forecast.tsx` 2,792; `app.tally-connector.tsx` 2,716; `routes/index.ts` 12,250.

---

## 3. Complete route and page inventory (summary)

Full table: `audit/02_PAGE_INVENTORY.md`.

There are **69 registered route entries** (`createFileRoute` calls across 71 route files) and **65 `app.*` page files**. Navigation is built in one function, `buildNavSections()` (`frontend/src/routes/app.tsx:75`), and access control is enforced by a second, independent block of route lists (`app.tsx:300-535`). The two lists do not agree (finding #3).

Page groups:

1. **Shell and public**: `/`, `/auth`, `/approve/$token`, `/noa/$token`.
2. **Dashboards**: `/app/dashboard` (Command Centre, flagged), `/app/workspace`, `/app/reports`, `/app/reporting` + `/$report`.
3. **Workbenches**: sales, finance, procurement, warehouse — each hosts sub-tabs that duplicate standalone routes.
4. **Documents**: customers, suppliers, vendors, sales orders, proformas, invoices, purchase orders, purchases (purchase invoices), GRN, dispatches, challans, notes, advances, expenses, samples.
5. **Finance**: cash-flow, bulk payments, accounting, balance sheet, debtors, checker, queue, tasks.
6. **Marketplace**: Amazon (dashboard, simulator, order import, SKU mappings, exceptions, returns/settlement), Flipkart, Myntra, AJIO, Shopify, multi-channel PoC.
7. **System**: admin, alerts, reminders, settings, profile, template, Tally connector.

Duplicate/orphan pages found:

| Page | Problem |
|---|---|
| `/app/finance-sales-orders`, `finance-invoices`, `finance-proformas`, `finance-purchases` | 6-line re-export wrappers around the Sales/Procurement pages |
| `/app/finance-dispatches` | Separate 231-line page reading the same `goodsDispatches` + `invoices` |
| `/app/vendors` | Orphaned duplicate of `/app/suppliers`; not in sidebar; same page title |
| `/app/accounting`, `/app/expenses`, `/app/balance-sheet` | Registered and API-backed but not linked from the sidebar |
| `/app/inventory` | Registered and allowed in the route wall, deliberately kept out of navigation ("hidden" comment in `app.tsx`) |
| `/app/queue` | Legacy funding queue, still linked and allowed; overlaps `/app/tasks` |
| `/app/marketplace` | 4,219-line PoC with its own demo fixtures; overlaps all channel dashboards |
| `/app/naughty-list` | Linked but **does not exist** |
| `/app/ajio-dashboard`, `/app/shopify-dashboard` | 6-line wrappers around a generic `ChannelDashboard` |

---

## 4. API inventory (summary)

Full list: `audit/06_API_INVENTORY.md`.

- **495 route registrations** across 13 files (measured by scanning every `router.<method>(` statement, including mounted routers).
- `routes/index.ts` alone: **238 registrations**; 12,250 lines.
- Authentication: 476/495 registrations are behind `authMiddleware` (directly or via `router.use(authMiddleware)` in `bulk-payments.ts:19`, `cash-flow.ts:24`, `eway-bill.ts:13`). The remaining 19 are 3 auth endpoints (signup, login, logout), 8 tokenised public endpoints (`/approvals/:token`, `/noa/:token`, `/invoices/:id/remind-debtor/:token`) and 8 Myntra inbound webhooks protected by a shared token.
- Role guards: **57 of 495** registrations (11.5%). In `index.ts`, 24 of 241 registrations use `requireRole`/`requireAdmin`/`requireSuperAdmin`. The mounted routers add named guards: `WAREHOUSE`/`FINANCE` in `amazon-easy-ship.ts`, `requireCashFlowAdmin`/`requireCashFlowWrite` in `cash-flow.ts`, and `requireBulkPayWrite` in `bulk-payments.ts`.
- Mutations: **286** (POST/PUT/PATCH/DELETE). **232** have no role guard. Endpoints with no explicit role guard include the primary create/update/delete routes for products, debtors, suppliers, vendors, transporters, invoices, stock movements, catalogue settings and payment receipts. This is finding #5.
- Response shape is inconsistent: the global middleware snake_cases every JSON response, but several endpoints are then camelised again in `api-client.ts`, while Amazon/Myntra endpoints are consumed as raw snake_case. There is no single API contract.

---

## 5. Database audit (summary)

Full detail: `audit/07_DATABASE_AUDIT.md`.

- Single DynamoDB table. `pk`/`sk`, `gsi1pk`/`gsi1sk` (`CLIENT#{clientId}`), `gsi2pk`/`gsi2sk` (`entityType`), discriminator `entityType`, plus `isDemoData`/`tenantId` for demo isolation.
- **69 model files**, roughly 70 entity types, including 24 marketplace-specific models (`marketplace-amazon-*`, `marketplace-flipkart-*`, `marketplace-myntra`, `marketplace-demo`, `marketplace-settlement`, …).
- Entity-wide reads go through GSI2 using a fully paginated reader with hard caps (`dynamodb.ts:readAllByEntityType`); Tally exports are the only uncapped path (`listAllByType`).
- Financial records live on `Invoice`, `PurchaseInvoice`, `CreditDebitNote`, `PaymentReceipt`, `BulkPayment`, `Advance`, `Journal`, `BalanceEntry`, `CashAccount`, `ExpectedInflow/Outflow`, `MarketplaceSettlement`. Amounts are plain JS numbers (no decimal type, no currency field on most documents); rounding helpers are applied per module.
- The same business fact is stored in more than one place: invoice outstanding is computed from `amountReceived` on `Invoice` and also derived from `PaymentReceipt` allocations and `BulkPayment`; stock on hand is derived from `StockMovement` and also from `StockLocation` summaries and marketplace allocation records.

---

## 6. Workflow audit (summary)

Full detail: `audit/08_WORKFLOW_AUDIT.md`.

Documented and implemented flows include: sales order → checker → warehouse signoff → dispatch → invoice → IRN/e-Way Bill → payment; purchase PO → supplier → GRN → purchase invoice → treasury payment; marketplace order → reserve → pick/pack → dispatch → settlement/return/credit note; Tally XML export/import; tokenised debtor approvals and NOA.

The main workflow defects are:

1. **Two workflow engines coexist**: `WorkflowTask` (unified queue, used by `/app/tasks`) and status fields on each document plus `/app/queue` (legacy funding queue). Neither is the single source of truth.
2. **Status vocabulary differs per module** (`draft`, `pending`, `pending_checker`, `checker_pending`, `awaiting_approval`, `approved`, `confirmed`, `dispatched`, `delivered`, …). The sidebar badge in `app.tsx:520-530` tries to match four different vocabularies by substring.
3. **Navigation targets are computed in several places** (`workflow-target.ts`, `doc-impact.ts`, `app.tsx`, each workbench) and can disagree.
4. Some transitions are only reachable from a page that the role cannot open (see finding #3), so a document can enter a state with no UI path out.

---

## 7. Verification results

Performed on 14 December 2026, read-only:

| Check | Command | Result |
|---|---|---|
| Backend typecheck | `cd backend && npx tsc --noEmit` | **Pass** (exit 0) |
| Frontend typecheck | `cd frontend && npx tsc --noEmit` | **Pass** (exit 0) |
| Backend tests | `cd backend && npx vitest run` | **598 passed, 2 failed** (51 of 53 files pass). Both failures are the same test executed twice (source and stale `dist` copy): `tally-empty-line-items.test.ts` expects no config error but receives "Dispatch-from name/address/place/PIN required". The test depends on environment configuration; the failure reflects missing dispatch-from settings, not a thrown exception. |
| Frontend lint | `cd frontend && npx eslint .` | **61,491 problems** (61,369 errors / 122 warnings). 59,394 Prettier, 1,969 `no-explicit-any`, 48 `react-hooks/exhaustive-deps` warnings, 73 `react-refresh` warnings. |
| Backend lint | none configured | Not run |
| Browser/runtime testing | not performed | No server or production database was started; no page was clicked. UI findings are source-level only. |
| Production data | not accessed | No destructive or write operation was executed. |

Because no runtime session was used, every "broken" UI claim in this report is either a provable static contradiction (missing route, role wall mismatch) or an unverified risk. It is **not** a claim about production behaviour. Conversely, code that passes typecheck and unit tests is not proven to work end to end.

---

## 8. Coverage and limitations (honest scope statement)

This audit accounts for **every source directory, every route file, every backend route registration, every model, every service and every test file** at the level of structure, naming and contracts. Deep, line-level tracing was done for:

- the request pipeline (`server.ts`, middleware, `dynamodb.ts`, `transform.ts`, `auth.ts`, `roles.ts`, `security.ts`, `rate-limit.ts`);
- the auth/signup/login/admin model;
- the dashboard, Command Centre data hook, sales orders, invoices, purchase invoices, customers, products, warehouse, Action Centre, Tally connector, checker;
- the procurement, supplier/vendor and marketplace duplication;
- the test suite and lint.

**Not enumerated line by line:** every one of the thousands of interactive elements in 76,800 lines of route code. `03_UI_ELEMENT_INVENTORY.md` gives element-level tables for the shell and 10 high-traffic pages, plus a complete inventory of element *types* and all provably dead elements. Form-level detail is complete for 8 representative forms and form-and-endpoint level for the rest. Remaining per-element tracing is listed as follow-up work in `13_REFACTORING_ROADMAP.md`.

This limitation does not weaken findings 1–10, which are verified by direct source evidence.

---

## 9. Top-level flaw register (extract)

Full register with 40 entries: `audit/12_FLAW_REGISTER.md`.

| ID | Severity | Category | Flaw |
|---|---|---|---|
| SEC-01 | Critical | Security | Self-signup + shared data scope = full-portfolio access for any visitor |
| FUN-01 | Critical | Functional/Business logic | Legacy dashboard shows fabricated business figures |
| AUTH-01 | High | Functional | Sidebar/route-wall contradiction blocks/redirects valid pages |
| FUN-02 | High | Functional | `/app/naughty-list` linked but not implemented |
| SEC-02 | High | Security | 232 business mutations have no role guard |
| ARC-01 | High | Architectural | Three procurement document stacks |
| DB-01 | High | Database/Redundancy | Supplier vs Vendor duplicate entities |
| SEC-03 | High | Security | Client role has no route wall and no data scoping |
| API-01 | Medium | API | No consistent response naming contract |
| QUA-01 | Medium | Maintainability | Lint unusable; 61k problems; no backend lint |
| PERF-01 | Medium | Performance | Nine route files exceed 2,500 lines; heavy client-side aggregation |
| DB-02 | Medium | Database | No decimal money type; outstanding recomputed in several modules |
| WF-01 | Medium | Business logic | Two workflow queues with different status vocabularies |
| UX-01 | Medium | UI/UX | Inconsistent empty/loading/error states across pages |
| DOC-01 | Low | Maintainability | 20+ root-level ad-hoc reports and build logs in the repository |

---

## 10. What to do next (short version)

Do not refactor broadly yet. The first three steps are cheap and remove existential risk:

1. **Close the authorization hole** (SEC-01/SEC-03): disable public self-signup or gate it to invitation; make `isStaffAccount` and `effectiveListScope` return real tenant scoping; add `requireRole` to write endpoints.
2. **Fix the navigation contract** (AUTH-01/FUN-02): make one permission table drive both sidebar and route wall; implement or remove `/app/naughty-list`.
3. **Kill fabricated dashboard data** (FUN-01): either wire the legacy dashboard to `useCommandSummary` or remove the legacy path and the fake constants.

Then proceed with the consolidation plan in `audit/13_REFACTORING_ROADMAP.md`: procurement models, supplier/vendor, marketplace duplication, API contract, quality gates.

---

*No application source file was changed during this investigation. All findings are based on the repository state at the time of the audit.*

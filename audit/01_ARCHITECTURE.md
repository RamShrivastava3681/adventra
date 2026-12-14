# 01 — Application Architecture

## 1. Repository layout

```
adventra-platform/
├── frontend/         React 19 SPA (Vite, TanStack Router, TanStack Query)
├── backend/          Express 4 API (TypeScript ESM) + DynamoDB + S3
├── cloud-connector/  separate connector package (not wired into the main build)
├── deploy/           deployment assets
├── scripts/          operational scripts
├── docs/             architecture, API, workflow and security documents
├── ppt-generator/, ui/, tally-exports/, img/, tmp/
└── *.md / *.pptx / *.pdf  root-level ad-hoc reports and decks
```

Root `package.json` runs frontend and backend together:

- `dev`: `concurrently` → `frontend: vite dev`, `backend: tsx watch src/server.ts`
- `build`: `frontend: vite build`, then `backend: tsc`
- `start`: `node backend/dist/server.js`

The SPA calls `/api` (or `VITE_API_URL`) same-origin. In dev, Vite proxies; in production, nginx is assumed (see the trust-proxy comment in `backend/src/server.ts:47`).

## 2. Frontend architecture

| Concern | Implementation | Files |
|---|---|---|
| Framework | React 19.2, TypeScript | `frontend/src/main.tsx` |
| Routing | TanStack Router, file-based, generated tree | `frontend/src/router.tsx`, `routes/routeTree.gen.ts` |
| Route files | 66 `app.*.tsx` + root/auth/approve/noa | `frontend/src/routes/` |
| Layout | Single shell `AppLayout`: sidebar + topbar + `<Outlet/>` | `routes/app.tsx` |
| Auth state | React Context, `/auth/me` on mount | `lib/auth-context.tsx` |
| Server state | TanStack Query, ad-hoc query keys | route files |
| Local form state | `useState` per page/field; `useFormDraft` for drafts | `lib/form-draft.tsx` |
| API layer | One hand-written client object with nested namespaces | `lib/api-client.ts` (1,883 lines) |
| UI kit | 51 shadcn/Radix primitives + `ledger-ui`, `dialog` helpers | `components/ui`, `components/ledger-ui.tsx` |
| Theming | `ThemeProvider`, class-based light/dark | `lib/theme.tsx` |
| View-as | URL query `viewAsUserId`, auto-forwarded on GET | `lib/view-as.ts`, `api-client.ts:190-201` |

### 2.1 Navigation vs authorization

Two independent systems decide what a user can see:

1. **Sidebar construction** — `buildNavSections(roles)` in `routes/app.tsx:75-283`. Role flags: `factor_admin`, `super_admin`, `checker`, `treasury`, `operations`, `sales_rep`, `reporting_manager`, `client`.
2. **Route wall** — a second `useEffect` in `routes/app.tsx:300-535` with hard-coded arrays (`salesRoutes`, `financeRoutes`, `procurementRoutes`, `operationsAllowed`, `salesmanAllowed`, `sellerAllowed`, `adminAllowedRoutes`).

They are not derived from a shared permission model. This causes real dead ends (see `03_UI_ELEMENT_INVENTORY.md` §6 and FLAW AUTH-01).

### 2.2 Workbench pattern

Several top-level nav items are "workbenches" that host other routes as in-page tabs:

- `/app/sales-workbench`
- `/app/finance-workbench`
- `/app/procurement-workbench`
- `/app/warehouse-workbench`

The underlying document routes remain registered and are reachable by deep link. This explains why many pages appear duplicated: the workbench tab and the standalone route render the same component or two different versions of it.

## 3. Backend architecture

### 3.1 Boot sequence (`backend/src/server.ts`)

1. Production guard: refuses to start if `JWT_SECRET` is missing, shorter than 32 chars, or equal to `dev-secret-change-in-production`.
2. `helmet` with a strict CSP, HSTS only in production, `no-referrer`, `same-site` CORP.
3. `cors` with explicit origin allowlist (`CORS_ORIGIN`; dev localhost merged).
4. `cookie-parser`.
5. Body parsers: 50 MB only for `/api/tally/reverse-import`; 5 MB JSON otherwise; raw body captured for Myntra endpoints.
6. `requestLogger`, `sanitizeInput` (prototype pollution).
7. `snakeCaseToCamelCase` on request bodies, then `camelCaseToSnakeCase` on every `res.json`.
8. `/health` public.
9. `/api` → `csrfOriginGuard` → `apiLimiter` → `noStore` → `routes/index.ts`.
10. 404, centralized `apiErrorHandler`.
11. `listen` → validate Amazon marketplace config → seed admin/super-admin → start schedulers.

### 3.2 Route composition

`routes/index.ts` (12,250 lines) creates one `Router` and:

- applies `viewAsMiddleware` (line 355);
- defines auth, admin, products, stock, debtors, workflow tasks, timeline, payment receipts, vendors/suppliers/transporters, invoices, purchase invoices/orders, proformas, goods POs/receipts/sales orders/dispatches, expenses, advances, alerts, accounting, journals, credit/debit notes, balance entries, CRM, reminders, forecast, dashboard, submissions, requests, NOA, uploads, stock locations/summary/allocations/transfers;
- mounts 11 sub-routers at lines 11681-11718.

Mounted routers and their role guards:

| Router | File | Auth strategy |
|---|---|---|
| Amazon integration | `routes/amazon-integration.ts` | `authMiddleware` per route |
| Tally | `routes/tally.ts` | `authMiddleware` per route |
| Amazon simulator | `routes/amazon-simulator.ts` | `authMiddleware` per route |
| Amazon live workflow | `routes/amazon-live-workflow.ts` | `authMiddleware` per route |
| Amazon Easy Ship | `routes/amazon-easy-ship.ts` | `authMiddleware` + `WAREHOUSE`/`FINANCE` constants on sensitive routes |
| Flipkart | `routes/flipkart-integration.ts` | `authMiddleware` per route |
| Myntra | `routes/myntra-integration.ts` | `authMiddleware` on internal routes; inbound webhooks use a shared token |
| Marketplace channels | `routes/marketplace-channels.ts` | `authMiddleware` |
| Cash flow | `routes/cash-flow.ts` | `router.use(authMiddleware)` + `requireCashFlowAdmin/Write` |
| E-Way Bill | `routes/eway-bill.ts` | `router.use(authMiddleware)` |
| Reports | `routes/reports.ts` | `authMiddleware` |
| Bulk payments | `routes/bulk-payments.ts` | `router.use(authMiddleware)` + `requireBulkPayWrite` |

### 3.3 Data access (`backend/src/dynamodb.ts`)

- One table, one document client, `removeUndefinedValues`.
- Key model:
  - `pk`, `sk` — primary key (most entities use the same value for both).
  - `gsi1pk = CLIENT#{clientId}`, `gsi1sk = ENTITY#{date}`.
  - `gsi2pk = entityType`, `gsi2sk = ENTITY#{date|id}`.
  - `entityType` discriminator.
  - `isDemoData` + `tenantId` for the demo tenant.
- Read paths: `scanByType` (GSI2 by default), `queryAllByGSI2`, `queryByGSI1`, `queryAllByPk`, `listAllByType` (uncapped, Tally only).
- Read safety: page/item/time caps throw `DynamoReadLimitError` rather than return partial data; optional projections; keys-only GSI mode with BatchGet hydration; consumed-capacity diagnostics behind a flag.
- Write paths: `putItem`, `putItemIfAbsent`, `updateItem`, `updateItemIf`, `transactReplacements`, `deleteItem`. Demo mode adds conditions so demo writes can never touch live rows.
- There is **no transaction wrapper for multi-entity business operations** except `transactReplacements` (used rarely). Most flows perform several sequential writes with no rollback.

## 4. Domain layering

| Layer | Responsibility | Example |
|---|---|---|
| `routes/` | HTTP parsing, auth, validation, orchestration, response | `index.ts` |
| `models/` | Entity shape + CRUD + some business rules | `models/invoice.ts` |
| `services/` | Cross-entity logic and integrations | `services/marketplace-*.ts`, `cash-flow-engine.ts`, `tally/` |
| `lib/` | Pure helpers | `gst.ts`, `doc-series.ts`, `payment-terms.ts`, `demo-context.ts` |
| `middleware/` | Cross-cutting HTTP concerns | `auth.ts`, `roles.ts`, `security.ts`, `transform.ts`, `rate-limit.ts` |

The layering is inconsistent: many models contain business logic (invoice status transitions, stock effects), and routes also compute totals, statuses and side effects. `services/` mostly holds integrations and newer marketplace flows.

## 5. Authentication and session

- `POST /auth/login` → bcrypt compare → JWT `{ userId, email, roles }`, issuer `insight-factor-api`, audience `insight-factor-web`, 7-day expiry, `jti`, stored in `auth_token` cookie.
- `authMiddleware` verifies the token, then **reloads the user from DynamoDB** so deleted/disabled accounts fail and role changes apply immediately.
- `optionalAuth` trusts JWT claims (used rarely).
- `viewAsMiddleware` runs before route auth, decodes the token itself, requires `reporting_manager`, and verifies the target is a managed report. It rewrites `req.user.userId` to the target for GET requests.
- Logout clears the cookie. There is no token denylist/revocation; an email change or role change is handled by the DB reload, but a stolen cookie remains valid until expiry.

## 6. Background jobs and scheduled work

| Job | Trigger | Source |
|---|---|---|
| Invoice due-date reminders | every hour | `invoice-reminder.ts` |
| Workflow overdue/escalation reminders | every hour | `workflow-reminders.ts` |
| Amazon SP-API sync | every 5 min (configurable) | `services/amazon-sync.service.ts:startScheduledSync` |
| Forecast recompute for all clients | on boot | `server.ts:recomputeAllForecastsOnStartup` |

All run **in the API process**. Multiple PM2 instances would run duplicate jobs; there is no distributed lock. `ecosystem.config.cjs` defines a single app, but the risk is latent.

## 7. External integrations

| Integration | Auth | Direction | Notes |
|---|---|---|---|
| Amazon SP-API | LWA refresh token, SigV4 | outbound | orders, inventory, listings, invoices, returns, settlements, Easy Ship |
| Flipkart | app ID/secret | outbound | orders, inventory, listings, returns |
| Myntra V4 | merchant ID/secret, shared access token | both | inbound webhooks + outbound order/return events |
| Shopify | Admin API token | outbound | GraphQL orders/inventory |
| AJIO | config only | none | `isConfigured` false without env |
| NIC E-Way Bill | per-GSTIN encrypted credentials | outbound | `eway-bill-*services` |
| TallyPrime | XML files | file exchange | export + reverse import |
| SMTP | user/pass | outbound | reminders, approvals, NOA |

Secrets come from environment or the database (e-Way Bill credentials encrypted with a key derived from env). No secret values are reproduced in this report.

## 8. Deployment assumptions

- `ecosystem.config.cjs`: `insight-factor-backend`, `node dist/server.js`, 512 MB max memory, fork mode.
- Production requires `JWT_SECRET`, `CORS_ORIGIN`, AWS credentials or instance role, `DYNAMODB_TABLE`, S3 bucket.
- nginx is expected in front (trust proxy only for loopback).
- In-memory rate limiting means limits are per process, not global.
- Scheduler duplication and rate-limit bypass are the main multi-instance risks.

## 9. Architectural observations

1. **Monolith with no module boundaries.** One 12k-line router imports 60+ models and every service. Any change touches the same file.
2. **Three generations of the same domain** (legacy proforma/PO, catalogue POs/GRN, marketplace orders) live side by side, each with its own status model.
3. **The client is the de facto contract.** The API has no OpenAPI source of truth in the build; `docs/openapi` exists but is not generated or validated.
4. **Permissions are declarative in three places** (frontend nav, frontend wall, backend guards), and they already disagree.
5. **Demo isolation is a strong idea**, implemented at the data layer, but it is orthogonal to authorization and does not solve the shared-portfolio problem.
6. **The repository doubles as a document dump** (decks, PDFs, build logs, migration notes), which makes onboarding and CI harder.

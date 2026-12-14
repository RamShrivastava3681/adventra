# 11 — Performance and Maintainability Audit

## 1. Measured facts

| Metric | Value | Source |
|---|---|---|
| Frontend production JS bundle | **3.5 MB** in one `index-*.js` chunk | `frontend/dist/assets` (build of 1 Dec 2026) |
| Frontend CSS | 259 KB in one chunk | same |
| Total dist | 3.8 MB | same |
| Largest route files | marketplace 4,219; amazon-dashboard 3,634; cash-flow 3,543; invoices 3,169; dispatches 3,031; purchase-orders 2,973; forecast 2,792; tally 2,716 | `wc -l` |
| Largest backend file | `routes/index.ts` 12,250 lines | `wc -l` |
| Largest components | `channel-dashboard` 1,257; `multi-size-line-card` 1,020; `catalogue-tables` 996; `reports-views` 958 | `wc -l` |
| Legacy dashboard queries | 16 `useQuery` calls in one hook, plus 3 in the page | `useCommandData.ts`, `app.dashboard.tsx` |
| Cash-flow queries | 14 `useQuery` calls | `app.cash-flow.tsx` |
| Warehouse queries | 10 | `app.warehouse.tsx` |
| Command summary read budget | 1,000 invoices + 1,000 purchase invoices + 500 products + 2,000 stock movements + 500 tasks per request | `config.ts:160-167`, `command-summary.service.ts:267-270` |
| Command summary cache | 20 s TTL, in-memory, per process | `command-summary.service.ts:225-259` |
| HTTP compression | **not enabled** (no `compression` dependency) | `server.ts` |
| TanStack Query defaults | `new QueryClient()` with no defaults → `staleTime 0`, refetch on mount/focus | `router.tsx:6` |
| DB indices | GSI1 (client), GSI2 (entity), optional keys-only mode | `dynamodb.ts` |
| Test suite duration | ~3.9 s for 600 tests | `vitest run` |

## 2. Frontend performance findings

| ID | Finding | Evidence | Severity |
|---|---|---|---|
| PERF-01 | Single 3.5 MB JS chunk; no route-level code splitting is evident in the built output (only one small dynamic chunk) | `dist/assets` | High |
| PERF-02 | No compression at the API or, evidently, for static assets in the tested build | `server.ts`, build output | High |
| PERF-03 | Query defaults refetch on every mount/focus; pages fire 10–16 queries each | `router.tsx:6`, pages | High |
| PERF-04 | Client-side filtering/sorting of full lists; no pagination contract | route tables | Medium |
| PERF-05 | Legacy dashboard performs its own multi-entity aggregation in addition to `commandSummary` | `useCommandData.ts` | Medium |
| PERF-06 | Very large components re-render whole tables on any form keystroke (single `f` object, no memoisation of rows) | `app.products.tsx`, `app.invoices.tsx` | Medium |
| PERF-07 | `playwright-core` is a production dependency (not used at runtime) | `frontend/package.json:54` | Low |
| PERF-08 | `xlsx` is bundled and used client-side for exports | `app.products.tsx` | Low |
| PERF-09 | No virtualization for long tables | route pages | Medium |
| PERF-10 | No shared skeleton boundary; some pages render empty then swap | pages | Low |

## 3. Backend performance findings

| ID | Finding | Evidence | Severity |
|---|---|---|---|
| PERF-11 | `routes/index.ts` is a 12k-line module loaded entirely at boot; every route change rebuilds and reloads all domains | `routes/index.ts` | Medium (maintainability, not runtime) |
| PERF-12 | Entity list endpoints perform a full paginated read (up to 200k items) and return everything; no pagination | `dynamodb.ts:readAllByEntityType`, `models/*.list` | High |
| PERF-13 | Tally export is deliberately uncapped; a very large portfolio can exhaust the 120 s read timeout or memory | `listAllByType` | Medium |
| PERF-14 | Command summary reads five entity types per request; heavy for a dashboard | `command-summary.service.ts` | Medium |
| PERF-15 | In-memory cache is per process and not invalidated on writes; stale up to 20 s | `command-summary.service.ts` | Low |
| PERF-16 | Startup forecast recompute loops over all clients with inventory and runs `Promise.allSettled`; can delay readiness | `server.ts:recomputeAllForecastsOnStartup` | Medium |
| PERF-17 | Amazon sync every 5 minutes per process, no distributed lock | `amazon-sync.service.ts:startScheduledSync` | Medium |
| PERF-18 | N+1-style loops in routes: party lookups per row, product lookups per line, user lookups per audit entry | e.g. `audit/activity` scans all users; page handlers | Medium |
| PERF-19 | PDF generation on every request with PDFKit, no caching | `lib/document-pdf.ts` | Low |
| PERF-20 | `requestLogger` writes a line per request to stdout; in high volume this is I/O pressure | `middleware/security.ts:16-33` | Low |

## 4. Database performance

- Every list read uses GSI2 and walks pages until complete. Caps protect the table but not the response size.
- GSI1 is used only when an explicit `clientId` is passed; in shared mode that path is rarely exercised.
- Keys-only GSI mode can reduce index read cost but adds a BatchGet per page and hydration in memory.
- No DynamoDB Accelerator/DAX, no read cache beyond the 20 s command summary.
- No projections on most list calls, so large embedded arrays (invoice lines, documents) are transferred.
- `scanByType("User")` is used on the audit feed and login fallback; both are bounded but still full-entity reads.

## 5. Maintainability findings

| ID | Finding | Evidence | Severity |
|---|---|---|---|
| QUA-01 | 61,491 ESLint problems (59,394 Prettier, 1,969 `no-explicit-any`, 122 warnings) | `npx eslint .` | Medium |
| QUA-02 | No backend lint script; `tsconfig` strictness not reviewed but `any` is pervasive | `backend/package.json` | Medium |
| QUA-03 | No CI configuration in the repository (no `.github/workflows`, no pipeline file found) | repo root | High |
| QUA-04 | Frontend tests are not runnable through a script (`forecast-engine.tests.ts` uses `bun`, not Vitest) | `frontend/src/lib/forecast-engine.tests.ts` | Medium |
| QUA-05 | Backend tests are run from source **and** stale `dist` output (2 failures appear twice) | `vitest run` | Low |
| QUA-06 | Tests depend on environment configuration (dispatch-from address) | `tally-empty-line-items.test.ts` | Medium |
| QUA-07 | 20+ root-level documents, build logs and decks are versioned | repo root | Low |
| QUA-08 | Two copies of a 2,000-line forecast engine | `backend/src/lib`, `frontend/src/lib` | Medium |
| QUA-09 | 51 UI primitives, but many pages still use raw HTML tables and buttons | components | Low |
| QUA-10 | `any` in 1,969 places removes most type safety at module boundaries | ESLint | Medium |
| QUA-11 | No OpenAPI generation/validation, so contract drift is undetected | `docs/openapi` | Medium |
| QUA-12 | No dependency audit script or lockfile policy in CI | package files | Low |

## 6. Likely causes (not just symptoms)

1. **No module boundaries** in the backend, so features accumulate in one router. Splitting by domain would also enable per-domain caching and pagination.
2. **No pagination design** early on; the UI reads whole entity sets and filters in the browser. This drives both bundle size and API payloads.
3. **Iterative UI generations** (legacy dashboard, workbenches, marketplace PoC) layered rather than replaced, so each new generation adds code and queries.
4. **No CI and no enforced formatting**, so quality drift is invisible.
5. **Single shared dataset** removes the pressure to design tenant-scoped queries, so `effectiveListScope` stayed a stub.

## 7. Suggested measurement plan (before optimisation)

1. Add compression and route-level code splitting, then measure the bundle.
2. Add API timing and payload-size logging (partially present via request logger and DynamoDB diagnostics) for the ten slowest endpoints.
3. Measure `GET /command-summary`, `GET /invoices`, `GET /goods-sales-orders` and the Tally export on representative data volume.
4. Measure first contentful paint for the dashboard, cash-flow, marketplace and invoice pages.
5. Re-run the same measurements after each change; do not claim a speedup without a before/after number.

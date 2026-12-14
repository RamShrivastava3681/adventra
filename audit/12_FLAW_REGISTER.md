# 12 — Prioritized Flaw Register

Severity: **Critical** (security breach, data corruption, business-critical failure), **High** (major function broken or serious integrity risk), **Medium** (significant usability/maintainability/consistency), **Low** (minor/local), **Informational**.
Verification: **S** = source-verified, **T** = test-run-verified, **R** = runtime-unverified.

| ID | Sev | Category | Flaw | Evidence | Impact | Recommendation | Dependencies | Ver. |
|---|---|---|---|---|---|---|---|---|
| SEC-01 | Critical | Security | Public signup + globally shared data scope + weak guards = any visitor can read/change the whole portfolio | `routes/index.ts:358`; `models/user.ts:193`; `middleware/roles.ts:55,62` | Full data breach, fraud | Disable/gate signup; implement tenant/ownership scoping | User onboarding, demo tenant | S |
| FUN-01 | Critical | Business logic | Legacy dashboard displays fabricated KPIs and charts as live data | `app.dashboard.tsx:73,77,150,162,172,176,244,344,360,437,492,545` | Executives make decisions on fake numbers | Wire to `commandSummary` or remove legacy branch | Dashboard, report definitions | S |
| SEC-02 | High | Security | 232 business mutations have no role guard | `audit/06_API_INVENTORY.md`; e.g. `routes/index.ts:2818,3552,759` | Role escalation via API | Per-endpoint permission matrix | Roles model, UI | S |
| SEC-03 | High | Security | `client` role has no route-wall branch; wall is not a boundary | `app.tsx:491-527` | Unrestricted page access | Add explicit deny-by-default | SEC-01 | S |
| AUTH-01 | High | Functional | Sidebar and route wall disagree; pages linked but blocked | `app.tsx:75-283` vs `300-535` | Redirects, dead ends, unusable features | Derive both from one matrix | Roles model | S |
| FUN-02 | High | Functional | `/app/naughty-list` linked in nav and allow lists but no route/tree entry | `app.tsx:67,185,366,404,472,484`; `routeTree.gen.ts` | Guaranteed 404 for sales/admin | Implement the page or remove all references | — | S |
| ARC-01 | High | Architectural | Three procurement document stacks | `purchase-order.ts`, `goods-purchase-order.ts`, `purchase-invoice.ts`; 4 pages | Duplicate lifecycles, numbers, stock rules | One purchase aggregate | GRN, Tally, reports | S |
| DB-01 | High | Database/Redundancy | Supplier and Vendor are duplicate entities/pages | `supplier.ts`, `vendor.ts`; `app.vendors.tsx:81` | Split credit/exposure, duplicate records | Merge with migration | Purchase invoices, payments | S |
| WF-03 | High | Business logic | Task deep links can target pages the role cannot open | `lib/workflow-target.ts`, wall | Work cannot be completed from the queue | Align targets with permissions | AUTH-01 | S |
| WF-06 | High | Business logic | No compensation when a later step fails (dispatch/stock/task sequence) | `services/dispatch-stock.ts`, route handlers | Stock and documents diverge | Transaction or saga/retry | DB-04 | S |
| WF-07 | High | Business logic | Four payment paths mutate invoice balances differently | §2.4 of `08_WORKFLOW_AUDIT.md` | Incorrect outstanding, double payment | One payment ledger/service | DB-02 | S |
| API-05 | High | API | No idempotency on create/issue/payment | all POST routes | Duplicate documents/payments on retry | Idempotency key or conditional writes | DB-03 | S |
| DB-03 | High | Database | Document numbers use read-max + 1 with no atomic counter | `lib/doc-series.ts:39-58` | Duplicate invoice/SO numbers | Conditional counter item | — | S |
| DB-04 | High | Database | Multi-entity operations are not transactional | route handlers, services | Partial writes, orphan state | `TransactWriteItems` or saga | DB-05 | S |
| PERF-12 | High | Performance | List endpoints return entire entity sets; no pagination | `dynamodb.ts:readAllByEntityType`, `models/*.list` | Slow responses, memory, payload cost | Cursor pagination | UI tables | S |
| QUA-03 | High | Maintainability | No CI pipeline found | repo root | Regressions ship unchecked | Add CI (typecheck, tests, lint, build) | QUA-01 | S |
| PERF-01 | High | Performance | 3.5 MB single JS chunk | `frontend/dist/assets` | Slow first load | Route-level splitting | — | S |
| PERF-02 | High | Performance | No HTTP compression | `server.ts` | Large transfer | Add compression (static + API) | deploy config | S |
| WF-04 | High | Business logic | Workflow handoff failures are swallowed | `routes/index.ts:315-320` | Silent loss of tasks/notifications | Surface and retry | — | S |
| API-01 | Medium | API | No single naming contract (snake/camel both directions, re-camelisation) | `transform.ts`, `api-client.ts:8-28` | Fragile clients, new-endpoint errors | Typed DTO contract | API client | S |
| QUA-01 | Medium | Maintainability | Lint unusable: 61,491 problems | ESLint run | No quality gate | Format, then enable rules gradually | CI | T |
| DB-02 | Medium | Database/Finance | Money is IEEE-754 with per-module rounding | `lib/gst.ts`, `lib/purchase-returns.ts` | Rounding drift in totals | Integer paise/decimal type | WF-07 | S |
| DB-05 | Medium | Database | No foreign keys; deletes depend on incomplete cascade | `party-cascade.ts` | Orphan records | Soft delete + integrity checks | — | S |
| DB-06 | Medium | Database | `Debtor.list()` ignores clientId | `models/debtor.ts:75` | Wrong in any scoped mode | Apply scope | SEC-01 | S |
| DB-07 | Medium | Database | Amazon order TTL hard-coded 7 days vs configurable retention | `marketplace-amazon-order.ts:207` | Premature deletion | Derive TTL from config | — | S |
| DB-09 | Medium | Database | Three settlement representations | `goods-sales-order.ts:283`, `marketplace-settlement.ts`, `marketplace-amazon-settlement.ts` | Inconsistent payouts | One settlement entity | Marketplace | S |
| DB-10 | Medium | Architecture | Two demo mechanisms | `lib/demo-context.ts`, `lib/marketplace-demo-store.ts` | Confusing demo data | Keep one | Simulator | S |
| DB-13 | Medium | Database | Stock on-hand derivable from Product, StockMovement, StockLocation, allocations | models | Drift between views | One ledger as truth | Inventory | S |
| WF-01 | Medium | Business logic | Two workflow queues | `app.tasks.tsx`, `app.queue.tsx` | Conflicting queues | Retire legacy queue | Treasury landing | S |
| WF-02 | Medium | Business logic | Duplicate stage names (`checker`/`checker_approval`, `record_irn`/`record_irn_ewb`) | `routes/index.ts` stage strings | Badge/filter errors | Enum + migration | WF-01 | S |
| WF-05 | Medium | Business logic | Email sent inside state transition; SMTP failure after state change | `routes/index.ts:290-310` | Missing notifications | Outbox pattern | — | S |
| WF-08 | Medium | Business logic | Cancel/return semantics differ per document | dispatch/purchase/invoice models | Reversals inconsistent | Shared reversal rules | DB-04 | S |
| WF-10 | Medium | Operations | Schedulers have no distributed lock | `server.ts:264-284` | Duplicate reminders/sync | Leader election/lock | deployment | S |
| WF-11 | Medium | Business logic | Order TTL may delete an in-flight order | same as DB-07 | Lost workflow | Exempt linked orders | DB-07 | S |
| SEC-04 | Medium | Security | In-memory rate limits | `middleware/rate-limit.ts` | Limits multiply per instance | Redis/shared store | deployment | S |
| SEC-05 | Medium | Security | No session revocation | `middleware/auth.ts` | Stolen cookie valid 7 days | Token version/denylist | — | S |
| SEC-06 | Medium | Security/Functional | Uploads are user-folder-scoped but data is shared; colleagues cannot open documents | `routes/index.ts:11501-11530` | Broken invoice/GST attachments | Shared document ACL | SEC-01 | S |
| SEC-08 | Medium | Security/Functional | View-as is cosmetic; data scope ignores it; keeps manager roles | `routes/index.ts:100-142`, `roles.ts:62` | Misleading impersonation | Scope queries by target | SEC-01 | S |
| SEC-11 | Medium | Security | Tally reverse-import XML parser hardening unverified | `services/tally/*` | XXE/DoS risk | Review parser settings | — | R |
| SEC-09 | Medium | Security | 6-char password minimum, no MFA | `models/user.ts:18-20` | Weak accounts | Policy upgrade, MFA | onboarding | S |
| API-03 | Medium | API | No pagination contract | routes | Inconsistent list behaviour | Shared pagination | PERF-12 | S |
| API-06 | Medium | API | No runtime contract validation; client/server drift undetected | `docs/openapi` unused | Broken features | Generate/validate OpenAPI | CI | S |
| API-08 | Medium | Architecture | Amazon split across four routers | `routes/index.ts:11681-11697` | Duplicate order paths | Consolidate | ARC-01 | S |
| API-09 | Medium | Maintainability | 12,250-line router | `routes/index.ts` | Slow delivery, merge conflicts | Split by domain | CI | S |
| PERF-03 | Medium | Performance | Query defaults refetch on mount/focus; 10–16 queries per page | `router.tsx:6`, pages | Excess requests | Set staleTime, consolidate | — | S |
| PERF-13 | Medium | Performance | Uncapped Tally export | `dynamodb.ts:listAllByType` | Timeout/OOM on large data | Streaming export | — | S |
| PERF-14 | Medium | Performance | Command summary reads 5 entity types per request | `command-summary.service.ts:267-270` | Heavy dashboard | Precompute/materialise | — | S |
| PERF-16 | Medium | Performance | Startup recompute for all clients | `server.ts:recomputeAllForecastsOnStartup` | Slow readiness | Background queue | — | S |
| PERF-17 | Medium | Performance | Amazon sync every 5 min per process | `amazon-sync.service.ts` | Duplicate API calls | Lock | deployment | S |
| PERF-18 | Medium | Performance | N+1 lookups in routes (party/product/user per row) | route handlers | Slow large lists | Batch lookups | — | S |
| DUP-01 | Medium | Redundancy | Workbench tabs duplicate standalone pages; 4 finance routes are 6-line re-exports | `app.finance-*.tsx`, workbenches | Double maintenance | One component per document | AUTH-01 | S |
| DUP-02 | Medium | Redundancy | 2,000-line forecast engine duplicated frontend/backend | `*/lib/forecast-engine.ts` | Drift | Server as source of truth | API for preview | S |
| DUP-03 | Medium | Redundancy | Five marketplace dashboard layouts | routes/components | Inconsistent UX | Channel adapter | Marketplace | S |
| UX-01 | Medium | UI/UX | Inconsistent loading/empty/error states | pages | Confusing UI | Shared state components | — | S |
| UX-02 | Medium | Accessibility | Icon-only buttons often rely on `title`; no skip link; colour-only status | shell/pages | Accessibility gaps | Labels, contrast, focus | — | S |
| FUN-03 | Medium | Functional | Three orphan pages (expenses, accounting, balance sheet) are implemented but unreachable | nav/wall | Wasted features | Link or remove | AUTH-01 | S |
| FUN-04 | Medium | Functional | Invoice/note preview blocked for all non-admins | wall lists | Print preview broken for staff | Add preview routes | AUTH-01 | S |
| FUN-05 | Medium | Functional | Finance and procurement pages duplicate document actions with different labels | workbenches | User confusion | Unify | DUP-01 | S |
| SEC-07 | Low | Security | CORS localhost fallback if `CORS_ORIGIN` unset in production | `config.ts:51` | Misconfiguration risk | Fail closed in prod | deploy | S |
| SEC-10 | Low | Security | Audit log writes are best-effort | `models/audit-log.ts:30+` | Missing audit events | Retry/outbox/alerts | — | S |
| SEC-12 | Low | Security | Excel export not guarded against formula injection | `reports-export.ts`, `app.products.tsx` | CSV/Excel injection | Escape cells | — | S |
| API-04 | Low | API | Inconsistent status codes for validation errors | handlers | Harder clients | Standardise | — | S |
| PERF-07 | Low | Performance | `playwright-core` in production deps | `frontend/package.json:54` | Bundle/install bloat | Move to dev | — | S |
| PERF-08 | Low | Performance | `xlsx` shipped to the client | product/report exports | Bundle size | Server-side export | — | S |
| PERF-19 | Low | Performance | PDF regenerated every request | `lib/document-pdf.ts` | CPU cost | Cache by version | — | S |
| QUA-05 | Low | Testing | Tests also run from stale `dist` copy, duplicating a failure | `vitest` output | Noise | Exclude dist | CI | T |
| QUA-06 | Medium | Testing | Test depends on dispatch-from env config | `tally-empty-line-items.test.ts` | False failure | Fixture/defaults | — | T |
| DOC-01 | Low | Maintainability | 20+ root-level ad hoc reports, decks, build logs | repo root | Clutter, onboarding | Move to docs/archive | — | S |
| DB-12 | Info | Database | Denormalised snapshots are never reconciled | invoice/purchase models | Stale prints (by design) | Document the policy | — | S |
| DB-14 | Info | Database | No schema version field | all models | Hard migrations | Add `schemaVersion` | — | S |
| WF-09 | Low | UI/UX | Emails can be suppressed while tasks are still created, with no UI signal | `workflow-settings.ts` | Missed work | Add in-app notice | — | S |
| WF-12 | Medium | Security | Public approval token reuse depends on state checks only | `routes/index.ts:8432` | Replay risk | One-time token consumption | — | R |
| P-11 | Low | Functional | `/app/inventory` hidden but allowed | `app.tsx` comment | Confusing access | Decide | AUTH-01 | S |

## Fix order (dependencies first)

1. **SEC-01 / SEC-03 / SEC-02** — authorization. Everything else is secondary while the portfolio is public.
2. **FUN-01** — remove fabricated data. Cheap and high trust impact.
3. **AUTH-01 / FUN-02 / FUN-04** — one permission table fixing navigation and previews.
4. **DB-03 / API-05 / WF-07** — financial correctness.
5. **ARC-01 / DB-01 / DUP-01** — consolidation.
6. **PERF-01 / PERF-02 / PERF-03 / QUA-03** — delivery quality.

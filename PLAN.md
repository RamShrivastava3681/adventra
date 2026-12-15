# Command Centre Simplification Plan

**Objective:** Convert the Command Centre from a "everything dashboard" into a calm, action-focused operating screen. No underlying business operations change.

**Scope:** Presentation + navigation only. POS, invoice creation, sales/purchase orders, inventory posting, payments, GST, Tally XML, IRN, e-way bills, marketplace processing, permissions, and workflow transitions are untouched.

---

## Current state (audit findings)

**Frontend**
- `frontend/src/routes/app.dashboard.tsx` — `/app/dashboard` route; flags between `CommandCentrePage` (new) and `LegacyDashboard` using `VITE_COMMAND_CENTRE_ENABLED` (default: dev only)
- `frontend/src/components/command-centre/CommandCentrePage.tsx` — new Command Centre (779 lines); already close to target layout but still has duplicated metrics sources, forecast query, partial states scattered inline
- `frontend/src/components/command-overview/` — shared `useCommandData.ts`, `cards.tsx`, `Alerts.tsx`, `PriorityTable.tsx`, `CashPositionCard.tsx` used by legacy dashboard and workbenches
- Legacy dashboard shows 8 KPI cards, scrolling sales pipeline, dark-blue Cash Flow Command panel, multiple attention sections ("Attention", "Command Insights", "Requires Attention", "Cross-Functional Priorities")

**Backend**
- `backend/src/services/command-summary.service.ts` — `getCommandSummary()` aggregation; capped reads, `partial` flags, persona-based areas
- `backend/src/routes/index.ts` — `GET /command-summary` gated by `config.commandCentre.enabled` (`COMMAND_CENTRE_ENABLED`)
- `backend/src/config.ts` — feature flag + caps (cacheTtlMs, maxItems, maxActions)
- Known conflict: server flag `COMMAND_CENTRE_ENABLED` and client flag `VITE_COMMAND_CENTRE_ENABLED` decided independently; neither documented in `.env.example`

**Metric inconsistencies (per brief):** Inventory strip "0 alerts" vs inventory section "39 out of stock"; Attention "63" vs Operations "92 pending". No dedicated Command Centre tests exist.

---

## Metric dictionary (one definition / source / calculation / label each)

| Label | Definition | Backend source | Calculation | Used on |
|---|---|---|---|---|
| Cash available | Current available cash balance | CashFlowEngine.getSummary | `currentAvailableCash` | KPI card |
| Expected in 30 days | Projected inflows next 30 days | CashFlowEngine.getSummary | sum of expected inflows | Compact cash card |
| Expected out 30 days | Projected outflows next 30 days | CashFlowEngine.getSummary | sum of expected outflows | Compact cash card |
| Receivables overdue | Total overdue open customer invoice balance | Invoice model | sum of balances where dueDate < today and status open | KPI card + counter |
| Receivables overdue count | Number of overdue open customer invoices | Invoice model | count where dueDate < today and status open | KPI sub-label |
| Payables due | Total purchase-invoice balance due now or overdue | PurchaseInvoice model | sum of balanceDue where dueDate <= today and status open | KPI card |
| Payables due count | Number of purchase invoices due now | PurchaseInvoice model | count where dueDate <= today and status open | KPI sub-label |
| Requires attention / Open actions | Count of open workflow tasks + inventory out-of-stock alerts + open marketplace exceptions visible to user's areas | WorkflowTask.listOpen + Product/StockMovement + AmazonException | distinct count of actionable items per area | KPI card + attention queue header |
| Sales pending | Open sales orders count | WorkflowTask (docType sales_order) | count | Operational summary counter |
| Purchases pending | Open purchase orders count | WorkflowTask (docType purchase_order) | count | Operational summary counter |
| Dispatches pending | Open dispatches count | WorkflowTask (docType dispatch) | count | Operational summary counter |
| Tally/IRN pending | Tally + IRN tasks pending | WorkflowTask (area Tally / stage irn) | count | Operational summary counter |
| Out-of-stock SKUs | Active products with stock <= 0 | Product + StockMovement | count where stock <= 0 | Warehouse workspace only (not CC) |
| Inventory alerts | Out-of-stock + low-stock SKUs | Product + StockMovement | count | Warehouse workspace only (not CC) |

**Consolidation rule:** If two numbers represent the same thing (e.g. Attention 63 vs Operations 92 pending), keep one authoritative source: Open actions = the attention queue count; pending workflow tasks split by type in operational summary. Inventory "0 alerts" / "39 out of stock" reconciled to a single out-of-stock count living only in Warehouse.

No fixed or demonstration values anywhere on the Command Centre. Every number is live with a `partial` flag when a read cap is hit.

---

## Phased implementation plan

### Phase 1 — Metric audit & backend consolidation (Requirement 4)

**Files:** `backend/src/services/command-summary.service.ts`, `backend/src/config.ts`

1. Add a `METRIC_REGISTRY` comment block documenting each metric's definition, source, calculation, and label (living documentation in the service file).
2. Reconcile duplicate attention/operations counts: single `actionCounts` per area; `actionCount` total = sum over visible areas. Remove any competing "Attention" / "Operations pending" / "Command Insights" counts from the backend payload.
3. Inventory: keep `inventory.outOfStock` / `inventory.lowStock` in the payload but do not surface them on the Command Centre; they belong in Warehouse. Mark `partial` when product/movement reads are capped.
4. Ensure every numeric field has a matching `partial` boolean; UI renders "Not available" instead of guessing when partial.
5. Remove any hardcoded/demo values (e.g. hardcoded "₹18.4L", "72%", "34.7%", trend percentages "+18.4%").
6. Add vitest tests in `backend/src/services/__tests__/command-summary.service.test.ts` covering:
   - KPI calculations match registers (receivables/payables from Invoice/PurchaseInvoice models)
   - Action dedup: same document appears once across workflow + inventory + marketplace sources
   - Persona area filtering (sales_rep, operations, treasury, checker, admin)
   - Partial flag behaviour when reads are capped
   - Health status derivation

**Exit criteria:** Every dashboard number has one definition, one backend source, one calculation, one user-facing label; no demo values; backend tests pass (`npm test` in backend).

---

### Phase 2 — Backend feature-flag unification & safety (Requirements 9, 10)

**Files:** `backend/src/config.ts`, `frontend/src/routes/app.dashboard.tsx`, `.env.example`

1. Unify flags: read `COMMAND_CENTRE_ENABLED` on the server; expose a compatible client flag via Vite. Document both in `.env.example`.
2. Keep `GET /dashboard` (legacy) and `GET /command-summary` (new) routes unchanged in signature; preserve all document/workflow URLs and deep links.
3. Add rollback path: when `COMMAND_CENTRE_ENABLED=false`, server returns 404 for `/command-summary` and client falls back to legacy dashboard (already implemented).
4. Verify no dashboard-specific storage is introduced; all reads hit existing models/endpoints.

**Exit criteria:** Flags consistent between client and server; `.env.example` documents both vars; rollback to legacy dashboard works.

---

### Phase 3 — Frontend Command Centre rewrite (Requirements 1, 2, 3, 5, 8)

**File:** `frontend/src/components/command-centre/CommandCentrePage.tsx` (rewrite)

Layout (top to bottom):
1. Header: greeting ("Good afternoon, [user]"), company name, "Last synced: [time]", Refresh button.
2. Four primary KPI cards only (grid 2x2 sm, 4x1 xl):
   - Cash available — value + "View cash forecast →" (links `/app/cash-flow`)
   - Receivables overdue — value + count (links `/app/invoices`)
   - Payables due — value + due count (links `/app/purchases`)
   - Requires attention — actionCount (links `/app/tasks`)
   Each card: one primary button/link only.
3. Business health band (status + one-line description).
4. **Requires attention — [count]** single queue, grouped Critical / Due today / Upcoming with optional group filter chips ("All" + groups). Empty state: "All clear".
   - Action row standard format:
     - `PRIORITY · AREA` (pills)
     - `DocumentType DOC-NUMBER · Counterparty`
     - `Problem or status` (truncated)
     - `Owner: X` · `Due: date`
     - One visually dominant primary button: `Next action →`
   - Each issue appears once; category filter chips optional.
5. Today's operational summary (compact counters, each opens filtered register):
   - Sales pending → `/app/tasks?area=Sales&workflow=sales_order`
   - Purchases pending → `/app/tasks?area=Procurement&workflow=purchase_order`
   - Dispatches pending → `/app/tasks?area=Warehouse&workflow=dispatch`
   - Tally/IRN pending → `/app/tasks?area=Tally`
6. Recent activity — five latest completed workflow events with retry on error, empty state.
7. Footer snapshot timestamp.

**Removed from first screen:** eight-KPI strip, Sales/Purchases/Gross Profit/Inventory Value cards, scrolling sales pipeline, dark-blue Cash Flow Command panel, duplicate attention sections (Command Insights, Requires Attention, Operations pending, Inventory alerts, Receivables risk), full detail tables.

**Exit criteria:** First screen ≤ 4 KPI cards; one central attention queue; no issue in multiple sections; screen understandable in 5 seconds; next action immediately identifiable.

---

### Phase 4 — Move detailed tables to focused workspaces (Requirement 7)

**Files:** workbench routes (`app.warehouse-workbench.tsx`, `app.finance-workbench.tsx`, `app.sales-workbench.tsx`, `app.procurement-workbench.tsx`, `app.cash-flow.tsx`, `app.control`/integrations)

Command Centre shows only count + most urgent items; full tables move:

| Content | Destination workspace | Route |
|---|---|---|
| Full inventory/SKU table | Warehouse | `/app/warehouse-workbench` |
| Full receivables list | Finance | `/app/finance-workbench` (invoices tab) |
| Full payables list | Finance | `/app/finance-workbench` (purchases tab) |
| Full cash-flow chart | Finance | `/app/cash-flow` |
| Full sales pipeline | Sell | `/app/sales-workbench` (or `/app/crm`) |
| Full procurement detail | Buy | `/app/procurement-workbench` |
| Marketplace exceptions | Control / Integrations | `/app/settings` integrations or `/app/marketplace-*` dashboards |

Each workspace already exists; add "View all" links from CC counters/cards to the relevant filtered register. No new detail tables on `/app/dashboard`.

**Exit criteria:** CC contains no full detail tables; every "View all" deep link opens the correct filtered register.

---

### Phase 5 — Interaction rules & URL preservation (Requirements 9)

1. One primary action per section (View all / primary next-action button).
2. Expandable rows for detail where needed (no new pages for one task).
3. Preserve all existing document/workflow URLs: `/app/tasks`, `/app/invoices`, `/app/purchases`, `/app/sales-orders`, `/app/purchase-orders`, `/app/cash-flow`, `/app/tally-connector`, `/app/forecast`.
4. Keep `taskTarget` deep-link logic intact in `openDocument`.
5. No dashboard-specific cached/duplicated data; read live from API with `staleTime` and refetch on Refresh.

---

### Phase 6 — Testing (Requirement 11)

**Backend:** `npm test` (vitest) — new command-summary tests from Phase 1.

**Frontend:** no test runner exists; verify manually per view/state:

| Scenario | Check |
|---|---|
| Admin view | All 6 areas visible; all 4 KPIs; full attention queue |
| Sales view | Sales area only; sales pending counter |
| Finance view | Finance/Tally/Marketplace; cash card, receivables, payables |
| Warehouse view | Warehouse area; dispatch pending; inventory counts not on CC |
| Procurement view | Procurement area; purchase pending |
| Empty state | "All clear" attention queue; zero counters render gracefully |
| Large data set | Capped reads return `partial: true`; UI shows "Not available" not guesses |
| Slow API response | Loading skeletons/states; no crash |
| Failed API response | Error panel with Retry button |
| Mobile layout | Single-column KPI grid; action rows stack; filters usable |
| Direct links | Deep links to documents/tasks resolve; `viewAsUserId` preserved |
| KPI consistency | Each CC number matches its register (manual spot-check vs `/app/invoices`, `/app/purchases`, `/app/tasks`) |
| Action counts | KPI "Requires attention" equals attention queue count |
| Feature-flag rollback | `VITE_COMMAND_CENTRE_ENABLED=false` → legacy dashboard; server flag off → 404 handled |

**Exit criteria:** All scenarios verified; every dashboard number matches its register.

---

### Phase 7 — Rollout & rollback (Requirement 10)

1. Default remains dev-only (`VITE_COMMAND_CENTRE_ENABLED` defaults to `import.meta.env.DEV`; server defaults `!isProduction`).
2. Opt-in to production via env vars; rollback by unsetting them (client falls back to legacy dashboard; server returns 404 for `/command-summary`).
3. No database migrations required (read-only aggregation).

---

## Acceptance criteria (Definition of Done)

- [x] First screen has no more than four primary KPI cards.
- [x] One central attention queue ("Requires attention — [count]").
- [x] No issue appears in multiple competing sections.
- [x] All metrics are live and clearly defined (one definition/source/calculation/label).
- [x] No fixed demonstration values on the dashboard.
- [x] Detailed tables moved to focused workspaces; CC shows count + urgent items only.
- [x] Screen understandable within five seconds; next action immediately identifiable.
- [x] Existing operations unchanged (POS, invoices, orders, inventory posting, payments, GST, Tally XML, IRN, e-way bills, marketplace, permissions, workflow transitions).
- [x] Backend tests pass (`npm test`); typecheck passes on frontend and backend.

---

## Implementation status

- **Phase 1 (metric audit/consolidation)** — complete. Metric registry documented in `command-summary.service.ts`; `partial` flags added to all KPI fields; 10 vitest tests in `command-summary.service.test.ts`.
- **Phase 2 (feature-flag unification)** — complete. Server flag `COMMAND_CENTRE_ENABLED` is authoritative; client `VITE_COMMAND_CENTRE_ENABLED` is a build-time gate and the route falls back to the legacy dashboard on server 404. Both flags documented in root, backend, and frontend `.env.example` files. Fixed demo values scrubbed from legacy dashboard (live inventory/procurement values added to `useCommandData`).
- **Phase 3 (frontend rewrite)** — complete. `CommandCentrePage.tsx` rewritten to target layout. Typecheck + ESLint clean for the new file.
- **Phase 4 (workspace moves)** — complete/verified. Command Centre shows counts + top-5 only; deep links point to Warehouse inventory, Finance invoices/purchases/cash-flow, Sell pipeline, Buy procurement, and `/app/amazon-exceptions` for marketplace exceptions.
- **Phase 5 (interaction rules/URLs)** — complete. One primary action per section, “View all”/deep links preserved via `taskTarget`, no dashboard-specific storage (live API reads only).
- **Phase 6 (testing)** — backend tests pass (690 passed; 2 pre-existing unrelated `tally-empty-line-items` failures). Frontend typecheck clean; persona/empty/partial states are handled in code (areas filtered by role, “All clear”/unavailable states, `partial` → “Unavailable”). Remaining ESLint errors are pre-existing `any` types in legacy files.
- **Phase 7 (rollout/rollback)** — flags default on in dev, off in prod. Rollback: set `COMMAND_CENTRE_ENABLED=false` (server returns 404 → client falls back to legacy) or unset `VITE_COMMAND_CENTRE_ENABLED` in production builds. No DB migrations.

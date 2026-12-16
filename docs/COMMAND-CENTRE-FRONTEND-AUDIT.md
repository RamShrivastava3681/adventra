# Command Centre Frontend Audit

## Scope and method

Read-only inspection of the frontend route, both dashboard implementations, their data hooks and shared components, relevant register navigation/search contracts, the frontend API client, and the existing command-summary response contract. Backend files were consulted only to verify the existing read-only API shape; no backend changes are in scope.

## Architecture map

```text
TanStack Router: routes/app.dashboard.tsx
  └─ DashboardRoute
      ├─ VITE_COMMAND_CENTRE_ENABLED + GET /command-summary succeeds
      │   └─ components/command-centre/CommandCentrePage.tsx
      │       ├─ useCommandSummary → api.commandSummary.get
      │       ├─ cashFlow.forecast.get (Finance-visible users)
      │       ├─ workflowTasks.list({ status: "done" }) (recent activity)
      │       ├─ PageHeader / useAuth
      │       └─ taskTarget → existing workflow deep links
      └─ feature disabled or summary endpoint returns 404
          └─ LegacyDashboard → useCommandData
              ├─ 16 independent React Query endpoint subscriptions
              ├─ frontend aggregations for finance, inventory, alerts and sales
              └─ PriorityTable
```

The route and `CommandCentrePage` both observe the same `useCommandSummary` query key and options. React Query shares the cached query; the two observers are not separate sources of truth. The legacy dashboard is a distinct fallback and is not rendered together with the new page.

## Component inventory

| Component / file | Purpose, data and state | Interactions, visibility and dependencies | Audit result |
|---|---|---|---|
| `DashboardRoute` — `frontend/src/routes/app.dashboard.tsx` | Selects the enabled or legacy dashboard based on the Vite flag and server 404 response. | Uses the shared command-summary query. No local UI state. | Keep the compatibility fallback; redesign its presentation rather than removing the feature-flag behavior. |
| `CommandCentrePage` — `frontend/src/components/command-centre/CommandCentrePage.tsx` | Renders greeting, four role-aware KPIs, health, attention queue, operational counts and recent completed workflow tasks. Local state is the attention time-group filter. | Uses summary visibility from the authenticated API response; primary actions use `taskTarget`; KPI and workspace links target existing routes. | Good current foundation. Has no sales pipeline strip. Recent activity is sorted oldest-first and mutates the query result array. |
| `LegacyDashboard` — `frontend/src/routes/app.dashboard.tsx` | Renders the older dashboard using `useCommandData`, including cash, receivables, payables, sales, procurement, inventory and workflow data. Local state selects a tab. | Role-gates several priorities and links to existing workspaces. | Fallback contains static health claims, a fabricated chart, repeated metrics/action surfaces, detailed inventory rows and controls without handlers. |
| `useCommandSummary` — `frontend/src/hooks/useCommandSummary.ts` | Shared query for the backend summary; cache key includes area and limit, 20-second stale time, 60-second refresh. | Called by route and enabled page. | Reuse; backend response provides role scope, partial flags, KPIs and ordered/deduplicated actions. |
| `useCommandData` — `frontend/src/components/command-overview/useCommandData.ts` | Legacy query/aggregation hook for 16 endpoint families, including finance, inventory, workflow, alerts and sales/purchase records. | Used only by the legacy route. | Broadly over-fetches for a dashboard fallback and duplicates business information already summarized by the command-summary API. Avoid using it from the enabled page. |
| `PriorityTable` — `frontend/src/components/command-overview/PriorityTable.tsx` | Table presentation for `PriorityRow[]`, loading and empty states. | Used only by `LegacyDashboard`; links to existing task destinations. | Duplicates the enabled page's attention queue. |
| `InventoryAlerts` / `OperationalAlertsList` — `frontend/src/components/command-overview/Alerts.tsx` | Loading, empty and list presentations for legacy inventory and operational alerts. | No current dashboard call sites found. Links to product/alert routes. | Not part of the active dashboard tree. |
| `CashPositionCard` — `frontend/src/components/command-overview/CashPositionCard.tsx` | Forecast chart with local daily/weekly/monthly state and its own forecast query. | No current dashboard call sites found; links users to the Cash workspace through chart messaging. | Not part of the active dashboard tree; avoid adding it to the Command Centre. |
| `KpiCard`, `SectionCard`, `TabBar`, formatters and small badges — `frontend/src/components/command-overview/cards.tsx` | Shared legacy presentation helpers and `COMMAND_TABS`. | No current dashboard call sites found. | Not part of the active dashboard tree; avoid duplicate component systems. |
| `PageHeader` — `frontend/src/components/ledger-ui.tsx` | Shared sticky title, eyebrow, icon, description and actions. | Used by the enabled page; refresh and navigation actions are supplied by the page. | Reuse. |
| `taskTarget` — `frontend/src/lib/workflow-target.ts` | Maps workflow document/stage/linked documents to existing register routes and deep-link search parameters. | Used by Action Centre and Command Centre. | Reuse; preserves document URLs and special IRN/Tally/GRN handling. |
| `useAuth` — `frontend/src/lib/auth-context.tsx` | Supplies current user/role data. | Legacy route performs role checks; enabled page relies on API-provided `visibleAreas`. | Preserve the existing permission model; do not infer access from display labels. |

No Command Centre-specific frontend test files were found in the inspected source tree.

## API consumption and data consistency

### Enabled page

- `GET /command-summary?limit=50` is the authoritative source for health, visible areas, cash/receivable/payable KPIs, pending-operation counts and prioritized actions.
- The existing backend summary marks incomplete sources as `partial`; the enabled UI shows unavailable states instead of manufacturing financial values.
- Backend actions are sorted by criticality/due date and deduplicated by area, document type, document ID and stage. Inventory and marketplace exception actions are included in that same list.
- Finance users also request the existing daily cash-flow forecast for the 30-day inflow/outflow display.
- Recent activity uses existing completed workflow-task records. No richer activity/event feed is consumed here.
- The summary contract does not expose per-stage sales pipeline counters or paid-invoice count. Existing frontend order, dispatch and invoice list APIs expose those records; these can be consumed without changing the backend contract.

### Legacy fallback

`useCommandData` independently queries cash accounts/summary/forecast, invoices, purchase invoices, debtors, suppliers/vendors, sales orders, purchase orders, dispatches, receipts, workflow tasks, alerts, products, stock movements and forecast variables. It also recomputes cash, ageing, inventory, priorities and alert totals in the browser. The legacy screen combines those results with static values. This creates a second dashboard data/calculation path and more requests than the enabled dashboard.

### Findings

- Legacy `attentionCount` adds priorities, overdue receivables, overdue payables and out-of-stock items. Those sources can describe the same underlying issue; this is not equivalent to the enabled API's distinct-action count.
- Legacy mock chart values, “System Healthy” text, health strip and several “—” values are not live authoritative results.
- The old sales pipeline has placeholder stages, including Paid; it must not be used as evidence for those counts.
- The enabled summary currently has four primary cards, but Finance-area cards are intentionally hidden for users without Finance visibility.
- The enabled action queue currently groups the server's first five rows before filtering by time group. A category filter should be applied before limiting rows so it does not hide matching actions.
- `workflowTasks.list({ status: "done" })` returns completed task data; the client currently sorts timestamps ascending, so the first five are not the latest five.

## Interaction and navigation audit

- Enabled KPIs navigate to Cash Flow, Invoices, Purchases and Tasks. The attention rows reuse `taskTarget`, including deep links for invoice IRN/UTR, GRN creation, purchase documents and marketplace tasks.
- Operational summary links use `/app/tasks` search parameters. The task route validates and applies `area` and `workflow`.
- Sales order register currently accepts only `new` and `soId` search parameters. Invoice register accepts `createFromSo`, `utrFor`, `irnFor` and `view`; it has no status filter parameter. Dispatch `initialStatus` is a create-flow value, not a list filter.
- Legacy `Reorder`, `Filter`, Settings, and performance-period controls have no working handlers. The old attention queue and cross-functional priorities repeat similar task information.
- The enabled attention filters support All/Critical/Due today/Upcoming but do not offer a business-area filter.

## Redundancy and component consolidation plan

1. Keep one primary Command Centre implementation with the existing enabled/fallback gate intact.
2. Keep the enabled backend summary as the single source for the role-aware KPIs, health and attention queue.
3. Keep the legacy fallback only as a compact presentation of its existing live data; remove repeated registers, static insights and fabricated chart content without deleting the actual Sales, Finance, Warehouse or Procurement workspaces.
4. Present sales pipeline stages as compact counters using existing order/invoice/dispatch APIs; do not duplicate full tables or charts.
5. Retain the single `taskTarget` navigation mapper and the existing workspaces as the home for detailed registers.
6. Do not promote unused `command-overview` chart, alert or card components into the active page. Leave unrelated reusable components untouched unless they have an active call site that needs a direct change.

## Responsive, accessibility and performance audit

- Enabled content uses responsive KPI grids, flex-wrapped filters/actions and min-width constrained action rows. The new page does not render detailed tables.
- Legacy pipeline uses a fixed `min-w-[700px]` horizontally scrolling strip; the legacy inventory table has no local overflow wrapper. Its multi-column cards and dense content need responsive replacement.
- Enabled controls have accessible labels/pressed state for time filters and semantic buttons/links; attention actions are keyboard-operable. The area filter should also have an accessible label and focus state.
- The recent-activity sort mutates React Query's cached array. Copy before sorting and sort newest-first.
- The enabled page uses one summary query plus forecast/activity queries. The legacy hook starts 16 query families and computes large product/stock aggregations even though much of that information should stay in the dedicated workspaces.
- No command-page subscriptions or event listeners were found. Memoization is already used around derived collections; avoid adding memoization to trivial values.

## Audit conclusion and implementation boundaries

The existing enabled Command Centre already supplies most requested executive behavior and preserves workflow navigation. The focused frontend work is to add the missing compact sales counters and their real register filters, add an area filter to the action queue, correct recent-activity ordering without mutating cached data, and bring the legacy fallback in line with the no-mock/no-duplicate presentation requirement. Existing backend calculations, role scopes, endpoints, authentication, and transactional workflows remain unchanged.

The recent activity source is limited to completed workflow tasks, so it cannot show non-workflow events unless an existing frontend-consumable activity source is found. The “Paid” counter will use the existing invoice records/status and the invoice register's status filter; no synthetic counts will be shown on API failure.

## Implementation outcome

- Added compact sales-pipeline counters for orders, confirmed orders, ready-to-dispatch work, invoices and paid invoices. Their links use supported sales-order pipeline filters and the invoice status filter.
- Added work-area filtering to the attention queue, corrected recent activity to newest-first using a copied array, and clarified the 30-day cash-forecast values.
- Replaced the legacy dashboard's repeated, static and mock-data sections with a compact live-data fallback. API failures are presented as unavailable, and the feature-flag/404 compatibility gate and existing workspace navigation remain intact.
- Removed the separate “Business health unavailable” banner from the fallback dashboard.
- Removed the fallback-only “Requires attention” KPI and section, which could only display unavailable workflow data; the enabled Command Centre retains its live attention queue.
- Reduced the legacy fallback hook to the eight data families it still displays; inventory, suppliers, purchase orders, debtors, stock movement, and alert aggregations remain in their dedicated workspaces.
- Procurement workbench presentation and KPI cards were also refined separately: active purchase orders, open supplier invoices, proformas and suppliers link to their registers.
- No backend files, API contracts, role scopes or transactional workflows were changed.

Validation: frontend typecheck and production build pass. ESLint passes for the Command Centre page, pipeline counter, fallback hook and dashboard route. The legacy register/workbench files still report existing explicit-`any`, Prettier/EOL and hook/Fast Refresh diagnostics; mass-formatting those files was avoided to keep the changes focused. A browser check reached the public landing page, but `/auth/me` returned HTTP 500, so authenticated responsive-page verification was unavailable.

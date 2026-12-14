# 13 — Recommended Refactoring Roadmap

This is a plan only. No code was changed.

The order is chosen by risk, not by visibility. Steps 1–3 remove an existential security exposure and restore trust in the dashboard. Steps 4–6 fix money and workflow correctness. Consolidation comes last, because it touches the most code and depends on the permission model.

---

## Phase 0 — Containment (days, configuration and small code changes)

| Goal | Action | Files likely affected | Risk |
|---|---|---|---|
| Stop open registration | Disable public signup or restrict it to invited emails | `routes/index.ts:358`, `models/user.ts`, `routes/auth.tsx` | Onboarding breaks unless invitations exist |
| Audit current accounts | List all `client`-role users and remove unintended ones | `models/user.ts` | Low |
| Confirm deployment settings | Ensure `JWT_SECRET`, `CORS_ORIGIN`, `ADMIN_EMAIL`, `SUPER_ADMIN_EMAIL` are set | `config.ts`, deployment env | Low |
| Restrict API access | Network allowlist until authorization is fixed | deployment | Low |
| Enable compression | Add HTTP compression for API and static assets | `server.ts`, nginx | Low |

**Exit criteria:** `POST /api/auth/signup` is no longer publicly usable; no unknown `client` accounts; production settings verified.

---

## Phase 1 — Authorization and navigation (1–2 weeks)

### 1.1 One permission model

Create a single module, for example `shared/permissions.ts`, that defines:

- roles;
- resources and actions (`invoice:create`, `payment:record`, `product:delete`, …);
- route → permission mapping;
- sidebar → permission mapping.

Both the frontend wall and the sidebar must read this module. The backend must enforce the same actions.

**Files:** `frontend/src/routes/app.tsx` (replace `buildNavSections` + wall arrays), `backend/src/middleware/roles.ts`, `backend/src/routes/index.ts`.

**Do not** rely on the UI to hide actions. The server is the boundary.

### 1.2 Scope policy

Replace the stubs:

```ts
isStaffAccount() -> boolean   // real membership check
effectiveListScope() -> string | undefined  // real tenant id
```

Every model list/get must apply the scope. Add `tenantId` to new records and backfill existing ones.

**Dependencies:** SEC-01 fix; User model; all models.

### 1.3 Apply guards

Work through `audit/06_API_INVENTORY.md` and add a guard to every mutation. Start with the 20 highest-impact endpoints:

- products create/update/delete
- catalogue settings
- stock movements and transfers
- debtors, suppliers, vendors, transporters
- invoices create/issue/IRN
- payments and payment receipts
- purchase invoices/orders
- admin/audit endpoints (already guarded)

**Exit criteria:**

- a matrix test runs one request per role per mutation and asserts 200/403;
- no sidebar item leads to a redirect;
- `/app/naughty-list` either exists or is removed everywhere;
- invoice/note preview works for the roles that create them.

---

## Phase 2 — Truth in the dashboard (days)

- Remove the fabricated constants from `LegacyDashboard`, or delete the legacy branch.
- Make the new Command Centre the only dashboard for all roles.
- Align the client and server feature flags (`VITE_COMMAND_CENTRE_ENABLED` vs `COMMAND_CENTRE_ENABLED`).
- Add a visible "as of" timestamp and a "partial data" state for every KPI.

**Files:** `app.dashboard.tsx`, `components/command-centre/*`, `hooks/useCommandSummary.ts`, `config.ts`.

**Exit criteria:** no hard-coded business figure remains in any dashboard component; a test or review checklist confirms every KPI has an API source.

---

## Phase 3 — Financial correctness (2–3 weeks)

1. **Document numbers:** conditional counter item per series and FY (`UpdateItem` with `ADD`), or a transactional insert that fails on duplicate.
2. **Idempotency:** accept an idempotency key on create/issue/payment endpoints and store the result.
3. **One payment ledger:** define a `Payment` aggregate that records allocations; derive invoice paid/outstanding from it in one place. Migrate `PaymentReceipt`, `BulkPayment` and direct invoice payments to write it.
4. **Money type:** decide on integer paise at rest, or a decimal library. If this is too large, at least centralise rounding and forbid raw arithmetic in routes.
5. **Transactions:** wrap dispatch + stock debit + task + timeline in a transaction or a compensating saga.

**Dependencies:** `models/invoice.ts`, `purchase-invoice.ts`, `payment-receipt.ts`, `bulk-payment.ts`, `services/dispatch-stock.ts`, `lib/doc-series.ts`, `lib/gst.ts`.

**Exit criteria:** concurrency test creates 20 documents in parallel with no duplicate number; retry test creates one payment, not two; dispatch failure leaves no partial stock change.

---

## Phase 4 — Consolidation (4–8 weeks, staged)

### 4.1 Supplier / Vendor

1. Choose `Supplier` as the master.
2. Map Vendor fields to Supplier.
3. Migrate `vendorId` references on purchase invoices and bulk payments.
4. Redirect `/app/vendors` to `/app/suppliers`, then remove the page and API.

**Risk:** existing `vendorId` values, bank details, payment history.

### 4.2 Procurement

1. Document the intended lifecycle in one diagram.
2. Choose `GoodsPurchaseOrder + GoodsReceipt + PurchaseInvoice` as the target.
3. Map legacy `PurchaseOrder` (proforma) either to a `Proforma` entity or to `GoodsSalesOrder`/`GoodsPurchaseOrder` with a type flag.
4. Migrate open documents, then retire the unused endpoints and pages.

**Risk:** this is the largest change. Do it only after Phases 1–3. Keep read-only compatibility for historical documents.

### 4.3 Workflow

1. Make `WorkflowTask` the only queue.
2. Map document statuses to a shared enum.
3. Retire `/app/queue` after treasury's landing page is moved.
4. Add an outbox for emails so state changes and notifications are consistent.

### 4.4 Marketplace

1. Define one adapter interface per channel (orders, inventory, returns, settlements).
2. Make `ChannelDashboard` the single UI; keep channel-specific panels as extensions.
3. Choose one demo mechanism.
4. Decide whether Amazon keeps its separate routers or moves behind the adapter.

---

## Phase 5 — Delivery quality (ongoing, start in parallel with Phase 1)

| Item | Action | Exit criteria |
|---|---|---|
| CI | Add pipeline: install, typecheck, test, lint, build | Pipeline blocks merges |
| Lint | Run Prettier once, then enable `no-explicit-any` as warning and ratchet | Problem count trends down |
| Tests | Exclude `dist` from Vitest; fix env-dependent test | 100% pass, no duplicate run |
| Frontend tests | Add Vitest config for `forecast-engine.tests.ts` | `npm test` works |
| API contract | Generate OpenAPI from routes or a schema; validate the client | Contract check in CI |
| Pagination | Add cursor pagination to the largest list endpoints | Payloads bounded |
| Bundle | Route-level code splitting; remove `playwright-core` from prod deps | Measured bundle reduction |
| Observability | Add request timing and error-rate dashboards | Slow endpoints known |

---

## Phase 6 — Deeper structural work (after the above)

- Split `routes/index.ts` by domain (`routes/sales.ts`, `routes/purchase.ts`, `routes/inventory.ts`, `routes/finance.ts`, …).
- Move business rules out of route handlers into services.
- Introduce a shared validation schema layer (Zod) for every mutation.
- Introduce a typed API client generated from the schema.
- Add migrations tooling and a `schemaVersion` on records.
- Replace the duplicated forecast engine with one server implementation and a preview endpoint.

---

## Sequencing and dependencies

```
Phase 0 (containment)
   |
Phase 1 (permissions + scope) ──┬── Phase 2 (dashboard truth)
   |                            └── Phase 5 (CI, lint) starts here
Phase 3 (money correctness)
   |
Phase 4 (consolidation: supplier → procurement → workflow → marketplace)
   |
Phase 6 (structure)
```

- Do not start Phase 4 before Phase 1. Consolidation without permissions will preserve the exposure in fewer modules.
- Do not start Phase 3 payment work without deciding the money representation.
- Phase 2 can run in parallel with Phase 1 and is the cheapest trust win.

---

## What "done" looks like

1. A new visitor cannot see business data.
2. Every sidebar item opens a page the role can use.
3. No dashboard shows a number without a data source.
4. Two concurrent invoice creations cannot share a number.
5. A payment is recorded once, in one ledger, and all screens agree.
6. A failed dispatch cannot leave stock debited.
7. There is one supplier master and one procurement lifecycle.
8. CI blocks a change that fails typecheck, tests or build.
9. The bundle and API payloads are measured, not guessed.

---

## Out of scope for this audit

- Implementation of any fix.
- Production load testing.
- Penetration testing.
- Legal/compliance review of GST/e-invoice/e-Way Bill behaviour.
- Verification that the deployed environment matches this repository.

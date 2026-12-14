# 05 — Variable and State Inventory

## 1. Frontend state categories

| Category | Where | Examples | Source of truth |
|---|---|---|---|
| Auth/session | `lib/auth-context.tsx` | `user`, `roles`, `loading` | `GET /auth/me` |
| Server data | TanStack Query | one key per page, e.g. `["debtors"]`, `["sidebar-open-tasks"]` | API |
| Form state | page-local `useState` | `f`, `lines`, `docs`, `open`, `editing` | user input |
| Draft state | `lib/form-draft.tsx` | localStorage key `adventra:draft:v1:<key>` + optional server row | browser |
| UI state | page-local | `search`, `tab`, `filter`, `page` | user input |
| URL state | TanStack Router search | `viewAsUserId` | browser URL |
| Theme | `lib/theme.tsx` | `theme` (`light`/`dark`) | localStorage |
| Sidebar | `app.tsx` | `collapsed`, `mobileOpen` | localStorage / memory |
| View-as | `lib/view-as.ts` | `viewAsUserId` | URL query |
| Demo state | `lib/marketplace-demo-store.ts` | fixtures, `isDemo` flags | module memory + demo tenant |

### 1.1 Duplicated or conflicting state

| Concept | Representations | Conflict |
|---|---|---|
| Signed-in roles | `roles` in context; `user.roles`; JWT claim; DB `User.roles`; `viewAsTarget.roles` | Four sources. `authMiddleware` deliberately uses DB roles; the client uses context; view-as overrides with target roles. They can diverge for one render after a role change. |
| Customer | `debtor`, `customer`, `party`, `buyer` | Route and API names differ per module. Data key is `debtorId` in invoices, `customerId` in sales orders, `vendorId` in some purchase records. |
| Supplier | `supplier` and `vendor` | Two entities, two API namespaces, two pages, same UI title. |
| Document status | free strings across models | `draft`, `pending`, `pending_checker`, `checker_pending`, `awaiting_approval`, `approved`, `confirmed`, `dispatched`, `delivered`, `cancelled`, `reversed`, `closed`, … No shared enum. |
| Outstanding balance | `Invoice.amountReceived`, `PaymentReceipt` allocations, `BulkPayment` rows, computed `outstanding` in reports | Recomputed in at least three modules. |
| Stock on hand | `StockMovement` sum, `StockLocation` summary, marketplace allocation reserved qty | Three derived views; no single ledger guarantee. |
| Company/contact name | `companyName` vs `company_name`; `contactName` vs `contact_name` | Both forms are handled in `auth-context.tsx:57-60` and in view-as rendering. |
| Workflow queue | `WorkflowTask` rows; document status fields; `/app/queue` legacy list | Two queues, different filters and labels. |
| Command Centre | `commandSummary` (new) and `useCommandData` (legacy) | Two data models for the same dashboard. |
| Demo data | backend demo tenant (`isDemoData`) and `marketplace-demo-store.ts` fixtures | Two separate demo mechanisms. |

### 1.2 Unused / stale state

- `search`/`filter` state exists on pages that do not use it (e.g. some workbench tabs).
- `sellerAllowed` array in `app.tsx:475-484` is defined but never referenced in the redirect chain.
- `adminQuickAllowed` is defined but unused.
- `NAUGHTY_LIST_ITEMS`, `DEBTORS_ITEMS`, `QUICK_SUPPLIER_ITEMS`, `QUICK_DEBTOR_ITEMS` are exported/declared but not used to build sections.
- `viewAsTarget` query is enabled only when `viewAsUserId` exists; when the query fails, `effectiveRoles` becomes `[]` and the sidebar silently collapses to Dashboard + Action Centre.
- `openTasks` badge logic compares `owner_role`, `stage`, `doc_status`, `status` with substring matching, so a stage named `pending_review` matches both "checker" and "pending" checks depending on array order.

### 1.3 Race conditions and stale state

| Risk | Evidence | Impact |
|---|---|---|
| Auth check ordering | `checkSeq` monotonic guard in `auth-context.tsx:50-83` | Handled |
| Document numbers | read-max-then-add in `lib/doc-series.ts:39-58` | Duplicate numbers under concurrency |
| Stock debit | sequential writes in `services/dispatch-stock.ts`; no transaction across movement + dispatch | Oversell / double debit on retry |
| Draft flush | `useFormDraft` fires a server create on pagehide | Extra draft row |
| Command summary cache | in-memory `Map` with TTL (`command-summary.service.ts:225-259`) | Stale for up to 20 s; per-process only |
| Presence | in-memory throttle `Map` (`presence.ts:41-64`) | Lost on restart; per-process |
| Scheduler duplication | no leader election (`server.ts:264-284`) | Duplicate emails/sync in multi-instance |
| Rate limits | in-memory store (`middleware/rate-limit.ts`) | Limits bypassed across processes |

## 2. URL and query parameters

| Parameter | Where | Effect | Trust |
|---|---|---|---|
| `viewAsUserId` | `app.tsx`, `api-client.ts:190-201` | Impersonation for GETs; auto-appended to every GET | Server re-verifies manager relationship |
| `scope=all` | `invoices.list`, `purchaseInvoices.list` | Returns all clients' records | No extra role check; shared data already |
| `clientId` | several marketplace endpoints | Selects Amazon shared client | No ownership check |
| `productId` | stock movements, stock summary | Filter | none |
| `status` | workflow tasks | Filter | none |
| `area`, `limit` | command summary | Filter/limit | clamped server-side |
| `token` | `/approve/:token`, `/noa/:token` | Capability | rate-limited; one-time semantics depend on state check |
| `reason` | `DELETE /invoices/:id/irn` | Audit text | stored |
| `page`, `pageSize` | list endpoints (where present) | Pagination | inconsistent |

## 3. Backend configuration and feature flags

`backend/src/config.ts` reads **105** `process.env.*` references; the repository uses **112 distinct env names**. `.env.example` documents **58**. Undocumented variables include Amazon application-status flags, demo/debug flags, DynamoDB tuning, backfill options and Command Centre limits.

| Setting | Default | Effect |
|---|---|---|
| `JWT_SECRET` | `dev-secret-change-in-production` in dev | Production boot refuses weak/missing |
| `JWT_EXPIRES_IN` | `7d` | Token/cookie lifetime |
| `AUTH_COOKIE_NAME` | `auth_token` | Cookie name |
| `CORS_ORIGIN` | localhost list | Production allowlist |
| `DYNAMODB_SCAN_SOURCE` | `gsi2` | Entity read source |
| `DYNAMODB_GSI2_VERIFIED` | unset | `false` forces scans |
| `DYNAMODB_GSI_KEYS_ONLY` | false | Keys-only index + BatchGet hydration |
| `DYNAMODB_MAX_SCAN_ITEMS` | 200000 | Read cap |
| `DYNAMODB_SCAN_TIMEOUT_MS` | 120000 | Read cap |
| `RL_*` | see config | Rate limits |
| `MAX_JSON_BODY` / `MAX_TALLY_XML_BODY` | 5 MB / 50 MB | Body limits |
| `COMMAND_CENTRE_ENABLED` | `!isProduction` | Server flag |
| `VITE_COMMAND_CENTRE_ENABLED` | `import.meta.env.DEV` | **Client flag independent of the server flag** |
| `AMAZON_ENABLE_SHIPMENT_CONFIRMATION` | false | Write to Amazon |
| `AMAZON_ENABLE_DELIVERY_SYNC` | false | Delivery reads |
| `AMAZON_ENABLE_EASY_SHIP_SCHEDULING` | false | Pickup scheduling |
| `AMAZON_ENABLE_RETURN_SYNC` | false | Return import |
| `AMAZON_ENABLE_SETTLEMENT_READS` | false | Settlement reads |
| `AMAZON_SHARED_CLIENT_ID` | null | Single shared Amazon seller |
| `AMAZON_ORDER_RETENTION_DAYS` | 7 | Local order retention |
| `SIGNED_URL_TTL` | 120 s | S3 download links |
| `SUPER_ADMIN_EMAIL` | `ADMIN_EMAIL` | User-management powers |

**Flag conflict:** the frontend and backend decide the Command Centre independently (`app.dashboard.tsx:28-31` vs `config.ts:160-167`). A production build can render the new page while the server disables the endpoint, or the reverse. This produces "Not available"/partial dashboards rather than an error.

## 4. Constants and hard-coded values

| Constant | Location | Problem |
|---|---|---|
| Inventory value `₹18.4L` | `app.dashboard.tsx:176,344` | Presented as live |
| Gross margin `34.7%` | `app.dashboard.tsx:73,172` | Calculated as `sales * 0.347` elsewhere |
| Warehouse capacity `72%` | `app.dashboard.tsx:437` | Fabricated |
| Pipeline counts `45`, `34` | `app.dashboard.tsx:244-245` | Fabricated |
| Minimum cash `₹7.5L` | `app.dashboard.tsx:492,545` | Fabricated; cash-flow settings exist elsewhere |
| Purchases MTD `count * 150000` | `app.dashboard.tsx:150` | Fabricated average |
| Aging bar widths | `app.dashboard.tsx:260-266,318-322` | Fixed percentages |
| Status colour maps | many pages | Divergent palettes and label maps |
| Demo channel commission rates | `marketplace-demo-store.ts` | Real business rates in a demo fixture |
| Tally/export limits | `config.commandCentre` | Named "command centre" but used as generic caps |

## 5. Type and shape drift

| Layer | Convention |
|---|---|
| Frontend source | camelCase |
| Frontend → API body | mostly snake_case, converted by middleware |
| API request after middleware | camelCase |
| DynamoDB records | camelCase |
| API response before send | camelCase |
| API response on the wire | snake_case (global middleware) |
| `api-client` consumer | sometimes snake_case, sometimes re-camelised (`camelizeResponse`), sometimes keys preserved in snake_case on purpose (`document-extraction`, Myntra) |

Concrete evidence of special cases:

- `api-client.ts:8-28` defines `normalizeCashFlowResponse` / `camelizeResponse` because the UI was written against camelCase service shapes.
- `api-client.ts:385-400` builds `edited_lines` with snake_case keys specifically so the global transform does not rewrite product ids.
- `server.ts:120-128` stores Myntra raw bodies before the transform.
- `auth-context.tsx:57-60` accepts both `companyName` and `company_name`.
- `middleware/transform.ts:85-96` redacts signed-QR fields after transforming.

This is functional but fragile: every new endpoint must know which of the three conventions its consumer expects.

## 6. Naming inconsistencies (business concepts)

| Concept | Names in use |
|---|---|
| Customer | debtor, customer, buyer, party |
| Supplier | supplier, vendor, party |
| Sales order | goodsSalesOrder, salesOrder, SO, order |
| Purchase document | purchaseOrder (proforma), goodsPurchaseOrder, purchaseInvoice, PO |
| Dispatch | goodsDispatch, dispatch, challan, shipment |
| Stock | stockMovement, inventory, stockSummary, allocation |
| Invoice outstanding | outstanding, balance, due, amountReceived delta |
| Role | factor_admin vs admin; super_admin; checker vs checker_pending (stage) |
| Marketplace | channel, marketplace, store, account |

## 7. State-related recommendations (not implemented)

1. Define one shared permission matrix and derive both nav and wall from it.
2. Introduce typed API DTOs generated from the backend (or at least one naming convention end to end).
3. Replace free-string statuses with per-domain enums and one transition table.
4. Use a conditional counter item (`ADD` in DynamoDB) for document numbers.
5. Make `isStaffAccount` and `effectiveListScope` implement a real policy (tenant id, role, ownership).
6. Keep one demo mechanism, not two.
7. Bind frontend and backend feature flags to one source.

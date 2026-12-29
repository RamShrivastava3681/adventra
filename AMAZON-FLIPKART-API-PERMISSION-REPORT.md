# Amazon & Flipkart API Permission Report

## Scope & Method

Live calls to the real Amazon SP-API and Flipkart Seller API were **not** possible:

- `config.amazon.isConfigured` = `Boolean(AMAZON_CLIENT_ID && AMAZON_CLIENT_SECRET && AMAZON_REFRESH_TOKEN)` — all three env vars are empty in `.env.example`.
- `config.flipkart.isConfigured` = `Boolean(FLIPKART_APP_ID && FLIPKART_APP_SECRET)` — both empty in `.env.example`.
- `config.flipkart.enableWrites` = `FLIPKART_ENABLE_WRITES === "true"` — defaults to false.

Testing was therefore performed at the **platform route/controller level** by scanning every `router.<method>(...)` registration in:
- `backend/src/routes/amazon-integration.ts`
- `backend/src/routes/amazon-easy-ship.ts`
- `backend/src/routes/amazon-simulator.ts`
- `backend/src/routes/amazon-live-workflow.ts`
- `backend/src/routes/flipkart-integration.ts`

Cross-checked against `audit/06_API_INVENTORY.md` (note: that audit's "0 role guards" count for `amazon-integration.ts` is outdated — source shows several role guards).

## Permission Model

| Layer | Middleware | Effect |
|---|---|---|
| Authentication | `authMiddleware` | Validates JWT + loads live user + roles from DynamoDB. Present on **every** Amazon and Flipkart route. No role check. |
| Authorization | `requireRole(...)` | 403 if the caller's roles do not include at least one of the required roles. Applied to only a minority of routes. |

Reusable role guards (`backend/src/middleware/roles.ts`):

| Guard | Required roles |
|---|---|
| `WAREHOUSE` | operations, factor_admin, super_admin |
| `FINANCE` | treasury, factor_admin, super_admin |
| `ORDER_STAFF` | operations, sales_rep, reporting_manager, treasury, factor_admin, super_admin |
| `WAREHOUSE_OR_FINANCE` | operations, treasury, factor_admin, super_admin |
| `refundWriter` / `financeOnly` | treasury, factor_admin, super_admin |
| `requireChannelSync` | operations, factor_admin, super_admin |
| `requireProductEditor` | factor_admin, super_admin, procurement, warehouse |
| `requireChecker` | checker, factor_admin |

Platform roles observed: `factor_admin`, `super_admin`, `checker`, `treasury`, `operations`, `procurement`, `warehouse`, `sales_rep`, `reporting_manager`.

## Key Finding

**Authentication is universal; authorization is sparse.** Every Amazon and Flipkart route requires a valid JWT, but the large majority enforce no role-based access control — any authenticated user can read (and, where a write route exists, write) Amazon/Flipkart data. Only a handful of money/warehouse-sensitive endpoints are role-gated.

---

## AMAZON

### A. Read permissions (GET)

#### Orders
| Endpoint | Role guard |
|---|---|
| `GET /amazon/orders` | — (auth only) |
| `GET /amazon/orders/:amazonOrderId` | — |
| `GET /amazon/orders/:amazonOrderId/items` | — |

#### Listings
| Endpoint | Role guard |
|---|---|
| `GET /amazon/listings` | — |
| `GET /amazon/listings/aggregate` | — |

#### Inventory
| Endpoint | Role guard |
|---|---|
| `GET /amazon/inventory` | — |
| `GET /amazon/inventory/aggregate` | — |

#### Returns
| Endpoint | Role guard |
|---|---|
| `GET /amazon/returns` | — |

#### Invoices
| Endpoint | Role guard |
|---|---|
| `GET /amazon/invoices` | — |
| `GET /amazon/invoices/by-order/:amazonOrderId` | — |

#### Other Amazon reads
| Endpoint | Role guard |
|---|---|
| `GET /amazon/application-status` | — |
| `GET /amazon/diagnostics` | — |
| `GET /amazon/exceptions` | — |
| `GET /amazon/exceptions/open` | — |
| `GET /amazon/exceptions/reason/:reason` | — |
| `GET /amazon/finance/settlement-reports` | treasury / factor_admin / super_admin |
| `GET /amazon/refunds` | — |
| `GET /amazon/refunds/order/:amazonOrderId` | — |
| `GET /amazon/settlements` | — |
| `GET /amazon/settlements/summary` | — |
| `GET /amazon/shipments` | — |
| `GET /amazon/sku-mappings` | — |
| `GET /amazon/sku-mappings/unmapped` | — |
| `GET /amazon/sku-mappings/validate/:amazonSku` | — |
| `GET /amazon/sp-api/diagnostics` | — |
| `GET /amazon/sync-logs` | — |
| `GET /amazon/sync-status` | — |

#### Amazon Easy Ship reads
| Endpoint | Role guard |
|---|---|
| `GET /amazon/easy-ship/board` | — |
| `GET /amazon/easy-ship/inventory` | — |
| `GET /amazon/easy-ship/orders/:id` | — |
| `GET /amazon/return-requests` | — |

### B. Write permissions (POST / PUT)

#### Orders
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/orders/import` | POST | — |
| `PUT /amazon/orders/:amazonOrderId/status` | PUT | — |

#### Listings
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/sku-mappings` | POST | — |

#### Inventory
| Endpoint | Method | Role guard |
|---|---|---|
| *(no dedicated inventory write endpoint; stock adjusted via live workflow `/amazon/live/stock` — see below)* | | |

#### Returns
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/returns` | POST | — |
| `PUT /amazon/returns/:returnId/status` | PUT | — |
| `PUT /amazon/returns/finalize` | PUT | — |

#### Invoices
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/invoices` | POST | — |
| `PUT /amazon/invoices/status` | PUT | — |
| `PUT /amazon/invoices/mark-received` | PUT | — |

#### Refunds (money movement — role-gated)
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/refunds` | POST | treasury / factor_admin / super_admin |
| `PUT /amazon/refunds/:refundId/status` | PUT | treasury / factor_admin / super_admin |
| `PUT /amazon/refunds/check-existence` | PUT | — |

#### Fulfilment / Shipments
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/fulfilment/create-task` | POST | — |
| `PUT /amazon/fulfilment/dispatch` | PUT | — |

#### Settlements
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/settlements` | POST | — |
| `PUT /amazon/settlements/:settlementId/status` | PUT | — |
| `PUT /amazon/settlements/reconcile/:settlementId` | PUT | — |

#### Finance settlement (role-gated)
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/finance/orders/:orderId/settlement-preview` | POST | treasury / factor_admin / super_admin |
| `POST /amazon/finance/orders/:orderId/settlement-match` | POST | treasury / factor_admin / super_admin |

#### Exceptions
| Endpoint | Method | Role guard |
|---|---|---|
| `PUT /amazon/exceptions/:exceptionId/resolve` | PUT | — |
| `PUT /amazon/exceptions/:exceptionId/retry` | PUT | — |

#### Sync
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/sync` | POST | operations / factor_admin / super_admin |

#### Amazon Easy Ship writes
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/return-requests/sync` | POST | operations / treasury / factor_admin / super_admin |
| `POST /amazon/return-requests/:id/in-transit` | POST | operations / factor_admin / super_admin |
| `POST /amazon/return-requests/:id/receive` | POST | operations / factor_admin / super_admin |
| `POST /amazon/return-requests/:id/inspect` | POST | operations / factor_admin / super_admin |

#### Easy Ship / goods-sales-order writes (amazon-easy-ship router)
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /goods-sales-orders/:id/marketplace-pick-pack` | POST | operations / factor_admin / super_admin |
| `POST /goods-sales-orders/:id/packing-slip` | POST | — |
| `POST /goods-sales-orders/:id/packing-slip/verify` | POST | operations / factor_admin / super_admin |
| `POST /goods-sales-orders/:id/marketplace-invoice/generate` | POST | — |
| `POST /goods-sales-orders/:id/easy-ship/schedule` | POST | operations / factor_admin / super_admin |
| `POST /goods-sales-orders/:id/easy-ship/manual-pickup` | POST | — |
| `POST /goods-sales-orders/:id/easy-ship/confirm-pickup` | POST | operations / factor_admin / super_admin |
| `POST /goods-sales-orders/:id/cancellation/reason` | POST | operations / sales_rep / reporting_manager / treasury / factor_admin / super_admin |
| `POST /goods-sales-orders/:id/cancellation/reversal` | POST | operations / factor_admin / super_admin |
| `POST /goods-sales-orders/:id/cancellation/release-request` | POST | operations / sales_rep / reporting_manager / treasury / factor_admin / super_admin |
| `POST /marketplace-invoices/:id/finalize` | POST | treasury / factor_admin / super_admin |
| `POST /marketplace-credit-notes/:id/review` | POST | checker / factor_admin / super_admin |

#### Amazon Live Workflow (`/amazon/live` — template-literal base)
| Endpoint | Method | Role guard |
|---|---|---|
| `POST /amazon/live/orders` (+ import alias) | POST | — |
| `POST /amazon/live/sku-mappings` | POST | — |
| `POST /amazon/live/stock` | POST | factor_admin / super_admin / procurement / warehouse |
| `POST /amazon/live/orders/:orderNo/invoice` | POST | — |
| `POST /amazon/live/orders/:orderNo/pack` | POST | — |
| `POST /amazon/live/orders/:orderNo/deliver` | POST | — |

---

## FLIPKART

### A. Read permissions (GET)

| Endpoint | Role guard | Notes |
|---|---|---|
| `GET /flipkart/application-status` | — | Credential status only |
| `GET /flipkart/orders` | — | Falls back to sample data when not configured |
| `GET /flipkart/orders/:id` | — | |
| `GET /flipkart/inventory` | — | Derived from listings when configured |
| `GET /flipkart/inventory/aggregate` | — | |
| `GET /flipkart/listings` | — | |
| `GET /flipkart/listings/aggregate` | — | |
| `GET /flipkart/returns` | — | |
| `GET /flipkart/sync-status` | — | |
| `GET /flipkart/order-flow/board` | — | |

**Flipkart read coverage by domain:**
- Orders: ✅ list + get single
- Listings: ✅ list + aggregate
- Inventory: ✅ list + aggregate
- Returns: ✅ list
- Invoices: ❌ **no Flipkart invoice read endpoints exist**

### B. Write permissions (POST)

| Endpoint | Method | Role guard | Notes |
|---|---|---|---|
| `POST /flipkart/demo-seed` | POST | — (auth only) | Seeds sample data; 409 if Flipkart keys configured |
| `POST /flipkart/sync` | POST | operations / factor_admin / super_admin | Triggers orders/listings/returns sync; no-op (200) when keys not configured |

**Flipkart write coverage by domain:**
- Orders: ❌ no platform write endpoint (orders only read/synced)
- Listings: ❌ no platform write endpoint
- Inventory: ❌ no platform write endpoint
- Returns: ❌ no platform write endpoint
- Invoices: ❌ no Flipkart invoice endpoints at all

`FLIPKART_ENABLE_WRITES` defaults to `false`, and the sync route returns success without calling Flipkart when credentials are absent, so **no live Flipkart writes are currently possible**.

---

## Summary Table — Read/Write by Domain

| Marketplace | Domain | Read endpoints | Write endpoints | Role-guarded writes |
|---|---|---|---|---|
| Amazon | Orders | 3 | 2 | 0 |
| Amazon | Listings | 2 | 1 (sku-mappings) | 0 |
| Amazon | Inventory | 2 | 0 (live workflow stock: role-gated) | 1 |
| Amazon | Returns | 1 | 3 | 0 |
| Amazon | Invoices | 2 | 3 | 0 |
| Amazon | Refunds | 2 | 3 | 3 (treasury/factor_admin/super_admin) |
| Amazon | Settlements | 2 | 3 | 0 |
| Amazon | Finance | 1 | 2 | 3 |
| Flipkart | Orders | 2 | 0 | 0 |
| Flipkart | Listings | 2 | 0 | 0 |
| Flipkart | Inventory | 2 | 0 | 0 |
| Flipkart | Returns | 1 | 0 | 0 |
| Flipkart | Invoices | 0 | 0 | n/a |

## Recommendations

1. **Configure credentials** (`AMAZON_CLIENT_ID/SECRET/REFRESH_TOKEN`, `FLIPKART_APP_ID/APP_SECRET`, `FLIPKART_ENABLE_WRITES=true`) before any live Amazon/Flipkart API calls can succeed.
2. **Add role guards** to Amazon order/listing/inventory/return/invoice write routes (currently auth-only) to match the pattern used on refunds/finance/sync.
3. **Add Flipkart write endpoints** for orders/listings/inventory/returns and Flipkart invoice support if platform-side write actions are required.
4. Treat `authMiddleware` as authentication only — it does **not** authorize by role.

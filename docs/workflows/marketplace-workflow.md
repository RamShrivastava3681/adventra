# Workflow — Marketplace Order Synchronization → Inventory Deduction → Fulfilment

## Amazon SP-API (implemented)

### Background sync
```
POST /api/amazon/sync
{ "module": "all" }   # or orders / order-items / inventory / listings / returns / invoices
```
Returns `202 Accepted` with a `traceId`; the sync runs in the background.
Poll `GET /api/amazon/sync-status` for per-module progress.

### Order import (manual)
```
POST /api/amazon/orders/import
{ "amazonOrderId": "...", "orderDate": "...", "amazonSku": "...", "quantity": 2, "sellingPrice": 1500, ... }
```
Duplicate prevention is automatic. Result: `MarketplaceAmazonOrder` record.

### Fulfilment
```
POST /api/amazon/fulfilment/create-task
{ "amazonOrderId": "...", "whizunikSalesOrderId": "...", "quantity": 2, ... }
PUT /api/amazon/fulfilment/dispatch
{ "shipmentId": "...", "awbNumber": "...", "trackingNumber": "...", ... }
```

### Returns & refunds
```
POST /api/amazon/returns
{ "amazonOrderId": "...", "amazonReturnId": "...", "quantityReturned": 1, "returnReason": "...", ... }
POST /api/amazon/refunds
{ "amazonOrderId": "...", "amazonRefundId": "...", "amount": 1500, "linkedReturnId": "...", ... }
```

### Settlements
```
POST /api/amazon/settlements
{ "marketplaceName": "Amazon.in", "grossSales": 50000, "marketplaceFees": 4000, ... }
PUT /api/amazon/settlements/reconcile/:settlementId
```

### SKU mapping
```
POST /api/amazon/sku-mappings
{ "channelSku": "...", "whizunikSku": "...", ... }
GET /api/amazon/sku-mappings/unmapped?skus=SKU1,SKU2
```

### Exceptions
Sync failures are recorded as `MarketplaceAmazonException` records and can be
resolved or retried via `/api/amazon/exceptions/:id/resolve` and `/retry`.

## Amazon live workflow (`/api/amazon/live`)

Pipeline-style workflow using the shared Amazon client:
- Create order / import → add SKU mappings → add stock → receive invoice →
  mark packed → confirm dispatch → mark delivered → create returns → refunds →
  settlements → reconcile → retry failed events.
- Document PDFs: `GET /api/amazon/live/documents/:kind/:orderNo`
  (`invoice`, `packing-slip`, `settlement`).

## Amazon demo simulator (`/api/amazon/simulator`)

Runs in the `MARKETPLACE-DEMO` tenant; cannot read or change live data. Mirrors
the live workflow plus `POST /api/amazon/simulator/journey/run` (full demo
journey) and `POST /api/amazon/simulator/errors` (inject errors for testing).

## Flipkart (preview / sync placeholder)

- `GET /api/flipkart/orders`, `/inventory`, `/listings`, `/returns` return
  locally seeded sample data (auto-seeded on first call if empty).
- `POST /api/flipkart/sync` updates in-memory sync state; real sync requires
  `FLIPKART_APP_ID`/`FLIPKART_APP_SECRET`.
- `GET /api/flipkart/application-status` reports configuration state.

## Myntra

### Outbound (Myntra pushes to us)
Myntra calls our outbound endpoints (no JWT; `access_token` header):
1. `POST /myntra/storefront/v4/order/:sellerOrderId` — create order (idempotent)
2. `PUT/POST /myntra/storefront/v4/order/:sellerOrderId/:eventType` — update
   (shipped/delivered/lost/onhold/unhold/itemCancellation/…)
3. `GET /myntra/storefront/v4/packet/downloadinvoice/:packetId` — invoice PDF
4. `POST /myntra/failureinventory/update` — failed inventory entries
5. `POST /myntra/storefront/v4/return/:id` — create return
6. `PUT/POST /myntra/storefront/v4/return/:id/update` — update return

Replies use Myntra's `{ statusCode, statusMessage, statusType }` format.

### Dashboard (our users, JWT)
- View orders/returns/inventory/events
- `POST /myntra/inventory/push` — push stock to Myntra (max 10 SKUs per call)
- `POST /myntra/orders/:id/accept|reject|ready-to-dispatch|refresh`
- Download invoice/shipping-label PDFs from Myntra

## Shopify & AJIO (shared channel dashboard)

```
GET /api/channels/:channel/dashboard   # channel = shopify | ajio
POST /api/channels/:channel/sync       # background sync (Shopify only when configured)
POST /api/shopify/oauth/start          # authenticated; body { "shop": "store.myshopify.com" }
GET /api/shopify/oauth/callback        # Shopify OAuth callback (HMAC + one-time state)
```
Each Adventra user connects one Shopify store through OAuth. Shopify connection
and synced data are scoped to that user ID. Configure
`SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET` on the backend and register
`https://<app-domain>/api/shopify/oauth/callback` as the Shopify redirect URL.
Store credentials and synced channel data are customer-scoped; the backend
refreshes expiring offline tokens as needed.
AJIO cannot sync yet (no public seller API).

## Marketplace order → platform order bridge

There is **no automatic** conversion of a marketplace order into a platform
sales order/invoice/dispatch in the current implementation. Amazon orders are
imported as `MarketplaceAmazonOrder` records; the fulfilment flow creates
warehouse tasks but does not auto-create `GoodsDispatch` or `Invoice` records.
Marketplace allocations reserve stock; `consume` decrements them on fulfilment.

## Limitations

- No real-time webhook ingestion from marketplaces (except Myntra outbound,
  which is server-to-server)
- Amazon sync depends on SP-API application review status; `draft`/review
  applications may return `AccessRestricted`
- Flipkart live API not implemented (credentials placeholder)
- Shopify syncs channel orders, inventory and returns; it does not automatically
  convert them into platform sales orders. AJIO remains dashboard-only without sync.

# API Reference — Marketplace Integrations

Base paths: `/api/amazon/*`, `/api/flipkart/*`, `/api/myntra/*`,
`/api/channels/*`.

## Amazon SP-API integration

Base path: `/api/amazon`. All endpoints require JWT. The Amazon client id is
resolved via `amazonClientId(req)`: the shared client
(`AMAZON_SHARED_CLIENT_ID`) when set, otherwise the authenticated user. One
Amazon seller account is shared by every user when `AMAZON_SHARED_CLIENT_ID`
is configured.

### Order import

| Method | Path | Purpose |
|---|---|---|
| POST | `/amazon/orders/import` | Import an Amazon order from SP-API or manual entry (duplicate prevention) |
| GET | `/amazon/orders` | List Amazon orders for the client |
| GET | `/amazon/orders/:amazonOrderId` | Get a specific Amazon order |
| PUT | `/amazon/orders/:amazonOrderId/status` | Update Amazon order status (`amazonOrderStatus`, `invoiceStatus`) |

**Import body fields:** `amazonOrderId`, `orderDate`, `amazonSku`, `productName`,
`colour`, `size`, `quantity`, `sellingPrice`, `discount`, `taxInformation`,
`deliveryAddress`, `shippingMethod`, `fulfilmentType`, `expectedDispatchDate`,
`amazonOrderStatus`, `invoiceStatus`.

### SKU mapping

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/sku-mappings` | List SKU mappings (channel SKU → WhizUnik SKU) |
| POST | `/amazon/sku-mappings` | Create/update a SKU mapping |
| GET | `/amazon/sku-mappings/validate/:amazonSku` | Validate if an Amazon SKU is mapped |
| GET | `/amazon/sku-mappings/unmapped` | Get unmapped SKUs (`?skus=comma,separated`) |

**Mapping body fields:** `channelSku`, `listingId`, `whizunikSku`, `colour`,
`size`, `productName`, `variant`, `warehouse`, `mrp`, `sellingPrice`, `hsn`,
`gstRate`, `status`, `safetyStock`.

### Invoices

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/invoices` | List Amazon invoice records |
| GET | `/amazon/invoices/by-order/:amazonOrderId` | Invoice records for an order |
| POST | `/amazon/invoices` | Create an Amazon invoice record |
| PUT | `/amazon/invoices/status` | Update invoice status (`amazonOrderId`, `status`) |
| PUT | `/amazon/invoices/mark-received` | Mark invoice received from Amazon |

**Create body fields:** `amazonOrderId`, `whizunikSalesOrderId`,
`invoiceNumber`, `invoiceIssueDate`, `issuer` (default "WhizUnik"),
`amount`, `grandTotal`, `taxableAmount`, `taxAmount`, `taxRate`,
`currency` (default "INR").

### Fulfilment & dispatch

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/shipments` | List Amazon shipments |
| POST | `/amazon/fulfilment/create-task` | Create a warehouse fulfilment task |
| PUT | `/amazon/fulfilment/dispatch` | Update dispatch (AWB, tracking, carrier, date) |

### Returns

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/returns` | List Amazon returns |
| POST | `/amazon/returns` | Create an Amazon return record |
| PUT | `/amazon/returns/:returnId/status` | Update return status |
| PUT | `/amazon/returns/finalize` | Finalize return + create credit note |

**Create body fields:** `amazonOrderId`, `whizunikSalesOrderId`,
`amazonReturnId`, `returnStatus`, `quantityReturned`, `quantityAccepted`,
`quantityDamaged`, `quantityMissing`, `returnReason`, `conditionDescription`.

### Refunds

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/refunds` | List Amazon refunds |
| POST | `/amazon/refunds` | Create an Amazon refund record |
| PUT | `/amazon/refunds/:refundId/status` | Update refund status |
| GET | `/amazon/refunds/order/:amazonOrderId` | Get refund by order |
| PUT | `/amazon/refunds/check-existence` | Check if a refund exists for an order |

### Settlements

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/settlements` | List settlements |
| POST | `/amazon/settlements` | Create a settlement record |
| PUT | `/amazon/settlements/:settlementId/status` | Update status |
| PUT | `/amazon/settlements/reconcile/:settlementId` | Reconcile settlement |
| GET | `/amazon/settlements/summary` | Settlement summary |

### Exceptions

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/exceptions` | List all exceptions |
| GET | `/amazon/exceptions/open` | List open exceptions |
| GET | `/amazon/exceptions/reason/:reason` | List by reason |
| PUT | `/amazon/exceptions/:exceptionId/resolve` | Resolve an exception |
| PUT | `/amazon/exceptions/:exceptionId/retry` | Increment retry count |

**Resolve body:** `{ resolutionNotes, responsibleUser }`.

### Sync

| Method | Path | Purpose |
|---|---|---|
| POST | `/amazon/sync` | Trigger background SP-API sync (202 Accepted). Body: `{ module?: "orders"\|"order-items"\|"inventory"\|"listings"\|"returns"\|"invoices"\|"all" }` |
| GET | `/amazon/sync-status` | Sync status snapshot per module |
| GET | `/amazon/sync-logs` | Sync logs (exception records) |

Sync runs fire-and-forget in the background; poll `sync-status` for progress.

### Diagnostics

| Method | Path | Purpose | Auth |
|---|---|---|---|
| GET | `/amazon/diagnostics` | Consolidated SP-API diagnostic report | JWT + admin-like roles |
| GET | `/amazon/sp-api/diagnostics` | Admin-only SP-API diagnostic with error classifications | JWT + admin-like roles |
| GET | `/amazon/application-status` | Amazon application review/production-readiness status | JWT |

Diagnostics report LWA token state, rate-limit stats, per-module sync status,
database record counts, marketplace config, and error classifications — never
exposes secrets or tokens.

### Inventory & listings

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/inventory` | Paginated inventory (`?limit`, `?startKey`) |
| GET | `/amazon/inventory/aggregate` | Inventory health overview |
| GET | `/amazon/listings` | Paginated listings |
| GET | `/amazon/listings/aggregate` | Listings health overview |
| GET | `/amazon/orders/:amazonOrderId/items` | Order items for an order |

---

## Amazon live workflow

Base path: `/api/amazon/live`. Uses the shared Amazon client. Endpoints:

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/live/state` | Get live workflow state |
| POST | `/amazon/live/orders` | Create order |
| POST | `/amazon/live/orders/import` | Import order (alias) |
| POST | `/amazon/live/sku-mappings` | Add SKU mapping |
| POST | `/amazon/live/stock` | Add stock |
| POST | `/amazon/live/orders/:orderNo/invoice` | Receive invoice |
| POST | `/amazon/live/orders/:orderNo/pack` | Mark packed |
| POST | `/amazon/live/orders/:orderNo/dispatch` | Confirm dispatch |
| POST | `/amazon/live/orders/:orderNo/deliver` | Mark delivered |
| POST | `/amazon/live/returns` | Create return |
| POST | `/amazon/live/returns/damaged` | Create damaged return |
| POST | `/amazon/live/returns/:id/:action` | Return action |
| POST | `/amazon/live/refunds` | Simulate refund |
| POST | `/amazon/live/settlements` | Simulate settlement |
| POST | `/amazon/live/settlements/:id/bank-receipt` | Record bank receipt |
| POST | `/amazon/live/settlements/:id/reconcile` | Reconcile settlement |
| POST | `/amazon/live/errors/:id/retry` | Retry failed event |
| GET | `/amazon/live/documents/:kind/:orderNo` | Document PDF (invoice/packing-slip/settlement) |

---

## Amazon demo simulator

Base path: `/api/amazon/simulator`. Runs in the `MARKETPLACE-DEMO` tenant —
cannot read or change live data. Mirrors the live workflow endpoints plus:

| Method | Path | Purpose |
|---|---|---|
| GET | `/amazon/simulator/state` | Demo state |
| POST | `/amazon/simulator/reset` | Reset demo baseline |
| POST | `/amazon/simulator/journey/run` | Run full demo journey |
| POST | `/amazon/simulator/orders` | Add demo order |
| POST | `/amazon/simulator/sku-mappings` | Add demo SKU mapping |
| POST | `/amazon/simulator/stock` | Add demo stock |
| POST | `/amazon/simulator/orders/:orderNo/invoice` | Receive demo invoice |
| POST | `/amazon/simulator/orders/:orderNo/pack` | Mark packed |
| POST | `/amazon/simulator/orders/:orderNo/dispatch` | Confirm demo dispatch |
| POST | `/amazon/simulator/orders/:orderNo/deliver` | Mark delivered |
| POST | `/amazon/simulator/returns` | Create demo return |
| POST | `/amazon/simulator/returns/damaged` | Create damaged return |
| POST | `/amazon/simulator/returns/:id/:action` | Return action |
| POST | `/amazon/simulator/refunds` | Simulate refund |
| POST | `/amazon/simulator/settlements` | Simulate settlement |
| POST | `/amazon/simulator/settlements/:id/bank-receipt` | Record bank receipt |
| POST | `/amazon/simulator/settlements/:id/reconcile` | Reconcile |
| POST | `/amazon/simulator/errors` | Simulate an error (`kind` must be a valid ErrorKind) |
| POST | `/amazon/simulator/errors/:id/retry` | Retry failed event |
| GET | `/amazon/simulator/documents/:kind/:orderNo` | Simulated document PDF |

---

## Flipkart

Base path: `/api/flipkart`. All endpoints require JWT. Flipkart integration is
largely read-only preview data seeded locally; live sync requires
`FLIPKART_APP_ID`/`FLIPKART_APP_SECRET`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/flipkart/application-status` | Whether Flipkart credentials are configured |
| GET | `/flipkart/orders` | List Flipkart orders (seeds sample data if empty) |
| GET | `/flipkart/orders/:id` | Get one Flipkart order |
| GET | `/flipkart/inventory` | List inventory (seeds sample data) |
| GET | `/flipkart/inventory/aggregate` | Aggregate stock stats |
| GET | `/flipkart/listings` | List catalog listings |
| GET | `/flipkart/listings/aggregate` | Aggregate listing counts |
| GET | `/flipkart/returns` | List returns & RTOs |
| GET | `/flipkart/sync-status` | Module sync status snapshot |
| POST | `/flipkart/sync` | Trigger manual sync (no-op without credentials) |
| POST | `/flipkart/demo-seed` | Re-seed demo data |

**Database entities:** `MarketplaceFlipkartOrder`,
`MarketplaceFlipkartInventory`, `MarketplaceFlipkartListing`,
`MarketplaceFlipkartReturn`

---

## Myntra

Myntra has two faces:

### Outbound (Myntra → WhizUnik) — no JWT, authenticated via `access_token`
header (`MYNTRA_OUTBOUND_TOKEN`). Base = `MYNTRA_SELLER_DOMAIN/api/myntra`.
Replies use Myntra's own `{ statusCode, statusMessage, statusType }` format.

| Method | Path | Purpose |
|---|---|---|
| POST | `/myntra/storefront/v4/order/:sellerOrderId` | Create order (idempotent) |
| PUT/POST | `/myntra/storefront/v4/order/:sellerOrderId/:eventType` | Update order (shipped/delivered/lost/onhold/…) |
| GET | `/myntra/storefront/v4/packet/downloadinvoice/:packetId` | Download invoice PDF |
| POST | `/myntra/failureinventory/update` | Failure inventory update |
| POST | `/myntra/storefront/v4/return/:id` | Create return (RTO/customer) |
| PUT/POST | `/myntra/storefront/v4/return/:id/update` | Update return |

### Dashboard (logged-in users)

| Method | Path | Purpose |
|---|---|---|
| GET | `/myntra/status` | Configuration and receiving status |
| GET | `/myntra/orders` | List orders |
| GET | `/myntra/returns` | List returns |
| GET | `/myntra/inventory` | List inventory |
| GET | `/myntra/events` | List inbound events |
| POST | `/myntra/inventory/push` | Push inventory to Myntra (max 10 SKUs) |
| POST | `/myntra/inventory/search` | Search inventory on Myntra |
| POST | `/myntra/orders/:id/accept` | Accept an order |
| POST | `/myntra/orders/:id/reject` | Reject (reasonId 1–14) |
| POST | `/myntra/orders/:id/ready-to-dispatch` | Mark RTD |
| POST | `/myntra/orders/:id/refresh` | Pull order details from Myntra |
| GET | `/myntra/orders/:id/invoice` | Download invoice PDF from Myntra |
| GET | `/myntra/orders/:id/shipping-label` | Download shipping label |

**Database entities:** `MarketplaceMyntra` (orders, returns, inventory,
events, API calls)

---

### OMS migration token management

WhizUnik-issued OMS tokens are separate from Myntra Seller API credentials and
`MYNTRA_OUTBOUND_TOKEN`. Factor admins and super admins can manage them from the
Myntra Dashboard → OMS Tokens tab. Tokens are associated with a Myntra seller
account ID and a `sandbox` or `production` environment; production creation
and rotation require explicit confirmation.

| Method | Path | Purpose |
|---|---|---|
| GET | `/oms/migration-tokens` | List token metadata; never returns token values or hashes |
| POST | `/oms/migration-tokens` | Create token; raw value is returned once |
| POST | `/oms/migration-tokens/:tokenId/revoke` | Revoke a token immediately |
| POST | `/oms/migration-tokens/:tokenId/rotate` | Atomically revoke and replace an active token |
| GET | `/oms/migration/:partnerAccountId/warehouse-mappings` | List the seller's Myntra warehouse-to-WhizUnik mappings |
| POST | `/oms/migration/:partnerAccountId/warehouse-mappings` | Map a Myntra warehouse to an active WhizUnik warehouse and assign its stable code |
| GET | `/oms/migration/:environment/:partnerAccountId/status` | Validate token, environment, account, and warehouse readiness using the `access_token` header |

Use the standard `access_token` request header (the hyphenated
`access-token` alias is also accepted). Tokens are stored as SHA-256 hashes in
the existing DynamoDB single table. Warehouse mappings reference active
WhizUnik stock locations, are unique by Myntra warehouse and seller-scoped
warehouse code, and are audited. Readiness remains false until both configured
Myntra PPMP warehouses are mapped to active WhizUnik locations. The provided
Nginx proxy enables underscore headers so `access_token` reaches Express
unchanged.

---

## Shopify & AJIO channel dashboard

Base path: `/api/channels/:channel` where `:channel` is `shopify` or `ajio`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/channels/:channel/dashboard` | Status + orders + inventory + returns |
| POST | `/channels/:channel/sync` | Start a background sync (202 Accepted) |

Shopify OAuth endpoints:

| Method | Path | Purpose |
|---|---|---|
| POST | `/shopify/oauth/start` | Authenticated; body `{ "shop": "store.myshopify.com" }`; returns Shopify authorization URL |
| GET | `/shopify/oauth/callback` | Validates Shopify HMAC/state, exchanges the authorization code, and stores the connection for the authenticated customer |

Each Shopify connection, sync state, and synced channel record is scoped to the
authenticated Adventra user (the platform's current customer key). One store
can be connected per user. Configure `SHOPIFY_API_KEY` and
`SHOPIFY_API_SECRET` on the backend. In the Shopify app configuration, set the
callback URL to `https://<app-domain>/api/shopify/oauth/callback`. Token refresh
is handled by the backend; tokens must never be returned to the browser.

AJIO has no public seller API — `canSync` is false until AJIO shares API
access.

**Database entities:** `ShopifyConnection`, `ShopifyOAuthState`,
`MarketplaceChannelOrder`, `MarketplaceChannelInventory`,
`MarketplaceChannelReturn`, `MarketplaceChannelSync` (Shopify records are
customer-scoped)

**Configuration (from `backend/.env`):**

| Integration | Required env vars |
|---|---|
| Amazon SP-API | `AMAZON_CLIENT_ID`, `AMAZON_CLIENT_SECRET`, `AMAZON_REFRESH_TOKEN`, `AMAZON_MARKETPLACE_ID`, `AMAZON_SELLER_ID` |
| Flipkart | `FLIPKART_APP_ID`, `FLIPKART_APP_SECRET`, `FLIPKART_SELLER_ID` |
| Myntra | `MYNTRA_MERCHANT_ID`, `MYNTRA_SECRET_KEY`, `MYNTRA_OUTBOUND_TOKEN` |
| Shopify OAuth | `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` |
| AJIO | `AJIO_API_BASE_URL`, `AJIO_SELLER_ID`, `AJIO_API_KEY` |

No production secrets are recorded in this documentation.

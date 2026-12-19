# API Reference — Products, SKU Masters & Inventory

Base paths: `/api/sku-masters/*`, `/api/products/*`,
`/api/catalogue-settings`, `/api/stock-movements/*`.

## SKU masters

SKU masters define catalogue attributes: `category`, `gender`, `color`, `size`.

### GET /sku-masters/:type

**Purpose:** List SKU master values of a type.

**Auth:** JWT

**Path parameters:**
| Parameter | Type | Allowed values |
|---|---|---|
| type | string | `category`, `gender`, `color`, `size` |

**Query parameters:** None (scope via `effectiveListScope` → whole portfolio)

**Success response (200):** Array of `SkuMaster` records.

**Errors:**
- `400` — `{ error: "Invalid master type" }`
- `500` — `{ error: err.message }`

### POST /sku-masters/:type

**Purpose:** Create a SKU master value.

**Auth:** JWT + `factor_admin` or `super_admin` (`requireRole`)

**Path parameters:** `type` (one of the four allowed values)

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| code | string | Yes | Master code |
| name | string | Yes | Display name |
| masterType | string | Set server-side from `:type` |
| clientId | string | Set server-side |

**Success response (201):** Created `SkuMaster` record.

**Errors:**
- `400` — invalid type or creation error
- `404` — not found (on update path)

### PUT /sku-masters/:id

**Purpose:** Update a SKU master. Cannot change the `code` if products already
use it (returns 409).

**Auth:** JWT + `factor_admin` or `super_admin`

**Path parameters:**
| Parameter | Type | Description |
|---|---|---|
| id | string | SKU master id |

**Database entities:** `SkuMaster`

**Related endpoints:** `POST /products/create-hierarchy`, `GET /products`

---

## Products

### POST /products/create-hierarchy

**Purpose:** Atomically creates a complete parent → colour → size SKU
hierarchy from configured SKU masters.

**Auth:** JWT plus admin, Procurement or Warehouse. All other roles receive `403`. Product changes include an audit event.

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| categoryMasterId | string | Yes | Active category master |
| genderMasterId | string | Yes | Active gender master |
| model | string | Yes | Model number (uppercased, alphanumeric) |
| name | string | Yes | Product name |
| colorMasterIds | string[] | Yes | Active colour masters |
| sizeMasterIds | string[] | Yes | Active size masters |
| disabledKeys | string[] | No | `["<colorId>:<sizeId>"]` cells to skip |
| unitCost | number | Yes | >= 0 |
| unitPrice | number | Yes | >= 0 |
| mrp | number | No | >= unitPrice |
| ecommercePrice | number | No | |
| retailerPrice | number | No | |
| distributorPrice | number | No | |
| gstRate | number | No | GST % |
| hsnCode | string | No | HSN code |
| imageUrl | string | No | |
| unitOfMeasure | string | No | Default "piece" |

**Business logic:**
- Parent SKU generated as `AD-<gender.code>-<category.code>-<MODEL>`
- SKU uniqueness checked globally across the catalogue
- Colour SKUs: `<parentSku>-<color.code>`
- Variant SKUs: `<colourSku>-<size.code>` (skips disabled keys)
- All variants inherit commercial details from the parent

**Success response (201):**
```json
{
  "parent": { ...product },
  "colors": [ { ...product }, ... ],
  "variants": [ { ...product }, ... ]
}
```

**Errors:**
- `400` — validation error (e.g. "Select an active category", "SKU already
  exists: ...")

**Database entities:** `SkuMaster`, `Product`

---

### GET /products/check-sku

**Purpose:** Check whether a SKU already exists.

**Auth:** JWT

**Query parameters:**
| Parameter | Type | Description |
|---|---|---|
| sku | string | SKU to check |

**Success response (200):**
```json
{ "exists": true, "sku": "ADV-RUN-PRO-BLU-42" }
```

---

### GET /products

**Purpose:** List all products (whole portfolio).

**Auth:** JWT

**Success response (200):** Array of `Product` records.

---

### GET /products/:id

**Purpose:** Get a single product.

**Auth:** JWT

**Path parameters:** `id` (product id)

**Success response (200):** `Product` record.

**Errors:**
- `404` — `{ error: "Not found" }`

---

### POST /products

**Purpose:** Create a product (optionally a variant child of a parent).

**Auth:** JWT plus admin, Procurement or Warehouse. All other roles receive `403`. Product changes include an audit event.

**Request body:** Partial `Product`. If `parentId` is provided:
- Parent must exist and belong to the client (staff bypasses ownership)
- A size SKU cannot own children; colours go under master, sizes under colour
- Inherited commercial fields copied from parent (`VARIANT_INHERITED_FIELDS`)
- SKU auto-generated if not provided (`Product.nextAvailableVariantSku`)
- `hsnCode` is required

**Success response (201):** Created `Product` record.

**Errors:**
- `400` — "HSN code is required", variant hierarchy errors, parent not found
- `500` — `{ error: err.message }`

**Database entities:** `Product`

---

### PUT /products/:id or PATCH /products/:id

**Purpose:** Update a product. SKU uniqueness checked globally.

**Auth:** JWT plus admin, Procurement or Warehouse. All other roles receive `403`. Product changes include an audit event.

**Path parameters:** `id`

**Success response (200):** Updated `Product` record.

**Errors:**
- `404` — `{ error: "Product not found" }`
- `400` — SKU already exists
- `500` — `{ error: err.message }`

---

### POST /products/bulk-variants

**Purpose:** Create multiple size SKUs under one colour SKU in a single call
(max 50 sizes). Existing sizes are skipped (reported), not failed.

**Auth:** JWT plus admin, Procurement or Warehouse. All other roles receive `403`. Product changes include an audit event.

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| colourProductId / colorProductId | string | Yes | Parent colour SKU id |
| sizes | string[] | Yes | Non-empty, max 50 |
| sizeSystem | string | No | `EU`, `UK`, `US`, `Custom` |
| sizeMasterId | string | No | |
| sizeMasterIds | string[] | No | Per-size master ids |

**Success response (201):**
```json
{
  "created": [ { ...product }, ... ],
  "skipped": [ { "size": "42", "reason": "..." }, ... ]
}
```

**Errors:**
- `400` — validation error

---

### DELETE /products/:id

**Purpose:** Archive a product family and its descendants without deleting stock, forecasts or document history. Families over 50 active SKUs must be archived in smaller groups.

**Auth:** JWT, administrator only. Procurement and Warehouse do not have archive rights.

**Success response (200):** `success` and the count of records `archived`.

**Database entities:** `Product`, `AuditLog`

---

## Catalogue settings

### GET /catalogue-settings

**Purpose:** Get catalogue settings (default minimum margin) for the user.

**Auth:** JWT

**Success response (200):** `{ defaultMinimumMargin: 0.4, ... }`

### PUT /catalogue-settings

**Purpose:** Set `defaultMinimumMargin` (decimal 0.01–0.99). Propagates to
products without a custom margin (null or 0.4 → cleared to inherit).

**Auth:** JWT plus admin, Procurement or Warehouse. Propagated product changes are audited.

**Request body:**
| Field | Type | Required | Validation |
|---|---|---|---|
| defaultMinimumMargin | number | Yes | 0.01–0.99 (e.g. 0.40 for 40%) |

**Errors:**
- `400` — margin out of range
- `500` — `{ error: err.message }`

**Database entities:** `CatalogueSettings`, `Product` (propagation)

---

## Stock movements

Movement reasons for MANUAL entries:
`Opening stock`, `Stock adjustment`, `Damage`, `Samples / internal use`,
`Customer return`, `Supplier return`.

System flows (linked to a document) are identified by `invoiceId`,
`goodsReceiptId`, `purchaseInvoiceId`, or `goodsDispatchId` and are attributed
server-side.

### GET /stock-movements

**Purpose:** List stock movements. Optionally filter by `productId`.

**Auth:** JWT

**Query parameters:**
| Parameter | Type | Description |
|---|---|---|
| productId | string | No | Filter movements for a product |

**Success response (200):** Array of `StockMovement` records (filtered by
productId if provided).

### POST /stock-movements

**Purpose:** Create a manual or system-linked stock movement.

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| productId | string | Yes (manual) | Catalogue product |
| quantity | number | Yes | > 0 |
| direction | string | Yes | `in` or `out` |
| status | string | No | `draft` or `confirmed` (default confirmed) |
| reason | string | Yes (manual) | One of manual reasons |
| notes | string | Yes (manual) | Mandatory |
| unitCost | number | No | Defaults to product unitCost |
| invoiceId / goodsReceiptId / purchaseInvoiceId / goodsDispatchId | string | No | System-flow link |
| warehouse | string | No | Defaults to Central Warehouse name |

**Business logic:**
- Manual entries require reason, notes, productId
- SKU/name/unit are taken from the catalogue, never typed by the user
- All inventory stored in the default Central Warehouse
- Confirmed out movements trigger low-stock check and forecast recompute

**Success response (201):** Created `StockMovement` record.

**Errors:**
- `400` — validation errors
- `500` — `{ error: err.message }`

### POST /stock-movements/manual

**Purpose:** Manual stock addition/removal. Requires `reason: "Manual addition"`.

**Auth:** JWT

**Request body:** Same as above; `productId` required, `direction` required,
`notes` required, `quantity` > 0.

**Success response (201):** Created `StockMovement`.

### POST /stock-movements/bulk

**Purpose:** Bulk-create movements for a single product (max 500 rows).

**Auth:** JWT

**Request body:**
| Field | Type | Required | Description |
|---|---|---|---|
| productId | string | Yes | |
| movements | array | Yes | `[{ date, direction, quantity, reason? }]`, max 500 |
| reason | string | No | Default "Stock adjustment" |
| notes | string | No | Default "Bulk import" |
| status | string | No | `draft` or `confirmed` |
| warehouse | string | No | |
| sourceLocationId / destinationLocationId | string | No | Per-direction overrides |

**Success response (201):**
```json
{ "created": 50, "movements": [ ... ] }
```

**Errors:**
- `400` — validation errors (row-level)
- `500` — `{ error: err.message }`

### POST /stock-movements/:id/confirm

**Purpose:** Flip a draft movement to confirmed (atomic).

**Auth:** JWT

**Path parameters:** `id`

**Errors:**
- `404` — movement not found
- `400` — linked-document movement, already cancelled
- `500` — `{ error: err.message }`

### POST /stock-movements/:id/cancel

**Purpose:** Cancel a manual movement (drafts or confirmed). Stock simply drops
out of the balance (no reversal entry).

**Auth:** JWT (owner or staff)

**Path parameters:** `id`

**Errors:**
- `403` — not owner/staff
- `400` — linked-document movement, confirmed can be cancelled

### DELETE /stock-movements/:id

**Purpose:** Delete a draft movement. Confirmed movements must be cancelled
first.

**Auth:** JWT (owner or staff)

**Path parameters:** `id`

**Success response (200):** `{ success: true }`

### PUT /stock-movements/:id

**Purpose:** Edit a manual movement (drafts or confirmed). System-created and
cancelled movements cannot be edited.

**Auth:** JWT

**Path parameters:** `id`

**Success response (200):** Updated `StockMovement`.

**Errors:**
- `400` — validation errors, system-linked/cancelled

**Database entities:** `StockMovement`, `Product`, `StockLocation`

**Related endpoints:**
- `GET /stock-summary`, `GET /stock-locations/*`
- `POST /goods-receipts` (creates stock-in movements)
- `POST /goods-dispatches/:id/shipping-status` (creates stock-out on "dispatched")

---

## Stock locations

### GET /stock-locations

**Purpose:** List stock locations. Auto-creates a default Central Warehouse
for the client if none exists.

**Auth:** JWT

**Query parameters:** None

**Success response (200):** Array of `StockLocation` records.

### GET /stock-locations/:id

**Purpose:** Get a stock location.

**Auth:** JWT

**Path parameters:** `id`

**Success response (200):** `StockLocation` record.

**Errors:**
- `404` — `{ error: "Not found" }`

### POST /stock-locations

**Purpose:** Create a stock location.

**Auth:** JWT

**Request body:** Location fields + `clientId` (server-side).

**Success response (201):** Created `StockLocation`.

### PUT /stock-locations/:id

**Purpose:** Update a stock location.

**Auth:** JWT

### DELETE /stock-locations/:id

**Purpose:** Delete a stock location.

**Auth:** JWT

**Success response (200):** `{ success: true }`

**Database entities:** `StockLocation`

---

## Stock summary

### GET /stock-summary

**Purpose:** Location-wise stock breakdown and total company stock for every
active product, with marketplace reservations subtracted from available stock.

**Auth:** JWT

**Query parameters:**
| Parameter | Type | Description |
|---|---|---|
| productId | string | No | Single product |

**Success response (200):** Array of `{ productId, sku, name,
totalCompanyStock, reservedStock, availableStock, locationBreakdown[] }`.

**Database entities:** `StockMovement`, `StockLocation`, `Product`,
`MarketplaceAllocation`

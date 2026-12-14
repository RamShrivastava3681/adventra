# 06 — API Inventory

Generated from the repository by scanning every `router.<method>(...)` registration, including mounted routers. **495 registrations** across **13 files**.

- Role guards present: **57** registrations (11.5%).
- Mutations (POST/PUT/PATCH/DELETE): **286**; of these **232** have no role guard (`authMiddleware` only).
- Auth is applied at router level in `bulk-payments.ts`, `cash-flow.ts` and `eway-bill.ts`; the table marks those "yes (router)".
- Methods shown as `GET+POST` are `router.route(...)` chains that define both.
- `(/amazon/live)` and `(/amazon/simulator)` are template-literal bases; the concrete paths append the suffix shown in the source.
- Named middleware (`WAREHOUSE`, `FINANCE`, `requireBulkPayWrite`, `requireCashFlowWrite`, `requireCashFlowAdmin`) is expanded to the roles it enforces.

## 1. Coverage by file

| File | Registrations | Role-guarded |
|---|---|---|
| `amazon-easy-ship.ts` | 24 | 10 |
| `amazon-integration.ts` | 49 | 0 |
| `amazon-live-workflow.ts` | 18 | 0 |
| `amazon-simulator.ts` | 20 | 0 |
| `bulk-payments.ts` | 7 | 3 |
| `cash-flow.ts` | 43 | 20 |
| `eway-bill.ts` | 15 | 0 |
| `flipkart-integration.ts` | 11 | 0 |
| `index.ts` | 241 | 24 |
| `marketplace-channels.ts` | 2 | 0 |
| `myntra-integration.ts` | 21 | 0 |
| `reports.ts` | 13 | 0 |
| `tally.ts` | 31 | 0 |

## 2. Full registration list

### `amazon-easy-ship.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 54 | GET | `/amazon/easy-ship/board` | yes | — |
| 56 | GET | `/amazon/easy-ship/inventory` | yes | — |
| 55 | GET | `/amazon/easy-ship/orders/:id` | yes | — |
| 134 | GET | `/amazon/return-requests` | yes | — |
| 136 | POST | `/amazon/return-requests/:id/in-transit` | yes | operations / factor_admin / super_admin |
| 140 | POST | `/amazon/return-requests/:id/inspect` | yes | operations / factor_admin / super_admin |
| 138 | POST | `/amazon/return-requests/:id/receive` | yes | operations / factor_admin / super_admin |
| 135 | POST | `/amazon/return-requests/sync` | yes | — |
| 120 | POST | `/goods-sales-orders/:id/cancellation/reason` | yes | — |
| 128 | POST | `/goods-sales-orders/:id/cancellation/release-request` | yes | — |
| 124 | POST | `/goods-sales-orders/:id/cancellation/reversal` | yes | operations / factor_admin / super_admin |
| 114 | POST | `/goods-sales-orders/:id/easy-ship/confirm-pickup` | yes | operations / factor_admin / super_admin |
| 110 | POST | `/goods-sales-orders/:id/easy-ship/manual-pickup` | yes | — |
| 106 | POST | `/goods-sales-orders/:id/easy-ship/schedule` | yes | operations / factor_admin / super_admin |
| 89 | POST | `/goods-sales-orders/:id/marketplace-invoice/generate` | yes | — |
| 59 | POST | `/goods-sales-orders/:id/marketplace-pick-pack` | yes | operations / factor_admin / super_admin |
| 79 | GET | `/goods-sales-orders/:id/packing-slip` | yes | — |
| 69 | POST | `/goods-sales-orders/:id/packing-slip` | yes | — |
| 83 | POST | `/goods-sales-orders/:id/packing-slip/verify` | yes | operations / factor_admin / super_admin |
| 101 | GET | `/marketplace-credit-notes` | yes | — |
| 102 | POST | `/marketplace-credit-notes/:id/review` | yes | treasury / factor_admin / super_admin |
| 94 | GET | `/marketplace-invoices` | yes | — |
| 99 | POST | `/marketplace-invoices/:id/finalize` | yes | treasury / factor_admin / super_admin |
| 95 | GET | `/marketplace-invoices/:id/pdf` | yes | — |

### `amazon-integration.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 1151 | GET | `/amazon/application-status` | yes | — |
| 868 | GET | `/amazon/diagnostics` | yes | — |
| 723 | GET | `/amazon/exceptions` | yes | — |
| 766 | PUT | `/amazon/exceptions/:exceptionId/resolve` | yes | — |
| 791 | PUT | `/amazon/exceptions/:exceptionId/retry` | yes | — |
| 737 | GET | `/amazon/exceptions/open` | yes | — |
| 751 | GET | `/amazon/exceptions/reason/:reason` | yes | — |
| 615 | POST | `/amazon/finance/orders/:orderId/settlement-match` | yes | — |
| 611 | POST | `/amazon/finance/orders/:orderId/settlement-preview` | yes | — |
| 607 | GET | `/amazon/finance/settlement-reports` | yes | — |
| 352 | POST | `/amazon/fulfilment/create-task` | yes | — |
| 385 | PUT | `/amazon/fulfilment/dispatch` | yes | — |
| 1363 | GET | `/amazon/inventory` | yes | — |
| 1379 | GET | `/amazon/inventory/aggregate` | yes | — |
| 233 | GET | `/amazon/invoices` | yes | — |
| 261 | POST | `/amazon/invoices` | yes | — |
| 246 | GET | `/amazon/invoices/by-order/:amazonOrderId` | yes | — |
| 317 | PUT | `/amazon/invoices/mark-received` | yes | — |
| 295 | PUT | `/amazon/invoices/status` | yes | — |
| 1395 | GET | `/amazon/listings` | yes | — |
| 1411 | GET | `/amazon/listings/aggregate` | yes | — |
| 97 | GET | `/amazon/orders` | yes | — |
| 112 | GET | `/amazon/orders/:amazonOrderId` | yes | — |
| 1427 | GET | `/amazon/orders/:amazonOrderId/items` | yes | — |
| 128 | PUT | `/amazon/orders/:amazonOrderId/status` | yes | — |
| 47 | POST | `/amazon/orders/import` | yes | — |
| 513 | GET | `/amazon/refunds` | yes | — |
| 526 | POST | `/amazon/refunds` | yes | — |
| 558 | PUT | `/amazon/refunds/:refundId/status` | yes | — |
| 592 | PUT | `/amazon/refunds/check-existence` | yes | — |
| 578 | GET | `/amazon/refunds/order/:amazonOrderId` | yes | — |
| 414 | GET | `/amazon/returns` | yes | — |
| 431 | POST | `/amazon/returns` | yes | — |
| 464 | PUT | `/amazon/returns/:returnId/status` | yes | — |
| 484 | PUT | `/amazon/returns/finalize` | yes | — |
| 624 | GET | `/amazon/settlements` | yes | — |
| 637 | POST | `/amazon/settlements` | yes | — |
| 668 | PUT | `/amazon/settlements/:settlementId/status` | yes | — |
| 688 | PUT | `/amazon/settlements/reconcile/:settlementId` | yes | — |
| 707 | GET | `/amazon/settlements/summary` | yes | — |
| 339 | GET | `/amazon/shipments` | yes | — |
| 151 | GET | `/amazon/sku-mappings` | yes | — |
| 165 | POST | `/amazon/sku-mappings` | yes | — |
| 216 | GET | `/amazon/sku-mappings/unmapped` | yes | — |
| 202 | GET | `/amazon/sku-mappings/validate/:amazonSku` | yes | — |
| 971 | GET | `/amazon/sp-api/diagnostics` | yes | — |
| 831 | POST | `/amazon/sync` | yes | — |
| 812 | GET | `/amazon/sync-logs` | yes | — |
| 1347 | GET | `/amazon/sync-status` | yes | — |

### `amazon-live-workflow.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 29 | GET | `(/amazon/live)` | yes | — |
| 30 | POST | `(/amazon/live)` | yes | — |
| 31 | POST | `(/amazon/live)` | yes | — |
| 32 | POST | `(/amazon/live)` | yes | — |
| 33 | POST | `(/amazon/live)` | yes | — |
| 35 | POST | `(/amazon/live)` | yes | — |
| 36 | POST | `(/amazon/live)` | yes | — |
| 37 | POST | `(/amazon/live)` | yes | — |
| 42 | POST | `(/amazon/live)` | yes | — |
| 44 | POST | `(/amazon/live)` | yes | — |
| 45 | POST | `(/amazon/live)` | yes | — |
| 46 | POST | `(/amazon/live)` | yes | — |
| 52 | POST | `(/amazon/live)` | yes | — |
| 53 | POST | `(/amazon/live)` | yes | — |
| 54 | POST | `(/amazon/live)` | yes | — |
| 59 | POST | `(/amazon/live)` | yes | — |
| 61 | POST | `(/amazon/live)` | yes | — |
| 68 | GET | `/g, ` | yes | — |

### `amazon-simulator.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 32 | GET | `(/amazon/simulator)` | yes | — |
| 33 | POST | `(/amazon/simulator)` | yes | — |
| 34 | POST | `(/amazon/simulator)` | yes | — |
| 36 | POST | `(/amazon/simulator)` | yes | — |
| 37 | POST | `(/amazon/simulator)` | yes | — |
| 38 | POST | `(/amazon/simulator)` | yes | — |
| 40 | POST | `(/amazon/simulator)` | yes | — |
| 41 | POST | `(/amazon/simulator)` | yes | — |
| 42 | POST | `(/amazon/simulator)` | yes | — |
| 47 | POST | `(/amazon/simulator)` | yes | — |
| 49 | POST | `(/amazon/simulator)` | yes | — |
| 50 | POST | `(/amazon/simulator)` | yes | — |
| 51 | POST | `(/amazon/simulator)` | yes | — |
| 57 | POST | `(/amazon/simulator)` | yes | — |
| 58 | POST | `(/amazon/simulator)` | yes | — |
| 59 | POST | `(/amazon/simulator)` | yes | — |
| 64 | POST | `(/amazon/simulator)` | yes | — |
| 66 | POST | `(/amazon/simulator)` | yes | — |
| 75 | POST | `(/amazon/simulator)` | yes | — |
| 82 | GET | `/g, ` | yes | — |

### `bulk-payments.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 267 | GET | `/bulk-payments/balance/:debtorId` | yes (router) | — |
| 292 | GET | `/bulk-payments/history` | yes (router) | — |
| 123 | GET | `/bulk-payments/ledger/:debtorId` | yes (router) | — |
| 101 | POST | `/bulk-payments/process` | yes (router) | factor_admin / super_admin / treasury |
| 142 | POST | `/bulk-payments/process-purchase` | yes (router) | factor_admin / super_admin / treasury |
| 279 | GET | `/bulk-payments/purchase-balance/:vendorId` | yes (router) | — |
| 330 | POST | `/bulk-payments/reverse/:paymentId` | yes (router) | factor_admin / super_admin / treasury |

### `cash-flow.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 79 | GET | `/cash-accounts` | yes (router) | — |
| 98 | POST | `/cash-accounts` | yes (router) | factor_admin / treasury |
| 151 | DELETE | `/cash-accounts/:id` | yes (router) | factor_admin / treasury |
| 88 | GET | `/cash-accounts/:id` | yes (router) | — |
| 125 | PUT | `/cash-accounts/:id` | yes (router) | factor_admin / treasury |
| 169 | POST | `/cash-accounts/:id/reconcile` | yes (router) | factor_admin / treasury |
| 412 | GET | `/cash-flow/commitments` | yes (router) | — |
| 420 | POST | `/cash-flow/commitments` | yes (router) | factor_admin / treasury |
| 461 | DELETE | `/cash-flow/commitments/:id` | yes (router) | factor_admin / treasury |
| 449 | PUT | `/cash-flow/commitments/:id` | yes (router) | factor_admin / treasury |
| 600 | GET | `/cash-flow/forecast` | yes (router) | — |
| 618 | GET | `/cash-flow/forecast/daily` | yes (router) | — |
| 640 | GET | `/cash-flow/forecast/monthly` | yes (router) | — |
| 629 | GET | `/cash-flow/forecast/weekly` | yes (router) | — |
| 857 | GET | `/cash-flow/gst-collection` | yes (router) | — |
| 216 | GET | `/cash-flow/inflows` | yes (router) | — |
| 235 | POST | `/cash-flow/inflows` | yes (router) | factor_admin / treasury |
| 303 | DELETE | `/cash-flow/inflows/:id` | yes (router) | factor_admin / treasury |
| 225 | GET | `/cash-flow/inflows/:id` | yes (router) | — |
| 277 | PUT | `/cash-flow/inflows/:id` | yes (router) | factor_admin / treasury |
| 315 | GET | `/cash-flow/outflows` | yes (router) | — |
| 334 | POST | `/cash-flow/outflows` | yes (router) | factor_admin / treasury |
| 400 | DELETE | `/cash-flow/outflows/:id` | yes (router) | factor_admin / treasury |
| 324 | GET | `/cash-flow/outflows/:id` | yes (router) | — |
| 375 | PUT | `/cash-flow/outflows/:id` | yes (router) | factor_admin / treasury |
| 683 | GET | `/cash-flow/planned-pos` | yes (router) | — |
| 473 | GET | `/cash-flow/recurring` | yes (router) | — |
| 481 | POST | `/cash-flow/recurring` | yes (router) | factor_admin / treasury |
| 526 | DELETE | `/cash-flow/recurring/:id` | yes (router) | factor_admin / treasury |
| 514 | PUT | `/cash-flow/recurring/:id` | yes (router) | factor_admin / treasury |
| 49 | GET | `/cash-flow/settings` | yes (router) | — |
| 59 | PUT | `/cash-flow/settings` | yes (router) | factor_admin |
| 538 | GET | `/cash-flow/settlements` | yes (router) | — |
| 546 | POST | `/cash-flow/settlements` | yes (router) | factor_admin / treasury |
| 588 | DELETE | `/cash-flow/settlements/:id` | yes (router) | factor_admin / treasury |
| 576 | PUT | `/cash-flow/settlements/:id` | yes (router) | factor_admin / treasury |
| 948 | GET | `/cash-flow/summary` | yes (router) | — |
| 701 | GET | `/cash-flow/trace/:sourceType/:sourceId` | yes (router) | — |
| 653 | GET | `/cash-flow/uninvoiced-pos` | yes (router) | — |
| 896 | GET | `/marketplace-demo/invoices` | yes (router) | — |
| 888 | GET | `/marketplace-demo/orders` | yes (router) | — |
| 904 | POST | `/marketplace-demo/orders` | yes (router) | — |
| 933 | POST | `/marketplace-demo/orders/:id/payment` | yes (router) | — |

### `eway-bill.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 222 | GET | `/eway-bill-config` | yes (router) | — |
| 18 | GET | `/eway-bill-credentials` | yes (router) | — |
| 83 | POST | `/eway-bill-credentials` | yes (router) | — |
| 181 | DELETE | `/eway-bill-credentials/:id` | yes (router) | — |
| 49 | GET | `/eway-bill-credentials/:id` | yes (router) | — |
| 135 | PUT | `/eway-bill-credentials/:id` | yes (router) | — |
| 198 | POST | `/eway-bill-credentials/:id/test` | yes (router) | — |
| 234 | GET | `/eway-bills` | yes (router) | — |
| 258 | POST | `/eway-bills` | yes (router) | — |
| 247 | GET | `/eway-bills/:id` | yes (router) | — |
| 336 | POST | `/eway-bills/:id/cancel` | yes (router) | — |
| 361 | POST | `/eway-bills/:id/extend` | yes (router) | — |
| 381 | POST | `/eway-bills/:id/sync` | yes (router) | — |
| 308 | POST | `/eway-bills/:id/vehicle` | yes (router) | — |
| 393 | GET | `/eway-bills/dispatch/:dispatchId` | yes (router) | — |

### `flipkart-integration.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 299 | GET | `/flipkart/application-status` | yes | — |
| 495 | POST | `/flipkart/demo-seed` | yes | — |
| 359 | GET | `/flipkart/inventory` | yes | — |
| 374 | GET | `/flipkart/inventory/aggregate` | yes | — |
| 391 | GET | `/flipkart/listings` | yes | — |
| 406 | GET | `/flipkart/listings/aggregate` | yes | — |
| 328 | GET | `/flipkart/orders` | yes | — |
| 343 | GET | `/flipkart/orders/:id` | yes | — |
| 423 | GET | `/flipkart/returns` | yes | — |
| 461 | POST | `/flipkart/sync` | yes | — |
| 440 | GET | `/flipkart/sync-status` | yes | — |

### `index.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 10287 | GET | `/account-transactions/:accountId` | yes | — |
| 379 | GET | `/admin/users` | yes | — |
| 415 | GET | `/admin/users/:managerId/reports` | yes | — |
| 398 | DELETE | `/admin/users/:userId` | yes | — |
| 408 | PUT | `/admin/users/:userId/assign-manager` | yes | — |
| 384 | POST | `/admin/users/create` | yes | — |
| 405 | GET | `/admin/users/managers` | yes | — |
| 391 | PUT | `/admin/users/role` | yes | — |
| 10017 | GET | `/advances` | yes | — |
| 10063 | POST | `/advances` | yes | — |
| 10079 | DELETE | `/advances/:id` | yes | — |
| 10072 | PUT | `/advances/:id` | yes | — |
| 10133 | GET | `/alerts` | yes | — |
| 10140 | PUT | `/alerts/:id/read` | yes | — |
| 10147 | POST | `/alerts/generate` | yes | — |
| 8388 | GET | `/approvals/:token` | **no** | public |
| 8432 | POST | `/approvals/:token/respond` | **no** | public |
| 10094 | GET | `/audit/activity` | yes | — |
| 361 | POST | `/auth/login` | **no** | — |
| 369 | POST | `/auth/logout` | **no** | — |
| 373 | GET | `/auth/me` | yes | — |
| 374 | PUT | `/auth/profile` | yes | — |
| 358 | POST | `/auth/signup` | **no** | — |
| 10881 | GET | `/balance-entries` | yes | — |
| 10888 | POST | `/balance-entries` | yes | — |
| 10909 | DELETE | `/balance-entries/:id` | yes | — |
| 10902 | PUT | `/balance-entries/:id` | yes | — |
| 3667 | POST | `/bank-reconciliation/apply` | yes | requireRole("factor_admin", "treasury") |
| 3643 | POST | `/bank-reconciliation/reconcile` | yes | requireRole("factor_admin", "treasury") |
| 807 | GET | `/catalogue-settings` | yes | — |
| 815 | PUT | `/catalogue-settings` | yes | — |
| 10196 | GET | `/chart-of-accounts` | yes | — |
| 10203 | POST | `/chart-of-accounts` | yes | — |
| 10219 | DELETE | `/chart-of-accounts/:id` | yes | — |
| 10212 | PUT | `/chart-of-accounts/:id` | yes | — |
| 10228 | POST | `/chart-of-accounts/seed` | yes | — |
| 1679 | GET | `/command-summary` | yes | — |
| 10803 | GET | `/credit-debit-notes` | yes | — |
| 10818 | POST | `/credit-debit-notes` | yes | — |
| 10871 | DELETE | `/credit-debit-notes/:id` | yes | — |
| 10829 | PUT | `/credit-debit-notes/:id` | yes | requireRole("checker") |
| 11014 | GET | `/crm/activities` | yes | — |
| 11021 | POST | `/crm/activities` | yes | — |
| 11042 | DELETE | `/crm/activities/:id` | yes | — |
| 11035 | PUT | `/crm/activities/:id` | yes | — |
| 10941 | GET | `/crm/leads` | yes | — |
| 10948 | POST | `/crm/leads` | yes | — |
| 10966 | DELETE | `/crm/leads/:id` | yes | — |
| 10959 | PUT | `/crm/leads/:id` | yes | — |
| 10976 | GET | `/crm/opportunities` | yes | — |
| 10983 | POST | `/crm/opportunities` | yes | — |
| 11004 | DELETE | `/crm/opportunities/:id` | yes | — |
| 10997 | PUT | `/crm/opportunities/:id` | yes | — |
| 11241 | GET | `/dashboard` | yes | — |
| 1509 | GET | `/debtors` | yes | — |
| 1525 | POST | `/debtors` | yes | — |
| 1583 | DELETE | `/debtors/:id` | yes | — |
| 1516 | GET | `/debtors/:id` | yes | — |
| 1576 | PUT | `/debtors/:id` | yes | — |
| 1601 | GET | `/debtors/:id/payment-terms` | yes | — |
| 1610 | POST | `/debtors/:id/payment-terms` | yes | — |
| 1655 | DELETE | `/debtors/:id/payment-terms/:termId` | yes | — |
| 1627 | PUT | `/debtors/:id/payment-terms/:termId` | yes | — |
| 1642 | POST | `/debtors/:id/payment-terms/:termId/set-default` | yes | — |
| 11422 | POST | `/document-extract` | yes | — |
| 9973 | GET | `/expenses` | yes | — |
| 9983 | POST | `/expenses` | yes | — |
| 10007 | DELETE | `/expenses/:id` | yes | — |
| 10000 | PUT | `/expenses/:id` | yes | — |
| 11163 | GET | `/forecast` | yes | — |
| 11178 | GET | `/forecast-variables` | yes | — |
| 11221 | POST | `/forecast-variables/recompute` | yes | — |
| 8836 | GET | `/goods-dispatches` | yes | — |
| 8854 | POST | `/goods-dispatches` | yes | — |
| 9663 | DELETE | `/goods-dispatches/:id` | yes | — |
| 9683 | GET | `/goods-dispatches/:id` | yes | — |
| 9594 | PUT | `/goods-dispatches/:id` | yes | — |
| 9113 | POST | `/goods-dispatches/:id/cancel` | yes | — |
| 8969 | POST | `/goods-dispatches/:id/confirm` | yes | — |
| 9745 | POST | `/goods-dispatches/:id/deliver` | yes | — |
| 9695 | GET | `/goods-dispatches/:id/packing-slip` | yes | — |
| 9720 | GET | `/goods-dispatches/:id/pdf` | yes | — |
| 9829 | POST | `/goods-dispatches/:id/return` | yes | — |
| 9266 | POST | `/goods-dispatches/:id/send-back` | yes | requireRole("treasury", "factor_admin") |
| 9312 | POST | `/goods-dispatches/:id/shipping-status` | yes | — |
| 9172 | POST | `/goods-dispatches/:id/submit-to-finance` | yes | requireRole("operations", "factor_admin") |
| 5504 | GET | `/goods-purchase-orders` | yes | — |
| 5565 | POST | `/goods-purchase-orders` | yes | — |
| 5823 | DELETE | `/goods-purchase-orders/:id` | yes | — |
| 5606 | PUT | `/goods-purchase-orders/:id` | yes | — |
| 5679 | POST | `/goods-purchase-orders/:id/checker-approve` | yes | requireRole("checker") |
| 7072 | GET | `/goods-purchase-orders/:id/pdf` | yes | — |
| 8216 | POST | `/goods-purchase-orders/:id/send-to-supplier` | yes | — |
| 5511 | GET | `/goods-purchase-orders/pending-invoices` | yes | — |
| 5533 | GET | `/goods-purchase-orders/proforma-pending` | yes | — |
| 6167 | GET | `/goods-receipts` | yes | — |
| 6176 | POST | `/goods-receipts` | yes | — |
| 6542 | DELETE | `/goods-receipts/:id` | yes | — |
| 6479 | PUT | `/goods-receipts/:id` | yes | — |
| 6366 | POST | `/goods-receipts/:id/cancel` | yes | — |
| 6250 | POST | `/goods-receipts/:id/confirm` | yes | — |
| 6639 | GET | `/goods-sales-orders` | yes | — |
| 6712 | POST | `/goods-sales-orders` | yes | — |
| 6949 | DELETE | `/goods-sales-orders/:id` | yes | — |
| 6833 | PUT | `/goods-sales-orders/:id` | yes | — |
| 7228 | GET+POST | `/goods-sales-orders/:id/amazon-confirmation` | **no** | — |
| 7245 | POST | `/goods-sales-orders/:id/amazon-delivery-check` | yes | requireRole("operations", "factor_admin", "super_admin") |
| 7432 | POST | `/goods-sales-orders/:id/checker-approve` | yes | requireRole("checker", "factor_admin", "super_admin") |
| 7256 | GET+POST | `/goods-sales-orders/:id/demo-settlement` | **no** | — |
| 7211 | POST | `/goods-sales-orders/:id/marketplace-dispatch` | yes | requireRole("operations", "factor_admin", "super_admin") |
| 6979 | GET | `/goods-sales-orders/:id/marketplace-invoice` | yes | — |
| 7181 | GET+POST | `/goods-sales-orders/:id/marketplace-pick-list` | **no** | — |
| 7149 | POST | `/goods-sales-orders/:id/marketplace-reserve` | yes | requireRole("operations", "factor_admin", "super_admin") |
| 7007 | GET | `/goods-sales-orders/:id/packing-list` | yes | — |
| 6962 | GET | `/goods-sales-orders/:id/pdf` | yes | — |
| 7095 | POST | `/goods-sales-orders/:id/sales-review` | yes | — |
| 8289 | POST | `/goods-sales-orders/:id/send-to-debtor` | yes | — |
| 7028 | GET | `/goods-sales-orders/:id/stock-check` | yes | — |
| 7267 | POST | `/goods-sales-orders/:id/warehouse-approve` | yes | requireRole("operations", "factor_admin", "super_admin") |
| 7568 | POST | `/goods-sales-orders/:id/warehouse-signoff` | yes | — |
| 6646 | GET | `/goods-sales-orders/next-buyer-order-no` | yes | — |
| 6658 | GET | `/goods-sales-orders/pending-invoices` | yes | — |
| 6680 | GET | `/goods-sales-orders/proforma-pending` | yes | — |
| 10919 | GET | `/invoice-templates` | yes | — |
| 10927 | PUT | `/invoice-templates` | yes | — |
| 2422 | GET | `/invoices` | yes | — |
| 2818 | POST | `/invoices` | yes | — |
| 4032 | DELETE | `/invoices/:id` | yes | — |
| 2432 | GET | `/invoices/:id` | yes | — |
| 3745 | PUT | `/invoices/:id` | yes | — |
| 3503 | DELETE | `/invoices/:id/irn` | yes | — |
| 3408 | POST | `/invoices/:id/irn` | yes | — |
| 3314 | POST | `/invoices/:id/issue` | yes | — |
| 2473 | GET | `/invoices/:id/pdf` | yes | — |
| 2443 | GET | `/invoices/:id/qr` | yes | — |
| 2633 | POST | `/invoices/:id/record-irn-ewb` | yes | — |
| 2154 | GET | `/invoices/:id/remind-debtor/:token` | **no** | public |
| 2716 | POST | `/invoices/:id/send-noa` | yes | — |
| 11065 | POST | `/invoices/:id/send-reminder` | yes | — |
| 2571 | POST | `/invoices/:id/tally-confirm` | yes | — |
| 2507 | GET | `/invoices/:id/tally-xml` | yes | — |
| 10238 | GET | `/journals` | yes | — |
| 10255 | POST | `/journals` | yes | — |
| 10276 | DELETE | `/journals/:id` | yes | — |
| 10245 | GET | `/journals/:id` | yes | — |
| 11876 | GET | `/marketplace-allocations` | yes | — |
| 11890 | POST | `/marketplace-allocations` | yes | — |
| 11975 | POST | `/marketplace-allocations/:id/reverse` | yes | — |
| 12008 | POST | `/marketplace-allocations/consume` | yes | — |
| 11303 | GET | `/noa/:token` | **no** | public |
| 11316 | POST | `/noa/:token/respond` | **no** | public |
| 1853 | GET | `/payment-receipts` | yes | — |
| 1860 | POST | `/payment-receipts` | yes | — |
| 2003 | POST | `/payment-receipts/:id/reject` | yes | requireRole("treasury", "factor_admin") |
| 1904 | POST | `/payment-receipts/:id/verify` | yes | requireRole("treasury", "factor_admin") |
| 5474 | GET | `/po-clauses` | yes | — |
| 5483 | POST | `/po-clauses` | yes | — |
| 5492 | DELETE | `/po-clauses/:id` | yes | — |
| 576 | GET | `/products` | yes | — |
| 649 | POST | `/products` | yes | — |
| 759 | DELETE | `/products/:id` | yes | — |
| 584 | GET | `/products/:id` | yes | — |
| 714 | PUT | `/products/:id` | yes | — |
| 728 | POST | `/products/bulk-variants` | yes | — |
| 564 | GET | `/products/check-sku` | yes | — |
| 513 | POST | `/products/create-hierarchy` | yes | — |
| 5054 | GET | `/proformas/:id/pdf` | yes | — |
| 4194 | GET | `/purchase-invoices` | yes | — |
| 4206 | POST | `/purchase-invoices` | yes | — |
| 4707 | DELETE | `/purchase-invoices/:id` | yes | — |
| 4390 | PUT | `/purchase-invoices/:id` | yes | — |
| 10695 | POST | `/purchase-invoices/:id/apply-credit` | yes | — |
| 2490 | GET | `/purchase-invoices/:id/pdf` | yes | — |
| 11086 | POST | `/purchase-invoices/:id/send-reminder` | yes | — |
| 4743 | GET | `/purchase-orders` | yes | — |
| 4750 | POST | `/purchase-orders` | yes | — |
| 5038 | DELETE | `/purchase-orders/:id` | yes | — |
| 4804 | PUT | `/purchase-orders/:id` | yes | — |
| 5233 | POST | `/purchase-orders/:id/convert-to-so` | yes | — |
| 5414 | POST | `/purchase-orders/:id/send` | yes | requireRole("treasury", "factor_admin") |
| 5327 | POST | `/purchase-orders/from-sales-order` | yes | requireRole("treasury", "factor_admin") |
| 10317 | GET | `/purchase-returns` | yes | — |
| 10344 | POST | `/purchase-returns` | yes | — |
| 10329 | GET | `/purchase-returns/:id` | yes | — |
| 10486 | POST | `/purchase-returns/:id/approve` | yes | requireRole("checker") |
| 10669 | POST | `/purchase-returns/:id/cancel` | yes | — |
| 10623 | POST | `/purchase-returns/:id/reject` | yes | requireRole("checker") |
| 2524 | GET | `/receipts/:id/tally-xml` | yes | — |
| 11052 | GET | `/reminder-logs` | yes | — |
| 11125 | GET | `/reminder-settings` | yes | — |
| 11135 | PUT | `/reminder-settings` | yes | — |
| 11107 | POST | `/reminders/run` | yes | — |
| 11295 | GET | `/requests` | yes | — |
| 11298 | PUT | `/requests/:id/status` | yes | — |
| 491 | PUT | `/sku-masters/:id` | yes | requireRole("factor_admin", "super_admin") |
| 477 | GET | `/sku-masters/:type` | yes | — |
| 483 | POST | `/sku-masters/:type` | yes | requireRole("factor_admin", "super_admin") |
| 11721 | GET | `/stock-locations` | yes | — |
| 11755 | POST | `/stock-locations` | yes | — |
| 11774 | DELETE | `/stock-locations/:id` | yes | — |
| 11746 | GET | `/stock-locations/:id` | yes | — |
| 11766 | PUT | `/stock-locations/:id` | yes | — |
| 864 | GET | `/stock-movements` | yes | — |
| 886 | POST | `/stock-movements` | yes | — |
| 1365 | DELETE | `/stock-movements/:id` | yes | — |
| 1420 | PUT | `/stock-movements/:id` | yes | — |
| 1315 | POST | `/stock-movements/:id/cancel` | yes | — |
| 1267 | POST | `/stock-movements/:id/confirm` | yes | — |
| 1125 | POST | `/stock-movements/bulk` | yes | — |
| 1013 | POST | `/stock-movements/manual` | yes | — |
| 11789 | GET | `/stock-summary` | yes | — |
| 12060 | POST | `/stock-transfers` | yes | — |
| 12185 | POST | `/stock-transfers/:transferId/receive` | yes | — |
| 11284 | GET | `/submissions` | yes | — |
| 11281 | POST | `/submissions` | yes | — |
| 11290 | DELETE | `/submissions/:id` | yes | — |
| 11287 | PUT | `/submissions/:id` | yes | — |
| 2073 | GET | `/suppliers` | yes | — |
| 2080 | POST | `/suppliers` | yes | — |
| 2094 | DELETE | `/suppliers/:id` | yes | — |
| 2087 | PUT | `/suppliers/:id` | yes | — |
| 10686 | GET | `/suppliers/:id/credits` | yes | — |
| 1800 | GET | `/timeline/:docType/:docId` | yes | — |
| 1809 | POST | `/timeline/:docType/:docId` | yes | — |
| 2112 | GET | `/transporters` | yes | — |
| 2119 | POST | `/transporters` | yes | — |
| 2135 | DELETE | `/transporters/:id` | yes | — |
| 2128 | PUT | `/transporters/:id` | yes | — |
| 11359 | POST | `/upload` | yes | — |
| 11517 | DELETE | `/upload/*` | yes | — |
| 11501 | GET | `/upload/*/url` | yes | — |
| 11533 | GET | `/user-progress` | yes | — |
| 440 | GET | `/users/:id` | yes | — |
| 2032 | GET | `/vendors` | yes | — |
| 2039 | POST | `/vendors` | yes | — |
| 2055 | DELETE | `/vendors/:id` | yes | — |
| 2048 | PUT | `/vendors/:id` | yes | — |
| 2016 | GET | `/workflow-settings` | yes | — |
| 2023 | PUT | `/workflow-settings` | yes | — |
| 1707 | GET | `/workflow-tasks` | yes | — |
| 1791 | GET | `/workflow-tasks/doc/:docType/:docId` | yes | — |

### `marketplace-channels.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 52 | GET | `/channels/:channel/dashboard` | yes | — |
| 75 | POST | `/channels/:channel/sync` | yes | — |

### `myntra-integration.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 399 | GET | `/myntra/events` | yes | — |
| 242 | POST | `/myntra/failureinventory/update` | **no** | — |
| 391 | GET | `/myntra/inventory` | yes | — |
| 416 | POST | `/myntra/inventory/push` | yes | — |
| 451 | POST | `/myntra/inventory/search` | yes | — |
| 373 | GET | `/myntra/orders` | yes | — |
| 486 | POST | `/myntra/orders/:id/accept` | yes | — |
| 579 | GET | `/myntra/orders/:id/invoice` | yes | — |
| 515 | POST | `/myntra/orders/:id/ready-to-dispatch` | yes | — |
| 532 | POST | `/myntra/orders/:id/refresh` | yes | — |
| 499 | POST | `/myntra/orders/:id/reject` | yes | — |
| 580 | GET | `/myntra/orders/:id/shipping-label` | yes | — |
| 382 | GET | `/myntra/returns` | yes | — |
| 348 | GET | `/myntra/status` | yes | — |
| 133 | POST | `/myntra/storefront/v4/order/:sellerOrderId` | **no** | — |
| 227 | POST | `/myntra/storefront/v4/order/:sellerOrderId/:eventType` | **no** | — |
| 226 | PUT | `/myntra/storefront/v4/order/:sellerOrderId/:eventType` | **no** | — |
| 230 | GET | `/myntra/storefront/v4/packet/downloadinvoice/:packetId` | **no** | — |
| 289 | POST | `/myntra/storefront/v4/return/:id` | **no** | — |
| 314 | POST | `/myntra/storefront/v4/return/:id/update` | **no** | — |
| 313 | PUT | `/myntra/storefront/v4/return/:id/update` | **no** | — |

### `reports.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 708 | GET | `/reports/advances` | yes | — |
| 401 | GET | `/reports/aging` | yes | — |
| 970 | GET | `/reports/balance-sheet` | yes | — |
| 280 | GET | `/reports/buyers` | yes | — |
| 547 | GET | `/reports/debtors` | yes | — |
| 770 | GET | `/reports/expenses` | yes | — |
| 808 | GET | `/reports/inventory` | yes | — |
| 867 | GET | `/reports/portfolio` | yes | — |
| 1302 | GET | `/reports/profit-loss` | yes | — |
| 495 | GET | `/reports/proformas` | yes | — |
| 354 | GET | `/reports/purchase-invoices` | yes | — |
| 304 | GET | `/reports/sales-invoices` | yes | — |
| 679 | GET | `/reports/suppliers` | yes | — |

### `tally.ts`

| Line | Method | Path | Auth | Role guard |
|---|---|---|---|---|
| 425 | GET | `/tally/batches` | yes | — |
| 459 | GET | `/tally/batches/:id` | yes | — |
| 523 | POST | `/tally/batches/:id/confirm-import` | yes | — |
| 482 | GET | `/tally/batches/:id/download` | yes | — |
| 509 | GET | `/tally/batches/:id/errors` | yes | — |
| 497 | GET | `/tally/batches/:id/manifest` | yes | — |
| 545 | POST | `/tally/batches/:id/retry` | yes | — |
| 469 | GET | `/tally/batches/:id/xml` | yes | — |
| 74 | GET | `/tally/config` | yes | — |
| 88 | PUT | `/tally/config` | yes | — |
| 392 | POST | `/tally/export` | yes | — |
| 631 | GET | `/tally/instructions` | yes | — |
| 113 | GET | `/tally/masters/customers` | yes | — |
| 158 | POST | `/tally/masters/export` | yes | — |
| 149 | GET | `/tally/masters/ledgers` | yes | — |
| 131 | GET | `/tally/masters/stock-items` | yes | — |
| 122 | GET | `/tally/masters/suppliers` | yes | — |
| 140 | GET | `/tally/masters/units` | yes | — |
| 100 | GET | `/tally/overview` | yes | — |
| 287 | GET | `/tally/records/:exportType` | yes | — |
| 592 | POST | `/tally/reverse-import/commit` | yes | — |
| 612 | POST | `/tally/reverse-import/eway-bill` | yes | — |
| 556 | POST | `/tally/reverse-import/parse` | yes | — |
| 233 | GET | `/tally/transactions/credit-notes` | yes | — |
| 242 | GET | `/tally/transactions/debit-notes` | yes | — |
| 251 | POST | `/tally/transactions/export` | yes | — |
| 224 | GET | `/tally/transactions/payments` | yes | — |
| 206 | GET | `/tally/transactions/purchases` | yes | — |
| 215 | GET | `/tally/transactions/receipts` | yes | — |
| 197 | GET | `/tally/transactions/sales` | yes | — |
| 302 | POST | `/tally/validate` | yes | — |

## 3. Public and unauthenticated endpoints

| Method | Path | File | Control |
|---|---|---|---|
| POST | `/auth/signup` | `index.ts` | auth endpoint (login/signup/logout) |
| POST | `/auth/login` | `index.ts` | auth endpoint (login/signup/logout) |
| POST | `/auth/logout` | `index.ts` | auth endpoint (login/signup/logout) |
| GET | `/invoices/:id/remind-debtor/:token` | `index.ts` | auth endpoint (login/signup/logout) |
| GET+POST | `/goods-sales-orders/:id/marketplace-pick-list` | `index.ts` | auth endpoint (login/signup/logout) |
| GET+POST | `/goods-sales-orders/:id/amazon-confirmation` | `index.ts` | auth endpoint (login/signup/logout) |
| GET+POST | `/goods-sales-orders/:id/demo-settlement` | `index.ts` | auth endpoint (login/signup/logout) |
| GET | `/approvals/:token` | `index.ts` | auth endpoint (login/signup/logout) |
| POST | `/approvals/:token/respond` | `index.ts` | auth endpoint (login/signup/logout) |
| GET | `/noa/:token` | `index.ts` | auth endpoint (login/signup/logout) |
| POST | `/noa/:token/respond` | `index.ts` | auth endpoint (login/signup/logout) |
| POST | `/myntra/storefront/v4/order/:sellerOrderId` | `myntra-integration.ts` | Myntra shared-token webhook |
| PUT | `/myntra/storefront/v4/order/:sellerOrderId/:eventType` | `myntra-integration.ts` | Myntra shared-token webhook |
| POST | `/myntra/storefront/v4/order/:sellerOrderId/:eventType` | `myntra-integration.ts` | Myntra shared-token webhook |
| GET | `/myntra/storefront/v4/packet/downloadinvoice/:packetId` | `myntra-integration.ts` | Myntra shared-token webhook |
| POST | `/myntra/failureinventory/update` | `myntra-integration.ts` | Myntra shared-token webhook |
| POST | `/myntra/storefront/v4/return/:id` | `myntra-integration.ts` | Myntra shared-token webhook |
| PUT | `/myntra/storefront/v4/return/:id/update` | `myntra-integration.ts` | Myntra shared-token webhook |
| POST | `/myntra/storefront/v4/return/:id/update` | `myntra-integration.ts` | Myntra shared-token webhook |

## 4. Contract and quality findings

| ID | Finding | Evidence | Severity |
|---|---|---|---|
| API-01 | No single response naming contract; global snake_case transform plus per-endpoint camelisation | `backend/src/middleware/transform.ts:85-139`, `frontend/src/lib/api-client.ts:8-28` | Medium |
| API-02 | 232 mutations without a role guard | this table | High |
| API-03 | No pagination contract. Some lists paginate, most return a full entity read. | `routes/index.ts`, `routes/reports.ts` | Medium |
| API-04 | Validation/status codes are ad hoc: 400, 401, 403, 409, 422, 500 are used inconsistently | route handlers | Low |
| API-05 | No idempotency key on any create/issue/payment endpoint | all POST routes | High |
| API-06 | No OpenAPI validation of the client against the server; `docs/openapi` is not generated or checked | `docs/openapi` | Medium |
| API-07 | File-stream endpoints (`/pdf`, `/tally-xml`, `/packing-slip`) bypass the JSON transform | `routes/index.ts:2473,2507,9720` | Informational |
| API-08 | Amazon is split across four routers (integration, simulator, live workflow, Easy Ship) with overlapping concerns | `routes/index.ts:11681-11697` | Medium |
| API-09 | `routes/index.ts` is 12,250 lines and mixes every domain; the mounted routers are a partial modularisation only | `routes/index.ts` | High |

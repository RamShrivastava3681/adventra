# 02 — Complete Page and Route Inventory

Source of truth for paths: `frontend/src/routes/routeTree.gen.ts` and the `createFileRoute()` call in each file. There are 69 registered route entries across 71 route files.
"Wall" = the access enforced by the route-wall effect in `frontend/src/routes/app.tsx:300-535`.
"Nav" = whether the page is linked from `buildNavSections()` in the same file.

**Role groups**

| Code | Roles |
|---|---|
| ADM | `factor_admin`, `super_admin` (wall bypassed entirely) |
| OPS | `operations` (+ ADM) |
| CHK | `checker` (+ ADM) |
| TRY | `treasury` (+ ADM) |
| SLS | `sales_rep` (+ ADM) |
| RPM | `reporting_manager` (+ ADM) |
| CLI | `client` — **no branch in the wall**, so URL access is not blocked |
| — | Role not listed → the wall redirects to that role's home page |

Runtime status for every page: **not runtime-verified** (no server/browser session was used). "Implemented" below means the route, component and API calls exist in source.

---

## 1. Public and shell routes

| # | Path | File | Purpose | Nav | Wall | APIs | Entities | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | `/` | `index.tsx` | Marketing/landing entry | public | public | none | — | Redirects/links to auth or app |
| 2 | `/auth` | `auth.tsx` | Sign in / sign up | public | public | `auth.login`, `auth.signup` | User, UserEmail | Public signup is the root of SEC-01 |
| 3 | `/app` | `app.tsx` | Authenticated shell (sidebar, topbar, notifications, view-as) | — | shell | `auth.me`, `workflowTasks.list`, `alerts.list`, `admin.getUser` | User, WorkflowTask, Alert | Contains both nav model and wall model |
| 4 | `/approve/$token` | `approve.$token.tsx` | Public supplier/customer approval page | public link | token | `approvals.get`, `approvals.respond` | GoodsPurchaseOrder / GoodsSalesOrder | Rate-limited token |
| 5 | `/noa/$token` | `noa.$token.tsx` | Public Notice of Assignment response | public link | token | `noa.get`, `noa.respond` | Invoice | Rate-limited token |
| 6 | `/app/invoice-preview/$id` | `invoice-preview.$id.tsx` (102) | Printable invoice preview | deep link | **not allowed for any non-ADM role** | `invoices.get`, `invoices.downloadPdf` | Invoice, Debtor | Sales/OPS users are redirected away (wall gap) |
| 7 | `/app/note-preview/$id` | `note-preview.$id.tsx` (94) | Printable credit/debit note | deep link | **not allowed for any non-ADM role** | `creditDebitNotes.list`, `invoiceTemplates.get` | CreditDebitNote | Same wall gap |
| 8 | `/app/challan/$dispatchId` | `app.challan.$dispatchId.tsx` (172) | Delivery challan print | deep link | ADM/OPS/CHK/TRY (prefix `/app/challan`) | `goodsDispatches.get` | GoodsDispatch | — |

---

## 2. Dashboards and personal

| # | Path | File (LOC) | Purpose | Nav | Wall | APIs | Entities | Notes |
|---|---|---|---|---|---|---|---|---|
| 9 | `/app/dashboard` | `app.dashboard.tsx` (644) | Command Centre / legacy executive dashboard | All | All | `commandSummary.get` via `useCommandData` (legacy) | reads command summary | Legacy branch contains fabricated constants (FUN-01) |
| 10 | `/app/workspace` | `app.workspace.tsx` (935) | Personal workspace / submissions | CHK/TRY/OPS/SLS | All staff | `submissions.*` | Submission | Shows "Leads by Status" title |
| 11 | `/app/reports` | `app.reports.tsx` (193) | "My Reports" team list (reporting manager) | RPM | RPM | `admin.getReports` | User | — |
| 12 | `/app/reporting` | `app.reporting.tsx` (15) | Layout `<Outlet/>` for reporting | All (nav) | ADM/OPS/CHK/TRY/RPM | none | — | — |
| 13 | `/app/reporting/` | `app.reporting.index.tsx` (89) | Reports dashboard (registry cards) | All | same | none | reports registry | — |
| 14 | `/app/reporting/$report` | `app.reporting.$report.tsx` (373) | Single report renderer | via cards | same | `reports.balanceSheet`, `reports.buyers`, `reports.portfolio`, `reports.profitLoss` | many | "Unknown report" fallback |
| 15 | `/app/profile` | `app.profile.tsx` (172) | User profile | topbar | All | `auth.updateProfile` | User | — |

---

## 3. Workbenches

| # | Path | File (LOC) | Purpose | Nav | Wall | APIs | Entities | Notes |
|---|---|---|---|---|---|---|---|---|
| 16 | `/app/sales-workbench` | `app.sales-workbench.tsx` (1,232) | Sales home with in-page tabs | SLS/OPS/ADM | ADM/OPS/SLS | `invoices.list`, `purchaseOrders.list`, `reports.aging`, `workflowTasks.list` | Invoice, PurchaseOrder, WorkflowTask | — |
| 17 | `/app/finance-workbench` | `app.finance-workbench.tsx` (1,020) | Finance home, settlements, demo settlement | TRY/OPS/ADM | ADM/OPS/TRY/CHK | `amazonSettlements.*`, `goodsSalesOrders.*`, `invoices.list`, `purchaseInvoices.list`, `workflowTasks.list` | many | — |
| 18 | `/app/procurement-workbench` | `app.procurement-workbench.tsx` (981) | Procurement home | OPS/ADM | ADM/OPS/CHK/TRY | `goodsPurchaseOrders.list`, `goodsReceipts.list`, `purchaseInvoices.list`, `suppliers.list`, `workflowTasks.list` | many | — |
| 19 | `/app/warehouse-workbench` | `app.warehouse-workbench.tsx` (1,382) | Warehouse home | OPS/ADM | ADM/OPS/CHK/TRY | `amazonOrders.*`, `goodsDispatches.list`, `goodsReceipts.list`, `goodsSalesOrders.list`, `transporters.*`, `workflowTasks.list` | many | — |

---

## 4. Sales and receivables

| # | Path | File (LOC) | Purpose | Nav | Wall | APIs | Entities | Notes |
|---|---|---|---|---|---|---|---|---|
| 20 | `/app/debtors` | `app.debtors.tsx` (1,359) | Customers master (billing/shipping addresses, terms, credit limit) | OPS/SLS/ADM | ADM/OPS/CHK/TRY/SLS | `debtors.*`, `debtors.terms`, `invoices.list` | Debtor, DebtorPaymentTerm, Invoice | Largest master form |
| 21 | `/app/sales-orders` | `app.sales-orders.tsx` (2,301) | Catalogue-backed sales orders | via Sales workbench, OPS/SLS | ADM/OPS/CHK/TRY/SLS | `goodsSalesOrders.*`, `debtors.*`, `products.list`, `stockSummary.list` | GoodsSalesOrder, Debtor, Product, StockMovement | PDF, stock check, export |
| 22 | `/app/invoices` | `app.invoices.tsx` (3,169) | Sales invoices, IRN/EWB, UTR, NOA, Tally XML | via Sales/Finance tabs | ADM/OPS/CHK/TRY/SLS | `invoices.*`, `advances.*`, `bankReconciliation.*`, `debtors.list`, `goodsSalesOrders.list`, `reminderLogs.list` | Invoice, Advance, Debtor, PaymentReceipt | Most complex document page |
| 23 | `/app/proformas` | `app.proformas.tsx` (2,595) | Proforma invoices (sales and purchase sides) | via Sales/Procurement tabs | ADM/OPS/CHK/TRY/SLS | `purchaseOrders.*`, `goodsSalesOrders.list`, `goodsPurchaseOrders.list`, `advances.create` | PurchaseOrder (side=sales/purchase) | Model name does not match purpose |
| 24 | `/app/advances` | `app.advances.tsx` (499) | Customer/supplier advance payments | via Sales/Procurement tabs | ADM/OPS/CHK/TRY/SLS | `advances.*`, `invoices.list`, `purchaseInvoices.list`, `purchaseOrders.list` | Advance | — |
| 25 | `/app/notes` | `app.notes.tsx` (858) | Credit and debit notes | via Sales/Procurement tabs | ADM/OPS/CHK/TRY/SLS | `creditDebitNotes.*`, `invoiceTemplates.get`, `invoices.list`, `purchaseInvoices.list` | CreditDebitNote | — |
| 26 | `/app/naughty-list` | **(missing)** | Referenced as overdue/blocked customers | SLS/ADM | SLS/ADM/OPS/CHK/TRY | none | — | **404: no route file and no route-tree entry** |
| 27 | `/app/credit-debit-notes-workbench` | `app.credit-debit-notes-workbench.tsx` (199) | Finance view of credit/debit notes | via Finance tabs | ADM/OPS/CHK/TRY | `creditDebitNotes.list` | CreditDebitNote | Read-only workbench |
| 28 | `/app/crm` | `app.crm.tsx` (984) | Leads, opportunities, activities | SLS/ADM | ADM/SLS | `crm.*` | CRM entities (stored as generic records) | — |

---

## 5. Procurement and payables

| # | Path | File (LOC) | Purpose | Nav | Wall | APIs | Entities | Notes |
|---|---|---|---|---|---|---|---|---|
| 29 | `/app/suppliers` | `app.suppliers.tsx` (812) | Supplier master, credits | OPS/ADM | ADM/OPS/CHK/TRY/SLS | `suppliers.*`, `invoices.list` | Supplier | Title "Suppliers" |
| 30 | `/app/vendors` | `app.vendors.tsx` (436) | Vendor master | **not linked** | **not allowed** | `vendors.*`, `purchaseInvoices.list` | Vendor | **Orphan duplicate of Suppliers**; page title is also "Suppliers" |
| 31 | `/app/purchase-orders` | `app.purchase-orders.tsx` (2,973) | Catalogue-backed purchase orders, two-checker approval | via Procurement tabs | ADM/OPS/CHK/TRY | `goodsPurchaseOrders.*`, `goodsReceipts.*`, `paymentReceipts.list`, `purchaseInvoices.*`, `suppliers.*` | GoodsPurchaseOrder | — |
| 32 | `/app/purchases` | `app.purchases.tsx` (2,209) | Purchase invoices (supplier bills) | via Procurement tabs | ADM/OPS/CHK/TRY | `purchaseInvoices.*`, `purchaseReturns.*`, `suppliers.*`, `purchaseOrders.*` | PurchaseInvoice, PurchaseReturn | — |
| 33 | `/app/grn` | `app.grn.tsx` (1,542) | Goods receipt notes (credit stock) | via Procurement/Warehouse tabs | ADM/OPS/CHK/TRY | `goodsReceipts.*`, `goodsPurchaseOrders.list`, `products.list`, `stockLocations.list` | GoodsReceipt, GoodsPurchaseOrder, StockMovement | — |
| 34 | `/app/expenses` | `app.expenses.tsx` (498) | Expense register | **not linked** | **not allowed** | `expenses.*`, `invoices.list`, `purchaseInvoices.list` | Expense | Orphan page |
| 35 | `/app/balance-sheet` | `app.balance-sheet.tsx` (1,489) | Manual balance entries + balance sheet | **not linked** | **not allowed** | `balanceEntries.*`, `chartOfAccounts.*`, `journals.list`, `expenses.list`, `invoices.list`, `purchaseInvoices.list`, `stockMovements.list`, `advances.list` | ManualBalanceEntry, ChartOfAccount, Journal | Orphan page |
| 36 | `/app/accounting` | `app.accounting.tsx` (768) | Chart of accounts, journals | **not linked** | **not allowed** | `chartOfAccounts.*`, `journals.*` | ChartOfAccount, Journal | Orphan page |
| 37 | `/app/cash-flow` | `app.cash-flow.tsx` (3,543) | Cash Command Centre: accounts, inflows/outflows, forecast, GST | via Finance tabs | ADM/OPS/CHK/TRY | `cashFlow.*` (13 namespaces), `invoices.list` | CashAccount, ExpectedInflow/Outflow, PurchaseCommitment, RecurringExpense | 71 `useState` hooks |
| 38 | `/app/bulk-payments` | `app.bulk-payments.tsx` (1,513) | Bulk payment processing, party ledger | via Finance tabs | ADM/OPS/CHK/TRY | `bulkPayments.*`, `creditDebitNotes.list`, `debtors.list`, `invoices.list`, `purchaseInvoices.list`, `vendors.list` | BulkPayment, Debtor, Invoice | Uses Zod on backend |
| 39 | `/app/queue` | `app.queue.tsx` (1,458) | Legacy funding queue | TRY/OPS/ADM | ADM/OPS/CHK/TRY | workflow/invoice APIs | Invoice, WorkflowTask | Overlaps `/app/tasks` |
| 40 | `/app/checker` | `app.checker.tsx` (1,889) | Approval workbench (15 forms) | CHK/ADM | ADM/CHK | `invoices.update`, `purchaseInvoices.update`, `creditDebitNotes.update`, `goodsPurchaseOrders.checkerApprove`, `goodsSalesOrders.checkerApprove`, `purchaseReturns.*` | many | Heaviest form page |
| 41 | `/app/tasks` | `app.tasks.tsx` (807) | Action Centre (unified workflow queue) | **All staff** | **ADM only** | `workflowTasks.list`, `workflowTasks.listPaged`, `admin.users`, `invoices.confirmTally`, `invoices.recordIrnEwb`, `invoices.downloadTallyXml` | WorkflowTask, Invoice | **Nav/wall conflict: non-admins are redirected** |

---

## 6. Warehouse and inventory

| # | Path | File (LOC) | Purpose | Nav | Wall | APIs | Entities | Notes |
|---|---|---|---|---|---|---|---|---|
| 42 | `/app/warehouse` | `app.warehouse.tsx` (2,334) | Warehouse operations: picking, packing, dispatch, stock | via Warehouse tabs | ADM/OPS/CHK/TRY | `easyShip.completePickPack`, `goodsDispatches.*`, `goodsSalesOrders.*`, `stockMovement.*`, `stockLocations.list` | GoodsDispatch, GoodsSalesOrder, StockMovement | 37 `useState` |
| 43 | `/app/dispatches` | `app.dispatches.tsx` (3,031) | Dispatch notes, e-Way Bill, shipping status | via Warehouse tabs | ADM/OPS/CHK/TRY | `goodsDispatches.*`, `ewayBill.*`, `goodsSalesOrders.list`, `invoices.list`, `stockLocations.list` | GoodsDispatch, EwayBill | 8 forms |
| 44 | `/app/stock-allocation` | `app.stock-allocation.tsx` (1,425) | Marketplace stock reservations and transfers | via Warehouse tabs | ADM/OPS/CHK/TRY | `marketplaceAllocations.*`, `stockLocations.*`, `stockTransfers.create`, `stockSummary.list` | MarketplaceAllocation, StockLocation | — |
| 45 | `/app/sample-distribution` | `app.sample-distribution.tsx` (455) | Sample issue to users | via Warehouse tabs | ADM/OPS/CHK/TRY | `stockMovements.create`, `products.list`, `admin.users` | StockMovement, Product | — |
| 46 | `/app/forecast` | `app.forecast.tsx` (2,792) | SKU demand forecast | via Warehouse tabs | ADM/OPS/CHK/TRY | `forecastVariables.*`, `catalogueSettings.get`, `products.*`, `stockMovements.list` | ForecastVariable, Product | 2,022-line forecast engine |
| 47 | `/app/products` | `app.products.tsx` (2,242) | Product & SKU catalogue | OPS/ADM | ADM/OPS | `products.*`, `skuMasters.*`, `catalogueSettings.*`, `stockMovements.list`, `suppliers.list` | Product, SkuMaster, CatalogueSettings | 6 forms; quick-create, variant, colour, sellable modals |
| 48 | `/app/inventory` | `app.inventory.tsx` (1,301) | Stock movements ledger | **hidden** | ADM/OPS/CHK/TRY | `stockMovements.*`, `products.list` | StockMovement, Product | Comment in `app.tsx` says kept out of nav |

---

## 7. Marketplace

Nav group "Marketplace Hub" is built **unconditionally** (all roles) but the wall only allows ADM. Every non-admin user who clicks any of these is redirected.

| # | Path | File (LOC) | Purpose | Nav | Wall | APIs | Entities | Notes |
|---|---|---|---|---|---|---|---|---|
| 49 | `/app/amazon-dashboard` | `app.amazon-dashboard.tsx` (3,634) | Amazon orders/inventory/listings/invoices | All | ADM only | `amazonOrders.*`, `amazonInventory.*`, `amazonInvoices.*`, `amazonListings.*`, `amazonSync.*`, `easyShip.invoices` | MarketplaceAmazon* | 26 `useState` |
| 50 | `/app/amazon-simulator` | `app.amazon-simulator.tsx` (1,626) | Full demo journey (demo tenant) | All | ADM only | demo/simulator routes | MarketplaceDemoOrder, demo copies | — |
| 51 | `/app/amazon-order-import` | `app.amazon-order-import.tsx` (730) | Import Amazon orders, map SKUs | All | ADM only | `/amazon/orders/import`, `/amazon/sku-mappings` | MarketplaceAmazonOrder | — |
| 52 | `/app/amazon-sku-mappings` | `app.amazon-sku-mappings.tsx` (526) | Amazon SKU ↔ catalogue SKU | All | ADM only | `amazonSkuMappings.*` | MarketplaceAmazonSkuMapping | — |
| 53 | `/app/amazon-exceptions` | `app.amazon-exceptions.tsx` (430) | Failed imports/orders, retry | All | ADM only | `/amazon/exceptions`, resolve, retry | MarketplaceAmazonException | — |
| 54 | `/app/amazon-returns-settlement` | `app.amazon-returns-settlement.tsx` (803) | Returns, refunds, settlements | All | ADM only | `amazonReturns.*`, `amazonRefunds.*`, `amazonSettlements.*` | MarketplaceAmazonReturn/Refund/Settlement | — |
| 55 | `/app/flipkart-dashboard` | `app.flipkart-dashboard.tsx` (1,562) | Flipkart orders/inventory/listings/returns | All | ADM only | `flipkartOrders.*`, `flipkartInventory.*`, `flipkartListings.*`, `flipkartReturns.*`, `flipkartSync.*` | MarketplaceFlipkart* | — |
| 56 | `/app/myntra-dashboard` | `app.myntra-dashboard.tsx` (1,770) | Myntra orders, inventory, returns | All | ADM only | `myntra.*` (13 calls) | MarketplaceMyntraOrder | — |
| 57 | `/app/ajio-dashboard` | `app.ajio-dashboard.tsx` (6) | Generic channel dashboard for AJIO | All | ADM only | `channels.*` inside `ChannelDashboard` | MarketplaceChannelOrder | Thin wrapper; no AJIO API |
| 58 | `/app/shopify-dashboard` | `app.shopify-dashboard.tsx` (6) | Generic channel dashboard for Shopify | All | ADM only | `channels.*` | MarketplaceChannelOrder | Thin wrapper |
| 59 | `/app/marketplace` | `app.marketplace.tsx` (4,219) | Multi-channel PoC, allocations, demo fixtures | All | ADM only | `marketplaceAllocations.*`, `cashFlow.marketplaceDemo.*` | MarketplaceAllocation, MarketplaceDemoOrder | Largest file; separate demo store in `lib/marketplace-demo-store.ts` |

---

## 8. System and operations

| # | Path | File (LOC) | Purpose | Nav | Wall | APIs | Entities | Notes |
|---|---|---|---|---|---|---|---|---|
| 60 | `/app/admin` | `app.admin.tsx` (1,151) | Users, roles, managers, risk console | admin | ADM | `admin.*`, `alerts.generate`, `crm.*`, `debtors.list`, `goodsSalesOrders.list`, `invoices.list`, `suppliers.list` | User, AuditLog | — |
| 61 | `/app/alerts` | `app.alerts.tsx` (729) | Alerts and audit activity | admin | ADM | `alerts.*`, `audit.activity` | Alert, AuditLog | — |
| 62 | `/app/reminders` | `app.reminders.tsx` (917) | Invoice/purchase reminder runs and settings | admin | ADM | `reminders.*`, `reminderLogs.list`, `invoices.list`, `purchaseInvoices.list` | ReminderLog, ReminderSettings | — |
| 63 | `/app/settings` | `app.settings.tsx` (207) | Profile, invoice template | admin (+all) | All | `auth.updateProfile`, `invoiceTemplates.update` | User, InvoiceTemplate | — |
| 64 | `/app/template` | `app.template.tsx` (501) | Invoice print template designer | admin | ADM | `invoiceTemplates.*` | InvoiceTemplate | — |
| 65 | `/app/tally-connector` | `app.tally-connector.tsx` (2,716) | TallyPrime XML export/reverse import | CHK/TRY/OPS/ADM | **ADM only** | `tally.*` (16 calls) | TallyConfig, Tally batches, many documents | Nav/wall conflict; 31 `useState` |

---

## 9. Modals, drawers, tabs and nested views

These are not routes. They are rendered inside pages and are the majority of user interactions.

| Container | Type | Page | Evidence |
|---|---|---|---|
| New/Edit customer | Dialog with tabs (Company, Addresses, Contact, Terms) | `/app/debtors` | `app.debtors.tsx:565-1100` |
| Customer detail | Drawer/dialog | `/app/debtors` | `app.debtors.tsx:1140+` |
| New/Edit sales order | Large dialog (identity, billing, shipping, terms, lines, transport) | `/app/sales-orders` | `app.sales-orders.tsx:1767-2200` |
| Sales order PDF | download action | `/app/sales-orders` | `title="Download sales order PDF"` |
| New/Edit purchase invoice | Dialog with line table, advance, debit note, approval note | `/app/purchases` | `app.purchases.tsx:1296-1830` |
| New/Edit purchase order | Dialog with clauses and lines | `/app/purchase-orders` | route file |
| New/Edit invoice | Large dialog (customer, addresses, PO, transport, lines, Tally, IRN/EWB) | `/app/invoices` | 40+ `label=` entries |
| UTR / payment dialog | Dialog | `/app/invoices` | `label="UTR / ref"`, `label="Amount received"` |
| Product create/edit | Dialog with sections (Basic, Buying, Barcode) | `/app/products` | `app.products.tsx` labels |
| SKU master modals | 4 dialogs | `/app/products` | `components/sku-*-modal.tsx` |
| Manual stock movement | Dialog | `/app/warehouse`, `/app/inventory` | `title="Manual stock movement"` |
| Pick & pack | Drawer/dialog per marketplace order | `/app/warehouse` | `Marketplace Pick & Pack` |
| Transporter details | Dialog | `/app/warehouse` | `title="Transporter Details"` |
| Checker approve/reject | 15 forms across sales/purchase/notes/returns | `/app/checker` | route file |
| Tally configuration | Panel + dialogs | `/app/tally-connector` | 16 API calls |
| Invoice template editor | Panel | `/app/template` | — |
| View-as banner | Banner | all `/app/*` | `components/view-as-banner.tsx` |
| Mobile sidebar | Sheet | all `/app/*` | `Sheet` in `app.tsx` |
| Alert bell dropdown | Popover/link + count | all `/app/*` | `app-topbar.tsx` |
| Theme menu | Dropdown | all `/app/*` | `app-topbar.tsx:ThemeMenu` |
| User menu | Dropdown (Profile, Settings, Sign out) | all `/app/*` | `app-topbar.tsx` |

---

## 10. Page-level defects found

| ID | Page(s) | Defect | Severity |
|---|---|---|---|
| P-01 | `/app/naughty-list` | Route does not exist; sidebar and wall reference it | High |
| P-02 | `/app/tasks` | Sidebar entry for all staff; wall allows only admins | High |
| P-03 | `/app/amazon-*`, `/app/marketplace`, channel dashboards | Unconditional nav group; wall allows only admins | High |
| P-04 | `/app/reporting` | Nav for all; sales reps are redirected | Medium |
| P-05 | `/app/tally-connector` | Nav for checker/treasury/operations; wall allows only admins | Medium |
| P-06 | `/app/invoice-preview/$id`, `/app/note-preview/$id` | Not in any non-admin allow list; print/preview redirects | Medium |
| P-07 | `/app/vendors` | Orphan duplicate of suppliers, same title | Medium |
| P-08 | `/app/expenses`, `/app/accounting`, `/app/balance-sheet` | Fully implemented but unreachable from navigation | Medium |
| P-09 | `/app/dashboard` legacy branch | Fabricated KPI values | Critical |
| P-10 | `/app/finance-*` wrappers | Four 6-line re-exports create duplicate URLs for the same component | Low |
| P-11 | `/app/inventory` | Deliberately hidden; still allowed by the wall | Low |
| P-12 | `/app/queue` and `/app/tasks` | Two queues with different models and labels | Medium |

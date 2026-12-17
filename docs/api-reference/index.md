# API Reference — Index

All API paths are mounted under `/api`. The base URL in development is
`http://localhost:4040`. Nearly all endpoints require a valid JWT session
(cookie `auth_token` or `Authorization: Bearer <token>`). Public token-based
endpoints (approval links, NOA pages, debtor reminders) are noted per module.

## Endpoint count

Approximately 430+ HTTP route registrations across:

| Module | Route file | Approx. endpoints |
|---|---|---|
| Authentication | `routes/index.ts` (auth block) | 5 |
| Users & admin | `routes/index.ts` (admin block) | 8 |
| SKU masters | `routes/index.ts` | 3 |
| Products & catalogue | `routes/index.ts` | 9 |
| Stock movements | `routes/index.ts` | 8 |
| Debtors (customers) | `routes/index.ts` | 9 |
| Debtor payment terms | `routes/index.ts` | 5 |
| Workflow (tasks, timeline, payment receipts, settings) | `routes/index.ts` | 7 |
| Vendors | `routes/index.ts` | 4 |
| Suppliers | `routes/index.ts` | 4 |
| Transporters | `routes/index.ts` | 4 |
| Sales invoices | `routes/index.ts` | 18 |
| Purchase invoices | `routes/index.ts` | 4 |
| Purchase orders / proformas | `routes/index.ts` | 10 |
| PO clauses | `routes/index.ts` | 3 |
| Goods purchase orders | `routes/index.ts` | 8 |
| Goods receipts (GRN) | `routes/index.ts` | 6 |
| Goods sales orders | `routes/index.ts` | 15 |
| Goods dispatches | `routes/index.ts` | 14 |
| Expenses | `routes/index.ts` | 4 |
| Advances | `routes/index.ts` | 4 |
| Audit / activity | `routes/index.ts` | 1 |
| Alerts | `routes/index.ts` | 3 |
| Chart of accounts | `routes/index.ts` | 5 |
| Journals | `routes/index.ts` | 4 |
| Account transactions | `routes/index.ts` | 1 |
| Purchase returns | `routes/index.ts` | 7 |
| Supplier credits / debit notes | `routes/index.ts` | 5 |
| Credit/debit notes | `routes/index.ts` | 4 |
| Balance entries | `routes/index.ts` | 4 |
| Invoice templates | `routes/index.ts` | 2 |
| CRM (leads, opportunities, activities) | `routes/index.ts` | 12 |
| Reminder logs & settings | `routes/index.ts` | 6 |
| Forecast | `routes/index.ts` | 3 |
| Dashboard | `routes/index.ts` | 1 |
| Submissions / requests | `routes/index.ts` | 4 |
| NOA | `routes/index.ts` | 2 |
| File upload | `routes/index.ts` | 4 |
| User progress | `routes/index.ts` | 1 |
| Amazon integration | `routes/amazon-integration.ts` | ~27 |
| Amazon live workflow | `routes/amazon-live-workflow.ts` | ~9 |
| Amazon simulator | `routes/amazon-simulator.ts` | ~10 |
| Flipkart | `routes/flipkart-integration.ts` | ~10 |
| Myntra | `routes/myntra-integration.ts` | ~18 |
| Marketplace channels (Shopify/AJIO) | `routes/marketplace-channels.ts` | 4 |
| Cash flow | `routes/cash-flow.ts` | ~56 |
| E-Way Bill | `routes/eway-bill.ts` | ~14 |
| Reports | `routes/reports.ts` | ~14 |
| Bulk payments | `routes/bulk-payments.ts` | 6 |
| Stock locations | `routes/index.ts` | 5 |
| Stock summary | `routes/index.ts` | 1 |
| Marketplace allocations | `routes/index.ts` | 3 |
| Stock transfers | `routes/index.ts` | 2 |
| Tally | `routes/tally.ts` | ~19 |

## Module index

| Module | Document |
|---|---|
| Authentication | `authentication.md` |
| Users & admin | `users.md` |
| Customers (debtors) | `customers.md` |
| Suppliers & vendors | `suppliers.md` |
| Products, SKU masters & inventory | `products-inventory.md` |
| Sales (orders, invoices, dispatches) | `sales.md` |
| Procurement (POs, purchase invoices, GRN, returns) | `procurement.md` |
| Warehouse (dispatches, locations, transfers) | `warehouse.md` |
| Finance (cash flow, advances, expenses, journals) | `finance.md` |
| Forecasting | `forecasting.md` |
| Marketplaces (Amazon, Flipkart, Myntra, Shopify, AJIO) | `marketplaces.md` |
| Other modules (Tally, reports, CRM, alerts, NOA, uploads) | `other-modules.md` |

## Conventions used in this reference

- **Path parameters** are shown as `:id`, `:amazonOrderId`, etc.
- **Query parameters** are shown as `?param=value`.
- **Request bodies** use `camelCase` keys; `snake_case` keys are also accepted
  (the transform middleware converts them). Reports endpoints return
  `snake_case` keys.
- **Authentication** column: `Auth` = JWT required; `Public` = no JWT (public
  token or open); `Admin` = JWT + `factor_admin`; `SuperAdmin` = JWT +
  `super_admin`; `Role` = JWT + specific role(s).
- **Rate limits** apply per the authentication guide (login/signup/public/API
  limiters).
- Example request/response bodies are realistic but illustrative; actual field
  names and types are taken from the implementation.

## How to read an endpoint entry

Each endpoint documents:

1. Name, HTTP method, full path
2. Description and business purpose
3. Authentication & required roles/permissions
4. Path, query, and header parameters
5. Request body schema (field, type, required, validation)
6. Default values and accepted enumerations
7. Example request
8. Example success response
9. Error responses (status codes + messages)
10. Business logic and side effects
11. Database entities involved
12. Related endpoints
13. Pagination / sorting / filtering behavior
14. Limitations and special conditions

# 08 — Business Workflow Documentation and Audit

## 1. Workflow engine(s)

There are **two queue mechanisms**:

1. **`WorkflowTask`** (`models/workflow-task.ts`) — the intended unified queue. Open tasks are unique per `(docType, docId, stage)`. `advanceWorkflow()` in `routes/index.ts:240-330` opens the next task, writes a timeline entry, sends an email according to `WorkflowSettings`, and logs a notification. Task stages found in the route file:

   `maker_draft`, `draft_submission`, `stock_check`, `sales_review`, `warehouse_review`, `checker`, `checker_approval`, `client_acceptance`, `create_proforma`, `tally_create_invoice`, `record_irn`, `record_irn_ewb`, `prepare_dispatch`, `generate_ewb`, `awaiting_pickup`, `create_invoice`, `await_payment`, `payment_confirmation`, `send_to_supplier`, `await_supplier_response`, `record_supplier_invoice`, `resolve_supplier_rejection`, `create_grn`, `await_goods`, `treasury`, `purchase_return_approval`, `record_supplier_credit_note`.

2. **Legacy queue** — `/app/queue` ("Funding queue") reads invoices/tasks with its own filters, and each document also carries `status`/`workflowStatus`. It is not derived from `WorkflowTask`.

The sidebar badge logic (`app.tsx:520-530`) tries to bridge them by substring-matching four vocabularies.

## 2. End-to-end workflows

### 2.1 Sales order → dispatch → invoice → payment (catalogue path)

```
Create SO (draft)
  POST /goods-sales-orders
      ↓
Stock check (GET /goods-sales-orders/:id/stock-check)
      ↓
Sales review submit (POST /:id/sales-review action=submit)
      ↓
Warehouse sign-off / approve (POST /:id/warehouse-signoff or /warehouse-approve)
      ↓
Checker approve (POST /:id/checker-approve)         ← WorkflowTask stage
      ↓
Confirmed (status "confirmed")
      ↓
Reserve marketplace stock (POST /:id/marketplace-reserve)   [optional]
      ↓
Pick & pack (POST /:id/marketplace-pick-pack)
      ↓
Create dispatch (POST /goods-dispatches)
      ↓
Shipping pipeline (POST /goods-dispatches/:id/shipping-status)
  picking → packed → awaiting_pick → dispatched → in_transit → delivered
      ↓ (stock debited once, at "dispatched", idempotent flag)
Invoice
  ├─ manual: POST /invoices
  └─ marketplace: POST /:id/marketplace-invoice/generate
      ↓
IRN / e-Way Bill
  POST /invoices/:id/irn, /record-irn-ewb, or Tally confirm
      ↓
Payment
  POST /invoices/:id/payment, /payment-receipts, /bulk-payments/process
      ↓
Settlement / reconciliation (Amazon settlement match, bank reconciliation)
```

Statuses: `GoodsSalesOrderStatus = draft | warehouse_pending | warehouse_approved | checker_pending | pending_review | confirmed | partially_dispatched | fully_dispatched | cancelled`.
Dispatch status: `draft | details_submitted | ready_for_dispatch | confirmed | partially_delivered | delivered | cancelled | returned`.
Easy Ship tracking: `ready_for_pickup | pickup_scheduled | picked_up | in_transit | out_for_delivery | delivered`.

### 2.2 Proforma → sales order → invoice (legacy path)

```
Create proforma (POST /purchase-orders, side="sales")
      ↓
Send PDF to customer (GET /proformas/:id/pdf)
      ↓
Convert to draft SO (POST /purchase-orders/:id/convert-to-so)
      ↓
Then the catalogue path above
```

The proforma model is `PurchaseOrder` with `side: "sales" | "purchase"` (`models/purchase-order.ts:23-35`). It is not the same entity as `GoodsPurchaseOrder`.

### 2.3 Purchase: PO → GRN → purchase invoice → payment

```
Create goods PO (POST /goods-purchase-orders)
      ↓
Checker 1 approve, Checker 2 approve (POST /:id/checker-approve)
      ↓
Send to supplier (POST /:id/send-to-supplier) → public /approve/:token
      ↓
Supplier approves/rejects (public token)
      ↓
Receive goods → GRN (POST /goods-receipts, then /:id/confirm)
      ↓ (stock credited here — only here)
Purchase invoice (POST /purchase-invoices)
      ↓
Price/qty check vs PO + approval
      ↓
Treasury payment (POST /payment-receipts? no — purchase side uses bulk-payments and invoice payment flows)
      ↓
Purchase return → debit note → supplier credit → apply to invoice
```

Purchase invoice explicitly **never** creates stock (`models/purchase-invoice.ts:7-14`). This is the correct design, but it is implemented in one model and documented only in comments.

### 2.4 Payments and reconciliation

Three payment paths coexist:

1. `POST /invoices/:id/payment` — direct payment on an invoice (treasury/admin intended, but see SEC-02).
2. `POST /payment-receipts` + `/verify` + `/reject` — receipt workflow.
3. `POST /bulk-payments/process` / `process-purchase` / `reverse` — batch allocation with Zod validation.

All three can change an invoice's paid amount, and each computes outstanding differently. Bank reconciliation (`POST /bank-reconciliation/reconcile`, `/apply`) adds a fourth path that matches bank entries to invoices.

### 2.5 Tally

```
Export: select scope → POST /tally/export → batch record → download XML → import into Tally
Confirm: POST /tally/batches/:id/confirm-import
Reverse import: POST /tally/reverse-import/parse → /commit → optional e-Way Bill fetch
```

The export is **uncapped** by design (`listAllByType`), unlike every other read path. Reverse import accepts up to 50 MB.

### 2.6 Marketplace

| Channel | Order import | Reserve | Dispatch | Invoice | Settlement | Returns |
|---|---|---|---|---|---|---|
| Amazon | SP-API sync every 5 min + manual import | marketplace-reserve | marketplace-dispatch + Easy Ship | marketplace-invoice/generate → finalize | settlement report → match | return-requests sync → in-transit → receive → inspect → credit note |
| Flipkart | `flipkartOrders` + sync trigger | same allocation model | same | marketplace invoice | generic settlement | Flipkart return model |
| Myntra | inbound webhooks + outbound events | same | same | marketplace invoice | generic settlement | Myntra update endpoints |
| AJIO | none (config only) | generic | generic | generic | generic | generic |
| Shopify | GraphQL sync | generic | generic | generic | generic | generic |

Two additional marketplace paths exist: the **demo tenant** (`/amazon/simulator`, demo orders stored with `isDemoData`) and the **client-side PoC** (`/app/marketplace` with `marketplace-demo-store.ts` fixtures). They are not the same mechanism.

### 2.7 Public approvals and NOA

```
Document → generate token → email link
   → GET /approvals/:token (public, rate-limited)
   → POST /approvals/:token/respond (decision, comments)
   → document status changes, task advances
```

`/noa/:token` is the same pattern for Notice of Assignment on invoices.

## 3. Workflow breaks and inconsistencies

| ID | Break | Evidence | Severity |
|---|---|---|---|
| WF-01 | Two queues with different models and labels; the sidebar shows both "Action Centre" and (for treasury) "Funding queue" | `app.tsx`, `app.tasks.tsx`, `app.queue.tsx` | Medium |
| WF-02 | Duplicate stage names for the same transition: `checker` vs `checker_approval`; `record_irn` vs `record_irn_ewb` | `routes/index.ts` stage strings | Medium |
| WF-03 | Task deep links can point to a page the current role cannot open (marketplace group, Tally, tasks) | `lib/workflow-target.ts` + wall | High |
| WF-04 | A failed task handoff is swallowed: `advanceWorkflow` catches and returns `{task: null}` | `routes/index.ts:315-320` | High |
| WF-05 | Emails are sent inside the workflow function; if SMTP fails the document state has already changed | `routes/index.ts:290-310` | Medium |
| WF-06 | No compensating action when a later step fails (e.g. dispatch confirmed, stock debit fails) | `services/dispatch-stock.ts` | High |
| WF-07 | Four payment entry points mutate the same balance | see §2.4 | High |
| WF-08 | Cancellation/return semantics differ per document type (revoke quantities vs reverse ledger vs credit note) | `goods-dispatch.ts:20-32`, `purchase-return.ts`, `invoice.ts` | Medium |
| WF-09 | Workflow settings can suppress emails, but tasks are still created; there is no UI signal that a task was created silently | `models/workflow-settings.ts`, `advanceWorkflow` | Low |
| WF-10 | Reminder schedulers run in-process without a distributed lock; a second instance duplicates reminders | `invoice-reminder.ts`, `workflow-reminders.ts` | Medium |
| WF-11 | Amazon order TTL (7 days) can delete an order before a long workflow finishes | `marketplace-amazon-order.ts:207` | Medium |
| WF-12 | Public approval tokens are not explicitly invalidated after response in the code reviewed; re-submission depends on state checks | `routes/index.ts:8432` | Medium (needs runtime confirmation) |

## 4. Workflow completion test (source-level)

For each workflow, can a user complete it through the UI?

| Workflow | Verdict | Reason |
|---|---|---|
| Sales order → dispatch → invoice → payment | **Partially** | Every step exists; some steps live on pages blocked by the wall for the role that owns the task (WF-03). |
| Proforma → SO | **Yes** (source) | `convert-to-so` exists; not runtime-tested. |
| Purchase PO → GRN → invoice → payment | **Partially** | Two-checker approval and supplier tokens exist; treasury payment path is ambiguous (four payment paths). |
| Purchase return → credit note → apply | **Yes** (source) | Endpoints and UI exist; approval role enforcement is weak. |
| Backend-to-Tally export | **Yes** (source) | Uncapped read, batch download. |
| Tally reverse import | **Yes** (source) | Parse + commit + e-Way Bill. |
| Marketplace order → settlement | **Partially** | Amazon has a specific path; other channels use generic settlements and demo fixtures. |
| Marketplace return → credit note | **Partially** | Amazon only has a full lifecycle; other channels are less complete. |
| Reporting manager view-as | **Yes** (source) | Server verifies manager relationship; GET only. |
| Client self-service | **No** | A `client` account has no scoped data and no client-specific pages. |

## 5. Where business logic is duplicated

- **Totals:** `lib/gst.ts` (`inclusiveTotals`), `lib/purchase-returns.ts` (`computeReturnTotals`), and per-page calculations in `app.invoices.tsx`, `app.purchases.tsx`, `app.proformas.tsx`.
- **Status derivation:** invoice status in `models/invoice.ts` (`derive status`), dispatch status in `models/goods-dispatch.ts` (`recomputeDeliveredStatus`), SO status in `goods-sales-order.ts` (`recomputeStatus`), and page-level label maps in `lib/doc-impact.ts`.
- **Advance application:** `services/purchase-credit.ts`, purchase invoice routes, bulk payments.
- **Settlement:** Amazon settlement service, generic settlement model, and `GoodsSalesOrder.marketplaceSettlement` snapshot.
- **Workflow navigation:** `lib/workflow-target.ts`, `lib/doc-impact.ts`, each page's own "open" handler.

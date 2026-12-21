# WhizUnik | Finance, products and permissions

**24 of 24 requested checks passed locally.** The rows below follow section 9 of the confirmed seven-page client requirements. They describe the working tree on `fix/checklist-4.4-6`, not a production release or a revalidation of the historical checklist.

- Backend: 472 passing tests across 35 test files, including 44 in the follow-up suite. The line numbers below refer to `E:\Adventra\backend\src\services\__tests__\checklist-follow-up.test.ts` at the time of this run.
- Browser: 18 passing checks against the built frontend in headless Edge using `E:\Adventra\frontend\scripts\check-finance-rules.mjs`.
- Both TypeScript no-emit checks and the Git whitespace check passed.

## Acceptance evidence

| # | Client case | Local result | Test line | What the test established |
|---:|---|---|---:|---|
| 1 | Draft invoice cancellation | Pass | 264 | Cancellation preserves the original amount, records the actor and time, and cannot be undone by an update. |
| 2 | Issued invoice cancellation rejected | Pass | 273 | Cancel, delete, reset and amount changes return 409. The message directs users to a credit note or reversal. |
| 3 | Issued invoice corrected with credit note | Pass | 316 | Linked credit settles the invoice without altering its face amount or cash received. |
| 4 | Approved credit note reduces outstanding balance | Pass | 285 | Approval immediately reduces the ledger and debtor report balance without creating a receipt or refund. |
| 5 | Credit note applied to one invoice | Pass | 316 | Applying credit clears the open invoice without reducing the customer balance twice. A replay fails. |
| 6 | Credit note applied across multiple invoices | Pass | 329 | Two allocations update the selected invoices. A different customer’s invoice is rejected. |
| 7 | Admin can approve a credit note | Pass | 285 | Both administrator roles can approve another user’s note. Self-approval is rejected (line 299). |
| 8 | Checker can approve a credit note | Pass | 285 | Checker approval records the creator, approver, reason and time. |
| 9 | Purchase-invoice creator can approve the same invoice | Pass | 376 | The recorder approves for payment. Creator, approver, timestamps and both audit events are retained. |
| 10 | No mandatory checker queue is created for purchase invoices | Pass | 376 | Treasury receives the task and notification. No checker task or notification is created. |
| 11 | Payment proof verified with full amount | Pass | 405 | Full uses the submitted amount without re-entry. Verification, payment and allocation are audited. |
| 12 | Payment proof verified with other amount | Pass | 419 | Other records the actual amount and preserves the proof. Missing, invalid and excessive amounts fail (line 429). |
| 13 | Partial payment allocation | Pass | 419 | A partial receipt updates the invoice balance and status. A split receipt affects only selected invoices (line 446). |
| 14 | Unallocated payment exception | Pass | 457 | Finance can finish unallocated and partial receipts using the existing payment ID. Stale allocations fail. |
| 15 | Duplicate payment prevention | Pass | 474 | Concurrent verification and retries return one payment. A reused transaction reference cannot post again. |
| 16 | Admin product creation | Pass | 505 | Administrator roles can create, update and patch catalogue items. |
| 17 | Procurement product creation | Pass | 505 | Procurement can create products and edit SKU, description, GST and stock fields. |
| 18 | Warehouse product creation | Pass | 505 | Warehouse can create products and edit the same fields. |
| 19 | Unauthorized product creation rejected by API | Pass | 520 | Seven non-editor roles receive 403 on direct product writes, including hierarchy and variant creation. |
| 20 | Product audit record created | Pass | 505 | The audit identifies the product, SKU, actor, time, changes, previous and new values, and supplied reason. |
| 21 | Per-user alert read status | Pass | 546 | Read time is stable for one user and absent for another. Resolution closes the alert for both. |
| 22 | Bank account masking | Pass | 563 | Settings read and save responses are masked. The browser also checks the client and administrator views. |
| 23 | Authorized full bank-detail access | Pass | 563 | Only a re-authenticated administrator can reveal the account. The response disallows caching. |
| 24 | Bank-detail audit record | Pass | 563 | Bank changes are audited. Neither the full account number nor the password appears in the audit data. |

## Business decisions and rollout

- Approval reduces outstanding immediately. Allocation is not a second deduction. A refund requires a separate transaction reference for unused credit (test line 345). The application records a completed refund; it does not send funds.
- Credit approval needs a different person. Purchase invoice approval does not. A proof payment cannot exceed the submitted amount. Full is the default. Any unapplied payment stays visible to Finance until allocated.
- Only Admin, Procurement and Warehouse can edit the catalogue. Operations alone is not an editor role. Review assignments for staff who need both responsibilities before rollout. Only admins can archive products (test line 531).
- These checks use synthetic identities and records. The local API suite substitutes a test database and mail transport. The browser checks use simulated API responses, block outside traffic and take no screenshots. No production data, live bank transfer, staging integration or deployment is certified by these results.
- Before release, verify the role assignments, posting and retry behavior with the staging database, and the approved-invoice print policy with synthetic bank details. Do not capture account numbers in logs or screenshots.

## Repeat the checks

With project dependencies and Microsoft Edge installed, run in PowerShell from the repository root:

```powershell
npm.cmd --prefix backend run typecheck
npm.cmd --prefix frontend run typecheck
npm.cmd --prefix backend test -- --maxWorkers=3 --testTimeout=30000 --silent
Push-Location .\frontend
try {
    node scripts/check-finance-rules.mjs
} finally {
    Pop-Location
}
git diff --check
```

# 10 — Security and Permission Audit

## 1. Summary

The transport and input layers are unusually well hardened for an application of this size: Helmet, strict CORS, httpOnly/SameSite cookies, bcrypt, rate limiting, CSRF origin checks, prototype-pollution stripping, magic-byte upload validation, signed S3 URLs, production JWT guard and audit logging. `SECURITY-AUDIT.md` (August 2026) documents that hardening.

The **authorization layer is the weak point**. It assumes a shared single-company database and does not verify that the caller is a member of that company. Combined with public self-signup and weak role enforcement, this is a critical exposure.

No secret values are reproduced in this report.

---

## 2. Authentication

| Control | Implementation | Assessment |
|---|---|---|
| Password hashing | bcrypt cost 12 | Good |
| Password policy | 6–128 characters | Weak minimum (6) |
| Session token | JWT HS256, 7 days, `iss`/`aud`/`jti` | Good |
| Token storage | `httpOnly`, `SameSite=Strict`, `Secure` in production cookie | Good |
| Token validation | signature, expiry, issuer, audience; user reloaded from DB on every request | Good |
| Deleted/disabled user | rejected immediately even with a valid cookie | Good |
| Logout | clears cookie | Good |
| Revocation | none; no denylist or token version | **Gap** — a stolen cookie is valid until expiry |
| Email change | old tokens remain valid; event logged | Gap (documented in code) |
| Login brute force | per-IP and per-IP+email failure limits, slow-down | Good (single instance) |
| Signup | public, rate-limited per IP | **Root cause of SEC-01** |
| Super admin | seeded at boot, cannot be demoted/deleted via API | Good |
| View-as | server verifies `reporting_manager` and manager→report relationship, GET only | Mechanism good; effect cosmetic (see SEC-08) |

**SEC-01 — Critical: public signup grants access to the whole shared portfolio**

Evidence chain:

1. `POST /auth/signup` is public and rate-limited only (`routes/index.ts:358`).
2. It creates a user with `roles: ["client"]` (`models/user.ts:193`).
3. Every authenticated user is treated as platform staff: `isStaffAccount()` returns `true` unconditionally (`middleware/roles.ts:55`), and `effectiveListScope()` returns `undefined` (`roles.ts:62`), which every model interprets as "read every record".
4. Most write endpoints check only `authMiddleware`.
5. The front-end wall has no `client` branch (`app.tsx:491-527`), so a `client` user is not redirected from any `/app/*` URL.

Result: an attacker can register an account and, with the resulting cookie, call e.g. `GET /api/debtors`, `GET /api/invoices`, `GET /api/purchase-invoices`, and `POST /api/products` directly. This is not a theoretical path; the only gate is authentication.

Impact: disclosure of customer/supplier PII, GSTIN/PAN, bank details, invoices, pricing, margins and cash position; ability to create or delete business records; potential financial fraud through payment endpoints.

Recommendation:

- disable public self-signup, or make it invitation-only and assign a tenant;
- make `isStaffAccount` and `effectiveListScope` implement real membership and ownership;
- add role guards to every mutation (SEC-02);
- add a tenant/company identifier to every record and enforce it in the data layer.

Dependencies: user onboarding, client portal, demo tenant.

---

## 3. Authorization

### 3.1 Role model

Roles: `client`, `sales_rep`, `operations`, `checker`, `treasury`, `reporting_manager`, `factor_admin`, `super_admin`.

Backend guards: `requireAdmin`, `requireSuperAdmin`, `requireChecker`, `requireTreasury`, `requireCheckerOrTreasury`, plus named guards in cash-flow, bulk payments and Easy Ship.

### 3.2 Coverage

| Measure | Count |
|---|---|
| Route registrations total | 495 |
| Registrations with a role guard | 57 (11.5%) |
| Mutations (POST/PUT/PATCH/DELETE) | 286 |
| Mutations with **no role guard** | **232** |
| Mutations guarded only by login | includes invoice create/issue, product create/delete, debtor/supplier/vendor CRUD, stock movements, payment receipts |

**SEC-02 — High: most business mutations accept any authenticated role**

Examples (all `authMiddleware` only):

| Endpoint | File:line | Business impact |
|---|---|---|
| `POST /products`, `DELETE /products/:id` | `routes/index.ts:649,759` | Catalogue tampering |
| `PUT /catalogue-settings` | `routes/index.ts:815` | Margin policy change |
| `POST /stock-movements`, `/manual`, `/bulk` | `routes/index.ts:886,1013` | Inventory manipulation |
| `POST/PUT /debtors`, `POST /debtors` | `routes/index.ts:1525,1576` | Party master |
| `POST/PUT /suppliers`, `/vendors`, `/transporters` | `routes/index.ts:2039-2128` | Party/bank data tampering |
| `POST /invoices`, `/:id/issue`, `/:id/irn` | `routes/index.ts:2818,3314,3408` | Issue or alter tax invoices |
| `POST /invoices/:id/payment` | `routes/index.ts:3552` | Record a payment (comment says treasury/admin, code does not enforce) |
| `POST /payment-receipts`, `/:id/verify`, `/:id/reject` | `routes/index.ts:1860,1904,2003` | Verify money movement |
| `POST/PUT /purchase-invoices`, `/purchase-orders` | `routes/index.ts:4206,4390` | Procurement documents |
| `POST /stock-transfers`, `/:id/receive` | `routes/index.ts:12060,12185` | Move stock |
| `POST /submissions`, `PUT /requests/:id/status` | `routes/index.ts:11281,11298` | HR/request workflow |

Impact: a `sales_rep` can issue invoices, approve payments, delete products or change supplier bank details by calling the API directly, even though the UI hides those buttons.

Recommendation: define a permission matrix per endpoint and apply it server-side; treat the UI as cosmetic.

### 3.3 Front-end route wall is not a boundary

**SEC-03 — High: `client` has no wall branch**

The redirect chain handles checker, treasury, operations, sales_rep and reporting_manager only. A `client` user can open any `/app/*` path. Even for staff, the wall is client-side only and can be bypassed by calling the API.

### 3.4 Privileged endpoints

| Endpoint | Guard | Verdict |
|---|---|---|
| `GET /admin/users` | `requireAdmin` | Good |
| create/delete user, role change, assign manager | `requireSuperAdmin` + audit | Good |
| `GET /admin/users/:managerId/reports` | inline admin-or-self check | Good |
| `GET /users/:id` | self / admin / manager | Good; presence fields masked |
| `GET /audit/activity` | `requireAdmin` | Good |
| `GET /admin/users/managers` | `requireAdmin` | Good |
| Marketplace write routes | mostly auth only; some Easy Ship `WAREHOUSE`/`FINANCE` | Mixed |
| Cash-flow writes | `requireCashFlowWrite` (admin/treasury) | Good |

### 3.5 Data-scope policy

`middleware/roles.ts` deliberately implements "shared-database mode":

```ts
export function isStaffAccount(_roles) { return true; }
export function effectiveListScope(_req) { return undefined; }
```

This is a **business decision encoded as a permanent bypass**. It is incompatible with public signup and with any future multi-client deployment.

---

## 4. Transport and browser controls

| Control | Status | Notes |
|---|---|---|
| Helmet CSP | Good | `script-src 'none'` on the API; SPA served separately |
| HSTS | Production only | Good |
| Referrer-Policy | `no-referrer` | Good |
| Permissions-Policy | explicit deny list | Good |
| CORS allowlist | Good | `CORS_ORIGIN` required; dev origins merged only in dev |
| CSRF | SameSite=Strict + Origin check on mutations | Origin check passes requests with **no** Origin header (non-browser clients), which is acceptable because the cookie is SameSite |
| Cache | `no-store` on all `/api` | Good |
| Body limits | 5 MB JSON, 50 MB Tally, 100 KB urlencoded | 50 MB path is parsed before auth, but rate-limited |
| Prototype pollution | deep stripping of `__proto__`, `constructor`, `prototype` | Good |
| Error leakage | 5xx messages replaced with "Internal server error"; logs keep detail | Good, but many handlers still `res.status(500).json({error: err.message})` and rely on the transform middleware to redact |

**SEC-04 — Medium: in-memory rate limiting**

`express-rate-limit` and `express-slow-down` use the default memory store. With PM2 cluster mode or multiple instances, each process has its own counters, so login brute-force limits multiply by the instance count. The code comments acknowledge this.

**SEC-05 — Medium: no session revocation**

A stolen cookie cannot be invalidated before expiry (7 days). Role changes take effect (DB reload), but a compromised session remains usable. No device/session list.

**SEC-06 — Medium: upload isolation conflicts with shared data**

`GET /upload/*/url` and `DELETE /upload/*` require the key to start with `req.user.userId` (`routes/index.ts:11501-11530`). In shared-portfolio mode, a document uploaded by one user is visible as metadata to everyone but **cannot be downloaded by anyone else**. Invoice PDFs, GST certificates and packing slips therefore break across roles.

**SEC-07 — Low: CORS default**

If `CORS_ORIGIN` is unset in production, `config.ts:51` falls back to `http://localhost:3000,http://localhost:8080` (dev origins are not merged in production, but the localhost fallback remains). Deployment must always set it.

**SEC-08 — Medium: view-as has no data effect and one identity nuance**

`viewAsMiddleware` rewrites `req.user.userId` to the target. However `effectiveListScope()` ignores `req`, so every read still returns the global portfolio. The feature changes the UI shell, not the data. Also, the middleware keeps the manager's `roles`, so role-gated GETs are evaluated with manager privileges while acting as the target.

**SEC-09 — Low: password policy**

Six characters is below current guidance, especially with public signup. No breach-list check, no MFA.

**SEC-10 — Low: audit log is best-effort**

`writeAuditLog` swallows failures (`models/audit-log.ts:30+`). Security-relevant events can be lost without an alert.

---

## 5. Injection, XSS and file handling

| Vector | Control | Verdict |
|---|---|---|
| SQL injection | none (DynamoDB, parameterised expressions) | N/A |
| NoSQL injection | expression values are bound; no user-supplied expressions | Good |
| Stored XSS in app | React escapes text | Good |
| Stored XSS via uploads | magic-byte allowlist, HTML/SVG rejected, `application/octet-stream` for Office, CSP on API | Good |
| Path traversal in S3 key | `sanitizeS3Key` drops `..` and unsafe chars | Good |
| SVG images | rejected | Good |
| PDF generation | server-side PDFKit from controlled fields | Escape not reviewed |
| Excel export | `xlsx` client-side | Formula-injection risk if exported cells begin with `=`, not sanitised (not verified) |
| SSRF | outbound URLs come from env, not user input | Low |
| XML parsing (Tally) | server parses with its own parser; XXE controls not reviewed | **Unverified** |
| Large payload | caps + rate limit | Acceptable |

---

## 6. Sensitive data exposure

- `passwordHash` is removed from every profile/admin response reviewed (`models/user.ts:269,321,393,408,455,471,485`).
- Presence (`lastSeenAt`, `lastSeenIp`, `lastSeenGeo`) is visible only to self and super admin (`routes/index.ts:460-470`).
- Signed e-invoice QR payload/signature are replaced with `[stored]` (`transform.ts:44-70`).
- API error bodies on 5xx are replaced by the transform middleware.
- **However**, all business PII is globally readable by any authenticated user because of SEC-01. That is the dominant exposure.
- `SECURITY-AUDIT.md` and `docs/security` exist and should be re-read before changes; some statements there (for example around authorization) are now outdated relative to the shared-database mode.

---

## 7. Findings summary

| ID | Severity | Finding |
|---|---|---|
| SEC-01 | **Critical** | Public signup + global data scope + weak role guards = full portfolio access |
| SEC-02 | High | 232 mutations without role guards |
| SEC-03 | High | `client` role bypasses the client-side route wall; wall is not a security boundary |
| SEC-04 | Medium | In-memory rate limits in a potentially multi-instance deployment |
| SEC-05 | Medium | No session revocation / device management |
| SEC-06 | Medium | Upload folder isolation breaks shared collaboration |
| SEC-07 | Low | CORS localhost fallback if unset in production |
| SEC-08 | Medium | View-as is cosmetic and keeps manager roles |
| SEC-09 | Low | 6-character password minimum, no MFA |
| SEC-10 | Low | Audit log failures are silent |
| SEC-11 | Medium | Tally reverse-import XML parser hardening unreviewed (XXE) |
| SEC-12 | Low | Excel export does not guard against formula injection |

## 8. Immediate containment (configuration only, no code change)

1. Unset/disable public signup at the edge if possible by blocking `POST /api/auth/signup`, or restrict it to known emails.
2. Ensure `CORS_ORIGIN` and `JWT_SECRET` are set in every environment.
3. Restrict network access to the API to the office/VPN while authorization is fixed.
4. Review all users with the `client` role and remove them if they are not intended staff.

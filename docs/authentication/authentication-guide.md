# Authentication & Authorization Guide

## Authentication method

The platform uses **stateless JWT sessions** issued on login and delivered as an
**httpOnly, SameSite=Strict cookie** named `auth_token` (configurable via
`AUTH_COOKIE_NAME`). The cookie is `Secure` in production. The JWT may also be
sent as an `Authorization: Bearer <token>` header for API/script clients.

Token issuer: `insight-factor-api`; audience: `insight-factor-web`. Legacy
tokens without issuer/audience claims keep working; tokens that claim them must
match.

## Token lifecycle

| Property | Value | Source |
|---|---|---|
| Expiry | `7 days` (default) | `JWT_EXPIRES_IN` env |
| Secret | `JWT_SECRET` (min 32 chars in production) | `JWT_SECRET` env |
| Algorithm | HS256 | jsonwebtoken default |
| JTI | random UUID per token | issued on login |
| Refresh token | **Not implemented** | — |

There is **no refresh-token rotation or refresh endpoint**. When a JWT expires,
the client must re-authenticate via `POST /auth/login`.

## Session cookie

- Name: `auth_token` (configurable)
- `httpOnly: true` — client-side JavaScript cannot read it (XSS-resistant)
- `sameSite: "strict"` — browsers do not send it on cross-site requests (CSRF-resistant)
- `secure: true` only in production
- Path: `/`
- Max-age: JWT expiry in milliseconds

## Endpoints

### POST /auth/signup

**Public.** Creates a new user account. No session is issued; the user must
log in separately.

Request body:
```json
{
  "email": "user@example.com",
  "password": "Str0ng!Pass",
  "companyName": "Acme Corp",
  "contactName": "Jane Doe"
}
```

Validation:
- `email`: required, valid format, max 254 chars
- `password`: required, 6–128 chars
- `companyName`: optional, max 200 chars
- `contactName`: optional, max 200 chars

Responses:
- `201` — `{ user: { id, email, companyName, contactName, roles: ["client"] } }`
- `400` — validation error
- `409` — `"Email already registered"`
- `500` — signup failed

Rate limits: `signupLimiter` (10 per IP per 60 min, failed attempts only) +
`authSlowDown` (graduated throttle on failures).

### POST /auth/login

**Public.** Validates credentials, issues a JWT, sets the `auth_token` httpOnly
cookie, and records login presence.

Request body:
```json
{
  "email": "user@example.com",
  "password": "Str0ng!Pass"
}
```

Responses:
- `200` — `{ user: { id, email, companyName, contactName, roles } }` (cookie set)
- `400` — `"Email and password required"` or oversized input
- `401` — `"Invalid credentials"` (opaque: same for unknown user or wrong
  password, to prevent enumeration)
- `500` — login failed

Rate limits: `loginLimiter` (30 failed per IP per 15 min) +
`accountLoginLimiter` (10 failed per account+IP per 15 min) +
`authSlowDown` (throttle after 10 failures, up to 10s delay).

### POST /auth/logout

**Public (unauthenticated calls are fine).** Clears the `auth_token` cookie.

Response: `{ success: true }`

### GET /auth/me

**Authenticated.** Returns the authenticated user's profile (minus `passwordHash`).

Requires: valid JWT (cookie or `Authorization: Bearer`).

Response: the full `User` record without `passwordHash`, including
`lastSeenAt`, `lastSeenIp`, `lastSeenGeo` (visible only to the user themself
and super admin; stripped for other callers via `GET /users/:id`).

### PUT /auth/profile

**Authenticated.** Updates the caller's own profile.

Allowed fields: `companyName`, `contactName`, `email`, `photoUrl`, `address`,
`phone`, and `photo_url` (snake_case alias).

- Email change: validated, old email pointer removed, new pointer written.
  Previously issued JWTs remain valid (stateless; no token denylist). The
  change is logged as a security event.
- String fields: max 500 chars.

Response: updated user record without `passwordHash`.

## Authorization model

### Roles

Known roles (from `src/models/user.ts`):

| Role | Purpose |
|---|---|
| `client` | Default role for new signups |
| `sales_rep` | Sales activities (leads, opportunities, activities) |
| `operations` | Warehouse/dispatch operations and sign-off. Catalogue editing requires an additional Procurement or Warehouse role. |
| `procurement` | Catalogue creation and editing; supplier invoice recording and approval |
| `warehouse` | Catalogue creation and editing, including SKU, tax and warehouse fields |
| `checker` | Two-checker PO approval, sales-order review and independent credit note approval |
| `treasury` | Payment recording, funding proformas |
| `reporting_manager` | Team management, view-as, sales-order review |
| `factor_admin` | Full platform access; admin screens |
| `super_admin` | User management (create/delete/role), only account that can grant
  `super_admin`; designated via `SUPER_ADMIN_EMAIL` (defaults to `ADMIN_EMAIL`) |

### Role-check middleware

- `requireRole(...roles)` — 403 if the user lacks all listed roles
- `requireAdmin` = `requireRole("factor_admin")`
- `requireSuperAdmin` = `requireRole("super_admin")`
- `requireChecker` = `requireRole("checker", "factor_admin")`
- `requireTreasury` = `requireRole("treasury", "factor_admin")`

### Data visibility (shared-database mode)

`effectiveListScope(req)` always returns `undefined`, so list handlers read
across the whole shared portfolio — every authenticated user sees all records.
`isStaffAccount()` always returns `true`, so ownership guards
(`clientId !== userId && !isStaff`) pass for everyone. **There is no per-user
data isolation at the read level in the current implementation.** Role checks
still gate *who may perform* each action (checker approvals, treasury payments,
admin screens).

### View-as (impersonation)

A `reporting_manager` may call any GET data route with `?viewAsUserId=<id>`
where `<id>` is a user they manage (`reportingManagerId` matches). The
requester's identity is swapped to the target for the duration of the request.
`/auth/*` paths are never impersonated. Used by the frontend so a reporting
manager sees their reports' data while keeping their own auth context.

## Password reset / account recovery

**Not implemented.** There is no password-reset, forgot-password, or
account-recovery endpoint. Password changes are not exposed via API (only email
and profile fields are updatable via `PUT /auth/profile`).

## Authentication failure responses

| Situation | Status | Body |
|---|---|---|
| No token provided | 401 | `{ error: "No token provided" }` |
| Invalid / expired token | 401 | `{ error: "Invalid or expired token" }` |
| Account deleted / missing | 401 | `{ error: "Account no longer exists" }` |
| Missing required role | 403 | `{ error: "Requires one of: <roles>" }` |
| Not authenticated | 401 | `{ error: "Authentication required" }` |

Security events (failed logins, invalid tokens, denied access, origin
rejections) are logged via `logSecurityEvent` and written to the audit log;
credentials/tokens are never logged.

## Protected vs publicly accessible endpoints

**Public (no JWT):**
- `GET /health`
- `POST /auth/signup`
- `POST /auth/login`
- `POST /auth/logout`
- `GET /approvals/:token` (public token, rate-limited)
- `POST /approvals/:token/respond` (public token, rate-limited)
- `GET /noa/:token` (public token, rate-limited)
- `POST /noa/:token/respond` (public token, rate-limited)
- `GET /invoices/:id/remind-debtor/:token` (public token, rate-limited)

**Authenticated (JWT required):** all other `/api/*` routes.

## Admin seeding

On startup, `seedAdmin()`:
1. Creates/promotes the `ADMIN_EMAIL`/`ADMIN_PASSWORD` account with role
   `factor_admin`.
2. Adds `super_admin` to `SUPER_ADMIN_EMAIL` (defaults to `ADMIN_EMAIL`).
   The canonical super admin cannot be demoted or deleted through the API.

## Example: authenticate with cURL

```bash
# 1. Sign up (no session issued)
curl -X POST http://localhost:4040/api/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"email":"buyer@example.com","password":"Str0ng!Pass","companyName":"Buyer Co","contactName":"Buyer User"}'

# 2. Login (sets httpOnly cookie; use -c to store cookies)
curl -X POST http://localhost:4040/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"buyer@example.com","password":"Str0ng!Pass"}' \
  -c cookies.txt

# 3. Call an authenticated endpoint (cookie sent automatically with -b)
curl -X GET http://localhost:4040/api/auth/me -b cookies.txt

# 4. Or use a Bearer token
curl -X GET http://localhost:4040/api/auth/me \
  -H "Authorization: Bearer <JWT>"

# 5. Logout
curl -X POST http://localhost:4040/api/auth/logout -b cookies.txt -c cookies.txt
```

## Example: authenticate with JavaScript (Fetch)

```js
const base = "http://localhost:4040/api";

// Login (browser: cookie is set automatically by the response)
await fetch(`${base}/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "buyer@example.com", password: "Str0ng!Pass" }),
  credentials: "include",  // send/receive httpOnly cookie
});

// Subsequent calls include the cookie automatically
const me = await fetch(`${base}/auth/me`, { credentials: "include" });
const profile = await me.json();

// Logout
await fetch(`${base}/auth/logout`, {
  method: "POST",
  credentials: "include",
});
```

## Example: authenticate with Axios (Node.js)

```js
import axios from "axios";

const base = "http://localhost:4040/api";
const client = axios.create({
  baseURL: base,
  withCredentials: true,  // httpOnly cookie
});

// Login
await client.post("/auth/login", {
  email: "buyer@example.com",
  password: "Str0ng!Pass",
});

// Authenticated call (cookie sent automatically)
const { data: profile } = await client.get("/auth/me");

// Bearer token alternative (for non-browser clients)
// const { data } = await client.get("/auth/me", {
//   headers: { Authorization: `Bearer ${token}` },
// });

// Logout
await client.post("/auth/logout");
```

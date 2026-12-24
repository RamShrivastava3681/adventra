import { Request, Response, NextFunction } from "express";
import { logSecurityEvent } from "./security.js";

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: "Authentication required" });
    }
    const hasRole = roles.some((r) => req.user!.roles.includes(r));
    if (!hasRole) {
      logSecurityEvent("access.denied", req, {
        requiredRoles: roles,
        hasRoles: req.user!.roles,
        route: req.originalUrl,
      });
      return res.status(403).json({ error: `Requires one of: ${roles.join(", ")}` });
    }
    next();
  };
}

export const requireAdmin = requireRole("factor_admin");
// Operations is a broader workflow role, not an implicit grant to edit master data.
export const requireProductEditor = requireRole("factor_admin", "super_admin", "procurement", "warehouse");
export const requireChannelSync = requireRole("operations", "factor_admin", "super_admin");
// User-management & monitoring endpoints — only the super admin passes.
export const requireSuperAdmin = requireRole("super_admin");
export const requireChecker = requireRole("checker", "factor_admin");
export const requireTreasury = requireRole("treasury", "factor_admin");
export const requireCheckerOrTreasury = requireRole("checker", "treasury", "factor_admin");

// ─── Data-visibility scoping ──────────────────────────────────────────────────
// SHARED-DATABASE MODE: every authenticated user reads and works on the same
// portfolio, EXCEPT the demo account which is isolated to its own data.
//
// List handlers receive an `undefined` scope (scan the whole shared table) for
// all users except the demo account, which receives its own clientId so it only
// sees its own demo data.
//
// Role checks (`requireRole(...)`) are untouched — they still gate WHO may
// perform each action. Only the DATA each caller can see differs.
const DEMO_CLIENT_ID = process.env.DEMO_CLIENT_ID || "44fe23a0-af9f-40d1-b9a3-87fde23a72e8";

const STAFF_ROLES = [
  "factor_admin",
  "super_admin",
  "checker",
  "treasury",
  "operations",
  "procurement",
  "warehouse",
  "sales_rep",
  "reporting_manager",
];

/**
 * True only for platform staff roles.
 */
export function isStaffAccount(roles: string[] | undefined): boolean {
  if (!roles) return false;
  return STAFF_ROLES.some((r) => roles.includes(r));
}

/**
 * Effective client scope for GET list handlers.
 *
 * The demo account is isolated to its own data (CLIENT#<demoClientId>).
 * Every other user reads the full shared portfolio (undefined scope).
 */
export function effectiveListScope(req: Request): string | undefined {
  if (!req.user) return undefined;
  if (req.user.userId === DEMO_CLIENT_ID) return DEMO_CLIENT_ID;
  return undefined;
}

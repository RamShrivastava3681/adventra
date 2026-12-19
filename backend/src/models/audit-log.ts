import { v4 as uuid } from "uuid";
import * as db from "../dynamodb.js";

// ---------------------------------------------------------------------------
// Audit log (entityType: "AuditLog")
//
// Immutable append-only trail of privileged actions (admin changes, role
// grants, reminder dispatches, failed logins) and business/workflow actions
// (invoice created, checker approval, treasury funding…). Written
// fire-and-forget so a logging failure can never take down an API request.
// ---------------------------------------------------------------------------

export interface AuditLogEntry {
  actorId: string | null;
  actorEmail: string | null;
  action: string; // e.g. "user.role_change", "auth.login_failed", "invoice.approved"
  target: string | null;
  detail?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
  statusCode?: number;
}

export interface StoredAuditLogEntry extends AuditLogEntry {
  id: string;
  createdAt: string;
}

/** Use this write alongside a business change when the audit is mandatory. */
export function auditWrite(
  actor: WorkflowActor,
  action: string,
  target: string,
  detail: Record<string, unknown>,
  at = db.nowISO(),
) {
  const item = buildAuditItem({
    actorId: actor.userId ?? null,
    actorEmail: actor.email ?? null,
    action, target, detail: { ...detail, actorRoles: actor.roles ?? [] },
  }, at);
  return { item, expected: null };
}

function buildAuditItem(entry: AuditLogEntry, now: string) {
  const id = uuid();
  return {
    pk: `AUDIT#${id}`, sk: `AUDIT#${id}`,
    gsi1pk: `AUDIT#${entry.action}`, gsi1sk: `Audit#${now}`,
    gsi2pk: "AuditLog", gsi2sk: `Audit#${now}`,
    entityType: "AuditLog", id, ...entry, createdAt: now,
  };
}

/** Persist a best-effort event. Mandatory events use auditWrite instead. */
export async function writeAuditLog(entry: AuditLogEntry): Promise<void> {
  try {
    await db.putItem(buildAuditItem(entry, db.nowISO()));
  } catch (err) {
    console.error("[audit] Failed to persist audit log entry:", err);
  }
}

export interface WorkflowActor {
  userId?: string | null;
  email?: string | null;
  roles?: string[];
}

/**
 * Record a business/workflow action (invoice approved, treasury payment,
 * GRN confirmed…). Same immutable trail as privileged actions, tagged with
 * the acting user's roles so the UI can badge the event (checker / treasury /
 * admin).
 */
export async function writeWorkflowAction(
  actor: WorkflowActor | null,
  action: string,
  target: string | null,
  detail?: Record<string, unknown>,
  meta?: { ip?: string; userAgent?: string }
): Promise<void> {
  return writeAuditLog({
    actorId: actor?.userId ?? null,
    actorEmail: actor?.email ?? null,
    action,
    target,
    detail: { ...(detail ?? {}), actorRoles: actor?.roles ?? [] },
    ip: meta?.ip,
    userAgent: meta?.userAgent,
  });
}

/** List audit entries, newest first (bounded via GSI2 — never a full scan). */
export async function list(options?: { limit?: number }): Promise<StoredAuditLogEntry[]> {
  const { items } = await db.queryByGSI2("AuditLog", {
    limit: options?.limit || 200,
    reverse: true,
  });
  return items as StoredAuditLogEntry[];
}

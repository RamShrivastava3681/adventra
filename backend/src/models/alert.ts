import { v4 as uuid } from "uuid";
import * as db from "../dynamodb.js";

export interface Alert {
  pk: string; sk: string;
  entityType: "Alert";
  id: string; clientId: string | null; debtorId: string | null; invoiceId: string | null;
  productId?: string | null;
  type: string; severity: string; message: string;
  resolvedAt?: string;
  resolvedBy?: string;
  createdAt: string;
}

export async function list() {
  return db.scanByType("Alert", { limit: 500 }) as Promise<Alert[]>;
}

export async function create(data: Partial<Alert> & { message: string; type: string }) {
  const id = uuid(); const now = db.nowISO();
  const item: Alert = {
    pk: `ALERT#${id}`, sk: `ALERT#${id}`,
    entityType: "Alert", id,
    clientId: data.clientId || null, debtorId: data.debtorId || null, invoiceId: data.invoiceId || null,
    productId: data.productId || null,
    type: data.type, severity: data.severity || "info",
    message: data.message,
    createdAt: now,
  };
  await db.putItem(item);
  return item;
}

// A legacy isRead flag has no attributable reader. Only a receipt for the
// current user counts. The receipt is also the immutable record of first read.
export async function forUser(userId: string) {
  const [alerts, reads] = await Promise.all([
    list(), db.queryAllByPk(`ALERT_READ#${userId}`, { consistentRead: true }),
  ]);
  const byAlert = new Map(reads.map((r) => [r.alertId, r.readAt]));
  return alerts.map((alert) => ({
    ...alert, isRead: byAlert.has(alert.id), readAt: byAlert.get(alert.id) ?? null,
  }));
}

export async function markRead(id: string, userId: string) {
  const alert = await db.getItem(`ALERT#${id}`, undefined, true);
  if (!alert || alert.resolvedAt) return null;
  const pk = `ALERT_READ#${userId}`;
  const sk = `ALERT#${id}`;
  const now = db.nowISO();
  const inserted = await db.putItemIfAbsent({
    pk, sk, entityType: "AlertRead", alertId: id, userId, readAt: now, createdAt: now,
  });
  const readAt = inserted ? now : (await db.getItem(pk, sk, true))?.readAt;
  return { ...alert, isRead: true, readAt };
}

/** Resolution closes the team alert; reading one does not close it. */
export async function resolve(id: string, userId: string) {
  const key = `ALERT#${id}`;
  return db.updateItemIf(
    key, key, { resolvedAt: db.nowISO(), resolvedBy: userId },
    "attribute_exists(pk) AND attribute_not_exists(resolvedAt)", {},
  );
}

export async function createBatch(alerts: (Partial<Alert> & { message: string; type: string })[]) {
  for (const a of alerts) await create(a);
}

export async function remove(id: string) { return db.deleteItem(`ALERT#${id}`); }

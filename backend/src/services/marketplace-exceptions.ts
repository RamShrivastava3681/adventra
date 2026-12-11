/**
 * Exception queue for the Amazon order lifecycle (plan v1.3 §4, §15). One open
 * exception per order and reason: a repeat refreshes it instead of adding a row.
 */
import * as db from "../dynamodb.js";
import * as AmazonException from "../models/marketplace-amazon-exception.js";

const openPk = (clientId: string) => `MARKETPLACE_OPEN_EXCEPTION#${clientId}`;
const openSk = (order: string, reason: string) => `${order}#${reason}`;

export async function raiseOrderException(input: {
  clientId: string;
  order: string;
  reason: AmazonException.ExceptionReason;
  message: string;
  item?: string | null;
  owner?: string | null;
}): Promise<string> {
  const pk = openPk(input.clientId);
  const sk = openSk(input.order, input.reason);
  const pointer = await db.getItem(pk, sk, true);
  if (pointer?.exceptionId) {
    await AmazonException.update(pointer.exceptionId, { errorMessage: input.message, lastAttempt: db.nowISO() });
    return pointer.exceptionId;
  }
  const created = await AmazonException.create({
    clientId: input.clientId, affectedOrder: input.order, errorReason: input.reason,
    errorMessage: input.message, affectedItem: input.item ?? "", maxRetries: 3, responsibleUser: input.owner ?? null,
  });
  const claimed = await db.putItemIfAbsent({ pk, sk, entityType: "MarketplaceOpenExceptionRef", exceptionId: created.id });
  if (!claimed) {
    // Another request raised the same exception first: keep theirs.
    await AmazonException.update(created.id, { currentStatus: "Closed", resolutionNotes: "Duplicate of an open exception", resolvedAt: db.nowISO() });
    const winner = await db.getItem(pk, sk, true);
    return winner?.exceptionId ?? created.id;
  }
  return created.id;
}

export async function clearOrderException(
  clientId: string,
  order: string,
  reasons: AmazonException.ExceptionReason[],
  note: string,
  actor: string,
): Promise<void> {
  for (const reason of reasons) {
    const pointer = await db.getItem(openPk(clientId), openSk(order, reason), true);
    if (!pointer?.exceptionId) continue;
    await AmazonException.resolveException(pointer.exceptionId, note, actor);
    await db.deleteItem(openPk(clientId), openSk(order, reason));
  }
}

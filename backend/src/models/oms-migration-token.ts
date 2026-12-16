import * as db from "../dynamodb.js";

export type OmsTokenEnvironment = "sandbox" | "production";
export type OmsTokenScope = "migration:read" | "migration:write";
export type OmsTokenStatus = "active" | "revoked";

export interface OmsMigrationToken {
  pk: string;
  sk: string;
  gsi2pk: "OmsMigrationToken";
  gsi2sk: string;
  entityType: "OmsMigrationToken";
  id: string;
  tokenHash: string;
  partnerAccountId: string;
  environment: OmsTokenEnvironment;
  scopes: OmsTokenScope[];
  status: OmsTokenStatus;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  rotatedFrom: string | null;
};

const TOKEN_ENTITY = "OmsMigrationToken";

export function tokenKey(tokenHash: string) {
  const key = `OMS_MIGRATION_TOKEN_HASH#${tokenHash}`;
  return { pk: key, sk: key };
}

export async function getByHash(tokenHash: string): Promise<OmsMigrationToken | null> {
  const key = tokenKey(tokenHash);
  return (await db.getItem(key.pk, key.sk, true)) as OmsMigrationToken | null;
}

export async function getById(id: string): Promise<OmsMigrationToken | null> {
  const records = await db.queryAllByGSI2(TOKEN_ENTITY, { maxPages: 20, maxItems: 2000 });
  return (records.find((record) => record.id === id) as OmsMigrationToken | undefined) ?? null;
}

export async function list(): Promise<OmsMigrationToken[]> {
  const items = await db.queryAllByGSI2(TOKEN_ENTITY, { maxPages: 20, maxItems: 2000 });
  return (items as OmsMigrationToken[]).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function insert(token: OmsMigrationToken): Promise<boolean> {
  return db.putItemIfAbsent(token);
}

export async function markUsed(token: OmsMigrationToken, usedAt: string): Promise<OmsMigrationToken | null> {
  return (await db.updateItemIf(
    token.pk,
    token.sk,
    { lastUsedAt: usedAt },
    "#status = :active",
    { ":active": "active" },
    true,
    { "#status": "status" },
  )) as OmsMigrationToken | null;
}

export async function revoke(
  token: OmsMigrationToken,
  revokedAt: string,
  revokedBy: string,
): Promise<OmsMigrationToken | null> {
  return (await db.updateItemIf(
    token.pk,
    token.sk,
    { status: "revoked", revokedAt, revokedBy },
    "#status = :active",
    { ":active": "active" },
    true,
    { "#status": "status" },
  )) as OmsMigrationToken | null;
}

export async function replaceForRotation(
  previous: OmsMigrationToken,
  next: OmsMigrationToken,
  revokedAt: string,
  revokedBy: string,
): Promise<boolean> {
  const oldRecord = {
    ...previous,
    status: "revoked" as const,
    revokedAt,
    revokedBy,
  };
  return db.transactReplacements([
    { item: next, expected: null },
    { item: oldRecord, expected: { status: "active" } },
  ]);
}

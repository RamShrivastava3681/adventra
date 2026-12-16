import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as TokenModel from "../models/oms-migration-token.js";
import type {
  OmsMigrationToken,
  OmsTokenEnvironment,
  OmsTokenScope,
} from "../models/oms-migration-token.js";

export interface CreateOmsTokenInput {
  partnerAccountId: string;
  createdBy: string;
  environment: OmsTokenEnvironment;
  scopes: OmsTokenScope[];
  expiresInDays: number;
  rotatedFrom?: string | null;
}

export interface IssuedOmsToken {
  record: OmsMigrationToken;
  token: string;
}

export function hashOmsToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function rawToken(environment: OmsTokenEnvironment): string {
  return `whiz_oms_${environment}_${randomBytes(32).toString("base64url")}`;
}

async function buildRecord(input: CreateOmsTokenInput): Promise<IssuedOmsToken> {
  const token = rawToken(input.environment);
  const tokenHash = hashOmsToken(token);
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString();
  const id = randomUUID();
  const key = TokenModel.tokenKey(tokenHash);

  return {
    token,
    record: {
      ...key,
      gsi2pk: "OmsMigrationToken",
      gsi2sk: `TOKEN#${createdAt}#${id}`,
      entityType: "OmsMigrationToken",
      id,
      tokenHash,
      partnerAccountId: input.partnerAccountId,
      environment: input.environment,
      scopes: [...new Set(input.scopes)],
      status: "active",
      createdBy: input.createdBy,
      createdAt,
      expiresAt,
      lastUsedAt: null,
      revokedAt: null,
      revokedBy: null,
      rotatedFrom: input.rotatedFrom ?? null,
    },
  };
}

export async function createOmsToken(input: CreateOmsTokenInput): Promise<IssuedOmsToken> {
  const issued = await buildRecord(input);
  const inserted = await TokenModel.insert(issued.record);
  if (!inserted) {
    throw new Error("Could not allocate a unique OMS migration token");
  }
  return issued;
}

export async function rotateOmsToken(
  previous: OmsMigrationToken,
  input: Omit<CreateOmsTokenInput, "rotatedFrom">,
  revokedBy: string,
): Promise<IssuedOmsToken> {
  const issued = await buildRecord({ ...input, rotatedFrom: previous.id });
  const replaced = await TokenModel.replaceForRotation(
    previous,
    issued.record,
    new Date().toISOString(),
    revokedBy,
  );
  if (!replaced) {
    throw new Error("OMS migration token changed before rotation completed");
  }
  return issued;
}

export function tokenIsExpired(token: OmsMigrationToken, now = Date.now()): boolean {
  return Date.parse(token.expiresAt) <= now;
}

export function publicTokenRecord(token: OmsMigrationToken) {
  const { pk, sk, gsi2pk, gsi2sk, tokenHash, ...safe } = token;
  return {
    ...safe,
    status: token.status === "revoked" ? "revoked" : tokenIsExpired(token) ? "expired" : "active",
  };
}

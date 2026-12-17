import { randomUUID } from "node:crypto";
import * as db from "../dynamodb.js";

export const REQUIRED_MYNTRA_WAREHOUSE_IDS = ["72912", "105057"] as const;

export interface OmsWarehouseMapping {
  pk: string;
  sk: string;
  gsi1pk: string;
  gsi1sk: string;
  gsi2pk: "OmsWarehouseMapping";
  gsi2sk: string;
  entityType: "OmsWarehouseMapping";
  mappingId: string;
  partnerAccountId: string;
  marketplace: "MYNTRA";
  businessModel: "PPMP";
  apiVersion: "v4";
  myntraWarehouseId: string;
  myntraWarehouseName: string | null;
  whizunikWarehouseId: string;
  whizunikWarehouseCode: string;
  active: true;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

function mappingKey(partnerAccountId: string, myntraWarehouseId: string) {
  const key = `OMS_WAREHOUSE_MAPPING#${partnerAccountId}#${myntraWarehouseId}`;
  return { pk: key, sk: key };
}

function codeRefKey(partnerAccountId: string, warehouseCode: string) {
  const key = `OMS_WAREHOUSE_CODE#${partnerAccountId}#${warehouseCode.toUpperCase()}`;
  return { pk: key, sk: key };
}

export async function list(partnerAccountId: string): Promise<OmsWarehouseMapping[]> {
  const { items } = await db.queryByGSI1(partnerAccountId, {
    entityType: "OmsWarehouseMapping",
    limit: 500,
  });
  return (items as OmsWarehouseMapping[])
    .filter((record) => record.active)
    .sort((a, b) => a.myntraWarehouseId.localeCompare(b.myntraWarehouseId));
}

export async function create(input: {
  partnerAccountId: string;
  myntraWarehouseId: string;
  myntraWarehouseName: string | null;
  whizunikWarehouseId: string;
  whizunikWarehouseCode: string;
  createdBy: string;
}): Promise<OmsWarehouseMapping | null> {
  const now = db.nowISO();
  const mappingId = randomUUID();
  const mappingKeyValue = mappingKey(input.partnerAccountId, input.myntraWarehouseId);
  const mapping: OmsWarehouseMapping = {
    ...mappingKeyValue,
    gsi1pk: `CLIENT#${input.partnerAccountId}`,
    gsi1sk: `OmsWarehouseMapping#${input.myntraWarehouseId}`,
    gsi2pk: "OmsWarehouseMapping",
    gsi2sk: `MAPPING#${input.partnerAccountId}#${input.myntraWarehouseId}`,
    entityType: "OmsWarehouseMapping",
    mappingId,
    partnerAccountId: input.partnerAccountId,
    marketplace: "MYNTRA",
    businessModel: "PPMP",
    apiVersion: "v4",
    myntraWarehouseId: input.myntraWarehouseId,
    myntraWarehouseName: input.myntraWarehouseName,
    whizunikWarehouseId: input.whizunikWarehouseId,
    whizunikWarehouseCode: input.whizunikWarehouseCode,
    active: true,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
  };
  const codeKey = codeRefKey(input.partnerAccountId, input.whizunikWarehouseCode);
  const codeRef = {
    ...codeKey,
    entityType: "OmsWarehouseCodeRef",
    partnerAccountId: input.partnerAccountId,
    whizunikWarehouseCode: input.whizunikWarehouseCode,
    mappingId,
    mappingPk: mapping.pk,
    mappingSk: mapping.sk,
    createdAt: now,
  };

  const inserted = await db.transactReplacements([
    { item: mapping, expected: null },
    { item: codeRef, expected: null },
  ]);
  return inserted ? mapping : null;
}

export function publicMapping(mapping: OmsWarehouseMapping) {
  const { pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, ...safe } = mapping;
  return safe;
}

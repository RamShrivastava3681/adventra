import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));
vi.mock("../../middleware/auth.js", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    const role = req.headers["x-test-role"] === "client"
      ? ["client"]
      : req.headers["x-test-role"] === "super_admin"
        ? ["super_admin"]
        : ["factor_admin"];
    req.user = { userId: "admin-1", email: "admin@example.test", roles: role };
    next();
  },
}));

const fake = await import("./helpers/fake-dynamo.js");
const { default: omsRoutes } = await import("../../routes/oms-migration.js");
const { hashOmsToken } = await import("../oms-migration-token.service.js");
const StockLocation = await import("../../models/stock-location.js");

let base = "";
let server: ReturnType<ReturnType<typeof express>["listen"]> | null = null;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(omsRoutes);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oms`;
});

afterAll(() => server?.close());

beforeEach(() => {
  fake.table.clear();
});

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function createToken(environment: "sandbox" | "production" = "sandbox") {
  const response = await send("POST", "/migration-tokens", {
    partnerAccountId: "59690",
    environment,
    scopes: ["migration:read"],
    expiresInDays: 30,
    confirmProduction: environment === "production",
  }, environment === "production" ? { "x-test-role": "super_admin" } : {});
  return { response, body: await response.json() };
}

describe("OMS migration token management", () => {
  it("creates distinct sandbox and production tokens and stores hashes only", async () => {
    const sandbox = await createToken("sandbox");
    const production = await createToken("production");

    expect(sandbox.response.status).toBe(201);
    expect(production.response.status).toBe(201);
    expect(sandbox.body.token).toMatch(/^whiz_oms_sandbox_/);
    expect(production.body.token).toMatch(/^whiz_oms_production_/);
    expect(sandbox.body.token).not.toBe(production.body.token);
    expect(sandbox.body.partnerAccountId).toBe("59690");

    const rows = fake.allItems("OmsMigrationToken");
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.tokenHash)).toContain(hashOmsToken(sandbox.body.token));
    expect(rows.map((row) => row.tokenHash)).toContain(hashOmsToken(production.body.token));
    expect(JSON.stringify(rows)).not.toContain(sandbox.body.token);
    expect(JSON.stringify(rows)).not.toContain(production.body.token);
    expect(JSON.stringify(fake.allItems("AuditLog"))).not.toContain(sandbox.body.token);
    expect(JSON.stringify(fake.allItems("AuditLog"))).not.toContain(production.body.token);

    const listed = await send("GET", "/migration-tokens");
    const listedBody = await listed.json();
    expect(listed.status).toBe(200);
    expect(listedBody.tokens).toHaveLength(2);
    expect(JSON.stringify(listedBody)).not.toContain(sandbox.body.token);
    expect(JSON.stringify(listedBody)).not.toContain("tokenHash");

    const sandboxStatus = await send("GET", "/migration/sandbox/59690/status", undefined, {
      access_token: sandbox.body.token,
    });
    const productionStatus = await send("GET", "/migration/production/59690/status", undefined, {
      "access-token": production.body.token,
    });
    expect(sandboxStatus.status).toBe(200);
    expect((await sandboxStatus.json()).environment).toBe("sandbox");
    expect(productionStatus.status).toBe(200);
    expect((await productionStatus.json()).environment).toBe("production");
    expect(
      (
        await send("GET", "/migration/sandbox/59690/status", undefined, {
          access_token: production.body.token,
        })
      ).status,
    ).toBe(403);
  });

  it("requires admin role and explicit confirmation for production token creation", async () => {
    const denied = await send(
      "POST",
      "/migration-tokens",
      { partnerAccountId: "59690", environment: "sandbox" },
      { "x-test-role": "client" },
    );
    expect(denied.status).toBe(403);

    const noConfirmation = await send("POST", "/migration-tokens", {
      partnerAccountId: "59690",
      environment: "production",
    });
    expect(noConfirmation.status).toBe(400);
    expect(fake.allItems("OmsMigrationToken")).toHaveLength(0);

    const factorAdminProduction = await send("POST", "/migration-tokens", {
      partnerAccountId: "59690",
      environment: "production",
      confirmProduction: true,
    });
    expect(factorAdminProduction.status).toBe(403);
  });

  it("rejects missing, invalid, wrong-account, and insufficient-scope requests", async () => {
    expect((await send("GET", "/migration/sandbox/59690/status")).status).toBe(401);
    expect(
      (await send("GET", "/migration/sandbox/59690/status", undefined, { access_token: "invalid" })).status,
    ).toBe(401);

    const { body } = await createToken();
    expect(
      (
        await send("GET", "/migration/sandbox/other-seller/status", undefined, {
          access_token: body.token,
        })
      ).status,
    ).toBe(403);

    const writeOnly = await send("POST", "/migration-tokens", {
      partnerAccountId: "59690",
      environment: "sandbox",
      scopes: ["migration:write"],
      expiresInDays: 30,
    });
    const writeOnlyBody = await writeOnly.json();
    expect(
      (
        await send("GET", "/migration/sandbox/59690/status", undefined, {
          access_token: writeOnlyBody.token,
        })
      ).status,
    ).toBe(403);
  });

  it("revokes tokens immediately and records admin lifecycle actions", async () => {
    const { body } = await createToken();
    const revoked = await send("POST", `/migration-tokens/${body.tokenId}/revoke`, {});
    expect(revoked.status).toBe(200);
    expect(
      (
        await send("GET", "/migration/sandbox/59690/status", undefined, {
          access_token: body.token,
        })
      ).status,
    ).toBe(410);

    const actions = fake.allItems("AuditLog").map((item) => item.action);
    expect(actions).toContain("oms_migration.token_created");
    expect(actions).toContain("oms_migration.token_revoked");
  });

  it("creates unique Myntra warehouse mappings from active WhizUnik warehouses and gates readiness", async () => {
    const { body: token } = await createToken();
    const delhi = await StockLocation.create({
      clientId: "whizunik-account",
      name: "Delhi Fulfillment",
      locationType: "central_warehouse",
      status: "active",
    });
    const mumbai = await StockLocation.create({
      clientId: "whizunik-account",
      name: "Mumbai Fulfillment",
      locationType: "other_warehouse",
      status: "active",
    });

    const statusPath = "/migration/sandbox/59690/status";
    const statusHeaders = { access_token: token.token };
    const beforeMappings = await send("GET", statusPath, undefined, statusHeaders);
    expect((await beforeMappings.json()).migrationReady).toBe(false);

    const first = await send("POST", "/migration/59690/warehouse-mappings", {
      myntraWarehouseId: "72912",
      myntraWarehouseName: "Delhi PPMP",
      whizunikWarehouseId: delhi.id,
      whizunikWarehouseCode: "WH-DEL-PPMP-01",
    });
    expect(first.status).toBe(201);
    expect((await first.json()).whizunikWarehouseCode).toBe("WH-DEL-PPMP-01");

    const duplicateMyntraWarehouse = await send("POST", "/migration/59690/warehouse-mappings", {
      myntraWarehouseId: "72912",
      whizunikWarehouseId: mumbai.id,
      whizunikWarehouseCode: "WH-DEL-PPMP-02",
    });
    expect(duplicateMyntraWarehouse.status).toBe(409);

    const duplicateCode = await send("POST", "/migration/59690/warehouse-mappings", {
      myntraWarehouseId: "105057",
      whizunikWarehouseId: mumbai.id,
      whizunikWarehouseCode: "wh-del-ppmp-01",
    });
    expect(duplicateCode.status).toBe(409);

    const second = await send("POST", "/migration/59690/warehouse-mappings", {
      myntraWarehouseId: "105057",
      whizunikWarehouseId: mumbai.id,
      whizunikWarehouseCode: "WH-DEL-PPMP-02",
    });
    expect(second.status).toBe(201);

    const list = await send("GET", "/migration/59690/warehouse-mappings");
    const listBody = await list.json();
    expect(listBody.warehouses).toHaveLength(2);
    expect(listBody.requiredWarehouseIds).toEqual(["72912", "105057"]);

    const ready = await send("GET", statusPath, undefined, statusHeaders);
    expect(ready.status).toBe(200);
    expect((await ready.json()).migrationReady).toBe(true);
    expect(fake.allItems("AuditLog").map((item) => item.action)).toContain(
      "oms_migration.warehouse_mapping_created",
    );
  });

  it("does not allow inactive locations or Myntra IDs to be used as WhizUnik warehouse codes", async () => {
    const { body: token } = await createToken();
    const inactive = await StockLocation.create({
      clientId: "whizunik-account",
      name: "Closed Warehouse",
      status: "inactive",
    });
    const active = await StockLocation.create({
      clientId: "whizunik-account",
      name: "Active Warehouse",
      status: "active",
    });
    const inactiveResult = await send("POST", "/migration/59690/warehouse-mappings", {
      myntraWarehouseId: "72912",
      whizunikWarehouseId: inactive.id,
      whizunikWarehouseCode: "WH-CLOSED-01",
    });
    expect(inactiveResult.status).toBe(400);

    const reusedMyntraId = await send("POST", "/migration/59690/warehouse-mappings", {
      myntraWarehouseId: "72912",
      whizunikWarehouseId: active.id,
      whizunikWarehouseCode: "72912",
    });
    expect(reusedMyntraId.status).toBe(400);

    const status = await send("GET", "/migration/sandbox/59690/status", undefined, {
      access_token: token.token,
    });
    expect((await status.json()).migrationReady).toBe(false);
  });

  it("atomically rotates tokens and immediately rejects revoked or expired tokens", async () => {
    const original = await createToken();
    const rotated = await send(
      "POST",
      `/migration-tokens/${encodeURIComponent(original.body.tokenId)}/rotate`,
      { expiresInDays: 30 },
    );
    const rotatedBody = await rotated.json();
    expect(rotated.status).toBe(201);
    expect(rotatedBody.token).not.toBe(original.body.token);

    expect(
      (
        await send("GET", "/migration/sandbox/59690/status", undefined, {
          access_token: original.body.token,
        })
      ).status,
    ).toBe(410);
    expect(
      (
        await send("GET", "/migration/sandbox/59690/status", undefined, {
          access_token: rotatedBody.token,
        })
      ).status,
    ).toBe(200);

    const activeRecord = fake.allItems("OmsMigrationToken").find((row) => row.id === rotatedBody.tokenId)!;
    activeRecord.expiresAt = new Date(Date.now() - 1000).toISOString();
    fake.table.set(`${activeRecord.pk}|${activeRecord.sk}`, activeRecord);
    expect(
      (
        await send("GET", "/migration/sandbox/59690/status", undefined, {
          access_token: rotatedBody.token,
        })
      ).status,
    ).toBe(410);
  });
});

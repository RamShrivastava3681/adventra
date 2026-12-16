import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

vi.mock("@aws-sdk/client-dynamodb", () => ({ DynamoDBClient: class {} }));
vi.mock("@aws-sdk/lib-dynamodb", async () => import("./helpers/fake-dynamo.js"));
vi.mock("../../middleware/auth.js", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    const role = req.headers["x-test-role"] === "client" ? "client" : "factor_admin";
    req.user = { userId: "admin-1", email: "admin@example.test", roles: [role] };
    next();
  },
}));

const fake = await import("./helpers/fake-dynamo.js");
const { default: omsRoutes } = await import("../../routes/oms-migration.js");
const { hashOmsToken } = await import("../oms-migration-token.service.js");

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
  });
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

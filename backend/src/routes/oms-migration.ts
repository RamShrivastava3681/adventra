import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth.js";
import { requireRole } from "../middleware/roles.js";
import { logSecurityEvent } from "../middleware/security.js";
import { publicTokenLimiter } from "../middleware/rate-limit.js";
import * as AuditLog from "../models/audit-log.js";
import * as StockLocation from "../models/stock-location.js";
import * as WarehouseMapping from "../models/oms-warehouse-mapping.js";
import * as TokenModel from "../models/oms-migration-token.js";
import type {
  OmsMigrationToken,
  OmsTokenEnvironment,
  OmsTokenScope,
} from "../models/oms-migration-token.js";
import {
  createOmsToken,
  hashOmsToken,
  publicTokenRecord,
  rotateOmsToken,
  tokenIsExpired,
} from "../services/oms-migration-token.service.js";

const router = Router();
const adminOnly = [authMiddleware, requireRole("factor_admin", "super_admin")];
const ENVIRONMENTS = new Set<OmsTokenEnvironment>(["sandbox", "production"]);
const SCOPES: ReadonlySet<string> = new Set(["migration:read", "migration:write"]);
const DEFAULT_SCOPES: OmsTokenScope[] = ["migration:read"];
const MAX_EXPIRY_DAYS = 365;

function parseTokenInput(body: any, partnerAccountId?: string): {
  partnerAccountId: string;
  environment: OmsTokenEnvironment;
  scopes: OmsTokenScope[];
  expiresInDays: number;
  confirmProduction: boolean;
} | null {
  const accountId = String(partnerAccountId ?? body?.partnerAccountId ?? "").trim();
  const environment = body?.environment;
  const scopes = body?.scopes ?? DEFAULT_SCOPES;
  const expiresInDays = Number(body?.expiresInDays ?? 30);

  if (!accountId || accountId.length > 80 || !/^[a-zA-Z0-9_-]+$/.test(accountId)) return null;
  if (!ENVIRONMENTS.has(environment)) return null;
  if (
    !Array.isArray(scopes) ||
    scopes.length === 0 ||
    scopes.some((scope) => typeof scope !== "string" || !SCOPES.has(scope))
  ) return null;
  if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > MAX_EXPIRY_DAYS) return null;

  return {
    partnerAccountId: accountId,
    environment,
    scopes: [...new Set(scopes)] as OmsTokenScope[],
    expiresInDays,
    confirmProduction: body?.confirmProduction === true,
  };
}

function recordUsage(req: Request, token: OmsMigrationToken) {
  void AuditLog.writeAuditLog({
    actorId: token.id,
    actorEmail: null,
    action: "oms_migration.token_used",
    target: token.id,
    detail: {
      partnerAccountId: token.partnerAccountId,
      environment: token.environment,
      method: req.method,
      path: req.path,
    },
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });
}

function issueResponse(issued: Awaited<ReturnType<typeof createOmsToken>>, res: Response) {
  return res.status(201).json({
    tokenId: issued.record.id,
    token: issued.token,
    partnerAccountId: issued.record.partnerAccountId,
    environment: issued.record.environment,
    scopes: issued.record.scopes,
    expiresAt: issued.record.expiresAt,
    warning: "Store this token securely. It will not be shown again.",
  });
}

router.get("/oms/migration-tokens", ...adminOnly, async (_req, res) => {
  try {
    const records = await TokenModel.list();
    res.json({ tokens: records.map(publicTokenRecord) });
  } catch (error) {
    console.error("[oms-migration] token list failed:", error);
    res.status(500).json({ error: "Unable to list OMS migration tokens" });
  }
});

router.post("/oms/migration-tokens", ...adminOnly, async (req, res) => {
  const input = parseTokenInput(req.body);
  if (!input) {
    return res.status(400).json({
      error: `Provide a valid partnerAccountId, environment, scopes, and expiresInDays (1-${MAX_EXPIRY_DAYS})`,
    });
  }
  if (input.environment === "production" && !input.confirmProduction) {
    return res.status(400).json({ error: "Confirm production token creation explicitly" });
  }
  if (input.environment === "production" && !req.user!.roles.includes("super_admin")) {
    return res.status(403).json({ error: "Super admin approval is required for production tokens" });
  }

  try {
    const issued = await createOmsToken({
      ...input,
      createdBy: req.user!.userId,
    });
    await AuditLog.writeAuditLog({
      actorId: req.user!.userId,
      actorEmail: req.user!.email,
      action: "oms_migration.token_created",
      target: issued.record.id,
      detail: {
        partnerAccountId: input.partnerAccountId,
        environment: input.environment,
        scopes: input.scopes,
        expiresAt: issued.record.expiresAt,
      },
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });
    return issueResponse(issued, res);
  } catch (error) {
    console.error("[oms-migration] token creation failed:", error);
    return res.status(500).json({ error: "Unable to create OMS migration token" });
  }
});

router.post("/oms/migration-tokens/:tokenId/revoke", ...adminOnly, async (req, res) => {
  try {
    const token = await TokenModel.getById(req.params.tokenId);
    if (!token || token.status !== "active") {
      return res.status(404).json({ error: "Token not found or already revoked" });
    }
    const revoked = await TokenModel.revoke(token, new Date().toISOString(), req.user!.userId);
    if (!revoked) return res.status(409).json({ error: "Token changed before it could be revoked" });
    await AuditLog.writeAuditLog({
      actorId: req.user!.userId,
      actorEmail: req.user!.email,
      action: "oms_migration.token_revoked",
      target: token.id,
      detail: { partnerAccountId: token.partnerAccountId, environment: token.environment },
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });
    return res.json({ status: "revoked", tokenId: token.id });
  } catch (error) {
    console.error("[oms-migration] token revocation failed:", error);
    return res.status(500).json({ error: "Unable to revoke OMS migration token" });
  }
});

router.post("/oms/migration-tokens/:tokenId/rotate", ...adminOnly, async (req, res) => {
  try {
    const previous = await TokenModel.getById(req.params.tokenId);
    if (!previous || previous.status !== "active") {
      return res.status(404).json({ error: "Active token not found" });
    }
    if (tokenIsExpired(previous)) {
      return res.status(410).json({ error: "Expired token cannot be rotated; create a replacement token" });
    }
    const input = parseTokenInput(
      { ...req.body, environment: previous.environment, scopes: req.body?.scopes ?? previous.scopes },
      previous.partnerAccountId,
    );
    if (!input) return res.status(400).json({ error: "Invalid expiry or scopes" });
    if (previous.environment === "production" && !input.confirmProduction) {
      return res.status(400).json({ error: "Confirm production token rotation explicitly" });
    }
    if (previous.environment === "production" && !req.user!.roles.includes("super_admin")) {
      return res.status(403).json({ error: "Super admin approval is required to rotate production tokens" });
    }

    const issued = await rotateOmsToken(
      previous,
      { ...input, createdBy: req.user!.userId },
      req.user!.userId,
    );
    await AuditLog.writeAuditLog({
      actorId: req.user!.userId,
      actorEmail: req.user!.email,
      action: "oms_migration.token_rotated",
      target: issued.record.id,
      detail: {
        partnerAccountId: previous.partnerAccountId,
        environment: previous.environment,
        revokedTokenId: previous.id,
      },
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });
    return issueResponse(issued, res);
  } catch (error) {
    console.error("[oms-migration] token rotation failed:", error);
    return res.status(500).json({ error: "Unable to rotate OMS migration token" });
  }
});

router.get("/oms/migration/:partnerAccountId/warehouse-mappings", ...adminOnly, async (req, res) => {
  try {
    const mappings = await WarehouseMapping.list(req.params.partnerAccountId);
    return res.json({
      marketplace: "MYNTRA",
      businessModel: "PPMP",
      apiVersion: "v4",
      requiredWarehouseIds: WarehouseMapping.REQUIRED_MYNTRA_WAREHOUSE_IDS,
      warehouses: mappings.map(WarehouseMapping.publicMapping),
    });
  } catch (error) {
    console.error("[oms-migration] warehouse mapping list failed:", error);
    return res.status(500).json({ error: "Unable to list Myntra warehouse mappings" });
  }
});

router.post("/oms/migration/:partnerAccountId/warehouse-mappings", ...adminOnly, async (req, res) => {
  const partnerAccountId = String(req.params.partnerAccountId ?? "").trim();
  const myntraWarehouseId = String(req.body?.myntraWarehouseId ?? "").trim();
  const whizunikWarehouseId = String(req.body?.whizunikWarehouseId ?? "").trim();
  const whizunikWarehouseCode = String(req.body?.whizunikWarehouseCode ?? "").trim();
  const myntraWarehouseName = String(req.body?.myntraWarehouseName ?? "").trim().slice(0, 160) || null;

  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(partnerAccountId)) {
    return res.status(400).json({ error: "Invalid partner account ID" });
  }
  if (!WarehouseMapping.REQUIRED_MYNTRA_WAREHOUSE_IDS.includes(
    myntraWarehouseId as (typeof WarehouseMapping.REQUIRED_MYNTRA_WAREHOUSE_IDS)[number],
  )) {
    return res.status(400).json({ error: "Unknown Myntra warehouse ID for this migration" });
  }
  if (!whizunikWarehouseId) return res.status(400).json({ error: "Select a WhizUnik warehouse" });
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(whizunikWarehouseCode)) {
    return res.status(400).json({ error: "Warehouse code must be 1–64 letters, digits, hyphens, or underscores" });
  }
  if (whizunikWarehouseCode === myntraWarehouseId) {
    return res.status(400).json({ error: "Use a WhizUnik warehouse code, not the Myntra numeric warehouse ID" });
  }

  try {
    const warehouse = await StockLocation.get(whizunikWarehouseId);
    if (!warehouse || warehouse.status !== "active") {
      return res.status(400).json({ error: "The selected WhizUnik warehouse does not exist or is inactive" });
    }

    const mapping = await WarehouseMapping.create({
      partnerAccountId,
      myntraWarehouseId,
      myntraWarehouseName,
      whizunikWarehouseId: warehouse.id,
      whizunikWarehouseCode,
      createdBy: req.user!.userId,
    });
    if (!mapping) {
      return res.status(409).json({
        error: "This Myntra warehouse is already mapped or the WhizUnik warehouse code is already in use",
      });
    }

    await AuditLog.writeAuditLog({
      actorId: req.user!.userId,
      actorEmail: req.user!.email,
      action: "oms_migration.warehouse_mapping_created",
      target: mapping.mappingId,
      detail: {
        partnerAccountId,
        myntraWarehouseId,
        whizunikWarehouseId: warehouse.id,
        whizunikWarehouseCode,
      },
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });
    return res.status(201).json(WarehouseMapping.publicMapping(mapping));
  } catch (error) {
    console.error("[oms-migration] warehouse mapping creation failed:", error);
    return res.status(500).json({ error: "Unable to create Myntra warehouse mapping" });
  }
});

async function requireMigrationToken(
  req: Request,
  res: Response,
  next: (error?: unknown) => void,
  requiredScope: OmsTokenScope,
) {
  const rawToken = String(req.get("access_token") ?? req.get("access-token") ?? "");
  if (!rawToken) return res.status(401).json({ error: "Missing access token" });

  try {
    const token = await TokenModel.getByHash(hashOmsToken(rawToken));
    if (!token) {
      logSecurityEvent("oms_migration.invalid_token", req, { reason: "not_found" });
      return res.status(401).json({ error: "Invalid access token" });
    }
    if (token.status !== "active" || tokenIsExpired(token)) {
      return res.status(410).json({ error: "Access token is expired or revoked" });
    }
    if (req.params.environment && !ENVIRONMENTS.has(req.params.environment as OmsTokenEnvironment)) {
      return res.status(400).json({ error: "Unknown migration environment" });
    }
    if (req.params.environment && req.params.environment !== token.environment) {
      return res.status(403).json({ error: "Access token is not valid for this environment" });
    }
    if (req.params.partnerAccountId && req.params.partnerAccountId !== token.partnerAccountId) {
      return res.status(403).json({ error: "Token is not authorized for this partner account" });
    }
    if (!token.scopes.includes(requiredScope)) {
      return res.status(403).json({ error: "Access token is missing the required scope" });
    }

    const used = await TokenModel.markUsed(token, new Date().toISOString());
    if (!used) return res.status(410).json({ error: "Access token is expired or revoked" });
    (req as Request & { omsMigrationToken?: OmsMigrationToken }).omsMigrationToken = used;
    recordUsage(req, used);
    return next();
  } catch (error) {
    console.error("[oms-migration] token validation failed:", error);
    return res.status(500).json({ error: "Unable to validate access token" });
  }
}

const migrationStatus = async (req: Request & { omsMigrationToken?: OmsMigrationToken }, res: Response) => {
  const token = req.omsMigrationToken!;
  try {
    const mappings = await WarehouseMapping.list(token.partnerAccountId);
    const mappedIds = new Set(mappings.map((mapping) => mapping.myntraWarehouseId));
    const activeMappings = await Promise.all(
      mappings.map(async (mapping) => {
        const warehouse = await StockLocation.get(mapping.whizunikWarehouseId);
        return warehouse?.status === "active";
      }),
    );
    const allRequiredMapped = WarehouseMapping.REQUIRED_MYNTRA_WAREHOUSE_IDS.every((id) => mappedIds.has(id));
    const allWarehousesActive = activeMappings.every(Boolean);
    const migrationReady = allRequiredMapped && allWarehousesActive;

    return res.json({
      status: migrationReady ? "ready" : "not_ready",
      partnerAccountId: token.partnerAccountId,
      environment: token.environment,
      scopes: token.scopes,
      marketplace: "MYNTRA",
      businessModel: "PPMP",
      apiVersion: "v4",
      requiredWarehouseIds: WarehouseMapping.REQUIRED_MYNTRA_WAREHOUSE_IDS,
      warehouseCount: mappings.length,
      migrationReady,
    });
  } catch (error) {
    console.error("[oms-migration] readiness check failed:", error);
    return res.status(500).json({ error: "Unable to check OMS migration readiness" });
  }
};

router.get(
  "/oms/migration/:environment/:partnerAccountId/status",
  publicTokenLimiter,
  (req, res, next) => requireMigrationToken(req, res, next, "migration:read"),
  migrationStatus,
);

export default router;

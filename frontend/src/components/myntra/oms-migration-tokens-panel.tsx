import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, RotateCw, ShieldAlert, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import api from "@/lib/api-client";

type Environment = "sandbox" | "production";
type Scope = "migration:read" | "migration:write";

interface OmsTokenRow {
  id: string;
  partnerAccountId: string;
  environment: Environment;
  scopes: Scope[];
  status: "active" | "expired" | "revoked";
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface IssuedToken {
  tokenId: string;
  token: string;
  partnerAccountId: string;
  environment: Environment;
  scopes: Scope[];
  expiresAt: string;
  warning: string;
}

interface StockLocationOption {
  id: string;
  name: string;
  status: "active" | "inactive";
  locationType?: string | null;
}

interface WarehouseMapping {
  mappingId: string;
  partnerAccountId: string;
  myntraWarehouseId: string;
  myntraWarehouseName: string | null;
  whizunikWarehouseId: string;
  whizunikWarehouseCode: string;
  active: boolean;
}

const initialScopes: Scope[] = ["migration:read"];
const defaultMyntraWarehouseIds = ["72912", "105057"];
const dateLabel = (value: string | null) => (value ? new Date(value).toLocaleString() : "Never");

export function OmsMigrationTokensPanel() {
  const { isSuperAdmin } = useAuth();
  const queryClient = useQueryClient();
  const [partnerAccountId, setPartnerAccountId] = useState("59690");
  const [environment, setEnvironment] = useState<Environment>("sandbox");
  const [expiresInDays, setExpiresInDays] = useState("30");
  const [scopes, setScopes] = useState<Scope[]>(initialScopes);
  const [confirmProduction, setConfirmProduction] = useState(false);
  const [issued, setIssued] = useState<IssuedToken | null>(null);
  const [mappingDrafts, setMappingDrafts] = useState<
    Record<string, { warehouseId: string; warehouseCode: string; warehouseName: string }>
  >({});

  const tokensQuery = useQuery({
    queryKey: ["oms", "migration-tokens"],
    queryFn: api.omsMigration.listTokens,
  });
  const stockLocationsQuery = useQuery({
    queryKey: ["stock-locations"],
    queryFn: api.stockLocations.list,
  });
  const mappingsQuery = useQuery({
    queryKey: ["oms", "warehouse-mappings", partnerAccountId],
    queryFn: () => api.omsMigration.listMappings(partnerAccountId),
    enabled: /^[a-zA-Z0-9_-]{1,80}$/.test(partnerAccountId),
  });

  const refreshTokens = () => queryClient.invalidateQueries({ queryKey: ["oms", "migration-tokens"] });
  const createMutation = useMutation({
    mutationFn: api.omsMigration.createToken,
    onSuccess: (result: IssuedToken) => {
      setIssued(result);
      setConfirmProduction(false);
      void refreshTokens();
      toast.success("OMS migration token created");
    },
    onError: (error: Error) => toast.error(error.message || "Could not create token"),
  });
  const revokeMutation = useMutation({
    mutationFn: api.omsMigration.revokeToken,
    onSuccess: () => {
      void refreshTokens();
      toast.success("OMS migration token revoked");
    },
    onError: (error: Error) => toast.error(error.message || "Could not revoke token"),
  });
  const rotateMutation = useMutation({
    mutationFn: api.omsMigration.rotateToken,
    onSuccess: (result: IssuedToken) => {
      setIssued(result);
      void refreshTokens();
      toast.success("Token rotated; the previous token is revoked");
    },
    onError: (error: Error) => toast.error(error.message || "Could not rotate token"),
  });
  const createMappingMutation = useMutation({
    mutationFn: api.omsMigration.createMapping,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["oms", "warehouse-mappings", partnerAccountId] });
      toast.success("Warehouse code created and mapped");
    },
    onError: (error: Error) => toast.error(error.message || "Could not create warehouse mapping"),
  });

  const submitCreate = (event: FormEvent) => {
    event.preventDefault();
    if (environment === "production" && !isSuperAdmin) {
      toast.error("A super admin must create production tokens");
      return;
    }
    if (environment === "production" && !confirmProduction) {
      toast.error("Confirm production token creation first");
      return;
    }
    createMutation.mutate({
      partnerAccountId,
      environment,
      scopes,
      expiresInDays: Number(expiresInDays),
      confirmProduction,
    });
  };

  const toggleScope = (scope: Scope) => {
    setScopes((current) =>
      current.includes(scope) ? current.filter((value) => value !== scope) : [...current, scope],
    );
  };

  const updateMappingDraft = (
    myntraWarehouseId: string,
    key: "warehouseId" | "warehouseCode" | "warehouseName",
    value: string,
  ) => {
    setMappingDrafts((current) => ({
      ...current,
      [myntraWarehouseId]: {
        warehouseId: current[myntraWarehouseId]?.warehouseId ?? "",
        warehouseCode: current[myntraWarehouseId]?.warehouseCode ?? "",
        warehouseName: current[myntraWarehouseId]?.warehouseName ?? "",
        [key]: value,
      },
    }));
  };

  const createMapping = (myntraWarehouseId: string) => {
    const draft = mappingDrafts[myntraWarehouseId];
    if (!draft?.warehouseId || !draft.warehouseCode.trim()) {
      toast.error("Choose a WhizUnik warehouse and enter its Myntra warehouse code");
      return;
    }
    createMappingMutation.mutate({
      partnerAccountId,
      myntraWarehouseId,
      myntraWarehouseName: draft.warehouseName.trim() || undefined,
      whizunikWarehouseId: draft.warehouseId,
      whizunikWarehouseCode: draft.warehouseCode.trim(),
    });
  };

  const rotate = (token: OmsTokenRow) => {
    const confirmed = window.confirm(
      `Rotate this ${token.environment} token? The current token will be revoked immediately.`,
    );
    if (!confirmed) return;
    const productionConfirmed =
      token.environment !== "production" ||
      (isSuperAdmin && window.confirm("Confirm Myntra has approved production token rotation."));
    if (!productionConfirmed) return;
    rotateMutation.mutate({
      tokenId: token.id,
      body: { expiresInDays: Number(expiresInDays), confirmProduction: productionConfirmed },
    });
  };

  const revoke = (token: OmsTokenRow) => {
    if (window.confirm(`Revoke this ${token.environment} token now? Myntra requests using it will stop authenticating.`)) {
      revokeMutation.mutate(token.id);
    }
  };

  const closeIssuedToken = () => {
    setIssued(null);
    createMutation.reset();
    rotateMutation.reset();
  };

  const copyToken = async () => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.token);
      toast.success("Token copied");
    } catch (error) {
      console.error("[oms-migration] clipboard copy failed:", error);
      toast.error("Could not copy token; select and copy it manually");
    }
  };

  const mappings: WarehouseMapping[] = mappingsQuery.data?.warehouses ?? [];
  const requiredWarehouseIds: string[] =
    mappingsQuery.data?.requiredWarehouseIds ?? defaultMyntraWarehouseIds;
  const activeLocations: StockLocationOption[] = (stockLocationsQuery.data ?? []).filter(
    (location: StockLocationOption) => location.status === "active",
  );
  const missingMappings = requiredWarehouseIds.filter(
    (warehouseId) => !mappings.some((mapping) => mapping.myntraWarehouseId === warehouseId && mapping.active),
  );
  const allMappedLocationsActive = mappings
    .filter((mapping) => mapping.active)
    .every((mapping) => activeLocations.some((location) => location.id === mapping.whizunikWarehouseId));
  const migrationReady =
    mappingsQuery.isSuccess &&
    stockLocationsQuery.isSuccess &&
    missingMappings.length === 0 &&
    allMappedLocationsActive;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-4 flex items-start gap-3">
          <KeyRound className="mt-1 h-5 w-5 text-indigo-600" />
          <div>
            <h2 className="font-semibold text-slate-900 dark:text-slate-100">Create OMS access token</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Tokens are generated by WhizUnik and bound to the Myntra seller account. The full value is shown once.
            </p>
          </div>
        </div>

        <form onSubmit={submitCreate} className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Myntra seller ID
            <Input
              className="mt-1"
              value={partnerAccountId}
              onChange={(event) => setPartnerAccountId(event.target.value)}
              autoComplete="off"
              required
              maxLength={80}
            />
          </label>
          <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Environment
            <select
              className="mt-1 h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
              value={environment}
              onChange={(event) => {
                setEnvironment(event.target.value as Environment);
                setConfirmProduction(false);
              }}
            >
              <option value="sandbox">Sandbox</option>
              <option value="production">Production</option>
            </select>
          </label>
          <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Expires in
            <select
              className="mt-1 h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
              value={expiresInDays}
              onChange={(event) => setExpiresInDays(event.target.value)}
            >
              <option value="30">30 days</option>
              <option value="60">60 days</option>
              <option value="90">90 days</option>
              <option value="180">180 days</option>
              <option value="365">365 days</option>
            </select>
          </label>
          <fieldset className="space-y-2 text-sm text-slate-700 dark:text-slate-300">
            <legend className="font-medium">Scopes</legend>
            {(["migration:read", "migration:write"] as Scope[]).map((scope) => (
              <label key={scope} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={scopes.includes(scope)}
                  onChange={() => toggleScope(scope)}
                  className="accent-indigo-600"
                />
                <span className="font-mono text-xs">{scope}</span>
              </label>
            ))}
          </fieldset>

          {environment === "production" && (
            isSuperAdmin ? (
              <label className="md:col-span-2 xl:col-span-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                <input
                  type="checkbox"
                  checked={confirmProduction}
                  onChange={(event) => setConfirmProduction(event.target.checked)}
                  className="mt-1 accent-amber-700"
                />
                <span>I confirm Myntra has approved production activation for seller ID {partnerAccountId}.</span>
              </label>
            ) : (
              <p className="md:col-span-2 xl:col-span-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                Production tokens can only be created by a super admin.
              </p>
            )
          )}

          <div className="md:col-span-2 xl:col-span-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-500">
              Read access is selected by default. Grant write access only if Myntra requires it.
            </p>
            <Button
              type="submit"
              disabled={
                createMutation.isPending ||
                !partnerAccountId.trim() ||
                scopes.length === 0 ||
                (environment === "production" && (!confirmProduction || !isSuperAdmin))
              }
            >
              {createMutation.isPending ? "Creating…" : `Create ${environment} token`}
            </Button>
          </div>
        </form>
      </section>

      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold text-slate-900 dark:text-slate-100">Myntra warehouse codes</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Assign a stable WhizUnik code to each Myntra warehouse. Copy that code into the matching
              “New Warehouse Code” field in Myntra.
            </p>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              migrationReady
                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
                : "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
            }`}
          >
            {migrationReady ? "Warehouse mappings ready" : "Mappings incomplete"}
          </span>
        </div>

        {stockLocationsQuery.isError || mappingsQuery.isError ? (
          <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
            Could not load warehouse or mapping records. Refresh the dashboard and try again.
          </p>
        ) : stockLocationsQuery.isLoading || mappingsQuery.isLoading ? (
          <p className="text-sm text-slate-500">Loading warehouses…</p>
        ) : (
          <div className="grid gap-4 xl:grid-cols-2">
            {requiredWarehouseIds.map((myntraWarehouseId) => {
              const mapping = mappings.find(
                (item) => item.myntraWarehouseId === myntraWarehouseId && item.active,
              );
              const location = mapping
                ? activeLocations.find((item) => item.id === mapping.whizunikWarehouseId)
                : null;
              const draft = mappingDrafts[myntraWarehouseId] ?? {
                warehouseId: "",
                warehouseCode: "",
                warehouseName: "",
              };

              return (
                <article
                  key={myntraWarehouseId}
                  className="rounded-lg border border-slate-200 p-4 dark:border-slate-700"
                >
                  <div className="mb-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                      Myntra warehouse ID
                    </p>
                    <p className="mt-1 font-mono text-lg font-semibold text-slate-900 dark:text-slate-100">
                      {myntraWarehouseId}
                    </p>
                    {mapping?.myntraWarehouseName && (
                      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                        {mapping.myntraWarehouseName}
                      </p>
                    )}
                  </div>

                  {mapping ? (
                    <div className="space-y-3">
                      <div>
                        <p className="text-xs text-slate-500">WhizUnik warehouse</p>
                        <p className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100">
                          {location?.name ?? mapping.whizunikWarehouseId}
                          {!location && (
                            <span className="ml-2 text-amber-700 dark:text-amber-300">
                              (not active — update its warehouse status)
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-slate-50 p-3 dark:bg-slate-800">
                        <div>
                          <p className="text-xs text-slate-500">New Warehouse Code for Myntra</p>
                          <p className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {mapping.whizunikWarehouseCode}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(mapping.whizunikWarehouseCode);
                              toast.success("Warehouse code copied");
                            } catch (error) {
                              console.error("[oms-migration] warehouse code copy failed:", error);
                              toast.error("Could not copy code; select and copy it manually");
                            }
                          }}
                        >
                          <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy code
                        </Button>
                      </div>
                      <p className="text-xs text-slate-500">
                        Enter this code in Myntra’s “New Warehouse Code” field for warehouse {myntraWarehouseId}.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                        WhizUnik warehouse
                        <select
                          className="mt-1 h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                          value={draft.warehouseId}
                          onChange={(event) =>
                            updateMappingDraft(myntraWarehouseId, "warehouseId", event.target.value)
                          }
                        >
                          <option value="">Select an active warehouse</option>
                          {activeLocations.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                              {typeof item.locationType === "string" && item.locationType
                                ? ` · ${item.locationType.replaceAll("_", " ")}`
                                : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                        WhizUnik warehouse code
                        <Input
                          className="mt-1 font-mono"
                          value={draft.warehouseCode}
                          onChange={(event) =>
                            updateMappingDraft(myntraWarehouseId, "warehouseCode", event.target.value)
                          }
                          placeholder="Enter your stable warehouse code"
                          maxLength={64}
                          autoComplete="off"
                        />
                      </label>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                        Myntra warehouse name (optional)
                        <Input
                          className="mt-1"
                          value={draft.warehouseName}
                          onChange={(event) =>
                            updateMappingDraft(myntraWarehouseId, "warehouseName", event.target.value)
                          }
                          maxLength={160}
                        />
                      </label>
                      <p className="text-xs text-slate-500">
                        Use a unique, stable code approved for Myntra. Do not use the Myntra numeric ID as the code.
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          createMappingMutation.isPending ||
                          !draft.warehouseId ||
                          !draft.warehouseCode.trim()
                        }
                        onClick={() => createMapping(myntraWarehouseId)}
                      >
                        {createMappingMutation.isPending ? "Saving…" : "Create warehouse mapping"}
                      </Button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
        {activeLocations.length === 0 && !stockLocationsQuery.isLoading && (
          <p className="text-sm text-amber-700 dark:text-amber-300">
            No active WhizUnik warehouses are available. Add or activate one in Warehouse Management first.
          </p>
        )}
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <h2 className="font-semibold text-slate-900 dark:text-slate-100">Issued tokens</h2>
          <p className="mt-1 text-xs text-slate-500">Token values and hashes are never shown in this list.</p>
        </div>
        {tokensQuery.isLoading ? (
          <p className="p-5 text-sm text-slate-500">Loading tokens…</p>
        ) : tokensQuery.isError ? (
          <p className="p-5 text-sm text-red-600">Could not load token records. Retry by refreshing this page.</p>
        ) : (tokensQuery.data?.tokens ?? []).length === 0 ? (
          <p className="p-5 text-sm text-slate-500">No OMS migration tokens yet.</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {(tokensQuery.data?.tokens ?? []).map((token: OmsTokenRow) => (
              <div key={token.id} className="flex flex-col gap-3 p-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="grid flex-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <div>
                    <p className="text-xs text-slate-500">Seller / environment</p>
                    <p className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100">
                      {token.partnerAccountId} · {token.environment}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Status · scopes</p>
                    <p className="mt-1 text-sm text-slate-800 dark:text-slate-200">
                      {token.status} · {token.scopes.join(", ")}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Created · expires</p>
                    <p className="mt-1 text-sm text-slate-800 dark:text-slate-200">
                      {dateLabel(token.createdAt)} · {dateLabel(token.expiresAt)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Last used</p>
                    <p className="mt-1 text-sm text-slate-800 dark:text-slate-200">{dateLabel(token.lastUsedAt)}</p>
                  </div>
                </div>
                {token.status === "active" && (
                  <div className="flex shrink-0 gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={rotateMutation.isPending || revokeMutation.isPending}
                      onClick={() => rotate(token)}
                    >
                      <RotateCw className="mr-1.5 h-3.5 w-3.5" /> Rotate
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={rotateMutation.isPending || revokeMutation.isPending}
                      onClick={() => revoke(token)}
                    >
                      <XCircle className="mr-1.5 h-3.5 w-3.5" /> Revoke
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <Dialog
        open={Boolean(issued)}
        onOpenChange={(open) => {
          if (!open) closeIssuedToken();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Copy your {issued?.environment} OMS token</DialogTitle>
            <DialogDescription>
              This token is shown only once. Copy it now and paste it into Myntra’s secure OMS setup field.
            </DialogDescription>
          </DialogHeader>
          {issued && (
            <div className="space-y-4">
              <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <p>{issued.warning}</p>
              </div>
              <textarea
                readOnly
                value={issued.token}
                rows={3}
                className="w-full resize-none rounded-md border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                onFocus={(event) => event.currentTarget.select()}
              />
              <p className="text-xs text-slate-500">
                Seller {issued.partnerAccountId} · {issued.environment} · expires {dateLabel(issued.expiresAt)}
              </p>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => void copyToken()}>
                  <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy token
                </Button>
                <Button type="button" onClick={closeIssuedToken}>Done</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

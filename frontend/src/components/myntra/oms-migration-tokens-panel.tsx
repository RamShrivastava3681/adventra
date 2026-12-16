import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, RotateCw, ShieldAlert, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input } from "@/components/ui";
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

const initialScopes: Scope[] = ["migration:read"];
const dateLabel = (value: string | null) => (value ? new Date(value).toLocaleString() : "Never");

export function OmsMigrationTokensPanel() {
  const queryClient = useQueryClient();
  const [partnerAccountId, setPartnerAccountId] = useState("59690");
  const [environment, setEnvironment] = useState<Environment>("sandbox");
  const [expiresInDays, setExpiresInDays] = useState("30");
  const [scopes, setScopes] = useState<Scope[]>(initialScopes);
  const [confirmProduction, setConfirmProduction] = useState(false);
  const [issued, setIssued] = useState<IssuedToken | null>(null);

  const tokensQuery = useQuery({
    queryKey: ["oms", "migration-tokens"],
    queryFn: api.omsMigration.listTokens,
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

  const submitCreate = (event: FormEvent) => {
    event.preventDefault();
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

  const rotate = (token: OmsTokenRow) => {
    const confirmed = window.confirm(
      `Rotate this ${token.environment} token? The current token will be revoked immediately.`,
    );
    if (!confirmed) return;
    const productionConfirmed =
      token.environment !== "production" ||
      window.confirm("Confirm Myntra has approved production token rotation.");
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
            <label className="md:col-span-2 xl:col-span-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
              <input
                type="checkbox"
                checked={confirmProduction}
                onChange={(event) => setConfirmProduction(event.target.checked)}
                className="mt-1 accent-amber-700"
              />
              <span>I confirm Myntra has approved production activation for seller ID {partnerAccountId}.</span>
            </label>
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
                (environment === "production" && !confirmProduction)
              }
            >
              {createMutation.isPending ? "Creating…" : `Create ${environment} token`}
            </Button>
          </div>
        </form>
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

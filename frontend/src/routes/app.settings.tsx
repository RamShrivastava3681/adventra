import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import api from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { PageHeader, Card } from "@/components/ledger-ui";
import { Shield, Loader2, Settings } from "lucide-react";
import { toast } from "sonner";

export const Route = createFileRoute("/app/settings")({
  component: SettingsPage,
});

function SettingsPage() {
  const { user, isAdmin, isSuperAdmin, isClient, refreshAuth } = useAuth();
  // Bank details live on the invoice template, which only the account owner or an admin may change.
  const canEditBank = isAdmin || isSuperAdmin || isClient;
  const [profile, setProfile] = useState({ company_name: "", contact_name: "", company_address: "" });
  const [bank, setBank] = useState({
    bank_holder: "",
    bank_name: "",
    bank_ac_no: "",
    bank_ifsc: "",
    bank_branch: "",
  });
  const [loading, setLoading] = useState(false);
  const [bankReady, setBankReady] = useState(false);
  const [accountReplacement, setAccountReplacement] = useState("");

  useEffect(() => {
    if (!user) return;
    let active = true;
    setBankReady(false);
    setAccountReplacement("");
    api.auth
      .me()
      .then((data: any) => {
        if (data)
          setProfile({
            company_name: data.companyName ?? data.company_name ?? "",
            contact_name: data.contactName ?? data.contact_name ?? "",
            company_address: data.address ?? "",
          });
      })
      .catch(() => {});
    api.invoiceTemplates
      .get()
      .then((data: any) => {
        if (!active) return;
        setBankReady(true);
        setBank({
            bank_holder: data?.bank_holder ?? "",
            bank_name: data?.bank_name ?? "",
            bank_ac_no: data?.bank_ac_no ?? "",
            bank_ifsc: data?.bank_ifsc ?? "",
            bank_branch: data?.bank_branch ?? "",
          });
      })
      .catch(() => { if (active) toast.error("Bank details could not be loaded"); });
    return () => { active = false; };
  }, [user]);

  const save = async () => {
    setLoading(true);
    try {
      await api.auth.updateProfile({
        company_name: profile.company_name,
        contact_name: profile.contact_name,
        address: profile.company_address,
      });
      // Keep the invoice template in sync so the company details are used
      // everywhere (sales order PDFs read the profile first, invoice previews
      // read the template).
      if (canEditBank && bankReady) try {
        const updated = await api.invoiceTemplates.update({
          company_name: profile.company_name,
          company_address: profile.company_address,
          bank_holder: bank.bank_holder || null,
          bank_name: bank.bank_name || null,
          ...(accountReplacement ? { bank_ac_no: accountReplacement } : {}),
          bank_ifsc: bank.bank_ifsc || null,
          bank_branch: bank.bank_branch || null,
        });
        setAccountReplacement("");
        setBank((current) => ({ ...current, bank_ac_no: updated?.bank_ac_no ?? "" }));
      } catch (error) {
        toast.error(error instanceof Error ? `Profile saved. Bank details not saved: ${error.message}` : "Bank details not saved");
        return;
      }
      refreshAuth();
      toast.success("Profile saved");
    } catch (e: any) {
      toast.error(e.message ?? "Failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Account" title="Settings" icon={<Settings className="h-5 w-5" />} />
      <div className="grid gap-6 p-6 md:grid-cols-2 md:p-10">
        <Card title="Company profile">
          <div className="space-y-3">
            <L label="Company name">
              <input
                className="inp"
                value={profile.company_name}
                onChange={(e) => setProfile({ ...profile, company_name: e.target.value })}
              />
            </L>
            <L label="Contact name">
              <input
                className="inp"
                value={profile.contact_name}
                onChange={(e) => setProfile({ ...profile, contact_name: e.target.value })}
              />
            </L>
            <L label="Email">
              <input className="inp" value={user?.email ?? ""} disabled />
            </L>
            <L label="Company address (used on all documents)">
              <textarea
                rows={3}
                className="inp resize-y"
                value={profile.company_address}
                onChange={(e) => setProfile({ ...profile, company_address: e.target.value })}
                placeholder="209, 2nd Floor, Garg Tower, H-1, District Center Netaji Subhash Place, PITAMPURA, New Delhi-110034"
              />
            </L>
            <button
              onClick={save}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md disabled:opacity-60"
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </button>
          </div>
        </Card>

        {bankReady && !canEditBank && (
          <Card title="Company bank details">
            <p>Account number: {bank.bank_ac_no || "Not configured"}</p>
          </Card>
        )}
        {bankReady && canEditBank && (
        <Card title="Company bank details">
          <div className="space-y-3">
            <p className="-mt-1 text-xs text-muted-foreground">
              Only the last four digits are shown. Approved invoices use the saved account number.
            </p>
            <p className="text-sm">Account number: {bank.bank_ac_no || "Not configured"}</p>
            {(isAdmin || isSuperAdmin) && <BankReveal key={`${user?.id}-${bank.bank_ac_no}`} />}
            <L label="A/c holder's name">
              <input
                className="inp"
                value={bank.bank_holder}
                onChange={(e) => setBank({ ...bank, bank_holder: e.target.value })}
              />
            </L>
            <L label="Bank name">
              <input
                className="inp"
                value={bank.bank_name}
                onChange={(e) => setBank({ ...bank, bank_name: e.target.value })}
              />
            </L>
            <div className="grid gap-3 md:grid-cols-2">
              <L label="Replace account number">
                <input type="password" inputMode="numeric" autoComplete="new-password" className="inp"
                  placeholder={bank.bank_ac_no || "New account number"} value={accountReplacement}
                  onChange={(e) => setAccountReplacement(e.target.value)} />
              </L>
              <L label="IFSC code">
                <input
                  className="inp"
                  value={bank.bank_ifsc}
                  onChange={(e) => setBank({ ...bank, bank_ifsc: e.target.value })}
                />
              </L>
            </div>
            <L label="Branch">
              <input
                className="inp"
                value={bank.bank_branch}
                onChange={(e) => setBank({ ...bank, bank_branch: e.target.value })}
              />
            </L>
            <button
              onClick={save}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md disabled:opacity-60"
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </button>
          </div>
        </Card>
        )}

        <Card title="Access level">
          <div className="flex items-start gap-3">
            <Shield className="mt-1 h-5 w-5 text-primary" />
            <div className="flex-1">
              <div className="font-medium">{isAdmin ? "Factor admin" : "Client"}</div>
              <p className="mt-1 text-sm text-muted-foreground">
                {isAdmin
                  ? "You can view every client's invoices, manage customers, approve advances, and issue alerts."
                  : "You can submit invoices for your company and monitor their status."}
              </p>
            </div>
          </div>
        </Card>
      </div>
      <style>{`.inp{width:100%;background:var(--color-input);border:1px solid var(--color-border);color:var(--color-foreground);border-radius:6px;padding:.55rem .75rem;font-size:.875rem}.inp:focus{outline:none;border-color:var(--color-primary);box-shadow:0 0 0 3px color-mix(in oklab,var(--color-primary) 25%,transparent)}.inp:disabled{opacity:.6}`}</style>
    </div>
  );
}

function L({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs uppercase tracking-widest text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

/** Sensitive output is short lived and never placed in a query cache or the form being saved. */
function BankReveal() {
  const [prompt, setPrompt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const generation = useRef(0);
  const hide = () => {
    generation.current++;
    setRevealed(null);
    setPrompt(false);
    setBusy(false);
  };
  useEffect(() => {
    const onBlur = () => hide();
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onBlur);
    return () => {
      generation.current++;
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onBlur);
    };
  }, []);
  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(hide, 30_000);
    return () => window.clearTimeout(timer);
  }, [revealed]);
  if (revealed) return (
    <div className="space-y-1 break-words rounded border p-3 text-sm print:hidden">
      <div className="whitespace-pre-line">{revealed}</div>
      <button type="button" className="text-primary" onClick={hide}>Hide now · auto-hides in 30 seconds</button>
    </div>
  );
  if (!prompt) return <button type="button" className="text-sm text-primary" onClick={() => setPrompt(true)}>Reveal bank details</button>;
  return (
    <form className="flex flex-wrap items-center gap-2 text-sm" onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const password = String(new FormData(form).get("password") || "");
      form.reset();
      const request = ++generation.current;
      setBusy(true);
      try {
        const result = await api.invoiceTemplates.revealBank(password);
        if (generation.current !== request) return;
        setRevealed(result.bank_ac_no || result.bank_details || "No account configured");
        setPrompt(false);
      } catch {
        if (generation.current === request) toast.error("Could not reveal account. Check your password and access.");
      } finally {
        if (generation.current === request) setBusy(false);
      }
    }}>
      <input className="inp" required name="password" type="password" autoComplete="current-password"
        aria-label="Administrator password" placeholder="Confirm your password" />
      <button className="text-primary" disabled={busy}>Verify and reveal</button>
      <button type="button" onClick={hide}>Cancel</button>
    </form>
  );
}

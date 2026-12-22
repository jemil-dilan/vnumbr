"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Button, Select, Spinner, Textarea } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";

type BillingProfile = {
  name: string;
  billingEmail: string | null;
  billingName: string | null;
  billingAddress: string | null;
  billingCity: string | null;
  billingPostalCode: string | null;
  billingVatId: string | null;
  billingPhone: string | null;
  countryCode: string | null;
};

const COUNTRIES: Array<{ code: string; label: string; postalHint: string }> = [
  { code: "FR", label: "France", postalHint: "5 chiffres (ex. 75011)" },
  { code: "BE", label: "Belgique", postalHint: "4 chiffres (ex. 1000)" },
  { code: "DE", label: "Allemagne", postalHint: "5 chiffres (ex. 10115)" },
  { code: "NL", label: "Pays-Bas", postalHint: "4 chiffres + 2 lettres (ex. 1234 AB)" },
  { code: "LU", label: "Luxembourg", postalHint: "4 chiffres" },
  { code: "ES", label: "Espagne", postalHint: "5 chiffres" },
  { code: "IT", label: "Italie", postalHint: "5 chiffres" },
  { code: "PT", label: "Portugal", postalHint: "0000-000" },
  { code: "GB", label: "Royaume-Uni", postalHint: "ex. SW1A 1AA" },
  { code: "CH", label: "Suisse", postalHint: "4 chiffres" },
  { code: "AT", label: "Autriche", postalHint: "4 chiffres" },
  { code: "US", label: "États-Unis", postalHint: "5 chiffres ou 00000-0000" },
  { code: "CA", label: "Canada", postalHint: "A1A 1A1" },
  { code: "CM", label: "Cameroun", postalHint: "facultatif" },
  { code: "CI", label: "Côte d’Ivoire", postalHint: "facultatif" },
  { code: "SN", label: "Sénégal", postalHint: "facultatif" },
  { code: "CD", label: "République démocratique du Congo", postalHint: "facultatif" },
  { code: "CG", label: "Congo", postalHint: "facultatif" },
  { code: "GA", label: "Gabon", postalHint: "facultatif" },
  { code: "ML", label: "Mali", postalHint: "facultatif" },
  { code: "BF", label: "Burkina Faso", postalHint: "facultatif" },
  { code: "BJ", label: "Bénin", postalHint: "facultatif" },
  { code: "TG", label: "Togo", postalHint: "facultatif" },
];

type FormState = {
  billingName: string;
  billingAddress: string;
  billingCity: string;
  billingPostalCode: string;
  billingVatId: string;
  billingPhone: string;
  countryCode: string;
};

function toForm(profile: BillingProfile): FormState {
  return {
    billingName: profile.billingName ?? profile.name ?? "",
    billingAddress: profile.billingAddress ?? "",
    billingCity: profile.billingCity ?? "",
    billingPostalCode: profile.billingPostalCode ?? "",
    billingVatId: profile.billingVatId ?? "",
    billingPhone: profile.billingPhone ?? "",
    countryCode: profile.countryCode ?? "FR",
  };
}

function countryLabel(code: string): string {
  return COUNTRIES.find((country) => country.code === code)?.label ?? code;
}

/** Keep a country saved outside this list selectable instead of a blank dropdown. */
function countryOptions(selected: string): Array<{ code: string; label: string }> {
  if (!selected || COUNTRIES.some((country) => country.code === selected)) return COUNTRIES;
  return [{ code: selected, label: countryLabel(selected) }, ...COUNTRIES];
}

export default function BillingPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<BillingProfile | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setLoadError("");
      try {
        const response = await apiRequest("/account/billing");
        if (response.status === 401) {
          router.replace(loginHref("/account/billing", true));
          return;
        }
        if (!response.ok) {
          setLoadError(await responseMessage(response));
          return;
        }
        const body = await response.json() as BillingProfile;
        if (!cancelled) {
          setProfile(body);
          setForm(toForm(body));
        }
      } catch {
        if (!cancelled) setLoadError("Impossible de joindre le serveur.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [router]);

  function set<K extends keyof FormState>(key: K, value: string) {
    setForm((current) => (current ? { ...current, [key]: value } : current));
    setSaved(false);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setSaveError("");
    setSaved(false);
    try {
      const response = await apiRequest("/account/billing", {
        method: "PUT",
        body: JSON.stringify(form),
      });
      if (response.status === 401) {
        router.replace(loginHref("/account/billing", true));
        return;
      }
      if (!response.ok) {
        setSaveError(await responseMessage(response));
        return;
      }
      const body = await response.json() as BillingProfile;
      setProfile(body);
      setForm(toForm(body));
      setSaved(true);
    } catch {
      setSaveError("Impossible de joindre le serveur.");
    } finally {
      setSaving(false);
    }
  }

  const postalHint = form ? COUNTRIES.find((country) => country.code === form.countryCode)?.postalHint ?? "" : "";
  const postalOptional = form ? ["CM", "CI", "SN", "CD", "CG", "GA", "ML", "BF", "BJ", "TG"].includes(form.countryCode) : false;

  return (
    <CustomerShell active="settings">
      <section className="account-card">
        <p className="eyebrow">Votre espace</p>
        <h1>Profil de facturation</h1>
        <p className="auth-copy">Ces informations apparaissent sur vos factures, figées au moment de leur émission.</p>
      </section>

      {loading ? (
        <p role="status" className="support-loading"><Spinner size="md" label="Chargement du profil" /> Chargement…</p>
      ) : loadError ? (
        <div role="alert">
          <p className="admin-error">{loadError}</p>
          <Button size="sm" variant="secondary" onClick={() => router.refresh()}>Réessayer</Button>
        </div>
      ) : profile && form ? (
        <section className="customer-dashboard" style={{ marginTop: "1rem" }}>
          <form className="customer-dashboard-panel" onSubmit={save} noValidate aria-label="Profil de facturation">
            <div className="billing-grid">
              <label className="support-field">
                <span>Nom de facturation</span>
                <input
                  className="ui-input"
                  type="text"
                  value={form.billingName}
                  onChange={(event) => set("billingName", event.target.value)}
                  autoComplete="billing name"
                  maxLength={120}
                  required
                />
              </label>
              <label className="support-field">
                <span>Pays</span>
                <Select
                  value={form.countryCode}
                  onChange={(event) => set("countryCode", event.target.value)}
                  aria-label="Pays de facturation"
                >
                  {countryOptions(form.countryCode).map((country) => (
                    <option key={country.code} value={country.code}>{country.label}</option>
                  ))}
                </Select>
              </label>
              <label className="support-field billing-address">
                <span>Adresse</span>
                <Textarea
                  value={form.billingAddress}
                  onChange={(event) => set("billingAddress", event.target.value)}
                  rows={3}
                  maxLength={500}
                  autoComplete="billing street-address"
                  placeholder="Numéro, rue, complément"
                  required
                />
              </label>
              <label className="support-field">
                <span>Ville</span>
                <input
                  className="ui-input"
                  type="text"
                  value={form.billingCity}
                  onChange={(event) => set("billingCity", event.target.value)}
                  autoComplete="billing address-level2"
                  maxLength={100}
                  required
                />
              </label>
              <label className="support-field">
                <span>Code postal{postalOptional ? " (facultatif)" : ""}</span>
                <input
                  className="ui-input"
                  type="text"
                  value={form.billingPostalCode}
                  onChange={(event) => set("billingPostalCode", event.target.value)}
                  autoComplete="billing postal-code"
                  maxLength={16}
                  aria-describedby="billing-postal-hint"
                  required={!postalOptional}
                />
                {postalHint ? <span className="billing-hint" id="billing-postal-hint">{postalHint}</span> : null}
              </label>
              <label className="support-field">
                <span>N° de TVA intracommunautaire (facultatif)</span>
                <input
                  className="ui-input"
                  type="text"
                  value={form.billingVatId}
                  onChange={(event) => set("billingVatId", event.target.value.toUpperCase())}
                  placeholder="DE123456789"
                  maxLength={15}
                />
              </label>
              <label className="support-field">
                <span>Téléphone (facultatif)</span>
                <input
                  className="ui-input"
                  type="tel"
                  value={form.billingPhone}
                  onChange={(event) => set("billingPhone", event.target.value)}
                  autoComplete="billing tel"
                  maxLength={20}
                  placeholder="+33 6 12 34 56 78"
                />
              </label>
              <div className="support-field">
                <span>E-mail de facturation</span>
                <p className="billing-static">{profile.billingEmail ?? "—"}</p>
              </div>
            </div>

            {saveError ? <p className="admin-error" role="alert">{saveError}</p> : null}
            {saved ? <p className="form-message" role="status">Profil enregistré. Il sera repris sur vos prochaines factures.</p> : null}

            <div className="support-form-actions">
              <Button type="submit" variant="primary" loading={saving} disabled={saving}>
                Enregistrer
              </Button>
            </div>
          </form>
          <p className="customer-empty" style={{ marginTop: "0.75rem" }}>
            Pays actuel : {countryLabel(form.countryCode)}. Les factures déjà émises conservent les informations du moment de leur émission.
          </p>
        </section>
      ) : null}
    </CustomerShell>
  );
}

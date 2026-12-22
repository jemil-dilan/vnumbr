"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Badge, Button, Input, Select, Skeleton } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { formatMoney } from "@/lib/money";
import { loginHref } from "@/lib/session";

type NumberRental = {
  id: string;
  status: string;
  orderId: string | null;
  orderNumber: string | null;
  price: string;
  currency: string;
  periodStart: string | null;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  graceEndsAt: string | null;
};

type NumberRow = {
  id: string;
  phoneE164: string;
  countryCode: string;
  type: string;
  capabilities: Record<string, unknown>;
  status: string;
  assignedAt: string | null;
  releasedAt: string | null;
  rental: NumberRental | null;
};

const STATUS_OPTIONS = [
  { value: "", label: "Tous les statuts" },
  { value: "ACTIVE", label: "Actif" },
  { value: "PAUSED", label: "En pause" },
  { value: "SUSPENDED", label: "Suspendu" },
  { value: "PENDING_PAYMENT", label: "Paiement requis" },
  { value: "PENDING_DOCUMENTATION", label: "Documents requis" },
  { value: "EXPIRED", label: "Expiré" },
  { value: "CANCELLED", label: "Annulé" },
  { value: "RELEASED", label: "Libéré" },
  { value: "RESERVED", label: "Réservé" },
];

const STATUS_LABELS: Record<string, string> = Object.fromEntries(STATUS_OPTIONS.filter((option) => option.value).map((option) => [option.value, option.label]));
const RENTAL_LABELS: Record<string, string> = {
  ACTIVE: "Location active",
  PAYMENT_DUE: "Renouvellement en attente",
  PROVISIONING: "Activation en cours",
  PENDING_PAYMENT: "Paiement requis",
  PENDING_DOCUMENTATION: "Documents requis",
  RELEASED: "Location terminée",
  SUSPENDED: "Location suspendue",
  CANCELLED: "Location annulée",
};

function statusTone(status: string): "success" | "warning" | "danger" | "neutral" | "brand" {
  if (status === "ACTIVE") return "success";
  if (status === "PENDING_PAYMENT" || status === "PENDING_DOCUMENTATION" || status === "PAUSED" || status === "RESERVED") return "warning";
  if (status === "SUSPENDED" || status === "EXPIRED" || status === "CANCELLED") return "danger";
  if (status === "RELEASED") return "neutral";
  return "neutral";
}

function describeCapabilities(caps: Record<string, unknown>): string {
  const parts: string[] = [];
  if (caps.sms_in === true || caps.smsInbound === true) parts.push("SMS entrants");
  if (caps.voice_in === true || caps.voiceInbound === true) parts.push("Appels entrants");
  return parts.length ? parts.join(" · ") : "Réception limitée";
}

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString("fr-FR") : "—";
}

export default function NumbersPage() {
  const router = useRouter();
  const [items, setItems] = useState<NumberRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [status, setStatus] = useState("");
  const [country, setCountry] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [appliedCountry, setAppliedCountry] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams({ page: String(page), pageSize: "20" });
        if (status) params.set("status", status);
        if (appliedCountry) params.set("country", appliedCountry);
        if (appliedSearch) params.set("q", appliedSearch);
        const response = await apiRequest(`/account/numbers?${params.toString()}`, { signal: controller.signal });
        if (response.status === 401) {
          router.replace(loginHref('/account/numbers', true));
          return;
        }
        if (!response.ok) {
          setError(await responseMessage(response));
          return;
        }
        const body = await response.json() as { items: NumberRow[]; total: number; page: number; pageSize: number };
        setItems(body.items ?? []);
        setTotal(body.total ?? 0);
        setPage(body.page ?? page);
        setPageSize(body.pageSize ?? 20);
      } catch (loadError) {
        if ((loadError as { name?: string }).name !== 'AbortError') setError("Impossible de joindre le serveur.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [appliedCountry, appliedSearch, page, reloadToken, router, status]);

  const hasFilters = Boolean(status || appliedCountry || appliedSearch);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  function resetFilters() {
    setStatus("");
    setCountry("");
    setSearch("");
    setAppliedCountry("");
    setAppliedSearch("");
    setPage(1);
  }

  return (
    <CustomerShell active="numbers">
      <section className="account-card">
        <p className="eyebrow">Espace client</p>
        <h1>Mes numéros</h1>
        <p className="auth-copy">Tous vos numéros loués, leur état et leur prochain renouvellement.</p>
      </section>

      <section className="customer-dashboard" style={{ marginTop: "1rem" }}>
        <form
          className="account-filters account-filters-numbers"
          role="search"
          aria-label="Filtrer les numéros"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setAppliedSearch(search.trim());
            setAppliedCountry(country.trim().toUpperCase());
          }}
        >
          <label className="account-filter-search">
            <span>Rechercher</span>
            <Input
              type="search"
              placeholder="Numéro (ex. 06 39 98)"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              autoComplete="off"
            />
          </label>
          <label className="account-filter-country">
            <span>Pays</span>
            <Input
              type="text"
              placeholder="FR"
              value={country}
              maxLength={2}
              onChange={(event) => setCountry(event.target.value.replace(/[^a-zA-Z]/g, "").toUpperCase())}
              autoComplete="off"
            />
          </label>
          <label>
            <span>Statut</span>
            <Select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
              {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </Select>
          </label>
          <div className="account-filter-actions">
            <Button type="submit" variant="secondary">Filtrer</Button>
            {hasFilters ? <Button type="button" variant="ghost" onClick={resetFilters}>Réinitialiser</Button> : null}
          </div>
        </form>

        <section className="customer-dashboard-panel" style={{ marginTop: "1rem" }} aria-live="polite">
          {loading ? (
            <div className="account-order-skeleton"><Skeleton className="checkout-skeleton-main" /></div>
          ) : error ? (
            <div role="alert">
              <p className="admin-error">{error}</p>
              <Button size="sm" variant="secondary" onClick={() => setReloadToken((token) => token + 1)}>Réessayer</Button>
            </div>
          ) : items.length === 0 ? (
            <div className="account-empty-state">
              <p className="customer-empty">{hasFilters ? "Aucun numéro ne correspond à ces filtres." : "Vous n’avez encore aucun numéro loué."}</p>
              {hasFilters ? (
                <Button size="sm" variant="secondary" onClick={resetFilters}>Voir tous mes numéros</Button>
              ) : (
                <div className="account-empty-actions">
                  <Link className="ui-button ui-button-primary ui-button-sm" href="/rent">Louer un numéro</Link>
                  <Link className="ui-button ui-button-secondary ui-button-sm" href="/numbers">Recevoir un code</Link>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="account-list-heading">
                <h3>{total} numéro{total > 1 ? "s" : ""}</h3>
                <span>Page {page} sur {pageCount}</span>
              </div>
              <ul className="account-number-list">
                {items.map((number) => (
                  <li key={number.id} className="account-number-row">
                    <div className="account-number-main">
                      <div className="account-number-head">
                        <Link className="account-number-value" href={`/account/numbers/${encodeURIComponent(number.id)}`}>{number.phoneE164}</Link>
                        <Badge tone={statusTone(number.status)}>{STATUS_LABELS[number.status] ?? number.status}</Badge>
                      </div>
                      <p className="account-number-meta">
                        {number.countryCode} · {describeCapabilities(number.capabilities)}
                      </p>
                      {number.rental ? (
                        <p className="account-number-meta">
                          {RENTAL_LABELS[number.rental.status] ?? number.rental.status} · {formatMoney(number.rental.price, number.rental.currency)} / mois
                          {number.rental.periodEnd ? ` · échéance ${formatDate(number.rental.periodEnd)}` : ""}
                          {number.rental.cancelAtPeriodEnd ? " · résiliation programmée" : ""}
                        </p>
                      ) : (
                        <p className="account-number-meta">Aucune location associée.</p>
                      )}
                    </div>
                    <div className="account-number-side">
                      <Link className="ui-button ui-button-secondary ui-button-sm" href={`/account/numbers/${encodeURIComponent(number.id)}`}>Gérer</Link>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        {!loading && !error && total > pageSize ? (
          <nav className="account-pagination" aria-label="Pagination des numéros">
            <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Précédent</Button>
            <span className="account-pagination-info">Page {page} sur {pageCount}</span>
            <Button size="sm" variant="secondary" disabled={page >= pageCount} onClick={() => setPage((current) => current + 1)}>Suivant</Button>
          </nav>
        ) : null}
      </section>
    </CustomerShell>
  );
}

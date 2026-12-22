"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Badge, Button, Input, Select, Skeleton } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { formatMoney } from "@/lib/money";
import { loginHref } from "@/lib/session";

type OrderRental = { status: string; phoneE164: string; periodEnd: string | null; cancelAtPeriodEnd: boolean };
type OrderRow = {
  id: string;
  orderNumber: string;
  kind: string;
  status: string;
  total: string;
  currency: string;
  createdAt: string;
  rental: OrderRental | null;
};

const KIND_OPTIONS = [
  { value: "", label: "Tous les produits" },
  { value: "INSTANT", label: "Instantané" },
  { value: "RENTAL", label: "Location" },
];

const STATUS_OPTIONS = [
  { value: "", label: "Tous les statuts" },
  { value: "AWAITING_PAYMENT", label: "En attente de paiement" },
  { value: "PAID", label: "Payée" },
  { value: "PROVISIONING", label: "En activation" },
  { value: "FULFILLED", label: "Terminée" },
  { value: "FAILED", label: "Échouée" },
  { value: "CANCELLED", label: "Annulée" },
  { value: "EXPIRED", label: "Expirée" },
  { value: "REFUNDED", label: "Remboursée" },
];

const KIND_LABELS: Record<string, string> = { INSTANT: "Instantané", RENTAL: "Location" };
const STATUS_LABELS: Record<string, string> = Object.fromEntries(STATUS_OPTIONS.filter((option) => option.value).map((option) => [option.value, option.label]));
const RENTAL_LABELS: Record<string, string> = {
  ACTIVE: "Numéro actif",
  PAYMENT_DUE: "Paiement en attente",
  PROVISIONING: "Activation en cours",
  PENDING_PAYMENT: "Paiement requis",
  PENDING_DOCUMENTATION: "Documents requis",
  RELEASED: "Numéro libéré",
  SUSPENDED: "Numéro suspendu",
};

function statusTone(status: string): "success" | "warning" | "danger" | "neutral" | "brand" {
  if (status === "PAID" || status === "FULFILLED") return "success";
  if (status === "AWAITING_PAYMENT" || status === "PROVISIONING") return "warning";
  if (status === "FAILED" || status === "CANCELLED" || status === "EXPIRED") return "danger";
  if (status === "REFUNDED") return "brand";
  return "neutral";
}

export default function OrdersPage() {
  const router = useRouter();
  const [items, setItems] = useState<OrderRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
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
        if (kind) params.set("kind", kind);
        if (status) params.set("status", status);
        if (appliedSearch) params.set("q", appliedSearch);
        const response = await apiRequest(`/orders?${params.toString()}`, { signal: controller.signal });
        if (response.status === 401) {
          router.replace(loginHref('/account/orders', true));
          return;
        }
        if (!response.ok) {
          setError(await responseMessage(response));
          return;
        }
        const body = await response.json() as { items: OrderRow[]; total: number; page: number; pageSize: number };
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
  }, [appliedSearch, kind, page, reloadToken, router, status]);

  const hasFilters = Boolean(kind || status || appliedSearch);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  function resetFilters() {
    setKind("");
    setStatus("");
    setSearch("");
    setAppliedSearch("");
    setPage(1);
  }

  return (
    <CustomerShell active="orders">
      <section className="account-card">
        <p className="eyebrow">Espace client</p>
        <h1>Mes commandes</h1>
        <p className="auth-copy">Retrouvez chaque commande, son statut réel et le numéro associé.</p>
      </section>

      <section className="customer-dashboard" style={{ marginTop: "1rem" }}>
        <form
          className="account-filters"
          role="search"
          aria-label="Filtrer les commandes"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setAppliedSearch(search.trim());
          }}
        >
          <label className="account-filter-search">
            <span>Rechercher</span>
            <Input
              type="search"
              placeholder="Numéro de commande"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              autoComplete="off"
            />
          </label>
          <label>
            <span>Produit</span>
            <Select value={kind} onChange={(event) => { setKind(event.target.value); setPage(1); }}>
              {KIND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </Select>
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
              <p className="customer-empty">{hasFilters ? "Aucune commande ne correspond à ces filtres." : "Aucune commande pour le moment."}</p>
              {hasFilters ? (
                <Button size="sm" variant="secondary" onClick={resetFilters}>Voir toutes mes commandes</Button>
              ) : (
                <div className="account-empty-actions">
                  <Link className="ui-button ui-button-primary ui-button-sm" href="/numbers">Recevoir un code</Link>
                  <Link className="ui-button ui-button-secondary ui-button-sm" href="/rent">Louer un numéro</Link>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="account-list-heading">
                <h3>{total} commande{total > 1 ? "s" : ""}</h3>
                <span>Page {page} sur {pageCount}</span>
              </div>
              <ul className="account-order-list">
                {items.map((order) => (
                  <li key={order.id} className="account-order-row">
                    <Link className="account-order-main" href={`/account/orders/${encodeURIComponent(order.id)}`}>
                      <span className="account-order-kind">{KIND_LABELS[order.kind] ?? order.kind}</span>
                      <strong className="account-order-number">{order.orderNumber}</strong>
                      <span className="account-order-meta">
                        {new Date(order.createdAt).toLocaleDateString("fr-FR")} · {formatMoney(order.total, order.currency)}
                      </span>
                      {order.rental ? (
                        <span className="account-order-rental">
                          <span className="account-number">{order.rental.phoneE164}</span>
                          <span>{RENTAL_LABELS[order.rental.status] ?? order.rental.status}{order.rental.cancelAtPeriodEnd ? " · résiliation programmée" : ""}</span>
                        </span>
                      ) : null}
                    </Link>
                    <div className="account-order-side">
                      <Badge tone={statusTone(order.status)}>{STATUS_LABELS[order.status] ?? order.status}</Badge>
                      <Link className="account-order-open" href={`/account/orders/${encodeURIComponent(order.id)}`}>Ouvrir</Link>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        {!loading && !error && total > pageSize ? (
          <nav className="account-pagination" aria-label="Pagination des commandes">
            <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Précédent</Button>
            <span className="account-pagination-info">Page {page} sur {pageCount}</span>
            <Button size="sm" variant="secondary" disabled={page >= pageCount} onClick={() => setPage((current) => current + 1)}>Suivant</Button>
          </nav>
        ) : null}
      </section>
    </CustomerShell>
  );
}

'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { formatMoney } from '@/lib/money';
import { loginHref } from '@/lib/session';
import { Button, Spinner } from '@/components/ui';
import { CustomerShell } from '@/components/shells/customer-shell';

interface Profile {
  user: { name: string; email: string; memberships: Array<{ customerId: string; role: string; customer: { name: string; status: string; countryCode: string | null } }> };
  activeCustomerId: string | null;
}

interface SummaryWallet { currency: string; available: string; reserved: string; exists: boolean }
interface SummaryRental {
  id: string;
  orderId: string;
  status: string;
  phoneE164: string;
  countryCode: string;
  price: string;
  currency: string;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  graceEndsAt: string | null;
}
interface SummaryOrder { id: string; orderNumber: string; kind: string; status: string; total: string; currency: string; createdAt: string }
interface SummaryQuickAction { key: string; label: string; href: string; tone: 'primary' | 'secondary' | 'warning' }

interface AccountSummary {
  customer: { id: string; name: string; countryCode: string | null; billingEmail: string | null; preferredCurrency: string | null };
  displayCurrency: string;
  wallets: SummaryWallet[];
  counts: { activeNumbers: number; activeRentals: number; unreadNotifications: number };
  activeRentals: SummaryRental[];
  recentOrders: SummaryOrder[];
  onboarding: { completed: number; total: number; steps: Array<{ key: string; label: string; done: boolean }> };
  quickActions: SummaryQuickAction[];
}

const ORDER_KINDS: Record<string, string> = { RENTAL: 'Location', INSTANT: 'Instantané' };
const ORDER_STATUSES: Record<string, string> = {
  PENDING: 'En attente',
  PAID: 'Payée',
  PROVISIONING: 'En activation',
  FULFILLED: 'Terminée',
  CANCELLED: 'Annulée',
  REFUNDED: 'Remboursée',
  FAILED: 'Échouée',
  EXPIRED: 'Expirée',
};
const RENTAL_STATUSES: Record<string, string> = {
  ACTIVE: 'Active',
  PAYMENT_DUE: 'Paiement en attente',
  PENDING_PAYMENT: 'En attente de paiement',
  PENDING_DOCUMENTATION: 'Vérification requise',
  PROVISIONING: 'En activation',
  CANCELLED: 'Annulée',
  RELEASED: 'Libérée',
  FAILED: 'Échouée',
};

function orderKind(kind: string): string {
  return ORDER_KINDS[kind] ?? kind;
}

function orderStatus(status: string): string {
  return ORDER_STATUSES[status] ?? status;
}

function rentalStatus(status: string): string {
  return RENTAL_STATUSES[status] ?? status;
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('fr-FR');
}

export default function AccountPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [summary, setSummary] = useState<AccountSummary | null>(null);
  const [pageError, setPageError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadingSummary, setLoadingSummary] = useState(false);

  const loadSummary = useCallback(async () => {
    setLoadingSummary(true);
    try {
      const response = await apiRequest('/account/summary');
      if (response.status === 401) {
        router.replace(loginHref('/account', true));
        return null;
      }
      if (!response.ok) throw new Error(await responseMessage(response));
      const result = await response.json() as AccountSummary;
      setSummary(result);
      return result;
    } finally {
      setLoadingSummary(false);
    }
  }, [router]);

  useEffect(() => {
    apiRequest('/auth/me').then(async (response) => {
      if (response.status === 401) return router.replace(loginHref('/account', true));
      if (!response.ok) return setPageError('Impossible de charger le profil.');
      const result = await response.json() as Profile;
      setProfile(result);
      setSelectedCustomerId(result.activeCustomerId ?? result.user.memberships.find((membership) => membership.customer.status === 'ACTIVE')?.customerId ?? '');
      if (result.activeCustomerId) {
        await loadSummary().catch(() => setActionError('Impossible de charger votre tableau de bord.'));
      }
    }).catch(() => setPageError('Impossible de joindre le serveur.'));
  }, [loadSummary, router]);

  async function selectCustomer() {
    if (!selectedCustomerId || selectedCustomerId === profile?.activeCustomerId) return;
    setSaving(true);
    setActionError('');
    setNotice('');
    try {
      const response = await apiRequest('/auth/select-customer', {
        method: 'POST',
        body: JSON.stringify({ customerId: selectedCustomerId }),
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      setSummary(null);
      await loadSummary();
      setProfile((current) => current ? { ...current, activeCustomerId: selectedCustomerId } : current);
      setNotice('Espace client sélectionné.');
    } catch (selectionError) {
      setActionError(selectionError instanceof Error ? selectionError.message : 'Impossible de sélectionner cet espace.');
    } finally {
      setSaving(false);
    }
  }

  if (pageError) {
    return (
      <CustomerShell active="account" className="account-home">
        <section className="account-card" role="alert">
          <p>{pageError}</p>
          <Link href={loginHref('/account')}>Retour à la connexion</Link>
        </section>
      </CustomerShell>
    );
  }
  if (!profile) {
    return (
      <CustomerShell active="account" className="account-home">
        <section className="account-card">
          <p role="status"><Spinner size="sm" label="Chargement de votre espace" /> Chargement de votre espace…</p>
        </section>
      </CustomerShell>
    );
  }

  const active = profile.user.memberships.find((membership) => membership.customerId === profile.activeCustomerId);
  const eligibleMemberships = profile.user.memberships.filter((membership) => membership.customer.status === 'ACTIVE');
  const nextAction = summary?.quickActions[0] ?? null;
  const onboardingPercent = summary && summary.onboarding.total > 0
    ? Math.round((summary.onboarding.completed / summary.onboarding.total) * 100)
    : 0;
  const displayWallet = summary?.wallets[0] ?? null;

  return (
    <CustomerShell active="account" className="account-home">
      <header className="account-home-header">
        <div className="account-home-intro">
          <h1>Bonjour {profile.user.name}</h1>
          <p>
            {profile.user.email}
            {active ? <> · Espace <strong>{active.customer.name}</strong></> : null}
          </p>
        </div>
        {eligibleMemberships.length > 1 ? (
          <form className="account-workspace-form" onSubmit={(event) => { event.preventDefault(); void selectCustomer(); }}>
            <label htmlFor="customer-workspace">Espace client</label>
            <div className="account-workspace-controls">
              <select id="customer-workspace" value={selectedCustomerId} onChange={(event) => setSelectedCustomerId(event.target.value)}>
                {eligibleMemberships.map((membership) => (
                  <option key={membership.customerId} value={membership.customerId}>
                    {membership.customer.name}{membership.customer.countryCode ? ` · ${membership.customer.countryCode}` : ''} ({membership.role})
                  </option>
                ))}
              </select>
              <Button type="submit" loading={saving} disabled={!selectedCustomerId || selectedCustomerId === profile.activeCustomerId}>
                {saving ? 'Enregistrement…' : 'Sélectionner'}
              </Button>
            </div>
            {notice && <p className="form-message" role="status">{notice}</p>}
            {actionError && <p className="admin-error" role="alert">{actionError}</p>}
          </form>
        ) : null}
      </header>

      {!eligibleMemberships.length ? (
        <div className="availability" role="status">Aucun espace client actif n’est associé à ce compte.</div>
      ) : null}

      {profile.activeCustomerId && loadingSummary && !summary && (
        <section className="customer-dashboard-panel" style={{ marginTop: '1rem' }} aria-live="polite">
          <p role="status"><Spinner size="sm" label="Chargement du tableau de bord" /> Chargement de votre tableau de bord…</p>
        </section>
      )}

      {summary && (
        <section className="customer-dashboard" aria-busy={loadingSummary}>
          <section className="account-card account-balance-hero" aria-labelledby="account-balances-title">
            <div className="account-panel-heading">
              <h2 id="account-balances-title">Mon solde</h2>
              <Link className="checkout-text-link" href="/account/wallet">Recharger</Link>
            </div>
            {displayWallet ? (
              <p className="account-balance-focus">
                <span>Solde {displayWallet.currency}</span>
                <strong>{formatMoney(displayWallet.available, displayWallet.currency)}</strong>
                {Number(displayWallet.reserved) > 0 ? <span>{formatMoney(displayWallet.reserved, displayWallet.currency)} réservé</span> : <span>Disponible</span>}
              </p>
            ) : null}
          </section>

          {nextAction ? (
            <div className={`account-next-action account-next-action-${nextAction.tone}`} role="status">
              <div className="account-next-action-copy">
                <p className="eyebrow">Votre prochaine étape</p>
                <strong>{nextAction.label}</strong>
              </div>
              <Link className="account-next-action-link" href={nextAction.href}>Continuer</Link>
            </div>
          ) : null}

          {summary.quickActions.length > 0 && (
            <nav className="account-quick-actions" aria-label="Actions rapides">
              {summary.quickActions.map((action) => (
                <Link key={action.key} className={`account-quick-action account-quick-action-${action.tone}`} href={action.href}>
                  <span>{action.label}</span>
                  <span aria-hidden="true">→</span>
                </Link>
              ))}
            </nav>
          )}

          <section className="customer-metric-strip" aria-label="Activité du compte">
            <div className="customer-metric">
              <span>Numéros actifs</span>
              <strong>{summary.counts.activeNumbers}</strong>
              <Link className="account-metric-link" href="/account/numbers">Voir mes numéros</Link>
            </div>
            <div className="customer-metric">
              <span>Locations actives</span>
              <strong>{summary.counts.activeRentals}</strong>
              <Link className="account-metric-link" href="/rent">Louer un numéro</Link>
            </div>
            <div className="customer-metric">
              <span>Formules activées</span>
              <strong>{summary.onboarding.completed}/{summary.onboarding.total}</strong>
              <span className="customer-metric-note">{onboardingPercent}% du parcours terminé</span>
            </div>
          </section>

          <div className="customer-dashboard-grid">
            <section className="customer-dashboard-panel">
              <h3>Mes locations</h3>
              {summary.activeRentals.length ? (
                <ul className="customer-data-list">
                  {summary.activeRentals.map((rental) => (
                    <li key={rental.id}>
                      <Link href={`/account/orders/${encodeURIComponent(rental.orderId)}`} style={{ color: 'inherit', textDecoration: 'none' }}>
                        <strong>{rental.phoneE164}</strong>
                        <span>
                          {rentalStatus(rental.status)} · {formatMoney(rental.price, rental.currency)} / mois
                          {rental.periodEnd ? ` · échéance ${formatDate(rental.periodEnd)}` : ''}
                          {rental.cancelAtPeriodEnd ? ' · résiliation programmée' : ''}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="customer-empty">Aucune location active. <Link className="checkout-text-link" href="/rent">Louer un numéro</Link></p>}
            </section>

            <section className="customer-dashboard-panel">
              <div className="account-panel-heading">
                <h3>Mes commandes</h3>
                <Link className="checkout-text-link" href="/account/orders">Voir tout</Link>
              </div>
              {summary.recentOrders.length ? (
                <ul className="customer-data-list">
                  {summary.recentOrders.map((order) => (
                    <li key={order.id}>
                      <Link href={`/account/orders/${encodeURIComponent(order.id)}`} style={{ color: 'inherit', textDecoration: 'none' }}>
                        <strong>{order.orderNumber}</strong>
                        <span>{orderKind(order.kind)} · {orderStatus(order.status)} · {formatMoney(order.total, order.currency)} · {formatDate(order.createdAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="customer-empty">Aucune commande. <Link className="checkout-text-link" href="/numbers">Recevoir un code</Link></p>}
            </section>
          </div>

          <section className="customer-dashboard-panel">
            <h3>Parcours de démarrage</h3>
            <div className="account-onboarding-progress" role="progressbar" aria-valuemin={0} aria-valuemax={summary.onboarding.total} aria-valuenow={summary.onboarding.completed} aria-label="Progression du parcours de démarrage">
              <span style={{ width: `${onboardingPercent}%` }} />
            </div>
            <ul className="account-onboarding-list">
              {summary.onboarding.steps.map((step) => (
                <li key={step.key} className={step.done ? 'is-done' : undefined}>
                  <span aria-hidden="true">{step.done ? '✓' : '○'}</span>
                  <span>{step.label}</span>
                </li>
              ))}
            </ul>
          </section>
        </section>
      )}
    </CustomerShell>
  );
}

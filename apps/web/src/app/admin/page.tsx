'use client';

import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { AdminShell } from '@/components/shells/admin-shell';
import { Button, Spinner } from '@/components/ui';

type AdminProfile = { user: { name: string; email: string }; globalRoles: string[] };
type Dashboard = {
  counts: { customers: number; activeCustomers: number; users: number; activeNumbers: number; availableNumbers: number; activeRentals: number };
  ordersByStatus: Record<string, number>;
  failedProvisioning: number;
  openTickets: number;
  successfulPaymentsByCurrency: Array<{ currency: string; total: string }>;
};
type Customer = {
  id: string; name: string; status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED'; billingEmail: string | null; countryCode: string | null;
  createdAt: string; memberships: Array<{ user: { id: string; name: string; email: string; status: string; globalRoles: Array<{ role: { name: string } }> }; role: { name: string } }>;
  _count: { assignments: number; rentals: number; payments: number; supportTickets: number };
};
type MarketRule = {
  countryCode: string; countryName: string; callingCode: string;
  rule: null | {
    enabled: boolean; commercialApprovalReference: string | null; commercialApprovedAt: string | null; regulatoryApprovedAt: string | null;
    providerCapabilitiesVerifiedAt: string | null; requiredDocuments: unknown; smsRules: unknown; voiceRules: unknown; rentalRules: unknown;
  };
};
type MarketDraft = {
  enabled: boolean; commercialApprovalReference: string; commercialApprovedAt: string; regulatoryApprovedAt: string;
  providerCapabilitiesVerifiedAt: string; monthlyMarkup: string; minimumMonths: string; noticeDays: string;
  automaticRenewal: boolean; requiredDocuments: string; smsRules: string; voiceRules: string;
};

export default function AdminPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [markets, setMarkets] = useState<MarketRule[]>([]);
  const [selectedCountry, setSelectedCountry] = useState('FR');
  const [marketFilter, setMarketFilter] = useState('');
  const [marketDraft, setMarketDraft] = useState<MarketDraft>(emptyMarketDraft());
  const [marketBusy, setMarketBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [loading, setLoading] = useState(true);
  const [restricted, setRestricted] = useState(false);

  const loadCustomers = useCallback(async () => {
    const params = new URLSearchParams({ page: String(page), pageSize: '25' });
    if (query) params.set('search', query);
    const response = await apiRequest(`/admin/customers?${params}`);
    if (!response.ok) throw new Error(await responseMessage(response));
    const result = await response.json() as { items: Customer[]; total: number };
    setCustomers(result.items);
    setTotal(result.total);
  }, [page, query]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        // Identify first: a customer must never trigger the admin endpoints,
        // and never sees the panel navigation.
        const profileResponse = await apiRequest('/auth/me');
        if (profileResponse.status === 401) {
          router.replace(loginHref('/admin', true));
          return;
        }
        if (!profileResponse.ok) throw new Error(await responseMessage(profileResponse));
        const nextProfile = await profileResponse.json() as AdminProfile;
        if (!nextProfile.globalRoles.some((role) => ['SUPER_ADMIN', 'ADMIN', 'SUPPORT'].includes(role))) {
          if (active) { setRestricted(true); setLoading(false); }
          return;
        }
        const [dashboardResponse, marketsResponse] = await Promise.all([
          apiRequest('/admin/dashboard'),
          apiRequest('/admin/countries'),
        ]);
        if (dashboardResponse.status === 401 || marketsResponse.status === 401) {
          router.replace(loginHref('/admin', true));
          return;
        }
        if (!dashboardResponse.ok) throw new Error(await responseMessage(dashboardResponse));
        if (!marketsResponse.ok) throw new Error(await responseMessage(marketsResponse));
        const nextDashboard = await dashboardResponse.json() as Dashboard;
        const nextMarkets = await marketsResponse.json() as MarketRule[];
        if (active) {
          setProfile(nextProfile);
          setDashboard(nextDashboard);
          setMarkets(nextMarkets);
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Chargement impossible.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [router]);

  useEffect(() => {
    if (!profile) return;
    loadCustomers().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Recherche impossible.'));
  }, [profile, loadCustomers]);

  async function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQuery(search.trim());
  }

  async function changeStatus(customer: Customer) {
    const nextStatus = customer.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    setBusyId(customer.id);
    setError('');
    try {
      const response = await apiRequest(`/admin/customers/${customer.id}/status`, {
        method: 'PATCH', body: JSON.stringify({ status: nextStatus }),
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      const updated = await response.json() as { status: Customer['status'] };
      setCustomers((current) => current.map((item) => item.id === customer.id ? { ...item, status: updated.status } : item));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'La modification a échoué.');
    } finally { setBusyId(''); }
  }

  async function changeUserStatus(customerId: string, userId: string, currentStatus: string) {
    const nextStatus = currentStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    setBusyId(userId);
    setError('');
    try {
      const response = await apiRequest(`/admin/users/${userId}/status`, { method: 'PATCH', body: JSON.stringify({ status: nextStatus }) });
      if (!response.ok) throw new Error(await responseMessage(response));
      const updated = await response.json() as { status: string };
      setCustomers((current) => current.map((item) => item.id === customerId ? {
        ...item,
        memberships: item.memberships.map((membership) => membership.user.id === userId
          ? { ...membership, user: { ...membership.user, status: updated.status } }
          : membership),
      } : item));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'La modification du compte a échoué.');
    } finally { setBusyId(''); }
  }

  const canManage = profile?.globalRoles.some((role) => ['SUPER_ADMIN', 'ADMIN'].includes(role)) ?? false;
  const canApproveMarkets = profile?.globalRoles.includes('SUPER_ADMIN') ?? false;
  const selectedMarket = markets.find((market) => market.countryCode === selectedCountry);
  const marketQuery = marketFilter.trim().toLowerCase();
  const visibleMarkets = marketQuery
    ? markets.filter((market) =>
      market.countryName.toLowerCase().includes(marketQuery)
      || market.countryCode.toLowerCase().includes(marketQuery))
    : markets.filter((market) => market.rule !== null || market.countryCode === selectedCountry);

  // Must stay above the early returns below: when it sat after them it only ran
  // on the loaded render, so the loading render and the loaded render had
  // different hook counts and React aborted with "Rendered more hooks than
  // during the previous render".
  useEffect(() => {
    if (!selectedMarket) return;
    const rule = selectedMarket.rule;
    const rental = jsonRecord(rule?.rentalRules);
    const docs = Array.isArray(rule?.requiredDocuments) ? rule.requiredDocuments.map((entry) => {
      const item = jsonRecord(entry);
      return `${String(item.type ?? '')} | ${String(item.description ?? item.type ?? '')}`;
    }).join('\n') : '';
    setMarketDraft({
      enabled: rule?.enabled ?? false,
      commercialApprovalReference: rule?.commercialApprovalReference ?? '',
      commercialApprovedAt: dateInputValue(rule?.commercialApprovedAt),
      regulatoryApprovedAt: dateInputValue(rule?.regulatoryApprovedAt),
      providerCapabilitiesVerifiedAt: dateInputValue(rule?.providerCapabilitiesVerifiedAt),
      monthlyMarkup: String(rental.monthlyMarkup ?? ''),
      minimumMonths: String(rental.minimumMonths ?? 1),
      noticeDays: rental.noticeDays === null || rental.noticeDays === undefined ? '' : String(rental.noticeDays),
      automaticRenewal: rental.automaticRenewal === true,
      requiredDocuments: docs,
      smsRules: JSON.stringify(rule?.smsRules ?? {}, null, 2),
      voiceRules: JSON.stringify(rule?.voiceRules ?? {}, null, 2),
    });
  }, [selectedMarket]);

  if (restricted) return (
    <main className="auth-shell">
      <section className="auth-card" role="alert">
        <p className="eyebrow">Accès restreint</p>
        <h1>Panneau administrateur</h1>
        <p className="auth-copy">
          Votre compte ne possède pas de rôle administrateur. Cette page est réservée à l’équipe
          VNumber. Aucune donnée de gestion n’est accessible depuis ce compte.
        </p>
        <Link className="auth-button auth-button-link" href="/account">Retour à mon espace</Link>
      </section>
    </main>
  );
  if (loading) return <AdminShell profile={profile} active="overview" eyebrow="Espace de contrôle" title="Vue générale"><p className="admin-loading" role="status"><Spinner size="sm" label="Chargement du panneau" /> Chargement du panneau…</p></AdminShell>;
  if (error && !profile) return <AdminShell profile={profile} active="overview" eyebrow="Espace de contrôle" title="Vue générale"><section className="admin-empty" role="alert"><h2>Accès au panneau indisponible</h2><p>{error}</p><Link href="/account">Retour à mon espace</Link></section></AdminShell>;

  async function saveMarket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedMarket) return;
    setMarketBusy(true);
    setError('');
    try {
      const documents = marketDraft.requiredDocuments.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const [type, ...description] = line.split('|');
        return { type: type.trim(), description: description.join('|').trim() || type.trim() };
      });
      const response = await apiRequest(`/admin/countries/${selectedCountry}`, {
        method: 'PATCH',
        body: JSON.stringify({
          enabled: marketDraft.enabled,
          commercialApprovalReference: marketDraft.commercialApprovalReference || null,
          commercialApprovedAt: marketDraft.commercialApprovedAt || null,
          regulatoryApprovedAt: marketDraft.regulatoryApprovedAt || null,
          providerCapabilitiesVerifiedAt: marketDraft.providerCapabilitiesVerifiedAt || null,
          monthlyMarkup: marketDraft.monthlyMarkup || null,
          minimumMonths: Number(marketDraft.minimumMonths || 1),
          noticeDays: marketDraft.noticeDays === '' ? null : Number(marketDraft.noticeDays),
          automaticRenewal: marketDraft.automaticRenewal,
          requiredDocuments: documents,
          smsRules: JSON.parse(marketDraft.smsRules || '{}') as unknown,
          voiceRules: JSON.parse(marketDraft.voiceRules || '{}') as unknown,
        }),
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      const marketsResponse = await apiRequest('/admin/countries');
      if (!marketsResponse.ok) throw new Error(await responseMessage(marketsResponse));
      setMarkets(await marketsResponse.json() as MarketRule[]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'La configuration du pays a échoué.');
    } finally { setMarketBusy(false); }
  }

  return (
    <AdminShell
      profile={profile}
      active="overview"
      eyebrow="Espace de contrôle"
      title="Vue générale"
      actions={<span className="admin-status-pill">Session MFA active</span>}
    >
        {error && <p className="admin-error" role="alert">{error}</p>}

        <section id="overview" className="admin-metric-grid" aria-label="Indicateurs de gestion">
          <Metric label="Clients" value={dashboard?.counts.customers} detail={`${dashboard?.counts.activeCustomers ?? 0} actifs`} />
          <Metric label="Comptes utilisateurs" value={dashboard?.counts.users} detail="Comptes enregistrés" />
          <Metric label="Numéros actifs" value={dashboard?.counts.activeNumbers} detail={`${dashboard?.counts.availableNumbers ?? 0} disponibles en inventaire`} />
          <Metric label="Locations actives" value={dashboard?.counts.activeRentals} detail="Périodes en cours" />
          <article className="admin-metric"><span>Commandes</span>{dashboard ? <strong>{Object.values(dashboard.ordersByStatus ?? {}).reduce((sum, count) => sum + count, 0)}</strong> : <strong>—</strong>}<small>{orderStatusSummary(dashboard?.ordersByStatus)}</small></article>
          <article className="admin-metric"><span>Provisionnements en échec</span><strong>{dashboard?.failedProvisioning ?? '—'}</strong><small>Locations à relancer manuellement</small></article>
          <article className="admin-metric"><span>Tickets ouverts</span><strong>{dashboard?.openTickets ?? '—'}</strong><small>Assistance client à traiter</small></article>
          <article className="admin-metric"><span>Encaissements confirmés</span>{dashboard?.successfulPaymentsByCurrency.length ? dashboard.successfulPaymentsByCurrency.map((item) => <strong key={item.currency}>{item.total} {item.currency}</strong>) : <strong>—</strong>}<small>Sommes confirmées côté serveur</small></article>
        </section>

        <section id="markets" className="admin-panel admin-market-panel">
          <div className="admin-panel-heading"><div><p className="eyebrow">Tous les pays ISO · catalogue fournisseurs complet</p><h2>Marchés et règles pays</h2></div><span>Activation réservée au Super Admin</span></div>
          <label className="visually-hidden" htmlFor="market-search">Rechercher un pays</label>
          <input id="market-search" className="admin-filter-select" style={{ marginTop: '1rem', maxWidth: '24rem' }} value={marketFilter} onChange={(event) => setMarketFilter(event.target.value)} placeholder={`Rechercher un pays (${markets.length} disponibles, ex: Cameroun, US)`} />
          <div className="admin-market-status-grid" style={{ maxHeight: '22rem', overflowY: 'auto' }}>{visibleMarkets.map((market) => <button type="button" className={`admin-market-chip ${selectedCountry === market.countryCode ? 'selected' : ''}`} key={market.countryCode} onClick={() => setSelectedCountry(market.countryCode)}><strong>{market.countryName}</strong><span>{market.countryCode}{market.callingCode ? ` · ${market.callingCode}` : ''}</span><small>{market.rule?.enabled ? 'Activé' : market.rule ? 'Brouillon' : 'Indisponible'}</small></button>)}</div>
          {visibleMarkets.length === 0 && <p className="auth-copy">Aucun pays ne correspond à cette recherche.</p>}
          {selectedMarket && <form className="admin-market-form" onSubmit={saveMarket}>
            <div className="admin-market-gate"><strong>{selectedMarket.rule?.enabled ? 'Marché activé' : 'Marché non publié'}</strong><span>La disponibilité fournisseur est vérifiée avant toute mise en vente.</span></div>
            <label>Référence de l’accord commercial de sous-attribution<input disabled={!canApproveMarkets} value={marketDraft.commercialApprovalReference} onChange={(event) => setMarketDraft((current) => ({ ...current, commercialApprovalReference: event.target.value }))} placeholder="Référence du contrat validé" /></label>
            <div className="admin-market-date-grid"><label>Validation commerciale<input disabled={!canApproveMarkets} type="date" value={marketDraft.commercialApprovedAt} onChange={(event) => setMarketDraft((current) => ({ ...current, commercialApprovedAt: event.target.value }))} /></label><label>Validation réglementaire<input disabled={!canApproveMarkets} type="date" value={marketDraft.regulatoryApprovedAt} onChange={(event) => setMarketDraft((current) => ({ ...current, regulatoryApprovedAt: event.target.value }))} /></label><label>Capacités fournisseur vérifiées<input disabled={!canApproveMarkets} type="date" value={marketDraft.providerCapabilitiesVerifiedAt} onChange={(event) => setMarketDraft((current) => ({ ...current, providerCapabilitiesVerifiedAt: event.target.value }))} /></label></div>
            <div className="admin-market-date-grid"><label>Majoration mensuelle (EUR)<input disabled={!canApproveMarkets} inputMode="decimal" type="number" min="0" step="0.01" value={marketDraft.monthlyMarkup} onChange={(event) => setMarketDraft((current) => ({ ...current, monthlyMarkup: event.target.value }))} /></label><label>Durée minimale (mois)<input disabled={!canApproveMarkets} type="number" min="1" max="24" value={marketDraft.minimumMonths} onChange={(event) => setMarketDraft((current) => ({ ...current, minimumMonths: event.target.value }))} /></label><label>Préavis de résiliation (jours)<input disabled={!canApproveMarkets} type="number" min="0" max="90" value={marketDraft.noticeDays} onChange={(event) => setMarketDraft((current) => ({ ...current, noticeDays: event.target.value }))} /></label></div>
            <label>Documents requis (une ligne par document : TYPE | description)<textarea disabled={!canApproveMarkets} rows={3} value={marketDraft.requiredDocuments} onChange={(event) => setMarketDraft((current) => ({ ...current, requiredDocuments: event.target.value }))} placeholder="IDENTITY | Pièce d’identité" /></label>
            <div className="admin-market-date-grid"><label>Restrictions SMS (JSON)<textarea disabled={!canApproveMarkets} rows={5} value={marketDraft.smsRules} onChange={(event) => setMarketDraft((current) => ({ ...current, smsRules: event.target.value }))} /></label><label>Restrictions voix (JSON)<textarea disabled={!canApproveMarkets} rows={5} value={marketDraft.voiceRules} onChange={(event) => setMarketDraft((current) => ({ ...current, voiceRules: event.target.value }))} /></label></div>
            <label className="admin-market-toggle"><input disabled={!canApproveMarkets} type="checkbox" checked={marketDraft.automaticRenewal} onChange={(event) => setMarketDraft((current) => ({ ...current, automaticRenewal: event.target.checked }))} /> Renouvellement automatique</label>
            <label className="admin-market-toggle"><input disabled={!canApproveMarkets} type="checkbox" checked={marketDraft.enabled} onChange={(event) => setMarketDraft((current) => ({ ...current, enabled: event.target.checked }))} /> Publier ce marché après validations</label>
            {canApproveMarkets && <button className="auth-button" type="submit" disabled={marketBusy}>{marketBusy ? 'Enregistrement…' : 'Enregistrer les règles pays'}</button>}
          </form>}
        </section>

        <section id="customers" className="admin-panel">
          <div className="admin-panel-heading"><div><p className="eyebrow">Comptes et locations</p><h2>Clients</h2></div><span>{total} résultat{total > 1 ? 's' : ''}</span></div>
          <form className="admin-search" onSubmit={submitSearch}><label className="visually-hidden" htmlFor="customer-search">Rechercher un client</label><input id="customer-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nom, e-mail ou espace client" /><Button type="submit" size="sm">Rechercher</Button></form>
          <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Client</th><th>Statut</th><th>Numéros</th><th>Locations</th><th>Paiements</th><th>Assistance</th><th>Action</th></tr></thead><tbody>
            {customers.map((customer) => <tr key={customer.id}><td><strong>{customer.name}</strong><small>{customer.billingEmail ?? 'E-mail non renseigné'}</small>{customer.memberships.slice(0, 3).map(({ user, role }) => <small key={user.id} className="admin-member">{user.name} · {role.name} · {user.status}{user.globalRoles.length > 0 && <span> · {user.globalRoles.map(({ role: globalRole }) => globalRole.name).join(', ')}</span>}{canManage && user.status !== 'PENDING_VERIFICATION' && <button className="admin-inline-action" disabled={busyId === user.id || (user.globalRoles.some(({ role: globalRole }) => globalRole.name === 'SUPER_ADMIN') && !profile?.globalRoles.includes('SUPER_ADMIN'))} onClick={() => changeUserStatus(customer.id, user.id, user.status)}>{busyId === user.id ? '…' : user.status === 'ACTIVE' ? 'Suspendre le compte' : 'Réactiver le compte'}</button>}</small>)}</td><td><span className={`admin-state ${customer.status.toLowerCase()}`}>{customer.status}</span></td><td>{customer._count.assignments}</td><td>{customer._count.rentals}</td><td>{customer._count.payments}</td><td>{customer._count.supportTickets}</td><td>{canManage && customer.status !== 'CLOSED' ? <button className="admin-action" disabled={busyId === customer.id} onClick={() => changeStatus(customer)}>{busyId === customer.id ? 'Mise à jour…' : customer.status === 'ACTIVE' ? 'Suspendre' : 'Réactiver'}</button> : <span className="admin-read-only">Lecture</span>}</td></tr>)}
            {!customers.length && <tr><td className="admin-empty-cell" colSpan={7}>Aucun client correspondant.</td></tr>}
          </tbody></table></div>
          <div className="admin-pagination"><span>Page {page} · {total} clients</span><div><Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>Précédent</Button><Button variant="secondary" size="sm" disabled={page * 25 >= total} onClick={() => setPage((current) => current + 1)}>Suivant</Button></div></div>
        </section>

        <section id="readiness" className="admin-readiness"><div><p className="eyebrow">Disponibilité</p><h2>Services connectés</h2><p>Les indicateurs ci-dessus proviennent de la base de données. Les intégrations télécom et paiement restent désactivées tant que les fournisseurs, leurs droits contractuels et leurs essais réels ne sont pas validés.</p></div><span className="admin-status-pill pending">Intégrations à valider</span></section>
    </AdminShell>
  );
}

function Metric({ label, value, detail }: { label: string; value?: number; detail: string }) {
  return <article className="admin-metric"><span>{label}</span><strong>{value ?? '—'}</strong><small>{detail}</small></article>;
}

function orderStatusSummary(counts?: Record<string, number>): string {
  if (!counts) return 'Répartition par statut';
  const entries = Object.entries(counts).filter(([, count]) => count > 0);
  if (!entries.length) return 'Aucune commande';
  return entries.map(([status, count]) => `${count} ${status.toLowerCase()}`).join(' · ');
}

function emptyMarketDraft(): MarketDraft {
  return {
    enabled: false, commercialApprovalReference: '', commercialApprovedAt: '', regulatoryApprovedAt: '',
    providerCapabilitiesVerifiedAt: '', monthlyMarkup: '', minimumMonths: '1', noticeDays: '',
    automaticRenewal: false, requiredDocuments: '', smsRules: '{}', voiceRules: '{}',
  };
}

function dateInputValue(value?: string | null): string {
  return value ? value.slice(0, 10) : '';
}

function jsonRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

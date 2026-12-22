'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { AdminShell } from '@/components/shells/admin-shell';
import { Badge, Spinner, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap } from '@/components/ui';

type AdminProfile = { user: { name: string }; globalRoles: string[] };

interface Payment {
  id: string;
  customerId: string;
  provider: string;
  providerReference: string | null;
  idempotencyKey: string;
  status: string;
  amount: string;
  currency: string;
  method: string;
  purpose: string;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
  customer: { id: string; name: string; billingEmail: string | null };
}

interface PaymentList {
  items: Payment[];
  page: number;
  pageSize: number;
  total: number;
}

interface DetailDrawer {
  payment: Payment;
}

const STATUS_TONE: Record<string, 'success' | 'danger' | 'warning' | 'neutral'> = {
  SUCCEEDED: 'success',
  FAILED: 'danger',
  REFUNDED: 'warning',
  PARTIALLY_REFUNDED: 'warning',
  PENDING: 'neutral',
  PROCESSING: 'neutral',
};

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

export default function AdminPaymentsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [data, setData] = useState<PaymentList | null>(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [filterStatus, setFilterStatus] = useState('');
  const [filterCurrency, setFilterCurrency] = useState('');
  const [filterProvider, setFilterProvider] = useState('');
  const [drawer, setDrawer] = useState<DetailDrawer | null>(null);

  // Load profile
  useEffect(() => {
    apiRequest('/auth/me').then(async (res) => {
      if (res.status === 401) return router.replace(loginHref('/admin/payments', true));
      if (!res.ok) return;
      const body = await res.json() as AdminProfile;
      if (!body.globalRoles.some((r) => ['SUPER_ADMIN', 'ADMIN', 'SUPPORT'].includes(r))) {
        return router.replace('/account');
      }
      setProfile(body);
    }).catch(() => setError('Impossible de charger le profil.'));
  }, [router]);

  // Load payments
  const load = useCallback(async () => {
    const qs = new URLSearchParams({ page: String(page), pageSize: '25' });
    if (filterStatus) qs.set('status', filterStatus);
    if (filterCurrency) qs.set('currency', filterCurrency);
    if (filterProvider) qs.set('provider', filterProvider);
    try {
      const res = await apiRequest(`/admin/payments?${qs.toString()}`);
      if (res.status === 401) return router.replace(loginHref('/admin/payments', true));
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setData(await res.json() as PaymentList);
    } catch {
      setError('Impossible de charger les paiements.');
    }
  }, [page, filterStatus, filterCurrency, filterProvider, router]);

  useEffect(() => { void load(); }, [load]);

  return (
    <AdminShell profile={profile} active="payments" eyebrow="Finance" title="Paiements">
      {error && <p className="admin-error" role="alert">{error}</p>}

      {/* Filters */}
      <div className="admin-filters">
        <select className="admin-filter-select" value={filterStatus} onChange={(e) => { setFilterStatus(e.target.value); setPage(1); }} aria-label="Filtrer par statut">
          <option value="">Tous les statuts</option>
          {['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'].map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select className="admin-filter-select" value={filterCurrency} onChange={(e) => { setFilterCurrency(e.target.value); setPage(1); }} aria-label="Filtrer par devise">
          <option value="">Toutes les devises</option>
          {['EUR', 'XAF', 'USD'].map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select className="admin-filter-select" value={filterProvider} onChange={(e) => { setFilterProvider(e.target.value); setPage(1); }} aria-label="Filtrer par prestataire">
          <option value="">Tous les prestataires</option>
          {['cinetpay', 'stripe', 'mock-payment'].map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </div>

      {data === null ? (
        <p role="status" className="admin-loading"><Spinner size="sm" label="Chargement" /> Chargement…</p>
      ) : (
        <>
          <p className="admin-count">{data.total} paiement{data.total !== 1 ? 's' : ''}</p>
          <TableWrap>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Date</TableHeaderCell>
                  <TableHeaderCell>Client</TableHeaderCell>
                  <TableHeaderCell>Montant</TableHeaderCell>
                  <TableHeaderCell>Prestataire</TableHeaderCell>
                  <TableHeaderCell>Statut</TableHeaderCell>
                  <TableHeaderCell>Référence</TableHeaderCell>
                  <TableHeaderCell>Actions</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {data.items.length === 0 ? (
                  <TableRow><TableCell colSpan={7} style={{ textAlign: 'center', color: '#64758a' }}>Aucun paiement.</TableCell></TableRow>
                ) : data.items.map((payment) => (
                  <TableRow key={payment.id}>
                    <TableCell>{formatDate(payment.createdAt)}</TableCell>
                    <TableCell>
                      <span>{payment.customer.name}</span>
                      {payment.customer.billingEmail && <small className="admin-table-sub">{payment.customer.billingEmail}</small>}
                    </TableCell>
                    <TableCell style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                      {payment.amount} {payment.currency}
                    </TableCell>
                    <TableCell>{payment.provider}</TableCell>
                    <TableCell>
                      <Badge tone={STATUS_TONE[payment.status] ?? 'neutral'}>{payment.status}</Badge>
                      {payment.failureCode && <small className="admin-table-sub">{payment.failureCode}</small>}
                    </TableCell>
                    <TableCell style={{ maxWidth: '8rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {payment.providerReference ?? '—'}
                    </TableCell>
                    <TableCell>
                      <button type="button" className="admin-link-btn" onClick={() => setDrawer({ payment })}>
                        Détail
                      </button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableWrap>

          {/* Pagination */}
          {data.total > 25 && (
            <div className="admin-pagination">
              <button type="button" className="secondary-button admin-page-btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>← Précédent</button>
              <span>Page {page} / {Math.ceil(data.total / 25)}</span>
              <button type="button" className="secondary-button admin-page-btn" disabled={page >= Math.ceil(data.total / 25)} onClick={() => setPage((p) => p + 1)}>Suivant →</button>
            </div>
          )}
        </>
      )}

      {/* Detail drawer */}
      {drawer && (
        <div className="admin-drawer-overlay" role="dialog" aria-modal="true" aria-label="Détail du paiement" onClick={(e) => { if (e.target === e.currentTarget) setDrawer(null); }}>
          <div className="admin-drawer">
            <div className="admin-drawer-header">
              <h2>Paiement</h2>
              <button type="button" className="admin-drawer-close" onClick={() => setDrawer(null)} aria-label="Fermer">✕</button>
            </div>
            <dl className="admin-detail-list">
              <div><dt>ID</dt><dd style={{ fontFamily: 'monospace', fontSize: '.8rem', wordBreak: 'break-all' }}>{drawer.payment.id}</dd></div>
              <div><dt>Statut</dt><dd><Badge tone={STATUS_TONE[drawer.payment.status] ?? 'neutral'}>{drawer.payment.status}</Badge></dd></div>
              <div><dt>Montant</dt><dd>{drawer.payment.amount} {drawer.payment.currency}</dd></div>
              <div><dt>Prestataire</dt><dd>{drawer.payment.provider}</dd></div>
              <div><dt>Méthode</dt><dd>{drawer.payment.method}</dd></div>
              <div><dt>Objet</dt><dd>{drawer.payment.purpose}</dd></div>
              <div><dt>Client</dt><dd>{drawer.payment.customer.name}</dd></div>
              <div><dt>Référence prestataire</dt><dd style={{ wordBreak: 'break-all' }}>{drawer.payment.providerReference ?? '—'}</dd></div>
              <div><dt>Idempotency key</dt><dd style={{ wordBreak: 'break-all', fontSize: '.8rem' }}>{drawer.payment.idempotencyKey}</dd></div>
              {drawer.payment.failureCode && <div><dt>Code d'échec</dt><dd>{drawer.payment.failureCode}</dd></div>}
              <div><dt>Créé le</dt><dd>{formatDate(drawer.payment.createdAt)}</dd></div>
              <div><dt>Mis à jour</dt><dd>{formatDate(drawer.payment.updatedAt)}</dd></div>
            </dl>
          </div>
        </div>
      )}
    </AdminShell>
  );
}

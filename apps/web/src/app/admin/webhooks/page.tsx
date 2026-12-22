'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { AdminShell } from '@/components/shells/admin-shell';
import { Badge, Spinner, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap } from '@/components/ui';

type AdminProfile = { user: { name: string }; globalRoles: string[] };

interface Webhook {
  id: string;
  provider: string;
  eventId: string;
  signatureValid: boolean;
  status: string;
  attempts: number;
  nextRetryAt: string | null;
  receivedAt: string;
  processedAt: string | null;
  error: string | null;
}

interface WebhookList {
  items: Webhook[];
  page: number;
  pageSize: number;
  total: number;
}

const STATUS_TONE: Record<string, 'success' | 'danger' | 'warning' | 'neutral'> = {
  PROCESSED: 'success',
  FAILED: 'danger',
  PROCESSING: 'warning',
  RECEIVED: 'neutral',
};

function formatDate(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

export default function AdminWebhooksPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [data, setData] = useState<WebhookList | null>(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [filterStatus, setFilterStatus] = useState('');
  const [filterProvider, setFilterProvider] = useState('');
  const [drawer, setDrawer] = useState<{ webhook: Webhook } | null>(null);
  const [requeuing, setRequeuing] = useState('');
  const [requeueMsg, setRequeueMsg] = useState('');

  useEffect(() => {
    apiRequest('/auth/me').then(async (res) => {
      if (res.status === 401) return router.replace(loginHref('/admin/webhooks', true));
      if (!res.ok) return;
      const body = await res.json() as AdminProfile;
      if (!body.globalRoles.some((r) => ['SUPER_ADMIN', 'ADMIN', 'SUPPORT'].includes(r))) {
        return router.replace('/account');
      }
      setProfile(body);
    }).catch(() => setError('Impossible de charger le profil.'));
  }, [router]);

  const load = useCallback(async () => {
    const qs = new URLSearchParams({ page: String(page), pageSize: '25' });
    if (filterStatus) qs.set('status', filterStatus);
    if (filterProvider) qs.set('provider', filterProvider);
    try {
      const res = await apiRequest(`/admin/webhooks?${qs.toString()}`);
      if (res.status === 401) return router.replace(loginHref('/admin/webhooks', true));
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setData(await res.json() as WebhookList);
    } catch {
      setError('Impossible de charger les webhooks.');
    }
  }, [page, filterStatus, filterProvider, router]);

  useEffect(() => { void load(); }, [load]);

  async function requeue(webhookId: string) {
    setRequeuing(webhookId);
    setRequeueMsg('');
    try {
      const res = await apiRequest(`/admin/webhooks/${webhookId}/requeue`, { method: 'POST' });
      if (!res.ok) { setRequeueMsg(await responseMessage(res)); return; }
      setRequeueMsg('Webhook remis en file.');
      void load();
      if (drawer?.webhook.id === webhookId) setDrawer(null);
    } catch {
      setRequeueMsg('Impossible de remettre en file.');
    } finally {
      setRequeuing('');
    }
  }

  return (
    <AdminShell profile={profile} active="webhooks" eyebrow="Finance" title="Webhooks de paiement">
      {error && <p className="admin-error" role="alert">{error}</p>}
      {requeueMsg && <p className="form-message" role="status">{requeueMsg}</p>}

      {/* Filters */}
      <div className="admin-filters">
        <select className="admin-filter-select" value={filterStatus} onChange={(e) => { setFilterStatus(e.target.value); setPage(1); }} aria-label="Filtrer par statut">
          <option value="">Tous les statuts</option>
          {['RECEIVED', 'PROCESSING', 'PROCESSED', 'FAILED'].map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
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
          <p className="admin-count">{data.total} webhook{data.total !== 1 ? 's' : ''}</p>
          <TableWrap>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Reçu le</TableHeaderCell>
                  <TableHeaderCell>Prestataire</TableHeaderCell>
                  <TableHeaderCell>Statut</TableHeaderCell>
                  <TableHeaderCell>Signature</TableHeaderCell>
                  <TableHeaderCell>Tentatives</TableHeaderCell>
                  <TableHeaderCell>Prochaine tentative</TableHeaderCell>
                  <TableHeaderCell>Actions</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {data.items.length === 0 ? (
                  <TableRow><TableCell colSpan={7} style={{ textAlign: 'center', color: '#64758a' }}>Aucun webhook.</TableCell></TableRow>
                ) : data.items.map((hook) => (
                  <TableRow key={hook.id}>
                    <TableCell>{formatDate(hook.receivedAt)}</TableCell>
                    <TableCell>{hook.provider}</TableCell>
                    <TableCell><Badge tone={STATUS_TONE[hook.status] ?? 'neutral'}>{hook.status}</Badge></TableCell>
                    <TableCell>
                      <Badge tone={hook.signatureValid ? 'success' : 'danger'}>
                        {hook.signatureValid ? 'Valide' : 'Invalide'}
                      </Badge>
                    </TableCell>
                    <TableCell>{hook.attempts}</TableCell>
                    <TableCell>{formatDate(hook.nextRetryAt)}</TableCell>
                    <TableCell>
                      <div style={{ display: 'flex', gap: '.4rem' }}>
                        <button type="button" className="admin-link-btn" onClick={() => setDrawer({ webhook: hook })}>Détail</button>
                        {hook.status === 'FAILED' && (
                          <button
                            type="button"
                            className="admin-link-btn"
                            onClick={() => { void requeue(hook.id); }}
                            disabled={requeuing === hook.id}
                          >
                            {requeuing === hook.id ? '…' : 'Rejouer'}
                          </button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableWrap>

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
        <div className="admin-drawer-overlay" role="dialog" aria-modal="true" aria-label="Détail du webhook" onClick={(e) => { if (e.target === e.currentTarget) setDrawer(null); }}>
          <div className="admin-drawer">
            <div className="admin-drawer-header">
              <h2>Webhook</h2>
              <button type="button" className="admin-drawer-close" onClick={() => setDrawer(null)} aria-label="Fermer">✕</button>
            </div>
            <dl className="admin-detail-list">
              <div><dt>ID</dt><dd style={{ fontFamily: 'monospace', fontSize: '.8rem', wordBreak: 'break-all' }}>{drawer.webhook.id}</dd></div>
              <div><dt>Prestataire</dt><dd>{drawer.webhook.provider}</dd></div>
              <div><dt>Event ID</dt><dd style={{ wordBreak: 'break-all', fontSize: '.85rem' }}>{drawer.webhook.eventId}</dd></div>
              <div><dt>Statut</dt><dd><Badge tone={STATUS_TONE[drawer.webhook.status] ?? 'neutral'}>{drawer.webhook.status}</Badge></dd></div>
              <div><dt>Signature</dt><dd><Badge tone={drawer.webhook.signatureValid ? 'success' : 'danger'}>{drawer.webhook.signatureValid ? 'Valide' : 'Invalide'}</Badge></dd></div>
              <div><dt>Tentatives</dt><dd>{drawer.webhook.attempts}</dd></div>
              <div><dt>Reçu le</dt><dd>{formatDate(drawer.webhook.receivedAt)}</dd></div>
              <div><dt>Traité le</dt><dd>{formatDate(drawer.webhook.processedAt)}</dd></div>
              <div><dt>Prochaine tentative</dt><dd>{formatDate(drawer.webhook.nextRetryAt)}</dd></div>
              {drawer.webhook.error && <div><dt>Erreur</dt><dd style={{ color: '#b91c1c', fontSize: '.85rem', wordBreak: 'break-word' }}>{drawer.webhook.error}</dd></div>}
            </dl>
            {drawer.webhook.status === 'FAILED' && (
              <div style={{ marginTop: '1rem' }}>
                <button
                  type="button"
                  className="auth-button"
                  style={{ width: '100%' }}
                  onClick={() => { void requeue(drawer.webhook.id); }}
                  disabled={requeuing === drawer.webhook.id}
                >
                  {requeuing === drawer.webhook.id ? 'Remise en file…' : 'Rejouer maintenant'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </AdminShell>
  );
}

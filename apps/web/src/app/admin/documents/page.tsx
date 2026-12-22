"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";
import { AdminShell } from "@/components/shells/admin-shell";
import { Badge, Button, Spinner, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap } from "@/components/ui";

type AdminProfile = { user: { name: string }; globalRoles: string[] };
type DocumentRow = {
  id: string;
  caseId: string | null;
  customerId: string;
  countryCode: string;
  documentType: string;
  status: string;
  mimeType: string | null;
  sizeBytes: number | null;
  rejectionReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
};

const TONE: Record<string, 'success' | 'danger' | 'warning' | 'neutral'> = { APPROVED: 'success', PENDING: 'warning', REJECTED: 'danger', EXPIRED: 'neutral' };
const TYPE_LABEL: Record<string, string> = { IDENTITY: "Pièce d'identité", ADDRESS_PROOF: 'Justificatif de domicile' };
const STATUS_FILTERS = ['PENDING', 'APPROVED', 'REJECTED'] as const;

function fmt(iso: string) { return new Date(iso).toLocaleString('fr-FR'); }
function kb(bytes: number | null) { return bytes ? `${(bytes / 1024).toFixed(0)} Ko` : '—'; }

export default function AdminDocumentsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [items, setItems] = useState<DocumentRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('PENDING');
  const [selected, setSelected] = useState<DocumentRow | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const load = useCallback(async (filter: string) => {
    setLoading(true); setError('');
    try {
      const me = await apiRequest('/auth/me');
      if (me.status === 401) return router.replace(loginHref('/admin/documents', true));
      if (!me.ok) { setError(await responseMessage(me)); return; }
      const p = await me.json() as AdminProfile;
      if (!p.globalRoles?.length) { setError("Accès administrateur requis."); return; }
      setProfile(p);
      const qs = filter ? `?status=${encodeURIComponent(filter)}` : '';
      const res = await apiRequest(`/admin/documents${qs}`);
      if (!res.ok) { setError(await responseMessage(res)); return; }
      const body = await res.json() as DocumentRow[];
      setItems(Array.isArray(body) ? body : []);
    } catch { setError('Impossible de charger les documents.'); }
    finally { setLoading(false); }
  }, [router]);

  useEffect(() => { void load(statusFilter); }, [load, statusFilter]);

  async function action(name: 'approve' | 'reject') {
    if (!selected) return;
    if (name === 'reject' && reason.trim().length < 5) { setError('Un motif de rejet est requis (5 caractères minimum).'); return; }
    setBusy(name); setError(''); setNotice('');
    try {
      const res = await apiRequest(`/admin/documents/${encodeURIComponent(selected.id)}/${name}`, {
        method: 'POST',
        body: JSON.stringify(name === 'reject' ? { reason: reason.trim() } : {}),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof (body as { message?: unknown }).message === 'string' ? (body as { message: string }).message : await responseMessage(res)); return; }
      setNotice(name === 'approve' ? 'Document approuvé.' : 'Document rejeté.');
      setReason('');
      await load(statusFilter);
    } catch { setError("Impossible d'appliquer l'action."); }
    finally { setBusy(''); }
  }

  function downloadUrl(id: string) {
    const base = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000/api/v1';
    return `${base}/admin/documents/${encodeURIComponent(id)}/download`;
  }

  return (
    <AdminShell profile={profile} active="documents" eyebrow="Administration" title="Vérifications KYC">
      {error ? <p className="admin-error" role="alert">{error}</p> : null}
      {notice ? <p className="form-message" role="status">{notice}</p> : null}
      <div className="admin-docs-filters" role="tablist" aria-label="Filtre par statut">
        {['', ...STATUS_FILTERS].map((value) => (
          <button
            key={value || 'all'}
            type="button"
            className={`admin-docs-filter${statusFilter === value ? ' admin-docs-filter--active' : ''}`}
            onClick={() => { setSelected(null); setStatusFilter(value); }}
            aria-pressed={statusFilter === value}
          >
            {value === '' ? 'Tous' : value}
          </button>
        ))}
      </div>
      {loading ? <p role="status"><Spinner size="sm" label="Chargement" /> Chargement…</p> : (
        <div className="admin-grid" style={{ alignItems: 'start' }}>
          <section className="admin-card">
            <h2>File de vérification</h2>
            {items.length === 0 ? <p className="admin-empty">Aucun document.</p> : (
              <TableWrap>
                <Table>
                  <TableHead><TableRow><TableHeaderCell>Type</TableHeaderCell><TableHeaderCell>Pays</TableHeaderCell><TableHeaderCell>Statut</TableHeaderCell><TableHeaderCell>Taille</TableHeaderCell><TableHeaderCell>Envoyé</TableHeaderCell></TableRow></TableHead>
                  <TableBody>
                    {items.map((d) => (
                      <TableRow key={d.id} onClick={() => { setSelected(d); setReason(''); }} style={{ cursor: 'pointer' }}>
                        <TableCell>{TYPE_LABEL[d.documentType] ?? d.documentType}</TableCell>
                        <TableCell>{d.countryCode}</TableCell>
                        <TableCell><Badge tone={TONE[d.status] ?? 'neutral'}>{d.status}</Badge></TableCell>
                        <TableCell>{kb(d.sizeBytes)}</TableCell>
                        <TableCell>{fmt(d.createdAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            )}
          </section>

          <section className="admin-card">
            <h2>Examen</h2>
            {!selected ? <p className="admin-empty">Sélectionnez un document.</p> : (
              <div style={{ display: 'grid', gap: '1rem' }}>
                <div>
                  <strong>{TYPE_LABEL[selected.documentType] ?? selected.documentType}</strong>{' '}
                  <Badge tone={TONE[selected.status] ?? 'neutral'}>{selected.status}</Badge>
                </div>
                <div style={{ fontSize: '0.92rem', opacity: 0.85 }}>
                  Client : {selected.customerId} · Dossier : {selected.caseId ?? '—'} · {selected.countryCode} · {selected.mimeType ?? '—'} · {kb(selected.sizeBytes)}
                </div>
                {selected.rejectionReason ? <p className="admin-empty">Motif de rejet actuel : {selected.rejectionReason}</p> : null}
                <a className="ui-button ui-button-secondary ui-button-sm" href={downloadUrl(selected.id)} target="_blank" rel="noreferrer">Ouvrir le document</a>
                <div>
                  <label style={{ display: 'grid', gap: '0.35rem' }}>
                    <span>Motif de rejet (obligatoire pour rejeter)</span>
                    <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} style={{ width: '100%' }} placeholder="Ex. : document illisible, merci de le rescanner…" />
                  </label>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
                    <Button variant="primary" size="sm" disabled={!!busy || selected.status === 'APPROVED'} onClick={() => void action('approve')}>{busy === 'approve' ? '…' : 'Approuver'}</Button>
                    <Button variant="danger" size="sm" disabled={!!busy || selected.status === 'REJECTED'} onClick={() => void action('reject')}>{busy === 'reject' ? '…' : 'Rejeter'}</Button>
                  </div>
                  <p className="admin-empty" style={{ marginTop: '0.5rem' }}>Chaque décision est auditée avec votre compte. Un rejet notifie le client pour nouvelle tentative.</p>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </AdminShell>
  );
}

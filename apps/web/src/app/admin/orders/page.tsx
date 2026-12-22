"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";
import { AdminShell } from "@/components/shells/admin-shell";
import { Badge, Button, Select, Spinner, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap } from "@/components/ui";

type AdminProfile = { user: { name: string }; globalRoles: string[] };
type OrderRow = { id:string; orderNumber:string; customerId:string; kind:string; status:string; currency:string; total:string; createdAt:string; updatedAt:string };
type OrderDetail = OrderRow & { subtotal:string; tax:string; items:{id:string;description:string;quantity:number;unitAmount:string;totalAmount:string;currency:string}[]; orderEvents:{id:string;fromStatus:string|null;toStatus:string;createdAt:string;detail:Record<string,unknown>}[]; rental?: { status:string; periodEnd:string|null; graceEndsAt:string|null; cancelAtPeriodEnd:boolean; providerOrderId:string|null; failureCode:string|null; pollAttempts:number; renewalAttempts:number; lastRenewalError:string|null } | null };

const TONE: Record<string, 'success'|'danger'|'warning'|'neutral'> = { PAID:'success', FULFILLED:'success', FAILED:'danger', CANCELLED:'danger', EXPIRED:'danger', REFUNDED:'warning', AWAITING_PAYMENT:'warning', FULFILLING:'warning' };

const KIND_OPTIONS = [
  { value: '', label: 'Tous les produits' },
  { value: 'INSTANT', label: 'Instantané' },
  { value: 'RENTAL', label: 'Location' },
];

const STATUS_OPTIONS = [
  { value: '', label: 'Tous les statuts' },
  { value: 'AWAITING_PAYMENT', label: 'En attente de paiement' },
  { value: 'PAID', label: 'Payée' },
  { value: 'PROVISIONING', label: 'En activation' },
  { value: 'FULFILLED', label: 'Terminée' },
  { value: 'FAILED', label: 'Échouée' },
  { value: 'CANCELLED', label: 'Annulée' },
  { value: 'EXPIRED', label: 'Expirée' },
  { value: 'REFUNDED', label: 'Remboursée' },
];

function fmt(iso:string){ return new Date(iso).toLocaleString('fr-FR'); }

export default function AdminOrdersPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [items, setItems] = useState<OrderRow[]>([]);
  const [selected, setSelected] = useState<OrderDetail | null>(null);
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const me = await apiRequest('/auth/me');
      if (me.status === 401) return router.replace(loginHref('/admin/orders', true));
      if (!me.ok) { setError(await responseMessage(me)); return; }
      const p = await me.json() as AdminProfile;
      if (!p.globalRoles?.length) { setError("Accès administrateur requis."); return; }
      setProfile(p);
      const params = new URLSearchParams();
      if (kind) params.set('kind', kind);
      if (status) params.set('status', status);
      const res = await apiRequest(`/admin/orders?${params.toString()}`);
      if (!res.ok) { setError(await responseMessage(res)); return; }
      const body = await res.json() as { items: OrderRow[] };
      setItems(body.items ?? []);
    } catch { setError('Impossible de charger les commandes.'); }
    finally { setLoading(false); }
  }, [kind, router, status]);

  useEffect(() => { void load(); }, [load]);

  async function open(id: string) {
    setError(''); setNotice('');
    const res = await apiRequest(`/admin/orders/${encodeURIComponent(id)}`);
    if (!res.ok) { setError(await responseMessage(res)); return; }
    setSelected(await res.json() as OrderDetail);
  }

  async function action(name: 'force-expire'|'force-cancel'|'force-refund') {
    if (!selected) return;
    if (reason.trim().length < 3) { setError('Une raison est requise (3 caractères minimum).'); return; }
    setBusy(name); setError(''); setNotice('');
    try {
      const res = await apiRequest(`/admin/orders/${encodeURIComponent(selected.id)}/${name}`, { method:'POST', body: JSON.stringify({ reason: reason.trim() }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof (body as any).message === 'string' ? (body as any).message : await responseMessage(res)); return; }
      setSelected(body as OrderDetail);
      setNotice('Action appliquée.');
      setReason('');
      await load();
    } catch { setError("Impossible d'appliquer l'action."); }
    finally { setBusy(''); }
  }

  async function retryProvisioning() {
    if (!selected) return;
    setBusy('retry-provisioning'); setError(''); setNotice('');
    try {
      const res = await apiRequest(`/admin/orders/${encodeURIComponent(selected.id)}/retry-provisioning`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof (body as any).message === 'string' ? (body as any).message : await responseMessage(res)); return; }
      const outcome = typeof (body as any).outcome === 'string' ? (body as any).outcome : 'relancé';
      setNotice(`Provisionnement relancé : ${outcome}.`);
      await open(selected.id);
      await load();
    } catch { setError('Impossible de relancer le provisionnement.'); }
    finally { setBusy(''); }
  }

  async function retryRenewal() {
    if (!selected) return;
    setBusy('retry-renewal'); setError(''); setNotice('');
    try {
      const res = await apiRequest(`/admin/orders/${encodeURIComponent(selected.id)}/retry-renewal`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof (body as any).message === 'string' ? (body as any).message : await responseMessage(res)); return; }
      const outcome = typeof (body as any).outcome === 'string' ? (body as any).outcome : 'relancé';
      setNotice(`Renouvellement relancé : ${outcome}.`);
      await open(selected.id);
      await load();
    } catch { setError('Impossible de relancer le renouvellement.'); }
    finally { setBusy(''); }
  }

  return (
    <AdminShell profile={profile} active="overview" eyebrow="Administration" title="Commandes">
      {error ? <p className="admin-error" role="alert">{error}</p> : null}
      {notice ? <p className="form-message" role="status">{notice}</p> : null}
      {loading ? <p role="status"><Spinner size="sm" label="Chargement" /> Chargement…</p> : (
        <div className="admin-grid" style={{alignItems:'start'}}>
          <section className="admin-card">
            <h2>Liste</h2>
            <div role="search" aria-label="Filtrer les commandes" style={{display:'flex',gap:'0.75rem',flexWrap:'wrap',marginBottom:'0.75rem'}}>
              <label style={{display:'grid',gap:'0.35rem'}}>
                <span>Produit</span>
                <Select value={kind} onChange={(event) => setKind(event.target.value)}>
                  {KIND_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </Select>
              </label>
              <label style={{display:'grid',gap:'0.35rem'}}>
                <span>Statut</span>
                <Select value={status} onChange={(event) => setStatus(event.target.value)}>
                  {STATUS_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </Select>
              </label>
            </div>
            {items.length === 0 ? <p className="admin-empty">Aucune commande.</p> : (
              <TableWrap>
                <Table>
                  <TableHead><TableRow><TableHeaderCell>Commande</TableHeaderCell><TableHeaderCell>Type</TableHeaderCell><TableHeaderCell>Statut</TableHeaderCell><TableHeaderCell>Total</TableHeaderCell><TableHeaderCell>Créée</TableHeaderCell></TableRow></TableHead>
                  <TableBody>
                    {items.map((o) => (
                      <TableRow key={o.id} onClick={() => void open(o.id)} style={{cursor:'pointer'}}>
                        <TableCell>{o.orderNumber}</TableCell>
                        <TableCell>{o.kind}</TableCell>
                        <TableCell><Badge tone={TONE[o.status] ?? 'neutral'}>{o.status}</Badge></TableCell>
                        <TableCell>{o.total} {o.currency}</TableCell>
                        <TableCell>{fmt(o.createdAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            )}
          </section>

          <section className="admin-card">
            <h2>Détail</h2>
            {!selected ? <p className="admin-empty">Sélectionnez une commande.</p> : (
              <div style={{display:'grid',gap:'1rem'}}>
                <div><strong>{selected.orderNumber}</strong> <Badge tone={TONE[selected.status] ?? 'neutral'}>{selected.status}</Badge></div>
                <div style={{fontSize:'0.92rem',opacity:0.85}}>Client: {selected.customerId} · {selected.kind} · {selected.total} {selected.currency}</div>
                <div>
                  <h3 style={{margin:'0 0 0.5rem'}}>Lignes</h3>
                  <ul style={{margin:0,paddingLeft:'1.1rem'}}>
                    {selected.items.map((it) => <li key={it.id}>{it.description} — {it.totalAmount} {it.currency}</li>)}
                  </ul>
                </div>
                <div>
                  <h3 style={{margin:'0 0 0.5rem'}}>Timeline</h3>
                  {selected.orderEvents?.length ? <ul style={{margin:0,paddingLeft:'1.1rem'}}>
                    {selected.orderEvents.map((ev) => <li key={ev.id}>{fmt(ev.createdAt)} — {ev.fromStatus ? ev.fromStatus + ' → ' : ''}{ev.toStatus}</li>)}
                  </ul> : <p className="admin-empty">Aucun événement.</p>}
                </div>
                <div>
                  <h3 style={{margin:'0 0 0.5rem'}}>Action support</h3>
                  <label style={{display:'grid',gap:'0.35rem'}}>
                    <span>Raison (obligatoire)</span>
                    <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} style={{width:'100%'}} placeholder="Pourquoi cette action est nécessaire…" />
                  </label>
                  <div style={{display:'flex',gap:'0.5rem',flexWrap:'wrap',marginTop:'0.75rem'}}>
                    <Button variant="secondary" size="sm" disabled={!!busy || selected.status !== 'AWAITING_PAYMENT'} onClick={() => void action('force-expire')}>{busy==='force-expire'?'…':'Forcer expiration'}</Button>
                    <Button variant="secondary" size="sm" disabled={!!busy || selected.status !== 'AWAITING_PAYMENT'} onClick={() => void action('force-cancel')}>{busy==='force-cancel'?'…':'Forcer annulation'}</Button>
                    <Button variant="danger" size="sm" disabled={!!busy || !(selected.status === 'PAID' || selected.status === 'FAILED')} onClick={() => void action('force-refund')}>{busy==='force-refund'?'…':'Forcer remboursement'}</Button>
                    {selected.kind === 'RENTAL' ? (
                      <Button variant="secondary" size="sm" disabled={!!busy || (selected.status !== 'PAID' && selected.status !== 'PROVISIONING' && selected.status !== 'FAILED')} onClick={() => void retryProvisioning()}>{busy==='retry-provisioning'?'…':'Relancer le provisionnement'}</Button>
                    ) : null}
                    {selected.kind === 'RENTAL' && selected.rental?.status === 'PAYMENT_DUE' ? (
                      <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void retryRenewal()}>{busy==='retry-renewal'?'…':'Relancer le renouvellement'}</Button>
                    ) : null}
                  </div>
                  {selected.kind === 'RENTAL' && selected.rental ? (
                    <p className="admin-empty" style={{marginTop:'0.5rem'}}>
                      Location : {selected.rental.status}
                      {selected.rental.cancelAtPeriodEnd ? ' · résiliation programmée' : ''}
                      {selected.rental.periodEnd ? ` · fin ${new Date(selected.rental.periodEnd).toLocaleDateString('fr-FR')}` : ''}
                      {selected.rental.lastRenewalError ? ` · renouvellement ${selected.rental.lastRenewalError}` : ''}
                      {selected.rental.failureCode ? ` · code ${selected.rental.failureCode}` : ''}
                      {selected.rental.providerOrderId ? ` · commande ${selected.rental.providerOrderId}` : ''}
                      {` · tentatives ${selected.rental.pollAttempts}`}
                    </p>
                  ) : null}
                  <p className="admin-empty" style={{marginTop:'0.5rem'}}>Actions limitées par la machine d’état. Une raison est auditée.</p>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </AdminShell>
  );
}

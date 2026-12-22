"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";
import { AdminShell } from "@/components/shells/admin-shell";
import { Badge, Button, Select, Spinner, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap } from "@/components/ui";

type AdminProfile = { user: { name: string }; globalRoles: string[] };
type BlocklistRow = { id: string; kind: 'COUNTRY' | 'APP'; value: string; reason: string; enabled: boolean; createdAt: string };
type FlagRow = {
  id: string;
  customerId: string;
  reason: string;
  status: 'OPEN' | 'REVIEWED';
  createdAt: string;
  resolvedAt: string | null;
  customer: { id: string; name: string; status: string } | null;
};
type Overview = {
  thresholds: { orderVelocityLimit: number; orderVelocityWindowMinutes: number; dailyInstantCap: number; activeRentalCap: number; manualReviewVolume: number };
  blocklist: BlocklistRow[];
  flags: FlagRow[];
};

const FLAG_TONE: Record<string, 'success' | 'danger'> = { OPEN: 'danger', REVIEWED: 'success' };
const KIND_LABEL: Record<string, string> = { COUNTRY: 'Pays', APP: 'Application' };

function fmt(iso: string) { return new Date(iso).toLocaleString('fr-FR'); }

export default function AdminGuardrailsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [data, setData] = useState<Overview | null>(null);
  const [form, setForm] = useState({ kind: 'COUNTRY', value: '', reason: '' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const me = await apiRequest('/auth/me');
      if (me.status === 401) return router.replace(loginHref('/admin/guardrails', true));
      if (!me.ok) { setError(await responseMessage(me)); return; }
      const p = await me.json() as AdminProfile;
      if (!p.globalRoles?.length) { setError("Accès administrateur requis."); return; }
      setProfile(p);
      const res = await apiRequest('/admin/guardrails');
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setData(await res.json() as Overview);
    } catch { setError('Impossible de charger les garde-fous.'); }
    finally { setLoading(false); }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  async function addEntry(e: React.FormEvent) {
    e.preventDefault();
    if (form.value.trim().length < 2 || form.reason.trim().length < 3) {
      setError('Une valeur (2 caractères minimum) et une raison (3 caractères minimum) sont requises.');
      return;
    }
    setBusy('add'); setError(''); setNotice('');
    try {
      const res = await apiRequest('/admin/guardrails/blocklist', {
        method: 'POST',
        body: JSON.stringify({ kind: form.kind, value: form.value.trim(), reason: form.reason.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof (body as { message?: unknown }).message === 'string' ? (body as { message: string }).message : await responseMessage(res)); return; }
      setNotice('Entrée ajoutée à la liste de blocage.');
      setForm((f) => ({ ...f, value: '', reason: '' }));
      await load();
    } catch { setError("Impossible d'ajouter l'entrée."); }
    finally { setBusy(''); }
  }

  async function removeEntry(id: string) {
    setBusy(`remove-${id}`); setError(''); setNotice('');
    try {
      const res = await apiRequest(`/admin/guardrails/blocklist/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof (body as { message?: unknown }).message === 'string' ? (body as { message: string }).message : await responseMessage(res)); return; }
      setNotice('Entrée supprimée.');
      await load();
    } catch { setError("Impossible de supprimer l'entrée."); }
    finally { setBusy(''); }
  }

  async function resolveFlag(id: string) {
    setBusy(`flag-${id}`); setError(''); setNotice('');
    try {
      const res = await apiRequest(`/admin/guardrails/flags/${encodeURIComponent(id)}/resolve`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof (body as { message?: unknown }).message === 'string' ? (body as { message: string }).message : await responseMessage(res)); return; }
      setNotice('Signalement traité.');
      await load();
    } catch { setError('Impossible de traiter le signalement.'); }
    finally { setBusy(''); }
  }

  const isWrite = profile?.globalRoles.some((r) => ['SUPER_ADMIN', 'ADMIN'].includes(r)) ?? false;

  return (
    <AdminShell profile={profile} active="guardrails" eyebrow="Administration" title="Anti-abus">
      {error ? <p className="admin-error" role="alert">{error}</p> : null}
      {notice ? <p className="form-message" role="status">{notice}</p> : null}
      {loading ? <p role="status"><Spinner size="sm" label="Chargement" /> Chargement…</p> : !data ? null : (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <section className="admin-card">
            <h2>Seuils automatiques</h2>
            <p className="admin-empty">
              Vélocité : {data.thresholds.orderVelocityLimit} commandes / {data.thresholds.orderVelocityWindowMinutes} min par client ·
              {' '}Plafond instantané : {data.thresholds.dailyInstantCap} / jour ·
              {' '}Plafond locations actives : {data.thresholds.activeRentalCap} ·
              {' '}Revue manuelle : {data.thresholds.manualReviewVolume} commandes / 7 jours
            </p>
          </section>

          <section className="admin-card">
            <h2>Liste de blocage</h2>
            {isWrite ? (
              <form onSubmit={(e) => void addEntry(e)} className="admin-inline-form" style={{ flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
                <label style={{ display: 'grid', gap: '0.35rem' }}>
                  <span>Type</span>
                  <Select value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}>
                    <option value="COUNTRY">Pays</option>
                    <option value="APP">Application</option>
                  </Select>
                </label>
                <label style={{ display: 'grid', gap: '0.35rem' }}>
                  <span>{form.kind === 'COUNTRY' ? 'Code pays (ex. KP)' : "Nom de l'application"}</span>
                  <input value={form.value} onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))} maxLength={64} style={{ textTransform: 'uppercase' }} placeholder={form.kind === 'COUNTRY' ? 'KP' : 'Telegram'} />
                </label>
                <label style={{ display: 'grid', gap: '0.35rem', flex: 1, minWidth: '14rem' }}>
                  <span>Raison</span>
                  <input value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} maxLength={200} placeholder="Ex. : interdit par le fournisseur" />
                </label>
                <Button type="submit" size="sm" loading={busy === 'add'}>Bloquer</Button>
              </form>
            ) : null}
            {data.blocklist.length === 0 ? <p className="admin-empty">Aucune entrée. Les commandes ne sont pas filtrées par liste de blocage.</p> : (
              <TableWrap>
                <Table>
                  <TableHead><TableRow><TableHeaderCell>Type</TableHeaderCell><TableHeaderCell>Valeur</TableHeaderCell><TableHeaderCell>Raison</TableHeaderCell><TableHeaderCell>État</TableHeaderCell><TableHeaderCell>Créée</TableHeaderCell><TableHeaderCell aria-label="Actions" /></TableRow></TableHead>
                  <TableBody>
                    {data.blocklist.map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell>{KIND_LABEL[entry.kind] ?? entry.kind}</TableCell>
                        <TableCell>{entry.value}</TableCell>
                        <TableCell>{entry.reason}</TableCell>
                        <TableCell><Badge tone={entry.enabled ? 'danger' : 'neutral'}>{entry.enabled ? 'Actif' : 'Inactif'}</Badge></TableCell>
                        <TableCell>{fmt(entry.createdAt)}</TableCell>
                        <TableCell>
                          {isWrite ? (
                            <Button variant="ghost" size="sm" loading={busy === `remove-${entry.id}`} onClick={() => void removeEntry(entry.id)}>Supprimer</Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            )}
          </section>

          <section className="admin-card">
            <h2>Revues manuelles</h2>
            {data.flags.length === 0 ? <p className="admin-empty">Aucun signalement.</p> : (
              <TableWrap>
                <Table>
                  <TableHead><TableRow><TableHeaderCell>Client</TableHeaderCell><TableHeaderCell>Motif</TableHeaderCell><TableHeaderCell>Statut</TableHeaderCell><TableHeaderCell>Signalé</TableHeaderCell><TableHeaderCell aria-label="Actions" /></TableRow></TableHead>
                  <TableBody>
                    {data.flags.map((flag) => (
                      <TableRow key={flag.id}>
                        <TableCell>{flag.customer?.name ?? flag.customerId}</TableCell>
                        <TableCell>{flag.reason}</TableCell>
                        <TableCell><Badge tone={FLAG_TONE[flag.status] ?? 'neutral'}>{flag.status === 'OPEN' ? 'À traiter' : 'Traité'}</Badge></TableCell>
                        <TableCell>{fmt(flag.createdAt)}</TableCell>
                        <TableCell>
                          {isWrite && flag.status === 'OPEN' ? (
                            <Button variant="secondary" size="sm" loading={busy === `flag-${flag.id}`} onClick={() => void resolveFlag(flag.id)}>Marquer traité</Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            )}
          </section>
        </div>
      )}
    </AdminShell>
  );
}

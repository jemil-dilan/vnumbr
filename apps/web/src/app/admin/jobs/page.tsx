"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";
import { AdminShell } from "@/components/shells/admin-shell";
import { Badge, Button, Spinner } from "@/components/ui";

type AdminProfile = { user: { name: string }; globalRoles: string[] };
type JobRun = { job: string; startedAt: string; finishedAt: string; ok: boolean; summary: Record<string, unknown>; error?: string };
type Status = { now: string; running: string[]; lastRuns: Record<string, JobRun | null> };

export default function AdminJobsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError('');
    const me = await apiRequest('/auth/me');
    if (me.status === 401) return router.replace(loginHref('/admin/jobs', true));
    if (!me.ok) { setError(await responseMessage(me)); return; }
    const p = await me.json() as AdminProfile;
    if (!p.globalRoles?.length) { setError('Accès administrateur requis.'); return; }
    setProfile(p);
    const res = await apiRequest('/admin/jobs/status');
    if (!res.ok) { setError(await responseMessage(res)); return; }
    setStatus(await res.json() as Status);
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  async function runNow() {
    setBusy(true); setError('');
    try {
      const res = await apiRequest('/admin/jobs/run', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof (body as any).message === 'string' ? (body as any).message : await responseMessage(res)); return; }
      const payload = body as { status?: Status };
      if (payload.status) setStatus(payload.status);
      else await load();
    } catch { setError('Impossible de lancer les jobs.'); }
    finally { setBusy(false); }
  }

  const runs = status ? Object.values(status.lastRuns).filter(Boolean) as JobRun[] : [];

  return (
    <AdminShell profile={profile} active="jobs" eyebrow="Administration" title="Jobs & réconciliation">
      <div style={{display:'flex',gap:'0.75rem',marginBottom:'1rem',flexWrap:'wrap'}}>
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void runNow()}>{busy ? 'Exécution…' : 'Lancer maintenant'}</Button>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void load()}>Rafraîchir</Button>
      </div>
      {error ? <p className="admin-error" role="alert">{error}</p> : null}
      {!status ? <p role="status"><Spinner size="sm" label="Chargement" /> Chargement…</p> : (
        <div className="admin-grid" style={{alignItems:'start'}}>
          <section className="admin-card">
            <h2>État</h2>
            <p><strong>Serveur :</strong> {new Date(status.now).toLocaleString('fr-FR')}</p>
            <p><strong>En cours :</strong> {status.running.length ? status.running.join(', ') : 'aucun'}</p>
            <p className="admin-empty">Les jobs expirent les commandes impayées échues, libèrent les réservations wallet/numéro, provisionnent et interrogent les commandes instantanées, suppriment les codes après 72 h, et signalent les incohérences.</p>
          </section>
          <section className="admin-card">
            <h2>Dernières exécutions</h2>
            {runs.length === 0 ? <p className="admin-empty">Aucune exécution enregistrée.</p> : (
              <ul style={{margin:0,paddingLeft:'1.1rem',display:'grid',gap:'0.75rem'}}>
                {runs.map((r) => (
                  <li key={r.job}>
                    <div style={{display:'flex',gap:'0.5rem',alignItems:'center',flexWrap:'wrap'}}>
                      <strong>{r.job}</strong>
                      <Badge tone={r.ok ? 'success' : 'danger'}>{r.ok ? 'OK' : 'Erreur'}</Badge>
                    </div>
                    <div style={{fontSize:'0.9rem',opacity:0.85}}>{new Date(r.startedAt).toLocaleString('fr-FR')} → {new Date(r.finishedAt).toLocaleString('fr-FR')}</div>
                    {r.error ? <div className="admin-error">{r.error}</div> : null}
                    <pre style={{margin:'0.35rem 0 0',whiteSpace:'pre-wrap',fontSize:'0.82rem',opacity:0.9}}>{JSON.stringify(r.summary, null, 2)}</pre>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </AdminShell>
  );
}

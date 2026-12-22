'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { AdminShell } from '@/components/shells/admin-shell';
import { Button, Spinner } from '@/components/ui';

type AdminProfile = { user: { name: string; email: string }; globalRoles: string[] };

type IntegrationStatus = {
  name: string;
  label: string;
  description: string;
  category: 'PAYMENTS' | 'TELEPHONY' | 'EMAIL' | 'STORAGE';
  mode: 'mock' | 'sandbox' | 'live';
  configured: boolean;
  missing: string[];
  required: string[];
  optional: string[];
  requiredForLive: boolean;
  /** Secret variables replaced by a credential stored encrypted in the database. */
  stored: string[];
  /** Secret variables an admin may store from this screen (D-017). */
  secrets: string[];
  storedDetails: Array<{ variable: string; updatedAt: string }>;
};

type IntegrationOverview = {
  environment: 'development' | 'test' | 'production';
  mode: 'mock' | 'sandbox' | 'live';
  salesEnabled: boolean;
  currencies: string[];
  integrations: IntegrationStatus[];
  core: Array<{ name: string; configured: boolean; requiredInProduction: boolean }>;
};

type TestResult = { status: 'ok' | 'missing' | 'configured'; detail: string; missing?: string[] };

const categoryLabels: Record<IntegrationStatus['category'], string> = {
  PAYMENTS: 'Paiement',
  TELEPHONY: 'Téléphonie',
  EMAIL: 'Courriel',
  STORAGE: 'Stockage',
};

const modeLabels: Record<IntegrationOverview['mode'], string> = {
  mock: 'Démonstration',
  sandbox: 'Bac à sable',
  live: 'Production réelle',
};

export default function IntegrationsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [overview, setOverview] = useState<IntegrationOverview | null>(null);
  const [results, setResults] = useState<Record<string, TestResult>>({});
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const [profileResponse, statusResponse] = await Promise.all([
      apiRequest('/auth/me'),
      apiRequest('/admin/integrations/status'),
    ]);
    if (profileResponse.status === 401 || statusResponse.status === 401) {
      router.replace(loginHref('/admin/integrations', true));
      return;
    }
    if (!profileResponse.ok) throw new Error(await responseMessage(profileResponse));
    if (!statusResponse.ok) throw new Error(await responseMessage(statusResponse));
    const nextProfile = await profileResponse.json() as AdminProfile;
    if (!nextProfile.globalRoles.some((role) => ['SUPER_ADMIN', 'ADMIN', 'SUPPORT'].includes(role))) {
      throw new Error('Votre compte ne possède pas de rôle administrateur.');
    }
    setProfile(nextProfile);
    setOverview(await statusResponse.json() as IntegrationOverview);
  }, [router]);

  useEffect(() => {
    let active = true;
    load()
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Chargement impossible.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [load]);

  async function testIntegration(name: string) {
    setBusy(name);
    setError('');
    try {
      const response = await apiRequest(`/admin/integrations/${name}/test`, { method: 'POST' });
      if (!response.ok) throw new Error(await responseMessage(response));
      const result = await response.json() as TestResult;
      setResults((current) => ({ ...current, [name]: result }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Le test a échoué.');
    } finally {
      setBusy('');
    }
  }

  function secretKey(integration: string, variable: string) {
    return `${integration}:${variable}`;
  }

  async function saveSecret(integration: string, variable: string) {
    const key = secretKey(integration, variable);
    const value = (secretDrafts[key] ?? '').trim();
    if (!value) {
      setError('Saisissez une valeur avant d’enregistrer.');
      return;
    }
    setBusy(`secret:${key}`);
    setError('');
    try {
      const response = await apiRequest(`/admin/integrations/${integration}/secrets/${variable}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value }),
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      setSecretDrafts((current) => ({ ...current, [key]: '' }));
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'L’enregistrement du secret a échoué.');
    } finally {
      setBusy('');
    }
  }

  async function removeSecret(integration: string, variable: string) {
    const key = secretKey(integration, variable);
    setBusy(`secret:${key}`);
    setError('');
    try {
      const response = await apiRequest(`/admin/integrations/${integration}/secrets/${variable}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(await responseMessage(response));
      setSecretDrafts((current) => ({ ...current, [key]: '' }));
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'La suppression du secret a échoué.');
    } finally {
      setBusy('');
    }
  }

  if (loading) return <AdminShell profile={profile} active="integrations" eyebrow="Configuration serveur" title="Intégrations"><p className="admin-loading" role="status"><Spinner size="sm" label="Chargement des intégrations" /> Chargement des intégrations…</p></AdminShell>;
  if (error && !overview) {
    return (
      <AdminShell profile={profile} active="integrations" eyebrow="Configuration serveur" title="Intégrations">
        <section className="admin-empty" role="alert">
          <h2>Intégrations indisponibles</h2>
          <p>{error}</p>
          <Link href="/account">Retour à mon espace</Link>
        </section>
      </AdminShell>
    );
  }

  const canManage = profile?.globalRoles.some((role) => ['SUPER_ADMIN', 'ADMIN'].includes(role)) ?? false;
  const missingCount = overview?.integrations.filter((integration) => !integration.configured).length ?? 0;

  return (
    <AdminShell
      profile={profile}
      active="integrations"
      eyebrow="Configuration serveur"
      title="Intégrations"
      actions={
        <span className={`admin-status-pill${overview?.mode === 'live' ? '' : ' pending'}`}>
          {overview ? modeLabels[overview.mode] : 'Mode inconnu'}
        </span>
      }
    >
        {error && <p className="admin-error" role="alert">{error}</p>}

        <section className="admin-metric-grid admin-integration-summary" aria-label="Résumé de configuration">
          <Metric label="Mode d’intégration" value={overview ? modeLabels[overview.mode] : '—'} detail="Défini par INTEGRATION_MODE" />
          <Metric label="Ventes" value={overview?.salesEnabled ? 'Ouvertes' : 'Fermées'} detail="Défini par SALES_ENABLED" />
          <Metric label="Devises" value={overview?.currencies.join(' · ') ?? '—'} detail="Portefeuilles par devise" />
          <Metric label="À compléter" value={String(missingCount)} detail="Intégrations sans toutes leurs variables" />
        </section>

        <section className="admin-panel integration-panel">
          <div className="admin-panel-heading">
            <div><p className="eyebrow">Socle technique</p><h2>Variables obligatoires</h2></div>
            <span>Noms uniquement — aucune valeur affichée</span>
          </div>
          <ul className="integration-core">
            {overview?.core.map((item) => (
              <li key={item.name}>
                <code>{item.name}</code>
                <span className={`integration-badge${item.configured ? ' ok' : ' missing'}`}>
                  {item.configured ? 'Renseignée' : 'Manquante'}
                </span>
                {item.requiredInProduction && <small>Requise en production</small>}
              </li>
            ))}
          </ul>
        </section>

        <section className="admin-panel integration-panel">
          <div className="admin-panel-heading">
            <div><p className="eyebrow">Fournisseurs et services</p><h2>État des intégrations</h2></div>
            <span>{overview?.integrations.length ?? 0} intégrations</span>
          </div>
          <div className="integration-grid">
            {overview?.integrations.map((integration) => {
              const result = results[integration.name];
              return (
                <article className="integration-card" key={integration.name}>
                  <div className="integration-card-top">
                    <span className="integration-category">{categoryLabels[integration.category]}</span>
                    <span className={`integration-badge${integration.configured ? ' ok' : ' missing'}`}>
                      {integration.configured ? 'Configurée' : 'À compléter'}
                    </span>
                  </div>
                  <h3>{integration.label}</h3>
                  <p>{integration.description}</p>
                  <p className="integration-live-note">
                    {integration.requiredForLive ? 'Nécessaire avant une vente en production.' : 'Nécessaire pour encaisser avec ce prestataire.'}
                  </p>
                  <div className="integration-vars">
                    <strong>Variables requises</strong>
                    <ul>
                      {integration.required.map((name) => (
                        <li key={name} className={integration.missing.includes(name) ? 'missing' : undefined}>
                          <code>{name}</code>
                          {integration.missing.includes(name) && <span>manquante</span>}
                        </li>
                      ))}
                    </ul>
                    {integration.optional.length > 0 && (
                      <p className="integration-optional">Optionnelles : {integration.optional.join(', ')}</p>
                    )}
                  </div>
                  {integration.secrets.length > 0 && (
                    <div className="integration-secrets">
                      <strong>Clés gérables ici</strong>
                      <ul>
                        {integration.secrets.map((variable) => {
                          const key = secretKey(integration.name, variable);
                          const isStored = integration.stored.includes(variable);
                          const storedAt = integration.storedDetails.find((entry) => entry.variable === variable)?.updatedAt;
                          return (
                            <li key={variable}>
                              <div className="integration-secret-head">
                                <code>{variable}</code>
                                <span className={`integration-badge${isStored ? ' ok' : integration.missing.includes(variable) ? ' missing' : ''}`}>
                                  {isStored ? `Stockée (chiffrée) · ${formatStoredAt(storedAt)}` : 'Variable d’environnement'}
                                </span>
                              </div>
                              {canManage && (
                                <div className="integration-secret-actions">
                                  <input
                                    className="ui-input"
                                    type="password"
                                    autoComplete="off"
                                    placeholder={isStored ? 'Remplacer la valeur…' : 'Coller la valeur…'}
                                    value={secretDrafts[key] ?? ''}
                                    onChange={(event) => setSecretDrafts((current) => ({ ...current, [key]: event.target.value }))}
                                  />
                                  <Button
                                    type="button"
                                    size="sm"
                                    loading={busy === `secret:${key}`}
                                    onClick={() => saveSecret(integration.name, variable)}
                                  >
                                    Enregistrer
                                  </Button>
                                  {isStored && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="secondary"
                                      loading={busy === `secret:${key}`}
                                      onClick={() => removeSecret(integration.name, variable)}
                                    >
                                      Retirer
                                    </Button>
                                  )}
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                  <div className="integration-card-foot">
                    <span>{integration.required.length - integration.missing.length}/{integration.required.length} variables présentes</span>
                    {canManage ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        loading={busy === integration.name}
                        onClick={() => testIntegration(integration.name)}
                      >
                        {busy === integration.name ? 'Test…' : 'Tester'}
                      </Button>
                    ) : <span className="admin-read-only">Lecture seule</span>}
                  </div>
                  {result && (
                    <p className={`integration-result ${result.status}`} role="status">
                      {result.detail}
                      {result.missing?.length ? ` ${result.missing.join(', ')}` : ''}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        </section>

        <section className="admin-readiness">
          <div>
            <p className="eyebrow">Sécurité</p>
            <h2>Les secrets restent chiffrés côté serveur</h2>
            <p>Les clés saisies ici sont chiffrées (AES-256-GCM) avant d’être enregistrées en base et ne sont jamais réaffichées : seul leur état (stockée, variable d’environnement, manquante) est visible. Une clé stockée remplace la variable d’environnement du même nom et la rotation s’applique immédiatement. Les autres variables restent configurées dans l’environnement du serveur. Un test en mode démonstration ne contacte aucun fournisseur.</p>
          </div>
          <span className="admin-status-pill pending">Aucune valeur exposée</span>
        </section>
    </AdminShell>
  );
}

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <article className="admin-metric"><span>{label}</span><strong className="admin-metric-text">{value}</strong><small>{detail}</small></article>;
}

function formatStoredAt(value: string | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { AdminShell } from '@/components/shells/admin-shell';
import { Badge, Button, Spinner, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap } from '@/components/ui';

type AdminProfile = { user: { name: string }; globalRoles: string[] };

interface PriceRule {
  id: string; product: string; countryCode: string; provider: string; currency: string;
  markupPercent: string; fixedFee: string; minimumMargin: string | null; taxPercent: string;
  rounding: string; enabled: boolean; updatedAt: string;
}
interface FxRate {
  id: string; baseCurrency: string; quoteCurrency: string; rate: string; source: string;
  effectiveAt: string; expiresAt: string | null;
}
interface InstantItem {
  id: string; countryCode: string; countryName: string; appName: string;
  providerPrice: string; currency: string; enabled: boolean; lastSyncedAt: string;
}
interface RentalNumberRow {
  id: string; phoneE164: string; countryCode: string; providerType: string;
  capabilities: { smsInbound: boolean; voiceInbound: boolean; countryName: string | null };
  availability: string; monthlyCost: string | null; setupCost: string | null; currency: string | null;
  registrationRequired: boolean; lastSyncedAt: string;
}
type NewRuleForm = {
  product: 'INSTANT' | 'RENTAL'; provider: 'PVACODES' | 'DIDWW'; countryCode: string; currency: string;
  markupPercent: string; fixedFee: string; taxPercent: string; rounding: string; enabled: boolean;
};

const EMPTY_RULE_FORM: NewRuleForm = {
  product: 'INSTANT', provider: 'PVACODES', countryCode: '', currency: 'EUR',
  markupPercent: '25', fixedFee: '0.10', taxPercent: '20', rounding: 'NONE', enabled: true,
};

type Tab = 'rules' | 'fx' | 'instant' | 'rental';

const TAB_LABELS: Record<Tab, string> = {
  rules: 'Règles tarifaires',
  fx: 'Taux de change',
  instant: 'Catalogue instantané',
  rental: 'Catalogue locatif',
};

export default function AdminCatalogPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [tab, setTab] = useState<Tab>('rules');
  const [rules, setRules] = useState<PriceRule[]>([]);
  const [fxRates, setFxRates] = useState<FxRate[]>([]);
  const [instantItems, setInstantItems] = useState<InstantItem[]>([]);
  const [rentalNumbers, setRentalNumbers] = useState<RentalNumberRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [editRule, setEditRule] = useState<PriceRule | null>(null);
  const [editForm, setEditForm] = useState({ markupPercent: '', fixedFee: '', taxPercent: '', rounding: 'NONE', enabled: true });
  const [saving, setSaving] = useState(false);
  const [newFx, setNewFx] = useState({ baseCurrency: '', quoteCurrency: '', rate: '', source: 'ADMIN' });
  const [addingFx, setAddingFx] = useState(false);
  const [showNewFx, setShowNewFx] = useState(false);
  const [newRule, setNewRule] = useState<NewRuleForm>(EMPTY_RULE_FORM);
  const [addingRule, setAddingRule] = useState(false);
  const [showNewRule, setShowNewRule] = useState(false);

  useEffect(() => {
    apiRequest('/auth/me').then(async (res) => {
      if (res.status === 401) return router.replace(loginHref('/admin/catalog', true));
      if (!res.ok) return;
      const body = await res.json() as AdminProfile;
      if (!body.globalRoles.some((r) => ['SUPER_ADMIN', 'ADMIN', 'SUPPORT'].includes(r))) return router.replace('/account');
      setProfile(body);
    }).catch(() => setError('Impossible de charger le profil.'));
  }, [router]);

  const loadTab = useCallback(async (t: Tab) => {
    setLoading(true); setError('');
    try {
      if (t === 'rules') {
        const res = await apiRequest('/admin/pricing/rules');
        if (!res.ok) { setError(await responseMessage(res)); return; }
        setRules((await res.json() as { items: PriceRule[] }).items);
      } else if (t === 'fx') {
        const res = await apiRequest('/admin/pricing/fx');
        if (!res.ok) { setError(await responseMessage(res)); return; }
        setFxRates((await res.json() as { items: FxRate[] }).items);
      } else if (t === 'instant') {
        const res = await apiRequest('/admin/pricing/instant-items');
        if (!res.ok) { setError(await responseMessage(res)); return; }
        setInstantItems((await res.json() as { items: InstantItem[] }).items);
      } else {
        const res = await apiRequest('/admin/pricing/rental-numbers');
        if (!res.ok) { setError(await responseMessage(res)); return; }
        setRentalNumbers((await res.json() as { items: RentalNumberRow[] }).items);
      }
    } catch { setError('Chargement impossible.'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void loadTab(tab); }, [tab, loadTab]);

  async function toggleRule(rule: PriceRule) {
    setSaving(true); setMsg(''); setError('');
    try {
      const res = await apiRequest(`/admin/pricing/rules/${rule.id}`, {
        method: 'PATCH', body: JSON.stringify({ enabled: !rule.enabled }),
      });
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setMsg(`Règle ${rule.enabled ? 'désactivée' : 'activée'}.`);
      void loadTab('rules');
    } catch { setError('Action impossible.'); }
    finally { setSaving(false); }
  }

  async function saveEditRule() {
    if (!editRule) return;
    setSaving(true); setMsg(''); setError('');
    try {
      const res = await apiRequest(`/admin/pricing/rules/${editRule.id}`, {
        method: 'PATCH', body: JSON.stringify({
          markupPercent: editForm.markupPercent,
          fixedFee: editForm.fixedFee,
          taxPercent: editForm.taxPercent,
          rounding: editForm.rounding,
          enabled: editForm.enabled,
        }),
      });
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setMsg('Règle mise à jour.'); setEditRule(null);
      void loadTab('rules');
    } catch { setError('Mise à jour impossible.'); }
    finally { setSaving(false); }
  }

  async function expireFx(rate: FxRate) {
    setSaving(true); setMsg(''); setError('');
    try {
      const res = await apiRequest(`/admin/pricing/fx/${rate.id}/expire`, { method: 'POST' });
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setMsg('Taux expiré.'); void loadTab('fx');
    } catch { setError('Action impossible.'); }
    finally { setSaving(false); }
  }

  async function submitNewRule(e: React.FormEvent) {
    e.preventDefault(); setAddingRule(true); setMsg(''); setError('');
    try {
      const res = await apiRequest('/admin/pricing/rules', {
        method: 'POST',
        body: JSON.stringify({
          ...newRule,
          countryCode: newRule.countryCode.trim().toUpperCase(),
        }),
      });
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setMsg(`Règle ${newRule.product} / ${newRule.countryCode.trim().toUpperCase()} / ${newRule.currency} créée.`);
      setShowNewRule(false);
      setNewRule(EMPTY_RULE_FORM);
      void loadTab('rules');
    } catch { setError('Création impossible.'); }
    finally { setAddingRule(false); }
  }

  async function submitNewFx(e: React.FormEvent) {
    e.preventDefault(); setAddingFx(true); setMsg(''); setError('');
    try {
      const res = await apiRequest('/admin/pricing/fx', {
        method: 'POST', body: JSON.stringify(newFx),
      });
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setMsg('Taux créé.'); setShowNewFx(false);
      setNewFx({ baseCurrency: '', quoteCurrency: '', rate: '', source: 'ADMIN' });
      void loadTab('fx');
    } catch { setError('Création impossible.'); }
    finally { setAddingFx(false); }
  }

  async function toggleInstantItem(item: InstantItem) {
    setSaving(true); setMsg(''); setError('');
    try {
      const res = await apiRequest(`/admin/catalog/instant/items/${item.id}`, {
        method: 'PATCH', body: JSON.stringify({ enabled: !item.enabled }),
      });
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setMsg(`Article ${item.enabled ? 'désactivé' : 'activé'}.`); void loadTab('instant');
    } catch { setError('Action impossible.'); }
    finally { setSaving(false); }
  }

  async function syncInstant() {
    setSaving(true); setMsg(''); setError('');
    try {
      const res = await apiRequest('/admin/catalog/instant/sync', { method: 'POST' });
      if (!res.ok) { setError(await responseMessage(res)); return; }
      const body = await res.json() as { status: string; created: number; updated: number; disabled: number };
      setMsg(`Sync ${body.status} · créés: ${body.created}, mis à jour: ${body.updated}, désactivés: ${body.disabled}`);
      void loadTab('instant');
    } catch { setError('Synchronisation impossible.'); }
    finally { setSaving(false); }
  }

  async function syncRental() {
    setSaving(true); setMsg(''); setError('');
    try {
      const res = await apiRequest('/admin/catalog/rental/sync', { method: 'POST' });
      if (!res.ok) { setError(await responseMessage(res)); return; }
      const body = await res.json() as { status: string; created: number; updated: number; priceRulesCreated?: number };
      setMsg(`Sync ${body.status} · créés: ${body.created}, mis à jour: ${body.updated}, règles créées: ${body.priceRulesCreated ?? 0}`);
      void loadTab('rental');
    } catch { setError('Synchronisation impossible.'); }
    finally { setSaving(false); }
  }

  const isWrite = profile?.globalRoles.some((r) => ['SUPER_ADMIN', 'ADMIN'].includes(r)) ?? false;

  return (
    <AdminShell profile={profile} active="catalog" eyebrow="Catalogue" title="Catalogue et tarifs">
      {error && <p className="admin-error" role="alert">{error}</p>}
      {msg && <p className="form-message" role="status">{msg}</p>}

      {/* Tabs */}
      <div className="admin-tabs" role="tablist">
        {(Object.keys(TAB_LABELS) as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={`admin-tab${tab === t ? ' admin-tab--active' : ''}`}
            onClick={() => { setMsg(''); setTab(t); }}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>

      {loading ? (
        <p role="status" className="admin-loading"><Spinner size="sm" label="Chargement" /> Chargement…</p>
      ) : (
        <>
          {/* ── Price rules ── */}
          {tab === 'rules' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '.75rem' }}>
                <p className="admin-count" style={{ margin: 0 }}>{rules.length} règle{rules.length !== 1 ? 's' : ''}</p>
                {isWrite && (
                  <button type="button" className="secondary-button admin-page-btn" onClick={() => setShowNewRule((v) => !v)}>
                    {showNewRule ? 'Fermer' : '+ Nouvelle règle'}
                  </button>
                )}
              </div>

              {showNewRule && (
                <form className="admin-inline-form" onSubmit={(e) => { void submitNewRule(e); }} style={{ flexWrap: 'wrap' }}>
                  <select
                    className="admin-filter-select"
                    aria-label="Produit"
                    value={newRule.product}
                    onChange={(e) => {
                      const product = e.target.value as 'INSTANT' | 'RENTAL';
                      setNewRule((f) => ({ ...f, product, provider: product === 'INSTANT' ? 'PVACODES' : 'DIDWW' }));
                    }}
                  >
                    <option value="INSTANT">INSTANT (PVACODES)</option>
                    <option value="RENTAL">RENTAL (DIDWW)</option>
                  </select>
                  <input className="admin-filter-select" aria-label="Code pays ISO-2" placeholder="Pays ISO-2 (ex: US)" maxLength={2} value={newRule.countryCode} onChange={(e) => setNewRule((f) => ({ ...f, countryCode: e.target.value.toUpperCase() }))} required />
                  <select className="admin-filter-select" aria-label="Devise" value={newRule.currency} onChange={(e) => setNewRule((f) => ({ ...f, currency: e.target.value }))}>
                    {['EUR', 'USD', 'XAF'].map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <input className="admin-filter-select" aria-label="Majoration (%)" placeholder="Majoration %" type="number" step="0.0001" min="0" max="500" value={newRule.markupPercent} onChange={(e) => setNewRule((f) => ({ ...f, markupPercent: e.target.value }))} required />
                  <input className="admin-filter-select" aria-label="Frais fixes" placeholder="Frais fixes" type="number" step="0.01" min="0" value={newRule.fixedFee} onChange={(e) => setNewRule((f) => ({ ...f, fixedFee: e.target.value }))} required />
                  <input className="admin-filter-select" aria-label="TVA (%)" placeholder="TVA %" type="number" step="0.0001" min="0" max="100" value={newRule.taxPercent} onChange={(e) => setNewRule((f) => ({ ...f, taxPercent: e.target.value }))} required />
                  <select className="admin-filter-select" aria-label="Arrondi" value={newRule.rounding} onChange={(e) => setNewRule((f) => ({ ...f, rounding: e.target.value }))}>
                    {['NONE', 'UP', 'NEAREST_0_05', 'UP_0_05', 'NEAREST_0_10', 'UP_0_10', 'NEAREST_0_50', 'UP_0_50'].map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '.4rem', fontSize: '.82rem' }}>
                    <input type="checkbox" checked={newRule.enabled} onChange={(e) => setNewRule((f) => ({ ...f, enabled: e.target.checked }))} />
                    Activée
                  </label>
                  <button type="submit" className="auth-button" style={{ minHeight: '2.4rem', padding: '.4rem 1rem' }} disabled={addingRule}>{addingRule ? 'Création…' : 'Créer'}</button>
                  <button type="button" className="secondary-button admin-page-btn" onClick={() => setShowNewRule(false)}>Annuler</button>
                </form>
              )}

              <TableWrap>
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>Produit</TableHeaderCell>
                      <TableHeaderCell>Pays</TableHeaderCell>
                      <TableHeaderCell>Fournisseur</TableHeaderCell>
                      <TableHeaderCell>Devise</TableHeaderCell>
                      <TableHeaderCell>Majoration</TableHeaderCell>
                      <TableHeaderCell>Frais fixes</TableHeaderCell>
                      <TableHeaderCell>TVA</TableHeaderCell>
                      <TableHeaderCell>Statut</TableHeaderCell>
                      {isWrite && <TableHeaderCell>Actions</TableHeaderCell>}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {rules.length === 0 ? (
                      <TableRow><TableCell colSpan={9} style={{ textAlign: 'center', color: '#64758a' }}>Aucune règle.</TableCell></TableRow>
                    ) : rules.map((rule) => (
                      <TableRow key={rule.id}>
                        <TableCell>{rule.product}</TableCell>
                        <TableCell>{rule.countryCode}</TableCell>
                        <TableCell>{rule.provider}</TableCell>
                        <TableCell>{rule.currency}</TableCell>
                        <TableCell>{rule.markupPercent}%</TableCell>
                        <TableCell>{rule.fixedFee}</TableCell>
                        <TableCell>{rule.taxPercent}%</TableCell>
                        <TableCell><Badge tone={rule.enabled ? 'success' : 'neutral'}>{rule.enabled ? 'Activée' : 'Désactivée'}</Badge></TableCell>
                        {isWrite && (
                          <TableCell>
                            <div style={{ display: 'flex', gap: '.4rem' }}>
                              <button
                                type="button"
                                className="admin-link-btn"
                                disabled={saving}
                                onClick={() => { setEditRule(rule); setEditForm({ markupPercent: rule.markupPercent, fixedFee: rule.fixedFee, taxPercent: rule.taxPercent, rounding: rule.rounding, enabled: rule.enabled }); }}
                              >Modifier</button>
                              <button type="button" className="admin-link-btn" disabled={saving} onClick={() => toggleRule(rule)}>
                                {rule.enabled ? 'Désactiver' : 'Activer'}
                              </button>
                            </div>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            </div>
          )}

          {/* ── FX rates ── */}
          {tab === 'fx' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '.75rem' }}>
                <p className="admin-count" style={{ margin: 0 }}>{fxRates.length} taux</p>
                {isWrite && (
                  <button type="button" className="secondary-button admin-page-btn" onClick={() => setShowNewFx(true)}>+ Ajouter un taux</button>
                )}
              </div>

              {showNewFx && (
                <form className="admin-inline-form" onSubmit={(e) => { void submitNewFx(e); }}>
                  <input className="admin-filter-select" placeholder="Base (ex: XAF)" value={newFx.baseCurrency} onChange={(e) => setNewFx((f) => ({ ...f, baseCurrency: e.target.value.toUpperCase() }))} required />
                  <input className="admin-filter-select" placeholder="Quote (ex: EUR)" value={newFx.quoteCurrency} onChange={(e) => setNewFx((f) => ({ ...f, quoteCurrency: e.target.value.toUpperCase() }))} required />
                  <input className="admin-filter-select" placeholder="Taux (ex: 0.00152)" value={newFx.rate} onChange={(e) => setNewFx((f) => ({ ...f, rate: e.target.value }))} required />
                  <input className="admin-filter-select" placeholder="Source" value={newFx.source} onChange={(e) => setNewFx((f) => ({ ...f, source: e.target.value }))} />
                  <button type="submit" className="auth-button" style={{ minHeight: '2.4rem', padding: '.4rem 1rem' }} disabled={addingFx}>{addingFx ? 'Ajout…' : 'Créer'}</button>
                  <button type="button" className="secondary-button admin-page-btn" onClick={() => setShowNewFx(false)}>Annuler</button>
                </form>
              )}

              <TableWrap>
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>Base</TableHeaderCell>
                      <TableHeaderCell>Quote</TableHeaderCell>
                      <TableHeaderCell>Taux</TableHeaderCell>
                      <TableHeaderCell>Source</TableHeaderCell>
                      <TableHeaderCell>Effectif le</TableHeaderCell>
                      <TableHeaderCell>Expire le</TableHeaderCell>
                      {isWrite && <TableHeaderCell>Actions</TableHeaderCell>}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {fxRates.length === 0 ? (
                      <TableRow><TableCell colSpan={7} style={{ textAlign: 'center', color: '#64758a' }}>Aucun taux.</TableCell></TableRow>
                    ) : fxRates.map((rate) => {
                      const expired = rate.expiresAt && new Date(rate.expiresAt) <= new Date();
                      return (
                        <TableRow key={rate.id}>
                          <TableCell>{rate.baseCurrency}</TableCell>
                          <TableCell>{rate.quoteCurrency}</TableCell>
                          <TableCell style={{ fontVariantNumeric: 'tabular-nums' }}>{rate.rate}</TableCell>
                          <TableCell>{rate.source}</TableCell>
                          <TableCell>{new Date(rate.effectiveAt).toLocaleDateString('fr-FR')}</TableCell>
                          <TableCell>
                            {rate.expiresAt
                              ? <Badge tone={expired ? 'danger' : 'warning'}>{new Date(rate.expiresAt).toLocaleDateString('fr-FR')}</Badge>
                              : <Badge tone="success">Actif</Badge>}
                          </TableCell>
                          {isWrite && (
                            <TableCell>
                              {!expired && (
                                <button type="button" className="admin-link-btn" disabled={saving} onClick={() => expireFx(rate)}>Expirer</button>
                              )}
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </TableWrap>
            </div>
          )}

          {/* ── Instant catalog items ── */}
          {tab === 'instant' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '.75rem' }}>
                <p className="admin-count" style={{ margin: 0 }}>{instantItems.length} article{instantItems.length !== 1 ? 's' : ''}</p>
                {isWrite && (
                  <button type="button" className="secondary-button admin-page-btn" disabled={saving} onClick={syncInstant}>
                    {saving ? <><Spinner size="sm" label="Sync" /> Sync…</> : 'Synchroniser PVACodes'}
                  </button>
                )}
              </div>
              <TableWrap>
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>Pays</TableHeaderCell>
                      <TableHeaderCell>Application</TableHeaderCell>
                      <TableHeaderCell>Coût fournisseur</TableHeaderCell>
                      <TableHeaderCell>Devise</TableHeaderCell>
                      <TableHeaderCell>Statut</TableHeaderCell>
                      <TableHeaderCell>Dernière sync</TableHeaderCell>
                      {isWrite && <TableHeaderCell>Actions</TableHeaderCell>}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {instantItems.length === 0 ? (
                      <TableRow><TableCell colSpan={7} style={{ textAlign: 'center', color: '#64758a' }}>Aucun article. Lancez une synchronisation.</TableCell></TableRow>
                    ) : instantItems.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell>{item.countryCode} <small style={{ color: '#64758a' }}>{item.countryName}</small></TableCell>
                        <TableCell>{item.appName}</TableCell>
                        <TableCell style={{ fontVariantNumeric: 'tabular-nums' }}>{item.providerPrice}</TableCell>
                        <TableCell>{item.currency}</TableCell>
                        <TableCell><Badge tone={item.enabled ? 'success' : 'neutral'}>{item.enabled ? 'Activé' : 'Désactivé'}</Badge></TableCell>
                        <TableCell>{new Date(item.lastSyncedAt).toLocaleDateString('fr-FR')}</TableCell>
                        {isWrite && (
                          <TableCell>
                            <button type="button" className="admin-link-btn" disabled={saving} onClick={() => toggleInstantItem(item)}>
                              {item.enabled ? 'Désactiver' : 'Activer'}
                            </button>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            </div>
          )}

          {/* ── Rental numbers ── */}
          {tab === 'rental' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '.75rem' }}>
                <p className="admin-count" style={{ margin: 0 }}>{rentalNumbers.length} numéro{rentalNumbers.length !== 1 ? 's' : ''} locatif{rentalNumbers.length !== 1 ? 's' : ''}</p>
                {isWrite && (
                  <button type="button" className="secondary-button admin-page-btn" disabled={saving} onClick={syncRental}>
                    {saving ? <><Spinner size="sm" label="Sync" /> Sync…</> : 'Synchroniser DIDWW'}
                  </button>
                )}
              </div>
              <TableWrap>
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>Numéro</TableHeaderCell>
                      <TableHeaderCell>Pays</TableHeaderCell>
                      <TableHeaderCell>Capacités</TableHeaderCell>
                      <TableHeaderCell>Disponibilité</TableHeaderCell>
                      <TableHeaderCell>Coût mensuel</TableHeaderCell>
                      <TableHeaderCell>Coût initial</TableHeaderCell>
                      <TableHeaderCell>Devise</TableHeaderCell>
                      <TableHeaderCell>Inscription</TableHeaderCell>
                      <TableHeaderCell>Dernière sync</TableHeaderCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {rentalNumbers.length === 0 ? (
                      <TableRow><TableCell colSpan={9} style={{ textAlign: 'center', color: '#64758a' }}>Aucun numéro locatif. Lancez une synchronisation DIDWW.</TableCell></TableRow>
                    ) : rentalNumbers.map((number) => (
                      <TableRow key={number.id}>
                        <TableCell style={{ fontVariantNumeric: 'tabular-nums' }}>{number.phoneE164}</TableCell>
                        <TableCell>{number.countryCode} {number.capabilities.countryName && <small style={{ color: '#64758a' }}>{number.capabilities.countryName}</small>}</TableCell>
                        <TableCell>
                          {number.capabilities.smsInbound ? 'SMS' : '—'}
                          {number.capabilities.voiceInbound ? ' · Voix' : ''}
                        </TableCell>
                        <TableCell><Badge tone={number.availability === 'AVAILABLE' ? 'success' : 'neutral'}>{number.availability}</Badge></TableCell>
                        <TableCell style={{ fontVariantNumeric: 'tabular-nums' }}>{number.monthlyCost ?? '—'}</TableCell>
                        <TableCell style={{ fontVariantNumeric: 'tabular-nums' }}>{number.setupCost ?? '—'}</TableCell>
                        <TableCell>{number.currency ?? '—'}</TableCell>
                        <TableCell>{number.registrationRequired ? 'Requise' : 'Non'}</TableCell>
                        <TableCell>{new Date(number.lastSyncedAt).toLocaleDateString('fr-FR')}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            </div>
          )}
        </>
      )}

      {/* ── Edit rule drawer ── */}
      {editRule && (
        <div className="admin-drawer-overlay" role="dialog" aria-modal="true" aria-label="Modifier la règle" onClick={(e) => { if (e.target === e.currentTarget) setEditRule(null); }}>
          <div className="admin-drawer">
            <div className="admin-drawer-header">
              <h2>Modifier la règle</h2>
              <button type="button" className="admin-drawer-close" onClick={() => setEditRule(null)} aria-label="Fermer">✕</button>
            </div>
            <dl className="admin-detail-list" style={{ marginBottom: '1.2rem' }}>
              <div><dt>Produit</dt><dd>{editRule.product}</dd></div>
              <div><dt>Pays</dt><dd>{editRule.countryCode}</dd></div>
              <div><dt>Fournisseur</dt><dd>{editRule.provider}</dd></div>
              <div><dt>Devise</dt><dd>{editRule.currency}</dd></div>
            </dl>
            <div className="admin-inline-form" style={{ flexDirection: 'column', gap: '.75rem' }}>
              <label className="wallet-topup-label">
                Majoration (%)
                <input className="wallet-topup-input" type="number" step="0.0001" min="0" max="500" value={editForm.markupPercent} onChange={(e) => setEditForm((f) => ({ ...f, markupPercent: e.target.value }))} />
              </label>
              <label className="wallet-topup-label">
                Frais fixes
                <input className="wallet-topup-input" type="number" step="0.01" min="0" value={editForm.fixedFee} onChange={(e) => setEditForm((f) => ({ ...f, fixedFee: e.target.value }))} />
              </label>
              <label className="wallet-topup-label">
                TVA (%)
                <input className="wallet-topup-input" type="number" step="0.0001" min="0" max="100" value={editForm.taxPercent} onChange={(e) => setEditForm((f) => ({ ...f, taxPercent: e.target.value }))} />
              </label>
              <label className="wallet-topup-label">
                Arrondi
                <select className="wallet-topup-input" value={editForm.rounding} onChange={(e) => setEditForm((f) => ({ ...f, rounding: e.target.value }))}>
                  {['NONE', 'UP', 'NEAREST_0_05', 'UP_0_05', 'NEAREST_0_10', 'UP_0_10', 'NEAREST_0_50', 'UP_0_50'].map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
              <label className="wallet-topup-label" style={{ flexDirection: 'row', alignItems: 'center', gap: '.5rem' }}>
                <input type="checkbox" checked={editForm.enabled} onChange={(e) => setEditForm((f) => ({ ...f, enabled: e.target.checked }))} />
                Activée
              </label>
              <div style={{ display: 'flex', gap: '.5rem', marginTop: '.25rem' }}>
                <Button onClick={() => { void saveEditRule(); }} loading={saving}>Enregistrer</Button>
                <Button variant="ghost" onClick={() => setEditRule(null)}>Annuler</Button>
              </div>
              {error && <p className="admin-error" role="alert">{error}</p>}
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}

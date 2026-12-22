'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { Badge, Button, Spinner } from '@/components/ui';
import { CustomerShell } from '@/components/shells/customer-shell';

type AccountProfile = { user: { name: string; email: string; emailVerifiedAt: string | null } };
type CurrencySummary = {
  customer: { preferredCurrency: string | null };
  displayCurrency: string;
  wallets: Array<{ currency: string }>;
};

// All supported display currencies (D-019: single wallet, any display currency)
const SUPPORTED_DISPLAY_CURRENCIES = ['EUR', 'XAF', 'USD'];

export default function SettingsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [currencyDisplay, setCurrencyDisplay] = useState<string | null>(null);
  const [currencyOptions, setCurrencyOptions] = useState<string[]>([]);
  const [currencyDraft, setCurrencyDraft] = useState('');
  const [currencyBusy, setCurrencyBusy] = useState(false);
  const [currencyNotice, setCurrencyNotice] = useState('');

  useEffect(() => {
    apiRequest('/auth/me').then(async (response) => {
      if (response.status === 401) return router.replace(loginHref('/settings', true));
      if (!response.ok) return setError('Impossible de charger les réglages du compte.');
      setProfile(await response.json() as AccountProfile);
    }).catch(() => setError('Impossible de joindre le serveur.'));
  }, [router]);

  useEffect(() => {
    apiRequest('/account/summary').then(async (response) => {
      if (!response.ok) return;
      const body = await response.json() as CurrencySummary;
      setCurrencyDisplay(body.displayCurrency);
      setCurrencyDraft(body.displayCurrency);
      setCurrencyOptions(SUPPORTED_DISPLAY_CURRENCIES);
    }).catch(() => undefined);
  }, []);

  async function saveCurrency() {
    if (!currencyDraft || currencyDraft === currencyDisplay) return;
    setCurrencyBusy(true);
    setCurrencyNotice('');
    try {
      const response = await apiRequest('/account/preferences', {
        method: 'PUT',
        body: JSON.stringify({ currency: currencyDraft }),
      });
      if (response.status === 401) return router.replace(loginHref('/settings', true));
      if (!response.ok) throw new Error(await responseMessage(response));
      const result = await response.json() as { displayCurrency: string };
      setCurrencyDisplay(result.displayCurrency);
      setCurrencyDraft(result.displayCurrency);
      setCurrencyNotice('Devise d’affichage enregistrée.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Impossible d’enregistrer la devise.');
    } finally {
      setCurrencyBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    setError('');
    try {
      const response = await apiRequest('/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error(await responseMessage(response));
      router.replace('/login');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'La déconnexion n’a pas abouti.');
      setBusy(false);
    }
  }

  return (
    <CustomerShell active="settings" className="settings-shell">
      <section className="settings-content">
        <p className="eyebrow">VOTRE ESPACE</p>
        <h1>Réglages</h1>
        <p className="settings-intro">Gérez les informations de votre compte et votre session.</p>

        {error && <p className="admin-error" role="alert">{error}</p>}
        {!profile && !error && <p className="availability" role="status"><Spinner size="sm" label="Chargement de votre compte" /> Chargement de votre compte…</p>}
        {profile && <>
          <section className="settings-card" aria-labelledby="profile-heading">
            <div className="settings-card-icon" aria-hidden="true">◎</div>
            <div className="settings-card-content">
              <p className="settings-card-kicker">INFORMATIONS PERSONNELLES</p>
              <h2 id="profile-heading">Votre compte</h2>
              <dl className="settings-details">
                <div><dt>Nom</dt><dd>{profile.user.name}</dd></div>
                <div><dt>Adresse e-mail</dt><dd>{profile.user.email}</dd></div>
                <div><dt>Vérification e-mail</dt><dd>{profile.user.emailVerifiedAt ? <Badge tone="success">Confirmée</Badge> : <Badge tone="warning">En attente</Badge>}</dd></div>
              </dl>
              <Link className="settings-text-link" href="/forgot-password">Réinitialiser le mot de passe <span aria-hidden="true">→</span></Link>
            </div>
          </section>

          <section className="settings-card settings-session-card" aria-labelledby="session-heading">
            <div className="settings-card-icon session-icon" aria-hidden="true">↗</div>
            <div className="settings-card-content">
              <p className="settings-card-kicker">SÉCURITÉ</p>
              <h2 id="session-heading">Session</h2>
              <p className="settings-description">Terminez votre session sur cet appareil. Vous pourrez vous reconnecter à tout moment.</p>
              <Button variant="danger" loading={busy} onClick={logout}>{busy ? 'Déconnexion…' : 'Se déconnecter'}</Button>
            </div>
          </section>

          <section className="settings-card" aria-labelledby="billing-heading">
            <div className="settings-card-icon" aria-hidden="true">§</div>
            <div className="settings-card-content">
              <p className="settings-card-kicker">FACTURATION</p>
              <h2 id="billing-heading">Profil de facturation</h2>
              <p className="settings-description">Nom, adresse et numéro de TVA repris sur vos factures.</p>
              <Link className="settings-text-link" href="/account/billing">Modifier mon profil de facturation <span aria-hidden="true">→</span></Link>
            </div>
          </section>

          {currencyDisplay && currencyOptions.length > 0 && (
            <section className="settings-card" aria-labelledby="currency-heading">
              <div className="settings-card-icon" aria-hidden="true">€</div>
              <div className="settings-card-content">
                <p className="settings-card-kicker">AFFICHAGE</p>
                <h2 id="currency-heading">Devise du tableau de bord</h2>
                <p className="settings-description">
                  Le solde épinglé et votre tableau de bord mettent cette devise en avant. Les
                  autres devises restent disponibles.
                </p>
                <div className="settings-currency-control">
                  <label htmlFor="display-currency">Devise</label>
                  <select
                    id="display-currency"
                    value={currencyDraft}
                    disabled={currencyBusy}
                    onChange={(event) => setCurrencyDraft(event.target.value)}
                  >
                    {currencyOptions.map((currency) => (
                      <option key={currency} value={currency}>{currency}</option>
                    ))}
                  </select>
                  <Button
                    variant="secondary"
                    loading={currencyBusy}
                    disabled={!currencyDraft || currencyDraft === currencyDisplay}
                    onClick={saveCurrency}
                  >
                    {currencyBusy ? 'Enregistrement…' : 'Enregistrer'}
                  </Button>
                </div>
                {currencyNotice && <p className="form-message" role="status">{currencyNotice}</p>}
              </div>
            </section>
          )}
        </>}
      </section>
    </CustomerShell>
  );
}

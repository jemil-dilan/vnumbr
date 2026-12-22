'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { WALLET_CURRENCIES, type PaymentMethod, type WalletBalance } from '@/lib/payments';
import { Badge, Spinner } from '@/components/ui';
import Link from 'next/link';
import { PaymentMethodBrands } from '@/components/payments/payment-method-brands';

export function PaymentMethodsPanel() {
  const [wallets, setWallets] = useState<WalletBalance[] | null>(null);
  const [currency, setCurrency] = useState<string>('EUR');
  const [methods, setMethods] = useState<PaymentMethod[] | null>(null);
  const [error, setError] = useState('');
  const [expired, setExpired] = useState(false);

  const loadWallets = useCallback(async () => {
    try {
      const response = await apiRequest('/wallet');
      if (response.status === 401) {
        setExpired(true);
        return;
      }
      if (!response.ok) {
        setError(await responseMessage(response));
        return;
      }
      const body = await response.json() as { wallets: WalletBalance[] };
      setWallets(body.wallets);
    } catch {
      setError('Impossible de charger le portefeuille.');
    }
  }, []);

  useEffect(() => { void loadWallets(); }, [loadWallets]);

  // Show every enabled provider across all supported currencies, so the panel
  // includes both card (Stripe, EUR/USD) and mobile money (CinetPay, XAF).
  useEffect(() => {
    let active = true;
    setMethods(null);
    setError('');
    Promise.all(WALLET_CURRENCIES.map(async (code) => {
      const response = await apiRequest(`/payments/methods?currency=${encodeURIComponent(code)}`);
      if (response.status === 401) {
        if (active) setExpired(true);
        return [] as PaymentMethod[];
      }
      if (!response.ok) {
        if (active) setError(await responseMessage(response));
        return [] as PaymentMethod[];
      }
      const body = await response.json() as { methods: PaymentMethod[] };
      return body.methods;
    }))
      .then((lists) => {
        if (!active) return;
        const merged = new Map<string, PaymentMethod>();
        for (const list of lists) {
          for (const method of list) {
            const existing = merged.get(method.provider);
            if (existing) {
              existing.currencies = Array.from(new Set([...existing.currencies, ...method.currencies]));
            } else {
              merged.set(method.provider, { ...method, currencies: [...method.currencies] });
            }
          }
        }
        setMethods(Array.from(merged.values()));
      })
      .catch(() => {
        if (active) setError('Impossible de charger les moyens de paiement.');
      });
    return () => { active = false; };
  }, []);

  return (
    <section className="account-card wallet-card" aria-labelledby="wallet-title">
      <div className="wallet-heading">
        <div>
          <p className="eyebrow">Portefeuille</p>
          <h2 id="wallet-title">Soldes et moyens de rechargement</h2>
        </div>
        <label className="wallet-currency" htmlFor="wallet-currency">
          Devise
          <select id="wallet-currency" value={currency} onChange={(event) => setCurrency(event.target.value)}>
            {WALLET_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
          </select>
        </label>
      </div>

      {expired ? (
        <p className="customer-empty">Session expirée. <Link href={loginHref('/account', true)}>Reconnectez-vous</Link> pour consulter votre portefeuille.</p>
      ) : (
        <>
          <div className="wallet-balances">
            {WALLET_CURRENCIES.map((code) => {
              const wallet = wallets?.find((item) => item.currency === code);
              return (
                <article key={code} aria-label={`Solde ${code}`}>
                  <span>{code}</span>
                  <strong>{wallets === null ? '—' : wallet?.available ?? '0.00'}</strong>
                  <small>réservé {wallets === null ? '—' : wallet?.reserved ?? '0.00'}</small>
                </article>
              );
            })}
          </div>

          <div className="payment-methods">
            <h3>Moyens de paiement disponibles</h3>
            {methods === null ? (
              <p role="status"><Spinner size="sm" label="Chargement des moyens de paiement" /> Chargement des moyens de paiement…</p>
            ) : methods.length ? (
              <ul>
                {methods.map((method) => (
                  <li key={method.provider}>
                    <div>
                      <strong>{method.label}</strong>
                      <span>{method.description}</span>
                      <span className="payment-method-currencies">{method.currencies.join(' · ')}</span>
                      <PaymentMethodBrands provider={method.provider} />
                    </div>
                    <Badge tone="success">Activé</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="customer-empty">Aucun moyen de paiement activé.</p>
            )}
            {error && <p className="admin-error" role="alert">{error}</p>}
          </div>
        </>
      )}

      <p className="auth-copy">Les montants sont crédités uniquement après vérification serveur du paiement. Aucun débit n’est effectué sur cette page.</p>
    </section>
  );
}

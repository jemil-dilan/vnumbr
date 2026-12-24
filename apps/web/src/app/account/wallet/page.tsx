'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { WALLET_CURRENCIES, type PaymentMethod } from '@/lib/payments';
import { Badge, Spinner, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap } from '@/components/ui';
import { CustomerShell } from '@/components/shells/customer-shell';
import { PaymentMethodBrands } from '@/components/payments/payment-method-brands';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface LedgerEntry {
  id: string;
  type: string;
  amount: string;
  availableAfter: string;
  referenceType: string | null;
  referenceId: string | null;
  currency: string;
  originalCurrency: string | null;
  originalAmount: string | null;
  fxRate: string | null;
  createdAt: string;
}

interface LedgerPage {
  items: LedgerEntry[];
  nextCursor: string | null;
}

interface WalletResponse {
  wallet: {
    customerId: string;
    currency: string;
    available: string;
    reserved: string;
    version: number;
    exists: boolean;
  };
  displayCurrency: string;
  displayAvailable: string;
  displayReserved: string;
}

interface TopUpResult {
  payment: { id: string; status: string; amount: string };
  checkoutUrl: string | null;
}

interface FxRatesResponse {
  base: string;
  rates: Record<string, number>;
}

// Amount presets per currency (in major units)
const AMOUNT_PRESETS: Record<string, string[]> = {
  EUR: ['5', '10', '20', '50', '100'],
  XAF: ['1000', '2000', '5000', '10000', '50000'],
  USD: ['5', '10', '20', '50', '100'],
};

const LEDGER_TYPE_LABEL: Record<string, string> = {
  TOP_UP: 'Recharge',
  RESERVE: 'Réservé',
  CAPTURE: 'Capturé',
  RELEASE: 'Libéré',
  REFUND: 'Remboursé',
  ADJUSTMENT: 'Ajustement',
};

const LEDGER_TYPE_TONE: Record<string, 'success' | 'warning' | 'neutral' | 'danger'> = {
  TOP_UP: 'success',
  REFUND: 'success',
  RELEASE: 'success',
  RESERVE: 'warning',
  CAPTURE: 'neutral',
  ADJUSTMENT: 'neutral',
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

function signedAmount(entry: LedgerEntry): string {
  const sign = entry.type === 'TOP_UP' || entry.type === 'REFUND' || entry.type === 'RELEASE' ? '+' : '';
  return `${sign}${entry.amount}`;
}

// ---------------------------------------------------------------------------
// WalletPage — Single wallet (EUR base) with display currency (D-019)
// All payment methods shown; amounts auto-converted to provider's currency.
// ---------------------------------------------------------------------------

export default function WalletPage() {
  const router = useRouter();

  const [walletData, setWalletData] = useState<WalletResponse | null>(null);
  const [fxRates, setFxRates] = useState<Record<string, number> | null>(null);
  const [allMethods, setAllMethods] = useState<PaymentMethod[] | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [pageError, setPageError] = useState('');

  // Top-up form state — amount is always in the customer's display currency
  const [topUpAmount, setTopUpAmount] = useState('');
  const [topUpProvider, setTopUpProvider] = useState('');
  const [topUpPhone, setTopUpPhone] = useState('');
  const [topUpSubmitting, setTopUpSubmitting] = useState(false);
  const [topUpError, setTopUpError] = useState('');
  const idempotencyKeyRef = useRef(crypto.randomUUID());

  function resetForm() {
    setTopUpAmount('');
    setTopUpProvider('');
    setTopUpPhone('');
    setTopUpError('');
    idempotencyKeyRef.current = crypto.randomUUID();
  }

  // Load wallet once
  const loadWallet = useCallback(async () => {
    try {
      const res = await apiRequest('/wallet');
      if (res.status === 401) { router.replace(loginHref('/account/wallet', true)); return; }
      if (!res.ok) { setPageError(await responseMessage(res)); return; }
      const body = await res.json() as WalletResponse;
      setWalletData(body);
    } catch {
      setPageError('Impossible de charger le portefeuille.');
    }
  }, [router]);

  useEffect(() => { void loadWallet(); }, [loadWallet]);

  // Load FX rates for conversion preview
  useEffect(() => {
    apiRequest('/wallet/rates')
      .then(async (res) => {
        if (!res.ok) return;
        const body = await res.json() as FxRatesResponse;
        setFxRates(body.rates);
      })
      .catch(() => { /* conversion preview stays hidden without rates */ });
  }, []);

  // Load all deposit methods once
  useEffect(() => {
    let active = true;
    setAllMethods(null);
    Promise.all(WALLET_CURRENCIES.map(async (code) => {
      const res = await apiRequest(`/payments/methods?currency=${encodeURIComponent(code)}`);
      if (res.status === 401) { router.replace(loginHref('/account/wallet', true)); return [] as PaymentMethod[]; }
      if (!res.ok) return [] as PaymentMethod[];
      const body = await res.json() as { methods: PaymentMethod[] };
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
        setAllMethods(Array.from(merged.values()));
      })
      .catch(() => { if (active) setAllMethods([]); });
    return () => { active = false; };
  }, [router]);

  // Auto-select the first available provider
  useEffect(() => {
    if (!allMethods) return;
    setTopUpProvider((current) => {
      if (current && allMethods.some((m) => m.provider === current)) return current;
      return allMethods.length > 0 ? allMethods[0]!.provider : '';
    });
  }, [allMethods]);

  // Load ledger page
  const loadLedger = useCallback(async (cursor: string | null, append: boolean) => {
    setLedgerLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '15' });
      if (cursor) qs.set('cursor', cursor);
      const res = await apiRequest(`/wallet/ledger?${qs.toString()}`);
      if (res.status === 401) { router.replace(loginHref('/account/wallet', true)); return; }
      if (!res.ok) return;
      const body = await res.json() as LedgerPage;
      setLedger((prev) => append ? [...prev, ...body.items] : body.items);
      setNextCursor(body.nextCursor);
    } catch {
      /* ledger failure is non-fatal */
    } finally {
      setLedgerLoading(false);
    }
  }, [router]);

  useEffect(() => {
    setLedger([]);
    setNextCursor(null);
    void loadLedger(null, false);
  }, [loadLedger]);

  // -------------------------------------------------------------------------
  // Conversion preview: show provider's native currency equivalent
  // -------------------------------------------------------------------------
  const displayCurrency = walletData?.displayCurrency ?? 'EUR';
  const baseCurrency = walletData?.wallet.currency ?? 'EUR';

  const selectedMethod = allMethods?.find((m) => m.provider === topUpProvider);
  const nativeCurrencies = selectedMethod?.currencies ?? [];
  const needsConversion = nativeCurrencies.length > 0
    && !nativeCurrencies.includes('*')
    && !nativeCurrencies.includes(displayCurrency);
  const providerCurrency = needsConversion ? nativeCurrencies[0] : displayCurrency;

  const conversionPreview = (() => {
    if (!topUpAmount || !fxRates || !providerCurrency || providerCurrency === displayCurrency) return null;
    const amount = Number(topUpAmount.replace(',', '.'));
    if (!amount || amount <= 0) return null;
    const fromRate = fxRates[displayCurrency];
    const toRate = fxRates[providerCurrency];
    if (!fromRate || !toRate) return null;
    let converted = amount * (toRate / fromRate);
    // XAF has no subunits — round to whole units
    if (providerCurrency === 'XAF') converted = Math.round(converted);
    return {
      amount: converted.toLocaleString('fr-FR', { maximumFractionDigits: providerCurrency === 'XAF' ? 0 : 2 }),
      currency: providerCurrency,
      rate: (toRate / fromRate).toFixed(6),
    };
  })();

  // Top-up submit
  async function submitTopUp(e: React.FormEvent) {
    e.preventDefault();
    setTopUpError('');
    if (!topUpProvider) { setTopUpError('Sélectionnez un moyen de paiement.'); return; }
    const amount = topUpAmount.trim().replace(',', '.');
    if (!amount || isNaN(Number(amount)) || Number(amount) <= 0) {
      setTopUpError('Saisissez un montant valide.');
      return;
    }
    setTopUpSubmitting(true);
    try {
      const body: Record<string, string> = {
        provider: topUpProvider,
        currency: displayCurrency, // Always submit in display currency; backend converts
        amount,
        idempotencyKey: idempotencyKeyRef.current,
      };
      if (topUpPhone.trim()) body.phone = topUpPhone.trim();

      const res = await apiRequest('/payments/top-up', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (res.status === 401) { router.replace(loginHref('/account/wallet', true)); return; }
      if (!res.ok) { setTopUpError(await responseMessage(res)); return; }

      const result = await res.json() as TopUpResult;
      if (result.checkoutUrl) {
        window.location.href = result.checkoutUrl;
        return;
      }
      // No checkout URL — verify immediately (mock mode)
      await apiRequest(`/payments/${result.payment.id}/verify`, { method: 'POST' });
      router.push(`/account/payment/return?paymentId=${result.payment.id}`);
    } catch {
      setTopUpError('Une erreur est survenue. Veuillez réessayer.');
    } finally {
      setTopUpSubmitting(false);
    }
  }

  if (pageError) {
    return (
      <CustomerShell active="wallet">
        <section className="account-card" role="alert">
          <p>{pageError}</p>
          <Link href="/account">Retour à mon espace</Link>
        </section>
      </CustomerShell>
    );
  }

  return (
    <CustomerShell active="wallet">
      {/* ── Balance section ── */}
      <section className="account-card wallet-page-card" aria-labelledby="wallet-page-title">
        <div className="wallet-page-header">
          <div>
            <p className="eyebrow">Portefeuille</p>
            <h1 id="wallet-page-title">Solde et recharges</h1>
          </div>
        </div>

        {walletData === null ? (
          <div className="wallet-page-balance-skeleton" aria-busy="true">
            <Spinner size="sm" label="Chargement du solde" />
          </div>
        ) : (
          <div className="wallet-page-balance">
            <div className="wallet-page-balance-available">
              <span>Disponible</span>
              <strong>{walletData.displayAvailable} {displayCurrency}</strong>
              {displayCurrency !== baseCurrency && (
                <small style={{ display: 'block', color: '#64758a', marginTop: '0.25rem' }}>
                  (= {walletData.wallet.available} {baseCurrency})
                </small>
              )}
            </div>
            {Number(walletData.wallet.reserved) > 0 && (
              <div className="wallet-page-balance-reserved">
                <span>Réservé</span>
                <span>{walletData.displayReserved} {displayCurrency}</span>
                {displayCurrency !== baseCurrency && (
                  <small style={{ display: 'block', color: '#64758a' }}>
                    (= {walletData.wallet.reserved} {baseCurrency})
                  </small>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* ── Top-up section ── */}
      <section className="account-card wallet-topup-card" aria-labelledby="topup-title">
        <p className="eyebrow">Recharger</p>
        <h2 id="topup-title">Ajouter des fonds en {displayCurrency}</h2>
        <p className="auth-copy">
          Saisissez le montant dans votre devise. Le paiement sera converti automatiquement pour le moyen de paiement choisi.
        </p>

        <form className="wallet-topup-form" onSubmit={(e) => { void submitTopUp(e); }} noValidate>
          {/* Amount presets — in display currency */}
          <div className="wallet-topup-presets" role="group" aria-label="Montants suggérés">
            {(AMOUNT_PRESETS[displayCurrency] ?? AMOUNT_PRESETS['EUR']!).map((preset) => (
              <button
                key={preset}
                type="button"
                className={`wallet-preset-btn${topUpAmount === preset ? ' wallet-preset-btn--active' : ''}`}
                onClick={() => setTopUpAmount(topUpAmount === preset ? '' : preset)}
                aria-pressed={topUpAmount === preset}
              >
                {preset} {displayCurrency}
              </button>
            ))}
          </div>

          {/* Custom amount — in display currency, with conversion preview */}
          <label className="wallet-topup-label" htmlFor="topup-amount">
            Montant ({displayCurrency})
            <div className="wallet-topup-amount-wrap">
              <input
                id="topup-amount"
                type="number"
                min="0"
                step="any"
                className="wallet-topup-input"
                placeholder="0.00"
                value={topUpAmount}
                onChange={(e) => setTopUpAmount(e.target.value)}
                aria-describedby={topUpError ? 'topup-error' : undefined}
              />
              <span className="wallet-topup-currency" aria-hidden="true">{displayCurrency}</span>
            </div>
            {conversionPreview && (
              <p className="wallet-convert-preview" role="status" style={{ marginTop: '0.5rem', fontSize: '0.85rem', color: '#64758a' }}>
                ≈ <strong>{conversionPreview.amount} {conversionPreview.currency}</strong>
                {selectedMethod && ` (${selectedMethod.label})`}
                {' · '}1 {displayCurrency} = {conversionPreview.rate} {conversionPreview.currency}
              </p>
            )}
          </label>

          {/* Phone (CinetPay / Mobile Money) */}
          {topUpProvider === 'cinetpay' && (
            <label className="wallet-topup-label" htmlFor="topup-phone">
              Numéro Mobile Money
              <input
                id="topup-phone"
                type="tel"
                className="wallet-topup-input"
                placeholder="+237 6 XX XX XX XX"
                value={topUpPhone}
                onChange={(e) => setTopUpPhone(e.target.value)}
              />
            </label>
          )}

          {/* Provider selection — all methods shown */}
          <div className="wallet-topup-providers" role="group" aria-label="Moyen de paiement">
            {allMethods === null ? (
              <p role="status" className="wallet-topup-providers-loading">
                <Spinner size="sm" label="Chargement des moyens de paiement" />
                Chargement…
              </p>
            ) : allMethods.length === 0 ? (
              <p className="wallet-topup-no-methods">Aucun moyen de paiement disponible.</p>
            ) : (
              allMethods.map((method) => (
                <button
                  key={method.provider}
                  type="button"
                  role="radio"
                  aria-checked={topUpProvider === method.provider}
                  className={`wallet-method-btn${topUpProvider === method.provider ? ' wallet-method-btn--selected' : ''}`}
                  onClick={() => { setTopUpProvider(method.provider); setTopUpError(''); }}
                >
                  <span className="wallet-method-btn-head">
                    <span className="wallet-method-btn-label">{method.label}</span>
                    <span className="wallet-method-btn-currencies">{method.currencies.join(' · ')}</span>
                  </span>
                  <PaymentMethodBrands provider={method.provider} />
                  <span className="wallet-method-btn-desc">{method.description}</span>
                  {topUpProvider === method.provider && (
                    <span className="wallet-method-btn-check" aria-hidden="true">✓</span>
                  )}
                </button>
              ))
            )}
          </div>

          {topUpError && (
            <p id="topup-error" className="admin-error" role="alert">{topUpError}</p>
          )}

          <button
            type="submit"
            className="auth-button wallet-topup-submit"
            disabled={topUpSubmitting || !topUpAmount || !topUpProvider || allMethods === null}
            aria-busy={topUpSubmitting}
          >
            {topUpSubmitting
              ? <><Spinner size="sm" label="Paiement en cours" /> Redirection…</>
              : `Recharger ${topUpAmount ? `${topUpAmount} ${displayCurrency}` : displayCurrency}`}
          </button>

          <p className="auth-copy wallet-topup-note">
            Votre portefeuille ({baseCurrency}) est crédité après confirmation du paiement.
          </p>
        </form>
      </section>

      {/* ── Ledger section ── */}
      <section className="account-card wallet-ledger-card" aria-labelledby="ledger-title">
        <p className="eyebrow">Historique</p>
        <h2 id="ledger-title">Mouvements ({baseCurrency})</h2>

        {ledger.length === 0 && !ledgerLoading ? (
          <p className="customer-empty">Aucun mouvement enregistré.</p>
        ) : (
          <>
            <TableWrap>
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Type</TableHeaderCell>
                    <TableHeaderCell>Date</TableHeaderCell>
                    <TableHeaderCell>Montant</TableHeaderCell>
                    <TableHeaderCell>Solde après</TableHeaderCell>
                    <TableHeaderCell>Référence</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {ledger.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell>
                        <Badge tone={LEDGER_TYPE_TONE[entry.type] ?? 'neutral'}>
                          {LEDGER_TYPE_LABEL[entry.type] ?? entry.type}
                        </Badge>
                        {entry.originalCurrency && entry.originalCurrency !== entry.currency && (
                          <small style={{ display: 'block', color: '#64758a', marginTop: '0.2rem' }}>
                            ({entry.originalAmount} {entry.originalCurrency})
                          </small>
                        )}
                      </TableCell>
                      <TableCell>{formatDate(entry.createdAt)}</TableCell>
                      <TableCell className="ledger-amount">{signedAmount(entry)} {entry.currency}</TableCell>
                      <TableCell>{entry.availableAfter} {entry.currency}</TableCell>
                      <TableCell className="ledger-ref">
                        {entry.referenceId
                          ? <span title={entry.referenceId}>{entry.referenceType ?? '—'}</span>
                          : '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableWrap>

            {nextCursor && (
              <div className="wallet-ledger-more">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => { void loadLedger(nextCursor, true); }}
                  disabled={ledgerLoading}
                >
                  {ledgerLoading ? <Spinner size="sm" label="Chargement" /> : 'Charger plus'}
                </button>
              </div>
            )}
            {ledgerLoading && ledger.length === 0 && (
              <p role="status" className="wallet-ledger-loading">
                <Spinner size="sm" label="Chargement de l'historique" /> Chargement…
              </p>
            )}
          </>
        )}
      </section>
    </CustomerShell>
  );
}

'use client';

import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { PublicShell } from '@/components/shells/public-shell';
import { Badge, Button, EmptyState, Skeleton } from '@/components/ui';
import { FadeIn, ScaleIn } from '@/components/animations';
import { apiRequest, responseMessage } from '@/lib/api';
import { coversAmount, formatMoney } from '@/lib/money';
import { WALLET_CURRENCIES } from '@/lib/payments';
import { loginHref } from '@/lib/session';
import { useSession } from '@/lib/use-session';

interface InstantQuote {
  product: 'INSTANT';
  currency: string;
  catalogItemId: string;
  countryCode: string;
  countryName: string;
  appName: string;
  pricing: { breakdown: { subtotal: string; tax: string; taxPercent: string; total: string } };
}

interface RentalQuote {
  product: 'RENTAL';
  currency: string;
  providerNumberId: string;
  phoneE164: string;
  countryCode: string;
  registrationRequired: boolean;
  capabilities: { smsIn: boolean; voiceIn: boolean };
  monthly: { breakdown: { subtotal: string; tax: string; total: string } };
  setup: { breakdown: { subtotal: string; tax: string; total: string } } | null;
  firstPayment: { subtotal: string; tax: string; total: string };
  termMonths: number;
}

interface WalletSummary { currency: string; available: string; exists: boolean; }
interface WalletResponse {
  wallet: { available: string; reserved: string; version: number; exists: boolean };
  displayCurrency: string;
  displayAvailable: string;
  displayReserved: string;
}
interface CreatedOrder { id: string; orderNumber: string; status: string; total: string; currency: string; expiresAt: string | null; }
type LoadState = 'loading' | 'ready' | 'error' | 'missing';

function readCurrency(value: string | null): string {
  const candidate = value?.toUpperCase();
  return WALLET_CURRENCIES.includes(candidate as (typeof WALLET_CURRENCIES)[number]) ? candidate! : 'EUR';
}
function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'idem-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export default function CheckoutPage() {
  return (<Suspense fallback={<CheckoutFallback />}><CheckoutView /></Suspense>);
}

function CheckoutFallback() {
  return (
    <PublicShell>
      <main className="checkout-page" aria-busy="true">
        <Skeleton className="checkout-fallback-title" />
        <div className="checkout-layout"><Skeleton className="checkout-skeleton-main" /><Skeleton className="checkout-skeleton-side" /></div>
      </main>
    </PublicShell>
  );
}

function CheckoutView() {
  const params = useSearchParams();
  const session = useSession();
  const isRental = params.get('product') === 'rental';
  const item = (isRental ? params.get('number') : params.get('item'))?.trim() ?? '';
  const currency = readCurrency(params.get('currency'));

  const [instant, setInstant] = useState<InstantQuote | null>(null);
  const [rental, setRental] = useState<RentalQuote | null>(null);
  const [wallet, setWallet] = useState<WalletResponse | null>(null);
  const [state, setState] = useState<LoadState>(item ? 'loading' : 'missing');
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [idempotencyKey] = useState(makeIdempotencyKey);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [insufficient, setInsufficient] = useState(false);
  const [created, setCreated] = useState<CreatedOrder | null>(null);
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState<CreatedOrder | null>(null);
  const [payError, setPayError] = useState('');

  useEffect(() => {
    if (!item) { setState('missing'); return; }
    let active = true;
    setState('loading'); setError(''); setInstant(null); setRental(null);
    const url = isRental
      ? `/catalog/rental/quote?providerNumberId=${encodeURIComponent(item)}&currency=${currency}`
      : `/catalog/instant/quote?catalogItemId=${encodeURIComponent(item)}&currency=${currency}`;
    apiRequest(url)
      .then(async (response) => {
        if (!active) return;
        if (!response.ok) { setState('error'); setError(await responseMessage(response)); return; }
        const body = await response.json();
        if (!active) return;
        if (isRental) setRental(body as RentalQuote); else setInstant(body as InstantQuote);
        setState('ready');
      })
      .catch(() => { if (!active) return; setState('error'); setError('Impossible de retrouver cette sélection.'); });
    return () => { active = false; };
  }, [item, currency, reloadKey, isRental]);

  useEffect(() => {
    if (session.status !== 'authenticated') { setWallet(null); return; }
    let active = true;
    apiRequest(`/wallet?currency=${encodeURIComponent(currency)}`)
      .then(async (response) => {
        if (!active || !response.ok) return;
        const body = (await response.json()) as WalletResponse;
        if (!active) return;
        setWallet(body);
      }).catch(() => {});
    return () => { active = false; };
  }, [session.status, currency, reloadKey, created]);

  const backHref = isRental ? `/rent?currency=${encodeURIComponent(currency)}` : `/numbers?currency=${encodeURIComponent(currency)}`;
  const total = isRental ? (rental?.firstPayment.total ?? '0.00') : (instant?.pricing.breakdown.total ?? '0.00');
  const walletCovers = wallet ? coversAmount(wallet.displayAvailable, total) : false;
  const canSubmit = session.status === 'authenticated' && (isRental ? !!rental : !!instant) && !submitting && !created;


  async function payOrder() {
    if (!created || paying || paid) return;
    setPaying(true); setPayError('');
    try {
      const response = await apiRequest(`/orders/${encodeURIComponent(created.id)}/pay`, { method: 'POST' });
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        const message = typeof body.message === 'string' ? body.message : await responseMessage(response);
        setPayError(message || 'Impossible de payer la commande.');
        return;
      }
      setPaid({ id: String(body.id ?? created.id), orderNumber: String(body.orderNumber ?? created.orderNumber), status: String(body.status ?? 'PAID'), total: String(body.total ?? created.total), currency: String(body.currency ?? created.currency), expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : created.expiresAt });
    } catch {
      setPayError('Impossible de payer la commande. Vérifiez votre connexion.');
    } finally { setPaying(false); }
  }
  async function submitOrder() {
    if (submitting || created) return;
    if (!isRental && !instant) return;
    if (isRental && !rental) return;
    setSubmitting(true); setSubmitError(''); setInsufficient(false);
    try {
      const endpoint = isRental ? '/orders/rental' : '/orders/instant';
      const payload = isRental
        ? { providerNumberId: rental!.providerNumberId, currency: rental!.currency, expectedTotal: rental!.firstPayment.total, idempotencyKey }
        : { catalogItemId: instant!.catalogItemId, currency: instant!.currency, expectedTotal: instant!.pricing.breakdown.total, idempotencyKey };
      const response = await apiRequest(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        const message = typeof body.message === 'string' ? body.message : await responseMessage(response);
        const lowBalance = response.status === 409 && /solde/i.test(message);
        setInsufficient(lowBalance);
        setSubmitError(lowBalance
          ? 'Solde insuffisant pour acheter ce service. Rechargez votre portefeuille puis réessayez.'
          : message || 'Impossible de créer la commande.');
        return;
      }
      setCreated({ id: String(body.id ?? ''), orderNumber: String(body.orderNumber ?? ''), status: String(body.status ?? ''), total: String(body.total ?? total), currency: String(body.currency ?? currency), expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null });
    } catch {
      setSubmitError('Impossible de créer la commande. Vérifiez votre connexion et réessayez.');
    } finally { setSubmitting(false); }
  }

  const title = isRental ? (rental?.phoneE164 ?? 'Numéro') : (instant?.appName ?? 'Service');
  const subtitle = isRental ? `${rental?.countryCode ?? ''} · location mensuelle` : `${instant?.countryName ?? ''} · numéro temporaire`;
  const productLabel = isRental ? 'Location' : 'Instant';

  return (
    <PublicShell>
      <main className="checkout-page">
        <Link className="checkout-back" href={backHref}>← Retour au catalogue</Link>
        <h1>Votre sélection</h1>
        <p className="checkout-lede">Vérifiez le service et le prix calculé par le serveur avant de continuer.</p>

        {state === 'missing' ? (
          <EmptyState title="Aucun service sélectionné" description="Choisissez un service dans le catalogue pour préparer votre commande." action={<Link className="ui-button ui-button-primary" href={backHref}>Voir le catalogue</Link>} />
        ) : state === 'loading' ? (
          <div className="checkout-layout" aria-busy="true"><Skeleton className="checkout-skeleton-main" /><Skeleton className="checkout-skeleton-side" /></div>
        ) : state === 'error' || (!instant && !rental) ? (
          <div className="instant-error" role="alert">
            <p>{error || "Cette sélection n'est plus disponible."}</p>
            <div className="checkout-error-actions">
              <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>Réessayer</Button>
              <Link className="checkout-text-link" href={backHref}>Choisir un autre service</Link>
            </div>
          </div>
        ) : (
          <FadeIn className="checkout-layout" y={8}>
            <section className="checkout-summary" aria-labelledby="checkout-summary-title">
              <div className="checkout-summary-head">
                <div>
                  <h2 id="checkout-summary-title">{title}</h2>
                  <p>{subtitle}</p>
                </div>
                <Badge tone="brand">{productLabel}</Badge>
              </div>

              {isRental && rental ? (
                <>
                  <dl className="checkout-lines">
                    <div><dt>Mensualité HT</dt><dd>{formatMoney(rental.monthly.breakdown.subtotal, currency)}</dd></div>
                    <div><dt>TVA mensuelle</dt><dd>{formatMoney(rental.monthly.breakdown.tax, currency)}</dd></div>
                    {rental.setup ? <><div><dt>Frais d'activation HT</dt><dd>{formatMoney(rental.setup.breakdown.subtotal, currency)}</dd></div><div><dt>TVA activation</dt><dd>{formatMoney(rental.setup.breakdown.tax, currency)}</dd></div></> : null}
                    <div className="checkout-total"><dt>Premier paiement TTC</dt><dd>{formatMoney(rental.firstPayment.total, currency)}</dd></div>
                    <div><dt>Renouvellement mensuel TTC</dt><dd>{formatMoney(rental.monthly.breakdown.total, currency)}</dd></div>
                  </dl>
                  {rental.registrationRequired ? (
                    <div className="checkout-inline-alert" role="note">
                      <p><strong>Vérification d'identité requise pour ce numéro.</strong> Le numéro sera réservé maintenant, mais son activation pourra nécessiter des documents après paiement.</p>
                    </div>
                  ) : null}
                  <ul className="checkout-facts">
                    <li>Le montant du premier paiement est réservé dans votre portefeuille maintenant.</li>
                    <li>La réservation locale expire si la commande n'est pas payée à temps.</li>
                    <li>Aucune commande n'est lancée à cette étape.</li>
                  </ul>
                </>
              ) : instant ? (
                <>
                  <dl className="checkout-lines">
                    <div><dt>Prix du service</dt><dd>{formatMoney(instant.pricing.breakdown.subtotal, currency)}</dd></div>
                    <div><dt>TVA ({Number(instant.pricing.breakdown.taxPercent).toLocaleString('fr-FR')} %)</dt><dd>{formatMoney(instant.pricing.breakdown.tax, currency)}</dd></div>
                    <div className="checkout-total"><dt>Total TTC</dt><dd>{formatMoney(total, currency)}</dd></div>
                  </dl>
                  <ul className="checkout-facts">
                    <li>Le montant est réservé dans votre portefeuille, puis débité seulement si le code arrive.</li>
                    <li>Le numéro est temporaire : il expire après la réception du code.</li>
                    <li>Le prix affiché provient du serveur, jamais du navigateur.</li>
                  </ul>
                </>
              ) : null}

              {created ? (
                <ScaleIn className="checkout-success" delay={0.1} role="status" aria-live="polite">
                  <p className="checkout-success-title">{paid ? 'Commande payée' : 'Commande créée — fonds réservés'}</p>
                  <p>Commande <strong>{created.orderNumber}</strong> pour {formatMoney(created.total, created.currency)}. {paid ? 'Le paiement a été confirmé.' : 'Les fonds sont réservés dans votre portefeuille.'}</p>
                  {payError ? <div className="instant-error" role="alert"><p>{payError}</p></div> : null}
                  <div className="checkout-success-actions">
                    {!paid ? <Button variant="primary" size="sm" disabled={paying} onClick={() => void payOrder()}>{paying ? 'Paiement…' : 'Payer maintenant'}</Button> : null}
                    <Link className="ui-button ui-button-secondary" href={`/checkout/${encodeURIComponent(created.id)}`}>Voir la commande</Link>
                    {isRental && rental?.registrationRequired ? (
                      <Link className="ui-button ui-button-secondary" href={`/account/kyc?number=${encodeURIComponent(rental.providerNumberId)}`}>Documents de vérification</Link>
                    ) : null}
                    <Link className="ui-button ui-button-secondary" href="/account">Mon compte</Link>
                    <Link className="ui-button ui-button-secondary" href={backHref}>Choisir un autre service</Link>
                  </div>
                </ScaleIn>
              ) : null}
            </section>

            <aside className="checkout-side" aria-label="Paiement et portefeuille">
              <div className="checkout-wallet">
                <h2>Portefeuille {wallet?.displayCurrency ?? currency}</h2>
                {session.status === 'loading' ? <p className="checkout-muted">Chargement du solde…</p> : session.status === 'anonymous' ? (
                  <>
                    <p className="checkout-muted">Connectez-vous pour voir votre solde et continuer.</p>
                    <Link className="ui-button ui-button-primary ui-button-full" href={loginHref(`/checkout?${isRental ? `product=rental&number=${encodeURIComponent(item)}` : `item=${encodeURIComponent(item)}`}&currency=${encodeURIComponent(currency)}`)}>Se connecter</Link>
                  </>
                ) : (
                  <>
                    <p className="checkout-balance"><span>Disponible</span><strong>{wallet ? formatMoney(wallet.displayAvailable, wallet.displayCurrency) : '—'}</strong></p>
                    <p className={walletCovers ? 'checkout-cover ok' : 'checkout-cover'}>{walletCovers ? 'Votre solde couvre ce montant.' : 'Solde insuffisant pour ce montant. Rechargez votre portefeuille pour continuer.'}</p>
                    <Link className="ui-button ui-button-secondary ui-button-full" href={`/account/wallet?currency=${encodeURIComponent(currency)}`}>{walletCovers ? 'Voir mon portefeuille' : 'Recharger mon portefeuille'}</Link>
                  </>
                )}
              </div>

              {!created ? (
                <div className="checkout-action">
                  {submitError ? (
                    <div className={insufficient ? 'checkout-inline-alert' : 'instant-error'} role="alert">
                      <p>{submitError}</p>
                      {insufficient ? <Link className="ui-button ui-button-primary ui-button-full" href={`/account/wallet?currency=${encodeURIComponent(currency)}`}>Recharger mon portefeuille</Link> : null}
                    </div>
                  ) : null}
                  <Button variant="primary" size="lg" className="ui-button-full" disabled={!canSubmit} onClick={() => void submitOrder()}>
                    {submitting ? 'Traitement en cours…' : (isRental ? 'Acheter ce numéro' : 'Acheter et créer la commande')}
                  </Button>
                  <p className="checkout-muted">{session.status === 'authenticated' ? "Le montant sera débité de votre portefeuille. Aucune commande n'est lancée à cette étape." : 'Connectez-vous pour acheter ce service.'}</p>
                </div>
              ) : (
                <div className="checkout-notice"><strong>Réservation enregistrée</strong><p>Votre commande est en attente de paiement. {isRental ? "L'activation du numéro se fera après paiement." : 'Le débit final sera effectué uniquement après réception du code.'}</p></div>
              )}

              <Link className="checkout-text-link" href={backHref}>Choisir un autre service</Link>
            </aside>
          </FadeIn>
        )}
      </main>
    </PublicShell>
  );
}

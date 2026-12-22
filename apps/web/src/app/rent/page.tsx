'use client';

import Link from 'next/link';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { PublicShell } from '@/components/shells/public-shell';
import { Badge, Button, EmptyState, Sheet, Skeleton } from '@/components/ui';
import { FadeIn, StaggerItem, StaggerList } from '@/components/animations';
import { apiRequest, responseMessage } from '@/lib/api';
import { formatMoney } from '@/lib/money';
import { WALLET_CURRENCIES } from '@/lib/payments';
import { loginHref } from '@/lib/session';
import { useSession } from '@/lib/use-session';

// ---------------------------------------------------------------------------
// Types matching the backend RentalCatalogService
// ---------------------------------------------------------------------------

interface RentalCountrySummary {
  countryCode: string;
  countryName: string;
  numberCount: number;
  fromMonthly: string;
  currency: string;
}

interface RentalPricing {
  monthly: { subtotal: string; tax: string; total: string };
  setup: { subtotal: string; tax: string; total: string } | null;
  firstPayment: { subtotal: string; tax: string; total: string };
  currency: string;
  termMonths: number;
}

interface RentalNumber {
  id: string;
  phoneE164: string;
  countryCode: string;
  capabilities: { smsIn: boolean; voiceIn: boolean };
  registrationRequired: boolean;
  pricing: RentalPricing;
}

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

function readCurrency(value: string | null): string {
  const c = value?.toUpperCase();
  return WALLET_CURRENCIES.includes(c as typeof WALLET_CURRENCIES[number]) ? c! : 'EUR';
}

function readCountry(value: string | null): string | null {
  const c = value?.trim().toUpperCase();
  return c && /^[A-Z]{2}$/.test(c) ? c : null;
}

// ---------------------------------------------------------------------------
// Page shell
// ---------------------------------------------------------------------------

export default function RentPage() {
  return (
    <Suspense fallback={<RentFallback />}>
      <RentView />
    </Suspense>
  );
}

function RentFallback() {
  return (
    <PublicShell>
      <main className="rent-page" aria-busy="true">
        <Skeleton className="instant-fallback-hero" />
        <Skeleton className="instant-fallback-browser" />
      </main>
    </PublicShell>
  );
}

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------

function RentView() {
  const params = useSearchParams();
  const session = useSession();

  const [currency, setCurrency] = useState(() => readCurrency(params.get('currency')));
  const [countries, setCountries] = useState<RentalCountrySummary[]>([]);
  const [countriesState, setCountriesState] = useState<LoadState>('loading');
  const [country, setCountry] = useState<string | null>(() => readCountry(params.get('country')));
  const [numbers, setNumbers] = useState<RentalNumber[]>([]);
  const [numbersState, setNumbersState] = useState<LoadState>('idle');
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('number'));
  const [reloadKey, setReloadKey] = useState(0);
  const [narrow, setNarrow] = useState(false);
  const railRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 719px)');
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  // Scroll the active country chip into view on deep links.
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !country) return;
    const chip = rail.querySelector<HTMLElement>(`[data-country="${country}"]`);
    if (!chip) return;
    rail.scrollTo({ left: Math.max(0, chip.offsetLeft - 12), behavior: 'auto' });
  }, [country, countries]);

  // Load country list whenever currency changes.
  useEffect(() => {
    let active = true;
    setCountriesState('loading');
    setError('');
    apiRequest(`/catalog/rental/countries?currency=${encodeURIComponent(currency)}&type=MOBILE`)
      .then(async (res) => {
        if (!active) return;
        if (!res.ok) {
          setCountriesState('error');
          setError(await responseMessage(res));
          return;
        }
        const body = await res.json() as { countries: RentalCountrySummary[] };
        if (!active) return;
        setCountries(body.countries);
        setCountriesState('ready');
        setCountry((current) => {
          if (current && body.countries.some((c) => c.countryCode === current)) return current;
          return body.countries[0]?.countryCode ?? null;
        });
      })
      .catch(() => {
        if (!active) return;
        setCountriesState('error');
        setError('Impossible de charger les pays disponibles.');
      });
    return () => { active = false; };
  }, [currency, reloadKey]);

  // Load numbers when country changes.
  useEffect(() => {
    if (!country) {
      setNumbers([]);
      setNumbersState('idle');
      return;
    }
    let active = true;
    setNumbersState('loading');
    setError('');
    apiRequest(`/catalog/rental/numbers?country=${encodeURIComponent(country)}&currency=${encodeURIComponent(currency)}&type=MOBILE`)
      .then(async (res) => {
        if (!active) return;
        if (res.status === 404) { setNumbers([]); setNumbersState('ready'); return; }
        if (!res.ok) { setNumbersState('error'); setError(await responseMessage(res)); return; }
        const body = await res.json() as { numbers: RentalNumber[] };
        if (!active) return;
        setNumbers(body.numbers);
        setNumbersState('ready');
      })
      .catch(() => {
        if (!active) return;
        setNumbersState('error');
        setError('Impossible de charger les numéros pour ce pays.');
      });
    return () => { active = false; };
  }, [country, currency, reloadKey]);

  const selectedCountry = countries.find((c) => c.countryCode === country) ?? null;
  const selected = numbers.find((n) => n.id === selectedId) ?? null;

  // Sort: numbers with SMS first, then by monthly price.
  const sortedNumbers = useMemo(
    () => [...numbers].sort((a, b) => {
      if (a.capabilities.smsIn !== b.capabilities.smsIn) return a.capabilities.smsIn ? -1 : 1;
      return 0;
    }),
    [numbers],
  );

  const loading = countriesState === 'loading' || numbersState === 'loading';
  const failed = countriesState === 'error' || numbersState === 'error';

  return (
    <PublicShell>
      <main className="rent-page">

        {/* ── Hero ── */}
        <section className="rent-hero" aria-labelledby="rent-title">
          <div className="rent-hero-copy">
            <h1 id="rent-title">Louez un numéro.<br /><em>Pour l'inbound SMS.</em></h1>
            <p className="instant-hero-line">Numéros mobiles DIDWW · facturation mensuelle</p>
            <p className="instant-hero-lede">
              Un numéro dédié que vous gardez le temps voulu. Recevez des SMS de vérification,
              de notifications ou de n'importe quel service. Résiliez à tout moment.
            </p>
            <p className="instant-hero-footnote">
              <span className="pulse-dot" aria-hidden="true" />
              Inventaire publié uniquement après confirmation des capacités par le fournisseur.
            </p>
          </div>

          <aside className="instant-receipt rent-receipt" aria-label="Le principe en trois étapes">
            <div className="instant-receipt-head">
              <span className="instant-receipt-mark" aria-hidden="true">V</span>
              <span>VNumber Rent</span>
              <Badge tone="brand">Mensuel</Badge>
            </div>
            <ol className="instant-receipt-steps">
              <li>
                <span className="instant-receipt-step">01</span>
                <div><strong>Choisissez</strong><small>Un pays et un numéro mobile disponible.</small></div>
              </li>
              <li>
                <span className="instant-receipt-step">02</span>
                <div><strong>Activez</strong><small>Première mensualité débitée à l'activation.</small></div>
              </li>
              <li>
                <span className="instant-receipt-step">03</span>
                <div><strong>Renouvelez ou résiliez</strong><small>Renouvellement automatique chaque mois.</small></div>
              </li>
            </ol>
            <div className="instant-receipt-total">
              <span>Engagement</span>
              <strong>Aucun</strong>
            </div>
            <p className="instant-receipt-note">Résiliation possible avant la prochaine échéance. Prix affiché = prix prélevé.</p>
          </aside>
        </section>

        {/* ── Browser ── */}
        <section className="instant-browser rent-browser" aria-labelledby="rent-browse-title">
          <div className="instant-toolbar">
            <div className="instant-toolbar-head">
              <h2 id="rent-browse-title">Numéros disponibles</h2>
              <div className="instant-currency" role="group" aria-label="Devise d'affichage">
                {WALLET_CURRENCIES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="instant-currency-btn"
                    aria-pressed={currency === item}
                    onClick={() => setCurrency(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>

            {/* Country rail */}
            <div className="instant-country-rail" role="group" aria-label="Pays" ref={railRef}>
              {countriesState === 'loading'
                ? [0, 1, 2].map((i) => <Skeleton key={i} className="instant-country-skeleton" />)
                : countries.map((item) => (
                    <button
                      key={item.countryCode}
                      type="button"
                      className="instant-country-chip"
                      data-country={item.countryCode}
                      aria-pressed={country === item.countryCode}
                      onClick={() => setCountry(item.countryCode)}
                    >
                      <span className="instant-country-code" aria-hidden="true">{item.countryCode}</span>
                      <span className="instant-country-text">
                        <strong>{item.countryName}</strong>
                        <small>
                          dès {formatMoney(item.fromMonthly, item.currency)}/mois
                          {' · '}{item.numberCount} n°
                        </small>
                      </span>
                    </button>
                  ))}
            </div>
          </div>

          {/* Results grid */}
          <div className="instant-results rent-results" aria-live="polite">
            <div className="instant-results-head">
              <h3>
                {selectedCountry ? selectedCountry.countryName : 'Numéros disponibles'}
                {selectedCountry && <span> · {sortedNumbers.length} numéro{sortedNumbers.length > 1 ? 's' : ''}</span>}
              </h3>
              <span className="instant-results-currency">Prix TTC en {currency}/mois</span>
            </div>

            {failed ? (
              <div className="instant-error" role="alert">
                <p>{error || 'Le catalogue est momentanément indisponible.'}</p>
                <Button variant="secondary" size="sm" onClick={() => setReloadKey((k) => k + 1)}>Réessayer</Button>
              </div>
            ) : loading ? (
              <div className="rent-grid" aria-hidden="true">
                {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="rent-number-skeleton" />)}
              </div>
            ) : countriesState === 'ready' && countries.length === 0 ? (
              <EmptyState
                title="Aucun pays disponible pour le moment"
                description="L'inventaire est publié après validation du fournisseur et des règles tarifaires. Revenez bientôt."
              />
            ) : numbers.length === 0 ? (
              <EmptyState
                title={`Aucun numéro disponible en ${currency}`}
                description="Essayez une autre devise ou un autre pays. Seuls les numéros confirmés et tarifés sont affichés."
              />
            ) : (
              <StaggerList className="rent-grid">
                {sortedNumbers.map((item) => (
                  <StaggerItem key={item.id}>
                    <button type="button" className="rent-number-card" onClick={() => setSelectedId(item.id)}>
                      <span className="rent-number-top">
                        <span className="rent-number-phone">{item.phoneE164}</span>
                        <span className="rent-number-arrow" aria-hidden="true">↗</span>
                      </span>
                      <span className="rent-number-caps">
                        {item.capabilities.smsIn
                          ? <Badge tone="success">SMS entrant</Badge>
                          : <Badge tone="neutral">Sans SMS</Badge>}
                        {item.capabilities.voiceIn && <Badge tone="neutral">Voix entrante</Badge>}
                        {item.registrationRequired && <Badge tone="warning">Vérification requise</Badge>}
                      </span>
                      <span className="rent-number-price">
                        <strong>{formatMoney(item.pricing.monthly.total, item.pricing.currency)}</strong>
                        <small>/mois TTC</small>
                      </span>
                    </button>
                  </StaggerItem>
                ))}
              </StaggerList>
            )}
          </div>
        </section>

        {/* ── Promise strip ── */}
        <section className="instant-promise" aria-label="Engagements VNumber Rent">
          <div>
            <strong>Numéro mobile DIDWW</strong>
            <p>Seuls les numéros confirmés par le fournisseur comme mobiles avec inbound SMS sont proposés à la vente.</p>
          </div>
          <div>
            <strong>Pas d'engagement</strong>
            <p>Résiliez avant la prochaine échéance. Le numéro est libéré à la fin de la période payée.</p>
          </div>
          <div>
            <strong>Prix serveur</strong>
            <p>Le montant est calculé côté serveur à partir du tarif fournisseur et du taux de change appliqué.</p>
          </div>
        </section>
      </main>

      {/* ── Detail sheet ── */}
      <Sheet
        open={selected !== null}
        onClose={() => setSelectedId(null)}
        side={narrow ? 'bottom' : 'right'}
        title={selected ? selected.phoneE164 : 'Numéro locatif'}
        description={selected ? `${selected.countryCode} · numéro mobile` : undefined}
        footer={selected ? (
          <NumberActions
            number={selected}
            currency={currency}
            sessionStatus={session.status}
          />
        ) : undefined}
      >
        {selected && <NumberDetail number={selected} currency={currency} />}
      </Sheet>
    </PublicShell>
  );
}

// ---------------------------------------------------------------------------
// Sheet body
// ---------------------------------------------------------------------------

function NumberDetail({ number, currency }: { number: RentalNumber; currency: string }) {
  const { pricing } = number;
  return (
    <div className="rent-sheet">
      {/* Capabilities */}
      <div className="rent-sheet-caps">
        <h3>Capacités</h3>
        <ul className="rent-sheet-caps-list">
          <li>
            <span>SMS entrant</span>
            <Badge tone={number.capabilities.smsIn ? 'success' : 'neutral'}>
              {number.capabilities.smsIn ? 'Confirmé' : 'Non disponible'}
            </Badge>
          </li>
          <li>
            <span>Voix entrante</span>
            <Badge tone={number.capabilities.voiceIn ? 'success' : 'neutral'}>
              {number.capabilities.voiceIn ? 'Confirmé' : 'Non disponible'}
            </Badge>
          </li>
          {number.registrationRequired && (
            <li>
              <span>Vérification d'identité</span>
              <Badge tone="warning">Requise pour ce numéro</Badge>
            </li>
          )}
        </ul>
        {!number.capabilities.smsIn && (
          <p className="rent-sheet-warning">
            Ce numéro ne confirme pas la réception de SMS. Vérifiez vos besoins avant de réserver.
          </p>
        )}
      </div>

      {/* Pricing breakdown */}
      <div className="rent-sheet-pricing">
        <h3>Tarif</h3>
        <dl className="instant-sheet-lines">
          <div>
            <dt>Mensualité HT</dt>
            <dd>{formatMoney(pricing.monthly.subtotal, currency)}</dd>
          </div>
          <div>
            <dt>TVA</dt>
            <dd>{formatMoney(pricing.monthly.tax, currency)}</dd>
          </div>
          {pricing.setup && (
            <>
              <div><dt>Frais d'activation HT</dt><dd>{formatMoney(pricing.setup.subtotal, currency)}</dd></div>
              <div><dt>TVA activation</dt><dd>{formatMoney(pricing.setup.tax, currency)}</dd></div>
            </>
          )}
          <div className="instant-sheet-total">
            <dt>Premier paiement TTC</dt>
            <dd>{formatMoney(pricing.firstPayment.total, currency)}</dd>
          </div>
          <div>
            <dt>Renouvellement mensuel TTC</dt>
            <dd>{formatMoney(pricing.monthly.total, currency)}</dd>
          </div>
        </dl>
      </div>

      {/* How it works */}
      <div className="rent-sheet-steps">
        <strong>Ensuite</strong>
        <ol>
          <li>Vous créez ou retrouvez votre compte VNumber.</li>
          <li>Le premier paiement est prélevé sur votre portefeuille à l'activation.</li>
          {number.registrationRequired && (
            <li>Une vérification d'identité est demandée par le fournisseur pour ce numéro.</li>
          )}
          <li>Le numéro est renouvelé automatiquement chaque mois jusqu'à résiliation.</li>
        </ol>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sheet actions
// ---------------------------------------------------------------------------

function NumberActions({
  number,
  currency,
  sessionStatus,
}: {
  number: RentalNumber;
  currency: string;
  sessionStatus: 'loading' | 'anonymous' | 'authenticated';
}) {
  const checkoutPath = `/checkout?product=rental&number=${encodeURIComponent(number.id)}&currency=${encodeURIComponent(currency)}`;

  if (sessionStatus === 'loading') {
    return <Button variant="primary" loading>Chargement</Button>;
  }
  if (sessionStatus === 'anonymous') {
    return (
      <div className="instant-sheet-actions">
        <Link className="ui-button ui-button-primary" href={loginHref(checkoutPath)}>
          Se connecter pour réserver
        </Link>
        <Link className="instant-sheet-secondary" href="/register">Créer un compte</Link>
      </div>
    );
  }
  return (
    <div className="instant-sheet-actions">
      <Link className="ui-button ui-button-primary" href={checkoutPath}>
        Vérifier et réserver
      </Link>
      <Link className="instant-sheet-secondary" href={`/account/wallet?currency=${encodeURIComponent(currency)}`}>
        Voir mon portefeuille
      </Link>
    </div>
  );
}

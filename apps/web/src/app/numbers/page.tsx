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

interface CountrySummary {
  countryCode: string;
  countryName: string;
  serviceCount: number;
  fromTotal: string;
  currency: string;
}

interface ServiceSummary {
  id: string;
  appName: string;
  countryCode: string;
  countryName: string;
  available: boolean;
  price: { subtotal: string; tax: string; total: string; currency: string };
}

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

const CURRENCY_LABEL: Record<string, string> = { EUR: 'EUR', XAF: 'XAF', USD: 'USD' };

function money(amount: string, currency: string): string {
  return formatMoney(amount, currency);
}

function readCurrency(value: string | null): string {
  const candidate = value?.toUpperCase();
  return WALLET_CURRENCIES.includes(candidate as typeof WALLET_CURRENCIES[number]) ? candidate! : 'EUR';
}

function readCountry(value: string | null): string | null {
  const candidate = value?.trim().toUpperCase();
  return candidate && /^[A-Z]{2}$/.test(candidate) ? candidate : null;
}

export default function NumbersPage() {
  return (
    <Suspense fallback={<CatalogueFallback />}>
      <NumbersView />
    </Suspense>
  );
}

function CatalogueFallback() {
  return (
    <PublicShell>
      <main className="instant-page" aria-busy="true">
        <Skeleton className="instant-fallback-hero" />
        <Skeleton className="instant-fallback-browser" />
      </main>
    </PublicShell>
  );
}

function NumbersView() {
  const params = useSearchParams();
  const session = useSession();

  const [currency, setCurrency] = useState(() => readCurrency(params.get('currency')));
  const [countries, setCountries] = useState<CountrySummary[]>([]);
  const [countriesState, setCountriesState] = useState<LoadState>('loading');
  const [country, setCountry] = useState<string | null>(() => readCountry(params.get('country')));
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [servicesState, setServicesState] = useState<LoadState>('idle');
  const [error, setError] = useState('');
  const [query, setQuery] = useState(() => params.get('q') ?? '');
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('item'));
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

  // Keep the active country visible in the horizontal rail, including on a
  // deep link from the review step or after returning from login.
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !country) return;
    const chip = rail.querySelector<HTMLElement>(`[data-country="${country}"]`);
    if (!chip) return;
    rail.scrollTo({ left: Math.max(0, chip.offsetLeft - 12), behavior: 'auto' });
  }, [country, countries]);

  useEffect(() => {
    let active = true;
    setCountriesState('loading');
    setError('');
    apiRequest(`/catalog/instant/countries?currency=${currency}`)
      .then(async (response) => {
        if (!active) return;
        if (!response.ok) {
          setCountriesState('error');
          setError(await responseMessage(response));
          return;
        }
        const body = await response.json() as { countries: CountrySummary[] };
        if (!active) return;
        setCountries(body.countries);
        setCountriesState('ready');
        setCountry((current) => {
          if (current && body.countries.some((item) => item.countryCode === current)) return current;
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

  useEffect(() => {
    if (!country) {
      setServices([]);
      setServicesState('idle');
      return;
    }
    let active = true;
    setServicesState('loading');
    setError('');
    apiRequest(`/catalog/instant/services?country=${country}&currency=${currency}`)
      .then(async (response) => {
        if (!active) return;
        if (response.status === 404) {
          setServices([]);
          setServicesState('ready');
          return;
        }
        if (!response.ok) {
          setServicesState('error');
          setError(await responseMessage(response));
          return;
        }
        const body = await response.json() as { services: ServiceSummary[] };
        if (!active) return;
        setServices(body.services);
        setServicesState('ready');
      })
      .catch(() => {
        if (!active) return;
        setServicesState('error');
        setError('Impossible de charger les services de ce pays.');
      });
    return () => { active = false; };
  }, [country, currency, reloadKey]);

  const selectedCountry = countries.find((item) => item.countryCode === country) ?? null;
  const selected = services.find((item) => item.id === selectedId) ?? null;
  const visibleServices = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('fr');
    if (!needle) return services;
    return services.filter((item) => item.appName.toLocaleLowerCase('fr').includes(needle));
  }, [services, query]);

  const loading = countriesState === 'loading' || servicesState === 'loading';
  const failed = countriesState === 'error' || servicesState === 'error';

  return (
    <PublicShell>
      <main className="instant-page">
        <section className="instant-hero" aria-labelledby="instant-title">
          <div className="instant-hero-copy">
            <h1 id="instant-title">Recevez votre code.<br /><em>Sans donner votre numéro.</em></h1>
            <p className="instant-hero-line">Numéros temporaires · paiement à l’usage</p>
            <p className="instant-hero-lede">
              Un numéro pour un seul service, le temps de recevoir un SMS de vérification.
              Vous ne payez que si le code arrive.
            </p>
            <p className="instant-hero-footnote">
              <span className="pulse-dot" aria-hidden="true" />
              Disponibilités publiées uniquement lorsque le fournisseur les confirme.
            </p>
          </div>

          <aside className="instant-receipt" aria-label="Le principe en trois étapes">
            <div className="instant-receipt-head">
              <span className="instant-receipt-mark" aria-hidden="true">V</span>
              <span>VNumber Instant</span>
              <Badge tone="warning">À l’usage</Badge>
            </div>
            <ol className="instant-receipt-steps">
              <li>
                <span className="instant-receipt-step">01</span>
                <div><strong>Choisissez</strong><small>Un pays, puis un service.</small></div>
              </li>
              <li>
                <span className="instant-receipt-step">02</span>
                <div><strong>Recevez</strong><small>Un numéro temporaire et son code.</small></div>
              </li>
              <li>
                <span className="instant-receipt-step">03</span>
                <div><strong>Payez si le code arrive</strong><small>Sinon, la réservation est libérée.</small></div>
              </li>
            </ol>
            <div className="instant-receipt-total">
              <span>Abonnement</span>
              <strong>Aucun</strong>
            </div>
            <p className="instant-receipt-note">Aucun engagement. Le prix affiché est le prix payé, dans votre devise.</p>
          </aside>
        </section>

        <section className="instant-browser" aria-labelledby="instant-browse-title">
          <div className="instant-toolbar">
            <div className="instant-toolbar-head">
              <h2 id="instant-browse-title">Choisissez votre service</h2>
              <div className="instant-currency" role="group" aria-label="Devise d’affichage">
                {WALLET_CURRENCIES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="instant-currency-btn"
                    aria-pressed={currency === item}
                    onClick={() => setCurrency(item)}
                  >
                    {CURRENCY_LABEL[item] ?? item}
                  </button>
                ))}
              </div>
            </div>

            <div className="instant-search">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <circle cx="11" cy="11" r="6.5" />
                <path d="m16 16 4.5 4.5" />
              </svg>
              <label className="visually-hidden" htmlFor="instant-search-input">Rechercher une application</label>
              <input
                id="instant-search-input"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Rechercher une application…"
                autoComplete="off"
              />
              {query ? (
                <button type="button" className="instant-search-clear" onClick={() => setQuery('')} aria-label="Effacer la recherche">×</button>
              ) : null}
            </div>

            <div className="instant-country-rail" role="group" aria-label="Pays" ref={railRef}>
              {countriesState === 'loading'
                ? [0, 1, 2].map((index) => <Skeleton key={index} className="instant-country-skeleton" />)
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
                        <small>{money(item.fromTotal, item.currency)} · {item.serviceCount} service{item.serviceCount > 1 ? 's' : ''}</small>
                      </span>
                    </button>
                  ))}
            </div>
          </div>

          <div className="instant-results" aria-live="polite">
            <div className="instant-results-head">
              <h3>
                {selectedCountry ? selectedCountry.countryName : 'Services disponibles'}
                {selectedCountry ? <span> · {visibleServices.length} service{visibleServices.length > 1 ? 's' : ''}</span> : null}
              </h3>
              <span className="instant-results-currency">Prix TTC en {currency}</span>
            </div>

            {failed ? (
              <div className="instant-error" role="alert">
                <p>{error || 'Le catalogue est momentanément indisponible.'}</p>
                <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>Réessayer</Button>
              </div>
            ) : loading ? (
              <div className="instant-grid" aria-hidden="true">
                {[0, 1, 2, 3, 4, 5].map((index) => <Skeleton key={index} className="instant-service-skeleton" />)}
              </div>
            ) : countriesState === 'ready' && countries.length === 0 ? (
              <EmptyState
                title="Aucun pays disponible pour le moment"
                description="Les marchés sont publiés après validation du fournisseur et des prix. Revenez bientôt."
              />
            ) : services.length === 0 ? (
              <EmptyState
                title={`Aucun service en ${currency}`}
                description="Essayez une autre devise ou un autre pays. Seuls les services confirmés et tarifés sont affichés."
              />
            ) : visibleServices.length === 0 ? (
              <EmptyState
                title={`Aucun service pour « ${query.trim()} »`}
                description="Vérifiez l’orthographe ou effacez la recherche pour voir tous les services de ce pays."
                action={<Button variant="secondary" size="sm" onClick={() => setQuery('')}>Effacer la recherche</Button>}
              />
            ) : (
              <StaggerList className="instant-grid">
                {visibleServices.map((item) => (
                  <StaggerItem key={item.id}>
                    <button type="button" className="instant-service" onClick={() => setSelectedId(item.id)}>
                      <span className="instant-service-top">
                        <span className="instant-service-name">{item.appName}</span>
                        <span className="instant-service-arrow" aria-hidden="true">↗</span>
                      </span>
                      <span className="instant-service-meta">{item.countryName} · numéro temporaire</span>
                      <span className="instant-service-price">
                        <strong>{money(item.price.total, item.price.currency)}</strong>
                        <small>TTC</small>
                      </span>
                      <span className="instant-service-note">Payez seulement si le code arrive</span>
                    </button>
                  </StaggerItem>
                ))}
              </StaggerList>
            )}
          </div>
        </section>

        <section className="instant-promise" aria-label="Engagements VNumber Instant">
          <div>
            <strong>Un numéro, un service</strong>
            <p>Le numéro sert à recevoir un code de vérification. Il n’est pas partagé avec un autre client.</p>
          </div>
          <div>
            <strong>Pas de code, pas de frais</strong>
            <p>Si aucun SMS n’arrive avant l’expiration, la réservation est libérée et le montant réservé est rendu.</p>
          </div>
          <div>
            <strong>Prix serveur</strong>
            <p>Le montant est calculé sur nos serveurs à partir du tarif du fournisseur et du taux de change appliqué.</p>
          </div>
        </section>
      </main>

      <Sheet
        open={selected !== null}
        onClose={() => setSelectedId(null)}
        side={narrow ? 'bottom' : 'right'}
        title={selected ? selected.appName : 'Service'}
        description={selected ? `${selected.countryName} · numéro temporaire` : undefined}
        footer={selected ? (
          <ServiceActions
            service={selected}
            currency={currency}
            sessionStatus={session.status}
          />
        ) : undefined}
      >
        {selected ? (
          <div className="instant-sheet">
            <dl className="instant-sheet-lines">
              <div><dt>Prix du service</dt><dd>{money(selected.price.subtotal, selected.price.currency)}</dd></div>
              <div><dt>TVA</dt><dd>{money(selected.price.tax, selected.price.currency)}</dd></div>
              <div className="instant-sheet-total"><dt>Total TTC</dt><dd>{money(selected.price.total, selected.price.currency)}</dd></div>
            </dl>
            <div className="instant-sheet-steps">
              <strong>Ensuite</strong>
              <ol>
                <li>Vous créez ou retrouvez votre compte VNumber.</li>
                <li>Le montant est réservé dans votre portefeuille, pas encore débité.</li>
                <li>Le numéro reçoit le code. Vous le lisez dans votre espace, puis le montant est débité.</li>
              </ol>
            </div>
            <p className="instant-sheet-note">
              Aucun code reçu avant l’expiration : la réservation est annulée et le montant rendu.
            </p>
          </div>
        ) : null}
      </Sheet>
    </PublicShell>
  );
}

function ServiceActions({ service, currency, sessionStatus }: {
  service: ServiceSummary;
  currency: string;
  sessionStatus: 'loading' | 'anonymous' | 'authenticated';
}) {
  if (sessionStatus === 'loading') {
    return <Button variant="primary" loading>Chargement</Button>;
  }
  if (sessionStatus === 'anonymous') {
    const checkoutPath = `/checkout?item=${encodeURIComponent(service.id)}&currency=${encodeURIComponent(currency)}`;
    return (
      <div className="instant-sheet-actions">
        <Link className="ui-button ui-button-primary" href={loginHref(checkoutPath)}>Se connecter pour commander</Link>
        <Link className="instant-sheet-secondary" href="/register">Créer un compte</Link>
      </div>
    );
  }
  return (
    <div className="instant-sheet-actions">
      <Link
        className="ui-button ui-button-primary"
        href={`/checkout?item=${encodeURIComponent(service.id)}&currency=${encodeURIComponent(currency)}`}
      >
        Vérifier ma commande
      </Link>
      <Link className="instant-sheet-secondary" href={`/account/wallet?currency=${encodeURIComponent(currency)}`}>
        Voir mon portefeuille
      </Link>
    </div>
  );
}

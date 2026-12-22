"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Badge, Button, Skeleton, Spinner } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { formatMoney } from "@/lib/money";
import { loginHref } from "@/lib/session";

type Order = {
  id:string; orderNumber:string; kind:string; status:string; currency:string; subtotal:string; tax:string; total:string;
  expiresAt:string|null; paidAt:string|null; fulfilledAt:string|null; createdAt:string;
  items:{id:string;description:string;quantity:number;unitAmount:string;totalAmount:string;currency:string}[];
  timeline:{id:string;fromStatus:string|null;toStatus:string;createdAt:string;detail:Record<string,unknown>}[];
  rental?: RentalInfo | null;
  invoice?: InvoiceInfo | null;
};
type RentalInfo = {
  status:string; price:string; setupAmount:string; currency:string; termMonths:number;
  periodStart:string|null; periodEnd:string|null; releaseAt:string|null; graceEndsAt:string|null;
  lastRenewedAt:string|null; lastRenewalError:string|null;
  cancelAtPeriodEnd:boolean; failureCode:string|null;
  phoneE164:string; capabilities:Record<string,unknown>; providerNumberId:string;
};
type InvoiceInfo = { id:string; invoiceNumber:string; status:string; total:string; currency:string; issuedAt:string };
type NotificationRow = { id:string; kind:string; title:string; body:string; readAt:string|null; createdAt:string };
type CodeStatus = {
  state:'pending'|'available'|'expired'|'unavailable';
  orderStatus:string;
  instantStatus:string|null;
  phoneE164:string|null;
  codeReceivedAt:string|null;
  codeExpiresAt:string|null;
};
type RevealedCode = { code:string; receivedAt:string; expiresAt:string; phoneE164:string|null };

const MASKED_CODE = '••• •••';

function tone(status:string): "success"|"warning"|"danger"|"neutral"|"brand" {
  if (status === "PAID" || status === "FULFILLED") return "success";
  if (status === "AWAITING_PAYMENT" || status === "FULFILLING" || status === "PROVISIONING") return "warning";
  if (status === "FAILED" || status === "CANCELLED" || status === "EXPIRED") return "danger";
  if (status === "REFUNDED") return "brand";
  return "neutral";
}

function rentalTone(status:string): "success"|"warning"|"danger"|"neutral"|"brand" {
  if (status === 'ACTIVE') return 'success';
  if (status === 'PROVISIONING' || status === 'PENDING_PAYMENT' || status === 'PENDING_DOCUMENTATION' || status === 'PAYMENT_DUE') return 'warning';
  if (status === 'FAILED' || status === 'SUSPENDED' || status === 'EXPIRED' || status === 'CANCELLED') return 'danger';
  return 'neutral';
}

function rentalLabel(status:string): string {
  switch (status) {
    case 'ACTIVE': return 'Actif';
    case 'PROVISIONING': return 'Activation…';
    case 'PENDING_DOCUMENTATION': return 'Documents requis';
    case 'PENDING_PAYMENT': return 'Paiement requis';
    case 'PAYMENT_DUE': return 'Paiement en attente';
    case 'FAILED': return 'Échec';
    case 'SUSPENDED': return 'Suspendu';
    case 'EXPIRED': return 'Expiré';
    case 'CANCELLED': return 'Annulé';
    case 'RELEASED': return 'Libéré';
    default: return status;
  }
}

function orderLabel(status:string): string {
  switch (status) {
    case 'AWAITING_PAYMENT': return 'En attente de paiement';
    case 'PAID': return 'Payée';
    case 'PROVISIONING': return 'En activation';
    case 'FULFILLED': return 'Terminée';
    case 'FAILED': return 'Échouée';
    case 'CANCELLED': return 'Annulée';
    case 'EXPIRED': return 'Expirée';
    case 'REFUNDED': return 'Remboursée';
    default: return status;
  }
}

function describeCapabilities(caps: Record<string, unknown>): string {
  const parts: string[] = [];
  const smsIn = caps.sms_in === true || caps.smsInbound === true;
  const voiceIn = caps.voice_in === true || caps.voiceInbound === true;
  if (smsIn) parts.push('SMS entrants');
  if (voiceIn) parts.push('Appels entrants');
  return parts.length ? parts.join(' · ') : 'Réception limitée';
}

function remainingLabel(expiresAt: string | null, now: number): string {
  if (!expiresAt) return '';
  const remaining = new Date(expiresAt).getTime() - now;
  if (remaining <= 0) return 'Expiré';
  const hours = Math.floor(remaining / 3_600_000);
  const minutes = Math.floor((remaining % 3_600_000) / 60_000);
  return hours > 0 ? `${hours} h ${String(minutes).padStart(2, '0')} min` : `${Math.max(minutes, 1)} min`;
}

export default function OrderDetailPage() {
  const params = useParams<{ orderId: string }>();
  const orderId = typeof params?.orderId === 'string' ? params.orderId : '';
  const router = useRouter();
  const [order, setOrder] = useState<Order | null>(null);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [codeStatus, setCodeStatus] = useState<CodeStatus | null>(null);
  const [revealed, setRevealed] = useState<RevealedCode | null>(null);
  const [codeBusy, setCodeBusy] = useState(false);
  const [codeError, setCodeError] = useState('');
  const [codeStatusError, setCodeStatusError] = useState('');
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [walletAvailable, setWalletAvailable] = useState<string | null>(null);
  const [rentalBusy, setRentalBusy] = useState('');
  const [rentalError, setRentalError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [unpaidCancelBusy, setUnpaidCancelBusy] = useState(false);
  const [unpaidCancelConfirm, setUnpaidCancelConfirm] = useState(false);
  const [unpaidCancelError, setUnpaidCancelError] = useState('');

  async function cancelUnpaidOrder() {
    setUnpaidCancelBusy(true);
    setUnpaidCancelError('');
    try {
      const res = await apiRequest(`/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });
      if (!res.ok) {
        setUnpaidCancelError(await responseMessage(res));
        return;
      }
      setUnpaidCancelConfirm(false);
      await load();
    } catch {
      setUnpaidCancelError('Impossible d’annuler la commande. Réessayez dans un instant.');
    } finally {
      setUnpaidCancelBusy(false);
    }
  }

  async function load() {
    if (!orderId) return;
    setLoading(true); setError('');
    try {
      const [oRes, nRes] = await Promise.all([
        apiRequest(`/orders/${encodeURIComponent(orderId)}`),
        apiRequest('/notifications'),
      ]);
      if (oRes.status === 401) return router.replace(loginHref(`/account/orders/${orderId}`, true));
      if (!oRes.ok) { setError(await responseMessage(oRes)); return; }
      const nextOrder = await oRes.json() as Order;
      setOrder(nextOrder);
      setRevealed(null); setCodeStatus(null); setCodeError(''); setCodeStatusError('');
      if (nextOrder.kind === 'INSTANT') {
        const cRes = await apiRequest(`/orders/${encodeURIComponent(orderId)}/code/status`);
        if (cRes.status === 401) return router.replace(loginHref(`/account/orders/${orderId}`, true));
        if (cRes.ok) setCodeStatus(await cRes.json() as CodeStatus);
        else setCodeStatusError(await responseMessage(cRes));
      }
      if (nextOrder.kind === 'RENTAL' && nextOrder.rental) {
        const wRes = await apiRequest(`/wallet?currency=${encodeURIComponent(nextOrder.currency)}`);
        if (wRes.ok) {
          const body = await wRes.json() as { wallet?: { available?: string } };
          setWalletAvailable(body.wallet?.available ?? null);
        } else {
          setWalletAvailable(null);
        }
        setConfirmCancel(false);
      }
      if (nRes.ok) {
        const body = await nRes.json() as { items: NotificationRow[] };
        const all = body.items ?? [];
        // show notifications related to this order (by orderNumber in body) or recent ones
        const related = all.filter((n) => orderId && (n.body.includes(orderId) || n.body.includes(nextOrder.orderNumber)));
        setNotifications((related.length ? related : all).slice(0, 8));
      }
    } catch { setError('Impossible de charger la commande.'); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, [orderId]);

  const codeExpiresAt = revealed?.expiresAt ?? codeStatus?.codeExpiresAt ?? null;

  useEffect(() => {
    if (!codeExpiresAt) return;
    const remaining = new Date(codeExpiresAt).getTime() - Date.now();
    if (remaining <= 0) {
      setRevealed((current) => (current ? null : current));
      setCodeStatus((current) => (current?.state === 'available' ? { ...current, state: 'expired' } : current));
      return;
    }
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(remaining, 30_000));
    return () => window.clearTimeout(timer);
  }, [codeExpiresAt, now]);

  // While the code is pending, refresh just the status so the page follows the
  // worker without resetting a code the customer has already revealed.
  useEffect(() => {
    if (codeStatus?.state !== 'pending' || !orderId) return;
    const timer = window.setInterval(() => {
      void apiRequest(`/orders/${encodeURIComponent(orderId)}/code/status`)
        .then(async (res) => { if (res.ok) setCodeStatus(await res.json() as CodeStatus); })
        .catch(() => undefined);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [codeStatus?.state, orderId]);

  // Follow rental provisioning without a manual refresh.
  useEffect(() => {
    if (order?.kind !== 'RENTAL') return;
    const status = order.rental?.status;
    if (status !== 'PROVISIONING' && status !== 'PENDING_DOCUMENTATION') return;
    const timer = window.setInterval(() => { void load(); }, 12_000);
    return () => window.clearInterval(timer);
  }, [order?.kind, order?.rental?.status, orderId]);

  async function rentalAction(path: 'cancel' | 'resume' | 'renew') {
    setRentalBusy(path); setRentalError('');
    try {
      const res = await apiRequest(`/orders/${encodeURIComponent(orderId)}/rental/${path}`, { method: 'POST' });
      if (!res.ok) { setRentalError(await responseMessage(res)); return; }
      setConfirmCancel(false);
      await load();
    } catch {
      setRentalError('Action impossible pour le moment. Réessayez.');
    } finally {
      setRentalBusy('');
    }
  }

  async function revealCode() {
    setCodeBusy(true); setCodeError('');
    try {
      const res = await apiRequest(`/orders/${encodeURIComponent(orderId)}/code`);
      if (!res.ok) { setCodeError(await responseMessage(res)); return; }
      setRevealed(await res.json() as RevealedCode);
      setNow(Date.now());
    } catch {
      setCodeError("Impossible d'afficher le code. Réessayez.");
    } finally {
      setCodeBusy(false);
    }
  }

  async function copyCode() {
    if (!revealed) return;
    try {
      await navigator.clipboard.writeText(revealed.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCodeError('Copie automatique indisponible. Sélectionnez le code pour le copier.');
    }
  }

  const codeExpired = codeStatus?.state === 'expired' || (codeExpiresAt ? new Date(codeExpiresAt).getTime() <= now : false);

  return (
    <CustomerShell active="orders">
      <section className="account-card">
        <p className="eyebrow"><Link href="/account/orders" style={{color:'inherit'}}>Mes commandes</Link></p>
        <h1>{order?.orderNumber ?? 'Commande'}</h1>
        <p className="auth-copy">Détail, statut réel et historique.</p>
      </section>

      {loading ? <section className="customer-dashboard-panel" style={{marginTop:'1rem'}}><Skeleton className="checkout-skeleton-main" /></section>
      : error || !order ? <section className="customer-dashboard-panel" style={{marginTop:'1rem'}} role="alert"><p className="admin-error">{error || 'Commande introuvable.'}</p><Button variant="secondary" size="sm" onClick={() => void load()}>Réessayer</Button></section>
      : (
        <section className="customer-dashboard" style={{marginTop:'1rem'}}>
          <div className="customer-dashboard-heading">
            <div>
              <p className="eyebrow">{order.kind === 'RENTAL' ? 'Location' : 'Instantané'}</p>
              <h2>{formatMoney(order.total, order.currency)}</h2>
            </div>
            <Badge tone={tone(order.status)}>{orderLabel(order.status)}</Badge>
          </div>

          {order.kind === 'INSTANT' ? (
            <p className="instant-code-hint"><Link href={`/instant-orders/${encodeURIComponent(order.id)}`}>Ouvrir le suivi en direct</Link></p>
          ) : null}
          {order.kind === 'INSTANT' ? (
            <section className="instant-code-panel" aria-live="polite">
              <div className="instant-code-head">
                <div>
                  <p className="eyebrow">Code reçu par SMS</p>
                  <h3>Votre code de vérification</h3>
                </div>
                <span className="instant-code-badge">Privé</span>
              </div>

              {codeStatus?.phoneE164 ? (
                <p className="instant-code-number">Numéro : <strong>{codeStatus.phoneE164}</strong></p>
              ) : null}

              {!codeStatus && codeStatusError ? (
                <>
                  <p className="admin-error" role="alert">{codeStatusError}</p>
                  <Button size="sm" variant="secondary" onClick={() => void load()}>Réessayer</Button>
                </>
              ) : !codeStatus ? (
                <p className="instant-code-hint"><Spinner size="sm" label="Chargement" /> Chargement de l’état du code…</p>
              ) : codeStatus.state === 'pending' ? (
                <>
                  <p className="instant-code-value instant-code-value-muted">{MASKED_CODE}</p>
                  <p className="instant-code-hint"><Spinner size="sm" label="En attente" /> En attente du SMS. Cette page se met à jour automatiquement.</p>
                </>
              ) : codeStatus.state === 'available' ? (
                <>
                  <p
                    className={`instant-code-value${revealed && !codeExpired ? '' : ' instant-code-value-muted'}`}
                    aria-label={revealed && !codeExpired ? 'Code de vérification' : 'Code masqué'}
                  >
                    {revealed && !codeExpired ? revealed.code : MASKED_CODE}
                  </p>
                  {codeExpired ? (
                    <p className="instant-code-hint">Ce code a expiré. Pour des raisons de sécurité, il a été supprimé et ne peut plus être affiché.</p>
                  ) : (
                    <>
                      {codeExpiresAt ? (
                        <p className="instant-code-hint">Supprimé définitivement dans {remainingLabel(codeExpiresAt, now)}.</p>
                      ) : null}
                    <div className="instant-code-actions">
                      {revealed ? (
                        <Button size="sm" variant="secondary" onClick={() => void copyCode()}>
                          {copied ? 'Copié' : 'Copier le code'}
                        </Button>
                      ) : (
                        <Button size="sm" loading={codeBusy} onClick={() => void revealCode()}>Afficher le code</Button>
                      )}
                      {revealed ? (
                        <Button size="sm" variant="ghost" onClick={() => setRevealed(null)}>Masquer</Button>
                      ) : null}
                    </div>
                    </>
                  )}
                </>
              ) : codeStatus.state === 'expired' ? (
                <p className="instant-code-hint">Ce code a expiré. Pour des raisons de sécurité, il a été supprimé et ne peut plus être affiché.</p>
              ) : (
                <p className="instant-code-hint">Aucun code ne sera reçu pour cette commande.</p>
              )}

              {codeError ? <p className="admin-error" role="alert">{codeError}</p> : null}
              <p className="instant-code-note">Visible uniquement par vous. Le code est chiffré et supprimé automatiquement 72 h après sa réception.</p>
            </section>
          ) : null}
          {order.kind === 'RENTAL' && order.rental ? (
            <section className="customer-dashboard-panel" style={{marginBottom:'1rem'}} aria-live="polite">
              <div className="customer-dashboard-heading">
                <div>
                  <p className="eyebrow">Votre numéro</p>
                  <h3>{order.rental.phoneE164}</h3>
                </div>
                <Badge tone={rentalTone(order.rental.status)}>{rentalLabel(order.rental.status)}</Badge>
              </div>
              <ul className="customer-data-list">
                <li><strong>Formule</strong><span>{formatMoney(order.rental.price, order.rental.currency)} / {order.rental.termMonths} mois{Number(order.rental.setupAmount) > 0 ? ` + ${formatMoney(order.rental.setupAmount, order.rental.currency)} de mise en service` : ''}</span></li>
                {order.rental.capabilities ? <li><strong>Capacités</strong><span>{describeCapabilities(order.rental.capabilities)}</span></li> : null}
                {order.rental.periodEnd ? <li><strong>Période payée</strong><span>{new Date(order.rental.periodStart ?? order.rental.periodEnd).toLocaleDateString('fr-FR')} → {new Date(order.rental.periodEnd).toLocaleDateString('fr-FR')}</span></li> : null}
                {order.rental.lastRenewedAt ? <li><strong>Dernier renouvellement</strong><span>{new Date(order.rental.lastRenewedAt).toLocaleDateString('fr-FR')}</span></li> : null}
                {order.invoice ? <li><strong>Facture</strong><span>{order.invoice.invoiceNumber} · {formatMoney(order.invoice.total, order.invoice.currency)} · <Link href={`/account/invoices/${encodeURIComponent(order.invoice.id)}`}>Voir</Link></span></li> : null}
              </ul>

              {order.rental.status === 'PENDING_DOCUMENTATION' ? (
                <p className="instant-code-hint">L’activation démarrera dès que votre vérification d’identité sera validée.{' '}
                  <Link href={`/account/kyc?number=${encodeURIComponent(order.rental.providerNumberId)}`}>Compléter mes documents</Link>
                </p>
              ) : order.rental.status === 'PROVISIONING' ? (
                <p className="instant-code-hint"><Spinner size="sm" label="Activation" /> Activation en cours chez notre partenaire. Cette page se met à jour automatiquement.</p>
              ) : order.rental.status === 'FAILED' ? (
                <p className="instant-code-hint">L’activation n’a pas abouti. Notre équipe a été notifiée et peut relancer l’opération.</p>
              ) : order.rental.status === 'RELEASED' ? (
                <p className="instant-code-hint">
                  Ce numéro a été libéré{order.rental.releaseAt ? ` le ${new Date(order.rental.releaseAt).toLocaleDateString('fr-FR')}` : ''}, après la fin de sa période payée.
                </p>
              ) : order.rental.status === 'PAYMENT_DUE' ? (
                <div className="checkout-notice" role="alert" style={{ marginTop: '0.75rem' }}>
                  <strong>Renouvellement en attente</strong>
                  <p>
                    Le prélèvement n’a pas pu être effectué (solde insuffisant). Rechargez votre portefeuille puis relancez le paiement pour conserver ce numéro.
                    {order.rental.graceEndsAt ? ` Récupération possible jusqu’au ${new Date(order.rental.graceEndsAt).toLocaleDateString('fr-FR')}.` : ''}
                  </p>
                  <div className="instant-code-actions">
                    <Link className="ui-button ui-button-primary ui-button-sm" href="/account/wallet">Recharger</Link>
                    <Button size="sm" variant="secondary" loading={rentalBusy === 'renew'} onClick={() => void rentalAction('renew')}>Relancer le paiement</Button>
                  </div>
                </div>
              ) : order.rental.status === 'ACTIVE' ? (
                <>
                  <p className="instant-code-hint">Votre numéro est actif. Les SMS entrants arrivent dans votre espace.</p>
                  {!order.rental.cancelAtPeriodEnd && walletAvailable !== null && Number(walletAvailable) < Number(order.rental.price) ? (
                    <div className="checkout-notice" role="status" style={{ marginTop: '0.75rem' }}>
                      <strong>Solde bientôt insuffisant</strong>
                      <p>
                        Il vous reste {formatMoney(walletAvailable, order.rental.currency)} pour un renouvellement à {formatMoney(order.rental.price, order.rental.currency)}.
                        Rechargez avant le {order.rental.periodEnd ? new Date(order.rental.periodEnd).toLocaleDateString('fr-FR') : 'prochain renouvellement'} pour éviter la suspension.
                      </p>
                      <Link className="ui-button ui-button-primary ui-button-sm" href="/account/wallet">Recharger mon portefeuille</Link>
                    </div>
                  ) : null}

                  {order.rental.cancelAtPeriodEnd ? (
                    <div style={{ marginTop: '0.75rem' }}>
                      <p className="instant-code-hint">
                        Résiliation programmée : le numéro sera libéré à la fin de la période payée{order.rental.periodEnd ? ` (${new Date(order.rental.periodEnd).toLocaleDateString('fr-FR')})` : ''}.
                      </p>
                      <Button size="sm" variant="secondary" loading={rentalBusy === 'resume'} onClick={() => void rentalAction('resume')}>Annuler la résiliation</Button>
                    </div>
                  ) : confirmCancel ? (
                    <div style={{ marginTop: '0.75rem' }}>
                      <p className="instant-code-hint">Confirmez-vous l’arrêt du renouvellement ? Le numéro restera actif jusqu’à la fin de la période déjà payée, puis sera libéré.</p>
                      <div className="instant-code-actions">
                        <Button size="sm" variant="danger" loading={rentalBusy === 'cancel'} onClick={() => void rentalAction('cancel')}>Confirmer la résiliation</Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(false)}>Annuler</Button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ marginTop: '0.75rem' }}>
                      <Button size="sm" variant="secondary" onClick={() => setConfirmCancel(true)}>Résilier en fin de période</Button>
                    </div>
                  )}
                </>
              ) : null}
              {order.rental.lastRenewalError && order.rental.status === 'PAYMENT_DUE' ? (
                <p className="instant-code-note">Dernière tentative : {order.rental.lastRenewalError === 'INSUFFICIENT_BALANCE' ? 'solde insuffisant' : order.rental.lastRenewalError}.</p>
              ) : null}
              {rentalError ? <p className="admin-error" role="alert">{rentalError}</p> : null}
            </section>
          ) : null}

          <div className="customer-dashboard-grid">
            <section className="customer-dashboard-panel">
              <h3>Reçu / résumé</h3>
              <ul className="customer-data-list">
                {order.items.map((it) => (
                  <li key={it.id}><strong>{it.description}</strong><span>{it.quantity} × {formatMoney(it.unitAmount, order.currency)} = {formatMoney(it.totalAmount, order.currency)}</span></li>
                ))}
                <li><strong>Sous-total</strong><span>{formatMoney(order.subtotal, order.currency)}</span></li>
                <li><strong>TVA</strong><span>{formatMoney(order.tax, order.currency)}</span></li>
                <li><strong>Total TTC</strong><span>{formatMoney(order.total, order.currency)}</span></li>
              </ul>
              <div style={{marginTop:'1rem',display:'flex',gap:'0.75rem',flexWrap:'wrap'}}>
                {order.status === 'AWAITING_PAYMENT' ? <Link className="ui-button ui-button-primary" href={`/checkout/${encodeURIComponent(order.id)}`}>Payer / voir le paiement</Link> : null}
                <Link className="ui-button ui-button-secondary" href={`/checkout/return?orderId=${encodeURIComponent(order.id)}`}>Voir le statut réel</Link>
                {order.kind === 'INSTANT' && order.status === 'AWAITING_PAYMENT' ? (
                  unpaidCancelConfirm ? (
                    <>
                      <Button size="sm" variant="danger" loading={unpaidCancelBusy} onClick={() => void cancelUnpaidOrder()}>Confirmer l’annulation</Button>
                      <Button size="sm" variant="ghost" disabled={unpaidCancelBusy} onClick={() => setUnpaidCancelConfirm(false)}>Garder la commande</Button>
                    </>
                  ) : (
                    <Button size="sm" variant="secondary" onClick={() => { setUnpaidCancelConfirm(true); setUnpaidCancelError(''); }}>Annuler la commande et récupérer les fonds</Button>
                  )
                ) : null}
              </div>
              {unpaidCancelError ? <p className="admin-error" role="alert">{unpaidCancelError}</p> : null}
            </section>

            <section className="customer-dashboard-panel">
              <h3>Historique (timeline)</h3>
              {order.timeline.length ? (
                <ul className="customer-data-list">
                  {order.timeline.map((ev) => (
                    <li key={ev.id}>
                      <strong>{orderLabel(ev.toStatus)}</strong>
                      <span>{new Date(ev.createdAt).toLocaleString('fr-FR')}{ev.fromStatus ? ` (depuis ${orderLabel(ev.fromStatus)})` : ''}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="customer-empty">Aucun événement pour le moment.</p>}
            </section>
          </div>

          <section className="customer-dashboard-panel" style={{marginTop:'1rem'}}>
            <h3>Notifications</h3>
            {notifications.length ? (
              <ul className="customer-data-list">
                {notifications.map((n) => (
                  <li key={n.id}><strong>{n.title}</strong><span>{n.body}</span><span>{new Date(n.createdAt).toLocaleString('fr-FR')}</span></li>
                ))}
              </ul>
            ) : <p className="customer-empty">Aucune notification liée pour le moment.</p>}
          </section>
        </section>
      )}
    </CustomerShell>
  );
}

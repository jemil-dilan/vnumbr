'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { apiRequest } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { Badge, Spinner } from '@/components/ui';
import { CustomerShell } from '@/components/shells/customer-shell';

type PaymentStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

interface PaymentSnapshot {
  id: string;
  provider: string;
  reference: string | null;
  status: PaymentStatus;
  amount: string;
  currency: string;
  method: string;
  purpose: string;
  checkoutUrl: string | null;
  failureCode: string | null;
  createdAt: string;
  paidAt: string | null;
}

function isTerminal(status: PaymentStatus): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED' || status === 'REFUNDED' || status === 'PARTIALLY_REFUNDED';
}

const POLL_INTERVAL_MS = 2500;
const MAX_POLLS = 20; // 50 seconds max polling time

/** Label for the payment method. */
const METHOD_LABELS: Record<string, string> = {
  MOBILE_MONEY: 'Mobile Money',
  CARD: 'Carte bancaire',
  MOCK: 'Paiement simulé',
};

/** Human-readable status label. */
function statusLabel(status: PaymentStatus): string {
  switch (status) {
    case 'SUCCEEDED': return 'Recharge réussie';
    case 'FAILED': return 'Paiement échoué';
    case 'REFUNDED': return 'Remboursé';
    case 'PARTIALLY_REFUNDED': return 'Partiellement remboursé';
    case 'PROCESSING': return 'Traitement en cours';
    default: return 'En attente';
  }
}

function statusTone(status: PaymentStatus): 'success' | 'danger' | 'warning' | 'neutral' {
  switch (status) {
    case 'SUCCEEDED': return 'success';
    case 'FAILED': return 'danger';
    case 'REFUNDED':
    case 'PARTIALLY_REFUNDED': return 'warning';
    default: return 'neutral';
  }
}

function failureMessage(code: string | null): string {
  switch (code) {
    case 'CHECKOUT_EXPIRED': return 'La session de paiement a expiré. Veuillez réessayer.';
    case 'PAYMENT_CANCELED': return 'Le paiement a été annulé.';
    case 'AMOUNT_OR_CURRENCY_MISMATCH': return 'Le montant ou la devise reçu du prestataire ne correspond pas à votre demande. Contactez le support.';
    case 'MOCK_DECLINED': return 'Le paiement simulé a été refusé (scénario de test).';
    case null: return 'Le paiement a échoué. Veuillez réessayer ou choisir un autre moyen de paiement.';
    default: return `Le paiement a échoué (${code}). Veuillez réessayer ou contacter le support.`;
  }
}

/**
 * Payment return page — the browser is redirected here after a provider
 * checkout. The page polls the server for real payment status and never
 * trusts URL parameters to decide whether a payment succeeded.
 *
 * URL: /account/payment/return?paymentId=<uuid>
 * Optional URL params ignored for status decisions:
 *   stripe_session_id, transaction_id — logged to the console
 *   for debugging but never used to credit or display success.
 */
export default function PaymentReturnPage() {
  const router = useRouter();
  const params = useSearchParams();
  const paymentId = params.get('paymentId');

  const [payment, setPayment] = useState<PaymentSnapshot | null>(null);
  const [error, setError] = useState('');
  const pollsRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Trigger a server-side verify before the first poll so the return URL call
  // counts as an explicit re-check regardless of webhook delivery timing.
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    if (!paymentId) {
      setError('Identifiant de paiement manquant. Vérifiez vos paiements dans votre espace client.');
      return;
    }

    async function verifyOnce() {
      try {
        const response = await apiRequest(`/payments/${paymentId!}/verify`, { method: 'POST' });
        if (response.status === 401) {
          router.replace(loginHref('/account', true));
          return;
        }
        // We ignore the body here; the subsequent poll will read the final state.
      } catch {
        // Non-fatal: the poll will read whatever state exists.
      } finally {
        setVerified(true);
      }
    }
    void verifyOnce();
  }, [paymentId, router]);

  useEffect(() => {
    if (!paymentId || !verified) return;

    function clearTimer() {
      if (timerRef.current) clearTimeout(timerRef.current);
    }

    async function poll() {
      try {
        const response = await apiRequest(`/payments/${paymentId!}`);
        if (response.status === 401) {
          router.replace(loginHref('/account', true));
          return;
        }
        if (response.status === 404) {
          setError("Paiement introuvable. Vérifiez l'historique dans votre espace client.");
          return;
        }
        if (!response.ok) {
          setError("Impossible de vérifier l'état du paiement. Vérifiez vos paiements dans votre espace client.");
          return;
        }
        const result = await response.json() as PaymentSnapshot;
        setPayment(result);

        if (isTerminal(result.status)) {
          clearTimer();
          return;
        }

        pollsRef.current += 1;
        if (pollsRef.current >= MAX_POLLS) {
          // Stop polling — the user will need to refresh or check manually.
          return;
        }
        timerRef.current = setTimeout(() => { void poll(); }, POLL_INTERVAL_MS);
      } catch {
        setError('Impossible de joindre le serveur. Vérifiez votre connexion.');
      }
    }

    void poll();
    return clearTimer;
  }, [paymentId, verified, router]);

  if (!paymentId) {
    return (
      <CustomerShell active="account">
        <section className="account-card" role="alert">
          <p>Identifiant de paiement manquant.</p>
          <Link href="/account">Retour à mon espace</Link>
        </section>
      </CustomerShell>
    );
  }

  if (error) {
    return (
      <CustomerShell active="account">
        <section className="account-card" role="alert">
          <p>{error}</p>
          <Link href="/account">Retour à mon espace</Link>
        </section>
      </CustomerShell>
    );
  }

  if (!payment) {
    return (
      <CustomerShell active="account">
        <section className="account-card">
          <p role="status">
            <Spinner size="sm" label="Vérification du paiement" />
            {' '}Vérification du paiement en cours…
          </p>
          <p className="auth-copy">Merci de patienter, nous confirmons votre paiement avec le prestataire.</p>
        </section>
      </CustomerShell>
    );
  }

  const terminal = isTerminal(payment.status);
  const stillPolling = !terminal && pollsRef.current < MAX_POLLS;

  return (
    <CustomerShell active="account">
      <section className="account-card payment-return-card">
        <p className="eyebrow">Résultat du paiement</p>
        <div className="payment-return-status">
          <Badge tone={statusTone(payment.status)}>{statusLabel(payment.status)}</Badge>
          {stillPolling && (
            <span role="status" aria-live="polite">
              <Spinner size="sm" label="En attente de confirmation" />
            </span>
          )}
        </div>

        <dl className="payment-return-details">
          <div>
            <dt>Montant</dt>
            <dd>{payment.amount} {payment.currency}</dd>
          </div>
          <div>
            <dt>Moyen de paiement</dt>
            <dd>{METHOD_LABELS[payment.method] ?? payment.method}</dd>
          </div>
          <div>
            <dt>Date</dt>
            <dd>{new Date(payment.createdAt).toLocaleString('fr-FR')}</dd>
          </div>
          {payment.paidAt && (
            <div>
              <dt>Confirmé le</dt>
              <dd>{new Date(payment.paidAt).toLocaleString('fr-FR')}</dd>
            </div>
          )}
        </dl>

        {payment.status === 'SUCCEEDED' && (
          <p className="payment-return-success">
            Votre portefeuille {payment.currency} a été crédité de {payment.amount} {payment.currency}.
          </p>
        )}

        {payment.status === 'FAILED' && (
          <p className="payment-return-error" role="alert">
            {failureMessage(payment.failureCode)}
          </p>
        )}

        {!terminal && pollsRef.current >= MAX_POLLS && (
          <p className="payment-return-pending" role="status">
            La confirmation prend plus de temps que prévu. Votre solde sera mis à jour automatiquement dès réception.
          </p>
        )}

        <div className="payment-return-actions">
          <Link href="/account" className="ui-button ui-button-primary ui-button-md">Retour à mon espace</Link>
          {payment.status === 'FAILED' && (
            <Link href="/account" className="ui-button ui-button-ghost ui-button-md">Réessayer</Link>
          )}
        </div>
      </section>
    </CustomerShell>
  );
}

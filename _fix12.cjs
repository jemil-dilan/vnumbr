const fs=require('fs');
const page = `"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { PublicShell } from "@/components/shells/public-shell";
import { Badge, Button, Skeleton } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { formatMoney } from "@/lib/money";

type OrderStatus = {
  id: string;
  orderNumber: string;
  kind: string;
  status: string;
  currency: string;
  total: string;
  expiresAt: string | null;
  paidAt: string | null;
  fulfilledAt: string | null;
  updatedAt: string;
};

const FINAL = new Set(["PAID","FULFILLED","FAILED","CANCELLED","EXPIRED","REFUNDED"]);

function label(status: string): string {
  const map: Record<string,string> = {
    AWAITING_PAYMENT: "En attente de paiement",
    PAID: "Paiement confirmé",
    FULFILLING: "Traitement en cours",
    FULFILLED: "Terminée",
    FAILED: "Échec",
    CANCELLED: "Annulée",
    EXPIRED: "Expirée",
    REFUNDED: "Remboursée",
  };
  return map[status] ?? status;
}

function tone(status: string): "success"|"warning"|"danger"|"neutral"|"brand" {
  if (status === "PAID" || status === "FULFILLED") return "success";
  if (status === "AWAITING_PAYMENT" || status === "FULFILLING") return "warning";
  if (status === "FAILED" || status === "CANCELLED" || status === "EXPIRED") return "danger";
  return "neutral";
}

export default function CheckoutReturnPage() {
  return (<Suspense fallback={<ReturnFallback />}><ReturnView /></Suspense>);
}

function ReturnFallback() {
  return (
    <PublicShell>
      <main className="checkout-page" aria-busy="true">
        <Skeleton className="checkout-fallback-title" />
        <Skeleton className="checkout-skeleton-main" />
      </main>
    </PublicShell>
  );
}

function ReturnView() {
  const params = useSearchParams();
  const orderId = params.get("orderId")?.trim() ?? "";
  const [order, setOrder] = useState<OrderStatus | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!!orderId);

  useEffect(() => {
    if (!orderId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      try {
        const res = await apiRequest(\`/orders/\${encodeURIComponent(orderId)}/status\`);
        if (!active) return;
        if (!res.ok) {
          setError(await responseMessage(res));
          setLoading(false);
          return;
        }
        const body = (await res.json()) as OrderStatus;
        if (!active) return;
        setOrder(body);
        setError("");
        setLoading(false);
        if (!FINAL.has(body.status)) {
          timer = setTimeout(poll, 2500);
        }
      } catch {
        if (!active) return;
        setError("Impossible de vérifier le statut pour le moment.");
        setLoading(false);
        timer = setTimeout(poll, 4000);
      }
    }

    void poll();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [orderId]);

  const nextStep = !order ? null
    : order.status === "AWAITING_PAYMENT" ? { href: \`/checkout/\${encodeURIComponent(order.id)}\`, label: "Finaliser le paiement", note: "Votre commande attend le paiement. Le statut affiché vient du serveur." }
    : order.status === "PAID" || order.status === "FULFILLING" ? { href: \`/account\`, label: "Voir mon compte", note: order.kind === "INSTANT" ? "Paiement confirmé. La réception du code se poursuit." : "Paiement confirmé. L'activation du numéro se poursuit." }
    : order.status === "FULFILLED" ? { href: \`/account\`, label: "Voir mon compte", note: "Commande terminée." }
    : order.status === "EXPIRED" ? { href: order.kind === "RENTAL" ? "/rent" : "/numbers", label: "Retour au catalogue", note: "La commande a expiré. Aucun débit final n'a été effectué." }
    : order.status === "FAILED" ? { href: \`/checkout/\${encodeURIComponent(order.id)}\`, label: "Voir la commande", note: "La commande a échoué. Vérifiez le détail avant de réessayer." }
    : { href: \`/checkout/\${encodeURIComponent(order.id)}\`, label: "Voir la commande", note: "Voici le statut réel de votre commande." };

  return (
    <PublicShell>
      <main className="checkout-page">
        <h1>Statut de votre commande</h1>
        <p className="checkout-lede">Ce statut est vérifié côté serveur. Les paramètres d’URL ne sont jamais utilisés comme preuve de paiement.</p>

        {!orderId ? (
          <div className="instant-error" role="alert">
            <p>Aucun identifiant de commande fourni.</p>
            <Link className="ui-button ui-button-secondary" href="/account">Voir mon compte</Link>
          </div>
        ) : loading ? (
          <div className="checkout-layout" aria-busy="true"><Skeleton className="checkout-skeleton-main" /></div>
        ) : error && !order ? (
          <div className="instant-error" role="alert">
            <p>{error}</p>
            <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>Réessayer</Button>
          </div>
        ) : order ? (
          <section className="checkout-summary" aria-live="polite">
            <div className="checkout-summary-head">
              <div>
                <h2>{order.orderNumber}</h2>
                <p>{formatMoney(order.total, order.currency)}</p>
              </div>
              <Badge tone={tone(order.status)}>{label(order.status)}</Badge>
            </div>
            {nextStep ? (
              <div className="checkout-success" style={{marginTop: '1rem'}}>
                <p className="checkout-success-title">Prochaine étape</p>
                <p>{nextStep.note}</p>
                <div className="checkout-success-actions">
                  <Link className="ui-button ui-button-primary" href={nextStep.href}>{nextStep.label}</Link>
                  <Link className="ui-button ui-button-secondary" href="/account">Mon compte</Link>
                </div>
              </div>
            ) : null}
            {error ? <p className="checkout-muted" style={{marginTop:'0.75rem'}}>{error} Nouvelle tentative automatique…</p> : null}
          </section>
        ) : null}
      </main>
    </PublicShell>
  );
}
`;
fs.writeFileSync('apps/web/src/app/checkout/return/page.tsx', page, 'utf8');
console.log('ok');

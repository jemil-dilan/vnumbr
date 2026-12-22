"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PublicShell } from "@/components/shells/public-shell";
import { Badge, Button, Skeleton } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { coversAmount, formatMoney } from "@/lib/money";
import { loginHref } from "@/lib/session";
import { useSession } from "@/lib/use-session";

type Order = { id:string; orderNumber:string; kind:string; status:string; currency:string; subtotal:string; tax:string; total:string; expiresAt:string|null; paidAt:string|null; items:{id:string;description:string;quantity:number;unitAmount:string;totalAmount:string;currency:string}[]; timeline:{toStatus:string;createdAt:string}[] };
type WalletSummary = { currency:string; available:string };

export default function CheckoutOrderPage() {
  const params = useParams<{ orderId: string }>();
  const orderId = typeof params?.orderId === "string" ? params.orderId : "";
  const router = useRouter();
  const session = useSession();
  const [order, setOrder] = useState<Order | null>(null);
  const [wallet, setWallet] = useState<WalletSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [terms, setTerms] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState("");

  async function load() {
    if (!orderId) return;
    setLoading(true); setError("");
    try {
      const res = await apiRequest(`/orders/${encodeURIComponent(orderId)}`);
      if (!res.ok) { setError(await responseMessage(res)); setOrder(null); return; }
      const body = await res.json() as Order;
      setOrder(body);
    } catch { setError("Impossible de charger la commande."); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, [orderId]);

  useEffect(() => {
    if (session.status !== "authenticated" || !order) { setWallet(null); return; }
    let active = true;
    apiRequest('/wallet').then(async (r) => {
      if (!active || !r.ok) return;
      const body = await r.json() as { wallets: WalletSummary[] };
      if (!active) return;
      setWallet(body.wallets.find((w) => w.currency === order.currency) ?? null);
    }).catch(() => {});
    return () => { active = false; };
  }, [session.status, order?.currency, order?.status]);

  async function pay() {
    if (!order || paying) return;
    setPaying(true); setPayError("");
    try {
      const res = await apiRequest(`/orders/${encodeURIComponent(order.id)}/pay`, { method: 'POST' });
      const body = await res.json().catch(() => ({})) as Record<string, unknown>;
      if (!res.ok) { setPayError(typeof body.message === 'string' ? body.message : await responseMessage(res)); return; }
      const paid = body as Order;
      setOrder(paid);
      if (paid.kind === 'INSTANT') router.push(`/instant-orders/${encodeURIComponent(paid.id)}`);
    } catch { setPayError("Impossible de payer la commande."); }
    finally { setPaying(false); }
  }

  const canPay = !!order && order.status === 'AWAITING_PAYMENT' && terms && !paying && session.status === 'authenticated';
  const walletCovers = order && wallet ? coversAmount(wallet.available, order.total) : false;

  return (
    <PublicShell>
      <main className="checkout-page">
        <Link className="checkout-back" href={order?.kind === 'RENTAL' ? '/rent' : '/numbers'}>← Retour au catalogue</Link>
        <h1>Paiement de la commande</h1>
        <p className="checkout-lede">Vérifiez le récapitulatif, puis confirmez le paiement depuis votre portefeuille.</p>

        {loading ? (
          <div className="checkout-layout" aria-busy="true"><Skeleton className="checkout-skeleton-main" /><Skeleton className="checkout-skeleton-side" /></div>
        ) : error || !order ? (
          <div className="instant-error" role="alert"><p>{error || 'Commande introuvable.'}</p><Button variant="secondary" size="sm" onClick={() => void load()}>Réessayer</Button></div>
        ) : (
          <div className="checkout-layout">
            <section className="checkout-summary" aria-labelledby="checkout-summary-title">
              <div className="checkout-summary-head">
                <div>
                  <h2 id="checkout-summary-title">{order.orderNumber}</h2>
                  <p>{order.kind === 'RENTAL' ? 'Location' : 'Numéro instantané'} · {order.currency}</p>
                </div>
                <Badge tone={order.status === 'PAID' ? 'success' : order.status === 'AWAITING_PAYMENT' ? 'warning' : 'neutral'}>{order.status}</Badge>
              </div>

              <dl className="checkout-lines">
                {order.items.map((it) => (
                  <div key={it.id}><dt>{it.description}</dt><dd>{formatMoney(it.totalAmount, order.currency)}</dd></div>
                ))}
                <div><dt>Sous-total</dt><dd>{formatMoney(order.subtotal, order.currency)}</dd></div>
                <div><dt>TVA</dt><dd>{formatMoney(order.tax, order.currency)}</dd></div>
                <div className="checkout-total"><dt>Total TTC</dt><dd>{formatMoney(order.total, order.currency)}</dd></div>
              </dl>

              {order.expiresAt && order.status === 'AWAITING_PAYMENT' ? <p className="checkout-muted">Réservation valable jusqu’au {new Date(order.expiresAt).toLocaleString('fr-FR')}.</p> : null}
              {order.status === 'PAID' || order.status === 'PROVISIONING' || order.status === 'FULFILLED' ? (
                <div className="checkout-success" role="status">
                  <p className="checkout-success-title">Paiement confirmé</p>
                  <p>Votre commande est payée. Le traitement se poursuit.</p>
                  {order.kind === 'INSTANT' ? <Link href={`/instant-orders/${encodeURIComponent(order.id)}`}>Suivre le numéro</Link> : null}
                </div>
              ) : null}
              {order.status === 'EXPIRED' ? <div className="instant-error" role="alert"><p>Cette commande a expiré. Les fonds réservés ont été libérés.</p></div> : null}
              {order.status === 'CANCELLED' ? <div className="instant-error" role="alert"><p>Cette commande a été annulée.</p></div> : null}
            </section>

            <aside className="checkout-side" aria-label="Paiement">
              <div className="checkout-wallet">
                <h2>Portefeuille {order.currency}</h2>
                {session.status === 'anonymous' ? (
                  <Link className="ui-button ui-button-primary ui-button-full" href={loginHref(`/checkout/${encodeURIComponent(order.id)}`)}>Se connecter</Link>
                ) : (
                  <>
                    <p className="checkout-balance"><span>Disponible</span><strong>{wallet ? formatMoney(wallet.available, order.currency) : '—'}</strong></p>
                    <p className={walletCovers ? 'checkout-cover ok' : 'checkout-cover'}>{walletCovers ? 'Votre solde couvre ce montant.' : 'Solde insuffisant. Rechargez votre portefeuille.'}</p>
                    <Link className="ui-button ui-button-secondary ui-button-full" href={`/account/wallet?currency=${encodeURIComponent(order.currency)}`}>{walletCovers ? 'Voir mon portefeuille' : 'Recharger mon portefeuille'}</Link>
                  </>
                )}
              </div>

              {order.status === 'AWAITING_PAYMENT' ? (
                <div className="checkout-action">
                  <label style={{display:'flex',gap:'0.6rem',alignItems:'flex-start',fontSize:'0.92rem',lineHeight:1.45}}>
                    <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} style={{marginTop:'0.2rem'}} />
                    <span>J’accepte les conditions de vente et la politique d’utilisation.</span>
                  </label>
                  {payError ? <div className="instant-error" role="alert"><p>{payError}</p></div> : null}
                  <div style={{position:'sticky',bottom:'0.75rem'}}>
                    <Button variant="primary" size="lg" className="ui-button-full" disabled={!canPay} onClick={() => void pay()}>{paying ? 'Paiement…' : 'Payer maintenant'}</Button>
                  </div>
                  <p className="checkout-muted">Le débit est effectué sur votre solde réservé pour cette commande.</p>
                </div>
              ) : null}
            </aside>
          </div>
        )}
      </main>
    </PublicShell>
  );
}

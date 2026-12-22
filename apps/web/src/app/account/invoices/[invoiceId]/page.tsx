"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Badge, Button, Skeleton } from "@/components/ui";
import { API_BASE, apiRequest, responseMessage } from "@/lib/api";
import { formatMoney } from "@/lib/money";
import { loginHref } from "@/lib/session";

type Invoice = {
  id: string;
  invoiceNumber: string;
  status: string;
  total: string;
  currency: string;
  lines: { kind: string; description: string; quantity: number; unitAmount: string; totalAmount: string; currency: string }[];
  order: { id: string; orderNumber: string } | null;
  issuedAt: string;
  paidAt: string | null;
};

export default function InvoicePage() {
  const params = useParams<{ invoiceId: string }>();
  const invoiceId = typeof params?.invoiceId === 'string' ? params.invoiceId : '';
  const router = useRouter();
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    if (!invoiceId) return;
    setLoading(true); setError('');
    try {
      const res = await apiRequest(`/invoices/${encodeURIComponent(invoiceId)}`);
      if (res.status === 401) return router.replace(loginHref(`/account/invoices/${invoiceId}`, true));
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setInvoice(await res.json() as Invoice);
    } catch { setError('Impossible de charger la facture.'); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, [invoiceId]);

  return (
    <CustomerShell active="account">
      <section className="account-card">
        <p className="eyebrow"><Link href="/account/orders" style={{ color: 'inherit' }}>Mes commandes</Link></p>
        <h1>{invoice?.invoiceNumber ?? 'Facture'}</h1>
        <p className="auth-copy">Justificatif d’achat de votre numéro.</p>
      </section>

      {loading ? (
        <section className="customer-dashboard-panel" style={{ marginTop: '1rem' }}><Skeleton className="checkout-skeleton-main" /></section>
      ) : error || !invoice ? (
        <section className="customer-dashboard-panel" style={{ marginTop: '1rem' }} role="alert">
          <p className="admin-error">{error || 'Facture introuvable.'}</p>
          <Button variant="secondary" size="sm" onClick={() => void load()}>Réessayer</Button>
        </section>
      ) : (
        <section className="customer-dashboard-panel" style={{ marginTop: '1rem' }}>
          <div className="customer-dashboard-heading">
            <div>
              <p className="eyebrow">Facture</p>
              <h2>{formatMoney(invoice.total, invoice.currency)}</h2>
            </div>
            <Badge tone={invoice.status === 'PAID' ? 'success' : 'warning'}>{invoice.status}</Badge>
          </div>
          <ul className="customer-data-list">
            {invoice.lines.map((line, index) => (
              <li key={index}><strong>{line.description}</strong><span>{line.quantity} × {formatMoney(line.unitAmount, line.currency)} = {formatMoney(line.totalAmount, line.currency)}</span></li>
            ))}
            <li><strong>Émise le</strong><span>{new Date(invoice.issuedAt).toLocaleString('fr-FR')}</span></li>
            {invoice.paidAt ? <li><strong>Payée le</strong><span>{new Date(invoice.paidAt).toLocaleString('fr-FR')}</span></li> : null}
            {invoice.order ? <li><strong>Commande</strong><span><Link href={`/account/orders/${encodeURIComponent(invoice.order.id)}`}>{invoice.order.orderNumber}</Link></span></li> : null}
          </ul>
          <div className="invoices-doc-actions">
            <a
              className="ui-button ui-button-primary ui-button-sm"
              href={`${API_BASE}/invoices/${encodeURIComponent(invoiceId)}/pdf`}
              target="_blank"
              rel="noreferrer"
            >
              Télécharger le PDF
            </a>
            <a
              className="ui-button ui-button-secondary ui-button-sm"
              href={`${API_BASE}/invoices/${encodeURIComponent(invoiceId)}/html`}
              target="_blank"
              rel="noreferrer"
            >
              Version HTML
            </a>
          </div>
        </section>
      )}
    </CustomerShell>
  );
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Badge, Spinner, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap } from "@/components/ui";
import { API_BASE, apiRequest, responseMessage } from "@/lib/api";
import { formatMoney } from "@/lib/money";
import { loginHref } from "@/lib/session";

type InvoiceRow = {
  id: string;
  invoiceNumber: string;
  status: string;
  total: string;
  currency: string;
  issuedAt: string;
};

type InvoicePage = { items: InvoiceRow[]; nextCursor: string | null };

const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = {
  PAID: "success",
  ISSUED: "warning",
  DRAFT: "neutral",
  VOID: "danger",
};

const PAGE_SIZE = 25;

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("fr-FR", { dateStyle: "long" });
}

export default function InvoicesPage() {
  const router = useRouter();
  const [items, setItems] = useState<InvoiceRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [moreLoading, setMoreLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (cursor: string | null, replace: boolean) => {
    if (replace) setLoading(true); else setMoreLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (cursor) params.set("cursor", cursor);
      const response = await apiRequest(`/invoices?${params.toString()}`);
      if (response.status === 401) {
        router.replace(loginHref("/account/invoices", true));
        return;
      }
      if (!response.ok) {
        setError(await responseMessage(response));
        return;
      }
      const body = await response.json() as InvoicePage;
      setItems((previous) => replace ? body.items ?? [] : [...previous, ...(body.items ?? [])]);
      setNextCursor(body.nextCursor ?? null);
    } catch {
      setError("Impossible de joindre le serveur.");
    } finally {
      if (replace) setLoading(false); else setMoreLoading(false);
    }
  }, [router]);

  useEffect(() => { void load(null, true); }, [load]);

  return (
    <CustomerShell active="account">
      <section className="account-card">
        <p className="eyebrow">Mon compte</p>
        <h1>Factures</h1>
        <p className="auth-copy">Toutes vos factures : achats instantanés, locations et recharges de portefeuille.</p>
      </section>

      <section className="account-card" aria-labelledby="invoices-list-title" style={{ marginTop: "1rem" }}>
        <h2 id="invoices-list-title" className="invoices-list-title">Historique</h2>

        {loading ? (
          <p role="status" className="invoices-loading"><Spinner size="sm" label="Chargement des factures" /> Chargement…</p>
        ) : error ? (
          <div role="alert">
            <p className="admin-error">{error}</p>
            <button type="button" className="secondary-button" onClick={() => void load(null, true)}>Réessayer</button>
          </div>
        ) : items.length === 0 ? (
          <p className="customer-empty">Aucune facture pour le moment. Elle apparaîtra dès votre premier achat ou recharge.</p>
        ) : (
          <>
            <TableWrap>
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Numéro</TableHeaderCell>
                    <TableHeaderCell>Date</TableHeaderCell>
                    <TableHeaderCell>Montant</TableHeaderCell>
                    <TableHeaderCell>Statut</TableHeaderCell>
                    <TableHeaderCell>Documents</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {items.map((invoice) => (
                    <TableRow key={invoice.id}>
                      <TableCell>
                        <Link className="invoices-number" href={`/account/invoices/${encodeURIComponent(invoice.id)}`}>
                          {invoice.invoiceNumber}
                        </Link>
                      </TableCell>
                      <TableCell>{formatDate(invoice.issuedAt)}</TableCell>
                      <TableCell className="invoices-amount">{formatMoney(invoice.total, invoice.currency)}</TableCell>
                      <TableCell>
                        <Badge tone={STATUS_TONE[invoice.status] ?? "neutral"}>{invoice.status}</Badge>
                      </TableCell>
                      <TableCell>
                        <a
                          className="ui-button ui-button-secondary ui-button-sm"
                          href={`${API_BASE}/invoices/${encodeURIComponent(invoice.id)}/pdf`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          PDF
                        </a>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableWrap>

            {nextCursor && (
              <div className="invoices-more">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => { void load(nextCursor, false); }}
                  disabled={moreLoading}
                >
                  {moreLoading ? <Spinner size="sm" label="Chargement" /> : "Charger plus"}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </CustomerShell>
  );
}

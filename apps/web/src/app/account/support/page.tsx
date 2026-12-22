"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Badge, Button, Select, Spinner, Textarea } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";

type TicketRow = {
  id: string;
  reference: string;
  subject: string;
  status: string;
  order: { id: string; orderNumber: string } | null;
  number: { id: string; status: string; phoneNumber: { phoneE164: string } | null } | null;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
};

type TicketPage = { items: TicketRow[]; nextCursor: string | null; openCount: number };

const STATUS_OPTIONS = [
  { value: "", label: "Tous les statuts" },
  { value: "OPEN", label: "Ouverts" },
  { value: "ANSWERED", label: "Répondus" },
  { value: "RESOLVED", label: "Résolus" },
  { value: "CLOSED", label: "Fermés" },
];

const STATUS_LABELS: Record<string, string> = Object.fromEntries(STATUS_OPTIONS.filter((option) => option.value).map((option) => [option.value, option.label]));

function statusTone(status: string): "success" | "warning" | "neutral" | "brand" {
  if (status === "RESOLVED") return "success";
  if (status === "OPEN") return "warning";
  if (status === "ANSWERED") return "brand";
  return "neutral";
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
}

export default function SupportPage() {
  const router = useRouter();
  const [items, setItems] = useState<TicketRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [openCount, setOpenCount] = useState(0);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [moreLoading, setMoreLoading] = useState(false);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);

  const [formOpen, setFormOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams({ limit: "20" });
        if (status) params.set("status", status);
        const response = await apiRequest(`/support?${params.toString()}`, { signal: controller.signal });
        if (response.status === 401) {
          router.replace(loginHref("/account/support", true));
          return;
        }
        if (!response.ok) {
          setError(await responseMessage(response));
          return;
        }
        const body = await response.json() as TicketPage;
        setItems(body.items ?? []);
        setNextCursor(body.nextCursor ?? null);
        setOpenCount(body.openCount ?? 0);
      } catch (loadError) {
        if ((loadError as { name?: string }).name !== "AbortError") setError("Impossible de joindre le serveur.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [router, status, reloadToken]);

  async function loadMore() {
    if (!nextCursor) return;
    setMoreLoading(true);
    try {
      const params = new URLSearchParams({ limit: "20", cursor: nextCursor });
      if (status) params.set("status", status);
      const response = await apiRequest(`/support?${params.toString()}`);
      if (!response.ok) return;
      const body = await response.json() as TicketPage;
      setItems((previous) => [...previous, ...(body.items ?? [])]);
      setNextCursor(body.nextCursor ?? null);
    } catch {
      /* le curseur reste utilisable, l'utilisateur peut réessayer */
    } finally {
      setMoreLoading(false);
    }
  }

  async function submitTicket(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setFormError("");
    try {
      const response = await apiRequest("/support", {
        method: "POST",
        body: JSON.stringify({ subject: subject.trim(), message: message.trim() }),
      });
      if (response.status === 401) {
        router.replace(loginHref("/account/support", true));
        return;
      }
      if (!response.ok) {
        setFormError(await responseMessage(response));
        return;
      }
      const created = await response.json() as { id: string };
      router.push(`/account/support/${encodeURIComponent(created.id)}`);
    } catch {
      setFormError("Impossible de joindre le serveur.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <CustomerShell active="support">
      <section className="account-card">
        <p className="eyebrow">Espace client</p>
        <h1>Assistance</h1>
        <p className="auth-copy">Une question sur une commande, un numéro ou un paiement ? Ouvrez un ticket, notre équipe vous répond ici.</p>
      </section>

      <section className="customer-dashboard" style={{ marginTop: "1rem" }}>
        <section className="customer-dashboard-panel" aria-labelledby="support-new-title">
          <div className="account-list-heading">
            <h3 id="support-new-title">Nouveau ticket</h3>
            {!formOpen ? <Button size="sm" variant="secondary" onClick={() => setFormOpen(true)}>Ouvrir un ticket</Button> : null}
          </div>
          {formOpen ? (
            <form className="support-form" onSubmit={submitTicket} noValidate>
              <label className="support-field">
                <span>Sujet</span>
                <input
                  className="ui-input"
                  type="text"
                  value={subject}
                  onChange={(event) => setSubject(event.target.value)}
                  placeholder="Ex. : mon numéro n’a pas été livré"
                  maxLength={120}
                  required
                />
              </label>
              <label className="support-field">
                <span>Message</span>
                <Textarea
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder="Décrivez le problème. Ne collez jamais de mot de passe, code ou clé privée."
                  rows={5}
                  maxLength={5000}
                  required
                />
              </label>
              {formError ? <p className="admin-error" role="alert">{formError}</p> : null}
              <div className="support-form-actions">
                <Button type="submit" variant="primary" size="sm" loading={submitting} disabled={submitting || subject.trim().length < 3 || message.trim().length < 2}>
                  Envoyer le ticket
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => { setFormOpen(false); setFormError(""); }}>
                  Annuler
                </Button>
              </div>
            </form>
          ) : (
            <p className="customer-empty">Décrivez votre demande en une phrase : plus le sujet est précis, plus la réponse est rapide.</p>
          )}
        </section>

        <section className="customer-dashboard-panel" style={{ marginTop: "1rem" }} aria-labelledby="support-list-title" aria-live="polite">
          <div className="account-list-heading">
            <h3 id="support-list-title">Mes tickets{openCount > 0 ? ` · ${openCount} en cours` : ""}</h3>
            <label className="support-filter">
              <span className="visually-hidden">Filtrer par statut</span>
              <Select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Filtrer par statut">
                {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </Select>
            </label>
          </div>

          {loading ? (
            <p role="status" className="support-loading"><Spinner size="sm" label="Chargement des tickets" /> Chargement…</p>
          ) : error ? (
            <div role="alert">
              <p className="admin-error">{error}</p>
              <Button size="sm" variant="secondary" onClick={() => setReloadToken((token) => token + 1)}>Réessayer</Button>
            </div>
          ) : items.length === 0 ? (
            <div className="account-empty-state">
              <p className="customer-empty">{status ? "Aucun ticket avec ce statut." : "Aucun ticket pour le moment."}</p>
              {!status && !formOpen ? (
                <Button size="sm" variant="secondary" onClick={() => setFormOpen(true)}>Ouvrir un ticket</Button>
              ) : null}
            </div>
          ) : (
            <>
              <ul className="support-list">
                {items.map((ticket) => (
                  <li key={ticket.id} className="support-row">
                    <Link className="support-row-main" href={`/account/support/${encodeURIComponent(ticket.id)}`}>
                      <span className="support-ref">{ticket.reference}</span>
                      <strong className="support-subject">{ticket.subject}</strong>
                      <span className="support-context">
                        {ticket.order ? <span>Commande {ticket.order.orderNumber}</span> : null}
                        {ticket.number?.phoneNumber?.phoneE164 ? <span>{ticket.number.phoneNumber.phoneE164}</span> : null}
                        <span>{ticket.messageCount} message{ticket.messageCount > 1 ? "s" : ""}</span>
                      </span>
                    </Link>
                    <div className="support-row-side">
                      <Badge tone={statusTone(ticket.status)}>{STATUS_LABELS[ticket.status] ?? ticket.status}</Badge>
                      <span className="support-activity">{formatDate(ticket.lastMessageAt)}</span>
                    </div>
                  </li>
                ))}
              </ul>

              {nextCursor ? (
                <div className="support-more">
                  <Button size="sm" variant="secondary" loading={moreLoading} disabled={moreLoading} onClick={() => void loadMore()}>
                    Charger plus
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </section>
      </section>
    </CustomerShell>
  );
}

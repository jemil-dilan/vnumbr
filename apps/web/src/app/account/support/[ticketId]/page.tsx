"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Badge, Button, Spinner, Textarea } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";

type Message = { id: string; authorRole: string; body: string; createdAt: string };

type Ticket = {
  id: string;
  reference: string;
  subject: string;
  status: string;
  order: { id: string; orderNumber: string } | null;
  number: { id: string; status: string; phoneNumber: { phoneE164: string | null } | null } | null;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
  messages: Message[];
};

const STATUS_LABELS: Record<string, string> = { OPEN: "Ouvert", ANSWERED: "Répondu", RESOLVED: "Résolu", CLOSED: "Fermé" };

function statusTone(status: string): "success" | "warning" | "neutral" | "brand" {
  if (status === "RESOLVED") return "success";
  if (status === "OPEN") return "warning";
  if (status === "ANSWERED") return "brand";
  return "neutral";
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
}

export default function SupportTicketPage() {
  const router = useRouter();
  const params = useParams<{ ticketId: string }>();
  const ticketId = typeof params?.ticketId === "string" ? params.ticketId : "";

  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState("");

  const [reply, setReply] = useState("");
  const [replying, setReplying] = useState(false);
  const [replyError, setReplyError] = useState("");
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState("");
  const [confirmingClose, setConfirmingClose] = useState(false);

  const load = useCallback(async () => {
    if (!ticketId) return;
    setLoading(true);
    setError("");
    setNotFound(false);
    try {
      const response = await apiRequest(`/support/${encodeURIComponent(ticketId)}`);
      if (response.status === 401) {
        router.replace(loginHref(`/account/support/${ticketId}`, true));
        return;
      }
      if (response.status === 404) {
        setNotFound(true);
        return;
      }
      if (!response.ok) {
        setError(await responseMessage(response));
        return;
      }
      setTicket(await response.json() as Ticket);
    } catch {
      setError("Impossible de joindre le serveur.");
    } finally {
      setLoading(false);
    }
  }, [router, ticketId]);

  useEffect(() => { void load(); }, [load]);

  async function sendReply(event: React.FormEvent) {
    event.preventDefault();
    if (!ticket) return;
    setReplying(true);
    setReplyError("");
    try {
      const response = await apiRequest(`/support/${encodeURIComponent(ticket.id)}/reply`, {
        method: "POST",
        body: JSON.stringify({ message: reply.trim() }),
      });
      if (response.status === 401) {
        router.replace(loginHref(`/account/support/${ticket.id}`, true));
        return;
      }
      if (!response.ok) {
        setReplyError(await responseMessage(response));
        return;
      }
      setReply("");
      await load();
    } catch {
      setReplyError("Impossible de joindre le serveur.");
    } finally {
      setReplying(false);
    }
  }

  async function closeTicket() {
    if (!ticket) return;
    setClosing(true);
    setCloseError("");
    try {
      const response = await apiRequest(`/support/${encodeURIComponent(ticket.id)}/close`, { method: "POST" });
      if (response.status === 401) {
        router.replace(loginHref(`/account/support/${ticket.id}`, true));
        return;
      }
      if (!response.ok) {
        setCloseError(await responseMessage(response));
        return;
      }
      setConfirmingClose(false);
      await load();
    } catch {
      setCloseError("Impossible de joindre le serveur.");
    } finally {
      setClosing(false);
    }
  }

  if (loading) {
    return (
      <CustomerShell active="support">
        <p role="status" className="support-loading"><Spinner size="md" label="Chargement du ticket" /> Chargement…</p>
      </CustomerShell>
    );
  }

  if (notFound) {
    return (
      <CustomerShell active="support">
        <section className="account-card">
          <p className="eyebrow">Espace client</p>
          <h1>Ticket introuvable</h1>
          <p className="auth-copy">Ce ticket n’existe pas ou ne vous appartient pas.</p>
          <Link className="ui-button ui-button-secondary ui-button-sm" href="/account/support">Retour à mes tickets</Link>
        </section>
      </CustomerShell>
    );
  }

  if (!ticket || error) {
    return (
      <CustomerShell active="support">
        <div role="alert">
          <p className="admin-error">{error || "Ticket indisponible."}</p>
          <Button size="sm" variant="secondary" onClick={() => void load()}>Réessayer</Button>
        </div>
      </CustomerShell>
    );
  }

  const closed = ticket.status === "CLOSED";

  return (
    <CustomerShell active="support">
      <section className="account-card">
        <p className="eyebrow">Espace client</p>
        <h1 className="support-detail-title">
          <span className="support-ref">{ticket.reference}</span>
          <Badge tone={statusTone(ticket.status)}>{STATUS_LABELS[ticket.status] ?? ticket.status}</Badge>
        </h1>
        <p className="auth-copy">{ticket.subject}</p>
        <div className="support-context">
          <span>Ouvert le {formatDate(ticket.createdAt)}</span>
          {ticket.order ? (
            <Link href={`/account/orders/${encodeURIComponent(ticket.order.id)}`}>Commande {ticket.order.orderNumber}</Link>
          ) : null}
          {ticket.number?.phoneNumber?.phoneE164 ? (
            <Link href={`/account/numbers/${encodeURIComponent(ticket.number.id)}`}>{ticket.number.phoneNumber.phoneE164}</Link>
          ) : null}
        </div>
      </section>

      <section className="customer-dashboard" style={{ marginTop: "1rem" }}>
        <section className="customer-dashboard-panel" aria-label="Conversation">
          {ticket.messages.length === 0 ? (
            <p className="customer-empty">Aucun message pour le moment.</p>
          ) : (
            <ul className="support-thread">
              {ticket.messages.map((message) => (
                <li key={message.id} className={message.authorRole === "ADMIN" ? "support-msg support-msg-admin" : "support-msg"}>
                  <div className="support-msg-head">
                    <span className="support-msg-author">{message.authorRole === "ADMIN" ? "Équipe VNumber" : "Vous"}</span>
                    <span className="support-msg-date">{formatDate(message.createdAt)}</span>
                  </div>
                  <p className="support-msg-body">{message.body}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="customer-dashboard-panel" style={{ marginTop: "1rem" }} aria-label="Répondre">
          {closed ? (
            <p className="customer-empty">Ce ticket est fermé. Pour toute nouvelle question, ouvrez un nouveau ticket depuis la liste.</p>
          ) : (
            <form className="support-form" onSubmit={sendReply} noValidate>
              <label className="support-field">
                <span>Votre réponse</span>
                <Textarea
                  value={reply}
                  onChange={(event) => setReply(event.target.value)}
                  placeholder="Votre message…"
                  rows={4}
                  maxLength={5000}
                  required
                />
              </label>
              {replyError ? <p className="admin-error" role="alert">{replyError}</p> : null}
              <div className="support-form-actions">
                <Button type="submit" variant="primary" size="sm" loading={replying} disabled={replying || reply.trim().length < 2}>
                  Envoyer la réponse
                </Button>
                {!confirmingClose ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingClose(true)}>
                    Fermer le ticket
                  </Button>
                ) : (
                  <span className="support-confirm-close">
                    <span>Clore définitivement ce ticket ?</span>
                    <Button type="button" variant="danger" size="sm" loading={closing} disabled={closing} onClick={() => void closeTicket()}>
                      Confirmer
                    </Button>
                    <Button type="button" variant="ghost" size="sm" disabled={closing} onClick={() => setConfirmingClose(false)}>
                      Annuler
                    </Button>
                  </span>
                )}
              </div>
              {closeError ? <p className="admin-error" role="alert">{closeError}</p> : null}
            </form>
          )}
        </section>
      </section>
    </CustomerShell>
  );
}

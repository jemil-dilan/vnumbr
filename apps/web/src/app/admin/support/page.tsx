"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";
import { AdminShell } from "@/components/shells/admin-shell";
import { Badge, Button, Select, Spinner, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap, Textarea } from "@/components/ui";

type AdminProfile = { user: { name: string }; globalRoles: string[] };

type TicketRow = {
  id: string;
  reference: string;
  subject: string;
  status: string;
  customerId: string;
  customer: { id: string; name: string; billingEmail: string } | null;
  order: { id: string; orderNumber: string } | null;
  number: { id: string; status: string; phoneNumber: { phoneE164: string | null } | null } | null;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
};

type Message = { id: string; authorRole: string; body: string; createdAt: string };

type TicketDetail = TicketRow & { messages: Message[] };

const STATUS_OPTIONS = [
  { value: "", label: "Tous les statuts" },
  { value: "OPEN", label: "Ouverts" },
  { value: "ANSWERED", label: "Répondus" },
  { value: "RESOLVED", label: "Résolus" },
  { value: "CLOSED", label: "Fermés" },
];

const STATUS_LABELS: Record<string, string> = Object.fromEntries(STATUS_OPTIONS.filter((option) => option.value).map((option) => [option.value, option.label]));
const CLOSE_STATUS_OPTIONS = STATUS_OPTIONS.filter((option) => option.value);

const TONE: Record<string, "success" | "warning" | "brand" | "neutral"> = { OPEN: "warning", ANSWERED: "brand", RESOLVED: "success", CLOSED: "neutral" };

function fmt(iso: string) { return new Date(iso).toLocaleString("fr-FR"); }

export default function AdminSupportPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [items, setItems] = useState<TicketRow[]>([]);
  const [counts, setCounts] = useState<{ open: number; answered: number }>({ open: 0, answered: 0 });
  const [selected, setSelected] = useState<TicketDetail | null>(null);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [reply, setReply] = useState("");
  const [newStatus, setNewStatus] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const me = await apiRequest("/auth/me");
      if (me.status === 401) { router.replace(loginHref("/admin/support", true)); return; }
      if (!me.ok) { setError(await responseMessage(me)); return; }
      const p = await me.json() as AdminProfile;
      if (!p.globalRoles?.length) { setError("Accès administrateur requis."); return; }
      setProfile(p);
      const params = new URLSearchParams({ limit: "50" });
      if (status) params.set("status", status);
      if (appliedSearch) params.set("q", appliedSearch);
      const res = await apiRequest(`/admin/support?${params.toString()}`);
      if (res.status === 401) { router.replace(loginHref("/admin/support", true)); return; }
      if (!res.ok) { setError(await responseMessage(res)); return; }
      const body = await res.json() as { items: TicketRow[]; nextCursor: string | null; counts: { open: number; answered: number } };
      setItems(body.items ?? []);
      setCounts(body.counts ?? { open: 0, answered: 0 });
    } catch {
      setError("Impossible de charger les tickets.");
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, router, status]);

  useEffect(() => { void load(); }, [load]);

  async function open(id: string) {
    setError(""); setNotice("");
    try {
      const res = await apiRequest(`/admin/support/${encodeURIComponent(id)}`);
      if (res.status === 401) { router.replace(loginHref("/admin/support", true)); return; }
      if (!res.ok) { setError(await responseMessage(res)); return; }
      const detail = await res.json() as TicketDetail;
      setSelected(detail);
      setReply("");
      setNewStatus(detail.status);
    } catch {
      setError("Impossible de charger le ticket.");
    }
  }

  async function sendReply() {
    if (!selected) return;
    if (reply.trim().length < 2) { setError("Le message est trop court (2 caractères minimum)."); return; }
    setBusy("reply"); setError(""); setNotice("");
    try {
      const res = await apiRequest(`/admin/support/${encodeURIComponent(selected.id)}/reply`, {
        method: "POST",
        body: JSON.stringify({ message: reply.trim() }),
      });
      if (res.status === 401) { router.replace(loginHref("/admin/support", true)); return; }
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setNotice("Réponse envoyée. Le client est notifié.");
      await open(selected.id);
      await load();
    } catch {
      setError("Impossible d’envoyer la réponse.");
    } finally {
      setBusy("");
    }
  }

  async function changeStatus() {
    if (!selected || !newStatus || newStatus === selected.status) return;
    setBusy("status"); setError(""); setNotice("");
    try {
      const res = await apiRequest(`/admin/support/${encodeURIComponent(selected.id)}/status`, {
        method: "POST",
        body: JSON.stringify({ status: newStatus }),
      });
      if (res.status === 401) { router.replace(loginHref("/admin/support", true)); return; }
      if (!res.ok) { setError(await responseMessage(res)); return; }
      setNotice("Statut mis à jour.");
      await open(selected.id);
      await load();
    } catch {
      setError("Impossible de changer le statut.");
    } finally {
      setBusy("");
    }
  }

  const statusSummary = `${counts.open} ouvert${counts.open > 1 ? "s" : ""} · ${counts.answered} à traiter`;

  return (
    <AdminShell profile={profile} active="support" eyebrow="Administration" title="Assistance client">
      {error ? <p className="admin-error" role="alert">{error}</p> : null}
      {notice ? <p className="form-message" role="status">{notice}</p> : null}
      {loading ? <p role="status"><Spinner size="sm" label="Chargement" /> Chargement…</p> : (
        <div className="admin-grid" style={{ alignItems: "start" }}>
          <section className="admin-card">
            <h2>Tickets</h2>
            <p className="admin-empty">{statusSummary || "Aucun ticket."}</p>
            <form
              className="account-filters"
              role="search"
              aria-label="Filtrer les tickets"
              onSubmit={(event) => { event.preventDefault(); setAppliedSearch(search.trim()); }}
            >
              <label className="account-filter-search">
                <span>Rechercher</span>
                <input
                  className="ui-input"
                  type="search"
                  placeholder="Référence, sujet, client"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  autoComplete="off"
                />
              </label>
              <label>
                <span>Statut</span>
                <Select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Filtrer par statut">
                  {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </Select>
              </label>
              <div className="account-filter-actions">
                <Button type="submit" variant="secondary">Filtrer</Button>
              </div>
            </form>

            {items.length === 0 ? <p className="admin-empty">Aucun ticket correspondant.</p> : (
              <TableWrap>
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>Référence</TableHeaderCell>
                      <TableHeaderCell>Sujet</TableHeaderCell>
                      <TableHeaderCell>Client</TableHeaderCell>
                      <TableHeaderCell>Statut</TableHeaderCell>
                      <TableHeaderCell>Messages</TableHeaderCell>
                      <TableHeaderCell>Dernière activité</TableHeaderCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {items.map((ticket) => (
                      <TableRow key={ticket.id} onClick={() => void open(ticket.id)} style={{ cursor: "pointer" }}>
                        <TableCell>{ticket.reference}</TableCell>
                        <TableCell>{ticket.subject}</TableCell>
                        <TableCell>{ticket.customer?.name ?? ticket.customerId}</TableCell>
                        <TableCell><Badge tone={TONE[ticket.status] ?? "neutral"}>{STATUS_LABELS[ticket.status] ?? ticket.status}</Badge></TableCell>
                        <TableCell>{ticket.messageCount}</TableCell>
                        <TableCell>{fmt(ticket.lastMessageAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            )}
          </section>

          <section className="admin-card">
            <h2>Détail</h2>
            {!selected ? <p className="admin-empty">Sélectionnez un ticket.</p> : (
              <>
                <div className="support-admin-head">
                  <div>
                    <p className="support-ref">{selected.reference}</p>
                    <h3>{selected.subject}</h3>
                    <p>Client : {selected.customer?.name ?? selected.customerId}</p>
                    {selected.order ? <p>Commande {selected.order.orderNumber}</p> : null}
                    {selected.number?.phoneNumber?.phoneE164 ? <p>{selected.number.phoneNumber.phoneE164}</p> : null}
                  </div>
                  <Badge tone={TONE[selected.status] ?? "neutral"}>{STATUS_LABELS[selected.status] ?? selected.status}</Badge>
                </div>

                {selected.messages.length === 0 ? <p className="admin-empty">Aucun message.</p> : (
                  <ul className="support-thread">
                    {selected.messages.map((message) => (
                      <li key={message.id} className={message.authorRole === "ADMIN" ? "support-msg support-msg-admin" : "support-msg"}>
                        <div className="support-msg-head">
                          <span className="support-msg-author">{message.authorRole === "ADMIN" ? "Équipe VNumber" : "Client"}</span>
                          <span className="support-msg-date">{fmt(message.createdAt)}</span>
                        </div>
                        <p className="support-msg-body">{message.body}</p>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="support-admin-actions">
                  <label className="support-field">
                    <span>Répondre au client</span>
                    <Textarea
                      value={reply}
                      onChange={(event) => setReply(event.target.value)}
                      placeholder="Votre réponse…"
                      rows={3}
                      maxLength={5000}
                    />
                  </label>
                  <Button variant="primary" size="sm" loading={busy === "reply"} disabled={busy !== "" || reply.trim().length < 2} onClick={() => void sendReply()}>
                    Envoyer la réponse
                  </Button>
                </div>

                <div className="support-admin-actions">
                  <label className="support-field">
                    <span>Changer le statut</span>
                    <Select value={newStatus} onChange={(event) => setNewStatus(event.target.value)} aria-label="Nouveau statut">
                      {CLOSE_STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </Select>
                  </label>
                  <Button variant="secondary" size="sm" loading={busy === "status"} disabled={busy !== "" || !newStatus || newStatus === selected.status} onClick={() => void changeStatus()}>
                    Appliquer
                  </Button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </AdminShell>
  );
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CustomerShell } from "@/components/shells/customer-shell";
import {
  NotificationItem,
  type NotificationPage,
  type NotificationRecord,
} from "@/components/notifications/notification-bell";
import { Button, Spinner } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";

const PAGE_SIZE = 30;

export default function NotificationsPage() {
  const router = useRouter();
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [moreLoading, setMoreLoading] = useState(false);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async (cursor: string | null, replace: boolean) => {
    if (replace) setLoading(true); else setMoreLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (cursor) params.set("cursor", cursor);
      const response = await apiRequest(`/notifications?${params.toString()}`);
      if (response.status === 401) {
        router.replace(loginHref("/account/notifications", true));
        return;
      }
      if (!response.ok) {
        setError(await responseMessage(response));
        return;
      }
      const body = await response.json() as NotificationPage;
      setItems((previous) => replace ? body.items ?? [] : [...previous, ...(body.items ?? [])]);
      setNextCursor(body.nextCursor ?? null);
      setUnreadCount(body.unreadCount ?? 0);
    } catch {
      setError("Impossible de joindre le serveur.");
    } finally {
      if (replace) setLoading(false); else setMoreLoading(false);
    }
  }, [router]);

  useEffect(() => { void load(null, true); }, [load]);

  async function markRead(id: string) {
    setMarkingId(id);
    try {
      const response = await apiRequest(`/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
      if (response.status === 401) {
        router.replace(loginHref("/account/notifications", true));
        return;
      }
      if (!response.ok) {
        setError(await responseMessage(response));
        return;
      }
      setItems((current) => current.map((item) => item.id === id ? { ...item, readAt: item.readAt ?? new Date().toISOString() } : item));
      setUnreadCount((count) => Math.max(0, count - 1));
    } catch {
      setError("Impossible de marquer cette notification comme lue.");
    } finally {
      setMarkingId(null);
    }
  }

  async function markAll() {
    try {
      const response = await apiRequest("/notifications/read-all", { method: "POST" });
      if (response.status === 401) {
        router.replace(loginHref("/account/notifications", true));
        return;
      }
      if (!response.ok) {
        setError(await responseMessage(response));
        return;
      }
      const now = new Date().toISOString();
      setItems((current) => current.map((item) => ({ ...item, readAt: item.readAt ?? now })));
      setUnreadCount(0);
    } catch {
      setError("Impossible de marquer les notifications comme lues.");
    }
  }

  return (
    <CustomerShell active="account">
      <section className="account-card">
        <p className="eyebrow">Mon compte</p>
        <div className="notifications-heading">
          <div>
            <h1>Notifications</h1>
            <p className="auth-copy">Paiements, codes SMS, échéances de location et vérifications. Chaque événement important est aussi envoyé par e-mail.</p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void markAll()} disabled={unreadCount === 0}>
            Tout marquer comme lu
          </Button>
        </div>
      </section>

      <section className="account-card notifications-card" aria-labelledby="notifications-list-title">
        <div className="notifications-card-head">
          <h2 id="notifications-list-title">Historique</h2>
          {unreadCount > 0 ? <span className="account-unread">{unreadCount} non lue{unreadCount > 1 ? "s" : ""}</span> : null}
        </div>

        {loading ? (
          <p role="status" className="notification-state"><Spinner size="sm" label="Chargement des notifications" /> Chargement…</p>
        ) : error ? (
          <div role="alert" className="notification-state">
            <p className="admin-error">{error}</p>
            <Button variant="secondary" size="sm" onClick={() => void load(null, true)}>Réessayer</Button>
          </div>
        ) : items.length === 0 ? (
          <div className="notification-empty">
            <strong>Rien pour le moment</strong>
            <p>Vos paiements, codes reçus, renouvellements et décisions de vérification apparaîtront ici.</p>
            <Link className="checkout-text-link" href="/account">Retour à l’accueil</Link>
          </div>
        ) : (
          <>
            <ul className="notification-list notification-list-page">
              {items.map((notification) => (
                <NotificationItem
                  key={notification.id}
                  notification={notification}
                  onMarkRead={(id) => void markRead(id)}
                  marking={markingId === notification.id}
                />
              ))}
            </ul>
            {nextCursor ? (
              <div className="notification-more">
                <Button variant="secondary" size="sm" onClick={() => { void load(nextCursor, false); }} disabled={moreLoading}>
                  {moreLoading ? <Spinner size="sm" label="Chargement" /> : "Charger plus"}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </section>
    </CustomerShell>
  );
}

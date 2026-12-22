"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Sheet, Spinner } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";

export interface NotificationRecord {
  id: string;
  kind: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPage {
  unreadCount: number;
  items: NotificationRecord[];
  nextCursor?: string | null;
}

const KIND_LABELS: Record<string, string> = {
  WELCOME: "Compte",
  WALLET_TOP_UP: "Portefeuille",
  ORDER_PAID: "Commande",
  ORDER_NUMBER_ASSIGNED: "Numéro",
  ORDER_FULFILLED: "Code reçu",
  ORDER_REFUNDED: "Remboursement",
  ORDER_PROVISIONING: "Activation",
  ORDER_FAILED: "Activation",
  RENTAL_DOCUMENTS_REQUIRED: "Vérification",
  RENTAL_ACTIVE: "Location",
  RENTAL_RENEWED: "Location",
  RENTAL_RENEWAL_REMINDER: "Location",
  RENTAL_PAYMENT_DUE: "Paiement",
  RENTAL_RELEASED: "Location",
  RENTAL_CANCELLED: "Location",
  DOCUMENT_APPROVED: "Document",
  DOCUMENT_REJECTED: "Document",
  SUPPORT_REPLY: "Assistance",
};

export function notificationLabel(kind: string): string {
  return KIND_LABELS[kind] ?? "VNumber";
}

export function notificationHref(kind: string): string | null {
  if (kind.startsWith("ORDER_")) return "/account/orders";
  if (kind.startsWith("RENTAL_")) return "/account/numbers";
  if (kind === "WALLET_TOP_UP") return "/account/wallet";
  if (kind.startsWith("DOCUMENT_")) return "/account/kyc";
  if (kind === "SUPPORT_REPLY") return "/account/support";
  // Informational only (welcome, generic account messages): no destination.
  return null;
}

export function formatNotificationDate(value: string): string {
  return new Date(value).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
}

export function NotificationItem({
  notification,
  onMarkRead,
  marking = false,
}: {
  notification: NotificationRecord;
  onMarkRead?: (id: string) => void;
  marking?: boolean;
}) {
  const href = notificationHref(notification.kind);
  return (
    <li className={[
      "notification-item",
      notification.readAt ? "" : "is-unread",
      href ? "is-actionable" : "is-informational",
    ].filter(Boolean).join(" ")}>
      <div className="notification-item-head">
        <span className="notification-kind">{notificationLabel(notification.kind)}</span>
        <time dateTime={notification.createdAt}>{formatNotificationDate(notification.createdAt)}</time>
      </div>
      <strong>{notification.title}</strong>
      <p>{notification.body}</p>
      <div className="notification-item-actions">
        {href ? (
          <Link
            className="notification-open"
            href={href}
            onClick={() => { if (!notification.readAt && onMarkRead) onMarkRead(notification.id); }}
          >
            Ouvrir
          </Link>
        ) : null}
        {!notification.readAt && onMarkRead ? (
          <button
            type="button"
            className="notification-mark"
            disabled={marking}
            onClick={() => onMarkRead(notification.id)}
          >
            {marking ? "Enregistrement…" : "Marquer comme lue"}
          </button>
        ) : null}
        {notification.readAt ? <span className="notification-read">Lue</span> : null}
      </div>
    </li>
  );
}

export function NotificationBell() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [markingId, setMarkingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await apiRequest("/notifications?limit=6");
      if (response.status === 401) {
        setItems([]);
        setUnreadCount(0);
        return;
      }
      if (!response.ok) {
        setError(await responseMessage(response));
        return;
      }
      const body = await response.json() as NotificationPage;
      setItems(body.items ?? []);
      setUnreadCount(body.unreadCount ?? 0);
    } catch {
      setError("Impossible de joindre le serveur.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function markRead(id: string) {
    setMarkingId(id);
    try {
      const response = await apiRequest(`/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
      if (response.status === 401) {
        router.replace(loginHref("/account", true));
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
    <>
      <button
        type="button"
        className="notification-bell"
        aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} non lue${unreadCount > 1 ? "s" : ""}` : "Notifications"}
        onClick={() => { setOpen(true); void load(); }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
          <path d="M10.5 21a2 2 0 0 0 3 0" />
        </svg>
        {unreadCount > 0 ? <span className="notification-bell-badge">{unreadCount > 9 ? "9+" : unreadCount}</span> : null}
      </button>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Notifications"
        description={unreadCount > 0 ? `${unreadCount} non lue${unreadCount > 1 ? "s" : ""}` : "Tout est à jour"}
        side="right"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => void markAll()} disabled={unreadCount === 0}>Tout marquer comme lu</Button>
            <Link className="ui-button ui-button-secondary ui-button-sm" href="/account/notifications" onClick={() => setOpen(false)}>
              Tout voir
            </Link>
          </>
        }
      >
        {loading ? (
          <p role="status" className="notification-state"><Spinner size="sm" label="Chargement des notifications" /> Chargement…</p>
        ) : error ? (
          <div role="alert" className="notification-state">
            <p className="admin-error">{error}</p>
            <Button variant="secondary" size="sm" onClick={() => void load()}>Réessayer</Button>
          </div>
        ) : items.length === 0 ? (
          <p className="notification-state">Aucune notification pour le moment. Vos paiements, codes et échéances apparaîtront ici.</p>
        ) : (
          <ul className="notification-list">
            {items.map((notification) => (
              <NotificationItem
                key={notification.id}
                notification={notification}
                onMarkRead={(id) => void markRead(id)}
                marking={markingId === notification.id}
              />
            ))}
          </ul>
        )}
      </Sheet>
    </>
  );
}

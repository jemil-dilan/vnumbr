"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Badge, Button, Spinner } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";

type Message = {
  id: string;
  direction: string;
  fromE164: string | null;
  toE164: string;
  body: string;
  receivedAt: string;
  readAt: string | null;
};

type MessagePage = {
  items: Message[];
  nextCursor: string | null;
};

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatPhone(e164: string | null): string {
  if (!e164) return "Inconnu";
  return e164;
}

export default function NumberMessagesPage() {
  const params = useParams<{ numberId: string }>();
  const numberId = typeof params?.numberId === "string" ? params.numberId : "";
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [numberInfo, setNumberInfo] = useState<{ phoneE164: string } | null>(null);

  // Compose form state
  const [toE164, setToE164] = useState("");
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [sendSuccess, setSendSuccess] = useState("");

  const loadNumber = useCallback(async () => {
    if (!numberId) return;
    try {
      const response = await apiRequest(`/account/numbers/${encodeURIComponent(numberId)}`);
      if (response.status === 401) {
        router.replace(loginHref(`/account/numbers/${numberId}/messages`, true));
        return;
      }
      if (!response.ok) return;
      const detail = await response.json() as { phoneE164: string };
      setNumberInfo({ phoneE164: detail.phoneE164 });
    } catch {
      /* non-fatal */
    }
  }, [numberId, router]);

  const loadMessages = useCallback(async (cursor: string | null, append: boolean) => {
    if (!numberId) return;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams({ limit: "25" });
      if (cursor) qs.set("cursor", cursor);
      const response = await apiRequest(
        `/account/numbers/${encodeURIComponent(numberId)}/messages?${qs.toString()}`,
      );
      if (response.status === 401) {
        router.replace(loginHref(`/account/numbers/${numberId}/messages`, true));
        return;
      }
      if (!response.ok) {
        setError(await responseMessage(response));
        return;
      }
      const body = await response.json() as MessagePage;
      setMessages((prev) => (append ? [...prev, ...body.items] : body.items));
      setNextCursor(body.nextCursor);
    } catch {
      setError("Impossible de charger les messages.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [numberId, router]);

  useEffect(() => {
    void loadNumber();
    void loadMessages(null, false);
  }, [loadNumber, loadMessages]);

  async function markRead(messageId: string) {
    try {
      await apiRequest(`/account/messages/${encodeURIComponent(messageId)}/read`, {
        method: "PUT",
      });
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, readAt: new Date().toISOString() } : m)),
      );
    } catch {
      /* non-fatal */
    }
  }

  async function sendMessage() {
    if (!toE164.trim() || !content.trim()) {
      setSendError("Veuillez remplir tous les champs.");
      return;
    }
    setSending(true);
    setSendError("");
    setSendSuccess("");
    try {
      const response = await apiRequest(`/account/numbers/${encodeURIComponent(numberId)}/messages/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toE164: toE164.trim(), content: content.trim() }),
      });
      if (response.status === 401) {
        router.replace(loginHref(`/account/numbers/${numberId}/messages`, true));
        return;
      }
      const body = await response.json();
      if (!body.ok) {
        setSendError(body.error || "Erreur lors de l'envoi.");
        return;
      }
      setSendSuccess("SMS envoyé avec succès.");
      setToE164("");
      setContent("");
      // Reload messages to show the outbound message
      await loadMessages(null, false);
    } catch {
      setSendError("Impossible d'envoyer le SMS.");
    } finally {
      setSending(false);
    }
  }

  return (
    <CustomerShell active="numbers">
      <div className="account-card">
        <div className="account-panel-heading">
          <div>
            <p className="eyebrow">Messages</p>
            <h1>Messages</h1>
            {numberInfo && (
              <p className="auth-copy" style={{ marginTop: "0.25rem" }}>
                {numberInfo.phoneE164}
              </p>
            )}
          </div>
          <Link className="checkout-text-link" href={`/account/numbers/${encodeURIComponent(numberId)}`}>
            ← Retour au numéro
          </Link>
        </div>

        {error && <p className="admin-error" role="alert">{error}</p>}

        {/* Compose form */}
        <div
          style={{
            marginBottom: "1.5rem",
            padding: "1rem",
            background: "#f8fafc",
            borderRadius: "8px",
            border: "1px solid #e2e8f0",
          }}
        >
          <p className="eyebrow" style={{ marginBottom: "0.75rem" }}>Nouveaux SMS</p>
          {sendError && <p className="admin-error" role="alert" style={{ marginBottom: "0.5rem" }}>{sendError}</p>}
          {sendSuccess && (
            <p style={{ color: "#059669", marginBottom: "0.5rem" }} role="status">{sendSuccess}</p>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            <input
              type="tel"
              placeholder="Numéro de destination (+33...)"
              value={toE164}
              onChange={(e) => setToE164(e.target.value)}
              style={{
                padding: "0.5rem 0.75rem",
                border: "1px solid #cbd5e1",
                borderRadius: "6px",
                fontSize: "0.9rem",
              }}
            />
            <textarea
              placeholder="Votre message..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={3}
              style={{
                padding: "0.5rem 0.75rem",
                border: "1px solid #cbd5e1",
                borderRadius: "6px",
                fontSize: "0.9rem",
                resize: "vertical",
              }}
            />
            <Button
              onClick={() => void sendMessage()}
              loading={sending}
              disabled={!toE164.trim() || !content.trim()}
              style={{ alignSelf: "flex-start" }}
            >
              {sending ? "Envoi..." : "Envoyer le SMS"}
            </Button>
          </div>
        </div>

        {loading ? (
          <p role="status" className="availability">
            <Spinner size="sm" label="Chargement des messages" /> Chargement…
          </p>
        ) : messages.length === 0 ? (
          <div className="customer-empty" style={{ padding: "2rem 0" }}>
            <p>Aucun message pour ce numéro.</p>
            <p className="auth-copy" style={{ marginTop: "0.5rem" }}>
              Les SMS reçus et envoyés apparaîtront ici.
            </p>
          </div>
        ) : (
          <>
            <ul className="customer-data-list" style={{ marginTop: "1rem" }}>
              {messages.map((message) => {
                const isOutbound = message.direction === "OUTBOUND";
                return (
                  <li key={message.id} style={{ padding: "0.75rem 0", borderBottom: "1px solid #e2e8f0" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem" }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.25rem" }}>
                          <Badge tone={isOutbound ? "brand" : message.readAt ? "neutral" : "success"}>
                            {isOutbound ? "Envoyé" : message.readAt ? "Lu" : "Nouveau"}
                          </Badge>
                          <span style={{ fontSize: "0.85rem", color: "#64758a" }}>
                            {isOutbound ? `À ${formatPhone(message.toE164)}` : `De ${formatPhone(message.fromE164)}`}
                          </span>
                        </div>
                        <p style={{ margin: 0, wordBreak: "break-word", lineHeight: 1.5 }}>
                          {message.body}
                        </p>
                        <p style={{ margin: "0.5rem 0 0", fontSize: "0.8rem", color: "#64758a" }}>
                          {formatDateTime(message.receivedAt)}
                        </p>
                      </div>
                      {!isOutbound && !message.readAt && (
                        <Button
                          variant="secondary"
                          onClick={() => void markRead(message.id)}
                          style={{ flexShrink: 0 }}
                        >
                          Marquer lu
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>

            {nextCursor && (
              <div style={{ marginTop: "1rem", textAlign: "center" }}>
                <Button
                  variant="secondary"
                  loading={loadingMore}
                  onClick={() => void loadMessages(nextCursor, true)}
                >
                  {loadingMore ? "Chargement…" : "Charger plus"}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </CustomerShell>
  );
}

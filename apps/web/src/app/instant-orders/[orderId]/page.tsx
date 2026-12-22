"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Button, Skeleton, Spinner } from "@/components/ui";
import { FadeIn, ScaleIn } from "@/components/animations";
import { apiRequest, responseMessage } from "@/lib/api";
import { loginHref } from "@/lib/session";

type Phase = "waiting_number" | "waiting_code" | "code_ready" | "code_expired" | "refunded" | "failed";
type LiveStatus = {
  state: "pending" | "available" | "expired" | "unavailable";
  phase: Phase;
  orderStatus: string;
  phoneE164: string | null;
  appName: string | null;
  countryName: string | null;
  timeoutAt: string | null;
  failureCode: string | null;
  codeExpiresAt: string | null;
};
type RevealedCode = { code: string; expiresAt: string };

const MASKED_CODE = "••• •••";

function remaining(timeoutAt: string | null, now: number): string {
  if (!timeoutAt) return "";
  const left = new Date(timeoutAt).getTime() - now;
  if (left <= 0) return "Délai atteint";
  const minutes = Math.floor(left / 60_000);
  const seconds = Math.floor((left % 60_000) / 1000);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export default function InstantOrderLivePage() {
  const params = useParams<{ orderId: string }>();
  const orderId = typeof params?.orderId === "string" ? params.orderId : "";
  const router = useRouter();
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [revealed, setRevealed] = useState<RevealedCode | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reconnect, setReconnect] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [copied, setCopied] = useState<"number" | "code" | null>(null);
  const [now, setNow] = useState(() => Date.now());

  async function loadStatus(initial: boolean) {
    if (!orderId) return;
    if (initial) { setLoading(true); setError(""); }
    try {
      const res = await apiRequest(`/orders/${encodeURIComponent(orderId)}/code/status`);
      if (res.status === 401) { router.replace(loginHref(`/instant-orders/${orderId}`, true)); return; }
      if (!res.ok) {
        if (initial) setError(await responseMessage(res));
        else setReconnect(true);
        return;
      }
      setStatus(await res.json() as LiveStatus);
      setReconnect(false);
    } catch {
      if (initial) setError("Impossible de charger le suivi.");
      else setReconnect(true);
    } finally {
      if (initial) setLoading(false);
    }
  }

  useEffect(() => { void loadStatus(true); }, [orderId]);

  const waiting = status?.phase === "waiting_number" || status?.phase === "waiting_code";

  useEffect(() => {
    if (!waiting || !orderId) return;
    const timer = window.setInterval(() => { void loadStatus(false); }, 4_000);
    return () => window.clearInterval(timer);
  }, [waiting, orderId]);

  useEffect(() => {
    if (!waiting && status?.phase !== "code_ready") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [waiting, status?.phase]);

  async function copy(value: string, kind: "number" | "code") {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied((current) => (current === kind ? null : current)), 2000);
    } catch {
      setActionError("Copie automatique indisponible. Sélectionnez le texte pour le copier.");
    }
  }

  async function revealCode() {
    setBusy(true); setActionError("");
    try {
      const res = await apiRequest(`/orders/${encodeURIComponent(orderId)}/code`);
      if (!res.ok) { setActionError(await responseMessage(res)); return; }
      setRevealed(await res.json() as RevealedCode);
    } catch {
      setActionError("Impossible d'afficher le code. Réessayez.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelOrder() {
    setBusy(true); setActionError("");
    try {
      const res = await apiRequest(`/orders/${encodeURIComponent(orderId)}/cancel`, { method: "POST" });
      if (!res.ok) { setActionError(await responseMessage(res)); return; }
      setConfirmCancel(false);
      setRevealed(null);
      await loadStatus(false);
    } catch {
      setActionError("Impossible d'annuler. Vérifiez la connexion et réessayez.");
    } finally {
      setBusy(false);
    }
  }

  const app = status?.appName ?? "l'application";
  const country = status?.countryName ?? "le pays choisi";
  const codeVisible = status?.phase === "code_ready" && revealed && (!revealed.expiresAt || new Date(revealed.expiresAt).getTime() > now);

  return (
    <CustomerShell active="account">
      <section className="account-card">
        <p className="eyebrow"><Link href="/account/orders" style={{ color: "inherit" }}>Mes commandes</Link></p>
        <h1>Suivi du numéro</h1>
        <p className="auth-copy">Le numéro, le délai et le code, mis à jour automatiquement.</p>
      </section>

      {loading ? <section className="customer-dashboard-panel" style={{ marginTop: "1rem" }}><Skeleton className="checkout-skeleton-main" /></section>
      : error || !status ? (
        <section className="customer-dashboard-panel" style={{ marginTop: "1rem" }} role="alert">
          <p className="admin-error">{error || "Commande introuvable."}</p>
          <Button variant="secondary" size="sm" onClick={() => void loadStatus(true)}>Réessayer</Button>
        </section>
      ) : (
        <FadeIn className="instant-code-panel instant-live" y={8}>
          <div className="instant-code-head">
            <h2>Numéro pour {app}</h2>
            <span className="instant-code-badge">{status.phase === "refunded" ? "Recrédité" : status.phase === "code_ready" ? "Code reçu" : "En cours"}</span>
          </div>

          {reconnect ? <p className="instant-live-reconnect" role="status">Connexion interrompue. Nouvelle tentative automatique.</p> : null}

          <AnimatePresence mode="wait">
            <motion.div
              key={status.phase}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
              className="instant-live-status"
            >
            {status.phase === "waiting_number" ? (
              <p className="instant-code-hint"><Spinner size="sm" label="Réservation" /> Nous réservons un numéro {country}. Restez sur cette page.</p>
            ) : null}

            {status.phoneE164 ? (
              <>
                <p className="instant-code-number">Numéro à utiliser : <strong>{status.phoneE164}</strong></p>
                <div className="instant-live-actions">
                  <Button size="sm" variant="secondary" onClick={() => void copy(status.phoneE164!, "number")}>
                    {copied === "number" ? "Numéro copié" : "Copier le numéro"}
                  </Button>
                </div>
                <p className="instant-code-hint">Dans {app}, choisissez {country} et entrez ce numéro. Le code s’affiche ici.</p>
              </>
            ) : null}

            {waiting && status.timeoutAt ? (
              <p className="instant-code-hint">Temps restant avant annulation automatique : {remaining(status.timeoutAt, now)}.</p>
            ) : null}

            {status.phase === "code_ready" ? (
              <>
                <p className="instant-code-hint">Le code est arrivé. Le paiement est conservé.</p>
                <p className={`instant-code-value${codeVisible ? "" : " instant-code-value-muted"}`} aria-label={codeVisible ? "Code de vérification" : "Code masqué"}>
                  {codeVisible ? revealed.code : MASKED_CODE}
                </p>
                <div className="instant-live-actions">
                  {codeVisible ? (
                    <Button size="sm" variant="secondary" onClick={() => void copy(revealed.code, "code")}>{copied === "code" ? "Code copié" : "Copier le code"}</Button>
                  ) : (
                    <Button size="sm" loading={busy} onClick={() => void revealCode()}>Afficher le code</Button>
                  )}
                  {codeVisible ? <Button size="sm" variant="ghost" onClick={() => setRevealed(null)}>Masquer</Button> : null}
                </div>
              </>
            ) : null}

            {status.phase === "code_expired" ? (
              <p className="instant-code-hint">Ce code a expiré et a été supprimé. Il ne peut plus être affiché.</p>
            ) : null}

            {status.phase === "refunded" ? (
              <>
                <p className="instant-code-hint">Aucun code n’est arrivé. Vous n’êtes pas débité : le montant est de retour sur votre portefeuille.</p>
                <div className="instant-live-actions">
                  <Link className="ui-button ui-button-primary ui-button-sm" href="/numbers">Réessayer avec un autre numéro</Link>
                </div>
              </>
            ) : null}

            {status.phase === "failed" ? (
              <>
                <p className="instant-code-hint">Le fournisseur n’a pas pu terminer cette commande{status.failureCode ? ` (${status.failureCode})` : ""}. Vous pouvez recommencer.</p>
                <div className="instant-live-actions">
                  <Link className="ui-button ui-button-primary ui-button-sm" href="/numbers">Réessayer</Link>
                </div>
              </>
            ) : null}
          </motion.div>
          </AnimatePresence>

          {waiting ? (
            confirmCancel ? (
              <div className="instant-live-actions">
                <Button size="sm" variant="danger" loading={busy} onClick={() => void cancelOrder()}>Confirmer l’annulation</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmCancel(false)}>Continuer d’attendre</Button>
              </div>
            ) : (
              <div className="instant-live-actions">
                <Button size="sm" variant="secondary" onClick={() => { setConfirmCancel(true); setActionError(""); }}>Annuler et être remboursé</Button>
              </div>
            )
          ) : null}

          {actionError ? <p className="admin-error" role="alert">{actionError}</p> : null}
          <p className="instant-code-note">Sans code, pas de débit. Un code reçu pendant l’annulation est conservé.</p>
        </FadeIn>
      )}
    </CustomerShell>
  );
}

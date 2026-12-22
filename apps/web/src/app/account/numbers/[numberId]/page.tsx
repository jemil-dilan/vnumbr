"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { CustomerShell } from "@/components/shells/customer-shell";
import { Badge, Button, Skeleton, Spinner } from "@/components/ui";
import { apiRequest, responseMessage } from "@/lib/api";
import { formatMoney } from "@/lib/money";
import { loginHref } from "@/lib/session";

type KycDocument = { documentType: string; status: string; rejectionReason: string | null; createdAt: string };
type NumberDetail = {
  id: string;
  phoneE164: string;
  countryCode: string;
  type: string;
  capabilities: Record<string, unknown>;
  providerNumberId: string;
  status: string;
  assignedAt: string | null;
  releasedAt: string | null;
  reservationExpiresAt: string | null;
  rental: {
    id: string;
    status: string;
    orderId: string | null;
    price: string;
    setupAmount: string;
    currency: string;
    termMonths: number;
    periodStart: string | null;
    periodEnd: string | null;
    graceEndsAt: string | null;
    releaseAt: string | null;
    lastRenewedAt: string | null;
    lastRenewalError: string | null;
    cancelAtPeriodEnd: boolean;
    failureCode: string | null;
  } | null;
  order: { id: string; orderNumber: string; status: string } | null;
  kyc: {
    required: boolean;
    status: string | null;
    decidedAt: string | null;
    requiredDocumentTypes: string[];
    documents: KycDocument[];
  };
  invoice: { id: string; invoiceNumber: string; status: string; total: string; currency: string; issuedAt: string } | null;
};

const NUMBER_LABELS: Record<string, string> = {
  RESERVED: "Réservé",
  PENDING_PAYMENT: "Paiement requis",
  PENDING_DOCUMENTATION: "Documents requis",
  ACTIVE: "Actif",
  PAUSED: "En pause",
  SUSPENDED: "Suspendu",
  EXPIRED: "Expiré",
  CANCELLED: "Annulé",
  RELEASED: "Libéré",
};

const RENTAL_LABELS: Record<string, string> = {
  ACTIVE: "Location active",
  PAYMENT_DUE: "Renouvellement en attente",
  PROVISIONING: "Activation en cours",
  PENDING_PAYMENT: "Paiement requis",
  PENDING_DOCUMENTATION: "Documents requis",
  SUSPENDED: "Location suspendue",
  EXPIRED: "Location expirée",
  CANCELLED: "Location annulée",
  FAILED: "Activation échouée",
  RELEASED: "Location terminée",
};

const DOCUMENT_LABELS: Record<string, string> = {
  IDENTITY: "Pièce d’identité",
  ADDRESS_PROOF: "Justificatif de domicile",
};

const KYC_LABELS: Record<string, string> = {
  PENDING: "Vérification en cours",
  APPROVED: "Vérification approuvée",
  REJECTED: "Vérification refusée",
};

const DOCUMENT_STATUS_LABELS: Record<string, string> = {
  PENDING: "En attente",
  APPROVED: "Approuvé",
  REJECTED: "Refusé",
  EXPIRED: "Expiré",
};

function numberTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "ACTIVE") return "success";
  if (status === "PENDING_PAYMENT" || status === "PENDING_DOCUMENTATION" || status === "PAUSED" || status === "RESERVED") return "warning";
  if (status === "SUSPENDED" || status === "EXPIRED" || status === "CANCELLED") return "danger";
  return "neutral";
}

function rentalTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "ACTIVE") return "success";
  if (status === "PAYMENT_DUE" || status === "PROVISIONING" || status === "PENDING_PAYMENT" || status === "PENDING_DOCUMENTATION") return "warning";
  if (status === "FAILED" || status === "SUSPENDED" || status === "EXPIRED" || status === "CANCELLED") return "danger";
  return "neutral";
}

function describeCapabilities(caps: Record<string, unknown>): string {
  const parts: string[] = [];
  if (caps.sms_in === true || caps.smsInbound === true) parts.push("SMS entrants");
  if (caps.voice_in === true || caps.voiceInbound === true) parts.push("Appels entrants");
  return parts.length ? parts.join(" · ") : "Réception limitée";
}

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString("fr-FR") : "—";
}

export default function NumberDetailPage() {
  const params = useParams<{ numberId: string }>();
  const numberId = typeof params?.numberId === "string" ? params.numberId : "";
  const router = useRouter();
  const [detail, setDetail] = useState<NumberDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);

  const load = useCallback(async () => {
    if (!numberId) return;
    setLoading(true);
    setError("");
    try {
      const response = await apiRequest(`/account/numbers/${encodeURIComponent(numberId)}`);
      if (response.status === 401) {
        router.replace(loginHref(`/account/numbers/${numberId}`, true));
        return;
      }
      if (!response.ok) {
        setError(await responseMessage(response));
        return;
      }
      setDetail(await response.json() as NumberDetail);
    } catch {
      setError("Impossible de joindre le serveur.");
    } finally {
      setLoading(false);
    }
  }, [numberId, router]);

  useEffect(() => { void load(); }, [load]);

  async function rentalAction(action: "cancel" | "resume" | "renew") {
    const orderId = detail?.rental?.orderId;
    if (!orderId) return;
    setBusy(action);
    setActionError("");
    setNotice("");
    try {
      const response = await apiRequest(`/orders/${encodeURIComponent(orderId)}/rental/${action}`, { method: "POST" });
      if (!response.ok) {
        setActionError(await responseMessage(response));
        return;
      }
      setNotice(
        action === "cancel" ? "Résiliation programmée à la fin de la période payée."
          : action === "resume" ? "Résiliation annulée : le numéro sera renouvelé."
            : "Paiement relancé.",
      );
      setConfirmCancel(false);
      await load();
    } catch {
      setActionError("Impossible de joindre le serveur.");
    } finally {
      setBusy("");
    }
  }

  const rental = detail?.rental ?? null;

  return (
    <CustomerShell active="numbers">
      <section className="account-card">
        <p className="eyebrow"><Link href="/account/numbers" style={{ color: "inherit" }}>Mes numéros</Link></p>
        <h1>{detail?.phoneE164 ?? "Numéro"}</h1>
        <p className="auth-copy">Détail du numéro, de la location et des vérifications associées.</p>
      </section>

      {loading ? (
        <section className="customer-dashboard-panel" style={{ marginTop: "1rem" }}><Skeleton className="checkout-skeleton-main" /></section>
      ) : error || !detail ? (
        <section className="customer-dashboard-panel" style={{ marginTop: "1rem" }} role="alert">
          <p className="admin-error">{error || "Numéro introuvable."}</p>
          <div className="instant-code-actions">
            <Button size="sm" variant="secondary" onClick={() => void load()}>Réessayer</Button>
            <Link className="ui-button ui-button-secondary ui-button-sm" href="/account/numbers">Retour aux numéros</Link>
          </div>
        </section>
      ) : (
        <section className="customer-dashboard" style={{ marginTop: "1rem" }}>
          <div className="customer-dashboard-heading">
            <div>
              <p className="eyebrow">{detail.countryCode} · {detail.type === "MOBILE" ? "Mobile" : detail.type}</p>
              <h2 className="account-number-value">{detail.phoneE164}</h2>
            </div>
            <Badge tone={numberTone(detail.status)}>{NUMBER_LABELS[detail.status] ?? detail.status}</Badge>
          </div>

          {notice ? <p className="form-message" role="status">{notice}</p> : null}
          {actionError ? <p className="admin-error" role="alert">{actionError}</p> : null}

          <div className="customer-dashboard-grid">
            <section className="customer-dashboard-panel">
              <h3>Le numéro</h3>
              <ul className="customer-data-list">
                <li><strong>Pays</strong><span>{detail.countryCode}</span></li>
                <li><strong>Capacités</strong><span>{describeCapabilities(detail.capabilities)}</span></li>
                <li>
                  <strong>Messages</strong>
                  <span>
                    <Link href={`/account/numbers/${encodeURIComponent(numberId)}/messages`} className="checkout-text-link">
                      Voir la boîte de réception →
                    </Link>
                  </span>
                </li>
                <li><strong>Attribué le</strong><span>{formatDate(detail.assignedAt)}</span></li>
                {detail.releasedAt ? <li><strong>Libéré le</strong><span>{formatDate(detail.releasedAt)}</span></li> : null}
                {detail.order ? (
                  <li>
                    <strong>Commande</strong>
                    <span><Link href={`/account/orders/${encodeURIComponent(detail.order.id)}`}>{detail.order.orderNumber}</Link></span>
                  </li>
                ) : null}
                {detail.invoice ? (
                  <li>
                    <strong>Dernière facture</strong>
                    <span>
                      {detail.invoice.invoiceNumber} · {formatMoney(detail.invoice.total, detail.invoice.currency)} ·{" "}
                      <Link href={`/account/invoices/${encodeURIComponent(detail.invoice.id)}`}>Voir</Link>
                    </span>
                  </li>
                ) : null}
              </ul>
            </section>

            <section className="customer-dashboard-panel" aria-live="polite">
              <div className="account-panel-heading">
                <h3>Location</h3>
                {rental ? <Badge tone={rentalTone(rental.status)}>{RENTAL_LABELS[rental.status] ?? rental.status}</Badge> : null}
              </div>
              {!rental ? (
                <p className="customer-empty">Aucune location n’est associée à ce numéro.</p>
              ) : (
                <>
                  <ul className="customer-data-list">
                    <li><strong>Formule</strong><span>{formatMoney(rental.price, rental.currency)} / {rental.termMonths} mois{Number(rental.setupAmount) > 0 ? ` + ${formatMoney(rental.setupAmount, rental.currency)} de mise en service` : ""}</span></li>
                    {rental.periodEnd ? <li><strong>Période payée</strong><span>{formatDate(rental.periodStart)} → {formatDate(rental.periodEnd)}</span></li> : null}
                    {rental.lastRenewedAt ? <li><strong>Dernier renouvellement</strong><span>{formatDate(rental.lastRenewedAt)}</span></li> : null}
                    {rental.cancelAtPeriodEnd ? <li><strong>Résiliation</strong><span>Programmée à la fin de la période payée</span></li> : null}
                    {rental.releaseAt ? <li><strong>Libération</strong><span>{formatDate(rental.releaseAt)}</span></li> : null}
                  </ul>

                  {rental.status === "PAYMENT_DUE" ? (
                    <div className="checkout-notice" role="alert" style={{ marginTop: "0.75rem" }}>
                      <strong>Renouvellement en attente</strong>
                      <p>
                        Le prélèvement n’a pas pu être effectué. Rechargez votre portefeuille puis relancez le paiement pour conserver ce numéro.
                        {rental.graceEndsAt ? ` Récupération possible jusqu’au ${formatDate(rental.graceEndsAt)}.` : ""}
                      </p>
                      <div className="instant-code-actions">
                        <Link className="ui-button ui-button-primary ui-button-sm" href="/account/wallet">Recharger</Link>
                        <Button size="sm" variant="secondary" loading={busy === "renew"} onClick={() => void rentalAction("renew")}>Relancer le paiement</Button>
                      </div>
                      {rental.lastRenewalError ? (
                        <p className="instant-code-note">Dernière tentative : {rental.lastRenewalError === "INSUFFICIENT_BALANCE" ? "solde insuffisant" : rental.lastRenewalError}.</p>
                      ) : null}
                    </div>
                  ) : rental.status === "ACTIVE" ? (
                    <div style={{ marginTop: "0.75rem" }}>
                      {rental.cancelAtPeriodEnd ? (
                        <>
                          <p className="instant-code-hint">
                            Résiliation programmée : le numéro sera libéré à la fin de la période payée{rental.periodEnd ? ` (${formatDate(rental.periodEnd)})` : ""}.
                          </p>
                          <Button size="sm" variant="secondary" loading={busy === "resume"} onClick={() => void rentalAction("resume")}>Annuler la résiliation</Button>
                        </>
                      ) : confirmCancel ? (
                        <>
                          <p className="instant-code-hint">Confirmez-vous l’arrêt du renouvellement ? Le numéro restera actif jusqu’à la fin de la période déjà payée, puis sera libéré.</p>
                          <div className="instant-code-actions">
                            <Button size="sm" variant="danger" loading={busy === "cancel"} onClick={() => void rentalAction("cancel")}>Confirmer la résiliation</Button>
                            <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(false)}>Annuler</Button>
                          </div>
                        </>
                      ) : (
                        <Button size="sm" variant="secondary" onClick={() => setConfirmCancel(true)}>Résilier en fin de période</Button>
                      )}
                    </div>
                  ) : rental.status === "PROVISIONING" ? (
                    <p className="instant-code-hint" style={{ marginTop: "0.75rem" }}><Spinner size="sm" label="Activation" /> Activation en cours chez notre partenaire.</p>
                  ) : rental.status === "PENDING_DOCUMENTATION" ? (
                    <p className="instant-code-hint" style={{ marginTop: "0.75rem" }}>
                      L’activation démarrera dès que votre vérification d’identité sera validée.{" "}
                      <Link href={`/account/kyc?number=${encodeURIComponent(detail.providerNumberId)}`}>Compléter mes documents</Link>
                    </p>
                  ) : rental.status === "RELEASED" ? (
                    <p className="instant-code-hint" style={{ marginTop: "0.75rem" }}>Ce numéro a été libéré{rental.releaseAt ? ` le ${formatDate(rental.releaseAt)}` : ""}, après la fin de sa période payée.</p>
                  ) : null}
                </>
              )}
            </section>
          </div>

          {detail.kyc.required ? (
            <section className="customer-dashboard-panel" style={{ marginTop: "1rem" }}>
              <div className="account-panel-heading">
                <h3>Vérification d’identité</h3>
                <Badge tone={detail.kyc.status === "APPROVED" ? "success" : detail.kyc.status === "REJECTED" ? "danger" : "warning"}>
                  {detail.kyc.status ? KYC_LABELS[detail.kyc.status] ?? detail.kyc.status : "Documents à fournir"}
                </Badge>
              </div>
              <p className="instant-code-hint">
                Ce pays exige une vérification d’identité pour activer et conserver le numéro.{" "}
                <Link href={`/account/kyc?number=${encodeURIComponent(detail.providerNumberId)}`}>Gérer mes documents</Link>
              </p>
              <ul className="customer-data-list">
                {detail.kyc.requiredDocumentTypes.map((type) => {
                  const document = detail.kyc.documents.find((item) => item.documentType === type);
                  return (
                    <li key={type}>
                      <strong>{DOCUMENT_LABELS[type] ?? type}</strong>
                      <span>
                        {document ? DOCUMENT_STATUS_LABELS[document.status] ?? document.status : "Non fourni"}
                        {document?.status === "APPROVED" ? ` · ${formatDate(document.createdAt)}` : ""}
                        {document?.rejectionReason ? ` · ${document.rejectionReason}` : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {detail.kyc.decidedAt ? <p className="instant-code-note">Décision rendue le {formatDate(detail.kyc.decidedAt)}.</p> : null}
            </section>
          ) : null}
        </section>
      )}
    </CustomerShell>
  );
}

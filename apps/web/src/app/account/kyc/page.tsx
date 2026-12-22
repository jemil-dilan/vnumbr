'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { API_BASE, apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { Badge, Button, Field, Input, Spinner } from '@/components/ui';
import { CustomerShell } from '@/components/shells/customer-shell';

// ---------------------------------------------------------------------------
// Types matching the backend KycService / DocumentsService
// ---------------------------------------------------------------------------

interface ChecklistRow {
  documentType: string;
  approved: boolean;
  pending: boolean;
  rejectionReason: string | null;
}

interface VerificationCaseView {
  id: string;
  status: string;
  countryCode: string;
  providerName: string;
  requiredDocumentTypes: string[];
  checklist: ChecklistRow[];
  createdAt: string;
  decidedAt: string | null;
}

interface DocumentView {
  id: string;
  caseId: string | null;
  documentType: string;
  status: string;
  mimeType: string | null;
  sizeBytes: number | null;
  rejectionReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

const DOCUMENT_TYPE_LABEL: Record<string, string> = {
  IDENTITY: 'Pièce d’identité',
  ADDRESS_PROOF: 'Justificatif de domicile',
};

const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = {
  APPROVED: 'success',
  PENDING: 'warning',
  REJECTED: 'danger',
};

const STATUS_LABEL: Record<string, string> = {
  APPROVED: 'Approuvé',
  PENDING: 'En vérification',
  REJECTED: 'Rejeté',
  EXPIRED: 'Expiré',
};

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_TYPES = 'image/jpeg,image/png,application/pdf';

function typeLabel(type: string): string {
  return DOCUMENT_TYPE_LABEL[type] ?? type;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

// ---------------------------------------------------------------------------

export default function KycPage() {
  return (
    <Suspense fallback={<KycFallback />}>
      <KycView />
    </Suspense>
  );
}

function KycFallback() {
  return (
    <CustomerShell active="account">
      <section className="account-card" aria-busy="true">
        <p role="status"><Spinner size="sm" label="Chargement" /> Chargement…</p>
      </section>
    </CustomerShell>
  );
}

function KycView() {
  const params = useSearchParams();
  const providerNumberId = params.get('number');

  const [cases, setCases] = useState<VerificationCaseView[] | null>(null);
  const [documents, setDocuments] = useState<DocumentView[] | null>(null);
  const [requirement, setRequirement] = useState<{ required: boolean; case: VerificationCaseView | null } | null>(null);
  const [pageError, setPageError] = useState('');
  const [notice, setNotice] = useState('');
  const [expired, setExpired] = useState(false);
  const [opening, setOpening] = useState(false);

  // Upload state keyed by `${caseId}:${documentType}`
  const [uploading, setUploading] = useState('');
  const [uploadError, setUploadError] = useState('');

  const reload = useCallback(async () => {
    setPageError('');
    try {
      const [casesRes, docsRes] = await Promise.all([apiRequest('/kyc/status'), apiRequest('/documents')]);
      if (casesRes.status === 401 || docsRes.status === 401) { setExpired(true); return; }
      if (!casesRes.ok) { setPageError(await responseMessage(casesRes)); return; }
      const casesBody = await casesRes.json() as { cases: VerificationCaseView[] } | VerificationCaseView[];
      setCases(Array.isArray(casesBody) ? casesBody : casesBody.cases ?? []);
      if (docsRes.ok) {
        const docsBody = await docsRes.json() as DocumentView[] | { documents: DocumentView[] };
        setDocuments(Array.isArray(docsBody) ? docsBody : docsBody.documents ?? []);
      } else {
        setDocuments([]);
      }
    } catch {
      setPageError('Impossible de charger vos vérifications.');
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  // Requirement probe for the number coming from checkout: never creates anything.
  useEffect(() => {
    if (!providerNumberId) { setRequirement(null); return; }
    let active = true;
    setRequirement(null);
    apiRequest(`/kyc/requirements?providerNumberId=${encodeURIComponent(providerNumberId)}`)
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401) { setExpired(true); return; }
        if (!res.ok) return;
        const body = await res.json() as { required: boolean; case: VerificationCaseView | null };
        if (active) setRequirement(body);
      })
      .catch(() => { /* the banner is non-fatal */ });
    return () => { active = false; };
  }, [providerNumberId]);

  async function openCase() {
    if (!providerNumberId) return;
    setOpening(true);
    setNotice(''); setPageError('');
    try {
      const res = await apiRequest('/kyc/cases', { method: 'POST', body: JSON.stringify({ providerNumberId }) });
      if (!res.ok) { setPageError(await responseMessage(res)); return; }
      setNotice('Dossier de vérification ouvert. Ajoutez les documents demandés ci-dessous.');
      await reload();
    } catch {
      setPageError('Impossible d’ouvrir le dossier de vérification.');
    } finally {
      setOpening(false);
    }
  }

  async function upload(caseId: string, documentType: string, file: File) {
    const key = `${caseId}:${documentType}`;
    setUploading(key);
    setUploadError(''); setNotice(''); setPageError('');
    try {
      if (file.size > MAX_FILE_BYTES) {
        setUploadError('Le fichier dépasse la taille maximale de 10 Mo.');
        return;
      }
      const form = new FormData();
      form.append('caseId', caseId);
      form.append('documentType', documentType);
      form.append('file', file);
      const res = await fetch(`${API_BASE}/documents`, {
        method: 'POST',
        body: form,
        credentials: 'include',
      });
      if (!res.ok) {
        setUploadError(await responseMessage(res));
        return;
      }
      setNotice('Document envoyé. Il est en cours de vérification par notre équipe.');
      await reload();
    } catch {
      setUploadError('Impossible d’envoyer le document. Réessayez.');
    } finally {
      setUploading('');
    }
  }

  if (expired) {
    return (
      <CustomerShell active="account">
        <section className="account-card">
          <h1>Vérification d’identité</h1>
          <p>Votre session a expiré. Connectez-vous pour consulter vos documents.</p>
          <Link className="ui-button ui-button-primary" href={loginHref('/account/kyc', true)}>Se connecter</Link>
        </section>
      </CustomerShell>
    );
  }

  if (pageError && cases === null) {
    return (
      <CustomerShell active="account">
        <section className="account-card" role="alert">
          <p>{pageError}</p>
          <Link href="/account">Retour à mon espace</Link>
        </section>
      </CustomerShell>
    );
  }

  return (
    <CustomerShell active="account">
      <section className="account-card kyc-page" aria-labelledby="kyc-page-title">
        <div className="kyc-page-header">
          <div>
            <p className="eyebrow">Espace client</p>
            <h1 id="kyc-page-title">Vérification d’identité</h1>
          </div>
        </div>

        {notice ? <p className="form-message" role="status">{notice}</p> : null}
        {pageError ? <p className="kyc-page-error" role="alert">{pageError}</p> : null}

        {providerNumberId && requirement === null ? (
          <p className="kyc-page-muted" role="status"><Spinner size="sm" label="Vérification" /> Analyse du numéro sélectionné…</p>
        ) : null}

        {requirement && !requirement.required ? (
          <div className="kyc-page-none" role="note">
            <p><strong>Aucune vérification d’identité n’est requise pour ce numéro.</strong> Vous pouvez poursuivre votre commande sans envoyer de document.</p>
          </div>
        ) : null}

        {requirement?.required && !requirement.case ? (
          <div className="kyc-page-required" role="note">
            <p><strong>Ce numéro nécessite une vérification d’identité.</strong> Ouvrez votre dossier, puis envoyez les documents demandés. Votre numéro sera activé après validation.</p>
            <Button variant="primary" size="sm" disabled={opening} onClick={() => void openCase()}>
              {opening ? 'Ouverture…' : 'Ouvrir mon dossier de vérification'}
            </Button>
          </div>
        ) : null}

        {cases === null ? (
          <p className="kyc-page-muted" role="status"><Spinner size="sm" label="Chargement" /> Chargement de vos dossiers…</p>
        ) : cases.length === 0 && !requirement?.required ? (
          <div className="kyc-page-none" role="note">
            <p><strong>Aucune vérification n’est nécessaire pour le moment.</strong> Cette page ne concerne que les numéros dont le fournisseur exige une pièce d’identité.</p>
          </div>
        ) : (
          cases.map((verificationCase) => <KycCase key={verificationCase.id} verificationCase={verificationCase} uploading={uploading} uploadError={uploadError} onUpload={upload} />)
        )}

        {documents !== null && documents.length > 0 ? (
          <div className="kyc-page-docs">
            <h2>Mes documents</h2>
            <ul className="kyc-docs-list">
              {documents.map((doc) => (
                <li key={doc.id} className="kyc-docs-row">
                  <div className="kyc-docs-meta">
                    <strong>{typeLabel(doc.documentType)}</strong>
                    <span>{formatDate(doc.createdAt)}{doc.sizeBytes ? ` · ${(doc.sizeBytes / 1024).toFixed(0)} Ko` : ''}</span>
                  </div>
                  <div className="kyc-docs-actions">
                    <Badge tone={STATUS_TONE[doc.status] ?? 'neutral'}>{STATUS_LABEL[doc.status] ?? doc.status}</Badge>
                    <a className="ui-button ui-button-secondary ui-button-sm" href={`${API_BASE}/documents/${encodeURIComponent(doc.id)}/download`}>Télécharger</a>
                  </div>
                </li>
              ))}
            </ul>
            <p className="kyc-page-hint">Vos documents sont chiffrés et ne sont visibles que par vous et par l’équipe de vérification.</p>
          </div>
        ) : null}
      </section>
    </CustomerShell>
  );
}

function KycCase({
  verificationCase,
  uploading,
  uploadError,
  onUpload,
}: {
  verificationCase: VerificationCaseView;
  uploading: string;
  uploadError: string;
  onUpload: (caseId: string, documentType: string, file: File) => Promise<void>;
}) {
  const [fileByType, setFileByType] = useState<Record<string, File | null>>({});

  return (
    <div className="kyc-case" aria-labelledby={`kyc-case-${verificationCase.id}`}>
      <div className="kyc-case-head">
        <h2 id={`kyc-case-${verificationCase.id}`}>
          Dossier {verificationCase.countryCode} · {verificationCase.providerName}
        </h2>
        <Badge tone={verificationCase.status === 'APPROVED' ? 'success' : 'warning'}>
          {verificationCase.status === 'APPROVED' ? 'Vérification approuvée' : 'En attente de documents'}
        </Badge>
      </div>

      <ul className="kyc-checklist">
        {verificationCase.checklist.map((row) => {
          const uploadKey = `${verificationCase.id}:${row.documentType}`;
          const file = fileByType[row.documentType] ?? null;
          const canUpload = !row.approved && !row.pending && verificationCase.status !== 'APPROVED';
          return (
            <li key={row.documentType} className={`kyc-checklist-row${row.approved ? ' kyc-checklist-row--approved' : ''}${row.pending ? ' kyc-checklist-row--pending' : ''}`}>
              <div className="kyc-checklist-meta">
                <strong>{typeLabel(row.documentType)}</strong>
                {row.approved ? <Badge tone="success">Approuvé</Badge>
                  : row.pending ? <Badge tone="warning">En vérification</Badge>
                  : <Badge tone="neutral">Manquant</Badge>}
              </div>
              {row.rejectionReason && !row.approved && !row.pending ? (
                <p className="kyc-checklist-rejection" role="note">Motif du rejet : {row.rejectionReason}</p>
              ) : null}
              {canUpload ? (
                <div className="kyc-checklist-upload">
                  <Field label={`Fichier (${typeLabel(row.documentType)})`} htmlFor={`kyc-file-${verificationCase.id}-${row.documentType}`} hint="JPEG, PNG ou PDF — 10 Mo maximum.">
                    <Input
                      id={`kyc-file-${verificationCase.id}-${row.documentType}`}
                      type="file"
                      accept={ACCEPTED_TYPES}
                      onChange={(event) => setFileByType((prev) => ({ ...prev, [row.documentType]: event.target.files?.[0] ?? null }))}
                    />
                  </Field>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!file || uploading === uploadKey}
                    onClick={() => { if (file) void onUpload(verificationCase.id, row.documentType, file); }}
                  >
                    {uploading === uploadKey ? <><Spinner size="sm" label="Envoi" /> Envoi…</> : 'Envoyer ce document'}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {uploadError && !uploading ? <p className="kyc-page-error" role="alert">{uploadError}</p> : null}
    </div>
  );
}

'use client';

import Link from 'next/link';
import { FormEvent, Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { Badge, Button, Field, Input, Spinner } from '@/components/ui';
import { AuthShell } from '@/components/shells/auth-shell';

type State = 'checking' | 'verifying' | 'verified' | 'invalid' | 'error';

function VerificationForm() {
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<State>('checking');
  const [message, setMessage] = useState('');
  const [resendEmail, setResendEmail] = useState('');
  const [resendNotice, setResendNotice] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!token) {
      setState('invalid');
      return;
    }
    async function run() {
      try {
        const status = await apiRequest(`/auth/verify-email/status?token=${encodeURIComponent(token)}`);
        const statusBody = await status.json().catch(() => null) as { valid?: boolean } | null;
        if (!status.ok || !statusBody?.valid) {
          setState('invalid');
          return;
        }
        setState('verifying');
        const response = await apiRequest('/auth/verify-email', {
          method: 'POST',
          body: JSON.stringify({ token }),
        });
        if (response.ok) {
          setState('verified');
          window.history.replaceState(null, '', '/verify-email');
          return;
        }
        if (response.status === 400) {
          setState('invalid');
          return;
        }
        setMessage(await responseMessage(response));
        setState('error');
      } catch {
        setMessage('Impossible de joindre le serveur. Réessayez plus tard.');
        setState('error');
      }
    }
    void run();
  }, [token]);

  async function resend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResendNotice('');
    try {
      const response = await apiRequest('/auth/resend-verification', {
        method: 'POST',
        body: JSON.stringify({ email: resendEmail }),
      });
      setResendNotice(response.ok
        ? 'Si un compte attend une confirmation, un nouveau lien vient d’être envoyé.'
        : await responseMessage(response));
    } catch {
      setResendNotice('Impossible de joindre le serveur. Réessayez plus tard.');
    }
  }

  if (state === 'checking' || state === 'verifying') {
    return (
      <>
        <p className="eyebrow">Vérification e-mail</p>
        <h1>Confirmation en cours</h1>
        <p className="auth-copy" role="status">
          <Spinner size="sm" label="Vérification du lien" /> {state === 'checking' ? 'Vérification du lien…' : 'Activation de votre compte…'}
        </p>
      </>
    );
  }

  if (state === 'verified') {
    return (
      <>
        <p className="eyebrow">Vérification e-mail</p>
        <h1>Adresse confirmée</h1>
        <p className="auth-copy" role="status">Votre compte est actif. Vous pouvez maintenant vous connecter.</p>
        <p><Badge tone="success">Adresse vérifiée</Badge></p>
        <Link className="auth-button auth-button-link" href="/login">Aller à la connexion</Link>
      </>
    );
  }

  if (state === 'invalid') {
    return (
      <>
        <p className="eyebrow">Vérification e-mail</p>
        <h1>Lien invalide ou expiré</h1>
        <p className="auth-copy" role="alert">
          Ce lien de confirmation a déjà été utilisé, a expiré, ou n’est pas valide. Aucune action
          n’est possible depuis cette page.
        </p>
        <form className="auth-form" onSubmit={resend}>
          <Field label="Recevoir un nouveau lien" htmlFor="verify-resend-email" hint="Saisissez l’adresse du compte à confirmer.">
            <Input
              id="verify-resend-email"
              type="email"
              autoComplete="email"
              required
              value={resendEmail}
              onChange={(event) => setResendEmail(event.target.value)}
            />
          </Field>
          <Button type="submit" fullWidth variant="secondary">Envoyer un nouveau lien</Button>
        </form>
        {resendNotice && <p className="form-message" role="status">{resendNotice}</p>}
        <p className="auth-switch"><Link href="/login">Retour à la connexion</Link></p>
      </>
    );
  }

  return (
    <>
      <p className="eyebrow">Vérification e-mail</p>
      <h1>Vérification impossible</h1>
      <p className="form-message" role="alert">{message}</p>
      <p className="auth-switch"><Link href="/login">Retour à la connexion</Link></p>
    </>
  );
}

export default function VerifyEmailPage() {
  return (
    <AuthShell>
      <Suspense fallback={<p className="auth-copy" role="status"><Spinner size="sm" label="Chargement de la vérification" /> Chargement…</p>}>
        <VerificationForm />
      </Suspense>
    </AuthShell>
  );
}

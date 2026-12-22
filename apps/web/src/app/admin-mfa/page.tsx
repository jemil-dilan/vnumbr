'use client';

import Link from 'next/link';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { defaultPathFor, loginHref, safeReturnPath, type SessionProfile } from '@/lib/session';
import { Button, Field, Input, Spinner } from '@/components/ui';
import { AuthShell } from '@/components/shells/auth-shell';

function ChallengeForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeReturnPath(params.get('next'), '/admin');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // A pending MFA session is short-lived; if it is already gone, restart at login.
    apiRequest('/auth/me').then((response) => {
      if (response.status === 401) setMessage('Votre session de vérification a expiré. Reconnectez-vous.');
    }).catch(() => undefined);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const response = await apiRequest('/auth/admin-mfa/verify', {
        method: 'POST',
        body: JSON.stringify({ code: code.replace(/\s+/g, '') }),
      });
      if (response.status === 401) {
        const body = await response.json().catch(() => null) as { message?: string } | null;
        const expired = body?.message?.includes('Session');
        if (expired) return router.replace(loginHref('/admin', true));
        return setMessage('Code invalide. Vérifiez le code à six chiffres de votre application.');
      }
      if (!response.ok) return setMessage(await responseMessage(response));

      const profile = await apiRequest('/auth/me');
      if (profile.ok) {
        const session = await profile.json() as SessionProfile;
        return router.replace(next === '/admin' ? defaultPathFor(session) : next);
      }
      router.replace(next);
    } catch {
      setMessage('Impossible de joindre le serveur. Réessayez plus tard.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="eyebrow">Sécurité administrateur</p>
      <h1>Code de vérification</h1>
      <p className="auth-copy">
        Votre compte dispose d’un rôle administrateur. Saisissez le code à six chiffres de votre
        application TOTP, ou l’un de vos codes de récupération.
      </p>
      <form className="auth-form" onSubmit={submit}>
        <Field label="Code MFA" htmlFor="admin-mfa-code" hint="6 chiffres, ou un code de récupération.">
          <Input
            id="admin-mfa-code"
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase().slice(0, 32))}
            inputMode="text"
            autoComplete="one-time-code"
            autoFocus
            required
          />
        </Field>
        <Button type="submit" fullWidth loading={busy} disabled={code.trim().length < 6}>
          {busy ? 'Vérification…' : 'Vérifier'}
        </Button>
      </form>
      {message && (
        <p className="form-message" role="alert">
          {message}{' '}
          {message.includes('expiré') ? <Link href={loginHref('/admin', true)}>Se reconnecter</Link> : null}
        </p>
      )}
      <p className="auth-switch"><Link href="/login">Utiliser un autre compte</Link></p>
    </>
  );
}

export default function AdminMfaPage() {
  return (
    <AuthShell>
      <Suspense fallback={<p className="auth-copy" role="status"><Spinner size="sm" label="Chargement de la vérification" /> Chargement…</p>}>
        <ChallengeForm />
      </Suspense>
    </AuthShell>
  );
}

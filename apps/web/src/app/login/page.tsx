'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { defaultPathFor, readLoginContext, type SessionProfile } from '@/lib/session';
import { Button, Field, Input } from '@/components/ui';
import { AuthShell } from '@/components/shells/auth-shell';

export default function LoginPage() {
  const router = useRouter();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [loginContext, setLoginContext] = useState<{ next: string | null; expired: boolean }>({ next: null, expired: false });

  useEffect(() => {
    setLoginContext(readLoginContext(window.location.search));
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    const values = new FormData(event.currentTarget);
    try {
      const response = await apiRequest('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: values.get('email'),
          password: values.get('password'),
        }),
      });
      if (response.ok) {
        const result = await response.json() as { status?: string };
        if (result.status === 'mfa_setup_required') return router.replace('/admin-mfa-setup');
        if (result.status === 'mfa_required') {
          const target = loginContext.next ?? '/admin';
          return router.replace(`/admin-mfa?next=${encodeURIComponent(target)}`);
        }
        const profile = await apiRequest('/auth/me');
        if (profile.ok) {
          const session = await profile.json() as SessionProfile;
          return router.replace(loginContext.next ?? defaultPathFor(session));
        }
        router.replace(loginContext.next ?? '/account');
      } else setMessage(await responseMessage(response));
    } catch {
      setMessage('Impossible de joindre le serveur. Réessayez plus tard.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <p className="eyebrow">Espace client</p>
      <h1>Connexion</h1>
      {loginContext.expired && <p className="session-notice" role="alert">Votre session a expiré. Reconnectez-vous pour continuer.</p>}
      {!loginContext.expired && loginContext.next && <p className="session-notice session-notice-info" role="status">Connectez-vous pour accéder à cette page.</p>}
      <form className="auth-form" onSubmit={submit}>
        <Field label="Adresse e-mail" htmlFor="login-email">
          <Input id="login-email" name="email" type="email" autoComplete="email" required />
        </Field>
        <Field label="Mot de passe" htmlFor="login-password">
          <Input id="login-password" name="password" type="password" autoComplete="current-password" required />
        </Field>
        <Button type="submit" fullWidth loading={busy}>{busy ? 'Connexion…' : 'Se connecter'}</Button>
      </form>
      <p className="auth-copy">Les comptes administrateurs confirment la connexion avec un code de double authentification à l’étape suivante.</p>
      {message && <p className="form-message" role="alert">{message}</p>}
      <p className="auth-switch"><Link href="/forgot-password">Mot de passe oublié ?</Link></p>
      <p className="auth-switch">Pas encore de compte ? <Link href="/register">Créer un compte</Link></p>
    </AuthShell>
  );
}

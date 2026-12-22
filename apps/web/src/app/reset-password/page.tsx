'use client';

import Link from 'next/link';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { apiRequest, responseMessage } from '@/lib/api';
import { Button, Field, Input, Spinner } from '@/components/ui';
import { AuthShell } from '@/components/shells/auth-shell';

type LinkState = 'checking' | 'valid' | 'invalid';

function ResetForm() {
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [link, setLink] = useState<LinkState>('checking');
  const [message, setMessage] = useState('');
  const [completed, setCompleted] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) {
      setLink('invalid');
      return;
    }
    let active = true;
    apiRequest(`/auth/password-reset/status?token=${encodeURIComponent(token)}`)
      .then(async (response) => {
        if (!active) return;
        const body = await response.json().catch(() => null) as { valid?: boolean } | null;
        setLink(response.ok && body?.valid ? 'valid' : 'invalid');
      })
      .catch(() => { if (active) setLink('invalid'); });
    return () => { active = false; };
  }, [token]);

  if (link === 'checking') {
    return (
      <>
        <p className="eyebrow">Sécurité du compte</p>
        <h1>Nouveau mot de passe</h1>
        <p className="auth-copy" role="status"><Spinner size="sm" label="Vérification du lien" /> Vérification du lien…</p>
      </>
    );
  }

  if (link === 'invalid') {
    return (
      <>
        <p className="eyebrow">Sécurité du compte</p>
        <h1>Lien invalide ou expiré</h1>
        <p className="auth-copy" role="alert">
          Ce lien de réinitialisation a déjà été utilisé, a expiré, ou n’est pas valide. Demandez un
          nouveau lien pour modifier votre mot de passe.
        </p>
        <p className="auth-switch"><Link href="/forgot-password">Demander un nouveau lien</Link></p>
        <p className="auth-switch"><Link href="/login">Retour à la connexion</Link></p>
      </>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    const values = new FormData(event.currentTarget);
    const password = String(values.get('password') ?? '');
    const confirmation = String(values.get('confirmation') ?? '');
    if (password !== confirmation) {
      setMessage('Les deux mots de passe ne correspondent pas.');
      setBusy(false);
      return;
    }
    try {
      const response = await apiRequest('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      });
      if (response.ok) {
        setCompleted(true);
        setMessage('Mot de passe modifié. Toutes les sessions précédentes ont été fermées.');
        window.history.replaceState(null, '', '/reset-password');
      } else setMessage(await responseMessage(response));
    } catch {
      setMessage('Impossible de joindre le serveur. Réessayez plus tard.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="eyebrow">Sécurité du compte</p>
      <h1>Nouveau mot de passe</h1>
      <form className="auth-form" onSubmit={submit}>
        <Field label="Nouveau mot de passe" htmlFor="reset-password" hint="12 caractères minimum.">
          <Input id="reset-password" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required disabled={completed} />
        </Field>
        <Field label="Confirmer le mot de passe" htmlFor="reset-confirmation">
          <Input id="reset-confirmation" name="confirmation" type="password" autoComplete="new-password" minLength={12} maxLength={128} required disabled={completed} />
        </Field>
        {!completed && <Button type="submit" fullWidth loading={busy} disabled={token.length < 40}>{busy ? 'Modification…' : 'Enregistrer le mot de passe'}</Button>}
      </form>
      {message && <p className="form-message" role="status">{message}</p>}
      {completed && <p className="auth-switch"><Link href="/login">Se connecter</Link></p>}
    </>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthShell>
      <Suspense fallback={<p className="auth-copy" role="status"><Spinner size="sm" label="Chargement du formulaire" /> Chargement…</p>}>
        <ResetForm />
      </Suspense>
    </AuthShell>
  );
}

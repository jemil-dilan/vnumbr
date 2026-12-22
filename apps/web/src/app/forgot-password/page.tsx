'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { apiRequest, responseMessage } from '@/lib/api';
import { Button, Field, Input } from '@/components/ui';
import { AuthShell } from '@/components/shells/auth-shell';

export default function ForgotPasswordPage() {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    const values = new FormData(event.currentTarget);
    try {
      const response = await apiRequest('/auth/request-password-reset', {
        method: 'POST',
        body: JSON.stringify({ email: values.get('email') }),
      });
      if (response.ok) setMessage('Si un compte admissible correspond à cette adresse, un lien de réinitialisation sera envoyé.');
      else setMessage(await responseMessage(response));
    } catch {
      setMessage('Impossible de joindre le serveur. Réessayez plus tard.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <p className="eyebrow">Récupération de compte</p>
      <h1>Réinitialiser le mot de passe</h1>
      <form className="auth-form" onSubmit={submit}>
        <Field label="Adresse e-mail" htmlFor="forgot-email">
          <Input id="forgot-email" name="email" type="email" autoComplete="email" required />
        </Field>
        <Button type="submit" fullWidth loading={busy}>{busy ? 'Envoi…' : 'Recevoir un lien'}</Button>
      </form>
      {message && <p className="form-message" role="status">{message}</p>}
      <p className="auth-switch"><Link href="/login">Retour à la connexion</Link></p>
    </AuthShell>
  );
}

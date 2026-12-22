'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { apiRequest, responseMessage } from '@/lib/api';
import { Button, Field, Input } from '@/components/ui';
import { AuthShell } from '@/components/shells/auth-shell';

export default function RegisterPage() {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingEmail, setPendingEmail] = useState('');
  const [resending, setResending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    const values = new FormData(event.currentTarget);
    try {
      const response = await apiRequest('/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: values.get('name'),
          email: values.get('email'),
          password: values.get('password'),
        }),
      });
      if (response.ok) {
        const email = String(values.get('email') ?? '');
        setPendingEmail(email);
        setMessage('Compte créé. Ouvrez le lien de vérification reçu par e-mail pour l’activer.');
      }
      else setMessage(await responseMessage(response));
    } catch {
      setMessage('Impossible de joindre le serveur. Réessayez plus tard.');
    } finally {
      setBusy(false);
    }
  }

  async function resendVerification() {
    setResending(true);
    setMessage('');
    try {
      const response = await apiRequest('/auth/resend-verification', {
        method: 'POST',
        body: JSON.stringify({ email: pendingEmail }),
      });
      if (response.ok) setMessage('Si le compte attend une confirmation, un nouveau lien sera envoyé.');
      else setMessage(await responseMessage(response));
    } catch {
      setMessage('Impossible de joindre le serveur. Réessayez plus tard.');
    } finally {
      setResending(false);
    }
  }

  return (
    <AuthShell>
      <p className="eyebrow">Créer un compte</p>
      <h1>Votre espace VNumber</h1>
      <p className="auth-copy">Une confirmation par e-mail est requise avant la première connexion.</p>
      <form className="auth-form" onSubmit={submit}>
        <Field label="Nom complet" htmlFor="register-name">
          <Input id="register-name" name="name" autoComplete="name" minLength={2} maxLength={120} required />
        </Field>
        <Field label="Adresse e-mail" htmlFor="register-email">
          <Input id="register-email" name="email" type="email" autoComplete="email" maxLength={254} required />
        </Field>
        <Field label="Mot de passe" htmlFor="register-password" hint="12 caractères minimum.">
          <Input id="register-password" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />
        </Field>
        <Button type="submit" fullWidth loading={busy}>{busy ? 'Création…' : 'Créer mon compte'}</Button>
      </form>
      {message && <p className="form-message" role="status">{message}</p>}
      {pendingEmail && (
        <Button variant="secondary" type="button" fullWidth loading={resending} onClick={resendVerification}>
          {resending ? 'Envoi…' : 'Renvoyer le lien de vérification'}
        </Button>
      )}
      <p className="auth-switch">Déjà inscrit ? <Link href="/login">Se connecter</Link></p>
    </AuthShell>
  );
}

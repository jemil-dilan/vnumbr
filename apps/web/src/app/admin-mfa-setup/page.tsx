'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useState } from 'react';
import { apiRequest, responseMessage } from '@/lib/api';
import { loginHref } from '@/lib/session';
import { Button, Field, Input } from '@/components/ui';
import { AuthShell } from '@/components/shells/auth-shell';

export default function AdminMfaSetupPage() {
  const router = useRouter();
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function begin() {
    setBusy(true);
    setMessage('');
    try {
      const response = await apiRequest('/auth/admin-mfa/setup', { method: 'POST' });
      if (response.status === 401) return router.replace(loginHref('/admin', true));
      if (!response.ok) return setMessage(await responseMessage(response));
      const result = await response.json() as { secret: string };
      setSecret(result.secret);
    } catch {
      setMessage('Impossible de joindre le serveur. Réessayez plus tard.');
    } finally {
      setBusy(false);
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const response = await apiRequest('/auth/admin-mfa/confirm', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      if (!response.ok) return setMessage(await responseMessage(response));
      const result = await response.json() as { recoveryCodes: string[] };
      setRecoveryCodes(result.recoveryCodes);
      setSecret('');
    } catch {
      setMessage('Impossible de joindre le serveur. Réessayez plus tard.');
    } finally {
      setBusy(false);
    }
  }

  if (recoveryCodes.length > 0) {
    return (
      <AuthShell>
        <p className="eyebrow">MFA activée</p>
        <h1>Codes de récupération</h1>
        <p className="auth-copy">Chaque code est utilisable une seule fois. Enregistrez-les maintenant dans un endroit sûr ; ils ne seront plus affichés.</p>
        <ul className="recovery-code-list">{recoveryCodes.map((item) => <li key={item}>{item}</li>)}</ul>
        <Button fullWidth variant="secondary" onClick={() => window.print()}>Imprimer les codes</Button>
        <Button fullWidth onClick={() => router.replace('/admin')}>J’ai sauvegardé les codes</Button>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <p className="eyebrow">Sécurité administrateur</p>
      <h1>Configurer la double authentification</h1>
      <p className="auth-copy">Ajoutez le secret affiché à une application TOTP, puis confirmez avec le code à six chiffres qu’elle génère.</p>
      {!secret && <Button fullWidth loading={busy} onClick={begin}>{busy ? 'Préparation…' : 'Générer le secret MFA'}</Button>}
      {secret && <>
        <label className="mfa-secret-label">Secret à saisir manuellement<code>{secret}</code></label>
        <form className="auth-form" onSubmit={confirm}>
          <Field label="Code temporaire" htmlFor="mfa-code" hint="Le code à six chiffres généré par votre application.">
            <Input id="mfa-code" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required />
          </Field>
          <Button type="submit" fullWidth loading={busy} disabled={code.length !== 6}>{busy ? 'Vérification…' : 'Activer la MFA'}</Button>
        </form>
      </>}
      {message && <p className="form-message" role="alert">{message}</p>}
    </AuthShell>
  );
}

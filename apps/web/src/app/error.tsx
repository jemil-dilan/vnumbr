'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui';
import { AuthShell } from '@/components/shells/auth-shell';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // Keep the message out of the UI; operational details belong in server logs.
    console.error('Render error', error.digest ?? 'unknown');
  }, [error]);

  return (
    <AuthShell>
      <p className="eyebrow">Erreur inattendue</p>
      <h1>Quelque chose s’est mal passé</h1>
      <p className="auth-copy" role="alert">La page n’a pas pu être affichée. Vous pouvez réessayer ; si le problème persiste, contactez l’assistance.</p>
      <Button fullWidth onClick={reset}>Réessayer</Button>
      <p className="auth-switch"><a href="/account">Retour à mon espace</a></p>
    </AuthShell>
  );
}

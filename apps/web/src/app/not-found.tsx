import Link from 'next/link';
import { AuthShell } from '@/components/shells/auth-shell';

export default function NotFound() {
  return (
    <AuthShell>
      <p className="eyebrow">Erreur 404</p>
      <h1>Page introuvable</h1>
      <p className="auth-copy">L’adresse demandée n’existe pas ou a été déplacée.</p>
      <Link className="ui-button ui-button-primary ui-button-full" href="/">Revenir à l’accueil</Link>
      <p className="auth-switch"><Link href="/account">Aller à mon espace</Link></p>
    </AuthShell>
  );
}

'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiRequest } from '@/lib/api';
import { defaultPathFor, isAdminProfile } from '@/lib/session';
import { useSession } from '@/lib/use-session';
import { PinnedBalance } from '@/components/balance/pinned-balance';

export function PublicShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const session = useSession();
  const [signingOut, setSigningOut] = useState(false);
  const authenticated = session.status === 'authenticated';
  const admin = authenticated && isAdminProfile(session.profile);
  const spaceHref = authenticated ? defaultPathFor(session.profile) : '/login';
  const spaceLabel = admin ? 'Administration' : 'Mon espace';

  async function signOut() {
    setSigningOut(true);
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } finally {
      setSigningOut(false);
      router.replace('/');
      router.refresh();
    }
  }

  return (
    <>
      <a className="skip-link" href="#main-content">Aller au contenu</a>
      <header className="site-header">
        <Link className="wordmark" href="/" aria-label="VNumber, accueil">
          <span className="wordmark-icon" aria-hidden="true">V</span><span>VNUMBER</span>
        </Link>
        <nav className="site-nav" aria-label="Navigation principale">
          <Link href="/numbers">Numéros instantanés</Link>
          <Link href="/rent">Numéros locatifs</Link>
          <a href="#avantages">À propos</a>
          <a href="#parcours">Comment ça marche</a>
          {authenticated ? <Link href={spaceHref}>{spaceLabel}</Link> : <Link href="/register">Créer un compte</Link>}
        </nav>
        <details className="mobile-menu">
          <summary aria-label="Ouvrir la navigation"><span /><span /><span /></summary>
          <nav aria-label="Navigation mobile">
            <Link href="/numbers">Numéros instantanés</Link>
            <Link href="/rent">Numéros locatifs</Link>
            <a href="#avantages">À propos</a>
            <a href="#parcours">Comment ça marche</a>
            {authenticated ? (
              <>
                <Link href={spaceHref}>{spaceLabel}</Link>
                <button type="button" onClick={signOut} disabled={signingOut}>{signingOut ? 'Déconnexion…' : 'Se déconnecter'}</button>
              </>
            ) : <Link href="/register">Créer un compte</Link>}
          </nav>
        </details>
        <div className="site-actions">
          {authenticated ? (
            <>
              {!admin && <PinnedBalance enabled />}
              <Link className="site-login" href={spaceHref}>{spaceLabel}</Link>
              <button type="button" className="site-cta site-cta-quiet" onClick={signOut} disabled={signingOut}>
                {signingOut ? 'Déconnexion…' : 'Se déconnecter'}
              </button>
            </>
          ) : (
            <>
              <Link className="site-login" href="/login">Connexion</Link>
              <Link className="site-cta" href="/register">Créer un compte <span aria-hidden="true">↗</span></Link>
            </>
          )}
        </div>
      </header>
      <div id="main-content">{children}</div>
      <footer className="site-footer">
        <Link className="wordmark" href="/"><span className="wordmark-icon" aria-hidden="true">V</span><span>VNUMBER</span></Link>
        <span>© {new Date().getFullYear()} VNumber</span>
        <nav aria-label="Liens utiles"><Link href="/register">Créer un compte</Link><Link href="/login">Connexion</Link><Link href="/legal">Mentions légales & CGV</Link></nav>
        <span className="footer-note">Service en préparation · Disponibilités sous réserve de validation</span>
      </footer>
    </>
  );
}

import type { ReactNode } from 'react';
import Link from 'next/link';

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className="auth-shell">
      <a className="skip-link" href="#main-content">Aller au contenu</a>
      <section className="auth-card" id="main-content">
        <Link className="wordmark" href="/" aria-label="VNumber, accueil">
          <span className="wordmark-icon" aria-hidden="true">V</span><span>VNUMBER</span>
        </Link>
        {children}
      </section>
    </main>
  );
}

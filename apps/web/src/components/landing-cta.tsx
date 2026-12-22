'use client';

import Link from 'next/link';
import { defaultPathFor, type SessionProfile } from '@/lib/session';
import { useSession } from '@/lib/use-session';

/**
 * Landing call-to-action. A signed-in visitor sees a link to their space
 * instead of the sign-up button; while the session is loading the sign-up
 * link stays so the hero never renders empty.
 */
export function LandingCta({ className, label = 'Créer mon compte', arrow = true }: {
  className: string;
  label?: string;
  arrow?: boolean;
}) {
  const session = useSession();
  if (session.status === 'authenticated') {
    const target = defaultPathFor(session.profile as SessionProfile);
    return (
      <Link className={className} href={target}>
        {target === '/admin' ? 'Aller à l’administration' : 'Aller à mon espace'} {arrow ? <span aria-hidden="true">↗</span> : null}
      </Link>
    );
  }
  return (
    <Link className={className} href="/register">
      {label} {arrow ? <span aria-hidden="true">↗</span> : null}
    </Link>
  );
}

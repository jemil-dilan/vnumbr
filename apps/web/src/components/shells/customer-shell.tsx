'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { PinnedBalance } from '@/components/balance/pinned-balance';
import { AccountNavigation, type AccountSection } from '@/components/account-navigation';
import { NotificationBell } from '@/components/notifications/notification-bell';

export function CustomerShell({ active, children, className }: {
  active: AccountSection;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ? `account-shell ${className}` : 'account-shell'}>
      <a className="skip-link" href="#main-content">Aller au contenu</a>
      <header className="account-header">
        <Link className="wordmark" href="/" aria-label="VNumber, accueil"><span className="wordmark-icon" aria-hidden="true">V</span><span>VNUMBER</span></Link>
        <div className="account-header-actions">
          <PinnedBalance />
          <AccountNavigation active={active} />
          <NotificationBell />
        </div>
      </header>
      <div id="main-content">{children}</div>
    </div>
  );
}

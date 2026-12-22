'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { formatMoney } from '@/lib/money';

interface PinnedSummary {
  displayCurrency: string;
  wallets: Array<{ currency: string; available: string; reserved: string }>;
}

/**
 * Balance pinned in the chrome so a logged-in customer always sees what is
 * available before starting a purchase. Hidden on Settings by product choice.
 * Only fetch when the caller knows there is a customer session (`enabled`),
 * so public pages do not fire an extra anonymous request.
 */
export function PinnedBalance({ enabled = true }: { enabled?: boolean }) {
  const pathname = usePathname();
  const [summary, setSummary] = useState<PinnedSummary | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    apiRequest('/account/summary')
      .then(async (response) => {
        if (!active || !response.ok) return;
        const body = await response.json() as PinnedSummary;
        if (active) setSummary(body);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [enabled]);

  if (!enabled || !summary || pathname.startsWith('/settings')) return null;
  const wallet = summary.wallets.find((item) => item.currency === summary.displayCurrency) ?? summary.wallets[0];
  if (!wallet) return null;

  return (
    <Link className="account-pinned-balance" href={`/account/wallet?currency=${encodeURIComponent(wallet.currency)}`}>
      <span>Solde {wallet.currency}</span>
      <strong>{formatMoney(wallet.available, wallet.currency)}</strong>
    </Link>
  );
}

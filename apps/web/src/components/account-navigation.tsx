import Link from 'next/link';

export type AccountSection = 'account' | 'orders' | 'numbers' | 'wallet' | 'support' | 'settings';

const items: Array<{ id: AccountSection; label: string; href: string; icon: string }> = [
  { id: 'account', label: 'Accueil', href: '/account', icon: 'home' },
  { id: 'orders', label: 'Commandes', href: '/account/orders', icon: 'orders' },
  { id: 'numbers', label: 'Numéros', href: '/account/numbers', icon: 'numbers' },
  { id: 'support', label: 'Assistance', href: '/account/support', icon: 'support' },
  { id: 'settings', label: 'Réglages', href: '/settings', icon: 'settings' },
];

function NavigationIcon({ name }: { name: string }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (name === 'home') return <svg viewBox="0 0 24 24" aria-hidden="true" {...common}><path d="m3 10 9-7 9 7"/><path d="M5 9v11h14V9M9 20v-6h6v6"/></svg>;
  if (name === 'orders') return <svg viewBox="0 0 24 24" aria-hidden="true" {...common}><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h6M9 16h4"/></svg>;
  if (name === 'numbers') return <svg viewBox="0 0 24 24" aria-hidden="true" {...common}><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M10 5h4M10 19h4"/></svg>;
  if (name === 'support') return <svg viewBox="0 0 24 24" aria-hidden="true" {...common}><path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z"/><path d="M9 11h6M9 14h4"/></svg>;
  return <svg viewBox="0 0 24 24" aria-hidden="true" {...common}><circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.2.9-1.2 2.1-1.4-.5a8 8 0 0 1-1.6.9l-.3 1.5h-2.4l-.3-1.5a8 8 0 0 1-1.6-.9l-1.4.5-1.2-2.1 1.2-.9a7 7 0 0 1 0-1.9l-1.2-.9 1.2-2.1 1.4.5a8 8 0 0 1 1.6-.9l.3-1.5h2.4l.3 1.5a8 8 0 0 1 1.6.9l1.4-.5 1.2 2.1-1.2.9a7 7 0 0 1 0 1.8Z" transform="translate(-1 -1)"/></svg>;
}

export function AccountNavigation({ active }: { active: AccountSection }) {
  return (
    <nav className="account-nav" aria-label="Navigation de votre espace">
      {items.map((item) => (
        <Link key={item.id} className="account-nav-link" href={item.href} aria-current={active === item.id ? 'page' : undefined}>
          <span className="account-nav-icon"><NavigationIcon name={item.icon} /></span>
          <span>{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}

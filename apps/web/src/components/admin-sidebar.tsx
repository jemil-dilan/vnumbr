import Link from 'next/link';

export type AdminSection = 'overview' | 'markets' | 'customers' | 'payments' | 'webhooks' | 'documents' | 'support' | 'catalog' | 'integrations' | 'guardrails' | 'readiness' | 'jobs';

const items: Array<{ id: AdminSection; label: string; href: string }> = [
  { id: 'overview', label: 'Vue générale', href: '/admin#overview' },
  { id: 'markets', label: 'Marchés', href: '/admin#markets' },
  { id: 'customers', label: 'Clients', href: '/admin#customers' },
  { id: 'payments', label: 'Paiements', href: '/admin/payments' },
  { id: 'webhooks', label: 'Webhooks', href: '/admin/webhooks' },
  { id: 'documents', label: 'Vérifications KYC', href: '/admin/documents' },
  { id: 'support', label: 'Assistance client', href: '/admin/support' },
  { id: 'catalog', label: 'Catalogue & tarifs', href: '/admin/catalog' },
  { id: 'guardrails', label: 'Anti-abus', href: '/admin/guardrails' },
  { id: 'integrations', label: 'Intégrations', href: '/admin/integrations' },
  { id: 'readiness', label: 'État des services', href: '/admin#readiness' },
];

export function AdminSidebar({ profile, active }: {
  profile: { user: { name: string }; globalRoles: string[] } | null;
  active: AdminSection;
}) {
  return (
    <aside className="admin-sidebar">
      <Link className="wordmark" href="/"><span className="wordmark-icon" aria-hidden="true">V</span><span>VNUMBER</span></Link>
      <p className="admin-nav-label">ADMINISTRATION</p>
      {items.map((item) => (
        <Link
          key={item.id}
          className={`admin-nav-item${active === item.id ? ' active' : ''}`}
          href={item.href}
          aria-current={active === item.id ? 'page' : undefined}
        >
          {item.label}
        </Link>
      ))}
      <div className="admin-sidebar-bottom">
        <span>{profile?.user.name}<small>{profile?.globalRoles.join(' · ')}</small></span>
        <Link className="admin-settings-link" href="/settings">Réglages <span aria-hidden="true">↗</span></Link>
      </div>
    </aside>
  );
}

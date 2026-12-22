import type { ReactNode } from 'react';
import { AdminSidebar, type AdminSection } from '@/components/admin-sidebar';

export function AdminShell({ profile, active, eyebrow, title, actions, children }: {
  profile: { user: { name: string }; globalRoles: string[] } | null;
  active: AdminSection;
  eyebrow: string;
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="admin-shell">
      <a className="skip-link" href="#main-content">Aller au contenu</a>
      <AdminSidebar profile={profile} active={active} />
      <section className="admin-main" id="main-content">
        <header className="admin-topbar">
          <div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1></div>
          {actions}
        </header>
        {children}
      </section>
    </main>
  );
}

const fs=require('fs');
const p='apps/web/src/components/admin-sidebar.tsx';
let s=fs.readFileSync(p,'utf8');
s=s.replace(
`export type AdminSection = 'overview' | 'markets' | 'customers' | 'payments' | 'webhooks' | 'catalog' | 'integrations' | 'readiness';`,
`export type AdminSection = 'overview' | 'markets' | 'customers' | 'payments' | 'webhooks' | 'catalog' | 'integrations' | 'readiness' | 'jobs';`
);
s=s.replace(
`  { id: 'readiness', label: '�tat des services', href: '/admin#readiness' },`,
`  { id: 'readiness', label: '�tat des services', href: '/admin#readiness' },
  { id: 'jobs', label: 'Jobs', href: '/admin/jobs' },`
);
fs.writeFileSync(p,s); console.log('ok');

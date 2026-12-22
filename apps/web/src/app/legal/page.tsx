import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicShell } from '@/components/shells/public-shell';
import { LEGAL_DOCS } from './content';

export const metadata: Metadata = { title: 'Informations légales — VNumber' };

export default function LegalIndexPage() {
  return (
    <PublicShell>
      <main className="legal-page">
        <h1>Informations légales</h1>
        <p className="legal-updated">Documents en vigueur — à valider par un conseil juridique avant l&apos;ouverture des ventes.</p>
        <ul className="legal-index">
          {LEGAL_DOCS.map((doc) => (
            <li key={doc.slug}>
              <Link href={`/legal/${doc.slug}`}>{doc.title}</Link>
              <p>{doc.intro}</p>
            </li>
          ))}
        </ul>
      </main>
    </PublicShell>
  );
}

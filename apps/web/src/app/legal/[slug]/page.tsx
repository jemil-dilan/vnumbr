import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PublicShell } from '@/components/shells/public-shell';
import { LEGAL_DOCS, findLegalDoc } from '../content';

export function generateStaticParams() {
  return LEGAL_DOCS.map((doc) => ({ slug: doc.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const doc = findLegalDoc(slug);
  return { title: doc ? `${doc.title} — VNumber` : 'VNumber' };
}

export default async function LegalDocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const doc = findLegalDoc(slug);
  if (!doc) notFound();

  return (
    <PublicShell>
      <main className="legal-page">
        <p className="legal-breadcrumb"><Link href="/legal">Informations légales</Link> / {doc.title}</p>
        <h1>{doc.title}</h1>
        <p className="legal-updated">{doc.intro}</p>
        {doc.sections.map((section) => (
          <section key={section.heading}>
            <h2>{section.heading}</h2>
            {section.body.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
          </section>
        ))}
      </main>
    </PublicShell>
  );
}

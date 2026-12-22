import { Spinner } from '@/components/ui';

export default function Loading() {
  return (
    <main className="route-state" aria-busy="true">
      <Spinner size="lg" label="Chargement de la page" />
      <p role="status">Chargement…</p>
    </main>
  );
}

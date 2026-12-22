import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function Spinner({ size = 'md', label = 'Chargement', className }: {
  size?: 'sm' | 'md' | 'lg';
  label?: string;
  className?: string;
}): ReactNode {
  return (
    <span className={cn('ui-spinner', `ui-spinner-${size}`, className)} role="status" aria-live="polite">
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

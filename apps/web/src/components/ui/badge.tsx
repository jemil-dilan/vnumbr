import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'brand';

export function Badge({ tone = 'neutral', children, className }: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  return <span className={cn('ui-badge', `ui-badge-${tone}`, className)}>{children}</span>;
}

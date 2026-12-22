import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function EmptyState({ title, description, action, className }: {
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('ui-empty', className)}>
      <span className="ui-empty-mark" aria-hidden="true">◎</span>
      <h3>{title}</h3>
      {description ? <p>{description}</p> : null}
      {action}
    </div>
  );
}

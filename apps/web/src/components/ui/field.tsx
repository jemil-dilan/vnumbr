import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function Field({ label, htmlFor, hint, error, children, className }: {
  label: string;
  htmlFor?: string;
  hint?: string;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('ui-field', className)}>
      <label className="ui-field-label" htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <p className="ui-field-error" role="alert">{error}</p> : hint ? <p className="ui-field-hint">{hint}</p> : null}
    </div>
  );
}

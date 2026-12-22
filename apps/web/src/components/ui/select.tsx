import type { SelectHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
}

export function Select({ className, invalid = false, children, ...rest }: SelectProps) {
  return (
    <select {...rest} className={cn('ui-select', invalid && 'ui-input-invalid', className)} aria-invalid={invalid || undefined}>
      {children}
    </select>
  );
}

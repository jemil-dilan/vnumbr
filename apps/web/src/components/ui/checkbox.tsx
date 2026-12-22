import type { InputHTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: ReactNode;
}

export function Checkbox({ className, label, ...rest }: CheckboxProps) {
  return (
    <label className={cn('ui-checkbox', className)}>
      <input {...rest} type="checkbox" />
      {label ? <span>{label}</span> : null}
    </label>
  );
}

import type { InputHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export function Input({ className, invalid = false, ...rest }: InputProps) {
  return <input {...rest} className={cn('ui-input', invalid && 'ui-input-invalid', className)} aria-invalid={invalid || undefined} />;
}

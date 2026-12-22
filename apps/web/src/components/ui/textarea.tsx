import type { TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export function Textarea({ className, invalid = false, ...rest }: TextareaProps) {
  return <textarea {...rest} className={cn('ui-textarea', invalid && 'ui-input-invalid', className)} aria-invalid={invalid || undefined} />;
}

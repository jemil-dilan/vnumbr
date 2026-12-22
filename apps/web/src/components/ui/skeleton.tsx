import { cn } from '@/lib/cn';

export function Skeleton({ className, width, height }: { className?: string; width?: string; height?: string }) {
  return <span className={cn('ui-skeleton', className)} style={{ width, height }} aria-hidden="true" />;
}

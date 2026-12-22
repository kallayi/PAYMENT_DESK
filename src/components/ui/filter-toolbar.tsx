import * as React from 'react';
import { cn } from '@/lib/utils';

/** Surface that holds a page's search and filters. */
export function FilterToolbar({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div role="search" className={cn('pd-toolbar', className)} {...props} />;
}

/** One wrapping row of controls, with an optional leading label. */
export function FilterRow({
  label,
  className,
  children,
}: {
  label?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2 min-w-0', className)}>
      {label && <span className="pd-label">{label}</span>}
      {children}
    </div>
  );
}

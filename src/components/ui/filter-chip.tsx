import * as React from 'react';
import { AlertTriangle, Check, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';

export type FilterTone = 'neutral' | 'success' | 'warning' | 'danger';

const ACTIVE_ICON = { success: Check, warning: Clock, danger: AlertTriangle } as const;

interface FilterChipProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  active: boolean;
  tone?: FilterTone;
  count?: number;
}

/** Toggle pill. Semantic tones show a dot when off and an icon when on. */
export function FilterChip({
  active,
  tone = 'neutral',
  count,
  className,
  children,
  ...props
}: FilterChipProps) {
  const Icon = active && tone !== 'neutral' ? ACTIVE_ICON[tone] : null;
  return (
    <button
      type="button"
      aria-pressed={active}
      data-tone={tone}
      className={cn('pd-chip', className)}
      {...props}
    >
      {tone !== 'neutral' && !active && <span aria-hidden="true" className="pd-dot" />}
      {Icon && <Icon aria-hidden="true" className="w-3.5 h-3.5 shrink-0" />}
      <span>{children}</span>
      {count !== undefined && <span className="tabular-nums opacity-75">{count}</span>}
    </button>
  );
}

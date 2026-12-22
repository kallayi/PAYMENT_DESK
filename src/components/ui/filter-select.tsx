import * as React from 'react';
import { Landmark } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

export interface FilterSelectOption {
  value: string;
  label: string;
}

/** Dropdown filter. `ALL` is the neutral value; any other value gets a tint and a brand dot. */
export function FilterSelect({
  value,
  onChange,
  options,
  ariaLabel,
  className,
  icon: Icon = Landmark,
}: {
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<FilterSelectOption>;
  ariaLabel: string;
  className?: string;
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={ariaLabel}
        data-active={value !== 'ALL'}
        className={cn(
          'pd-control w-full sm:w-auto sm:min-w-[148px] h-9 min-h-0 justify-between gap-2 px-3 py-0 text-left text-xs border-[color:var(--pd-chip-border)] bg-[color:var(--pd-chip-bg)] text-[color:var(--pd-chip-text)] data-[active=true]:bg-[color:var(--pd-tint)] focus:ring-0 focus:border-[color:var(--pd-focus-border)]',
          className
        )}
      >
        {/* A div, so SelectTrigger's span line-clamp does not apply */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Icon aria-hidden="true" className="w-3.5 h-3.5 shrink-0 text-[color:var(--pd-icon)]" />
          <div className="truncate">
            <SelectValue />
          </div>
          {value !== 'ALL' && <span aria-hidden="true" className="pd-brand-dot" />}
        </div>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            className="min-h-[2.5rem] dark:focus:bg-[#222229] dark:focus:text-white"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

import { X } from 'lucide-react';

export interface AppliedFilter {
  key: string;
  label: string;
  onRemove: () => void;
}

/** "Showing N of M", one removable chip per applied filter, and a single Clear all. */
export function ActiveFilters({
  shown,
  total,
  filters,
  onClearAll,
}: {
  shown: number;
  total: number;
  filters: AppliedFilter[];
  onClearAll: () => void;
}) {
  if (filters.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 pt-0.5">
      <span role="status" className="pd-label tabular-nums">
        Showing {shown} of {total}
      </span>
      {filters.map((filter) => (
        <button
          key={filter.key}
          type="button"
          onClick={filter.onRemove}
          aria-label={`Remove filter ${filter.label}`}
          className="pd-applied"
        >
          <span>{filter.label}</span>
          <X aria-hidden="true" className="w-3 h-3 opacity-60" />
        </button>
      ))}
      <button
        type="button"
        onClick={onClearAll}
        className="pd-label h-6 px-1 underline-offset-2 hover:underline cursor-pointer"
      >
        Clear all
      </button>
    </div>
  );
}

import { SegmentedControl } from '@/components/ui/segmented-control';
import { matchesPaymentModeFilter, type PaymentModeFilter } from '@/lib/format';

const MODE_OPTIONS: ReadonlyArray<{ value: PaymentModeFilter; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'NEFT_RTGS', label: 'NEFT / RTGS' },
  { value: 'IMPS', label: 'IMPS' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'DIRECT_BILL', label: 'Direct Bill' },
];

export function paymentModeLabel(mode: PaymentModeFilter): string {
  return MODE_OPTIONS.find((o) => o.value === mode)?.label ?? mode;
}

/** Mode switcher. Pass `items` to show a count on each segment. */
export function PaymentModeFilterControl({
  value,
  onChange,
  items,
}: {
  value: PaymentModeFilter;
  onChange: (value: PaymentModeFilter) => void;
  items?: ReadonlyArray<{ payment_mode?: string | null; is_direct_bill?: boolean | null }>;
}) {
  return (
    <SegmentedControl
      ariaLabel="Filter by payment mode"
      value={value}
      onChange={onChange}
      options={MODE_OPTIONS.map((option) => ({
        ...option,
        count: items?.filter((item) => matchesPaymentModeFilter(item, option.value)).length,
      }))}
    />
  );
}

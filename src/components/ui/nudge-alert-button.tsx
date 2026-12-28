'use client';

import * as React from 'react';
import { BellRing, Clock, Loader2 } from 'lucide-react';
import { NUDGE_COOLDOWN_SECONDS, formatCountdown, type NudgeStage } from '@/lib/nudge';
import { formatINR } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface NudgeAlertButtonProps {
  stage: NudgeStage;
  pendingCount: number;
  pendingTotal?: number;
  label: string;
  cooldownUntil: string | null;
  /** Set only when a teammate sent the running alert. */
  lastSentBy?: string;
  onTrigger: () => void;
  isSending: boolean;
  /** True while cooldowns are still loading, or another alert is in flight. */
  isChecking?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

function secondsUntil(iso: string | null): number {
  if (!iso) return 0;
  const seconds = Math.ceil((Date.parse(iso) - Date.now()) / 1000);
  return Math.min(NUDGE_COOLDOWN_SECONDS, Math.max(0, seconds));
}

function useSecondsUntil(iso: string | null): number {
  const [, setTick] = React.useState(0);
  const remaining = secondsUntil(iso);

  React.useEffect(() => {
    if (!iso) return;
    let shown = secondsUntil(iso);
    // Polls faster than once a second so the button unlocks on the second it reaches zero.
    const timer = setInterval(() => {
      const next = secondsUntil(iso);
      if (next !== shown) {
        shown = next;
        setTick((tick) => tick + 1);
      }
      if (next === 0) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [iso]);

  return remaining;
}

export function NudgeAlertButton({
  stage,
  pendingCount,
  pendingTotal,
  label,
  cooldownUntil,
  lastSentBy,
  onTrigger,
  isSending,
  isChecking = false,
  size = 'md',
  className,
}: NudgeAlertButtonProps) {
  const remaining = useSecondsUntil(cooldownUntil);

  if (pendingCount <= 0) return null;

  const isCooling = remaining > 0;
  const countdown = formatCountdown(remaining);
  const waiting = `${pendingCount} waiting${
    pendingTotal === undefined ? '' : ` · ${formatINR(pendingTotal)}`
  }`;

  return (
    <button
      type="button"
      data-stage={stage}
      onClick={onTrigger}
      disabled={isCooling || isSending || isChecking}
      title={
        isCooling
          ? `Alert already sent${lastSentBy ? ` by ${lastSentBy}` : ''}. You can send again in ${countdown}.`
          : waiting
      }
      className={cn(
        'relative inline-flex max-w-full items-center justify-center gap-1.5 overflow-hidden rounded-lg border text-xs font-semibold transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60',
        size === 'sm' ? 'min-h-[40px] px-2.5 py-1 sm:min-h-[32px]' : 'min-h-[44px] px-3 py-1.5 sm:min-h-[36px]',
        isCooling
          ? 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-600'
          : 'cursor-pointer border-amber-300 bg-white text-amber-900 shadow-xs hover:bg-amber-50 disabled:cursor-wait disabled:opacity-60 dark:hover:!bg-amber-500/10',
        className
      )}
    >
      {isCooling ? (
        <>
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{lastSentBy ? `Sent by ${lastSentBy}` : 'Sent'}</span>
          <span className="shrink-0 tabular-nums">
            · {lastSentBy ? 'Wait ' : ''}
            {countdown}
          </span>
          <span
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-amber-500/70 transition-transform duration-1000 ease-linear motion-reduce:transition-none"
            style={{ transform: `scaleX(${remaining / NUDGE_COOLDOWN_SECONDS})` }}
          />
        </>
      ) : (
        <>
          {isSending ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
          ) : (
            <BellRing className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
          )}
          <span className="truncate">{isSending ? 'Sending…' : label}</span>
          <span className="shrink-0 rounded-full bg-amber-100 px-1.5 text-[11px] tabular-nums text-amber-800">
            {pendingCount}
          </span>
        </>
      )}
    </button>
  );
}

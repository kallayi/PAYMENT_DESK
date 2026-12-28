'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { getNudgeCooldowns, sendManualAlert } from '@/actions/notifications';
import {
  NUDGE_STAGE_CONFIG,
  formatCountdown,
  type NudgeCooldown,
  type NudgeCooldownMap,
  type NudgeStage,
} from '@/lib/nudge';

const POLL_MS = 15_000;

/** Restates a server cooldown on this device's clock, keeping the running value if it barely moved. */
function toLocal(next: NudgeCooldown, current?: NudgeCooldown): NudgeCooldown {
  const untilMs = Date.now() + next.remainingSeconds * 1000;
  if (current && untilMs <= Date.parse(current.cooldownUntil) + 2000) {
    if (Date.parse(current.cooldownUntil) > Date.now()) return current;
  }
  return { ...next, cooldownUntil: new Date(untilMs).toISOString() };
}

/**
 * Shared cooldown state for the nudge buttons on one screen. It re-reads the server every
 * 15 seconds and on tab focus, so a teammate's alert shows up without a reload.
 */
export function useNudgeAlerts(companyId: string | undefined, hasPending: boolean) {
  const [cooldowns, setCooldowns] = React.useState<NudgeCooldownMap>({});
  const [loadedFor, setLoadedFor] = React.useState<string | null>(null);
  const [sendingStage, setSendingStage] = React.useState<NudgeStage | null>(null);
  const sendingRef = React.useRef(false);
  const companyRef = React.useRef(companyId);

  React.useEffect(() => {
    companyRef.current = companyId;
    setCooldowns({});
  }, [companyId]);

  React.useEffect(() => {
    if (!companyId || !hasPending) return;

    const refresh = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const fetched = await getNudgeCooldowns(companyId);
        if (companyRef.current !== companyId) return;
        setCooldowns((previous) => {
          const next: NudgeCooldownMap = { ...previous };
          for (const [stage, value] of Object.entries(fetched) as [NudgeStage, NudgeCooldown][]) {
            next[stage] = toLocal(value, previous[stage]);
          }
          return next;
        });
      } catch {
        // The server still enforces the cooldown if this read fails.
      } finally {
        setLoadedFor(companyId);
      }
    };

    void refresh();
    const timer = setInterval(refresh, POLL_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [companyId, hasPending]);

  const send = React.useCallback(
    async (
      stage: NudgeStage,
      options?: { paymentIds?: string[]; bankName?: string; customNote?: string | null }
    ): Promise<boolean> => {
      if (!companyId || sendingRef.current) return false;
      sendingRef.current = true;
      setSendingStage(stage);
      const target = NUDGE_STAGE_CONFIG[stage].targetLabel;

      try {
        const res = await sendManualAlert({ companyId, targetStage: stage, ...options });

        if (res.remainingSeconds !== undefined) {
          const cooldown = res as NudgeCooldown;
          setCooldowns((previous) => ({ ...previous, [stage]: toLocal(cooldown) }));
        }

        if (!res.success) {
          toast.error(
            res.remainingSeconds === undefined
              ? res.error
              : `${res.lastSentBy} already alerted ${target}. Try again in ${formatCountdown(res.remainingSeconds)}.`
          );
          return false;
        }

        toast.success(
          `Alert sent to ${target} (${res.itemCount} bill${res.itemCount === 1 ? '' : 's'})`
        );
        return true;
      } catch {
        toast.error('Could not send the alert. Check your connection and try again.');
        return false;
      } finally {
        sendingRef.current = false;
        setSendingStage(null);
      }
    },
    [companyId]
  );

  const buttonProps = (stage: NudgeStage) => {
    const active = cooldowns[stage];
    return {
      stage,
      cooldownUntil: active?.cooldownUntil ?? null,
      lastSentBy: active && !active.isMine ? active.lastSentBy : undefined,
      isSending: sendingStage === stage,
      isChecking:
        !companyId || loadedFor !== companyId || (sendingStage !== null && sendingStage !== stage),
    };
  };

  return { send, buttonProps };
}

'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

interface RealtimeSyncProps {
  companyId?: string;
  userId: string;
}

type RealtimeChannelStatus =
  | 'INITIAL'
  | 'SUBSCRIBED'
  | 'TIMED_OUT'
  | 'CHANNEL_ERROR'
  | 'CLOSED';

const RESUME_HIDDEN_THRESHOLD_MS = 8000;
const RESUME_REFRESH_THROTTLE_MS = 8000;

function isUserBusyInteracting(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('[role="dialog"], dialog[open]')) {
    return true;
  }
  const active = document.activeElement;
  if (active instanceof HTMLElement) {
    const tag = active.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      active.isContentEditable
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Listens for live changes across payment_items, payment_batches, payment_requests,
 * and company_banks scoped to the active company, plus throttled mobile PWA resume
 * refreshes (visibilitychange after >= 8s hidden or bfcache pageshow), automatic
 * reconnect, and degraded-network fallback heartbeats.
 */
export function RealtimeSync({ companyId, userId }: RealtimeSyncProps) {
  const router = useRouter();
  const [, startTransition] = React.useTransition();
  const [reconnectTick, setReconnectTick] = React.useState<number>(0);

  const refreshTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const hiddenAtRef = React.useRef<number | null>(null);
  const lastResumeRefreshRef = React.useRef<number>(0);
  const statusRef = React.useRef<RealtimeChannelStatus>('INITIAL');

  const triggerRefresh = React.useCallback(
    (options?: { skipIfBusy?: boolean }) => {
      if (options?.skipIfBusy && isUserBusyInteracting()) {
        return;
      }

      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }

      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        if (options?.skipIfBusy && isUserBusyInteracting()) {
          return;
        }
        startTransition(() => {
          router.refresh();
        });
      }, 350);
    },
    [router]
  );

  React.useEffect(() => {
    const supabase = createClient();
    const channelName = `payment-desk-live-${companyId || 'all'}-${userId}`;
    const companyFilter = companyId ? `company_id=eq.${companyId}` : undefined;
    let isDisposed = false;

    statusRef.current = 'INITIAL';

    const scheduleReconnect = () => {
      if (isDisposed || reconnectTimerRef.current) return;
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!isDisposed) {
          setReconnectTick((prev) => prev + 1);
        }
      }, 4000);
    };

    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        companyFilter
          ? {
              event: '*',
              schema: 'public',
              table: 'payment_items',
              filter: companyFilter,
            }
          : {
              event: '*',
              schema: 'public',
              table: 'payment_items',
            },
        () => {
          triggerRefresh();
        }
      )
      .on(
        'postgres_changes',
        companyFilter
          ? {
              event: '*',
              schema: 'public',
              table: 'payment_batches',
              filter: companyFilter,
            }
          : {
              event: '*',
              schema: 'public',
              table: 'payment_batches',
            },
        () => {
          triggerRefresh();
        }
      )
      .on(
        'postgres_changes',
        companyFilter
          ? {
              event: '*',
              schema: 'public',
              table: 'payment_requests',
              filter: companyFilter,
            }
          : {
              event: '*',
              schema: 'public',
              table: 'payment_requests',
            },
        () => {
          triggerRefresh();
        }
      )
      .on(
        'postgres_changes',
        companyFilter
          ? {
              event: '*',
              schema: 'public',
              table: 'vendor_account_requests',
              filter: companyFilter,
            }
          : {
              event: '*',
              schema: 'public',
              table: 'vendor_account_requests',
            },
        () => {
          triggerRefresh();
        }
      )
      .on(
        'postgres_changes',
        companyFilter
          ? {
              event: 'UPDATE',
              schema: 'public',
              table: 'company_banks',
              filter: companyFilter,
            }
          : {
              event: 'UPDATE',
              schema: 'public',
              table: 'company_banks',
            },
        () => {
          triggerRefresh();
        }
      )
      .subscribe((status) => {
        if (isDisposed) return;

        if (status === 'SUBSCRIBED') {
          statusRef.current = 'SUBSCRIBED';
          if (reconnectTimerRef.current) {
            clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
        } else if (status === 'TIMED_OUT') {
          statusRef.current = 'TIMED_OUT';
          scheduleReconnect();
        } else if (status === 'CHANNEL_ERROR') {
          statusRef.current = 'CHANNEL_ERROR';
          scheduleReconnect();
        } else if (status === 'CLOSED') {
          statusRef.current = 'CLOSED';
          scheduleReconnect();
        }
      });

    const handleVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        if (hiddenAtRef.current === null) {
          hiddenAtRef.current = Date.now();
        }
        return;
      }

      if (document.visibilityState !== 'visible') return;

      const now = Date.now();
      const hiddenMs =
        hiddenAtRef.current !== null ? now - hiddenAtRef.current : 0;
      hiddenAtRef.current = null;

      const socketDisconnected = statusRef.current !== 'SUBSCRIBED';
      if (socketDisconnected) {
        scheduleReconnect();
      }

      const wasHiddenLongEnough = hiddenMs >= RESUME_HIDDEN_THRESHOLD_MS;
      const throttleElapsed =
        now - lastResumeRefreshRef.current >= RESUME_REFRESH_THROTTLE_MS;

      if ((wasHiddenLongEnough || socketDisconnected) && throttleElapsed) {
        lastResumeRefreshRef.current = now;
        triggerRefresh({ skipIfBusy: true });
      }
    };

    const handlePageHide = () => {
      if (hiddenAtRef.current === null) {
        hiddenAtRef.current = Date.now();
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      hiddenAtRef.current = null;
      const now = Date.now();
      if (now - lastResumeRefreshRef.current >= RESUME_REFRESH_THROTTLE_MS) {
        lastResumeRefreshRef.current = now;
        triggerRefresh({ skipIfBusy: true });
      }
      if (statusRef.current !== 'SUBSCRIBED') {
        scheduleReconnect();
      }
    };

    const handleOnline = () => {
      const now = Date.now();
      if (now - lastResumeRefreshRef.current >= 2500) {
        lastResumeRefreshRef.current = now;
        triggerRefresh({ skipIfBusy: true });
      }
      if (statusRef.current !== 'SUBSCRIBED') {
        setReconnectTick((prev) => prev + 1);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handleOnline);

    // 12s fallback heartbeat when WebSockets are disconnected/blocked
    const degradedHeartbeat = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      if (statusRef.current !== 'SUBSCRIBED') {
        triggerRefresh({ skipIfBusy: true });
        scheduleReconnect();
      }
    }, 12000);

    // 45s light safety sync even when WebSockets are healthy so counts never drift
    const safetySync = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      if (!isUserBusyInteracting()) {
        startTransition(() => {
          router.refresh();
        });
      }
    }, 45000);

    return () => {
      isDisposed = true;
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      clearInterval(degradedHeartbeat);
      clearInterval(safetySync);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handleOnline);
      void supabase.removeChannel(channel);
    };
  }, [companyId, userId, reconnectTick, triggerRefresh, router]);

  return null;
}

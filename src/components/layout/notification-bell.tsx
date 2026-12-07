'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  Bell,
  BellRing,
  CheckCheck,
  Loader2,
  X,
  ChevronRight,
  Clock,
  CalendarClock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import {
  markNotificationRead,
  markAllNotificationsRead,
} from '@/actions/notifications';
import { switchActiveCompany } from '@/actions/company';
import {
  isAlertSoundMuted,
  setAlertSoundMuted,
  playNotificationAlertSound,
  type AlertPriority,
} from '@/lib/alert-sound';
import { formatActionTimestamp } from '@/lib/format';
import { isNotificationAllowedForProfile } from '@/lib/notification-allowlist';
import type { Company, Notification, NotificationEvent, UserRole } from '@/types/database';

interface NotificationBellProps {
  userId: string;
  userRole?: UserRole;
  isAdmin?: boolean;
  initialNotifications: Notification[];
  initialUnreadCount: number;
  allowedCompanies?: Company[];
  activeCompanyId?: string | null;
}

type ActionableNotification = Notification & {
  action_url?: string | null;
  link?: string | null;
  type?: string | null;
  payment_id?: string | null;
};

function appendHighlightParam(url: string, paymentId: string | null | undefined): string {
  if (!paymentId) return url;
  if (url.includes('highlight=')) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}highlight=${encodeURIComponent(paymentId)}`;
}

function resolveNotificationTargetUrl(
  item: ActionableNotification,
  userRole?: UserRole,
  isAdmin?: boolean
): string {
  const paymentId = item.payment_item_id || item.payment_id || null;
  const requestId = item.payment_request_id || null;
  const vendorRequestId = item.vendor_request_id || null;
  const directUrl = (item.action_url || item.link || '').trim();
  if (directUrl) {
    if (directUrl.startsWith('/requests')) {
      return appendHighlightParam(directUrl, requestId || paymentId);
    }
    if (vendorRequestId) {
      return appendHighlightParam(directUrl, vendorRequestId);
    }
    return appendHighlightParam(directUrl, paymentId);
  }

  const eventKey = String(item.event_type || item.type || '').toUpperCase();
  const titleLower = (item.title || '').toLowerCase();

  let baseUrl = '/';
  switch (eventKey as NotificationEvent) {
    case 'SUBMITTED_FOR_VERIFICATION':
      baseUrl = '/verify';
      break;
    case 'VERIFIED_FOR_APPROVAL':
      baseUrl = '/approvals';
      break;
    case 'APPROVED':
      baseUrl = '/payments?tab=APPROVED';
      break;
    case 'HELD':
      baseUrl = '/payments?tab=ON_HOLD';
      break;
    case 'REJECTED':
      baseUrl = '/payments?tab=REJECTED';
      break;
    case 'REMINDER_DUE':
      baseUrl = '/reminders';
      break;
    case 'PAYMENT_REQUEST_CREATED':
    case 'PAYMENT_REQUEST_DECLINED':
      return appendHighlightParam('/requests', requestId || paymentId);
    case 'PAYMENT_REQUEST_SUBMITTED':
      return appendHighlightParam('/tracker', paymentId);
    case 'BATCH_SETTLED':
      baseUrl = userRole === 'AUDITOR' || isAdmin ? '/audit' : '/history';
      break;
    case 'BANK_OTP_READY':
      baseUrl = '/approvals?tab=APPROVED';
      break;
    case 'BANK_OTP_RELEASED':
      baseUrl = '/payments?tab=APPROVED';
      break;
    case 'VENDOR_REQUEST_SUBMITTED':
      return appendHighlightParam('/verify?section=vendors', vendorRequestId || paymentId);
    case 'VENDOR_REQUEST_VERIFIED':
      return appendHighlightParam('/approvals?section=vendors', vendorRequestId || paymentId);
    case 'VENDOR_REQUEST_APPROVED':
    case 'VENDOR_REQUEST_REJECTED':
      return appendHighlightParam('/vendors?tab=approvals', vendorRequestId || paymentId);
    default:
      if (titleLower.includes('payment request')) {
        return appendHighlightParam('/requests', requestId || paymentId);
      } else if (titleLower.includes('verification')) baseUrl = '/verify';
      else if (titleLower.includes('for approval')) baseUrl = '/approvals';
      else if (titleLower.includes('approved') || titleLower.includes('ready to pay'))
        baseUrl = '/payments?tab=APPROVED';
      else if (titleLower.includes('hold')) baseUrl = '/payments?tab=ON_HOLD';
      else if (titleLower.includes('reject') || titleLower.includes('return'))
        baseUrl = '/payments?tab=REJECTED';
      else if (titleLower.includes('paid') || titleLower.includes('settled'))
        baseUrl = '/history';
      else baseUrl = '/';
  }

  return appendHighlightParam(baseUrl, paymentId);
}

function formatRelativeTime(isoString: string): string {
  try {
    const diffMs = Date.now() - new Date(isoString).getTime();
    const diffMin = Math.max(0, Math.floor(diffMs / 60000));
    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDays = Math.floor(diffHr / 24);
    if (diffDays < 7) return `${diffDays}d ago`;
    return new Date(isoString).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
    });
  } catch {
    return '';
  }
}

const PUSH_STATE_EVENT = 'payment-desk-push-changed';
const PUSH_BANNER_DISMISSED_KEY = 'payment-desk-push-banner-dismissed';

const URGENT_NOTIFICATION_EVENTS = new Set<string>([
  'SUBMITTED_FOR_VERIFICATION',
  'VERIFIED_FOR_APPROVAL',
  'REJECTED',
  'BANK_OTP_READY',
  'BANK_OTP_RELEASED',
  'PAYMENT_REQUEST_CREATED',
  'VENDOR_REQUEST_SUBMITTED',
  'VENDOR_REQUEST_VERIFIED',
  'VENDOR_REQUEST_APPROVED',
  'VENDOR_REQUEST_REJECTED',
]);

function getNotificationAlertPriority(
  eventType?: NotificationEvent | string | null
): AlertPriority {
  const normalized = String(eventType || '').toUpperCase();
  return URGENT_NOTIFICATION_EVENTS.has(normalized) ? 'urgent' : 'normal';
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function syncSubscriptionToServer(
  subscription: globalThis.PushSubscription
): Promise<{ ok: true } | { ok: false; error: string }> {
  const subJson = subscription.toJSON();
  if (!subJson.endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) {
    return { ok: false, error: 'Could not retrieve browser push subscription keys.' };
  }

  const res = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      endpoint: subJson.endpoint,
      keys: {
        p256dh: subJson.keys.p256dh,
        auth: subJson.keys.auth,
      },
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Subscription failed' }));
    return { ok: false, error: err.error || 'Failed to register push subscription.' };
  }

  return { ok: true };
}

function isPushServiceAbortError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'AbortError' ||
    /push service error/i.test(err.message) ||
    /registration failed/i.test(err.message)
  );
}

async function subscribeDeviceToPush(): Promise<{ ok: true } | { ok: false; error: string }> {
  const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '').trim();
  if (!vapidPublicKey) {
    return {
      ok: false,
      error: 'Push notifications require NEXT_PUBLIC_VAPID_PUBLIC_KEY to be configured.',
    };
  }

  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;

  const permission = await window.Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, error: 'Browser notification permission was denied.' };
  }

  const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);
  const existing = await reg.pushManager.getSubscription();

  // First try syncing an existing browser subscription to avoid unnecessary churn
  if (existing) {
    const syncExistingRes = await syncSubscriptionToServer(existing);
    if (syncExistingRes.ok) {
      return { ok: true };
    }
    await existing.unsubscribe().catch(() => { });
  }

  let subscription: globalThis.PushSubscription | null = null;
  try {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  } catch (err) {
    if (!isPushServiceAbortError(err)) {
      throw err;
    }

    // Clear any stale subscription, pause 500ms, and retry push registration once
    const stale = await reg.pushManager.getSubscription();
    if (stale) {
      await stale.unsubscribe().catch(() => { });
    }
    await new Promise((resolve) => setTimeout(resolve, 500));

    try {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    } catch (retryErr) {
      if (isPushServiceAbortError(retryErr)) {
        return {
          ok: false,
          error:
            "Push blocked by browser or temporary network. On Brave, enable 'Google services for push messaging' in Settings, or tap Retry.",
        };
      }
      throw retryErr;
    }
  }

  return syncSubscriptionToServer(subscription);
}

function usePushStatus() {
  const [isSecureContext, setIsSecureContext] = React.useState<boolean>(true);
  const [pushSupported, setPushSupported] = React.useState<boolean>(false);
  const [isPushEnabled, setIsPushEnabled] = React.useState<boolean>(false);
  const [permissionState, setPermissionState] = React.useState<NotificationPermission>('default');
  const [hasChecked, setHasChecked] = React.useState<boolean>(false);

  const refreshPushState = React.useCallback(() => {
    if (typeof window === 'undefined') return;

    const secure = window.isSecureContext;
    setIsSecureContext(secure);

    if (
      !secure ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window) ||
      !('Notification' in window)
    ) {
      setPushSupported(false);
      setIsPushEnabled(false);
      setHasChecked(true);
      return;
    }

    setPushSupported(true);
    setPermissionState(window.Notification.permission);

    navigator.serviceWorker
      .getRegistration('/sw.js')
      .then((reg) => (reg ? reg.pushManager.getSubscription() : null))
      .then((sub) => {
        setIsPushEnabled(Boolean(sub) && window.Notification.permission === 'granted');
      })
      .catch(() => {
        setIsPushEnabled(false);
      })
      .finally(() => {
        setHasChecked(true);
      });
  }, []);

  React.useEffect(() => {
    refreshPushState();
    const handleSync = () => refreshPushState();
    window.addEventListener(PUSH_STATE_EVENT, handleSync);
    return () => window.removeEventListener(PUSH_STATE_EVENT, handleSync);
  }, [refreshPushState]);

  return {
    isSecureContext,
    pushSupported,
    isPushEnabled,
    permissionState,
    hasChecked,
    setIsPushEnabled,
  };
}

export function PushOptInBanner() {
  const { isSecureContext, pushSupported, isPushEnabled, permissionState, hasChecked, setIsPushEnabled } =
    usePushStatus();
  const [isDismissed, setIsDismissed] = React.useState<boolean>(true);
  const [isEnabling, setIsEnabling] = React.useState<boolean>(false);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    setIsDismissed(window.sessionStorage.getItem(PUSH_BANNER_DISMISSED_KEY) === '1');
  }, []);

  if (
    !hasChecked ||
    !isSecureContext ||
    !pushSupported ||
    isPushEnabled ||
    permissionState === 'denied' ||
    isDismissed
  ) {
    return null;
  }

  const handleEnable = async () => {
    setIsEnabling(true);
    try {
      const result = await subscribeDeviceToPush();
      if (!result.ok) {
        toast.error(result.error, { duration: 7000 });
        window.dispatchEvent(new Event(PUSH_STATE_EVENT));
        return;
      }
      setIsPushEnabled(true);
      window.dispatchEvent(new Event(PUSH_STATE_EVENT));
      toast.success('Lock-screen alerts enabled on this device!');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to enable push alerts.');
    } finally {
      setIsEnabling(false);
    }
  };

  const handleDismiss = () => {
    setIsDismissed(true);
    try {
      window.sessionStorage.setItem(PUSH_BANNER_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <div className="mb-4 px-3.5 py-2.5 rounded-xl border border-amber-200 bg-amber-50/80 shadow-sm flex items-center justify-between gap-2.5">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-7 h-7 rounded-lg bg-[#7F1D1D]/10 text-[#7F1D1D] flex items-center justify-center shrink-0">
          <BellRing className="w-4 h-4" />
        </span>
        <p className="text-xs font-medium text-slate-800 leading-snug">
          Get instant lock-screen alerts even when Payment Desk is closed.
        </p>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={handleEnable}
          disabled={isEnabling}
          className="min-h-[32px] px-3 py-1 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-60"
        >
          {isEnabling ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <BellRing className="w-3.5 h-3.5" />
          )}
          <span>{isEnabling ? 'Enabling...' : 'Enable Alerts'}</span>
        </button>

        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss lock-screen alerts banner"
          className="min-h-[32px] min-w-[32px] rounded-lg text-slate-400 hover:text-slate-700 hover:bg-amber-100/70 inline-flex items-center justify-center transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

export function NotificationBell({
  userId,
  userRole,
  isAdmin = false,
  initialNotifications,
  initialUnreadCount,
  allowedCompanies = [],
  activeCompanyId = null,
}: NotificationBellProps) {
  const router = useRouter();
  const [, startTransition] = React.useTransition();
  const isRestrictedApprover = Boolean(isAdmin) || userRole === 'APPROVER';
  const sanitizeNotificationsForUser = React.useCallback(
    (list: Notification[]) => {
      if (!isRestrictedApprover) return list;
      return list.filter((n) =>
        isNotificationAllowedForProfile(
          { role: userRole, is_admin: isAdmin },
          n.event_type
        )
      );
    },
    [isRestrictedApprover, userRole, isAdmin]
  );

  const [isOpen, setIsOpen] = React.useState<boolean>(false);
  const [notifications, setNotifications] = React.useState<Notification[]>(() =>
    sanitizeNotificationsForUser(initialNotifications)
  );
  const [unreadCount, setUnreadCount] = React.useState<number>(initialUnreadCount);
  const [isMarkingAll, setIsMarkingAll] = React.useState<boolean>(false);

  const companyById = React.useMemo(
    () => new Map(allowedCompanies.map((c) => [c.id, c])),
    [allowedCompanies]
  );

  // Web Push opt-in status & sound mute preference
  const { isSecureContext, pushSupported, isPushEnabled, setIsPushEnabled } = usePushStatus();
  const [isTogglingPush, setIsTogglingPush] = React.useState<boolean>(false);
  const [isSoundMuted, setIsSoundMuted] = React.useState<boolean>(false);
  const [viewFilter, setViewFilter] = React.useState<'unread' | 'all'>('unread');

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const notificationsRef = React.useRef<Notification[]>(
    sanitizeNotificationsForUser(initialNotifications)
  );
  const unreadCountRef = React.useRef<number>(initialUnreadCount);

  React.useEffect(() => {
    setIsSoundMuted(isAlertSoundMuted());
  }, []);

  React.useEffect(() => {
    setNotifications(sanitizeNotificationsForUser(initialNotifications));
    setUnreadCount(initialUnreadCount);
  }, [initialNotifications, initialUnreadCount, sanitizeNotificationsForUser]);

  React.useEffect(() => {
    notificationsRef.current = notifications;
  }, [notifications]);

  React.useEffect(() => {
    unreadCountRef.current = unreadCount;
  }, [unreadCount]);

  const visibleNotifications = React.useMemo(
    () =>
      viewFilter === 'unread'
        ? notifications.filter((n) => !n.is_read)
        : notifications,
    [notifications, viewFilter]
  );

  // Keep PWA app icon badge synchronized with live unread count
  React.useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (unreadCount > 0) {
      if (typeof nav.setAppBadge === 'function') {
        void nav.setAppBadge(unreadCount).catch(() => { });
      }
    } else if (typeof nav.clearAppBadge === 'function') {
      void nav.clearAppBadge().catch(() => { });
    }
  }, [unreadCount]);

  // Lightweight Supabase Realtime subscription for live unread inserts & auto-resolutions
  React.useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel(`notifications-live-${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_user_id=eq.${userId}`,
        },
        (payload) => {
          const newNotif = payload.new as Notification;
          if (!newNotif?.id) return;
          if (
            !isNotificationAllowedForProfile(
              { role: userRole, is_admin: isAdmin },
              newNotif.event_type
            )
          ) {
            return;
          }
          const alreadyExists = notificationsRef.current.some((n) => n.id === newNotif.id);
          if (!alreadyExists) {
            setNotifications((prev) => [newNotif, ...prev].slice(0, 25));
            if (!newNotif.is_read) {
              setUnreadCount((prev) => prev + 1);
            }
            playNotificationAlertSound(getNotificationAlertPriority(newNotif.event_type));
            toast.info(newNotif.title, { description: newNotif.body });
          }
          startTransition(() => {
            router.refresh();
          });
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_user_id=eq.${userId}`,
        },
        (payload) => {
          const updatedNotif = payload.new as Notification;
          const oldNotif = payload.old as Partial<Notification> | undefined;
          if (!updatedNotif?.id) return;
          if (
            !isNotificationAllowedForProfile(
              { role: userRole, is_admin: isAdmin },
              updatedNotif.event_type
            )
          ) {
            return;
          }

          const prevItem = notificationsRef.current.find((n) => n.id === updatedNotif.id);
          const wasUnreadLocally = prevItem
            ? !prevItem.is_read
            : oldNotif?.is_read !== true;

          let nextUnreadEstimate = unreadCountRef.current;
          if (updatedNotif.is_read && wasUnreadLocally) {
            nextUnreadEstimate = Math.max(0, nextUnreadEstimate - 1);
            setUnreadCount((prev) => Math.max(0, prev - 1));
          } else if (!updatedNotif.is_read && prevItem?.is_read) {
            nextUnreadEstimate = nextUnreadEstimate + 1;
            setUnreadCount((prev) => prev + 1);
          }

          setNotifications((prev) =>
            prev.map((n) => (n.id === updatedNotif.id ? { ...n, ...updatedNotif } : n))
          );

          if (
            updatedNotif.is_read &&
            typeof navigator !== 'undefined' &&
            navigator.serviceWorker?.controller
          ) {
            navigator.serviceWorker.controller.postMessage({
              type: 'CLOSE_RESOLVED_NOTIFICATIONS',
              paymentItemId: updatedNotif.payment_item_id || null,
              paymentRequestId: updatedNotif.payment_request_id || null,
              vendorRequestId: updatedNotif.vendor_request_id || null,
              clearAll: nextUnreadEstimate === 0,
            });
          }
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [userId, router]);

  // Close popover when clicking outside
  React.useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const handleToggleSoundMute = () => {
    const nextMuted = !isSoundMuted;
    setAlertSoundMuted(nextMuted);
    setIsSoundMuted(nextMuted);
    toast.info(nextMuted ? 'Alert sound muted' : 'Alert sound enabled');
  };

  const handleTogglePush = async () => {
    if (!pushSupported) {
      toast.error('Push notifications are not supported on this browser.');
      return;
    }

    setIsTogglingPush(true);
    try {
      if (isPushEnabled) {
        const reg = await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await fetch('/api/push/subscribe', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: sub.endpoint }),
          });
          await sub.unsubscribe();
        }
        setIsPushEnabled(false);
        window.dispatchEvent(new Event(PUSH_STATE_EVENT));
        toast.success('Push alerts disabled for this device.');
        return;
      }

      const result = await subscribeDeviceToPush();
      if (!result.ok) {
        toast.error(result.error, { duration: 7000 });
        window.dispatchEvent(new Event(PUSH_STATE_EVENT));
        return;
      }

      setIsPushEnabled(true);
      window.dispatchEvent(new Event(PUSH_STATE_EVENT));
      toast.success('Push alerts enabled on this device!');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to configure push alerts.');
    } finally {
      setIsTogglingPush(false);
    }
  };

  const handleNotificationClick = async (item: ActionableNotification) => {
    setIsOpen(false);
    const targetUrl = resolveNotificationTargetUrl(item, userRole, isAdmin);

    if (!item.is_read) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, is_read: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
      void markNotificationRead(item.id);
    }

    if (item.company_id && activeCompanyId && item.company_id !== activeCompanyId) {
      try {
        const res = await switchActiveCompany(item.company_id);
        if (res.success) {
          toast.success(`Switched workspace to ${res.data.name}`);
          router.push(targetUrl);
          router.refresh();
          return;
        }
      } catch {
        // Fall back to direct navigation
      }
    }

    router.push(targetUrl);
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0) return;

    const prevNotifs = notifications;
    const prevCount = unreadCount;

    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    setUnreadCount(0);
    setIsMarkingAll(true);

    try {
      const res = await markAllNotificationsRead();
      if (!res.success) {
        setNotifications(prevNotifs);
        setUnreadCount(prevCount);
        toast.error(res.error || 'Failed to mark all as read.');
      }
    } catch {
      setNotifications(prevNotifs);
      setUnreadCount(prevCount);
    } finally {
      setIsMarkingAll(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-label="Open notifications"
        className="relative min-h-[40px] min-w-[40px] px-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 inline-flex items-center justify-center transition-colors cursor-pointer"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#7F1D1D] text-white text-[10px] font-bold tabular-nums flex items-center justify-center shadow-sm">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="fixed inset-x-3 top-16 w-auto sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-96 max-h-[calc(100dvh-5.5rem)] flex flex-col rounded-xl border border-slate-200 bg-white shadow-xl z-50 overflow-hidden animate-in fade-in-50 zoom-in-95">
          {/* Header */}
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-900">Workflow Alerts</span>
              {unreadCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#7F1D1D] text-white tabular-nums">
                  {unreadCount} new
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  disabled={isMarkingAll}
                  className="text-[11px] font-semibold text-brand hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>Mark all read</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleToggleSoundMute}
                title={isSoundMuted ? 'Unmute alert sound' : 'Mute alert sound'}
                aria-label={isSoundMuted ? 'Unmute alert sound' : 'Mute alert sound'}
                aria-pressed={isSoundMuted}
                className={`p-1 rounded transition-colors cursor-pointer ${isSoundMuted
                  ? 'text-[#7F1D1D] bg-[#7F1D1D]/10 hover:bg-[#7F1D1D]/15'
                  : 'text-slate-400 hover:text-slate-700 hover:bg-slate-200/60'
                  }`}
              >
                {isSoundMuted ? (
                  <VolumeX className="w-3.5 h-3.5" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Unread / All View Filter Switcher */}
          <div className="px-4 py-1.5 border-b border-slate-200 bg-white flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewFilter('unread')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold tabular-nums transition-colors cursor-pointer ${viewFilter === 'unread'
                  ? 'bg-[#7F1D1D] text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
                }`}
            >
              Unread ({unreadCount})
            </button>
            <button
              type="button"
              onClick={() => setViewFilter('all')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold tabular-nums transition-colors cursor-pointer ${viewFilter === 'all'
                  ? 'bg-[#7F1D1D] text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
                }`}
            >
              All ({notifications.length})
            </button>
          </div>

          {/* Push Opt-in Strip */}
          {!isSecureContext ? (
            <div className="px-4 py-2 border-b border-slate-100 bg-amber-50/50 text-[11px] text-amber-800">
              Open via HTTPS (Live link) to enable lock-screen alerts.
            </div>
          ) : (
            pushSupported && (
              <div className="px-4 py-2 border-b border-slate-100 bg-white flex items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-500 truncate">
                  {isPushEnabled ? 'Device push alerts active' : 'Get instant mobile/desktop alerts'}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleTogglePush}
                    disabled={isTogglingPush}
                    className={`px-2.5 py-1 rounded-md font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer ${isPushEnabled
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
                      : 'bg-brand text-white hover:bg-brand-hover'
                      }`}
                  >
                    {isTogglingPush ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <BellRing className="w-3 h-3" />
                    )}
                    <span>{isPushEnabled ? 'Push Enabled' : 'Enable Push Alerts'}</span>
                  </button>
                </div>
              </div>
            )
          )}

          {/* Notifications List */}
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
            {visibleNotifications.length === 0 ? (
              <div className="p-8 text-center">
                <Bell className="w-7 h-7 text-slate-300 mx-auto mb-1.5" />
                <p className="text-xs font-semibold text-slate-700">
                  {viewFilter === 'unread'
                    ? 'All caught up — no pending alerts'
                    : 'All caught up'}
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {viewFilter === 'unread'
                    ? 'Resolved tasks clear automatically. Tap All above to view history.'
                    : 'Workflow alerts for submissions, verifications, and approvals appear here.'}
                </p>
              </div>
            ) : (
              visibleNotifications.map((item) => {
                const notifCompany = item.company_id ? companyById.get(item.company_id) : undefined;
                const isVinmoreCompany = notifCompany
                  ? notifCompany.code?.toUpperCase() === 'VINMORE'
                  : /\[VINMORE\]/i.test(item.title || '');

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNotificationClick(item)}
                    className={`w-full text-left px-4 py-3 hover:bg-slate-50 transition-colors flex items-start gap-2.5 cursor-pointer ${!item.is_read ? 'bg-brand-tint/70' : 'bg-white'
                      }`}
                  >
                    <span className="relative mt-0.5 shrink-0">
                      <span
                        style={{ backgroundColor: isVinmoreCompany ? '#0F766E' : '#7F1D1D' }}
                        className={`w-7 h-7 rounded-lg p-1 flex items-center justify-center shadow-xs transition-opacity ${
                          item.is_read ? 'opacity-65' : ''
                        }`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={isVinmoreCompany ? '/brand-vinmore-icon.png' : '/brand-indfurn-icon.png'}
                          alt={isVinmoreCompany ? 'VINMORE' : 'INDFURN'}
                          className="w-full h-full object-contain"
                        />
                      </span>
                      {item.event_type === 'REMINDER_DUE' && (
                        <span
                          title="Recurring Reminder"
                          className="keep-light absolute -bottom-1 -right-1 w-3.5 h-3.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 flex items-center justify-center shadow-xs"
                        >
                          <CalendarClock className="w-2.5 h-2.5" />
                        </span>
                      )}
                      {!item.is_read && (
                        <span
                          aria-hidden="true"
                          className={`absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white dark:ring-[#0E0E11] ${
                            isVinmoreCompany ? 'bg-teal-400' : 'bg-rose-500'
                          }`}
                        />
                      )}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {notifCompany && (
                            <span
                              className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded shrink-0 ${isVinmoreCompany
                                ? 'bg-teal-50 text-teal-800 border border-teal-200'
                                : 'bg-rose-50 text-[#7F1D1D] border border-rose-200'
                                }`}
                            >
                              {notifCompany.code}
                            </span>
                          )}
                          <span
                            className={`text-xs truncate ${!item.is_read
                              ? 'font-bold text-slate-900'
                              : 'font-medium text-slate-700'
                              }`}
                          >
                            {item.title}
                          </span>
                        </div>
                        <div className="text-right shrink-0 flex flex-col items-end">
                          <span className="text-[10px] text-slate-500 inline-flex items-center gap-0.5 font-medium">
                            <Clock className="w-2.5 h-2.5" />
                            {formatRelativeTime(item.created_at)}
                          </span>
                          <span className="text-[9.5px] text-slate-400 tabular-nums leading-tight">
                            {formatActionTimestamp(item.created_at)}
                          </span>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-600 mt-0.5 line-clamp-2 leading-snug">
                        {item.body}
                      </p>
                    </div>
                    <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0 mt-1" />
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

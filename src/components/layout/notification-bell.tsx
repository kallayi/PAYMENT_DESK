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
import {
  ADMIN_APPROVER_ALLOWED_EVENT_LIST,
  isNotificationAllowedForProfile,
} from '@/lib/notification-allowlist';
import {
  notificationPopupId,
  showDesktopNotification,
  showDesktopNotificationIfHidden,
  showNotificationPopup,
} from '@/components/layout/notification-popup';
import type { Company, Notification, NotificationEvent, UserRole } from '@/types/database';

interface NotificationBellProps {
  userId: string;
  userRole?: UserRole;
  isAdmin?: boolean;
  initialNotifications: Notification[];
  initialUnreadCount: number;
  initialUnreadIds?: string[];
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
const POLL_VISIBLE_MS = 15000;
const POLL_HIDDEN_MS = 60000;
const MAX_POPUPS_AT_ONCE = 3;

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

/** False when the subscription was made with a VAPID key this deployment no longer uses. */
function hasSameServerKey(
  subscription: globalThis.PushSubscription,
  serverKey: Uint8Array
): boolean {
  const current = subscription.options?.applicationServerKey;
  if (!current) return true;
  const bytes = new Uint8Array(current);
  return bytes.length === serverKey.length && bytes.every((b, i) => b === serverKey[i]);
}

async function getDeviceSubscription(): Promise<globalThis.PushSubscription | null> {
  if (
    !window.isSecureContext ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return null;
  }
  const reg = await navigator.serviceWorker.getRegistration('/sw.js');
  return reg ? reg.pushManager.getSubscription() : null;
}

/**
 * A browser holds one push subscription, saved server-side against whoever enabled it. Re-save
 * it for the signed-in user so a shared PC (or a pruned row) does not silently lose alerts.
 */
async function resyncDeviceSubscription(): Promise<void> {
  if (!('Notification' in window) || window.Notification.permission !== 'granted') return;
  const existing = await getDeviceSubscription();
  if (!existing) return;

  const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '').trim();
  if (vapidPublicKey && !hasSameServerKey(existing, urlBase64ToUint8Array(vapidPublicKey))) {
    await existing.unsubscribe();
    await subscribeDeviceToPush();
    return;
  }
  await syncSubscriptionToServer(existing);
}

async function subscribeDeviceToPush(): Promise<{ ok: true } | { ok: false; error: string }> {
  const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '').trim();
  if (!vapidPublicKey) {
    return {
      ok: false,
      error: 'Push notifications require NEXT_PUBLIC_VAPID_PUBLIC_KEY to be configured.',
    };
  }

  // Ask before any other await: some browsers only prompt straight after a click.
  const permission = await window.Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, error: 'Browser notification permission was denied.' };
  }

  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;

  const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);
  const existing = await reg.pushManager.getSubscription();

  // First try syncing an existing browser subscription to avoid unnecessary churn
  if (existing) {
    if (hasSameServerKey(existing, applicationServerKey)) {
      const syncExistingRes = await syncSubscriptionToServer(existing);
      if (syncExistingRes.ok) {
        return { ok: true };
      }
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
    window.addEventListener('focus', handleSync);
    return () => {
      window.removeEventListener(PUSH_STATE_EVENT, handleSync);
      window.removeEventListener('focus', handleSync);
    };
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

/**
 * Synchronize both the PWA launcher icon badge (Badge API) and the Service Worker's
 * active OS notification tray so resolved notifications disappear immediately across devices.
 */
function syncAppBadgeAndServiceWorker(
  unreadCount: number,
  activeUnreadIds: string[]
): void {
  if (typeof navigator === 'undefined') return;
  const safeCount = Number.isFinite(unreadCount) ? Math.max(0, Math.floor(unreadCount)) : 0;
  const nav = navigator as Navigator & {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };

  if (safeCount > 0) {
    if (typeof nav.setAppBadge === 'function') {
      void nav.setAppBadge(safeCount).catch(() => { });
    }
  } else if (typeof nav.clearAppBadge === 'function') {
    void nav.clearAppBadge().catch(() => { });
  }

  if ('serviceWorker' in navigator) {
    const message = {
      type: 'SYNC_NOTIFICATIONS',
      unreadCount: safeCount,
      activeUnreadIds,
    };
    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage(message);
    } else {
      void navigator.serviceWorker.ready
        .then((reg) => {
          reg.active?.postMessage(message);
        })
        .catch(() => { });
    }
  }
}

export function NotificationBell({
  userId,
  userRole,
  isAdmin = false,
  initialNotifications,
  initialUnreadCount,
  initialUnreadIds,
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
  const [activeUnreadIds, setActiveUnreadIds] = React.useState<string[]>(() =>
    initialUnreadIds ??
    sanitizeNotificationsForUser(initialNotifications)
      .filter((n) => !n.is_read)
      .map((n) => n.id)
  );
  const [isMarkingAll, setIsMarkingAll] = React.useState<boolean>(false);

  const companyById = React.useMemo(
    () => new Map(allowedCompanies.map((c) => [c.id, c])),
    [allowedCompanies]
  );

  // Web Push opt-in status & sound mute preference
  const {
    isSecureContext,
    pushSupported,
    isPushEnabled,
    permissionState,
    hasChecked,
    setIsPushEnabled,
  } = usePushStatus();
  const [isTestingPopup, setIsTestingPopup] = React.useState<boolean>(false);
  const [isTogglingPush, setIsTogglingPush] = React.useState<boolean>(false);
  const [isSoundMuted, setIsSoundMuted] = React.useState<boolean>(false);
  const [viewFilter, setViewFilter] = React.useState<'unread' | 'all'>('unread');

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const notificationsRef = React.useRef<Notification[]>(
    sanitizeNotificationsForUser(initialNotifications)
  );
  const unreadCountRef = React.useRef<number>(initialUnreadCount);
  const activeUnreadIdsRef = React.useRef<string[]>(
    initialUnreadIds ??
      sanitizeNotificationsForUser(initialNotifications)
        .filter((n) => !n.is_read)
        .map((n) => n.id)
  );
  const pollNowRef = React.useRef<(() => Promise<void>) | null>(null);
  const reconcileTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // Everything already on screen at page load counts as seen, so a refresh never re-announces it.
  const [seenIds] = React.useState(() => new Set(initialNotifications.map((n) => n.id)));
  const [newestAtLoad] = React.useState(() =>
    initialNotifications.reduce((max, n) => Math.max(max, Date.parse(n.created_at) || 0), 0)
  );
  // Read on this device; a fetch that started earlier must not flip these back to unread.
  const [locallyReadIds] = React.useState(() => new Set<string>());
  const viewNotificationRef = React.useRef<(item: Notification) => void>(() => { });

  // The company list is a new array on every refresh; read it through a ref so the announcer
  // (and the Realtime channel and poller that depend on it) stay stable.
  const companyByIdRef = React.useRef(companyById);
  React.useEffect(() => {
    companyByIdRef.current = companyById;
  }, [companyById]);

  const applyLocalReads = React.useCallback(
    (list: Notification[]) =>
      list.map((n) => (!n.is_read && locallyReadIds.has(n.id) ? { ...n, is_read: true } : n)),
    [locallyReadIds]
  );

  /** Pop up whatever in `incoming` has not been seen before, from any delivery path. */
  const announceNewNotifications = React.useCallback(
    (incoming: Notification[]) => {
      const fresh = incoming.filter((n) => !seenIds.has(n.id));
      fresh.forEach((n) => seenIds.add(n.id));
      // Older rows can surface when newer ones drop off the list; those are not news.
      const toPop = fresh.filter(
        (n) => !n.is_read && Date.parse(n.created_at) >= newestAtLoad - 60000
      );
      if (toPop.length === 0) return;

      playNotificationAlertSound(
        toPop.some((n) => getNotificationAlertPriority(n.event_type) === 'urgent')
          ? 'urgent'
          : 'normal'
      );

      toPop
        .slice(0, MAX_POPUPS_AT_ONCE)
        .reverse()
        .forEach((n) => {
          const companyCode =
            (n.company_id ? companyByIdRef.current.get(n.company_id)?.code : undefined)?.toUpperCase() ||
            (/\[VINMORE\]/i.test(n.title) ? 'VINMORE' : 'INDFURN');
          showNotificationPopup({
            notification: n,
            companyCode,
            urgent: getNotificationAlertPriority(n.event_type) === 'urgent',
            onView: () => viewNotificationRef.current(n),
          });
          showDesktopNotificationIfHidden({
            tag: n.id,
            title: n.title,
            body: n.body,
            url: resolveNotificationTargetUrl(n, userRole, isAdmin),
            companyCode,
            notificationId: n.id,
            paymentItemId: n.payment_item_id || null,
            paymentRequestId: n.payment_request_id || null,
            vendorRequestId: n.vendor_request_id || null,
          });
        });

      if (toPop.length > MAX_POPUPS_AT_ONCE) {
        toast.info(`${toPop.length - MAX_POPUPS_AT_ONCE} more new alerts in the bell.`);
      }
    },
    [seenIds, newestAtLoad, userRole, isAdmin]
  );

  React.useEffect(() => {
    setIsSoundMuted(isAlertSoundMuted());
  }, []);

  React.useEffect(() => {
    const sanitized = sanitizeNotificationsForUser(initialNotifications);
    const list = applyLocalReads(sanitized);
    const rawUnreadIds =
      initialUnreadIds ?? sanitized.filter((n) => !n.is_read).map((n) => n.id);
    const staleLocal = rawUnreadIds.filter((id) => locallyReadIds.has(id)).length;
    const nextUnreadIds = rawUnreadIds.filter((id) => !locallyReadIds.has(id));
    const nextUnreadCount = Math.max(0, initialUnreadCount - staleLocal);

    notificationsRef.current = list;
    unreadCountRef.current = nextUnreadCount;
    activeUnreadIdsRef.current = nextUnreadIds;

    setNotifications(list);
    setUnreadCount(nextUnreadCount);
    setActiveUnreadIds(nextUnreadIds);
    syncAppBadgeAndServiceWorker(nextUnreadCount, nextUnreadIds);
    announceNewNotifications(list);
  }, [
    initialNotifications,
    initialUnreadCount,
    initialUnreadIds,
    locallyReadIds,
    sanitizeNotificationsForUser,
    applyLocalReads,
    announceNewNotifications,
  ]);

  React.useEffect(() => {
    void resyncDeviceSubscription()
      .catch((err) => console.warn('[Notifications] Push re-sync failed:', err))
      .finally(() => window.dispatchEvent(new Event(PUSH_STATE_EVENT)));
  }, [userId]);

  // Polling backstop for Realtime: asks Supabase directly (RLS returns only this user's rows).
  React.useEffect(() => {
    const supabase = createClient();
    let isDisposed = false;
    let inFlight = false;
    let lastPollAt = 0;

    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      lastPollAt = Date.now();
      try {
        let listQuery = supabase
          .from('notifications')
          .select(
            'id, company_id, recipient_user_id, payment_item_id, payment_request_id, vendor_request_id, action_url, event_type, title, body, is_read, created_at'
          )
          .eq('recipient_user_id', userId);
        let unreadQuery = supabase
          .from('notifications')
          .select('id', { count: 'exact' })
          .eq('recipient_user_id', userId)
          .eq('is_read', false);
        if (isRestrictedApprover) {
          listQuery = listQuery.in('event_type', ADMIN_APPROVER_ALLOWED_EVENT_LIST);
          unreadQuery = unreadQuery.in('event_type', ADMIN_APPROVER_ALLOWED_EVENT_LIST);
        }

        const [listRes, unreadRes] = await Promise.all([
          listQuery.order('created_at', { ascending: false }).limit(25),
          unreadQuery.order('created_at', { ascending: false }).limit(200),
        ]);
        if (isDisposed || listRes.error || unreadRes.error) return;

        const rows = (listRes.data || []) as Notification[];
        const serverUnreadIds = (unreadRes.data || []).map((row) => row.id);
        const staleUnread = serverUnreadIds.filter((id) => locallyReadIds.has(id)).length;
        const nextUnreadIds = serverUnreadIds.filter((id) => !locallyReadIds.has(id));
        const nextUnreadCount = Math.max(0, (unreadRes.count || 0) - staleUnread);
        const list = applyLocalReads(rows);
        list.forEach((n) => {
          if (n.is_read) toast.dismiss(notificationPopupId(n.id));
        });

        notificationsRef.current = list;
        unreadCountRef.current = nextUnreadCount;
        activeUnreadIdsRef.current = nextUnreadIds;

        setNotifications(list);
        setUnreadCount(nextUnreadCount);
        setActiveUnreadIds(nextUnreadIds);
        // Always sync badge & SW tray on every fetch — even when unreadCount stays 0 —
        // so pushes received and resolved while the phone was locked are immediately cleared.
        syncAppBadgeAndServiceWorker(nextUnreadCount, nextUnreadIds);
        announceNewNotifications(list);
      } catch (err) {
        console.warn('[Notifications] Poll failed:', err);
      } finally {
        inFlight = false;
      }
    };

    pollNowRef.current = poll;

    const interval = window.setInterval(() => {
      const gap = document.visibilityState === 'visible' ? POLL_VISIBLE_MS : POLL_HIDDEN_MS;
      if (Date.now() - lastPollAt >= gap - 1000) void poll();
    }, POLL_VISIBLE_MS);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastPollAt > 1000) {
        void poll();
      }
    };
    const handlePageShow = () => {
      if (document.visibilityState === 'visible') {
        void poll();
      }
    };
    window.addEventListener('focus', handleResume);
    window.addEventListener('online', handleResume);
    window.addEventListener('pageshow', handlePageShow);
    document.addEventListener('visibilitychange', handleResume);

    return () => {
      isDisposed = true;
      pollNowRef.current = null;
      window.clearInterval(interval);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('online', handleResume);
      window.removeEventListener('pageshow', handlePageShow);
      document.removeEventListener('visibilitychange', handleResume);
    };
  }, [
    userId,
    isRestrictedApprover,
    locallyReadIds,
    applyLocalReads,
    announceNewNotifications,
  ]);

  React.useEffect(() => {
    notificationsRef.current = notifications;
  }, [notifications]);

  React.useEffect(() => {
    unreadCountRef.current = unreadCount;
  }, [unreadCount]);

  React.useEffect(() => {
    activeUnreadIdsRef.current = activeUnreadIds;
  }, [activeUnreadIds]);

  const visibleNotifications = React.useMemo(
    () =>
      viewFilter === 'unread'
        ? notifications.filter((n) => !n.is_read)
        : notifications,
    [notifications, viewFilter]
  );

  // Keep PWA app icon badge & Service Worker notification tray synchronized with live state
  React.useEffect(() => {
    syncAppBadgeAndServiceWorker(unreadCount, activeUnreadIds);
  }, [unreadCount, activeUnreadIds]);

  // Lightweight Supabase Realtime subscription for live INSERT, UPDATE & DELETE cross-device sync
  React.useEffect(() => {
    const supabase = createClient();

    const scheduleExactReconcile = () => {
      if (reconcileTimerRef.current) {
        clearTimeout(reconcileTimerRef.current);
      }
      reconcileTimerRef.current = setTimeout(() => {
        reconcileTimerRef.current = null;
        void pollNowRef.current?.();
      }, 400);
    };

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
            const nextList = [newNotif, ...notificationsRef.current].slice(0, 25);
            notificationsRef.current = nextList;
            setNotifications(nextList);

            if (!newNotif.is_read && !locallyReadIds.has(newNotif.id)) {
              const nextActiveIds = activeUnreadIdsRef.current.includes(newNotif.id)
                ? activeUnreadIdsRef.current
                : [newNotif.id, ...activeUnreadIdsRef.current];
              const nextCount = unreadCountRef.current + 1;
              activeUnreadIdsRef.current = nextActiveIds;
              unreadCountRef.current = nextCount;
              setActiveUnreadIds(nextActiveIds);
              setUnreadCount(nextCount);
              syncAppBadgeAndServiceWorker(nextCount, nextActiveIds);
            }
          }
          announceNewNotifications([newNotif]);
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
          const wasInActiveUnread = activeUnreadIdsRef.current.includes(updatedNotif.id);
          const wasUnreadLocally =
            wasInActiveUnread ||
            (prevItem ? !prevItem.is_read : oldNotif?.is_read === false);

          let nextUnreadCount = unreadCountRef.current;
          let nextActiveIds = activeUnreadIdsRef.current;

          if (updatedNotif.is_read) {
            if (wasInActiveUnread) {
              nextActiveIds = activeUnreadIdsRef.current.filter(
                (id) => id !== updatedNotif.id
              );
            }
            if (wasUnreadLocally) {
              nextUnreadCount = Math.max(0, unreadCountRef.current - 1);
            }
            toast.dismiss(notificationPopupId(updatedNotif.id));
          } else if (!wasInActiveUnread && !locallyReadIds.has(updatedNotif.id)) {
            nextActiveIds = [updatedNotif.id, ...activeUnreadIdsRef.current];
            nextUnreadCount = unreadCountRef.current + 1;
          }

          const nextList = notificationsRef.current.map((n) =>
            n.id === updatedNotif.id ? { ...n, ...updatedNotif } : n
          );
          notificationsRef.current = nextList;
          unreadCountRef.current = nextUnreadCount;
          activeUnreadIdsRef.current = nextActiveIds;

          setNotifications(nextList);
          setUnreadCount(nextUnreadCount);
          setActiveUnreadIds(nextActiveIds);
          syncAppBadgeAndServiceWorker(nextUnreadCount, nextActiveIds);
          scheduleExactReconcile();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_user_id=eq.${userId}`,
        },
        (payload) => {
          const deletedNotif = payload.old as Partial<Notification> | undefined;
          if (!deletedNotif?.id) return;
          if (
            deletedNotif.event_type &&
            !isNotificationAllowedForProfile(
              { role: userRole, is_admin: isAdmin },
              deletedNotif.event_type
            )
          ) {
            return;
          }

          const wasInActiveUnread = activeUnreadIdsRef.current.includes(deletedNotif.id);
          const prevItem = notificationsRef.current.find((n) => n.id === deletedNotif.id);
          const wasUnreadLocally =
            wasInActiveUnread ||
            (prevItem ? !prevItem.is_read : deletedNotif.is_read === false);

          const nextList = notificationsRef.current.filter(
            (n) => n.id !== deletedNotif.id
          );
          const nextActiveIds = wasInActiveUnread
            ? activeUnreadIdsRef.current.filter((id) => id !== deletedNotif.id)
            : activeUnreadIdsRef.current;
          const nextUnreadCount = wasUnreadLocally
            ? Math.max(0, unreadCountRef.current - 1)
            : unreadCountRef.current;

          notificationsRef.current = nextList;
          unreadCountRef.current = nextUnreadCount;
          activeUnreadIdsRef.current = nextActiveIds;

          setNotifications(nextList);
          setUnreadCount(nextUnreadCount);
          setActiveUnreadIds(nextActiveIds);
          toast.dismiss(notificationPopupId(deletedNotif.id));
          syncAppBadgeAndServiceWorker(nextUnreadCount, nextActiveIds);
          scheduleExactReconcile();
        }
      )
      .subscribe();

    return () => {
      if (reconcileTimerRef.current) {
        clearTimeout(reconcileTimerRef.current);
        reconcileTimerRef.current = null;
      }
      void supabase.removeChannel(channel);
    };
  }, [userId, userRole, isAdmin, router, locallyReadIds, announceNewNotifications]);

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
      toast.success('Desktop popups enabled on this device.');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to configure push alerts.');
    } finally {
      setIsTogglingPush(false);
    }
  };

  const handleNotificationClick = async (item: ActionableNotification) => {
    setIsOpen(false);
    const targetUrl = resolveNotificationTargetUrl(item, userRole, isAdmin);

    toast.dismiss(notificationPopupId(item.id));
    const current = notificationsRef.current.find((n) => n.id === item.id) ?? item;

    if (!current.is_read && !locallyReadIds.has(item.id)) {
      locallyReadIds.add(item.id);
      const nextList = notificationsRef.current.map((n) =>
        n.id === item.id ? { ...n, is_read: true } : n
      );
      const nextUnreadCount = Math.max(0, unreadCountRef.current - 1);
      const nextActiveIds = activeUnreadIdsRef.current.filter((id) => id !== item.id);
      notificationsRef.current = nextList;
      unreadCountRef.current = nextUnreadCount;
      activeUnreadIdsRef.current = nextActiveIds;

      setNotifications(nextList);
      setUnreadCount(nextUnreadCount);
      setActiveUnreadIds(nextActiveIds);
      syncAppBadgeAndServiceWorker(nextUnreadCount, nextActiveIds);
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

  // Popups outlive the render that created them, so they call through a ref.
  React.useEffect(() => {
    viewNotificationRef.current = (item) => void handleNotificationClick(item);
  });

  const handleTestPopup = async () => {
    const companyCode =
      (activeCompanyId ? companyById.get(activeCompanyId)?.code : undefined)?.toUpperCase() ||
      'INDFURN';
    const sample = {
      id: `test-${Date.now()}`,
      title: `[${companyCode}] Test Popup`,
      body: 'This is how new payment alerts will appear.',
      created_at: new Date().toISOString(),
    };
    setIsTestingPopup(true);
    showNotificationPopup({ notification: sample, companyCode });
    playNotificationAlertSound('normal');

    try {
      const permission =
        'Notification' in window ? await window.Notification.requestPermission() : 'denied';
      window.dispatchEvent(new Event(PUSH_STATE_EVENT));
      if (permission !== 'granted') {
        toast.warning(
          'In-app popup works. Desktop notifications are not allowed — enable them in site settings.',
          { duration: 8000 }
        );
        return;
      }

      const showLocally = () =>
        showDesktopNotification({
          tag: sample.id,
          title: sample.title,
          body: sample.body,
          url: '/',
          companyCode,
        });

      const subscription = await getDeviceSubscription();
      if (!subscription) {
        await showLocally();
        toast.info(
          'Shown by this tab only. Tap Enable Desktop Popups to also get alerts when Payment Desk is closed.',
          { duration: 8000 }
        );
        return;
      }

      const res = await fetch('/api/push/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      const result = (await res.json().catch(() => ({}))) as {
        delivered?: number;
        error?: string;
      };
      if (res.ok && result.delivered) {
        toast.success(
          'Test push sent. No desktop popup? Check Windows notification settings and turn off Do not disturb.',
          { duration: 8000 }
        );
        return;
      }
      await showLocally();
      toast.error(`Server push failed: ${result.error || 'unknown error'}`, { duration: 8000 });
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Test popup failed.');
    } finally {
      setIsTestingPopup(false);
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0) return;

    const prevNotifs = notifications;
    const prevCount = unreadCount;
    const prevActiveIds = activeUnreadIds;
    const newlyReadIds = Array.from(
      new Set([
        ...prevNotifs.filter((n) => !n.is_read).map((n) => n.id),
        ...prevActiveIds,
      ])
    );
    newlyReadIds.forEach((id) => {
      locallyReadIds.add(id);
      toast.dismiss(notificationPopupId(id));
    });
    const rollback = () => {
      newlyReadIds.forEach((id) => locallyReadIds.delete(id));
      notificationsRef.current = prevNotifs;
      unreadCountRef.current = prevCount;
      activeUnreadIdsRef.current = prevActiveIds;
      setNotifications(prevNotifs);
      setUnreadCount(prevCount);
      setActiveUnreadIds(prevActiveIds);
      syncAppBadgeAndServiceWorker(prevCount, prevActiveIds);
    };

    const nextList = prevNotifs.map((n) => ({ ...n, is_read: true }));
    notificationsRef.current = nextList;
    unreadCountRef.current = 0;
    activeUnreadIdsRef.current = [];
    setNotifications(nextList);
    setUnreadCount(0);
    setActiveUnreadIds([]);
    syncAppBadgeAndServiceWorker(0, []);
    setIsMarkingAll(true);

    try {
      const res = await markAllNotificationsRead();
      if (!res.success) {
        rollback();
        toast.error(res.error || 'Failed to mark all as read.');
      }
    } catch {
      rollback();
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
                aria-label="Close notifications"
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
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

          {/* Desktop popup status: shown only while push is not active on this device */}
          {!isSecureContext ? (
            <div className="px-4 py-2 border-b border-slate-100 bg-amber-50/50 text-[11px] text-amber-800">
              Open via HTTPS (Live link) to enable desktop popups.
            </div>
          ) : !pushSupported || !hasChecked || isPushEnabled ? null : permissionState === 'denied' ? (
            <div className="px-4 py-2 border-b border-slate-100 bg-amber-50/50 text-[11px] text-amber-800">
              Browser notifications blocked — enable in site settings.
            </div>
          ) : (
            <div className="px-4 py-2 border-b border-slate-100 bg-amber-50/50 flex items-center justify-between gap-2 text-[11px]">
              <span className="text-amber-800">Desktop popups are off.</span>
              <button
                type="button"
                onClick={handleTogglePush}
                disabled={isTogglingPush}
                className="px-2.5 py-1 rounded-md font-semibold inline-flex items-center gap-1 shrink-0 bg-brand text-white hover:bg-brand-hover transition-colors cursor-pointer disabled:opacity-60"
              >
                {isTogglingPush ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <BellRing className="w-3 h-3" />
                )}
                <span>Enable Desktop Popups</span>
              </button>
            </div>
          )}

          {/* Notifications List */}
          <div className="max-h-80 min-h-0 overflow-y-auto divide-y divide-slate-100">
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
                    <span className="relative mt-0.5 shrink-0 w-7 h-7 flex items-center justify-center">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={
                          isVinmoreCompany
                            ? '/app-logo-mark-vinmore.png?v=4'
                            : '/app-logo-mark.png?v=4'
                        }
                        alt={isVinmoreCompany ? 'VINMORE' : 'INDFURN'}
                        className={`w-7 h-7 object-contain transition-opacity ${
                          item.is_read ? 'opacity-65' : ''
                        }`}
                      />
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

          <div className="px-4 py-2 border-t border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2 text-[11px]">
            <button
              type="button"
              onClick={handleTestPopup}
              disabled={isTestingPopup}
              className="font-semibold text-brand hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
            >
              {isTestingPopup ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <BellRing className="w-3 h-3" />
              )}
              <span>Test Popup</span>
            </button>
            {isPushEnabled && (
              <button
                type="button"
                onClick={handleTogglePush}
                disabled={isTogglingPush}
                className="text-slate-500 hover:text-slate-800 hover:underline cursor-pointer disabled:opacity-60"
              >
                Turn off desktop popups
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

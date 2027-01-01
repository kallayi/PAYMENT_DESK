'use client';

import { BellRing, X } from 'lucide-react';
import { toast } from 'sonner';
import { formatActionTimestamp } from '@/lib/format';
import type { Notification } from '@/types/database';

/** How long the open tab waits for Web Push to show an alert before showing it itself. */
const PUSH_GRACE_MS = 4000;

export function notificationPopupId(notificationId: string): string {
  return `notif-${notificationId}`;
}

/** On-screen popup for a newly arrived alert, visible even when the OS suppresses notifications. */
export function showNotificationPopup({
  notification,
  companyCode,
  urgent = false,
  onView,
}: {
  notification: Pick<Notification, 'id' | 'title' | 'body' | 'created_at'>;
  companyCode: string;
  urgent?: boolean;
  onView?: () => void;
}): void {
  // Inline colours: the active company's theme overrides must not recolour another company's alert.
  const accent = companyCode === 'VINMORE' ? '#0F766E' : '#7F1D1D';
  const id = notificationPopupId(notification.id);

  toast.custom(
    () => (
      <div
        className="w-[var(--width,356px)] max-w-full rounded-xl border border-slate-300 bg-white p-3 shadow-2xl font-sans"
        style={{ borderLeft: `5px solid ${accent}` }}
      >
        <div className="flex items-start gap-2.5">
          <span
            aria-hidden="true"
            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 text-white"
            style={{ backgroundColor: accent }}
          >
            <BellRing className="w-4 h-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              {companyCode} · {formatActionTimestamp(notification.created_at)}
            </p>
            <p className="text-xs font-bold text-slate-900 leading-snug break-words">
              {notification.title}
            </p>
            <p className="text-xs text-slate-700 leading-snug mt-0.5 break-words">
              {notification.body}
            </p>
            {onView && (
              <button
                type="button"
                onClick={() => {
                  toast.dismiss(id);
                  onView();
                }}
                className="mt-2 min-h-[32px] px-4 rounded-lg text-xs font-semibold text-white shadow-sm hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 cursor-pointer"
                style={{ backgroundColor: accent }}
              >
                View
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => toast.dismiss(id)}
            aria-label="Close alert"
            className="p-1 rounded text-slate-400 hover:text-slate-800 hover:bg-slate-100 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    ),
    {
      id,
      duration: urgent ? 30000 : 15000,
      position: 'top-right',
      className: '!border-0 !shadow-none !bg-transparent',
    }
  );
}

/**
 * Show an OS notification from this tab. `tag` is the notification row ID, the same one the
 * server puts on the Web Push, so an alert already on screen is not repeated.
 */
export async function showDesktopNotification({
  tag,
  title,
  body,
  url,
  companyCode,
  notificationId,
  paymentItemId,
  paymentRequestId,
  vendorRequestId,
}: {
  tag: string;
  title: string;
  body: string;
  url: string;
  companyCode: string;
  notificationId?: string | null;
  paymentItemId?: string | null;
  paymentRequestId?: string | null;
  vendorRequestId?: string | null;
}): Promise<boolean> {
  if (!('Notification' in window) || window.Notification.permission !== 'granted') return false;

  const options: NotificationOptions = {
    body,
    tag,
    icon:
      companyCode === 'VINMORE'
        ? '/notif-icon-vinmore.png?v=2'
        : '/notif-icon-indfurn.png?v=2',
    data: {
      url,
      action_url: url,
      notificationId: notificationId ?? tag,
      paymentItemId: paymentItemId ?? null,
      paymentRequestId: paymentRequestId ?? null,
      vendorRequestId: vendorRequestId ?? null,
    },
  };

  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      const alreadyShown = await registration.getNotifications({ tag });
      if (alreadyShown.length === 0) {
        await registration.showNotification(title, options);
      }
      return true;
    }
    const popup = new window.Notification(title, options);
    popup.onclick = () => {
      window.focus();
      popup.close();
    };
    return true;
  } catch (err) {
    console.warn('[Notifications] Could not show desktop notification:', err);
    return false;
  }
}

/** For a background tab: give Web Push a head start, then show the alert if it never arrived. */
export function showDesktopNotificationIfHidden(
  input: Parameters<typeof showDesktopNotification>[0]
): void {
  if (document.visibilityState !== 'hidden') return;
  window.setTimeout(() => void showDesktopNotification(input), PUSH_GRACE_MS);
}

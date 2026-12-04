import type { NotificationEvent } from '@/types/database';

/**
 * Single source of truth for notification event types allowed to reach
 * Administrator (`is_admin = true`) or Owner/Approver (`role = 'APPROVER'`) users.
 *
 * All other workflow, request, vendor creation, settlement, and reminder events
 * MUST never be inserted for, pushed to, or displayed to Admin / Approver accounts.
 */
export const ADMIN_APPROVER_ALLOWED_NOTIFICATION_EVENTS: ReadonlySet<NotificationEvent> =
  new Set<NotificationEvent>([
    'VERIFIED_FOR_APPROVAL',
    'VENDOR_REQUEST_VERIFIED',
    'BANK_OTP_READY',
  ]);

export const ADMIN_APPROVER_ALLOWED_EVENT_LIST: NotificationEvent[] = Array.from(
  ADMIN_APPROVER_ALLOWED_NOTIFICATION_EVENTS
);

export function isNotificationAllowedForProfile(
  profile: { role?: string | null; is_admin?: boolean | null },
  eventType: NotificationEvent | string
): boolean {
  if (profile.is_admin || profile.role === 'APPROVER') {
    return ADMIN_APPROVER_ALLOWED_NOTIFICATION_EVENTS.has(
      eventType as NotificationEvent
    );
  }
  return true;
}

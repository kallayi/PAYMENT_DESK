import * as webpush from 'web-push';
import { createAdminClient } from '@/lib/supabase/admin';
import { isNotificationAllowedForProfile } from '@/lib/notification-allowlist';
import { filterRecipientsWithProfiles } from '@/lib/notification-allowlist-server';
import type { NotificationEvent } from '@/types/database';

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  companyCode?: string;
  eventType?: NotificationEvent;
  priority?: 'urgent' | 'normal';
  actionLabel?: string;
  tag?: string;
  paymentItemId?: string | null;
  paymentRequestId?: string | null;
  vendorRequestId?: string | null;
  /** Exact inserted notification row ID per recipient user ID. */
  notificationIdsByUser?: Record<string, string>;
}

export interface PushDispatchResult {
  delivered: number;
  failed: number;
  error?: string;
}

export interface PushDispatchOptions {
  /**
   * A user testing their own device: send only to this endpoint (it must belong to one of
   * `userIds`) and skip the workflow allowlist, which would otherwise block Admin / Approver.
   */
  selfTestEndpoint?: string;
}

/** Longest a single push service request may take. */
const PUSH_REQUEST_TIMEOUT_MS = 5000;
/** Longest the whole dispatch may hold up the Server Action that awaits it. */
const PUSH_DISPATCH_TIMEOUT_MS = 8000;

/**
 * Dispatch PWA Web Push notifications to a list of user IDs.
 *
 * ALWAYS `await` this: a serverless function is frozen once its response is sent, which
 * silently drops any push still in flight. It never throws and is time-bounded, so a slow or
 * failing push service cannot break the workflow action that called it.
 */
export async function sendPushToUsers(
  userIds: string[],
  payload: PushPayload,
  options: PushDispatchOptions = {}
): Promise<PushDispatchResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<PushDispatchResult>((resolve) => {
    timer = setTimeout(() => {
      console.warn(`[WebPush] Dispatch exceeded ${PUSH_DISPATCH_TIMEOUT_MS}ms; continuing.`);
      resolve({ delivered: 0, failed: 0, error: 'Push service timed out.' });
    }, PUSH_DISPATCH_TIMEOUT_MS);
  });

  try {
    return await Promise.race([deliverPush(userIds, payload, options), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function skipped(reason: string): PushDispatchResult {
  console.warn(`[WebPush] ${reason} Skipping Web Push dispatch.`);
  return { delivered: 0, failed: 0, error: reason };
}

async function deliverPush(
  userIds: string[],
  payload: PushPayload,
  options: PushDispatchOptions
): Promise<PushDispatchResult> {
  if (!userIds || userIds.length === 0) return { delivered: 0, failed: 0 };

  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:admin@indfurn.com';

  if (!publicKey) return skipped('NEXT_PUBLIC_VAPID_PUBLIC_KEY is not set.');
  if (!privateKey) return skipped('VAPID_PRIVATE_KEY is not set.');
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return skipped('SUPABASE_SERVICE_ROLE_KEY is not set.');
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
  } catch (err) {
    return skipped(
      `Invalid VAPID configuration (${err instanceof Error ? err.message : String(err)}).`
    );
  }

  try {
    const admin = createAdminClient();
    const uniqueUserIds = Array.from(new Set(userIds));
    const { selfTestEndpoint } = options;

    let allowedIds = uniqueUserIds;
    let profilesById: Awaited<ReturnType<typeof filterRecipientsWithProfiles>>['profilesById'] =
      new Map();
    if (!selfTestEndpoint) {
      ({ allowedIds, profilesById } = await filterRecipientsWithProfiles(
        uniqueUserIds,
        payload.eventType
      ));
    } else {
      const { data: testProfiles } = await admin
        .from('profiles')
        .select('id, role, is_admin, is_active')
        .in('id', uniqueUserIds);
      for (const p of testProfiles || []) {
        profilesById.set(p.id, p);
      }
    }
    if (allowedIds.length === 0) return { delivered: 0, failed: 0 };

    let subsQuery = admin
      .from('push_subscriptions')
      .select('id, user_id, endpoint, p256dh, auth')
      .in('user_id', allowedIds);
    if (selfTestEndpoint) subsQuery = subsQuery.eq('endpoint', selfTestEndpoint);

    const [subsRes, unreadRes] = await Promise.all([
      subsQuery,
      admin
        .from('notifications')
        .select(
          'id, recipient_user_id, event_type, title, body, payment_item_id, payment_request_id, vendor_request_id'
        )
        .eq('is_read', false)
        .in('recipient_user_id', allowedIds)
        .order('created_at', { ascending: false }),
    ]);

    const { data: subscriptions, error } = subsRes;
    if (error) return skipped(`Could not read push subscriptions (${error.message}).`);
    if (!subscriptions || subscriptions.length === 0) {
      console.info(
        `[WebPush] None of ${allowedIds.length} recipient(s) has a subscribed device for ${payload.eventType || 'this alert'}.`
      );
      return { delivered: 0, failed: 0, error: 'This device is not registered for push.' };
    }

    const unreadCountByUser = new Map<string, number>();
    // The row just saved for this alert, per recipient. Its ID doubles as the OS notification
    // tag, so the push and the open tab's fallback popup collapse into one.
    const matchedRowByUser = new Map<
      string,
      {
        id: string;
        payment_item_id: string | null;
        payment_request_id: string | null;
        vendor_request_id: string | null;
      }
    >();
    if (!unreadRes.error && unreadRes.data) {
      for (const row of unreadRes.data) {
        if (!row.recipient_user_id) continue;
        const explicitId = payload.notificationIdsByUser?.[row.recipient_user_id];
        if (
          !matchedRowByUser.has(row.recipient_user_id) &&
          (explicitId
            ? row.id === explicitId
            : row.event_type === payload.eventType &&
              row.title === payload.title &&
              row.body === payload.body)
        ) {
          matchedRowByUser.set(row.recipient_user_id, {
            id: row.id,
            payment_item_id: row.payment_item_id ?? null,
            payment_request_id: row.payment_request_id ?? null,
            vendor_request_id: row.vendor_request_id ?? null,
          });
        }
        const recipientProfile = profilesById.get(row.recipient_user_id);
        if (
          recipientProfile &&
          !isNotificationAllowedForProfile(recipientProfile, row.event_type)
        ) {
          continue;
        }
        unreadCountByUser.set(
          row.recipient_user_id,
          (unreadCountByUser.get(row.recipient_user_id) ?? 0) + 1
        );
      }
    }

    const priority: 'urgent' | 'normal' =
      payload.priority === 'urgent' ? 'urgent' : 'normal';
    const actionLabel = payload.actionLabel || 'Open Desk';
    const rawCode = (payload.companyCode || '').trim().toUpperCase();
    const resolvedCompanyCode = rawCode
      ? rawCode.includes('VINMORE')
        ? 'VINMORE'
        : 'INDFURN'
      : /\[VINMORE\]/i.test(payload.title || '')
        ? 'VINMORE'
        : 'INDFURN';
    const payloadByUserId = new Map<string, string>();
    const staleEndpoints: string[] = [];

    const results = await Promise.allSettled(
      subscriptions.map(async (sub) => {
        try {
          let stringifiedPayload = payloadByUserId.get(sub.user_id);
          if (!stringifiedPayload) {
            const matchedRow = matchedRowByUser.get(sub.user_id);
            const notificationId =
              payload.notificationIdsByUser?.[sub.user_id] ?? matchedRow?.id ?? null;
            const paymentItemId =
              payload.paymentItemId ?? matchedRow?.payment_item_id ?? null;
            const paymentRequestId =
              payload.paymentRequestId ?? matchedRow?.payment_request_id ?? null;
            const vendorRequestId =
              payload.vendorRequestId ?? matchedRow?.vendor_request_id ?? null;
            const unreadCount = unreadRes.error
              ? selfTestEndpoint
                ? 0
                : 1
              : Math.max(0, unreadCountByUser.get(sub.user_id) ?? 0);

            stringifiedPayload = JSON.stringify({
              title: payload.title,
              body: payload.body,
              url: payload.url,
              companyCode: resolvedCompanyCode,
              priority,
              actionLabel,
              tag: notificationId ?? payload.tag,
              notificationId,
              paymentItemId,
              paymentRequestId,
              vendorRequestId,
              unreadCount,
              badgeCount: unreadCount,
            });
            payloadByUserId.set(sub.user_id, stringifiedPayload);
          }

          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            stringifiedPayload,
            {
              TTL: 86400,
              urgency: priority === 'urgent' ? 'high' : 'normal',
              timeout: PUSH_REQUEST_TIMEOUT_MS,
            }
          );
        } catch (pushErr: any) {
          const statusCode = pushErr?.statusCode;
          if (statusCode === 404 || statusCode === 410) {
            staleEndpoints.push(sub.endpoint);
          } else if (statusCode === 401 || statusCode === 403) {
            console.warn(
              `[WebPush] Push service refused the VAPID key (${statusCode}). The device subscribed with a different key pair than this server uses.`
            );
          } else {
            console.warn('[WebPush] Delivery failed for endpoint:', statusCode || pushErr?.message);
          }
          throw pushErr;
        }
      })
    );

    // Clean up expired / uninstalled endpoints
    if (staleEndpoints.length > 0) {
      await admin
        .from('push_subscriptions')
        .delete()
        .in('endpoint', staleEndpoints);
    }

    const delivered = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.length - delivered;
    return {
      delivered,
      failed,
      error: delivered === 0 ? 'The push service rejected this device.' : undefined,
    };
  } catch (err) {
    console.warn('[WebPush] Unexpected dispatch error:', err);
    return { delivered: 0, failed: 0, error: 'Unexpected push error.' };
  }
}

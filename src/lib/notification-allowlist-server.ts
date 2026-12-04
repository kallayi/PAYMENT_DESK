import { createAdminClient } from '@/lib/supabase/admin';
import { isNotificationAllowedForProfile } from '@/lib/notification-allowlist';
import type { NotificationEvent } from '@/types/database';

export interface NotificationProfileSummary {
  id: string;
  role: string;
  is_admin: boolean | null;
  is_active: boolean | null;
}

/**
 * Query public.profiles via service-role admin client and keep ONLY active users
 * allowed to receive `eventType`. When `eventType` is omitted/null, fail closed for
 * any Admin or Approver account.
 */
export async function filterRecipientsWithProfiles(
  recipientIds: string[],
  eventType?: NotificationEvent | null
): Promise<{
  allowedIds: string[];
  profilesById: Map<string, NotificationProfileSummary>;
}> {
  const uniqueIds = Array.from(new Set(recipientIds.filter(Boolean)));
  const profilesById = new Map<string, NotificationProfileSummary>();

  if (uniqueIds.length === 0 || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { allowedIds: [], profilesById };
  }

  const admin = createAdminClient();
  const { data: profiles, error } = await admin
    .from('profiles')
    .select('id, role, is_admin, is_active')
    .in('id', uniqueIds);

  if (error || !profiles) {
    console.warn(
      '[Notifications] Failed to verify recipient profiles; skipping delivery:',
      error?.message
    );
    return { allowedIds: [], profilesById };
  }

  const allowedSet = new Set<string>();
  for (const profile of profiles) {
    profilesById.set(profile.id, profile);
    if (!profile.is_active) continue;
    if (eventType) {
      if (isNotificationAllowedForProfile(profile, eventType)) {
        allowedSet.add(profile.id);
      }
    } else if (!profile.is_admin && profile.role !== 'APPROVER') {
      allowedSet.add(profile.id);
    }
  }

  return {
    allowedIds: uniqueIds.filter((id) => allowedSet.has(id)),
    profilesById,
  };
}

/**
 * Filter candidate recipient user IDs so inactive accounts are dropped and
 * Admin / Approver accounts ONLY pass for ADMIN_APPROVER_ALLOWED_NOTIFICATION_EVENTS.
 */
export async function filterRecipientsForEvent(
  recipientIds: string[],
  eventType: NotificationEvent
): Promise<string[]> {
  const { allowedIds } = await filterRecipientsWithProfiles(recipientIds, eventType);
  return allowedIds;
}

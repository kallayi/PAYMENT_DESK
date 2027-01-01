'use server';

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getCurrentUserContext } from '@/lib/auth';
import { ADMIN_APPROVER_ALLOWED_EVENT_LIST } from '@/lib/notification-allowlist';
import { sendPushToUsers } from '@/lib/push';
import { formatINR } from '@/lib/format';
import { filterRecipientsForEvent } from '@/lib/notification-allowlist-server';
import { resolveActionNotifications } from '@/lib/notifications-server';
import {
  NUDGE_STAGES,
  NUDGE_STAGE_CONFIG,
  canSendNudge,
  type NudgeCooldown,
  type NudgeCooldownMap,
  type NudgeResult,
  type NudgeStage,
} from '@/lib/nudge';
import {
  claimNudgeSlot,
  cooldownRemainingSeconds,
  readLatestNudge,
  releaseNudgeSlot,
} from '@/lib/nudge-lock';
import type { ActionResult, Notification, NotificationEvent } from '@/types/database';

const uuidSchema = z.string().uuid('Valid notification ID is required.');

/**
 * Fetch the logged-in user's recent in-app notifications and unread count.
 * Strictly scoped to recipient_user_id = user.id.
 */
export async function getMyNotifications(
  limit: number = 25
): Promise<ActionResult<{ notifications: Notification[]; unreadCount: number }>> {
  const supabase = await createClient();
  const { user, profile } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  const safeLimit = Math.min(Math.max(1, Number(limit) || 25), 50);
  const restrictToApproverAllowlist =
    Boolean(profile.is_admin) || profile.role === 'APPROVER';

  let listBaseQuery = supabase
    .from('notifications')
    .select('id, company_id, recipient_user_id, payment_item_id, payment_request_id, action_url, event_type, title, body, is_read, created_at')
    .eq('recipient_user_id', user.id);

  let countQuery = supabase
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('recipient_user_id', user.id)
    .eq('is_read', false);

  if (restrictToApproverAllowlist) {
    listBaseQuery = listBaseQuery.in(
      'event_type',
      ADMIN_APPROVER_ALLOWED_EVENT_LIST
    );
    countQuery = countQuery.in(
      'event_type',
      ADMIN_APPROVER_ALLOWED_EVENT_LIST
    );
  }

  const listQuery = listBaseQuery
    .order('created_at', { ascending: false })
    .limit(safeLimit);

  const [listRes, countRes] = await Promise.all([listQuery, countQuery]);

  if (listRes.error) {
    return { success: false, error: listRes.error.message || 'Failed to load notifications.' };
  }

  return {
    success: true,
    data: {
      notifications: (listRes.data || []) as Notification[],
      unreadCount: countRes.count || 0,
    },
  };
}

/**
 * Mark a single notification as read (strictly scoped to recipient_user_id = user.id).
 */
export async function markNotificationRead(
  notificationId: string
): Promise<ActionResult<undefined>> {
  const parsed = uuidSchema.safeParse(notificationId);
  if (!parsed.success) {
    return { success: false, error: 'Invalid notification ID.' };
  }

  const supabase = await createClient();
  const { user, profile } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  const { error } = await supabase
    .from('notifications')
    .update({ is_read: true })
    .eq('id', notificationId)
    .eq('recipient_user_id', user.id);

  if (error) {
    return { success: false, error: error.message || 'Failed to mark notification read.' };
  }

  return { success: true, data: undefined };
}

/**
 * Mark all notifications as read for the logged-in user.
 */
export async function markAllNotificationsRead(): Promise<ActionResult<undefined>> {
  const supabase = await createClient();
  const { user, profile } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  const { error } = await supabase
    .from('notifications')
    .update({ is_read: true })
    .eq('recipient_user_id', user.id)
    .eq('is_read', false);

  if (error) {
    return { success: false, error: error.message || 'Failed to mark all notifications read.' };
  }

  return { success: true, data: undefined };
}

const manualAlertSchema = z.object({
  companyId: z.string().uuid('Valid company ID is required.'),
  targetStage: z.enum(NUDGE_STAGES),
  paymentIds: z
    .array(z.string().uuid('Valid payment ID is required.'))
    .max(500, 'Too many payments selected in a single alert.')
    .optional(),
  bankName: z.string().trim().max(120).optional(),
  customNote: z.string().trim().max(140, 'Note must be 140 characters or less.').optional().nullable(),
});

interface PendingItem {
  id: string;
  net_payable: number | null;
  source_bank: BankName | BankName[] | null;
}

interface BankName {
  bank_name: string | null;
  full_name: string | null;
  short_code: string | null;
  short_name: string | null;
}

function toCooldown(
  marker: { sentAtMs: number; senderId: string | null; senderName: string },
  viewerId: string
): NudgeCooldown {
  const remainingSeconds = cooldownRemainingSeconds(marker.sentAtMs, Date.now());
  return {
    cooldownUntil: new Date(Date.now() + remainingSeconds * 1000).toISOString(),
    remainingSeconds,
    lastSentBy: marker.senderName,
    isMine: marker.senderId === viewerId,
  };
}

function buildAlert(
  stage: NudgeStage,
  params: {
    companyCode: string;
    senderName: string;
    items: PendingItem[];
    bankName?: string;
    note: string;
  }
): {
  eventType: NotificationEvent;
  actionUrl: string;
  actionLabel: string;
  title: string;
  body: string;
} {
  const { companyCode, senderName, items, note } = params;
  const count = items.length;
  const total = formatINR(
    Math.round(items.reduce((sum, item) => sum + Number(item.net_payable || 0), 0) * 100) / 100
  );
  const s = count === 1 ? '' : 's';
  const noteSuffix = note ? ` Note: ${note}` : '';

  switch (stage) {
    case 'VERIFIER':
      return {
        eventType: 'SUBMITTED_FOR_VERIFICATION',
        actionUrl: '/verify',
        actionLabel: 'Verify Now',
        title: `[${companyCode}] Reminder: ${count} Bill${s} Pending Verification`,
        body: `${count} bill${s} (${total}) waiting for verification.${noteSuffix}`,
      };
    case 'APPROVER_APPROVAL':
      return {
        eventType: 'VERIFIED_FOR_APPROVAL',
        actionUrl: '/approvals',
        actionLabel: 'Review & Approve',
        title: `[${companyCode}] Reminder: ${count} Bill${s} Pending Approval`,
        body: `${count} verified bill${s} (${total}) waiting for your approval.${noteSuffix}`,
      };
    case 'APPROVER_OTP': {
      const bankLabels = Array.from(
        new Set(
          items
            .map((item) => {
              const bank = Array.isArray(item.source_bank) ? item.source_bank[0] : item.source_bank;
              return (
                bank?.bank_name || bank?.full_name || bank?.short_code || bank?.short_name || ''
              ).trim();
            })
            .filter(Boolean)
        )
      );
      const bankLabel = params.bankName || bankLabels.join(' / ') || 'Bank portal';
      return {
        eventType: 'BANK_OTP_READY',
        actionUrl: '/approvals?tab=APPROVED',
        actionLabel: 'Release Bank OTP',
        title: `[${companyCode}] Ready for Bank OTP (${count} payment${s})`,
        body: `${count} payment${s} (${total}) uploaded to ${bankLabel}. Please release via OTP.${noteSuffix}`,
      };
    }
    case 'ACCOUNTS_OTP_DONE':
      return {
        eventType: 'BANK_OTP_RELEASED',
        actionUrl: '/payments?tab=APPROVED',
        actionLabel: 'Enter UTRs',
        title: `[${companyCode}] Bank Payment Released — Enter UTRs`,
        body: `${senderName} completed Bank OTP release. You can now download UTRs and settle the batch.${noteSuffix}`,
      };
  }
}

/**
 * The single entry point for every manual workflow nudge. It checks that bills are actually
 * waiting at the target stage, then takes the company-wide cooldown slot for that stage
 * before anything is sent.
 */
export async function sendManualAlert(input: {
  companyId: string;
  targetStage: NudgeStage;
  paymentIds?: string[];
  bankName?: string;
  customNote?: string | null;
}): Promise<NudgeResult> {
  const parsed = manualAlertSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message || 'Invalid alert request.' };
  }

  const { companyId, targetStage, bankName } = parsed.data;
  const { user, profile, allowedCompanies } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (!canSendNudge(targetStage, profile.role, profile.is_admin)) {
    return { success: false, error: 'Your role cannot send this alert.' };
  }

  const company = allowedCompanies.find((c) => c.id === companyId);
  if (!company) {
    return { success: false, error: 'You do not have access to this company.' };
  }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { success: false, error: 'Notification service is not configured on the server.' };
  }

  const { itemStatus, targetRole, targetLabel } = NUDGE_STAGE_CONFIG[targetStage];
  const supabase = await createClient();

  let itemsQuery = supabase
    .from('payment_items')
    .select('id, net_payable, source_bank:company_banks(bank_name, full_name, short_code, short_name)')
    .eq('company_id', company.id)
    .eq('status', itemStatus);

  const paymentIds = Array.from(new Set(parsed.data.paymentIds || []));
  if (paymentIds.length > 0) {
    itemsQuery = itemsQuery.in('id', paymentIds);
  }

  const { data: itemRows, error: itemsError } = await itemsQuery;
  if (itemsError) {
    return { success: false, error: 'Could not check pending bills. Please try again.' };
  }

  const items = (itemRows || []) as unknown as PendingItem[];
  if (items.length === 0) {
    return { success: false, error: 'No pending items at this stage to alert about.' };
  }

  const admin = createAdminClient();
  const [profilesRes, accessRes] = await Promise.all([
    admin.from('profiles').select('id, role, is_admin, is_active').eq('is_active', true),
    admin.from('user_company_access').select('user_id').eq('company_id', company.id),
  ]);

  if (profilesRes.error || accessRes.error) {
    return { success: false, error: 'Could not look up recipients. Please try again.' };
  }

  const companyUserIds = new Set((accessRes.data || []).map((row) => row.user_id));
  const candidateIds = (profilesRes.data || [])
    .filter(
      (p) =>
        p.id !== user.id &&
        p.role === targetRole &&
        (p.is_admin || companyUserIds.has(p.id)) &&
        // Administrators are not sent verification chores.
        !(targetStage === 'VERIFIER' && p.is_admin)
    )
    .map((p) => p.id);

  const senderName = profile.full_name || 'A teammate';
  const alert = buildAlert(targetStage, {
    companyCode: (company.code || 'DESK').trim().toUpperCase(),
    senderName,
    items,
    bankName,
    note: (parsed.data.customNote || '').replace(/\s+/g, ' ').trim(),
  });

  const recipientIds = await filterRecipientsForEvent(candidateIds, alert.eventType);
  if (recipientIds.length === 0) {
    return { success: false, error: `No active ${targetLabel} found for this company.` };
  }

  let claim;
  try {
    claim = await claimNudgeSlot(admin, {
      companyId: company.id,
      stage: targetStage,
      senderId: user.id,
      senderName,
    });
  } catch (err) {
    console.warn('[Nudge] Cooldown check failed:', err);
    return { success: false, error: 'Could not send the alert. Please try again.' };
  }

  if (!claim.claimed) {
    return {
      success: false,
      error: 'Alert already sent recently.',
      ...toCooldown(claim.marker, user.id),
    };
  }

  const singleItemId =
    (targetStage === 'VERIFIER' || targetStage === 'APPROVER_APPROVAL') && items.length === 1
      ? items[0].id
      : null;

  const { data: insertedRows, error: insertError } = await admin
    .from('notifications')
    .insert(
      recipientIds.map((recipientId) => ({
        company_id: company.id,
        recipient_user_id: recipientId,
        payment_item_id: singleItemId,
        action_url: alert.actionUrl,
        event_type: alert.eventType,
        title: alert.title,
        body: alert.body,
        is_read: false,
      }))
    )
    .select('id, recipient_user_id');

  if (insertError) {
    await releaseNudgeSlot(admin, claim.marker.id);
    return { success: false, error: 'Could not save the alert. Please try again.' };
  }

  const notificationIdsByUser: Record<string, string> = {};
  for (const row of insertedRows || []) {
    if (row.recipient_user_id && row.id) {
      notificationIdsByUser[row.recipient_user_id] = row.id;
    }
  }

  if (targetStage === 'ACCOUNTS_OTP_DONE') {
    await resolveActionNotifications({
      companyId: company.id,
      eventTypes: ['BANK_OTP_READY'],
      clearAllCompanyForEvents: true,
    });
  }

  await sendPushToUsers(recipientIds, {
    title: alert.title,
    body: alert.body,
    url: alert.actionUrl,
    companyCode: company.code,
    eventType: alert.eventType,
    priority: 'urgent',
    actionLabel: alert.actionLabel,
    paymentItemId: singleItemId,
    notificationIdsByUser,
  });

  return {
    success: true,
    itemCount: items.length,
    notifiedCount: recipientIds.length,
    ...toCooldown(claim.marker, user.id),
  };
}

/** Cooldowns still running for a company, so every user and tab shows the same countdown. */
export async function getNudgeCooldowns(companyId: string): Promise<NudgeCooldownMap> {
  const { user, profile, allowedCompanies } = await getCurrentUserContext();

  if (
    !user ||
    !profile?.is_active ||
    !allowedCompanies.some((c) => c.id === companyId) ||
    !process.env.SUPABASE_SERVICE_ROLE_KEY
  ) {
    return {};
  }

  try {
    const admin = createAdminClient();
    const markers = await Promise.all(
      NUDGE_STAGES.map((stage) => readLatestNudge(admin, companyId, stage))
    );

    const active: NudgeCooldownMap = {};
    NUDGE_STAGES.forEach((stage, index) => {
      const marker = markers[index];
      if (marker && cooldownRemainingSeconds(marker.sentAtMs, Date.now()) > 0) {
        active[stage] = toCooldown(marker, user.id);
      }
    });
    return active;
  } catch (err) {
    console.warn('[Nudge] Could not read cooldowns:', err);
    return {};
  }
}

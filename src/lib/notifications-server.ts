import { createAdminClient } from '@/lib/supabase/admin';
import { sendPushToUsers } from '@/lib/push';
import { formatINR } from '@/lib/format';
import {
  ADMIN_APPROVER_ALLOWED_NOTIFICATION_EVENTS,
  ADMIN_APPROVER_ALLOWED_EVENT_LIST,
  isNotificationAllowedForProfile,
} from '@/lib/notification-allowlist';
import { filterRecipientsForEvent } from '@/lib/notification-allowlist-server';
import type { NotificationEvent } from '@/types/database';

export {
  ADMIN_APPROVER_ALLOWED_NOTIFICATION_EVENTS,
  ADMIN_APPROVER_ALLOWED_EVENT_LIST,
  isNotificationAllowedForProfile,
  filterRecipientsForEvent,
};

export interface DispatchWorkflowNotificationInput {
  companyId: string;
  paymentItemId: string | null;
  eventType: NotificationEvent;
  actorId: string;
  partyName: string;
  netPayable: number;
  reason?: string | null;
  createdById?: string | null;
  createdByIds?: string[];
  customTitle?: string;
  customBody?: string;
}

/**
 * Internal server-side workflow notification dispatcher (NEVER exported as a Server Action).
 * Trigger Matrix:
 *   - SUBMITTED_FOR_VERIFICATION -> active VERIFIER users for companyId (/verify)
 *   - VERIFIED_FOR_APPROVAL      -> active APPROVER users for companyId (/approvals)
 *   - APPROVED                   -> active PREPARER (/payments) and VERIFIER (/tracker) users
 *   - HELD / REJECTED            -> active PREPARER users for companyId (/payments)
 * The acting user is never notified.
 */
export async function dispatchWorkflowNotification(
  input: DispatchWorkflowNotificationInput
): Promise<void> {
  try {
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
      console.warn('[Notifications] SUPABASE_SERVICE_ROLE_KEY missing; skipping workflow notification.');
      return;
    }

    const admin = createAdminClient();

    const [companyRes, profilesRes, accessRes] = await Promise.all([
      admin
        .from('companies')
        .select('code, name')
        .eq('id', input.companyId)
        .maybeSingle(),
      admin
        .from('profiles')
        .select('id, role, is_admin, is_active')
        .eq('is_active', true),
      admin
        .from('user_company_access')
        .select('user_id')
        .eq('company_id', input.companyId),
    ]);

    if (profilesRes.error) {
      console.warn('[Notifications] Profiles query error:', profilesRes.error.message);
    }
    if (accessRes.error) {
      console.warn('[Notifications] Company access query error:', accessRes.error.message);
    }

    const companyCode = companyRes.data?.code || 'DESK';
    const activeProfiles = profilesRes.data || [];
    const companyUserIds = new Set((accessRes.data || []).map((row) => row.user_id));

    const hasCompanyAccess = (p: { id: string; is_admin: boolean }) =>
      p.is_admin || companyUserIds.has(p.id);

    let targetRoles: Array<'VERIFIER' | 'APPROVER' | 'PREPARER'>;
    let targetUrl: string;
    let defaultTitle: string;
    let defaultBody: string;
    let priority: 'urgent' | 'normal' = 'normal';
    let actionLabel = 'Open Desk';
    const formattedAmount = formatINR(input.netPayable);

    const highlightSuffix =
      input.paymentItemId && !input.customTitle
        ? `highlight=${encodeURIComponent(input.paymentItemId)}`
        : '';

    switch (input.eventType) {
      case 'SUBMITTED_FOR_VERIFICATION':
        targetRoles = ['VERIFIER'];
        targetUrl = highlightSuffix ? `/verify?${highlightSuffix}` : '/verify';
        defaultTitle = `[${companyCode}] Pending Verification`;
        defaultBody = `${input.partyName} · ${formattedAmount} submitted for verification.`;
        priority = 'urgent';
        actionLabel = 'Verify Bill';
        break;
      case 'VERIFIED_FOR_APPROVAL':
        targetRoles = ['APPROVER'];
        targetUrl = highlightSuffix ? `/approvals?${highlightSuffix}` : '/approvals';
        defaultTitle = `[${companyCode}] Ready for Approval`;
        defaultBody = `${input.partyName} · ${formattedAmount} verified and awaiting approval.`;
        priority = 'urgent';
        actionLabel = 'Review & Approve';
        break;
      case 'APPROVED':
        targetRoles = ['PREPARER', 'VERIFIER'];
        targetUrl = highlightSuffix
          ? `/payments?tab=APPROVED&${highlightSuffix}`
          : '/payments?tab=APPROVED';
        defaultTitle = `[${companyCode}] Payment Approved — Ready to Pay`;
        defaultBody = `${input.partyName} · ${formattedAmount} approved — Ready to Pay.`;
        priority = 'normal';
        actionLabel = 'Ready to Pay';
        break;
      case 'HELD':
        targetRoles = ['PREPARER'];
        targetUrl = highlightSuffix
          ? `/payments?tab=ON_HOLD&${highlightSuffix}`
          : '/payments?tab=ON_HOLD';
        defaultTitle = `[${companyCode}] Payment Placed on Hold`;
        defaultBody = `${input.partyName} · ${formattedAmount} was placed on hold.`;
        priority = 'normal';
        actionLabel = 'View Held Bill';
        break;
      case 'REJECTED':
        targetRoles = ['PREPARER'];
        targetUrl = highlightSuffix
          ? `/payments?tab=REJECTED&${highlightSuffix}`
          : '/payments?tab=REJECTED';
        defaultTitle = `[${companyCode}] Payment Returned / Rejected`;
        defaultBody = `${input.partyName} · ${formattedAmount} was rejected${input.reason ? `: "${input.reason}"` : '.'
          }`;
        priority = 'urgent';
        actionLabel = 'Fix Returned Bill';
        break;
      default:
        return;
    }

    const title = input.customTitle || defaultTitle;
    const body = input.customBody || defaultBody;

    const rawRecipientIds = activeProfiles
      .filter(
        (p) =>
          p.id !== input.actorId &&
          targetRoles.some((role) => role === p.role) &&
          hasCompanyAccess(p)
      )
      .map((p) => p.id);
    const recipientIds = await filterRecipientsForEvent(
      rawRecipientIds,
      input.eventType
    );
    if (recipientIds.length === 0) {
      return;
    }

    // /payments is Preparer-only, so Verifiers are sent to the live tracker instead.
    const verifierIds = new Set(
      activeProfiles.filter((p) => p.role === 'VERIFIER').map((p) => p.id)
    );
    const urlFor = (recipientId: string) =>
      input.eventType === 'APPROVED' && verifierIds.has(recipientId) ? '/tracker' : targetUrl;

    const rowsToInsert = recipientIds.map((recipientId) => ({
      company_id: input.companyId,
      recipient_user_id: recipientId,
      payment_item_id: input.paymentItemId,
      action_url: urlFor(recipientId),
      event_type: input.eventType,
      title,
      body,
      is_read: false,
    }));

    const { data: insertedRows, error: insertError } = await admin
      .from('notifications')
      .insert(rowsToInsert)
      .select('id, recipient_user_id');

    if (insertError) {
      console.warn('[Notifications] Insert error:', insertError.message);
    }

    const notificationIdsByUser: Record<string, string> = {};
    for (const row of insertedRows || []) {
      if (row.recipient_user_id && row.id) {
        notificationIdsByUser[row.recipient_user_id] = row.id;
      }
    }

    const pushTag = input.paymentItemId
      ? `pd-${input.eventType.toLowerCase()}-${input.paymentItemId}`
      : undefined;

    // One push per destination URL, sent together.
    await Promise.allSettled(
      Array.from(new Set(recipientIds.map(urlFor))).map((url) =>
        sendPushToUsers(
          recipientIds.filter((id) => urlFor(id) === url),
          {
            title,
            body,
            url,
            companyCode: companyRes.data?.code || undefined,
            eventType: input.eventType,
            priority,
            actionLabel: url === '/tracker' ? 'View Status' : actionLabel,
            tag: pushTag,
            paymentItemId: input.paymentItemId,
            notificationIdsByUser,
          }
        )
      )
    );
  } catch (err) {
    console.warn('[Notifications] Non-blocking dispatch failed:', err);
  }
}

/**
 * Internal server-side vendor account request notification dispatcher.
 * Strictly notifies ONLY the next-action recipient(s):
 *   - VENDOR_REQUEST_SUBMITTED -> active VERIFIER users for companyId (/verify?section=vendors)
 *   - VENDOR_REQUEST_VERIFIED  -> active APPROVER users for companyId (/approvals?section=vendors)
 *   - VENDOR_REQUEST_APPROVED  -> active PREPARER users for companyId (/vendors?tab=approvals)
 *   - VENDOR_REQUEST_REJECTED  -> strictly original creator (createdById) (/vendors?tab=approvals)
 */
export async function dispatchVendorRequestNotification(params: {
  companyId: string;
  vendorRequestId: string;
  eventType:
    | 'VENDOR_REQUEST_SUBMITTED'
    | 'VENDOR_REQUEST_VERIFIED'
    | 'VENDOR_REQUEST_APPROVED'
    | 'VENDOR_REQUEST_REJECTED';
  actorId: string;
  partyName: string;
  ifscCode: string;
  reason?: string | null;
  createdById?: string | null;
}): Promise<void> {
  try {
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
      console.warn('[Notifications] SUPABASE_SERVICE_ROLE_KEY missing; skipping vendor request notification.');
      return;
    }

    const admin = createAdminClient();
    const [companyRes, profilesRes, accessRes] = await Promise.all([
      admin
        .from('companies')
        .select('code, name')
        .eq('id', params.companyId)
        .maybeSingle(),
      admin
        .from('profiles')
        .select('id, role, is_admin, is_active')
        .eq('is_active', true),
      admin
        .from('user_company_access')
        .select('user_id')
        .eq('company_id', params.companyId),
    ]);

    if (profilesRes.error) {
      console.warn('[Notifications] Profiles query error:', profilesRes.error.message);
    }
    if (accessRes.error) {
      console.warn('[Notifications] Company access query error:', accessRes.error.message);
    }

    const companyCode = companyRes.data?.code || 'DESK';
    const activeProfiles = profilesRes.data || [];
    const companyUserIds = new Set((accessRes.data || []).map((row) => row.user_id));

    const hasCompanyAccess = (p: { id: string; is_admin: boolean }) =>
      p.is_admin || companyUserIds.has(p.id);

    const encodedId = encodeURIComponent(params.vendorRequestId);
    let targetUrl: string;
    let title: string;
    let body: string;
    let actionLabel: string;
    let recipientIds: string[] = [];

    switch (params.eventType) {
      case 'VENDOR_REQUEST_SUBMITTED':
        targetUrl = `/verify?section=vendors&highlight=${encodedId}`;
        title = `[${companyCode}] New Vendor Account Request`;
        body = `${params.partyName} (${params.ifscCode}) submitted for bank detail verification.`;
        actionLabel = 'Verify Vendor';
        recipientIds = activeProfiles
          .filter((p) => p.id !== params.actorId && p.role === 'VERIFIER' && hasCompanyAccess(p))
          .map((p) => p.id);
        break;
      case 'VENDOR_REQUEST_VERIFIED':
        targetUrl = `/approvals?section=vendors&highlight=${encodedId}`;
        title = `[${companyCode}] Vendor Account Pending Approval`;
        body = `${params.partyName} (${params.ifscCode}) verified and awaiting Owner approval.`;
        actionLabel = 'Approve Vendor';
        recipientIds = activeProfiles
          .filter((p) => p.id !== params.actorId && p.role === 'APPROVER' && hasCompanyAccess(p))
          .map((p) => p.id);
        break;
      case 'VENDOR_REQUEST_APPROVED':
        targetUrl = `/vendors?tab=approvals&highlight=${encodedId}`;
        title = `[${companyCode}] Vendor Approved — Create in Bank`;
        body = `${params.partyName} (${params.ifscCode}) — Vendor account approved by Owner — create beneficiary in bank & mark created.`;
        actionLabel = 'Create & Activate';
        recipientIds = activeProfiles
          .filter((p) => p.id !== params.actorId && p.role === 'PREPARER' && hasCompanyAccess(p))
          .map((p) => p.id);
        break;
      case 'VENDOR_REQUEST_REJECTED':
        targetUrl = `/vendors?tab=approvals&highlight=${encodedId}`;
        title = `[${companyCode}] Vendor Account Request Returned`;
        body = `${params.partyName} (${params.ifscCode}) was rejected${
          params.reason ? `: "${params.reason}"` : '.'
        }`;
        actionLabel = 'Fix & Resubmit';
        if (params.createdById && params.createdById !== params.actorId) {
          recipientIds = activeProfiles
            .filter((p) => p.id === params.createdById && hasCompanyAccess(p))
            .map((p) => p.id);
        }
        break;
    }

    const filteredRecipientIds = await filterRecipientsForEvent(
      recipientIds,
      params.eventType
    );
    if (filteredRecipientIds.length === 0) {
      return;
    }

    const rowsToInsert = filteredRecipientIds.map((recipientId) => ({
      company_id: params.companyId,
      recipient_user_id: recipientId,
      payment_item_id: null,
      payment_request_id: null,
      vendor_request_id: params.vendorRequestId,
      action_url: targetUrl,
      event_type: params.eventType,
      title,
      body,
      is_read: false,
    }));

    const { data: insertedRows, error: insertError } = await admin
      .from('notifications')
      .insert(rowsToInsert)
      .select('id, recipient_user_id');

    if (insertError) {
      console.warn('[Notifications] Vendor request insert error:', insertError.message);
    }

    const notificationIdsByUser: Record<string, string> = {};
    for (const row of insertedRows || []) {
      if (row.recipient_user_id && row.id) {
        notificationIdsByUser[row.recipient_user_id] = row.id;
      }
    }

    const pushTag = `pd-${params.eventType.toLowerCase()}-${params.vendorRequestId}`;

    await sendPushToUsers(filteredRecipientIds, {
      title,
      body,
      url: targetUrl,
      companyCode: companyRes.data?.code || undefined,
      eventType: params.eventType,
      priority: 'urgent',
      actionLabel,
      tag: pushTag,
      vendorRequestId: params.vendorRequestId,
      notificationIdsByUser,
    });
  } catch (err) {
    console.warn('[Notifications] Non-blocking vendor request dispatch failed:', err);
  }
}

/**
 * Automatically marks pending workflow notifications as read when the underlying
 * action is completed directly in the app without clicking the notification first.
 * Non-blocking: logs warnings without ever failing parent financial transitions.
 */
export async function resolveActionNotifications(params: {
  companyId: string;
  eventTypes: NotificationEvent[];
  paymentItemIds?: string[];
  paymentRequestIds?: string[];
  vendorRequestIds?: string[];
  onlyStageLevelNullItem?: boolean;
  clearAllCompanyForEvents?: boolean;
  actionUrlContains?: string;
}): Promise<void> {
  try {
    if (
      !process.env.SUPABASE_SERVICE_ROLE_KEY ||
      !params.companyId ||
      params.eventTypes.length === 0
    ) {
      return;
    }

    const admin = createAdminClient();
    const cleanItemIds = Array.from(
      new Set((params.paymentItemIds || []).filter(Boolean))
    );
    const cleanRequestIds = Array.from(
      new Set((params.paymentRequestIds || []).filter(Boolean))
    );
    const cleanVendorRequestIds = Array.from(
      new Set((params.vendorRequestIds || []).filter(Boolean))
    );
    const urlFragment = (params.actionUrlContains || '').trim();

    let query = admin
      .from('notifications')
      .update({ is_read: true })
      .eq('company_id', params.companyId)
      .eq('is_read', false)
      .in('event_type', params.eventTypes);

    if (cleanItemIds.length > 0) {
      query = query.in('payment_item_id', cleanItemIds);
    } else if (cleanRequestIds.length > 0) {
      query = query.in('payment_request_id', cleanRequestIds);
    } else if (cleanVendorRequestIds.length > 0) {
      query = query.in('vendor_request_id', cleanVendorRequestIds);
    } else if (urlFragment) {
      query = query.ilike('action_url', `%${urlFragment}%`);
    } else if (params.onlyStageLevelNullItem === true) {
      query = query.is('payment_item_id', null);
    } else if (params.clearAllCompanyForEvents === true) {
      // Clears all matching unread event_type rows for params.companyId
    } else {
      return;
    }

    const { error } = await query;
    if (error) {
      console.warn('[Notifications] Non-blocking resolution failed:', error.message);
    }
  } catch (err) {
    console.warn('[Notifications] Non-blocking resolution failed:', err);
  }
}

export type ResolvablePaymentStage =
  | 'PENDING_VERIFICATION'
  | 'PENDING_APPROVAL'
  | 'APPROVED';

/**
 * Checks whether any payment_items remain in `stage` for `companyId` using the
 * service-role admin client (so RLS never skews counts or blocks resolving notifications
 * across affected users). When the queue reaches 0, marks unread stage-level nudge
 * notifications (`payment_item_id IS NULL`) for that stage/company as read.
 */
export async function resolveStageNotificationsIfQueueEmpty(params: {
  companyId: string;
  stage: ResolvablePaymentStage;
}): Promise<void> {
  try {
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !params.companyId) {
      return;
    }

    const admin = createAdminClient();
    const { count, error } = await admin
      .from('payment_items')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', params.companyId)
      .eq('status', params.stage);

    if (error) {
      console.warn(
        `[Notifications] Stage count check failed for ${params.stage}:`,
        error.message
      );
      return;
    }

    if (count !== 0) {
      return;
    }

    switch (params.stage) {
      case 'PENDING_VERIFICATION':
        await resolveActionNotifications({
          companyId: params.companyId,
          eventTypes: ['SUBMITTED_FOR_VERIFICATION'],
          onlyStageLevelNullItem: true,
        });
        break;
      case 'PENDING_APPROVAL':
        await resolveActionNotifications({
          companyId: params.companyId,
          eventTypes: ['VERIFIED_FOR_APPROVAL'],
          onlyStageLevelNullItem: true,
        });
        break;
      case 'APPROVED':
        await Promise.all([
          resolveActionNotifications({
            companyId: params.companyId,
            eventTypes: ['BANK_OTP_READY', 'BANK_OTP_RELEASED'],
            clearAllCompanyForEvents: true,
          }),
          resolveActionNotifications({
            companyId: params.companyId,
            eventTypes: ['APPROVED'],
            onlyStageLevelNullItem: true,
          }),
        ]);
        break;
    }
  } catch (err) {
    console.warn(
      `[Notifications] Non-blocking stage queue cleanup failed for ${params.stage}:`,
      err
    );
  }
}

'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getCurrentUserContext } from '@/lib/auth';
import { resolveBankNameFromIfsc } from '@/lib/bank-names';
import {
  vendorAccountRequestSchema,
  rejectVendorAccountRequestSchema,
  markVendorAccountCreatedSchema,
  type VendorAccountRequestInput,
  type RejectVendorAccountRequestInput,
  type MarkVendorAccountCreatedInput,
} from '@/lib/validators';
import {
  dispatchVendorRequestNotification,
  resolveActionNotifications,
} from '@/lib/notifications-server';
import type { ActionResult, Vendor, VendorAccountRequest } from '@/types/database';

const uuidSchema = z.string().uuid('Valid ID is required.');

const VENDOR_REQUEST_SELECT = `
  *,
  creator:profiles!created_by(id, full_name, role),
  verifier:profiles!verified_by(id, full_name, role),
  approver:profiles!approved_by(id, full_name, role),
  rejecter:profiles!rejected_by(id, full_name, role),
  account_creator:profiles!account_created_by(id, full_name, role),
  created_vendor:vendors!created_vendor_id(*)
`;

function normalizeAccountKey(val: string | null | undefined): string {
  return (val || '').replace(/[\s-]+/g, '').trim().toUpperCase();
}

function normalizePartyKey(val: string | null | undefined): string {
  return (val || '').trim().toLowerCase();
}

function cleanAccountNumber(val: string): string {
  return val.replace(/[\s-]+/g, '').trim();
}

function formatStatusLabel(status: string): string {
  switch (status) {
    case 'PENDING_VERIFICATION':
      return 'Pending Verification';
    case 'PENDING_APPROVAL':
      return 'Pending Approval';
    case 'APPROVED':
      return 'Approved (awaiting bank creation)';
    default:
      return status;
  }
}

function revalidateWorkflowPaths() {
  revalidatePath('/vendors');
  revalidatePath('/verify');
  revalidatePath('/approvals');
  revalidatePath('/payments');
  revalidatePath('/', 'layout');
}

async function writeVendorRequestAuditLog(params: {
  companyId: string;
  recordId: string;
  action: string;
  actorId: string;
  oldData?: Record<string, unknown> | null;
  newData?: Record<string, unknown> | null;
}) {
  try {
    const db = process.env.SUPABASE_SERVICE_ROLE_KEY
      ? createAdminClient()
      : await createClient();

    await db.from('audit_logs').insert({
      table_name: 'vendor_account_requests',
      record_id: params.recordId,
      company_id: params.companyId,
      action: params.action,
      old_data: params.oldData ?? null,
      new_data: params.newData ?? null,
      changed_by: params.actorId,
    });
  } catch (err) {
    console.warn('[VendorRequests] Non-blocking audit log error:', err);
  }
}

async function checkDuplicateVendorOrOpenRequest(params: {
  companyId: string;
  companyName: string;
  partyName: string;
  accountNumber: string;
  excludeRequestId?: string;
}): Promise<{ duplicateError: string | null }> {
  const supabase = await createClient();
  const targetPartyKey = normalizePartyKey(params.partyName);
  const targetAccKey = normalizeAccountKey(params.accountNumber);

  let openReqQuery = supabase
    .from('vendor_account_requests')
    .select('id, party_name, account_number, status')
    .eq('company_id', params.companyId)
    .in('status', ['PENDING_VERIFICATION', 'PENDING_APPROVAL', 'APPROVED']);

  if (params.excludeRequestId) {
    openReqQuery = openReqQuery.neq('id', params.excludeRequestId);
  }

  const [vendorsRes, openReqRes] = await Promise.all([
    supabase
      .from('vendors')
      .select('id, party_name, name, account_number, bank_account_no, is_active')
      .eq('company_id', params.companyId),
    openReqQuery,
  ]);

  if (vendorsRes.error) {
    return {
      duplicateError: vendorsRes.error.message || 'Failed to check existing vendors.',
    };
  }
  if (openReqRes.error) {
    return {
      duplicateError: openReqRes.error.message || 'Failed to check pending vendor requests.',
    };
  }

  for (const v of vendorsRes.data || []) {
    const vParty = (v.party_name || v.name || '').trim();
    const vAcc = v.account_number || v.bank_account_no || '';

    if (normalizePartyKey(vParty) === targetPartyKey) {
      if (v.is_active) {
        return {
          duplicateError: `Vendor "${vParty}" already exists in ${params.companyName}'s Vendor Directory.`,
        };
      }
      return {
        duplicateError: `Vendor "${vParty}" already exists in ${params.companyName}'s Vendor Directory (currently inactive). Enable it instead of creating a duplicate.`,
      };
    }

    if (v.is_active && targetAccKey && normalizeAccountKey(vAcc) === targetAccKey) {
      return {
        duplicateError: `Account number ${params.accountNumber} is already registered under active vendor "${vParty}" in ${params.companyName}.`,
      };
    }
  }

  for (const r of openReqRes.data || []) {
    if (normalizePartyKey(r.party_name) === targetPartyKey) {
      return {
        duplicateError: `A vendor request for "${r.party_name}" is already open (${formatStatusLabel(r.status)}).`,
      };
    }
    if (targetAccKey && normalizeAccountKey(r.account_number) === targetAccKey) {
      return {
        duplicateError: `Account number ${params.accountNumber} already has an open request for "${r.party_name}" (${formatStatusLabel(r.status)}).`,
      };
    }
  }

  return { duplicateError: null };
}

/**
 * 1. Create / Submit a new Vendor Account Creation Request
 * - PREPARER -> PENDING_VERIFICATION -> notifies active VERIFIER users
 * - VERIFIER -> PENDING_APPROVAL (auto-verified) -> notifies active APPROVER users
 * - Admin (is_admin) -> PENDING_VERIFICATION (or PENDING_APPROVAL if role === 'VERIFIER')
 */
export async function createVendorAccountRequest(
  input: VendorAccountRequestInput
): Promise<ActionResult<VendorAccountRequest>> {
  const { user, profile, activeCompany } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (profile.role !== 'PREPARER' && profile.role !== 'VERIFIER' && !profile.is_admin) {
    return {
      success: false,
      error: 'Only an Accounts Preparer, Verifier, or Admin can submit vendor account requests.',
    };
  }

  if (!activeCompany) {
    return { success: false, error: 'Active company workspace could not be determined.' };
  }

  const parsed = vendorAccountRequestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid vendor account details.',
    };
  }

  const partyName = parsed.data.party_name.trim();
  const beneficiaryName = parsed.data.beneficiary_name.trim();
  const accountNumber = cleanAccountNumber(parsed.data.account_number);
  const ifscCode = parsed.data.ifsc_code.trim().toUpperCase();
  const bankName = resolveBankNameFromIfsc(ifscCode, parsed.data.bank_name) || null;
  const whatsappNumber = parsed.data.whatsapp_number?.replace(/[\s-]+/g, '').trim() || null;
  const remarks = parsed.data.remarks?.trim() || null;

  const { duplicateError } = await checkDuplicateVendorOrOpenRequest({
    companyId: activeCompany.id,
    companyName: activeCompany.name,
    partyName,
    accountNumber,
  });

  if (duplicateError) {
    return { success: false, error: duplicateError };
  }

  const nowIso = new Date().toISOString();
  const isDirectVerifier = profile.role === 'VERIFIER';
  const initialStatus = isDirectVerifier ? 'PENDING_APPROVAL' : 'PENDING_VERIFICATION';

  const supabase = await createClient();
  const { data: created, error: insertError } = await supabase
    .from('vendor_account_requests')
    .insert({
      company_id: activeCompany.id,
      party_name: partyName,
      beneficiary_name: beneficiaryName,
      account_number: accountNumber,
      ifsc_code: ifscCode,
      bank_name: bankName,
      whatsapp_number: whatsappNumber,
      remarks,
      status: initialStatus,
      created_by: user.id,
      submitted_at: nowIso,
      verified_by: isDirectVerifier ? user.id : null,
      verified_at: isDirectVerifier ? nowIso : null,
    })
    .select(VENDOR_REQUEST_SELECT)
    .single();

  if (insertError || !created) {
    return {
      success: false,
      error: insertError?.message || 'Failed to submit vendor account request.',
    };
  }

  await writeVendorRequestAuditLog({
    companyId: activeCompany.id,
    recordId: created.id,
    action: isDirectVerifier ? 'VENDOR_REQUEST_SUBMITTED_VERIFIED' : 'VENDOR_REQUEST_SUBMITTED',
    actorId: user.id,
    newData: {
      status: initialStatus,
      party_name: partyName,
      beneficiary_name: beneficiaryName,
      ifsc_code: ifscCode,
    },
  });

  await dispatchVendorRequestNotification({
    companyId: activeCompany.id,
    vendorRequestId: created.id,
    eventType: isDirectVerifier ? 'VENDOR_REQUEST_VERIFIED' : 'VENDOR_REQUEST_SUBMITTED',
    actorId: user.id,
    partyName,
    ifscCode,
  });

  revalidateWorkflowPaths();
  return { success: true, data: created as unknown as VendorAccountRequest };
}

/**
 * 2. Edit & Resubmit a REJECTED Vendor Account Request
 * Allowed strictly for original creator (created_by) or is_admin.
 */
export async function resubmitVendorAccountRequest(
  requestId: string,
  input: VendorAccountRequestInput
): Promise<ActionResult<VendorAccountRequest>> {
  const { user, profile, activeCompany } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (!activeCompany) {
    return { success: false, error: 'Active company workspace could not be determined.' };
  }

  const parsedId = uuidSchema.safeParse(requestId);
  if (!parsedId.success) {
    return { success: false, error: 'Invalid vendor request ID.' };
  }

  const parsed = vendorAccountRequestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid vendor account details.',
    };
  }

  const supabase = await createClient();
  const { data: existing, error: fetchError } = await supabase
    .from('vendor_account_requests')
    .select('id, company_id, status, created_by')
    .eq('id', parsedId.data)
    .eq('company_id', activeCompany.id)
    .single();

  if (fetchError || !existing) {
    return { success: false, error: 'Vendor account request not found in active company.' };
  }

  if (existing.status !== 'REJECTED') {
    return {
      success: false,
      error: `Only rejected requests can be edited and resubmitted (current status: ${existing.status}).`,
    };
  }

  if (existing.created_by !== user.id && !profile.is_admin) {
    return {
      success: false,
      error: 'Only the original requester or an Administrator can edit and resubmit this request.',
    };
  }

  const partyName = parsed.data.party_name.trim();
  const beneficiaryName = parsed.data.beneficiary_name.trim();
  const accountNumber = cleanAccountNumber(parsed.data.account_number);
  const ifscCode = parsed.data.ifsc_code.trim().toUpperCase();
  const bankName = resolveBankNameFromIfsc(ifscCode, parsed.data.bank_name) || null;
  const whatsappNumber = parsed.data.whatsapp_number?.replace(/[\s-]+/g, '').trim() || null;
  const remarks = parsed.data.remarks?.trim() || null;

  const { duplicateError } = await checkDuplicateVendorOrOpenRequest({
    companyId: activeCompany.id,
    companyName: activeCompany.name,
    partyName,
    accountNumber,
    excludeRequestId: existing.id,
  });

  if (duplicateError) {
    return { success: false, error: duplicateError };
  }

  const nowIso = new Date().toISOString();
  const isDirectVerifier = profile.role === 'VERIFIER';
  const nextStatus = isDirectVerifier ? 'PENDING_APPROVAL' : 'PENDING_VERIFICATION';

  const { data: updated, error: updateError } = await supabase
    .from('vendor_account_requests')
    .update({
      party_name: partyName,
      beneficiary_name: beneficiaryName,
      account_number: accountNumber,
      ifsc_code: ifscCode,
      bank_name: bankName,
      whatsapp_number: whatsappNumber,
      remarks,
      status: nextStatus,
      submitted_at: nowIso,
      verified_by: isDirectVerifier ? user.id : null,
      verified_at: isDirectVerifier ? nowIso : null,
      rejected_by: null,
      rejected_at: null,
      rejection_reason: null,
    })
    .eq('id', existing.id)
    .eq('company_id', activeCompany.id)
    .eq('status', 'REJECTED')
    .select(VENDOR_REQUEST_SELECT)
    .single();

  if (updateError || !updated) {
    return {
      success: false,
      error: updateError?.message || 'Failed to resubmit vendor account request.',
    };
  }

  await resolveActionNotifications({
    companyId: activeCompany.id,
    eventTypes: ['VENDOR_REQUEST_REJECTED'],
    vendorRequestIds: [existing.id],
  });

  await writeVendorRequestAuditLog({
    companyId: activeCompany.id,
    recordId: existing.id,
    action: 'VENDOR_REQUEST_RESUBMITTED',
    actorId: user.id,
    oldData: { status: 'REJECTED' },
    newData: {
      status: nextStatus,
      party_name: partyName,
      beneficiary_name: beneficiaryName,
      ifsc_code: ifscCode,
    },
  });

  await dispatchVendorRequestNotification({
    companyId: activeCompany.id,
    vendorRequestId: existing.id,
    eventType: isDirectVerifier ? 'VENDOR_REQUEST_VERIFIED' : 'VENDOR_REQUEST_SUBMITTED',
    actorId: user.id,
    partyName,
    ifscCode,
  });

  revalidateWorkflowPaths();
  return { success: true, data: updated as unknown as VendorAccountRequest };
}

/**
 * 3. Verify & Forward Vendor Account Request (PENDING_VERIFICATION -> PENDING_APPROVAL)
 * Allowed strictly for VERIFIER or is_admin.
 */
export async function verifyVendorAccountRequest(
  requestId: string
): Promise<ActionResult<VendorAccountRequest>> {
  const { user, profile, activeCompany } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (profile.role !== 'VERIFIER' && !profile.is_admin) {
    return {
      success: false,
      error: 'Only a Verifier or Admin can verify vendor account requests.',
    };
  }

  if (!activeCompany) {
    return { success: false, error: 'Active company workspace could not be determined.' };
  }

  const parsedId = uuidSchema.safeParse(requestId);
  if (!parsedId.success) {
    return { success: false, error: 'Invalid vendor request ID.' };
  }

  const supabase = await createClient();
  const { data: existing, error: fetchError } = await supabase
    .from('vendor_account_requests')
    .select('id, status, party_name, ifsc_code')
    .eq('id', parsedId.data)
    .eq('company_id', activeCompany.id)
    .single();

  if (fetchError || !existing) {
    return { success: false, error: 'Vendor account request not found.' };
  }

  if (existing.status !== 'PENDING_VERIFICATION') {
    return {
      success: false,
      error: `Request cannot be verified in "${existing.status}" status.`,
    };
  }

  const nowIso = new Date().toISOString();
  const { data: updated, error: updateError } = await supabase
    .from('vendor_account_requests')
    .update({
      status: 'PENDING_APPROVAL',
      verified_by: user.id,
      verified_at: nowIso,
    })
    .eq('id', existing.id)
    .eq('company_id', activeCompany.id)
    .eq('status', 'PENDING_VERIFICATION')
    .select(VENDOR_REQUEST_SELECT)
    .single();

  if (updateError || !updated) {
    return {
      success: false,
      error: updateError?.message || 'Failed to verify vendor account request.',
    };
  }

  await resolveActionNotifications({
    companyId: activeCompany.id,
    eventTypes: ['VENDOR_REQUEST_SUBMITTED'],
    vendorRequestIds: [existing.id],
  });

  await writeVendorRequestAuditLog({
    companyId: activeCompany.id,
    recordId: existing.id,
    action: 'VENDOR_REQUEST_VERIFIED',
    actorId: user.id,
    oldData: { status: 'PENDING_VERIFICATION' },
    newData: { status: 'PENDING_APPROVAL', party_name: existing.party_name },
  });

  await dispatchVendorRequestNotification({
    companyId: activeCompany.id,
    vendorRequestId: existing.id,
    eventType: 'VENDOR_REQUEST_VERIFIED',
    actorId: user.id,
    partyName: existing.party_name,
    ifscCode: existing.ifsc_code,
  });

  revalidateWorkflowPaths();
  return { success: true, data: updated as unknown as VendorAccountRequest };
}

/**
 * 4. Owner / Approver Approval (PENDING_APPROVAL or PENDING_VERIFICATION override -> APPROVED)
 * Allowed strictly for APPROVER or is_admin.
 */
export async function approveVendorAccountRequest(
  requestId: string
): Promise<ActionResult<VendorAccountRequest>> {
  const { user, profile, activeCompany } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (profile.role !== 'APPROVER' && !profile.is_admin) {
    return {
      success: false,
      error: 'Only an Owner / Approver or Admin can approve vendor account requests.',
    };
  }

  if (!activeCompany) {
    return { success: false, error: 'Active company workspace could not be determined.' };
  }

  const parsedId = uuidSchema.safeParse(requestId);
  if (!parsedId.success) {
    return { success: false, error: 'Invalid vendor request ID.' };
  }

  const supabase = await createClient();
  const { data: existing, error: fetchError } = await supabase
    .from('vendor_account_requests')
    .select('id, status, party_name, ifsc_code')
    .eq('id', parsedId.data)
    .eq('company_id', activeCompany.id)
    .single();

  if (fetchError || !existing) {
    return { success: false, error: 'Vendor account request not found.' };
  }

  if (existing.status !== 'PENDING_APPROVAL' && existing.status !== 'PENDING_VERIFICATION') {
    return {
      success: false,
      error: `Request cannot be approved in "${existing.status}" status.`,
    };
  }

  const nowIso = new Date().toISOString();
  const { data: updated, error: updateError } = await supabase
    .from('vendor_account_requests')
    .update({
      status: 'APPROVED',
      approved_by: user.id,
      approved_at: nowIso,
    })
    .eq('id', existing.id)
    .eq('company_id', activeCompany.id)
    .in('status', ['PENDING_APPROVAL', 'PENDING_VERIFICATION'])
    .select(VENDOR_REQUEST_SELECT)
    .single();

  if (updateError || !updated) {
    return {
      success: false,
      error: updateError?.message || 'Failed to approve vendor account request.',
    };
  }

  await resolveActionNotifications({
    companyId: activeCompany.id,
    eventTypes: ['VENDOR_REQUEST_VERIFIED', 'VENDOR_REQUEST_SUBMITTED'],
    vendorRequestIds: [existing.id],
  });

  await writeVendorRequestAuditLog({
    companyId: activeCompany.id,
    recordId: existing.id,
    action: 'VENDOR_REQUEST_APPROVED',
    actorId: user.id,
    oldData: { status: existing.status },
    newData: { status: 'APPROVED', party_name: existing.party_name },
  });

  await dispatchVendorRequestNotification({
    companyId: activeCompany.id,
    vendorRequestId: existing.id,
    eventType: 'VENDOR_REQUEST_APPROVED',
    actorId: user.id,
    partyName: existing.party_name,
    ifscCode: existing.ifsc_code,
  });

  revalidateWorkflowPaths();
  return { success: true, data: updated as unknown as VendorAccountRequest };
}

/**
 * 5. Return / Reject Vendor Account Request
 * - From PENDING_VERIFICATION: VERIFIER, APPROVER, or is_admin
 * - From PENDING_APPROVAL: APPROVER or is_admin
 * Strictly notifies ONLY original creator (created_by) if active & !== user.id.
 */
export async function rejectVendorAccountRequest(
  input: RejectVendorAccountRequestInput
): Promise<ActionResult<VendorAccountRequest>> {
  const { user, profile, activeCompany } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (!activeCompany) {
    return { success: false, error: 'Active company workspace could not be determined.' };
  }

  const parsed = rejectVendorAccountRequestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'A valid rejection reason is required.',
    };
  }

  const supabase = await createClient();
  const { data: existing, error: fetchError } = await supabase
    .from('vendor_account_requests')
    .select('id, status, party_name, ifsc_code, created_by')
    .eq('id', parsed.data.request_id)
    .eq('company_id', activeCompany.id)
    .single();

  if (fetchError || !existing) {
    return { success: false, error: 'Vendor account request not found.' };
  }

  if (existing.status === 'PENDING_VERIFICATION') {
    if (profile.role !== 'VERIFIER' && profile.role !== 'APPROVER' && !profile.is_admin) {
      return {
        success: false,
        error: 'Only a Verifier, Approver, or Admin can return pending verification requests.',
      };
    }
  } else if (existing.status === 'PENDING_APPROVAL') {
    if (profile.role !== 'APPROVER' && !profile.is_admin) {
      return {
        success: false,
        error: 'Only an Owner / Approver or Admin can reject requests awaiting approval.',
      };
    }
  } else {
    return {
      success: false,
      error: `Request cannot be rejected in "${existing.status}" status.`,
    };
  }

  const reason = parsed.data.rejection_reason.trim();
  const nowIso = new Date().toISOString();

  const { data: updated, error: updateError } = await supabase
    .from('vendor_account_requests')
    .update({
      status: 'REJECTED',
      rejected_by: user.id,
      rejected_at: nowIso,
      rejection_reason: reason,
    })
    .eq('id', existing.id)
    .eq('company_id', activeCompany.id)
    .eq('status', existing.status)
    .select(VENDOR_REQUEST_SELECT)
    .single();

  if (updateError || !updated) {
    return {
      success: false,
      error: updateError?.message || 'Failed to reject vendor account request.',
    };
  }

  await resolveActionNotifications({
    companyId: activeCompany.id,
    eventTypes: ['VENDOR_REQUEST_SUBMITTED', 'VENDOR_REQUEST_VERIFIED'],
    vendorRequestIds: [existing.id],
  });

  await writeVendorRequestAuditLog({
    companyId: activeCompany.id,
    recordId: existing.id,
    action: 'VENDOR_REQUEST_REJECTED',
    actorId: user.id,
    oldData: { status: existing.status },
    newData: {
      status: 'REJECTED',
      rejection_reason: reason,
      party_name: existing.party_name,
    },
  });

  await dispatchVendorRequestNotification({
    companyId: activeCompany.id,
    vendorRequestId: existing.id,
    eventType: 'VENDOR_REQUEST_REJECTED',
    actorId: user.id,
    partyName: existing.party_name,
    ifscCode: existing.ifsc_code,
    reason,
    createdById: existing.created_by,
  });

  revalidateWorkflowPaths();
  return { success: true, data: updated as unknown as VendorAccountRequest };
}

/**
 * 6. Mark Vendor Account Created in Bank & Activate in Vendor Directory (APPROVED -> CREATED)
 * Allowed strictly for PREPARER, VERIFIER, or is_admin.
 * Atomically checks/inserts public.vendors, updates request to CREATED, logs audit,
 * and auto-clears VENDOR_REQUEST_APPROVED notifications with zero passive spam.
 */
export async function markVendorAccountCreated(
  input: MarkVendorAccountCreatedInput
): Promise<ActionResult<{ request: VendorAccountRequest; vendor: Vendor }>> {
  const { user, profile, activeCompany } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (profile.role !== 'PREPARER' && profile.role !== 'VERIFIER' && !profile.is_admin) {
    return {
      success: false,
      error: 'Only an Accounts Preparer, Verifier, or Admin can mark vendor accounts as created.',
    };
  }

  if (!activeCompany) {
    return { success: false, error: 'Active company workspace could not be determined.' };
  }

  const parsed = markVendorAccountCreatedSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid confirmation details.',
    };
  }

  const supabase = await createClient();
  const { data: existingReq, error: fetchError } = await supabase
    .from('vendor_account_requests')
    .select('*')
    .eq('id', parsed.data.request_id)
    .eq('company_id', activeCompany.id)
    .single();

  if (fetchError || !existingReq) {
    return { success: false, error: 'Vendor account request not found.' };
  }

  if (existingReq.status !== 'APPROVED') {
    return {
      success: false,
      error:
        existingReq.status === 'CREATED'
          ? 'This vendor account has already been marked created and activated.'
          : `Request must be Approved by Owner before marking created (current status: ${existingReq.status}).`,
    };
  }

  const bankBeneficiaryCode = parsed.data.bank_beneficiary_code?.trim() || null;
  const reqRemarks = existingReq.remarks?.trim() || null;
  const combinedRemarks =
    bankBeneficiaryCode && reqRemarks
      ? `Bank Code: ${bankBeneficiaryCode} | ${reqRemarks}`
      : bankBeneficiaryCode
        ? `Bank Code: ${bankBeneficiaryCode}`
        : reqRemarks;

  const targetPartyKey = normalizePartyKey(existingReq.party_name);
  const targetAccKey = normalizeAccountKey(existingReq.account_number);

  // 1. Check if matching vendor already exists in public.vendors for company_id
  const { data: companyVendors, error: vendorsFetchErr } = await supabase
    .from('vendors')
    .select('*')
    .eq('company_id', activeCompany.id);

  if (vendorsFetchErr) {
    return {
      success: false,
      error: vendorsFetchErr.message || 'Failed to check existing vendor directory.',
    };
  }

  let targetVendor = (companyVendors || []).find((v) => {
    const vPartyKey = normalizePartyKey(v.party_name || v.name);
    const vAccKey = normalizeAccountKey(v.account_number || v.bank_account_no);
    return vPartyKey === targetPartyKey || (Boolean(targetAccKey) && vAccKey === targetAccKey);
  }) as Vendor | undefined;

  const nowIso = new Date().toISOString();

  // 2. Insert new active vendor if not found
  if (!targetVendor) {
    const cleanAcc = cleanAccountNumber(existingReq.account_number);
    const cleanIfsc = existingReq.ifsc_code.trim().toUpperCase();
    const resolvedBankName =
      resolveBankNameFromIfsc(cleanIfsc, existingReq.bank_name) || null;

    const { data: insertedVendor, error: vendorInsertError } = await supabase
      .from('vendors')
      .insert({
        company_id: activeCompany.id,
        party_name: existingReq.party_name.trim(),
        beneficiary_name: existingReq.beneficiary_name.trim(),
        account_number: cleanAcc,
        ifsc_code: cleanIfsc,
        bank_name: resolvedBankName,
        whatsapp_number: existingReq.whatsapp_number || null,
        remarks: combinedRemarks,
        is_active: true,
        created_by: user.id,
        // Backward compatibility columns
        name: existingReq.party_name.trim(),
        bank_account_no: cleanAcc,
        notes: combinedRemarks,
      })
      .select()
      .single();

    if (vendorInsertError || !insertedVendor) {
      // Handle rare race where another request inserted the same party concurrently
      if (vendorInsertError?.code === '23505') {
        const { data: retryVendors } = await supabase
          .from('vendors')
          .select('*')
          .eq('company_id', activeCompany.id);
        targetVendor = (retryVendors || []).find(
          (v) =>
            normalizePartyKey(v.party_name || v.name) === targetPartyKey ||
            (Boolean(targetAccKey) &&
              normalizeAccountKey(v.account_number || v.bank_account_no) === targetAccKey)
        ) as Vendor | undefined;
      }

      if (!targetVendor) {
        return {
          success: false,
          error: vendorInsertError?.message || 'Failed to activate vendor in Vendor Directory.',
        };
      }
    } else {
      targetVendor = insertedVendor as Vendor;
    }
  } else if (!targetVendor.is_active) {
    const db = process.env.SUPABASE_SERVICE_ROLE_KEY ? createAdminClient() : supabase;
    const { data: reactivated } = await db
      .from('vendors')
      .update({
        is_active: true,
        updated_at: nowIso,
      })
      .eq('id', targetVendor.id)
      .eq('company_id', activeCompany.id)
      .select()
      .single();

    if (reactivated) {
      targetVendor = reactivated as Vendor;
    }
  }

  // 3. Update request row atomically to CREATED
  const { data: updatedRequest, error: reqUpdateError } = await supabase
    .from('vendor_account_requests')
    .update({
      status: 'CREATED',
      created_vendor_id: targetVendor.id,
      bank_beneficiary_code: bankBeneficiaryCode,
      account_created_by: user.id,
      account_created_at: nowIso,
    })
    .eq('id', existingReq.id)
    .eq('company_id', activeCompany.id)
    .eq('status', 'APPROVED')
    .select(VENDOR_REQUEST_SELECT)
    .single();

  if (reqUpdateError || !updatedRequest) {
    return {
      success: false,
      error:
        reqUpdateError?.message ||
        'Could not finalize vendor request — it may have already been marked created.',
    };
  }

  // 4. Write audit log entry
  await writeVendorRequestAuditLog({
    companyId: activeCompany.id,
    recordId: existingReq.id,
    action: 'VENDOR_ACCOUNT_CREATED',
    actorId: user.id,
    oldData: { status: 'APPROVED' },
    newData: {
      status: 'CREATED',
      created_vendor_id: targetVendor.id,
      bank_beneficiary_code: bankBeneficiaryCode,
      party_name: existingReq.party_name,
      ifsc_code: existingReq.ifsc_code,
    },
  });

  // 5. Auto-clear VENDOR_REQUEST_APPROVED notifications (no passive completion spam)
  await resolveActionNotifications({
    companyId: activeCompany.id,
    eventTypes: ['VENDOR_REQUEST_APPROVED'],
    vendorRequestIds: [existingReq.id],
  });

  revalidateWorkflowPaths();
  return {
    success: true,
    data: {
      request: updatedRequest as unknown as VendorAccountRequest,
      vendor: targetVendor,
    },
  };
}

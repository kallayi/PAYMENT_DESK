'use server';

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { companyBankSchema, type CompanyBankInput } from '@/lib/validators';
import { getCurrentUserContext } from '@/lib/auth';
import { round2 } from '@/lib/format';
import type { ActionResult, CompanyBank } from '@/types/database';

const updateBankBalancesSchema = z
  .array(
    z.object({
      bank_id: z.string().uuid('Valid bank ID is required.'),
      available_balance: z
        .number({ invalid_type_error: 'Bank balance must be a valid number.' })
        .finite('Bank balance must be a finite number.')
        .min(0, 'Bank balance cannot be negative.')
        .max(999999999999, 'Bank balance exceeds maximum allowed value.'),
    })
  )
  .min(1, 'At least one bank balance update is required.')
  .max(50, 'Too many bank balance updates in a single request.');

function revalidateBankDependentPaths(): void {
  revalidatePath('/payments');
  revalidatePath('/approvals');
  revalidatePath('/verify');
  revalidatePath('/settings');
  revalidatePath('/history');
  revalidatePath('/print');
}

function getBankWriteClient(
  supabase: Awaited<ReturnType<typeof createClient>>
) {
  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return createAdminClient();
  }
  return supabase;
}

function resolveValidatedIfscPrefix(
  explicitPrefix: string | null | undefined,
  fallbackSource: string
): { valid: true; prefix: string } | { valid: false; error: string } {
  const cleanedExplicit = (explicitPrefix || '').replace(/\s+/g, '').trim().toUpperCase();
  if (cleanedExplicit) {
    const is4CharPrefix =
      /^[A-Z]{4}$/.test(cleanedExplicit) || /^[A-Z0-9]{4}$/.test(cleanedExplicit);
    const is11CharIfsc = /^[A-Z]{4}0[A-Z0-9]{6}$/.test(cleanedExplicit);
    if (!is4CharPrefix && !is11CharIfsc) {
      return {
        valid: false,
        error:
          'Enter either a 4-letter bank prefix (e.g. UTIB) or full 11-character IFSC code (e.g. UTIB0001462).',
      };
    }
    return { valid: true, prefix: cleanedExplicit };
  }

  const derived = fallbackSource.replace(/[^A-Z0-9]/g, '').slice(0, 4).toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(derived)) {
    return {
      valid: false,
      error:
        'Enter either a 4-letter bank prefix (e.g. UTIB) or full 11-character IFSC code (e.g. UTIB0001462).',
    };
  }
  return { valid: true, prefix: derived };
}

function normalizeFullDebitAccount(
  raw: string | null | undefined
): { valid: true; value: string | null } | { valid: false; error: string } {
  const cleaned = (raw || '')
    .replace(/[\s\u200B-\u200D\uFEFF-]+/g, '')
    .trim()
    .toUpperCase();
  if (!cleaned) {
    return { valid: true, value: null };
  }
  if (!/^[A-Z0-9]{6,34}$/.test(cleaned)) {
    return {
      valid: false,
      error:
        'Full Corporate Debit Account Number must be 6–34 alphanumeric characters (no spaces or special symbols).',
    };
  }
  return { valid: true, value: cleaned };
}

function formatBankMutationError(
  err: { message?: string } | null | undefined,
  fallback: string
): string {
  const msg = (err?.message || '').trim();
  if (msg.toLowerCase().includes('full_debit_account_number')) {
    return 'Database column "full_debit_account_number" is missing on company_banks. Please run supabase/migrations/004_payment_advice_and_whatsapp.sql in Supabase SQL Editor and retry.';
  }
  return msg || fallback;
}

function resolveMaskedAccount(
  explicitMasked: string | null | undefined,
  legacyMasked: string | null | undefined,
  fullDebitAccount: string | null
): string | null {
  const manual = explicitMasked?.trim() || legacyMasked?.trim() || '';
  if (manual) return manual;
  if (fullDebitAccount && fullDebitAccount.length >= 4) {
    return `XXXX XXXX XXX ${fullDebitAccount.slice(-4)}`;
  }
  return null;
}

async function logBankAuditEvent(params: {
  supabase: Awaited<ReturnType<typeof createClient>>;
  companyId: string;
  bankId: string;
  userId: string;
  action: 'BANK_CREATED' | 'BANK_UPDATED' | 'BANK_STATUS_TOGGLED';
  oldData?: Record<string, unknown> | null;
  newData?: Record<string, unknown> | null;
}): Promise<void> {
  try {
    const db = getBankWriteClient(params.supabase);

    await db.from('audit_logs').insert({
      table_name: 'company_banks',
      record_id: params.bankId,
      company_id: params.companyId,
      action: params.action,
      old_data: params.oldData ?? null,
      new_data: params.newData ?? null,
      changed_by: params.userId,
    });
  } catch (err) {
    console.warn('[CompanyBanks] Non-blocking audit log insert failed:', err);
  }
}

export async function createCompanyBank(
  input: CompanyBankInput
): Promise<ActionResult<CompanyBank>> {
  const supabase = await createClient();
  const { user, profile, activeCompany, allowedCompanies } =
    await getCurrentUserContext();

  if (!user) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (!profile || !profile.is_active || (profile.role !== 'PREPARER' && !profile.is_admin)) {
    return {
      success: false,
      error: 'Only Accounts Preparers or Administrators can add company banks.',
    };
  }

  const parsed = companyBankSchema.safeParse(input);
  if (!parsed.success) {
    const errorMsg = parsed.error.issues[0]?.message || 'Invalid bank details';
    return { success: false, error: errorMsg };
  }

  const bankData = parsed.data;
  const requestedCompanyId = bankData.company_id?.trim() || undefined;

  // Strict multi-company isolation: non-admin Preparers are locked to activeCompany.id
  const companyId = profile.is_admin
    ? requestedCompanyId || activeCompany?.id
    : activeCompany?.id;

  if (!companyId) {
    return { success: false, error: 'A company workspace must be active or specified.' };
  }

  if (!allowedCompanies.some((c) => c.id === companyId)) {
    return {
      success: false,
      error: 'Access denied: You do not have permission to manage banks for this company.',
    };
  }

  const shortCode = (bankData.short_code || bankData.short_name || '').trim().toUpperCase();
  const bankName = (bankData.bank_name || bankData.full_name || '').trim();

  if (!bankName) {
    return { success: false, error: 'Bank name is required.' };
  }
  if (!shortCode) {
    return { success: false, error: 'Bank short code is required (e.g. AXIS).' };
  }

  const prefixCheck = resolveValidatedIfscPrefix(bankData.ifsc_prefix, shortCode);
  if (!prefixCheck.valid) {
    return { success: false, error: prefixCheck.error };
  }

  const debitCheck = normalizeFullDebitAccount(bankData.full_debit_account_number);
  if (!debitCheck.valid) {
    return { success: false, error: debitCheck.error };
  }

  const openingBalance = round2(Number(bankData.available_balance) || 0);
  if (!Number.isFinite(openingBalance) || openingBalance < 0) {
    return { success: false, error: 'Available balance must be a non-negative finite amount.' };
  }

  // Admin write client (after strict server-side role & company verification) avoids RLS blocks for Preparers
  const db = getBankWriteClient(supabase);

  // Check duplicate short_code within the target company
  const { data: existing } = await db
    .from('company_banks')
    .select('id, short_code')
    .eq('company_id', companyId)
    .ilike('short_code', shortCode)
    .maybeSingle();

  if (existing) {
    return {
      success: false,
      error: `A bank with short code "${shortCode}" already exists for this company.`,
    };
  }

  // If set as primary, unset other primary banks for this company first
  if (bankData.is_primary) {
    await db
      .from('company_banks')
      .update({ is_primary: false })
      .eq('company_id', companyId);
  }

  const maskedAccount = resolveMaskedAccount(
    bankData.account_number_masked,
    bankData.account_mask,
    debitCheck.value
  );

  const { data: created, error } = await db
    .from('company_banks')
    .insert({
      company_id: companyId,
      bank_name: bankName,
      short_code: shortCode,
      ifsc_prefix: prefixCheck.prefix,
      account_number_masked: maskedAccount,
      full_debit_account_number: debitCheck.value,
      available_balance: openingBalance,
      is_primary: Boolean(bankData.is_primary),
      is_active: Boolean(bankData.is_active ?? true),
      // Legacy columns fallback
      short_name: shortCode,
      full_name: bankName,
      account_mask: maskedAccount,
    })
    .select('*, balance_updater:profiles!balance_updated_by(full_name)')
    .single();

  if (error || !created) {
    return {
      success: false,
      error: formatBankMutationError(error, 'Failed to add company bank.'),
    };
  }

  const savedBank: CompanyBank = {
    ...(created as CompanyBank),
    full_debit_account_number:
      (created as CompanyBank).full_debit_account_number ?? debitCheck.value,
  };

  await logBankAuditEvent({
    supabase,
    companyId,
    bankId: savedBank.id,
    userId: user.id,
    action: 'BANK_CREATED',
    newData: {
      short_code: shortCode,
      bank_name: bankName,
      ifsc_prefix: prefixCheck.prefix,
      account_number_masked: maskedAccount,
      is_primary: Boolean(bankData.is_primary),
      is_active: Boolean(bankData.is_active ?? true),
      has_full_debit_account: Boolean(debitCheck.value),
    },
  });

  revalidateBankDependentPaths();
  return { success: true, data: savedBank };
}

export async function updateCompanyBank(
  bankId: string,
  input: CompanyBankInput
): Promise<ActionResult<CompanyBank>> {
  const supabase = await createClient();
  const { user, profile, activeCompany, allowedCompanies } =
    await getCurrentUserContext();

  if (!user) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (!profile || !profile.is_active || (profile.role !== 'PREPARER' && !profile.is_admin)) {
    return {
      success: false,
      error: 'Only Accounts Preparers or Administrators can update company banks.',
    };
  }

  const parsed = companyBankSchema.safeParse(input);
  if (!parsed.success) {
    const errorMsg = parsed.error.issues[0]?.message || 'Invalid bank details';
    return { success: false, error: errorMsg };
  }

  const bankData = parsed.data;
  const db = getBankWriteClient(supabase);

  // Retrieve existing bank to verify company ownership
  const { data: currentBank } = await db
    .from('company_banks')
    .select('*')
    .eq('id', bankId)
    .maybeSingle();

  if (!currentBank) {
    return { success: false, error: 'Company bank record not found.' };
  }

  if (!activeCompany) {
    return { success: false, error: 'A company workspace must be active.' };
  }

  if (!allowedCompanies.some((c) => c.id === currentBank.company_id)) {
    return {
      success: false,
      error: 'Access denied: You do not have permission to edit banks for this company.',
    };
  }

  if (!profile.is_admin && currentBank.company_id !== activeCompany.id) {
    return {
      success: false,
      error: 'Access denied: This bank does not belong to the active company workspace.',
    };
  }

  const companyId = currentBank.company_id || activeCompany.id;

  const shortCode = (
    bankData.short_code ||
    bankData.short_name ||
    currentBank.short_code ||
    ''
  )
    .trim()
    .toUpperCase();
  const bankName = (
    bankData.bank_name ||
    bankData.full_name ||
    currentBank.bank_name ||
    ''
  ).trim();

  if (!bankName) {
    return { success: false, error: 'Bank name is required.' };
  }
  if (!shortCode) {
    return { success: false, error: 'Bank short code is required (e.g. AXIS).' };
  }

  const prefixCheck = resolveValidatedIfscPrefix(
    bankData.ifsc_prefix || currentBank.ifsc_prefix,
    shortCode
  );
  if (!prefixCheck.valid) {
    return { success: false, error: prefixCheck.error };
  }

  const debitInputProvided = input.full_debit_account_number !== undefined;
  const debitCheck = debitInputProvided
    ? normalizeFullDebitAccount(bankData.full_debit_account_number)
    : {
        valid: true as const,
        value: (currentBank.full_debit_account_number || '').trim() || null,
      };
  if (!debitCheck.valid) {
    return { success: false, error: debitCheck.error };
  }

  // Check duplicate short_code within the company excluding current bank
  const { data: existing } = await db
    .from('company_banks')
    .select('id, short_code')
    .eq('company_id', companyId)
    .ilike('short_code', shortCode)
    .neq('id', bankId)
    .maybeSingle();

  if (existing) {
    return {
      success: false,
      error: `Another bank with short code "${shortCode}" already exists for this company.`,
    };
  }

  const resolvedIsPrimary =
    input.is_primary !== undefined ? Boolean(bankData.is_primary) : Boolean(currentBank.is_primary);
  const resolvedIsActive =
    input.is_active !== undefined ? Boolean(bankData.is_active) : Boolean(currentBank.is_active);

  // If marked primary, unset other primary banks for this company
  if (resolvedIsPrimary) {
    await db
      .from('company_banks')
      .update({ is_primary: false })
      .eq('company_id', companyId)
      .neq('id', bankId);
  }

  const maskedAccount = resolveMaskedAccount(
    bankData.account_number_masked,
    bankData.account_mask,
    debitCheck.value
  );

  // Preserve available_balance untouched during details edit (defense-in-depth scoped by company_id)
  const { data: updated, error } = await db
    .from('company_banks')
    .update({
      bank_name: bankName,
      short_code: shortCode,
      ifsc_prefix: prefixCheck.prefix,
      account_number_masked: maskedAccount,
      full_debit_account_number: debitCheck.value,
      is_primary: resolvedIsPrimary,
      is_active: resolvedIsActive,
      // Legacy columns fallback
      short_name: shortCode,
      full_name: bankName,
      account_mask: maskedAccount,
      updated_at: new Date().toISOString(),
    })
    .eq('id', bankId)
    .eq('company_id', companyId)
    .select('*, balance_updater:profiles!balance_updated_by(full_name)')
    .single();

  if (error || !updated) {
    return {
      success: false,
      error: formatBankMutationError(error, 'Failed to update company bank.'),
    };
  }

  const savedBank: CompanyBank = {
    ...(updated as CompanyBank),
    full_debit_account_number:
      (updated as CompanyBank).full_debit_account_number ?? debitCheck.value,
  };

  await logBankAuditEvent({
    supabase,
    companyId,
    bankId,
    userId: user.id,
    action: 'BANK_UPDATED',
    oldData: {
      short_code: currentBank.short_code,
      bank_name: currentBank.bank_name,
      ifsc_prefix: currentBank.ifsc_prefix,
      account_number_masked: currentBank.account_number_masked,
      is_primary: currentBank.is_primary,
      is_active: currentBank.is_active,
      has_full_debit_account: Boolean(currentBank.full_debit_account_number),
    },
    newData: {
      short_code: shortCode,
      bank_name: bankName,
      ifsc_prefix: prefixCheck.prefix,
      account_number_masked: maskedAccount,
      is_primary: resolvedIsPrimary,
      is_active: resolvedIsActive,
      has_full_debit_account: Boolean(debitCheck.value),
    },
  });

  revalidateBankDependentPaths();
  return { success: true, data: savedBank };
}

const saveBankDebitAccountSchema = z.object({
  bankId: z.string().uuid('Valid bank ID is required.'),
  fullDebitAccountNumber: z
    .string()
    .trim()
    .min(1, 'Corporate Debit Account Number is required.'),
});

export async function saveBankDebitAccount(
  bankId: string,
  fullDebitAccountNumber: string
): Promise<ActionResult<CompanyBank>> {
  const parsed = saveBankDebitAccountSchema.safeParse({
    bankId,
    fullDebitAccountNumber,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid Corporate Debit Account Number.',
    };
  }

  const debitCheck = normalizeFullDebitAccount(parsed.data.fullDebitAccountNumber);
  if (!debitCheck.valid || !debitCheck.value) {
    return {
      success: false,
      error: !debitCheck.valid
        ? debitCheck.error
        : 'Corporate Debit Account Number is required.',
    };
  }

  const supabase = await createClient();
  const { user, profile, activeCompany, allowedCompanies } =
    await getCurrentUserContext();

  if (!user) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (!profile || !profile.is_active || (profile.role !== 'PREPARER' && !profile.is_admin)) {
    return {
      success: false,
      error: 'Only Accounts Preparers or Administrators can update Corporate Debit Account Numbers.',
    };
  }

  if (!activeCompany) {
    return { success: false, error: 'A company workspace must be active.' };
  }

  const db = getBankWriteClient(supabase);
  const { data: currentBank } = await db
    .from('company_banks')
    .select('*')
    .eq('id', parsed.data.bankId)
    .maybeSingle();

  if (!currentBank) {
    return { success: false, error: 'Company bank record not found.' };
  }

  if (!allowedCompanies.some((c) => c.id === currentBank.company_id)) {
    return {
      success: false,
      error: 'Access denied: You do not have permission to edit banks for this company.',
    };
  }

  if (!profile.is_admin && currentBank.company_id !== activeCompany.id) {
    return {
      success: false,
      error: 'Access denied: This bank does not belong to the active company workspace.',
    };
  }

  const companyId = currentBank.company_id || activeCompany.id;
  const maskedAccount = resolveMaskedAccount(
    currentBank.account_number_masked,
    currentBank.account_mask,
    debitCheck.value
  );

  const { data: updated, error } = await db
    .from('company_banks')
    .update({
      full_debit_account_number: debitCheck.value,
      account_number_masked: maskedAccount,
      account_mask: maskedAccount,
      updated_at: new Date().toISOString(),
    })
    .eq('id', parsed.data.bankId)
    .eq('company_id', companyId)
    .select('*, balance_updater:profiles!balance_updated_by(full_name)')
    .single();

  if (error || !updated) {
    return {
      success: false,
      error: formatBankMutationError(error, 'Failed to save Corporate Debit Account Number.'),
    };
  }

  const savedBank: CompanyBank = {
    ...(updated as CompanyBank),
    full_debit_account_number:
      (updated as CompanyBank).full_debit_account_number ?? debitCheck.value,
  };

  await logBankAuditEvent({
    supabase,
    companyId,
    bankId: parsed.data.bankId,
    userId: user.id,
    action: 'BANK_UPDATED',
    oldData: {
      short_code: currentBank.short_code,
      has_full_debit_account: Boolean(currentBank.full_debit_account_number),
    },
    newData: {
      short_code: currentBank.short_code,
      has_full_debit_account: true,
    },
  });

  revalidateBankDependentPaths();
  return { success: true, data: savedBank };
}

export async function toggleCompanyBankActive(
  bankId: string
): Promise<ActionResult<CompanyBank>> {
  const supabase = await createClient();
  const { user, profile, activeCompany, allowedCompanies } =
    await getCurrentUserContext();

  if (!user) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (!profile || !profile.is_active || (profile.role !== 'PREPARER' && !profile.is_admin)) {
    return {
      success: false,
      error: 'Only Accounts Preparers or Administrators can manage company banks.',
    };
  }

  const db = getBankWriteClient(supabase);

  const { data: currentBank } = await db
    .from('company_banks')
    .select('*')
    .eq('id', bankId)
    .maybeSingle();

  if (!currentBank) {
    return { success: false, error: 'Bank record not found.' };
  }

  if (!activeCompany) {
    return { success: false, error: 'A company workspace must be active.' };
  }

  if (!allowedCompanies.some((c) => c.id === currentBank.company_id)) {
    return {
      success: false,
      error: 'Access denied: You do not have permission to manage banks for this company.',
    };
  }

  if (!profile.is_admin && currentBank.company_id !== activeCompany.id) {
    return {
      success: false,
      error: 'Access denied: This bank does not belong to the active company workspace.',
    };
  }

  const companyId = currentBank.company_id || activeCompany.id;

  // Prevent disabling if it's the last active bank for this company
  if (currentBank.is_active) {
    const { count } = await db
      .from('company_banks')
      .select('*', { count: 'exact', head: true })
      .eq('company_id', companyId)
      .eq('is_active', true);

    if (count !== null && count <= 1) {
      return { success: false, error: 'At least one company bank must remain active.' };
    }
  }

  const nextActive = !currentBank.is_active;

  const { data: updated, error } = await db
    .from('company_banks')
    .update({
      is_active: nextActive,
      updated_at: new Date().toISOString(),
    })
    .eq('id', bankId)
    .eq('company_id', companyId)
    .select('*, balance_updater:profiles!balance_updated_by(full_name)')
    .single();

  if (error || !updated) {
    return { success: false, error: error?.message || 'Failed to update bank status.' };
  }

  await logBankAuditEvent({
    supabase,
    companyId,
    bankId,
    userId: user.id,
    action: 'BANK_STATUS_TOGGLED',
    oldData: {
      short_code: currentBank.short_code,
      bank_name: currentBank.bank_name,
      is_active: currentBank.is_active,
    },
    newData: {
      short_code: currentBank.short_code,
      bank_name: currentBank.bank_name,
      is_active: nextActive,
    },
  });

  revalidateBankDependentPaths();
  return { success: true, data: updated as CompanyBank };
}

export async function updateBankBalances(
  updates: { bank_id: string; available_balance: number }[]
): Promise<ActionResult<CompanyBank[]>> {
  const supabase = await createClient();
  const { user, profile, activeCompany } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  // Strictly verify active PREPARER or is_admin = true
  if (profile.role !== 'PREPARER' && !profile.is_admin) {
    return {
      success: false,
      error: 'Only Preparers or Administrators can update live bank balances.',
    };
  }

  if (!activeCompany) {
    return { success: false, error: 'A company workspace must be active.' };
  }

  const parsed = updateBankBalancesSchema.safeParse(updates);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid bank balance update payload.',
    };
  }

  const validatedUpdates = parsed.data;
  const bankIds = validatedUpdates.map((u) => u.bank_id);

  if (new Set(bankIds).size !== bankIds.length) {
    return { success: false, error: 'Duplicate bank IDs provided in balance update.' };
  }

  const { data: validBanks, error: fetchError } = await supabase
    .from('company_banks')
    .select('id, company_id')
    .eq('company_id', activeCompany.id)
    .in('id', bankIds);

  if (fetchError || !validBanks || validBanks.length !== bankIds.length) {
    return { success: false, error: 'One or more banks do not belong to the active company.' };
  }

  const now = new Date().toISOString();
  const updatedBanks: CompanyBank[] = [];

  for (const update of validatedUpdates) {
    const balance = Math.round(update.available_balance * 100) / 100;
    const { data: updated, error: updateError } = await supabase
      .from('company_banks')
      .update({
        available_balance: balance,
        balance_updated_at: now,
        balance_updated_by: profile.id,
        updated_at: now,
      })
      .eq('id', update.bank_id)
      .eq('company_id', activeCompany.id)
      .select('*, balance_updater:profiles!balance_updated_by(full_name)')
      .single();

    if (updateError || !updated) {
      return {
        success: false,
        error: updateError?.message || `Failed to update balance for bank ${update.bank_id}.`,
      };
    }
    updatedBanks.push(updated as CompanyBank);
  }

  revalidatePath('/payments');
  revalidatePath('/approvals');
  return { success: true, data: updatedBanks };
}

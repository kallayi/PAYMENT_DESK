'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserContext } from '@/lib/auth';
import { ensureSavedPaymentPurpose } from '@/lib/purposes-server';
import type { ActionResult, PaymentPurpose } from '@/types/database';

const uuidSchema = z.string().uuid('Valid ID is required.');

/**
 * Add a payment purpose label for the active company workspace.
 * Allows active PREPARER, VERIFIER, APPROVER, or Admin users within their assigned company.
 * Deduplicates case-insensitively inside the active company.
 */
export async function addPaymentPurpose(
  label: string
): Promise<ActionResult<PaymentPurpose>> {
  const cleanLabel = (label || '').replace(/\s+/g, ' ').trim();
  if (!cleanLabel) {
    return { success: false, error: 'Purpose label cannot be empty.' };
  }
  if (cleanLabel.length > 80) {
    return { success: false, error: 'Purpose label must be 80 characters or less.' };
  }

  const { user, profile, activeCompany, allowedCompanies } =
    await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (
    profile.role !== 'PREPARER' &&
    profile.role !== 'VERIFIER' &&
    profile.role !== 'APPROVER' &&
    !profile.is_admin
  ) {
    return {
      success: false,
      error: 'Access denied: You do not have permission to save payment purposes.',
    };
  }

  if (!activeCompany || !allowedCompanies.some((c) => c.id === activeCompany.id)) {
    return { success: false, error: 'Active company workspace could not be determined.' };
  }

  const saved = await ensureSavedPaymentPurpose({
    companyId: activeCompany.id,
    userId: user.id,
    label: cleanLabel,
  });

  if (!saved) {
    return {
      success: false,
      error: 'Failed to save purpose.',
    };
  }

  revalidatePath('/payments');
  revalidatePath('/requests');
  return { success: true, data: saved };
}

/**
 * Remove a saved payment purpose from the active company's quick-pick list.
 * Historical payment_items keep their stored purpose text unaffected.
 */
export async function deletePaymentPurpose(
  id: string
): Promise<ActionResult<undefined>> {
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) {
    return { success: false, error: 'Invalid purpose ID.' };
  }

  const supabase = await createClient();
  const { user, profile, activeCompany } = await getCurrentUserContext();

  if (!user || !profile || !profile.is_active) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (profile.role !== 'PREPARER' && !profile.is_admin) {
    return {
      success: false,
      error: 'Access denied: Only Accounts Preparers or Administrators can delete purposes.',
    };
  }

  if (!activeCompany) {
    return { success: false, error: 'Active company workspace could not be determined.' };
  }

  const { error: deleteError } = await supabase
    .from('payment_purposes')
    .delete()
    .eq('id', parsed.data)
    .eq('company_id', activeCompany.id);

  if (deleteError) {
    return {
      success: false,
      error: deleteError.message || 'Failed to delete saved purpose.',
    };
  }

  revalidatePath('/payments');
  revalidatePath('/requests');
  return { success: true, data: undefined };
}

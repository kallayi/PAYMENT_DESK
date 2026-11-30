import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import type { PaymentPurpose } from '@/types/database';

type PurposeDbClient =
  | ReturnType<typeof createAdminClient>
  | Awaited<ReturnType<typeof createClient>>;

async function findMatchingPurpose(
  db: PurposeDbClient,
  companyId: string,
  normalizedTarget: string
): Promise<PaymentPurpose | null> {
  const { data: rows, error } = await db
    .from('payment_purposes')
    .select('id, company_id, label, created_by, created_at')
    .eq('company_id', companyId);

  if (error) {
    console.warn('[PaymentPurposes] Lookup failed:', error.message);
    return null;
  }

  const matched = (rows || []).find(
    (p) => p.label.trim().toLowerCase() === normalizedTarget
  );
  return (matched as PaymentPurpose) ?? null;
}

/**
 * Ensures a normalized payment purpose label is persisted in public.payment_purposes
 * for the given company. Deduplicates case-insensitively without using wildcard ilike.
 * Must only be invoked by server actions after user authentication, role, and company
 * access checks have already passed.
 */
export async function ensureSavedPaymentPurpose(params: {
  companyId: string;
  userId: string;
  label: string;
}): Promise<PaymentPurpose | null> {
  const cleanLabel = (params.label || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!params.companyId || !cleanLabel) {
    return null;
  }

  try {
    const db =
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
        ? createAdminClient()
        : await createClient();

    const normalizedTarget = cleanLabel.toLowerCase();
    const existing = await findMatchingPurpose(db, params.companyId, normalizedTarget);
    if (existing) {
      return existing;
    }

    const { data: inserted, error: insertError } = await db
      .from('payment_purposes')
      .insert({
        company_id: params.companyId,
        label: cleanLabel,
        created_by: params.userId,
      })
      .select('*')
      .single();

    if (!insertError && inserted) {
      return inserted as PaymentPurpose;
    }

    if (insertError?.code === '23505') {
      const retriedMatch = await findMatchingPurpose(
        db,
        params.companyId,
        normalizedTarget
      );
      if (retriedMatch) {
        return retriedMatch;
      }
    }

    if (insertError) {
      console.warn('[PaymentPurposes] Auto-save failed:', insertError.message);
    }
    return null;
  } catch (err) {
    console.warn(
      '[PaymentPurposes] Auto-save failed:',
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}

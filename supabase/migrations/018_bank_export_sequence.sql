-- =========================================================================
-- Migration 018: Persistent Monotonic Customer Reference Sequence for Bank Exports
-- Payment Desk (v2) - INDFURN & VINMORE
-- Guarantees every Axis Bank bulk upload row gets a strictly increasing
-- Customer Reference Number across all downloads, batches, and days.
-- Idempotent & safe to run repeatedly in Supabase SQL Editor.
-- =========================================================================

-- Safety safeguard: ensure full_debit_account_number exists on company_banks
ALTER TABLE public.company_banks
  ADD COLUMN IF NOT EXISTS full_debit_account_number TEXT;

-- Persistent per-company monotonic counter (never resets back to 1)
CREATE TABLE IF NOT EXISTS public.bank_export_sequences (
  company_id UUID PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  last_seq BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.bank_export_sequences ENABLE ROW LEVEL SECURITY;

-- Atomic sequence reservation RPC: reserves p_count consecutive numbers and returns start_seq
CREATE OR REPLACE FUNCTION public.reserve_bank_export_sequence(
  p_company_id UUID,
  p_count INTEGER
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_last BIGINT;
BEGIN
  IF p_company_id IS NULL THEN
    RAISE EXCEPTION 'company_id is required to reserve bank export sequence.';
  END IF;

  IF p_count IS NULL OR p_count < 1 OR p_count > 5000 THEN
    RAISE EXCEPTION 'Invalid sequence reservation count (%).', p_count;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.is_active = TRUE
        AND (p.role = 'PREPARER' OR p.is_admin = TRUE)
    ) OR NOT public.has_company_access(p_company_id) THEN
      RAISE EXCEPTION 'Access denied: Only active Preparers or Administrators with company access can reserve bank export sequences.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.bank_export_sequences (company_id, last_seq, updated_at)
  VALUES (p_company_id, p_count, NOW())
  ON CONFLICT (company_id) DO UPDATE
  SET
    last_seq = public.bank_export_sequences.last_seq + EXCLUDED.last_seq,
    updated_at = NOW()
  RETURNING last_seq INTO v_new_last;

  RETURN v_new_last - p_count + 1;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_bank_export_sequence(UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reserve_bank_export_sequence(UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_bank_export_sequence(UUID, INTEGER) TO service_role;

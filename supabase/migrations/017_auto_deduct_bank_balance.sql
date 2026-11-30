-- =========================================================================
-- Migration 017: Auto-Deduct Company Bank Available Balance on PAID
-- Payment Desk (v2) - INDFURN & VINMORE
-- Atomically deducts net_payable from public.company_banks.available_balance
-- whenever a payment_items row transitions into PAID status (both Single & Batch).
-- Idempotent & safe to run repeatedly in Supabase SQL Editor.
-- =========================================================================

CREATE OR REPLACE FUNCTION public.deduct_bank_balance_on_paid()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deduct NUMERIC(14, 2);
BEGIN
  -- Fire strictly once on transition into PAID (never on audit/receipt_sent updates)
  IF OLD.status IS DISTINCT FROM 'PAID'
    AND NEW.status = 'PAID'
    AND NEW.source_bank_id IS NOT NULL
  THEN
    v_deduct := ROUND(
      COALESCE(
        NEW.net_payable,
        GREATEST(0, COALESCE(NEW.amount, 0) - COALESCE(NEW.tds, 0))
      ),
      2
    );

    IF v_deduct > 0 THEN
      UPDATE public.company_banks
      SET
        available_balance = GREATEST(0, ROUND(COALESCE(available_balance, 0) - v_deduct, 2)),
        balance_updated_at = NOW(),
        balance_updated_by = COALESCE(NEW.paid_by, auth.uid(), balance_updated_by),
        updated_at = NOW()
      WHERE id = NEW.source_bank_id
        AND company_id = NEW.company_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_deduct_bank_balance_on_paid ON public.payment_items;
CREATE TRIGGER trg_deduct_bank_balance_on_paid
  AFTER UPDATE OF status ON public.payment_items
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM 'PAID' AND NEW.status = 'PAID')
  EXECUTE FUNCTION public.deduct_bank_balance_on_paid();

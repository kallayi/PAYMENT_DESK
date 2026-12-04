-- =========================================================================
-- Migration 024: Allow Free-Text Payee Name on Cheque Payments (No Vendor Master Insert)
-- Payment Desk (v2) - INDFURN & VINMORE
-- Idempotent & safe to run repeatedly in Supabase SQL Editor.
-- =========================================================================

ALTER TABLE public.payment_items
  DROP CONSTRAINT IF EXISTS payment_items_payee_presence_check;

ALTER TABLE public.payment_items
  ADD CONSTRAINT payment_items_payee_presence_check CHECK (
    (is_direct_bill = FALSE AND payment_mode::text <> 'CHEQUE' AND vendor_id IS NOT NULL)
    OR (
      (is_direct_bill = TRUE OR payment_mode::text = 'CHEQUE')
      AND (vendor_id IS NOT NULL OR NULLIF(btrim(COALESCE(payee_name, '')), '') IS NOT NULL)
    )
  );

CREATE INDEX IF NOT EXISTS idx_payment_items_freetext_payee_invoice
  ON public.payment_items (company_id, lower(btrim(payee_name)), lower(btrim(invoice_ref)))
  WHERE vendor_id IS NULL AND payee_name IS NOT NULL;

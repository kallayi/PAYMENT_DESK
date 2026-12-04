-- ============================================================================
-- Migration 022: Vendor Payable Bank (bank_name) + Auto-Backfill
--                & Vendor-Free Utility / Direct Bill Payments
-- Safe to run multiple times (idempotent) in Supabase SQL Editor.
-- ============================================================================

-- ============================================================================
-- PART A: Vendor Payable Bank (bank_name) + IFSC Auto-Fill & Backfill
-- ============================================================================

ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS bank_name TEXT;

ALTER TABLE public.vendor_account_requests
  ADD COLUMN IF NOT EXISTS bank_name TEXT;

CREATE OR REPLACE FUNCTION public.resolve_indian_bank_name(p_ifsc TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_prefix TEXT;
BEGIN
  v_prefix := upper(substr(btrim(COALESCE(p_ifsc, '')), 1, 4));
  IF v_prefix = '' THEN
    RETURN NULL;
  END IF;

  RETURN CASE v_prefix
    WHEN 'UTIB' THEN 'Axis Bank'
    WHEN 'KKBK' THEN 'Kotak Mahindra Bank'
    WHEN 'HDFC' THEN 'HDFC Bank'
    WHEN 'SIBL' THEN 'South Indian Bank'
    WHEN 'ICIC' THEN 'ICICI Bank'
    WHEN 'SBIN' THEN 'State Bank of India'
    WHEN 'FDRL' THEN 'Federal Bank'
    WHEN 'CNRB' THEN 'Canara Bank'
    WHEN 'BARB' THEN 'Bank of Baroda'
    WHEN 'YESB' THEN 'Yes Bank'
    WHEN 'IDFB' THEN 'IDFC First Bank'
    WHEN 'PUNB' THEN 'Punjab National Bank'
    WHEN 'UBIN' THEN 'Union Bank of India'
    WHEN 'INDB' THEN 'IndusInd Bank'
    WHEN 'IOBA' THEN 'Indian Overseas Bank'
    WHEN 'IDIB' THEN 'Indian Bank'
    WHEN 'CBIN' THEN 'Central Bank of India'
    WHEN 'BKID' THEN 'Bank of India'
    WHEN 'MAHB' THEN 'Bank of Maharashtra'
    WHEN 'KARB' THEN 'Karnataka Bank'
    WHEN 'KVBL' THEN 'Karur Vysya Bank'
    WHEN 'TMBL' THEN 'Tamilnad Mercantile Bank'
    WHEN 'CSBK' THEN 'CSB Bank'
    WHEN 'DLXB' THEN 'Dhanlaxmi Bank'
    WHEN 'ESAF' THEN 'ESAF Small Finance Bank'
    WHEN 'ESMF' THEN 'ESAF Small Finance Bank'
    WHEN 'IBKL' THEN 'IDBI Bank'
    WHEN 'DBSS' THEN 'DBS Bank India'
    WHEN 'DEUT' THEN 'Deutsche Bank'
    WHEN 'KCCB' THEN 'Kalupur Commercial Co-op Bank'
    WHEN 'KLGB' THEN 'Kerala Gramin Bank'
    WHEN 'RATN' THEN 'RBL Bank'
    WHEN 'CIUB' THEN 'City Union Bank'
    WHEN 'AUBL' THEN 'AU Small Finance Bank'
    WHEN 'UJVN' THEN 'Ujjivan Small Finance Bank'
    WHEN 'BAND' THEN 'Bandhan Bank'
    WHEN 'SCBL' THEN 'Standard Chartered Bank'
    WHEN 'HSBC' THEN 'HSBC Bank'
    WHEN 'CITI' THEN 'Citibank'
    WHEN 'PYTM' THEN 'Paytm Payments Bank'
    WHEN 'AIRP' THEN 'Airtel Payments Bank'
    WHEN 'IPOS' THEN 'India Post Payments Bank'
    ELSE NULL
  END;
END;
$$;

CREATE OR REPLACE FUNCTION public.autofill_vendor_bank_name()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.bank_name IS NOT NULL THEN
    NEW.bank_name := NULLIF(btrim(NEW.bank_name), '');
  END IF;

  IF NEW.bank_name IS NULL AND NEW.ifsc_code IS NOT NULL AND btrim(NEW.ifsc_code) <> '' THEN
    NEW.bank_name := public.resolve_indian_bank_name(NEW.ifsc_code);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_autofill_vendor_bank_name ON public.vendors;
CREATE TRIGGER trg_autofill_vendor_bank_name
  BEFORE INSERT OR UPDATE ON public.vendors
  FOR EACH ROW
  EXECUTE FUNCTION public.autofill_vendor_bank_name();

DROP TRIGGER IF EXISTS trg_autofill_vendor_req_bank_name ON public.vendor_account_requests;
CREATE TRIGGER trg_autofill_vendor_req_bank_name
  BEFORE INSERT OR UPDATE ON public.vendor_account_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.autofill_vendor_bank_name();

-- Immediate backfill for ALL existing vendor & vendor account request records
UPDATE public.vendors
SET bank_name = public.resolve_indian_bank_name(ifsc_code)
WHERE (bank_name IS NULL OR btrim(bank_name) = '')
  AND ifsc_code IS NOT NULL
  AND btrim(ifsc_code) <> '';

UPDATE public.vendor_account_requests
SET bank_name = public.resolve_indian_bank_name(ifsc_code)
WHERE (bank_name IS NULL OR btrim(bank_name) = '')
  AND ifsc_code IS NOT NULL
  AND btrim(ifsc_code) <> '';

-- ============================================================================
-- PART B: Vendor-Free Utility / Direct Bill Payments (KSEB, Airtel, etc.)
-- ============================================================================

ALTER TABLE public.payment_items
  ALTER COLUMN vendor_id DROP NOT NULL;

ALTER TABLE public.payment_items
  ADD COLUMN IF NOT EXISTS is_direct_bill BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.payment_items
  ADD COLUMN IF NOT EXISTS payee_name TEXT;

ALTER TABLE public.payment_items
  DROP CONSTRAINT IF EXISTS payment_items_payee_presence_check;

ALTER TABLE public.payment_items
  ADD CONSTRAINT payment_items_payee_presence_check CHECK (
    (is_direct_bill = FALSE AND vendor_id IS NOT NULL)
    OR (is_direct_bill = TRUE AND vendor_id IS NULL AND btrim(COALESCE(payee_name, '')) <> '')
  );

CREATE INDEX IF NOT EXISTS idx_payment_items_direct_bill_invoice
  ON public.payment_items (company_id, lower(btrim(payee_name)), lower(btrim(invoice_ref)))
  WHERE is_direct_bill = TRUE;

-- Allow Direct Payment Requests to explicitly flag Utility / Direct Bills
ALTER TABLE public.payment_requests
  ADD COLUMN IF NOT EXISTS is_direct_bill BOOLEAN NOT NULL DEFAULT FALSE;

-- Update enforce_payment_integrity() preserving all batch/IMPS/audit/receipt rules
-- while locking is_direct_bill and payee_name post-DRAFT and on PAID exceptions.
CREATE OR REPLACE FUNCTION public.enforce_payment_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_is_admin boolean;
BEGIN
  v_role := public.get_my_role();
  v_is_admin := public.is_admin_user();

  -- DELETE: Only DRAFT payments can be hard-deleted by PREPARER or Admin
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Submitted payment records cannot be deleted. Use CANCELLED status instead.';
    END IF;
    IF auth.uid() IS NOT NULL AND v_role IS DISTINCT FROM 'PREPARER' AND NOT v_is_admin THEN
      RAISE EXCEPTION 'Only a PREPARER or Admin can delete draft payments.';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE
  IF TG_OP = 'UPDATE' THEN
    -- 1. TERMINAL STATE LOCK & PAID POST-SETTLEMENT EXCEPTIONS
    IF OLD.status IN ('REJECTED', 'CANCELLED') THEN
      RAISE EXCEPTION 'Finalized payment records (% status) are completely immutable.', OLD.status;
    END IF;

    IF OLD.status = 'PAID' THEN
      -- Exception A: AUDITOR, Admin, or verified server-side service_role may stamp/update audit status & note
      IF (OLD.audited_at IS NULL AND NEW.audited_at IS NOT NULL)
        OR NEW.audit_status IS DISTINCT FROM OLD.audit_status
        OR NEW.audit_note IS DISTINCT FROM OLD.audit_note
      THEN
        IF auth.uid() IS NOT NULL AND v_role IS DISTINCT FROM 'AUDITOR' AND NOT v_is_admin THEN
          RAISE EXCEPTION 'Only an active AUDITOR or Admin can verify or flag audited payments.';
        END IF;

        IF NEW.status IS DISTINCT FROM OLD.status
          OR NEW.amount IS DISTINCT FROM OLD.amount
          OR NEW.tds IS DISTINCT FROM OLD.tds
          OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
          OR NEW.is_direct_bill IS DISTINCT FROM OLD.is_direct_bill
          OR NEW.payee_name IS DISTINCT FROM OLD.payee_name
          OR NEW.company_id IS DISTINCT FROM OLD.company_id
          OR NEW.source_bank_id IS DISTINCT FROM OLD.source_bank_id
          OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
          OR NEW.utr_number IS DISTINCT FROM OLD.utr_number
          OR NEW.cheque_number IS DISTINCT FROM OLD.cheque_number
          OR NEW.cheque_date IS DISTINCT FROM OLD.cheque_date
          OR NEW.receipt_file_path IS DISTINCT FROM OLD.receipt_file_path
          OR NEW.invoice_ref IS DISTINCT FROM OLD.invoice_ref
          OR NEW.due_date IS DISTINCT FROM OLD.due_date
          OR NEW.purpose IS DISTINCT FROM OLD.purpose
          OR NEW.sheet_date IS DISTINCT FROM OLD.sheet_date
          OR NEW.payment_type IS DISTINCT FROM OLD.payment_type
          OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode
          OR NEW.receipt_sent_at IS DISTINCT FROM OLD.receipt_sent_at
          OR NEW.receipt_sent_by IS DISTINCT FROM OLD.receipt_sent_by
        THEN
          RAISE EXCEPTION 'Auditor cannot modify financial or beneficiary data on a paid record.';
        END IF;

        IF NEW.audit_status = 'FLAGGED' THEN
          NEW.audited_by := NULL;
          NEW.audited_at := NULL;
        ELSE
          NEW.audit_status := 'AUDITED';
          NEW.audited_by := COALESCE(OLD.audited_by, NEW.audited_by, auth.uid());
          NEW.audited_at := COALESCE(OLD.audited_at, NEW.audited_at, NOW());
        END IF;

        NEW.updated_at := NOW();
        RETURN NEW;

      -- Exception B: Authorized staff (or verified server-side admin client) may update ONLY receipt_sent_at / receipt_sent_by
      ELSIF NEW.receipt_sent_at IS DISTINCT FROM OLD.receipt_sent_at
        OR NEW.receipt_sent_by IS DISTINCT FROM OLD.receipt_sent_by
      THEN
        IF NEW.status IS DISTINCT FROM OLD.status
          OR NEW.amount IS DISTINCT FROM OLD.amount
          OR NEW.tds IS DISTINCT FROM OLD.tds
          OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
          OR NEW.is_direct_bill IS DISTINCT FROM OLD.is_direct_bill
          OR NEW.payee_name IS DISTINCT FROM OLD.payee_name
          OR NEW.company_id IS DISTINCT FROM OLD.company_id
          OR NEW.source_bank_id IS DISTINCT FROM OLD.source_bank_id
          OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
          OR NEW.utr_number IS DISTINCT FROM OLD.utr_number
          OR NEW.cheque_number IS DISTINCT FROM OLD.cheque_number
          OR NEW.cheque_date IS DISTINCT FROM OLD.cheque_date
          OR NEW.receipt_file_path IS DISTINCT FROM OLD.receipt_file_path
          OR NEW.invoice_ref IS DISTINCT FROM OLD.invoice_ref
          OR NEW.due_date IS DISTINCT FROM OLD.due_date
          OR NEW.purpose IS DISTINCT FROM OLD.purpose
          OR NEW.sheet_date IS DISTINCT FROM OLD.sheet_date
          OR NEW.payment_type IS DISTINCT FROM OLD.payment_type
          OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode
          OR NEW.audited_at IS DISTINCT FROM OLD.audited_at
          OR NEW.audited_by IS DISTINCT FROM OLD.audited_by
          OR NEW.audit_status IS DISTINCT FROM OLD.audit_status
          OR NEW.audit_note IS DISTINCT FROM OLD.audit_note
        THEN
          RAISE EXCEPTION 'Cannot modify financial, settlement, or audit fields when updating receipt sent tracking.';
        END IF;

        IF auth.uid() IS NOT NULL THEN
          IF NEW.receipt_sent_at IS NULL THEN
            IF v_role IS DISTINCT FROM 'PREPARER' AND NOT v_is_admin THEN
              RAISE EXCEPTION 'Only a PREPARER or Admin can clear receipt sent confirmation.';
            END IF;
          ELSE
            IF v_role NOT IN ('PREPARER', 'VERIFIER', 'APPROVER') AND NOT v_is_admin THEN
              RAISE EXCEPTION 'Access denied: Unauthorized role for marking receipt sent.';
            END IF;
          END IF;
        END IF;

        NEW.updated_at := NOW();
        RETURN NEW;
      ELSE
        RAISE EXCEPTION 'Paid payment records are completely immutable.';
      END IF;
    END IF;

    -- 2. ZERO DIRECT FINANCIAL EDITS POST-DRAFT
    IF OLD.status <> 'DRAFT' THEN
      IF NEW.amount IS DISTINCT FROM OLD.amount
        OR NEW.tds IS DISTINCT FROM OLD.tds
        OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
        OR NEW.is_direct_bill IS DISTINCT FROM OLD.is_direct_bill
        OR NEW.payee_name IS DISTINCT FROM OLD.payee_name
        OR NEW.company_id IS DISTINCT FROM OLD.company_id
        OR NEW.invoice_ref IS DISTINCT FROM OLD.invoice_ref
        OR NEW.due_date IS DISTINCT FROM OLD.due_date
        OR NEW.purpose IS DISTINCT FROM OLD.purpose
        OR NEW.payment_type IS DISTINCT FROM OLD.payment_type
        OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode
        OR NEW.sheet_date IS DISTINCT FROM OLD.sheet_date
      THEN
        RAISE EXCEPTION 'Core financial parameters (amount, TDS, vendor/payee, invoice, due date, purpose, mode) are locked after submission.';
      END IF;

      -- Source bank can be adjusted by APPROVER only while in PENDING_APPROVAL or ON_HOLD
      IF NEW.source_bank_id IS DISTINCT FROM OLD.source_bank_id THEN
        IF OLD.status NOT IN ('PENDING_APPROVAL', 'ON_HOLD') OR (auth.uid() IS NOT NULL AND v_role IS DISTINCT FROM 'APPROVER' AND NOT v_is_admin) THEN
          RAISE EXCEPTION 'Source bank can only be changed by an APPROVER prior to final approval.';
        END IF;
      END IF;
    END IF;

    -- 3. ROLE-ENFORCED STATE TRANSITIONS
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      -- DRAFT -> PENDING_VERIFICATION: PREPARER or Admin
      IF OLD.status = 'DRAFT' AND NEW.status = 'PENDING_VERIFICATION' THEN
        IF auth.uid() IS NOT NULL AND v_role IS DISTINCT FROM 'PREPARER' AND NOT v_is_admin THEN
          RAISE EXCEPTION 'Only a PREPARER or Admin can submit drafts for verification.';
        END IF;
        NEW.submitted_at := COALESCE(NEW.submitted_at, NOW());
      END IF;

      -- PENDING_VERIFICATION -> PENDING_APPROVAL: VERIFIER or Approver/Admin override
      IF OLD.status = 'PENDING_VERIFICATION' AND NEW.status = 'PENDING_APPROVAL' THEN
        IF auth.uid() IS NOT NULL AND v_role IS DISTINCT FROM 'VERIFIER' AND v_role IS DISTINCT FROM 'APPROVER' AND NOT v_is_admin THEN
          RAISE EXCEPTION 'Only a VERIFIER or APPROVER can verify payments.';
        END IF;
        NEW.verified_by := COALESCE(NEW.verified_by, auth.uid());
        NEW.verified_at := COALESCE(NEW.verified_at, NOW());
      END IF;

      -- Return / Reject from PENDING_VERIFICATION: requires reason
      IF OLD.status = 'PENDING_VERIFICATION' AND NEW.status = 'REJECTED' THEN
        IF auth.uid() IS NOT NULL AND v_role IS DISTINCT FROM 'VERIFIER' AND v_role IS DISTINCT FROM 'APPROVER' AND NOT v_is_admin THEN
          RAISE EXCEPTION 'Only a VERIFIER or APPROVER can return or reject pending verifications.';
        END IF;
        IF btrim(COALESCE(NEW.rejection_reason, '')) = '' THEN
          RAISE EXCEPTION 'A mandatory rejection reason is required when rejecting or returning payments.';
        END IF;
      END IF;

      -- PENDING_APPROVAL / ON_HOLD -> APPROVED / ON_HOLD / REJECTED: APPROVER only (or Admin)
      -- Direct override from PENDING_VERIFICATION -> APPROVED: APPROVER only
      IF (OLD.status IN ('PENDING_APPROVAL', 'ON_HOLD') AND NEW.status IN ('APPROVED', 'ON_HOLD', 'REJECTED'))
         OR (OLD.status = 'PENDING_VERIFICATION' AND NEW.status = 'APPROVED')
      THEN
        IF auth.uid() IS NOT NULL AND v_role IS DISTINCT FROM 'APPROVER' AND NOT v_is_admin THEN
          RAISE EXCEPTION 'Only an APPROVER can approve, hold, or reject payments.';
        END IF;

        IF NEW.status = 'APPROVED' THEN
          NEW.approved_by := COALESCE(NEW.approved_by, auth.uid());
          NEW.approved_at := COALESCE(NEW.approved_at, NOW());
        END IF;

        IF NEW.status = 'REJECTED' THEN
          IF btrim(COALESCE(NEW.rejection_reason, '')) = '' THEN
            RAISE EXCEPTION 'A mandatory rejection reason is required when rejecting payments.';
          END IF;
        END IF;
      END IF;

      -- APPROVED -> PAID: PREPARER or Admin
      IF OLD.status = 'APPROVED' AND NEW.status = 'PAID' THEN
        IF auth.uid() IS NOT NULL AND v_role IS DISTINCT FROM 'PREPARER' AND NOT v_is_admin THEN
          RAISE EXCEPTION 'Only a PREPARER or Admin can mark approved payments as PAID.';
        END IF;

        IF NEW.payment_mode::text IN ('NEFT_RTGS', 'IMPS') THEN
          IF btrim(COALESCE(NEW.utr_number, '')) = '' THEN
            RAISE EXCEPTION 'A valid unique UTR reference number is required for NEFT/RTGS/IMPS payments.';
          END IF;
        ELSIF NEW.payment_mode::text = 'CHEQUE' THEN
          IF btrim(COALESCE(NEW.cheque_number, '')) = '' OR NEW.cheque_date IS NULL THEN
            RAISE EXCEPTION 'Cheque number and cheque date are required for Cheque settlements.';
          END IF;
        END IF;

        NEW.paid_by := COALESCE(NEW.paid_by, auth.uid());
        NEW.paid_at := COALESCE(NEW.paid_at, NOW());
      END IF;
    END IF;

    -- Always stamp updated_at
    NEW.updated_at := NOW();
  END IF;

  RETURN NEW;
END;
$$;

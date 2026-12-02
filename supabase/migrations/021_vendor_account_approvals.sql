-- =========================================================================
-- Migration 021: Vendor Account Creation Approval Workflow
-- Payment Desk (v2) - INDFURN & VINMORE
-- Lifecycle: PENDING_VERIFICATION -> PENDING_APPROVAL -> APPROVED -> CREATED (or REJECTED)
-- Idempotent & safe to run repeatedly in Supabase SQL Editor.
-- =========================================================================

-- 1. Extend public.notification_event enum idempotently
ALTER TYPE public.notification_event ADD VALUE IF NOT EXISTS 'VENDOR_REQUEST_SUBMITTED';
ALTER TYPE public.notification_event ADD VALUE IF NOT EXISTS 'VENDOR_REQUEST_VERIFIED';
ALTER TYPE public.notification_event ADD VALUE IF NOT EXISTS 'VENDOR_REQUEST_APPROVED';
ALTER TYPE public.notification_event ADD VALUE IF NOT EXISTS 'VENDOR_REQUEST_REJECTED';

-- 2. Create public.vendor_account_requests table
CREATE TABLE IF NOT EXISTS public.vendor_account_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  party_name TEXT NOT NULL,
  beneficiary_name TEXT NOT NULL,
  account_number TEXT NOT NULL,
  ifsc_code TEXT NOT NULL CHECK (ifsc_code ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  whatsapp_number TEXT,
  remarks TEXT,
  bank_beneficiary_code TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION' CHECK (
    status IN (
      'PENDING_VERIFICATION',
      'PENDING_APPROVAL',
      'APPROVED',
      'CREATED',
      'REJECTED'
    )
  ),
  created_by UUID NOT NULL REFERENCES public.profiles(id),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_by UUID REFERENCES public.profiles(id),
  verified_at TIMESTAMPTZ,
  approved_by UUID REFERENCES public.profiles(id),
  approved_at TIMESTAMPTZ,
  rejected_by UUID REFERENCES public.profiles(id),
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  account_created_by UUID REFERENCES public.profiles(id),
  account_created_at TIMESTAMPTZ,
  created_vendor_id UUID REFERENCES public.vendors(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Indexes
CREATE INDEX IF NOT EXISTS idx_vendor_account_requests_company_status
  ON public.vendor_account_requests (company_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_vendor_account_requests_created_by
  ON public.vendor_account_requests (created_by);

-- 4. updated_at Trigger
DROP TRIGGER IF EXISTS trg_vendor_account_requests_updated_at ON public.vendor_account_requests;
CREATE TRIGGER trg_vendor_account_requests_updated_at
  BEFORE UPDATE ON public.vendor_account_requests
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 5. Link column on public.notifications
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS vendor_request_id UUID REFERENCES public.vendor_account_requests(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_vendor_request_id
  ON public.notifications (vendor_request_id)
  WHERE vendor_request_id IS NOT NULL;

-- 6. Strict Multi-Company RLS Policies on public.vendor_account_requests
ALTER TABLE public.vendor_account_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "vendor_account_requests_select" ON public.vendor_account_requests;
CREATE POLICY "vendor_account_requests_select" ON public.vendor_account_requests
  FOR SELECT TO authenticated
  USING (
    public.has_company_access(company_id)
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = (SELECT auth.uid()) AND p.is_active = TRUE
    )
  );

DROP POLICY IF EXISTS "vendor_account_requests_insert" ON public.vendor_account_requests;
CREATE POLICY "vendor_account_requests_insert" ON public.vendor_account_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    public.has_company_access(company_id)
    AND created_by = (SELECT auth.uid())
    AND (
      public.get_my_role() IN ('PREPARER', 'VERIFIER')
      OR public.is_admin_user()
    )
  );

DROP POLICY IF EXISTS "vendor_account_requests_update" ON public.vendor_account_requests;
CREATE POLICY "vendor_account_requests_update" ON public.vendor_account_requests
  FOR UPDATE TO authenticated
  USING (
    public.has_company_access(company_id)
    AND (
      public.get_my_role() IN ('PREPARER', 'VERIFIER', 'APPROVER')
      OR public.is_admin_user()
    )
  )
  WITH CHECK (
    public.has_company_access(company_id)
    AND (
      public.get_my_role() IN ('PREPARER', 'VERIFIER', 'APPROVER')
      OR public.is_admin_user()
    )
  );

GRANT SELECT, INSERT, UPDATE ON public.vendor_account_requests TO authenticated;
GRANT ALL ON public.vendor_account_requests TO service_role;

-- 7. Realtime Zero-Lag Hardening
ALTER TABLE public.vendor_account_requests REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'vendor_account_requests'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.vendor_account_requests;
    END IF;
  END IF;
END $$;

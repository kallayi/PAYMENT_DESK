import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserContext } from '@/lib/auth';
import { VendorManagement } from '@/components/vendors/vendor-management';
import type { Vendor, VendorAccountRequest } from '@/types/database';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = {
  title: 'Vendors | Payment Desk',
  description: 'Lean beneficiary directory and vendor account approval workflow for active company.',
};

const VENDOR_REQUEST_SELECT = `
  *,
  creator:profiles!created_by(id, full_name, role),
  verifier:profiles!verified_by(id, full_name, role),
  approver:profiles!approved_by(id, full_name, role),
  rejecter:profiles!rejected_by(id, full_name, role),
  account_creator:profiles!account_created_by(id, full_name, role),
  created_vendor:vendors!created_vendor_id(*)
`;

export default async function VendorsPage() {
  const { user, profile, activeCompany } = await getCurrentUserContext();

  if (!user) {
    redirect('/login');
  }

  if (!profile || !profile.is_active) {
    redirect('/login?error=disabled');
  }

  const supabase = await createClient();

  let vendorsQuery = supabase
    .from('vendors')
    .select('*')
    .order('party_name', { ascending: true });

  let requestsQuery = supabase
    .from('vendor_account_requests')
    .select(VENDOR_REQUEST_SELECT)
    .order('created_at', { ascending: false });

  if (activeCompany) {
    vendorsQuery = vendorsQuery.eq('company_id', activeCompany.id);
    requestsQuery = requestsQuery.eq('company_id', activeCompany.id);
  }

  const [vendorsRes, requestsRes] = await Promise.all([vendorsQuery, requestsQuery]);

  if (requestsRes.error) {
    console.warn('[VendorsPage] Vendor requests fetch warning:', requestsRes.error.message);
  }

  const canManage =
    profile.role === 'PREPARER' || profile.role === 'VERIFIER' || profile.is_admin;

  return (
    <VendorManagement
      initialVendors={(vendorsRes.data || []) as Vendor[]}
      initialVendorRequests={(requestsRes.data || []) as unknown as VendorAccountRequest[]}
      activeCompany={activeCompany}
      canManage={canManage}
      userRole={profile.role}
      isAdmin={profile.is_admin}
      currentUserId={user.id}
    />
  );
}

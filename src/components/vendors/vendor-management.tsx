'use client';

import * as React from 'react';
import { Plus, Edit2, Loader2, Building2, Download, Upload, ShieldCheck } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { ActiveFilters } from '@/components/ui/active-filters';
import { FilterToolbar } from '@/components/ui/filter-toolbar';
import { SearchInput } from '@/components/ui/search-input';
import { createVendor, updateVendor, toggleVendorActive } from '@/actions/vendors';
import { VendorImportModal } from '@/components/vendors/vendor-import-modal';
import {
  VendorApprovalsPanel,
  VendorAccountRequestModal,
} from '@/components/vendors/vendor-approvals-panel';
import { PaymentUrlSync, usePaymentHighlight } from '@/components/layout/payment-url-sync';
import { leanVendorSchema, type LeanVendorInput } from '@/lib/validators';
import { getBankNameFromIfsc, resolveBankNameFromIfsc } from '@/lib/bank-names';
import type { Company, UserRole, Vendor, VendorAccountRequest } from '@/types/database';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface VendorManagementProps {
  initialVendors: Vendor[];
  initialVendorRequests?: VendorAccountRequest[];
  activeCompany?: Company | null;
  canManage?: boolean;
  userRole?: UserRole;
  isAdmin?: boolean;
  currentUserId?: string;
}

type VendorMainTab = 'directory' | 'approvals';

function getBankChip(ifsc: string | null | undefined) {
  if (!ifsc || ifsc.length < 4) return null;
  const prefix = ifsc.slice(0, 4).toUpperCase();
  if (prefix === 'UTIB') {
    return { label: 'AXIS', color: 'bg-rose-50 text-rose-800 border-rose-200' };
  }
  if (prefix === 'SIBL') {
    return { label: 'SIB', color: 'bg-blue-50 text-blue-800 border-blue-200' };
  }
  if (prefix === 'HDFC') {
    return { label: 'HDFC', color: 'bg-sky-50 text-sky-800 border-sky-200' };
  }
  if (prefix === 'KKBK') {
    return { label: 'KOTAK', color: 'bg-red-50 text-red-800 border-red-200' };
  }
  return { label: prefix, color: 'bg-slate-100 text-slate-700 border-slate-200' };
}

export function VendorManagement({
  initialVendors,
  initialVendorRequests = [],
  activeCompany = null,
  canManage = true,
  userRole = 'PREPARER',
  isAdmin = false,
  currentUserId = '',
}: VendorManagementProps) {
  const [vendors, setVendors] = React.useState<Vendor[]>(initialVendors);
  const [vendorRequests, setVendorRequests] =
    React.useState<VendorAccountRequest[]>(initialVendorRequests);
  const [activeTab, setActiveTab] = React.useState<VendorMainTab>('directory');
  const [search, setSearch] = React.useState('');
  const [isAddModalOpen, setIsAddModalOpen] = React.useState(false);
  const [isRequestModalOpen, setIsRequestModalOpen] = React.useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = React.useState(false);
  const [isExportingExcel, setIsExportingExcel] = React.useState(false);
  const [editingVendor, setEditingVendor] = React.useState<Vendor | null>(null);
  const [isPending, startTransition] = React.useTransition();

  const { highlightedId, triggerHighlight } = usePaymentHighlight();
  const handleUrlParams = React.useCallback(
    ({ tab, highlightId }: { tab: string | null; section: string | null; highlightId: string | null }) => {
      if (tab?.toLowerCase() === 'approvals') {
        setActiveTab('approvals');
      } else if (highlightId) {
        setActiveTab('approvals');
      }
      if (highlightId) {
        triggerHighlight(highlightId);
      }
    },
    [triggerHighlight]
  );

  React.useEffect(() => {
    setVendors(initialVendors);
  }, [initialVendors]);

  React.useEffect(() => {
    setVendorRequests(initialVendorRequests);
  }, [initialVendorRequests]);

  const openApprovalCount = React.useMemo(
    () =>
      vendorRequests.filter((r) =>
        ['PENDING_VERIFICATION', 'PENDING_APPROVAL', 'APPROVED'].includes(r.status)
      ).length,
    [vendorRequests]
  );

  const canRequestVendor =
    userRole === 'PREPARER' || userRole === 'VERIFIER' || isAdmin;

  const [addBankManuallyEdited, setAddBankManuallyEdited] = React.useState(false);
  const [editBankManuallyEdited, setEditBankManuallyEdited] = React.useState(false);

  // React Hook Form for Add Vendor
  const addForm = useForm<LeanVendorInput>({
    resolver: zodResolver(leanVendorSchema),
    defaultValues: {
      party_name: '',
      beneficiary_name: '',
      account_number: '',
      ifsc_code: '',
      bank_name: '',
      remarks: '',
    },
  });

  // React Hook Form for Edit Vendor
  const editForm = useForm<LeanVendorInput>({
    resolver: zodResolver(leanVendorSchema),
    defaultValues: {
      party_name: '',
      beneficiary_name: '',
      account_number: '',
      ifsc_code: '',
      bank_name: '',
      remarks: '',
    },
  });

  const filteredVendors = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return vendors;
    return vendors.filter(
      (v) =>
        (v.party_name || v.name || '').toLowerCase().includes(q) ||
        (v.beneficiary_name || '').toLowerCase().includes(q) ||
        (v.account_number || v.bank_account_no || '').toLowerCase().includes(q) ||
        (v.ifsc_code || '').toLowerCase().includes(q) ||
        (v.bank_name || getBankNameFromIfsc(v.ifsc_code)).toLowerCase().includes(q)
    );
  }, [vendors, search]);

  function openCreateModal() {
    setAddBankManuallyEdited(false);
    addForm.reset({
      party_name: '',
      beneficiary_name: '',
      account_number: '',
      ifsc_code: '',
      bank_name: '',
      remarks: '',
    });
    setIsAddModalOpen(true);
  }

  function openEditModal(vendor: Vendor) {
    const autoBank = resolveBankNameFromIfsc(vendor.ifsc_code);
    const existingBank = (vendor.bank_name || '').trim();
    setEditBankManuallyEdited(Boolean(existingBank && existingBank !== autoBank));
    setEditingVendor(vendor);
    editForm.reset({
      party_name: vendor.party_name || vendor.name,
      beneficiary_name: vendor.beneficiary_name || vendor.name,
      account_number: vendor.account_number || vendor.bank_account_no || '',
      ifsc_code: vendor.ifsc_code || '',
      bank_name: existingBank || autoBank,
      remarks: vendor.remarks || vendor.notes || '',
    });
  }

  function onAddSubmit(data: LeanVendorInput) {
    startTransition(async () => {
      const res = await createVendor({
        ...data,
        company_id: activeCompany?.id,
      });

      if (!res.success) {
        toast.error(res.error);
      } else {
        toast.success(`Registered vendor "${res.data.party_name || res.data.name}"`);
        setVendors((prev) =>
          [...prev, res.data].sort((a, b) =>
            (a.party_name || a.name || '').localeCompare(b.party_name || b.name || '')
          )
        );
        setIsAddModalOpen(false);
      }
    });
  }

  function onEditSubmit(data: LeanVendorInput) {
    if (!editingVendor) return;
    startTransition(async () => {
      const res = await updateVendor(editingVendor.id, data);
      if (!res.success) {
        toast.error(res.error);
      } else {
        toast.success(`Updated vendor "${res.data.party_name || res.data.name}"`);
        setVendors((prev) =>
          prev.map((v) => (v.id === editingVendor.id ? res.data : v))
        );
        setEditingVendor(null);
      }
    });
  }

  function handleToggleActive(vendorId: string) {
    const prevVendors = vendors;
    setVendors((prev) =>
      prev.map((v) => (v.id === vendorId ? { ...v, is_active: !v.is_active } : v))
    );

    startTransition(async () => {
      const res = await toggleVendorActive(vendorId);
      if (!res.success) {
        setVendors(prevVendors);
        toast.error(res.error);
      } else {
        toast.info(
          `Vendor "${res.data.party_name || res.data.name}" is now ${res.data.is_active ? 'Active' : 'Inactive'}`
        );
        setVendors((prev) =>
          prev.map((v) => (v.id === vendorId ? res.data : v))
        );
      }
    });
  }

  async function handleExportExcel() {
    setIsExportingExcel(true);
    try {
      const res = await fetch('/api/vendors/export');
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Export failed' }));
        toast.error(err.error || 'Failed to export vendors Excel.');
        return;
      }

      const blob = await res.blob();
      const contentDisposition = res.headers.get('Content-Disposition') || '';
      const filenameMatch = contentDisposition.match(/filename="?([^"]+)"?/i);
      const companyCode = (activeCompany?.code || 'INDFURN').toUpperCase();
      const todayStr = new Date().toISOString().split('T')[0];
      const filename = filenameMatch?.[1] || `${companyCode}_Vendors_${todayStr}.xlsx`;

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success(`Exported ${filename}`);
    } catch {
      toast.error('Network error while exporting vendor Excel.');
    } finally {
      setIsExportingExcel(false);
    }
  }

  return (
    <div>
      <PaymentUrlSync onParams={handleUrlParams} />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div className="hidden sm:block">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">Vendor Master</h1>
            {activeCompany && (
              <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200">
                {activeCompany.name}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Beneficiary master, bank bulk upload exports, and new vendor account approval workflow.
          </p>
        </div>

        {activeTab === 'directory' && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={handleExportExcel}
              disabled={isExportingExcel}
              className="flex-1 sm:flex-initial min-h-[40px] px-3.5 rounded-lg border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer"
            >
              {isExportingExcel ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-500" />
              ) : (
                <Upload className="w-4 h-4 text-slate-500" />
              )}
              <span>Export Excel</span>
            </Button>

            {canManage && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsImportModalOpen(true)}
                className="flex-1 sm:flex-initial min-h-[40px] px-3.5 rounded-lg border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4 text-brand" />
                <span>Import Excel</span>
              </Button>
            )}

            {canRequestVendor && (
              <Button
                type="button"
                variant={isAdmin ? 'outline' : 'default'}
                onClick={() => setIsRequestModalOpen(true)}
                className={
                  isAdmin
                    ? 'w-full sm:w-auto min-h-[40px] px-3.5 rounded-lg border-brand text-brand hover:bg-brand-tint text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer shrink-0'
                    : 'w-full sm:w-auto min-h-[42px] sm:min-h-[40px] px-4 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer shrink-0'
                }
              >
                <Plus className="w-4 h-4" />
                <span>Request New Vendor</span>
              </Button>
            )}

            {isAdmin && (
              <Button
                type="button"
                onClick={openCreateModal}
                className="w-full sm:w-auto min-h-[42px] sm:min-h-[40px] px-4 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>Add Vendor</span>
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Top 2-Tab Switcher: Vendor Directory | Account Approvals */}
      <div className="flex items-center gap-1.5 border-b border-slate-200 pb-2 mb-4 overflow-x-auto scrollbar-none">
        <button
          type="button"
          onClick={() => setActiveTab('directory')}
          className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap inline-flex items-center gap-2 transition-colors shrink-0 cursor-pointer ${
            activeTab === 'directory'
              ? 'bg-brand text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Building2 className="w-3.5 h-3.5" />
          <span>Vendor Directory</span>
          <span
            className={`tabular-nums text-[11px] px-1.5 py-0.5 rounded-full ${
              activeTab === 'directory'
                ? 'bg-white/20 text-white'
                : 'bg-slate-100 text-slate-700'
            }`}
          >
            {vendors.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('approvals')}
          className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap inline-flex items-center gap-2 transition-colors shrink-0 cursor-pointer ${
            activeTab === 'approvals'
              ? 'bg-brand text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>Account Approvals</span>
          <span
            className={`tabular-nums text-[11px] px-1.5 py-0.5 rounded-full ${
              activeTab === 'approvals'
                ? 'bg-white/20 text-white'
                : openApprovalCount > 0
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-slate-100 text-slate-700'
            }`}
          >
            {openApprovalCount}
          </span>
        </button>
      </div>

      {activeTab === 'approvals' ? (
        <VendorApprovalsPanel
          requests={vendorRequests}
          onRequestsChange={setVendorRequests}
          onVendorActivated={(newVendor) => {
            setVendors((prev) => {
              const exists = prev.some((v) => v.id === newVendor.id);
              const next = exists
                ? prev.map((v) => (v.id === newVendor.id ? newVendor : v))
                : [...prev, newVendor];
              return next.sort((a, b) =>
                (a.party_name || a.name || '').localeCompare(b.party_name || b.name || '')
              );
            });
          }}
          userRole={userRole}
          isAdmin={isAdmin}
          currentUserId={currentUserId}
          activeCompanyName={activeCompany?.name || 'INDFURN'}
          highlightedId={highlightedId}
          defaultFilter="ACTION_NEEDED"
          showNewRequestButton={canRequestVendor}
        />
      ) : (
        <>

      {/* Search Bar */}
      <FilterToolbar className="mb-4">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search by trade name, beneficiary, bank, or IFSC..."
          className="sm:max-w-md"
        />
        <ActiveFilters
          shown={filteredVendors.length}
          total={vendors.length}
          filters={search ? [{ key: 'q', label: `Search: ${search}`, onRemove: () => setSearch('') }] : []}
          onClearAll={() => setSearch('')}
        />
      </FilterToolbar>

      {/* Desktop Table (md+) */}
      <div className="hidden md:block bg-white rounded-xl border border-slate-200 overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="py-3 pl-5 pr-3">Party Name (Trade Name)</th>
              <th className="py-3 px-3">Beneficiary Name (Bank A/C)</th>
              <th className="py-3 px-3">Account Number</th>
              <th className="py-3 px-3">IFSC Code</th>
              <th className="py-3 px-3">Payable Bank</th>
              <th className="py-3 px-3">Status</th>
              {canManage && <th className="py-3 pl-3 pr-5 text-right">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm">
            {filteredVendors.length === 0 ? (
              <tr>
                <td colSpan={canManage ? 7 : 6} className="py-12 text-center text-xs text-slate-500">
                  <div className="w-9 h-9 rounded-full bg-slate-100 flex items-center justify-center mx-auto mb-2 text-slate-400">
                    <Building2 className="w-4 h-4" />
                  </div>
                  No vendors found for {activeCompany?.name || 'this workspace'}.
                </td>
              </tr>
            ) : (
              filteredVendors.map((v) => {
                const partyName = v.party_name || v.name;
                const benName = v.beneficiary_name || v.name;
                const accNo = v.account_number || v.bank_account_no;
                const bankChip = getBankChip(v.ifsc_code);
                const payableBank =
                  (v.bank_name || '').trim() || getBankNameFromIfsc(v.ifsc_code);

                return (
                  <tr key={v.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3.5 pl-5 pr-3">
                      <div className="font-bold text-slate-900">{partyName}</div>
                      {v.remarks && (
                        <div className="text-xs text-slate-400 line-clamp-1">{v.remarks}</div>
                      )}
                    </td>
                    <td className="py-3.5 px-3 text-xs font-semibold text-slate-700">
                      {benName}
                    </td>
                    <td className="py-3.5 px-3 text-xs text-slate-700 font-mono tabular-nums">
                      {accNo || '—'}
                    </td>
                    <td className="py-3.5 px-3">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-mono font-bold text-slate-800">
                          {v.ifsc_code || '—'}
                        </span>
                        {bankChip && (
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.2 rounded border ${bankChip.color}`}
                          >
                            {bankChip.label}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-3 text-xs font-medium text-slate-700">
                      {payableBank}
                    </td>
                    <td className="py-3.5 px-3">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-semibold ${v.is_active ? 'text-emerald-700' : 'text-slate-400'
                          }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${v.is_active ? 'bg-emerald-600' : 'bg-slate-300'
                            }`}
                        />
                        {v.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canManage && (
                      <td className="py-3.5 pl-3 pr-5 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => openEditModal(v)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleActive(v.id)}
                            disabled={isPending}
                            className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${v.is_active
                              ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                              }`}
                          >
                            {v.is_active ? 'Disable' : 'Enable'}
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile Vendor Cards (< md) */}
      <div className="md:hidden space-y-3">
        {filteredVendors.length === 0 ? (
          <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-xs text-slate-500">
            No vendors registered in {activeCompany?.name || 'this workspace'}.
          </div>
        ) : (
          filteredVendors.map((v) => {
            const partyName = v.party_name || v.name;
            const benName = v.beneficiary_name || v.name;
            const accNo = v.account_number || v.bank_account_no;
            const bankChip = getBankChip(v.ifsc_code);
            const payableBank =
              (v.bank_name || '').trim() || getBankNameFromIfsc(v.ifsc_code);

            return (
              <div
                key={v.id}
                className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5 shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-slate-900 break-words">{partyName}</div>
                    <div className="text-xs text-slate-600 mt-0.5 break-words">
                      Beneficiary: <span className="font-semibold text-slate-800">{benName}</span>
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold shrink-0 ${v.is_active ? 'text-emerald-700' : 'text-slate-400'
                      }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${v.is_active ? 'bg-emerald-600' : 'bg-slate-300'
                        }`}
                    />
                    {v.is_active ? 'Active' : 'Inactive'}
                  </span>
                </div>

                <div className="text-xs text-slate-600 font-mono break-all">
                  A/C: <span className="font-bold text-slate-800">{accNo || '—'}</span>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap text-xs">
                  <span className="text-slate-500">IFSC:</span>
                  <span className="font-mono font-bold text-slate-800">{v.ifsc_code || '—'}</span>
                  {bankChip && (
                    <span
                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${bankChip.color}`}
                    >
                      {bankChip.label}
                    </span>
                  )}
                </div>

                <div className="text-xs text-slate-600">
                  Payable Bank: <span className="font-semibold text-slate-800">{payableBank}</span>
                </div>

                {v.remarks && (
                  <div className="text-xs text-slate-500 italic bg-slate-50 p-2 rounded-md break-words">
                    {v.remarks}
                  </div>
                )}

                {canManage && (
                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => openEditModal(v)}
                      className="min-h-[40px] px-3.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleActive(v.id)}
                      disabled={isPending}
                      className={`min-h-[40px] px-3.5 rounded-lg border text-xs font-semibold cursor-pointer ${v.is_active
                        ? 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        }`}
                    >
                      {v.is_active ? 'Disable' : 'Enable'}
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
        </>
      )}

      {/* DIALOG: REQUEST NEW VENDOR ACCOUNT (Approval Workflow) */}
      {canRequestVendor && (
        <VendorAccountRequestModal
          open={isRequestModalOpen}
          onOpenChange={setIsRequestModalOpen}
          activeCompanyName={activeCompany?.name || 'INDFURN'}
          userRole={userRole}
          onSuccess={(savedReq) => {
            setVendorRequests((prev) => [savedReq, ...prev]);
            setActiveTab('approvals');
            triggerHighlight(savedReq.id);
          }}
        />
      )}

      {/* DIALOG: ADD VENDOR */}
      <Dialog open={isAddModalOpen} onOpenChange={setIsAddModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Vendor</DialogTitle>
            <DialogDescription>
              Register supplier beneficiary details for {activeCompany?.name || 'the active workspace'}.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={addForm.handleSubmit(onAddSubmit)} className="space-y-4">
            <div>
              <Label htmlFor="av-party" className="block text-xs font-semibold text-slate-700 mb-1">
                Party Name (Trade Name) <span className="text-rose-600">*</span>
              </Label>
              <Input
                id="av-party"
                {...addForm.register('party_name')}
                placeholder="e.g. Naas Hardware"
                disabled={isPending}
                className="w-full min-h-[42px]"
              />
              {addForm.formState.errors.party_name && (
                <p className="text-[11px] text-rose-600 mt-1">
                  {addForm.formState.errors.party_name.message}
                </p>
              )}
            </div>

            <div>
              <Label htmlFor="av-ben" className="block text-xs font-semibold text-slate-700 mb-1">
                Beneficiary Name (Bank Account Holder) <span className="text-rose-600">*</span>
              </Label>
              <Input
                id="av-ben"
                {...addForm.register('beneficiary_name')}
                placeholder="e.g. Manoj (Exact name on bank statement)"
                disabled={isPending}
                className="w-full min-h-[42px]"
              />
              {addForm.formState.errors.beneficiary_name && (
                <p className="text-[11px] text-rose-600 mt-1">
                  {addForm.formState.errors.beneficiary_name.message}
                </p>
              )}
            </div>

            <div>
              <Label htmlFor="av-acc" className="block text-xs font-semibold text-slate-700 mb-1">
                Account Number <span className="text-rose-600">*</span>
              </Label>
              <Input
                id="av-acc"
                type="text"
                {...addForm.register('account_number')}
                placeholder="e.g. 918020012345678"
                disabled={isPending}
                className="w-full min-h-[42px] font-mono tabular-nums"
              />
              {addForm.formState.errors.account_number && (
                <p className="text-[11px] text-rose-600 mt-1">
                  {addForm.formState.errors.account_number.message}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label htmlFor="av-ifsc" className="block text-xs font-semibold text-slate-700 mb-1">
                  IFSC Code (11-chars) <span className="text-rose-600">*</span>
                </Label>
                <Input
                  id="av-ifsc"
                  type="text"
                  maxLength={11}
                  {...addForm.register('ifsc_code')}
                  onChange={(e) => {
                    const nextIfsc = e.target.value.toUpperCase();
                    addForm.setValue('ifsc_code', nextIfsc);
                    if (!addBankManuallyEdited) {
                      addForm.setValue('bank_name', resolveBankNameFromIfsc(nextIfsc));
                    }
                  }}
                  placeholder="e.g. UTIB0001462"
                  disabled={isPending}
                  className="w-full min-h-[42px] uppercase font-mono font-bold"
                />
                {addForm.formState.errors.ifsc_code && (
                  <p className="text-[11px] text-rose-600 mt-1">
                    {addForm.formState.errors.ifsc_code.message}
                  </p>
                )}
              </div>
              <div>
                <Label htmlFor="av-bank" className="block text-xs font-semibold text-slate-700 mb-1">
                  Payable Bank
                </Label>
                <Input
                  id="av-bank"
                  type="text"
                  {...addForm.register('bank_name')}
                  onChange={(e) => {
                    const val = e.target.value;
                    addForm.setValue('bank_name', val);
                    setAddBankManuallyEdited(val.trim().length > 0);
                  }}
                  placeholder="Auto-fills from IFSC"
                  disabled={isPending}
                  className="w-full min-h-[42px]"
                />
              </div>
            </div>

            <div>
              <Label htmlFor="av-remarks" className="block text-xs font-semibold text-slate-700 mb-1">
                Remarks (Optional)
              </Label>
              <Textarea
                id="av-remarks"
                {...addForm.register('remarks')}
                rows={2}
                placeholder="Optional supplier notes"
                disabled={isPending}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsAddModalOpen(false)}
                disabled={isPending}
                className="min-h-[40px] cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isPending}
                className="min-h-[40px] bg-[#7F1D1D] hover:bg-[#991B1B] text-white cursor-pointer font-semibold"
              >
                {isPending ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Saving...</span>
                  </span>
                ) : (
                  'Save Vendor'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* DIALOG: EDIT VENDOR */}
      <Dialog
        open={Boolean(editingVendor)}
        onOpenChange={(open) => {
          if (!open) setEditingVendor(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Vendor</DialogTitle>
            <DialogDescription>
              Update supplier trade name or banking beneficiary credentials.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={editForm.handleSubmit(onEditSubmit)} className="space-y-4">
            <div>
              <Label htmlFor="ev-party" className="block text-xs font-semibold text-slate-700 mb-1">
                Party Name (Trade Name) <span className="text-rose-600">*</span>
              </Label>
              <Input
                id="ev-party"
                {...editForm.register('party_name')}
                disabled={isPending}
                className="w-full min-h-[42px]"
              />
              {editForm.formState.errors.party_name && (
                <p className="text-[11px] text-rose-600 mt-1">
                  {editForm.formState.errors.party_name.message}
                </p>
              )}
            </div>

            <div>
              <Label htmlFor="ev-ben" className="block text-xs font-semibold text-slate-700 mb-1">
                Beneficiary Name (Bank Account Holder) <span className="text-rose-600">*</span>
              </Label>
              <Input
                id="ev-ben"
                {...editForm.register('beneficiary_name')}
                disabled={isPending}
                className="w-full min-h-[42px]"
              />
              {editForm.formState.errors.beneficiary_name && (
                <p className="text-[11px] text-rose-600 mt-1">
                  {editForm.formState.errors.beneficiary_name.message}
                </p>
              )}
            </div>

            <div>
              <Label htmlFor="ev-acc" className="block text-xs font-semibold text-slate-700 mb-1">
                Account Number <span className="text-rose-600">*</span>
              </Label>
              <Input
                id="ev-acc"
                type="text"
                {...editForm.register('account_number')}
                disabled={isPending}
                className="w-full min-h-[42px] font-mono tabular-nums"
              />
              {editForm.formState.errors.account_number && (
                <p className="text-[11px] text-rose-600 mt-1">
                  {editForm.formState.errors.account_number.message}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label htmlFor="ev-ifsc" className="block text-xs font-semibold text-slate-700 mb-1">
                  IFSC Code (11-chars) <span className="text-rose-600">*</span>
                </Label>
                <Input
                  id="ev-ifsc"
                  type="text"
                  maxLength={11}
                  {...editForm.register('ifsc_code')}
                  onChange={(e) => {
                    const nextIfsc = e.target.value.toUpperCase();
                    editForm.setValue('ifsc_code', nextIfsc);
                    if (!editBankManuallyEdited) {
                      editForm.setValue('bank_name', resolveBankNameFromIfsc(nextIfsc));
                    }
                  }}
                  disabled={isPending}
                  className="w-full min-h-[42px] uppercase font-mono font-bold"
                />
                {editForm.formState.errors.ifsc_code && (
                  <p className="text-[11px] text-rose-600 mt-1">
                    {editForm.formState.errors.ifsc_code.message}
                  </p>
                )}
              </div>
              <div>
                <Label htmlFor="ev-bank" className="block text-xs font-semibold text-slate-700 mb-1">
                  Payable Bank
                </Label>
                <Input
                  id="ev-bank"
                  type="text"
                  {...editForm.register('bank_name')}
                  onChange={(e) => {
                    const val = e.target.value;
                    editForm.setValue('bank_name', val);
                    setEditBankManuallyEdited(val.trim().length > 0);
                  }}
                  placeholder="Auto-fills from IFSC"
                  disabled={isPending}
                  className="w-full min-h-[42px]"
                />
              </div>
            </div>

            <div>
              <Label htmlFor="ev-remarks" className="block text-xs font-semibold text-slate-700 mb-1">
                Remarks (Optional)
              </Label>
              <Textarea
                id="ev-remarks"
                {...editForm.register('remarks')}
                rows={2}
                disabled={isPending}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditingVendor(null)}
                disabled={isPending}
                className="min-h-[40px] cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isPending}
                className="min-h-[40px] bg-[#7F1D1D] hover:bg-[#991B1B] text-white cursor-pointer font-semibold"
              >
                {isPending ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Saving...</span>
                  </span>
                ) : (
                  'Save Changes'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* DIALOG: BULK IMPORT VENDORS */}
      {canManage && (
        <VendorImportModal
          open={isImportModalOpen}
          onOpenChange={setIsImportModalOpen}
          activeCompany={activeCompany}
        />
      )}
    </div>
  );
}

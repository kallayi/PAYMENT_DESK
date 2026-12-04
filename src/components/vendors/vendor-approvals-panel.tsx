'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  CheckCircle2,
  XCircle,
  Clock,
  Copy,
  Check,
  Edit2,
  Loader2,
  Plus,
  Search,
  Building2,
  Landmark,
  ShieldCheck,
  AlertTriangle,
  Sparkles,
  Phone,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  createVendorAccountRequest,
  resubmitVendorAccountRequest,
  verifyVendorAccountRequest,
  approveVendorAccountRequest,
  rejectVendorAccountRequest,
  markVendorAccountCreated,
} from '@/actions/vendor-requests';
import {
  vendorAccountRequestSchema,
  type VendorAccountRequestInput,
} from '@/lib/validators';
import { getBankNameFromIfsc, resolveBankNameFromIfsc } from '@/lib/bank-names';
import { formatActionTimestamp } from '@/lib/format';
import type {
  UserRole,
  Vendor,
  VendorAccountRequest,
  VendorAccountRequestStatus,
} from '@/types/database';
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

export type VendorApprovalFilter =
  | 'ACTION_NEEDED'
  | 'PENDING_VERIFICATION'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'CREATED'
  | 'REJECTED'
  | 'ALL';

interface VendorAccountRequestModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeCompanyName?: string;
  userRole: UserRole;
  editingRequest?: VendorAccountRequest | null;
  onSuccess?: (request: VendorAccountRequest, mode: 'create' | 'resubmit') => void;
}

export function VendorAccountRequestModal({
  open,
  onOpenChange,
  activeCompanyName = 'Active Company',
  userRole,
  editingRequest = null,
  onSuccess,
}: VendorAccountRequestModalProps) {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();
  const [bankManuallyEdited, setBankManuallyEdited] = React.useState(false);

  const isEditMode = Boolean(editingRequest);
  const isVerifier = userRole === 'VERIFIER';

  const form = useForm<VendorAccountRequestInput>({
    resolver: zodResolver(vendorAccountRequestSchema),
    defaultValues: {
      party_name: '',
      beneficiary_name: '',
      account_number: '',
      ifsc_code: '',
      bank_name: '',
      whatsapp_number: '',
      remarks: '',
    },
  });

  React.useEffect(() => {
    if (open) {
      if (editingRequest) {
        const autoBank = resolveBankNameFromIfsc(editingRequest.ifsc_code);
        const existingBank = (editingRequest.bank_name || '').trim();
        setBankManuallyEdited(Boolean(existingBank && existingBank !== autoBank));
        form.reset({
          party_name: editingRequest.party_name || '',
          beneficiary_name: editingRequest.beneficiary_name || '',
          account_number: editingRequest.account_number || '',
          ifsc_code: (editingRequest.ifsc_code || '').toUpperCase(),
          bank_name: existingBank || autoBank,
          whatsapp_number: editingRequest.whatsapp_number || '',
          remarks: editingRequest.remarks || '',
        });
      } else {
        setBankManuallyEdited(false);
        form.reset({
          party_name: '',
          beneficiary_name: '',
          account_number: '',
          ifsc_code: '',
          bank_name: '',
          whatsapp_number: '',
          remarks: '',
        });
      }
    }
  }, [open, editingRequest, form]);

  const watchedIfsc = form.watch('ifsc_code') || '';
  const watchedBankName = form.watch('bank_name') || '';
  const detectedBankName =
    watchedBankName.trim() ||
    (watchedIfsc.trim().length >= 4 ? getBankNameFromIfsc(watchedIfsc) : '—');

  const handleSubmit = (values: VendorAccountRequestInput) => {
    startTransition(async () => {
      if (editingRequest) {
        const res = await resubmitVendorAccountRequest(editingRequest.id, values);
        if (!res.success) {
          toast.error(res.error);
          return;
        }
        toast.success(`Resubmitted vendor request for "${res.data.party_name}"`);
        onSuccess?.(res.data, 'resubmit');
        onOpenChange(false);
        router.refresh();
      } else {
        const res = await createVendorAccountRequest(values);
        if (!res.success) {
          toast.error(res.error);
          return;
        }
        const stageText =
          res.data.status === 'PENDING_APPROVAL'
            ? 'sent directly to Owner for Approval'
            : 'submitted for Verifier & Owner approval';
        toast.success(`Vendor request "${res.data.party_name}" ${stageText}.`);
        onSuccess?.(res.data, 'create');
        onOpenChange(false);
        router.refresh();
      }
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!isPending) onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-w-md max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isEditMode ? 'Edit & Resubmit Vendor Request' : 'Request New Vendor Account'}
          </DialogTitle>
          <DialogDescription>
            {isEditMode
              ? `Correct the details below and resubmit for ${activeCompanyName}.`
              : `Submit beneficiary details for ${activeCompanyName} approval before registering in bank.`}
          </DialogDescription>
        </DialogHeader>

        {isEditMode && editingRequest?.rejection_reason && (
          <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-0.5">
            <div className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>Previous Rejection Reason</span>
            </div>
            <p className="leading-snug">{editingRequest.rejection_reason}</p>
          </div>
        )}

        <div className="p-2.5 rounded-lg bg-brand-tint border border-brand/20 text-[11px] text-slate-700 leading-snug">
          {isVerifier
            ? 'Submitting as Verifier: this request is pre-verified and goes straight to Owner (Approver) for final approval.'
            : 'Submits for Verifier & Owner approval before activation in Vendor Directory.'}
        </div>

        <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-3.5">
          <div>
            <Label htmlFor="vr-party" className="block text-xs font-semibold text-slate-700 mb-1">
              Party Name (Trade Name) <span className="text-rose-600">*</span>
            </Label>
            <Input
              id="vr-party"
              {...form.register('party_name')}
              placeholder="e.g. Naas Hardware"
              disabled={isPending}
              className="w-full min-h-[42px]"
            />
            {form.formState.errors.party_name && (
              <p className="text-[11px] text-rose-600 mt-1">
                {form.formState.errors.party_name.message}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="vr-ben" className="block text-xs font-semibold text-slate-700 mb-1">
              Beneficiary Name (Bank Account Holder) <span className="text-rose-600">*</span>
            </Label>
            <Input
              id="vr-ben"
              {...form.register('beneficiary_name')}
              placeholder="Exact name as per bank passbook / cheque"
              disabled={isPending}
              className="w-full min-h-[42px]"
            />
            {form.formState.errors.beneficiary_name && (
              <p className="text-[11px] text-rose-600 mt-1">
                {form.formState.errors.beneficiary_name.message}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="vr-acc" className="block text-xs font-semibold text-slate-700 mb-1">
              Account Number <span className="text-rose-600">*</span>
            </Label>
            <Input
              id="vr-acc"
              type="text"
              {...form.register('account_number')}
              placeholder="e.g. 918020012345678"
              disabled={isPending}
              className="w-full min-h-[42px] font-mono tabular-nums"
            />
            {form.formState.errors.account_number && (
              <p className="text-[11px] text-rose-600 mt-1">
                {form.formState.errors.account_number.message}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="vr-ifsc" className="block text-xs font-semibold text-slate-700 mb-1">
                IFSC Code (11-chars) <span className="text-rose-600">*</span>
              </Label>
              <Input
                id="vr-ifsc"
                type="text"
                maxLength={11}
                {...form.register('ifsc_code')}
                onChange={(e) => {
                  const nextIfsc = e.target.value.toUpperCase();
                  form.setValue('ifsc_code', nextIfsc, {
                    shouldValidate: form.formState.isSubmitted,
                  });
                  if (!bankManuallyEdited) {
                    form.setValue('bank_name', resolveBankNameFromIfsc(nextIfsc));
                  }
                }}
                placeholder="e.g. UTIB0001462"
                disabled={isPending}
                className="w-full min-h-[42px] uppercase font-mono font-bold"
              />
              {form.formState.errors.ifsc_code && (
                <p className="text-[11px] text-rose-600 mt-1">
                  {form.formState.errors.ifsc_code.message}
                </p>
              )}
            </div>

            <div>
              <Label htmlFor="vr-bank" className="block text-xs font-semibold text-slate-700 mb-1">
                Payable Bank
              </Label>
              <Input
                id="vr-bank"
                type="text"
                {...form.register('bank_name')}
                onChange={(e) => {
                  const val = e.target.value;
                  form.setValue('bank_name', val);
                  setBankManuallyEdited(val.trim().length > 0);
                }}
                placeholder="Auto-fills from IFSC (or type bank)"
                disabled={isPending}
                className="w-full min-h-[42px]"
              />
              {detectedBankName !== '—' && (
                <div className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700">
                  <Landmark className="w-3 h-3 text-brand shrink-0" />
                  <span>{detectedBankName}</span>
                </div>
              )}
            </div>
          </div>

          <div>
            <Label htmlFor="vr-wa" className="block text-xs font-semibold text-slate-700 mb-1">
              WhatsApp Number (Optional)
            </Label>
            <Input
              id="vr-wa"
              type="tel"
              {...form.register('whatsapp_number')}
              placeholder="e.g. 9847012345"
              disabled={isPending}
              className="w-full min-h-[40px]"
            />
            {form.formState.errors.whatsapp_number && (
              <p className="text-[11px] text-rose-600 mt-1">
                {form.formState.errors.whatsapp_number.message}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="vr-remarks" className="block text-xs font-semibold text-slate-700 mb-1">
              Remarks (Optional)
            </Label>
            <Textarea
              id="vr-remarks"
              {...form.register('remarks')}
              rows={2}
              placeholder="Optional supplier notes or payment context"
              disabled={isPending}
            />
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
              className="min-h-[40px] cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isPending}
              className="min-h-[40px] bg-brand hover:bg-brand-hover text-white font-semibold cursor-pointer"
            >
              {isPending ? (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isEditMode ? 'Resubmitting...' : 'Submitting...'}</span>
                </span>
              ) : isEditMode ? (
                'Save & Resubmit'
              ) : (
                'Submit Request'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface VendorApprovalsPanelProps {
  requests: VendorAccountRequest[];
  onRequestsChange?: React.Dispatch<React.SetStateAction<VendorAccountRequest[]>>;
  onVendorActivated?: (vendor: Vendor) => void;
  userRole: UserRole;
  isAdmin: boolean;
  currentUserId: string;
  activeCompanyName?: string;
  highlightedId?: string | null;
  defaultFilter?: VendorApprovalFilter;
  showNewRequestButton?: boolean;
}

function getStatusBadgeMeta(status: VendorAccountRequestStatus) {
  switch (status) {
    case 'PENDING_VERIFICATION':
      return {
        label: 'Pending Verification',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'PENDING_APPROVAL':
      return {
        label: 'Pending Approval',
        className: 'bg-blue-50 text-blue-800 border-blue-200',
      };
    case 'APPROVED':
      return {
        label: 'Approved — Create in Bank',
        className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'CREATED':
      return {
        label: 'Created & Active',
        className: 'bg-emerald-100 text-emerald-900 border-emerald-300',
      };
    case 'REJECTED':
      return {
        label: 'Rejected',
        className: 'bg-rose-50 text-rose-800 border-rose-200',
      };
  }
}

function isActionNeededForRole(
  req: VendorAccountRequest,
  userRole: UserRole,
  isAdmin: boolean,
  currentUserId: string
): boolean {
  if (isAdmin) {
    return (
      req.status === 'PENDING_VERIFICATION' ||
      req.status === 'PENDING_APPROVAL' ||
      req.status === 'APPROVED' ||
      req.status === 'REJECTED'
    );
  }
  if (userRole === 'PREPARER') {
    return (
      req.status === 'APPROVED' ||
      (req.status === 'REJECTED' && req.created_by === currentUserId)
    );
  }
  if (userRole === 'VERIFIER') {
    return (
      req.status === 'PENDING_VERIFICATION' ||
      req.status === 'APPROVED' ||
      (req.status === 'REJECTED' && req.created_by === currentUserId)
    );
  }
  if (userRole === 'APPROVER') {
    return req.status === 'PENDING_APPROVAL' || req.status === 'PENDING_VERIFICATION';
  }
  return false;
}

function ProgressTrail({ req }: { req: VendorAccountRequest }) {
  const step1Done = true;
  const step2Done = Boolean(req.verified_at);
  const step2Override = !req.verified_at && (req.status === 'APPROVED' || req.status === 'CREATED');
  const step3Done = Boolean(req.approved_at);
  const step4Created = req.status === 'CREATED';
  const isRejected = req.status === 'REJECTED';

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10.5px]">
      <div
        className={`px-2 py-1.5 rounded-md border ${
          step1Done
            ? 'bg-slate-50 border-slate-200 text-slate-800'
            : 'bg-white border-slate-100 text-slate-400'
        }`}
      >
        <div className="font-semibold text-slate-900 truncate">1. Requested</div>
        <div className="text-[10px] text-slate-600 truncate">
          {req.creator?.full_name || '—'}
        </div>
        <div className="text-[9.5px] text-slate-400 tabular-nums truncate">
          {formatActionTimestamp(req.submitted_at || req.created_at)}
        </div>
      </div>

      <div
        className={`px-2 py-1.5 rounded-md border ${
          step2Done
            ? 'bg-emerald-50/50 border-emerald-200 text-slate-800'
            : step2Override
              ? 'bg-slate-50 border-slate-200 text-slate-500'
              : 'bg-white border-slate-100 text-slate-400'
        }`}
      >
        <div className="font-semibold truncate">2. Verified</div>
        <div className="text-[10px] truncate">
          {step2Done
            ? req.verifier?.full_name || '—'
            : step2Override
              ? 'Direct approval'
              : isRejected
                ? '—'
                : 'Pending'}
        </div>
        <div className="text-[9.5px] text-slate-400 tabular-nums truncate">
          {step2Done ? formatActionTimestamp(req.verified_at) : '—'}
        </div>
      </div>

      <div
        className={`px-2 py-1.5 rounded-md border ${
          step3Done
            ? 'bg-emerald-50/50 border-emerald-200 text-slate-800'
            : isRejected && req.verified_at
              ? 'bg-rose-50/40 border-rose-200 text-rose-700'
              : 'bg-white border-slate-100 text-slate-400'
        }`}
      >
        <div className="font-semibold truncate">3. Approved</div>
        <div className="text-[10px] truncate">
          {step3Done
            ? req.approver?.full_name || '—'
            : isRejected
              ? 'Not Approved'
              : 'Pending'}
        </div>
        <div className="text-[9.5px] text-slate-400 tabular-nums truncate">
          {step3Done ? formatActionTimestamp(req.approved_at) : '—'}
        </div>
      </div>

      <div
        className={`px-2 py-1.5 rounded-md border ${
          step4Created
            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
            : isRejected
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-white border-slate-100 text-slate-400'
        }`}
      >
        <div className="font-semibold truncate">
          {isRejected ? '4. Rejected' : '4. Created'}
        </div>
        <div className="text-[10px] truncate">
          {step4Created
            ? req.account_creator?.full_name || '—'
            : isRejected
              ? req.rejecter?.full_name || '—'
              : 'Pending'}
        </div>
        <div className="text-[9.5px] text-slate-400 tabular-nums truncate">
          {step4Created
            ? formatActionTimestamp(req.account_created_at)
            : isRejected
              ? formatActionTimestamp(req.rejected_at)
              : '—'}
        </div>
      </div>
    </div>
  );
}

export function VendorApprovalsPanel({
  requests: propRequests,
  onRequestsChange,
  onVendorActivated,
  userRole,
  isAdmin,
  currentUserId,
  activeCompanyName = 'INDFURN',
  highlightedId = null,
  defaultFilter = 'ACTION_NEEDED',
  showNewRequestButton = true,
}: VendorApprovalsPanelProps) {
  const router = useRouter();
  const [, startRefreshTransition] = React.useTransition();

  const [localRequests, setLocalRequests] = React.useState<VendorAccountRequest[]>(propRequests);
  React.useEffect(() => {
    setLocalRequests(propRequests);
  }, [propRequests]);

  const requests = onRequestsChange ? propRequests : localRequests;
  const setRequests = onRequestsChange || setLocalRequests;

  const [filter, setFilter] = React.useState<VendorApprovalFilter>(defaultFilter);
  const [search, setSearch] = React.useState('');
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  // Modals
  const [isRequestModalOpen, setIsRequestModalOpen] = React.useState(false);
  const [editingRequest, setEditingRequest] = React.useState<VendorAccountRequest | null>(null);

  const [rejectingRequest, setRejectingRequest] = React.useState<VendorAccountRequest | null>(null);
  const [rejectionReason, setRejectionReason] = React.useState('');
  const [isRejecting, setIsRejecting] = React.useState(false);

  const [creatingRequest, setCreatingRequest] = React.useState<VendorAccountRequest | null>(null);
  const [bankBeneficiaryCode, setBankBeneficiaryCode] = React.useState('');
  const [isMarkingCreated, setIsMarkingCreated] = React.useState(false);

  const canSubmitNew =
    showNewRequestButton &&
    (userRole === 'PREPARER' || userRole === 'VERIFIER' || isAdmin);
  const canVerify = userRole === 'VERIFIER' || isAdmin;
  const canApprove = userRole === 'APPROVER' || isAdmin;
  const canMarkCreated = userRole === 'PREPARER' || userRole === 'VERIFIER' || isAdmin;

  const refreshServerState = React.useCallback(() => {
    startRefreshTransition(() => {
      router.refresh();
    });
  }, [router]);

  // Auto-switch filter when highlightedId points to a request outside current filter
  React.useEffect(() => {
    if (!highlightedId) return;
    const target = requests.find((r) => r.id === highlightedId);
    if (!target) return;

    const visibleInCurrent =
      filter === 'ALL' ||
      (filter === 'ACTION_NEEDED' &&
        isActionNeededForRole(target, userRole, isAdmin, currentUserId)) ||
      filter === target.status;

    if (!visibleInCurrent) {
      setFilter(target.status);
    }
  }, [highlightedId, requests, filter, userRole, isAdmin, currentUserId]);

  const counts = React.useMemo(() => {
    const c = {
      ACTION_NEEDED: 0,
      PENDING_VERIFICATION: 0,
      PENDING_APPROVAL: 0,
      APPROVED: 0,
      CREATED: 0,
      REJECTED: 0,
      ALL: requests.length,
    };
    for (const r of requests) {
      if (r.status in c) {
        c[r.status] += 1;
      }
      if (isActionNeededForRole(r, userRole, isAdmin, currentUserId)) {
        c.ACTION_NEEDED += 1;
      }
    }
    return c;
  }, [requests, userRole, isAdmin, currentUserId]);

  const filteredRequests = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter((r) => {
      if (filter === 'ACTION_NEEDED') {
        if (!isActionNeededForRole(r, userRole, isAdmin, currentUserId)) return false;
      } else if (filter !== 'ALL' && r.status !== filter) {
        return false;
      }

      if (!q) return true;
      return (
        r.party_name.toLowerCase().includes(q) ||
        r.beneficiary_name.toLowerCase().includes(q) ||
        r.account_number.toLowerCase().includes(q) ||
        r.ifsc_code.toLowerCase().includes(q) ||
        (r.bank_beneficiary_code || '').toLowerCase().includes(q)
      );
    });
  }, [requests, filter, search, userRole, isAdmin, currentUserId]);

  const copyField = async (reqId: string, field: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      const key = `${reqId}:${field}`;
      setCopiedKey(key);
      toast.success(`Copied ${label}`);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      toast.error(`Could not copy ${label}.`);
    }
  };

  const handleVerify = async (req: VendorAccountRequest) => {
    const previous = requests;
    setBusyId(req.id);
    setRequests((prev) =>
      prev.map((r) =>
        r.id === req.id
          ? { ...r, status: 'PENDING_APPROVAL', verified_at: new Date().toISOString() }
          : r
      )
    );
    try {
      const res = await verifyVendorAccountRequest(req.id);
      if (!res.success) {
        setRequests(previous);
        toast.error(res.error);
        return;
      }
      setRequests((prev) => prev.map((r) => (r.id === req.id ? res.data : r)));
      toast.success(`Verified "${req.party_name}" and forwarded for Owner approval.`);
      refreshServerState();
    } catch {
      setRequests(previous);
      toast.error('Network error while verifying vendor request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleApprove = async (req: VendorAccountRequest) => {
    const previous = requests;
    setBusyId(req.id);
    setRequests((prev) =>
      prev.map((r) =>
        r.id === req.id
          ? { ...r, status: 'APPROVED', approved_at: new Date().toISOString() }
          : r
      )
    );
    try {
      const res = await approveVendorAccountRequest(req.id);
      if (!res.success) {
        setRequests(previous);
        toast.error(res.error);
        return;
      }
      setRequests((prev) => prev.map((r) => (r.id === req.id ? res.data : r)));
      toast.success(`Approved vendor "${req.party_name}" — Accounts notified to create in bank.`);
      refreshServerState();
    } catch {
      setRequests(previous);
      toast.error('Network error while approving vendor request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingRequest) return;
    const reason = rejectionReason.trim();
    if (reason.length < 2) {
      toast.error('Please enter a short rejection reason.');
      return;
    }

    const target = rejectingRequest;
    const previous = requests;
    setIsRejecting(true);
    setRequests((prev) =>
      prev.map((r) =>
        r.id === target.id
          ? {
              ...r,
              status: 'REJECTED',
              rejection_reason: reason,
              rejected_at: new Date().toISOString(),
            }
          : r
      )
    );
    setRejectingRequest(null);
    setRejectionReason('');

    try {
      const res = await rejectVendorAccountRequest({
        request_id: target.id,
        rejection_reason: reason,
      });
      if (!res.success) {
        setRequests(previous);
        toast.error(res.error);
        return;
      }
      setRequests((prev) => prev.map((r) => (r.id === target.id ? res.data : r)));
      toast.success(`Returned "${target.party_name}" with reason.`);
      refreshServerState();
    } catch {
      setRequests(previous);
      toast.error('Network error while rejecting vendor request.');
    } finally {
      setIsRejecting(false);
    }
  };

  const handleConfirmMarkCreated = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!creatingRequest) return;

    const target = creatingRequest;
    setIsMarkingCreated(true);
    try {
      const res = await markVendorAccountCreated({
        request_id: target.id,
        bank_beneficiary_code: bankBeneficiaryCode.trim() || null,
      });
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      setRequests((prev) => prev.map((r) => (r.id === target.id ? res.data.request : r)));
      onVendorActivated?.(res.data.vendor);
      setCreatingRequest(null);
      setBankBeneficiaryCode('');
      toast.success(`"${target.party_name}" marked created & activated in Vendor Directory!`);
      refreshServerState();
    } catch {
      toast.error('Network error while activating vendor account.');
    } finally {
      setIsMarkingCreated(false);
    }
  };

  const renderActions = (req: VendorAccountRequest, mobile: boolean = false) => {
    const isBusy = busyId === req.id;
    const btnHeight = mobile ? 'min-h-[40px]' : 'min-h-[34px]';
    const isCreator = req.created_by === currentUserId;

    if (req.status === 'PENDING_VERIFICATION') {
      const showVerifyBtn = canVerify;
      const showOverrideBtn = canApprove;
      const showReturnBtn = canVerify || canApprove;

      if (!showVerifyBtn && !showOverrideBtn) {
        return (
          <span className="text-[11px] text-slate-400 italic">Awaiting Verification</span>
        );
      }

      return (
        <div className={`flex flex-wrap items-center gap-1.5 ${mobile ? 'justify-end' : 'justify-end'}`}>
          {showReturnBtn && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setRejectingRequest(req);
                setRejectionReason('');
              }}
              className={`${btnHeight} px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-rose-200 hover:bg-rose-50 text-slate-700 hover:text-rose-700 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50`}
            >
              <XCircle className="w-3.5 h-3.5 text-rose-500" />
              <span>Return</span>
            </button>
          )}
          {showVerifyBtn && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => handleVerify(req)}
              className={`${btnHeight} px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-50`}
            >
              {isBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              <span>Verify & Forward</span>
            </button>
          )}
          {showOverrideBtn && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => handleApprove(req)}
              className={`${btnHeight} px-3 py-1.5 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-50`}
              title="Owner direct approval override"
            >
              {isBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>{showVerifyBtn ? 'Approve' : 'Approve Vendor'}</span>
            </button>
          )}
        </div>
      );
    }

    if (req.status === 'PENDING_APPROVAL') {
      if (!canApprove) {
        return (
          <span className="text-[11px] text-slate-400 italic">Awaiting Approval</span>
        );
      }
      return (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              setRejectingRequest(req);
              setRejectionReason('');
            }}
            className={`${btnHeight} px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-rose-200 hover:bg-rose-50 text-slate-700 hover:text-rose-700 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50`}
          >
            <XCircle className="w-3.5 h-3.5 text-rose-500" />
            <span>Reject</span>
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => handleApprove(req)}
            className={`${btnHeight} px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-50`}
          >
            {isBusy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>Approve Vendor</span>
          </button>
        </div>
      );
    }

    if (req.status === 'APPROVED') {
      if (!canMarkCreated) {
        return (
          <span className="text-[11px] text-emerald-700 font-medium">
            Awaiting Accounts Bank Entry
          </span>
        );
      }

      return (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => copyField(req.id, 'btn-name', req.beneficiary_name, 'Beneficiary Name')}
            className={`${btnHeight} px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer`}
          >
            {copiedKey === `${req.id}:btn-name` ? (
              <Check className="w-3 h-3 text-emerald-600" />
            ) : (
              <Copy className="w-3 h-3 text-slate-400" />
            )}
            <span>Copy Name</span>
          </button>
          <button
            type="button"
            onClick={() => copyField(req.id, 'btn-acc', req.account_number, 'Account Number')}
            className={`${btnHeight} px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer`}
          >
            {copiedKey === `${req.id}:btn-acc` ? (
              <Check className="w-3 h-3 text-emerald-600" />
            ) : (
              <Copy className="w-3 h-3 text-slate-400" />
            )}
            <span>Copy A/C</span>
          </button>
          <button
            type="button"
            onClick={() => copyField(req.id, 'btn-ifsc', req.ifsc_code, 'IFSC Code')}
            className={`${btnHeight} px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer`}
          >
            {copiedKey === `${req.id}:btn-ifsc` ? (
              <Check className="w-3 h-3 text-emerald-600" />
            ) : (
              <Copy className="w-3 h-3 text-slate-400" />
            )}
            <span>Copy IFSC</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setCreatingRequest(req);
              setBankBeneficiaryCode('');
            }}
            className={`${btnHeight} px-3 py-1.5 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Mark Account Created</span>
          </button>
        </div>
      );
    }

    if (req.status === 'REJECTED') {
      if (isCreator || isAdmin) {
        return (
          <button
            type="button"
            onClick={() => {
              setEditingRequest(req);
              setIsRequestModalOpen(true);
            }}
            className={`${btnHeight} px-3 py-1.5 rounded-lg border border-brand text-brand hover:bg-brand-tint text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer`}
          >
            <Edit2 className="w-3.5 h-3.5" />
            <span>Edit & Resubmit</span>
          </button>
        );
      }
      return <span className="text-[11px] text-rose-600 font-medium">Returned</span>;
    }

    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
        <CheckCircle2 className="w-3.5 h-3.5" />
        <span>Active in Directory</span>
      </span>
    );
  };

  const filterPills: Array<{ id: VendorApprovalFilter; label: string; count: number }> = [
    { id: 'ACTION_NEEDED', label: 'Action Needed', count: counts.ACTION_NEEDED },
    { id: 'PENDING_VERIFICATION', label: 'Pending Verification', count: counts.PENDING_VERIFICATION },
    { id: 'PENDING_APPROVAL', label: 'Pending Approval', count: counts.PENDING_APPROVAL },
    { id: 'APPROVED', label: 'Approved (To Create)', count: counts.APPROVED },
    { id: 'CREATED', label: 'Created', count: counts.CREATED },
    { id: 'REJECTED', label: 'Rejected', count: counts.REJECTED },
  ];

  return (
    <div className="space-y-4">
      {/* Filter Pills + Search + Primary Request Action */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="relative w-full sm:max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search party, beneficiary, A/C, IFSC..."
              className="w-full min-h-[40px] pl-9 pr-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
            />
          </div>

          {canSubmitNew && (
            <Button
              type="button"
              onClick={() => {
                setEditingRequest(null);
                setIsRequestModalOpen(true);
              }}
              className="w-full sm:w-auto min-h-[40px] px-4 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-sm cursor-pointer shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>New Vendor Request</span>
            </Button>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          {filterPills.map((pill) => {
            const isActive = filter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setFilter(pill.id)}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span>{pill.label}</span>
                <span
                  className={`tabular-nums text-[10.5px] px-1.5 py-0.2 rounded-full ${
                    isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {pill.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Empty State */}
      {filteredRequests.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-2">
          <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center mx-auto text-slate-400">
            <Building2 className="w-5 h-5" />
          </div>
          <p className="text-sm font-semibold text-slate-900">
            No vendor account requests in this view
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {filter === 'ACTION_NEEDED'
              ? 'All caught up — nothing requires your immediate action.'
              : 'Try switching status filters above or clearing your search.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {/* DESKTOP TABLE (lg+) */}
          <div className="hidden lg:block bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3 pl-4 pr-3">Vendor & Bank Account</th>
                  <th className="py-3 px-3">4-Step Approval Trail (IST)</th>
                  <th className="py-3 pl-3 pr-4 text-right w-72">Status & Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRequests.map((req) => {
                  const statusMeta = getStatusBadgeMeta(req.status);
                  const bankName = (req.bank_name || '').trim() || getBankNameFromIfsc(req.ifsc_code);
                  const isHighlighted = highlightedId === req.id;

                  return (
                    <tr
                      key={req.id}
                      data-vendor-request-id={req.id}
                      className={`align-top transition-colors ${
                        isHighlighted
                          ? 'ring-2 ring-inset ring-brand bg-brand-tint/60 animate-pulse'
                          : 'hover:bg-slate-50/60'
                      }`}
                    >
                      {/* Vendor & Bank Details */}
                      <td className="py-3.5 pl-4 pr-3 min-w-[260px] max-w-[330px]">
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-bold text-sm text-slate-900 break-words">
                            {req.party_name}
                          </div>
                        </div>

                        <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-700">
                          <span className="text-slate-500">Beneficiary:</span>
                          <span className="font-semibold break-words">{req.beneficiary_name}</span>
                          <button
                            type="button"
                            onClick={() =>
                              copyField(req.id, 'ben', req.beneficiary_name, 'Beneficiary Name')
                            }
                            title="Copy Beneficiary Name"
                            className="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                          >
                            {copiedKey === `${req.id}:ben` ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>

                        <div className="mt-1 flex items-center gap-1.5 font-mono text-xs text-slate-800">
                          <span className="text-slate-500 font-sans">A/C:</span>
                          <span className="font-bold tabular-nums break-all">
                            {req.account_number}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              copyField(req.id, 'acc', req.account_number, 'Account Number')
                            }
                            title="Copy Account Number"
                            className="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                          >
                            {copiedKey === `${req.id}:acc` ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>

                        <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-bold text-xs text-slate-800">
                            {req.ifsc_code}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyField(req.id, 'ifsc', req.ifsc_code, 'IFSC Code')}
                            title="Copy IFSC Code"
                            className="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                          >
                            {copiedKey === `${req.id}:ifsc` ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700">
                            {bankName}
                          </span>
                        </div>

                        {(req.whatsapp_number || req.remarks || req.bank_beneficiary_code) && (
                          <div className="mt-2 space-y-1 text-[11px] text-slate-500">
                            {req.whatsapp_number && (
                              <div className="inline-flex items-center gap-1 mr-2">
                                <Phone className="w-3 h-3" />
                                <span>{req.whatsapp_number}</span>
                              </div>
                            )}
                            {req.bank_beneficiary_code && (
                              <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-mono text-[10px] font-semibold">
                                Bank Code: {req.bank_beneficiary_code}
                              </div>
                            )}
                            {req.remarks && (
                              <div className="text-slate-500 italic break-words">
                                {req.remarks}
                              </div>
                            )}
                          </div>
                        )}

                        {req.status === 'REJECTED' && req.rejection_reason && (
                          <div className="mt-2 p-2 rounded-md bg-rose-50 border border-rose-200 text-[11px] text-rose-800">
                            <span className="font-bold">Rejected: </span>
                            {req.rejection_reason}
                          </div>
                        )}
                      </td>

                      {/* 4-Step Progress Trail */}
                      <td className="py-3.5 px-3 min-w-[340px]">
                        <ProgressTrail req={req} />
                      </td>

                      {/* Status & Role Actions */}
                      <td className="py-3.5 pl-3 pr-4 text-right">
                        <div className="flex flex-col items-end gap-2.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-bold ${statusMeta.className}`}
                          >
                            {req.status === 'CREATED' || req.status === 'APPROVED' ? (
                              <CheckCircle2 className="w-3 h-3" />
                            ) : req.status === 'REJECTED' ? (
                              <XCircle className="w-3 h-3" />
                            ) : (
                              <Clock className="w-3 h-3" />
                            )}
                            <span>{statusMeta.label}</span>
                          </span>
                          {renderActions(req, false)}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* MOBILE CARDS (< lg) */}
          <div className="lg:hidden space-y-3">
            {filteredRequests.map((req) => {
              const statusMeta = getStatusBadgeMeta(req.status);
              const bankName = (req.bank_name || '').trim() || getBankNameFromIfsc(req.ifsc_code);
              const isHighlighted = highlightedId === req.id;

              return (
                <article
                  key={req.id}
                  data-vendor-request-id={req.id}
                  className={`bg-white rounded-xl border p-4 shadow-sm space-y-3 transition-all ${
                    isHighlighted
                      ? 'border-brand ring-2 ring-brand animate-pulse'
                      : 'border-slate-200'
                  }`}
                >
                  {/* Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-bold text-slate-900 break-words">
                        {req.party_name}
                      </h3>
                      <div className="mt-0.5 flex items-center gap-1 text-xs text-slate-600 flex-wrap">
                        <span>Beneficiary:</span>
                        <span className="font-semibold text-slate-800 break-words">
                          {req.beneficiary_name}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            copyField(req.id, 'm-ben', req.beneficiary_name, 'Beneficiary Name')
                          }
                          aria-label="Copy beneficiary name"
                          className="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-700 cursor-pointer"
                        >
                          {copiedKey === `${req.id}:m-ben` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold shrink-0 ${statusMeta.className}`}
                    >
                      {statusMeta.label}
                    </span>
                  </div>

                  {/* Bank A/C & IFSC Block */}
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-mono break-all text-slate-800">
                        <span className="font-sans text-slate-500">A/C: </span>
                        <span className="font-bold">{req.account_number}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          copyField(req.id, 'm-acc', req.account_number, 'Account Number')
                        }
                        aria-label="Copy account number"
                        className="p-1.5 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-slate-900 cursor-pointer shrink-0"
                      >
                        {copiedKey === `${req.id}:m-acc` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-slate-500">IFSC:</span>
                        <span className="font-mono font-bold text-slate-800">
                          {req.ifsc_code}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-semibold text-slate-700">
                          {bankName}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => copyField(req.id, 'm-ifsc', req.ifsc_code, 'IFSC Code')}
                        aria-label="Copy IFSC code"
                        className="p-1.5 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-slate-900 cursor-pointer shrink-0"
                      >
                        {copiedKey === `${req.id}:m-ifsc` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Optional details */}
                  {(req.whatsapp_number || req.remarks || req.bank_beneficiary_code) && (
                    <div className="text-xs text-slate-600 space-y-1">
                      {req.whatsapp_number && (
                        <div className="inline-flex items-center gap-1 text-[11px] text-slate-500 mr-2">
                          <Phone className="w-3 h-3" />
                          <span>{req.whatsapp_number}</span>
                        </div>
                      )}
                      {req.bank_beneficiary_code && (
                        <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-mono text-[10.5px] font-semibold">
                          Bank Code: {req.bank_beneficiary_code}
                        </div>
                      )}
                      {req.remarks && (
                        <div className="p-2 rounded-md bg-slate-50 text-[11px] text-slate-600 italic break-words">
                          {req.remarks}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Rejection Reason */}
                  {req.status === 'REJECTED' && req.rejection_reason && (
                    <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                      <span className="font-bold">Rejection Reason: </span>
                      <span>{req.rejection_reason}</span>
                    </div>
                  )}

                  {/* 4-Step Mini Progress Trail */}
                  <ProgressTrail req={req} />

                  {/* Actions */}
                  <div className="pt-2 border-t border-slate-100">
                    {renderActions(req, true)}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* MODAL: NEW OR EDIT/RESUBMIT VENDOR REQUEST */}
      <VendorAccountRequestModal
        open={isRequestModalOpen}
        onOpenChange={(nextOpen) => {
          setIsRequestModalOpen(nextOpen);
          if (!nextOpen) setEditingRequest(null);
        }}
        activeCompanyName={activeCompanyName}
        userRole={userRole}
        editingRequest={editingRequest}
        onSuccess={(savedReq, mode) => {
          if (mode === 'create') {
            setRequests((prev) => [savedReq, ...prev]);
          } else {
            setRequests((prev) =>
              prev.map((r) => (r.id === savedReq.id ? savedReq : r))
            );
          }
          setFilter(savedReq.status);
        }}
      />

      {/* MODAL: RETURN / REJECT VENDOR REQUEST */}
      <Dialog
        open={Boolean(rejectingRequest)}
        onOpenChange={(open) => {
          if (!open && !isRejecting) {
            setRejectingRequest(null);
            setRejectionReason('');
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-slate-900">
              {rejectingRequest?.status === 'PENDING_VERIFICATION'
                ? 'Return Vendor Account Request'
                : 'Reject Vendor Account Request'}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              State clearly what needs correction so the requester can edit and resubmit.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleConfirmReject} className="space-y-4 py-1">
            {rejectingRequest && (
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="font-bold text-slate-900">{rejectingRequest.party_name}</div>
                <div className="text-slate-600">
                  Beneficiary: {rejectingRequest.beneficiary_name}
                </div>
                <div className="font-mono text-[11px] text-slate-500">
                  A/C: {rejectingRequest.account_number} · {rejectingRequest.ifsc_code}
                </div>
              </div>
            )}

            <div>
              <Label htmlFor="vr-reject-reason" className="block text-xs font-semibold text-slate-700 mb-1">
                Reason <span className="text-rose-600">*</span>
              </Label>
              <Textarea
                id="vr-reject-reason"
                rows={3}
                required
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                disabled={isRejecting}
                placeholder="e.g., Beneficiary name does not match GST/cheque copy, or wrong IFSC code..."
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRejectingRequest(null)}
                disabled={isRejecting}
                className="min-h-[40px] cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isRejecting}
                className="min-h-[40px] bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
              >
                {isRejecting ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving...</span>
                  </span>
                ) : (
                  'Confirm Return / Reject'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* MODAL: MARK ACCOUNT CREATED & ACTIVATE */}
      <Dialog
        open={Boolean(creatingRequest)}
        onOpenChange={(open) => {
          if (!open && !isMarkingCreated) {
            setCreatingRequest(null);
            setBankBeneficiaryCode('');
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-slate-900">
              Mark Bank Account Created
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Confirm that this beneficiary has been created in the bank portal. This automatically activates the vendor in Vendor Directory.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleConfirmMarkCreated} className="space-y-4 py-1">
            {creatingRequest && (
              <div className="p-3 rounded-lg bg-emerald-50/60 border border-emerald-200 text-xs space-y-1">
                <div className="font-bold text-slate-900">{creatingRequest.party_name}</div>
                <div className="text-slate-700">
                  Beneficiary: <span className="font-semibold">{creatingRequest.beneficiary_name}</span>
                </div>
                <div className="font-mono text-[11px] text-slate-700">
                  A/C: {creatingRequest.account_number} · {creatingRequest.ifsc_code} (
                  {(creatingRequest.bank_name || '').trim() ||
                    getBankNameFromIfsc(creatingRequest.ifsc_code)}
                  )
                </div>
              </div>
            )}

            <div>
              <Label htmlFor="vr-bank-code" className="block text-xs font-semibold text-slate-700 mb-1">
                Bank Beneficiary Code (Optional)
              </Label>
              <Input
                id="vr-bank-code"
                type="text"
                maxLength={60}
                value={bankBeneficiaryCode}
                onChange={(e) => setBankBeneficiaryCode(e.target.value)}
                disabled={isMarkingCreated}
                placeholder="e.g. NewVendorHDFC4421 (optional)"
                className="min-h-[40px] font-mono"
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Optional short reference code from Axis Neo / Bank portal.
              </p>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreatingRequest(null)}
                disabled={isMarkingCreated}
                className="min-h-[40px] cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isMarkingCreated}
                className="min-h-[40px] bg-brand hover:bg-brand-hover text-white font-semibold cursor-pointer"
              >
                {isMarkingCreated ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Activating...</span>
                  </span>
                ) : (
                  'Confirm & Activate Vendor'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

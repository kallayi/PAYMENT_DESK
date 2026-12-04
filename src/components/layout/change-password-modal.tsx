'use client';

import * as React from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { changeMyPassword } from '@/actions/auth';
import { changeMyPasswordSchema } from '@/lib/validators';

interface ChangePasswordModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fullName: string;
  username?: string | null;
}

export function ChangePasswordModal({
  open,
  onOpenChange,
  fullName,
  username,
}: ChangePasswordModalProps) {
  const [currentPassword, setCurrentPassword] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const [showCurrent, setShowCurrent] = React.useState(false);
  const [showNew, setShowNew] = React.useState(false);
  const [showConfirm, setShowConfirm] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrent(false);
      setShowNew(false);
      setShowConfirm(false);
      setErrorMessage(null);
      setIsSubmitting(false);
    }
  }, [open]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    setErrorMessage(null);

    const parsed = changeMyPasswordSchema.safeParse({
      currentPassword,
      newPassword,
      confirmPassword,
    });
    if (!parsed.success) {
      setErrorMessage(parsed.error.issues[0]?.message || 'Please check your password inputs.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await changeMyPassword(parsed.data);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to update password.');
        return;
      }

      toast.success('Password updated successfully.');
      onOpenChange(false);
    } catch {
      setErrorMessage('Unexpected error while updating password. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!isSubmitting) {
          onOpenChange(nextOpen);
        }
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-bold text-slate-900">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-brand/10 text-brand shrink-0">
              <KeyRound className="w-4 h-4" />
            </span>
            <span>Change Password</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-500">
            Update your own sign-in password without signing out.
          </DialogDescription>
        </DialogHeader>

        {/* Read-only locked account identity strip */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 space-y-1">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 truncate">
                {fullName}
              </div>
              {username && (
                <div className="text-[11px] font-mono text-slate-500 truncate">
                  @{username}
                </div>
              )}
            </div>
            <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 shrink-0">
              <Lock className="w-3 h-3 text-slate-400" />
              <span>Locked</span>
            </span>
          </div>
          <p className="text-[11px] leading-snug text-slate-500">
            Only your password can be updated here. Username and access permissions are managed by Admin.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="change-pw-current">Current Password</Label>
            <div className="relative">
              <Input
                id="change-pw-current"
                type={showCurrent ? 'text' : 'password'}
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting}
                placeholder="Enter current password"
                className="min-h-[42px] pr-10"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((prev) => !prev)}
                disabled={isSubmitting}
                aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 h-8 w-8 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="change-pw-new">New Password</Label>
            <div className="relative">
              <Input
                id="change-pw-new"
                type={showNew ? 'text' : 'password'}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting}
                placeholder="Minimum 6 characters"
                className="min-h-[42px] pr-10"
              />
              <button
                type="button"
                onClick={() => setShowNew((prev) => !prev)}
                disabled={isSubmitting}
                aria-label={showNew ? 'Hide new password' : 'Show new password'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 h-8 w-8 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="change-pw-confirm">Confirm New Password</Label>
            <div className="relative">
              <Input
                id="change-pw-confirm"
                type={showConfirm ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting}
                placeholder="Re-enter new password"
                className="min-h-[42px] pr-10"
              />
              <button
                type="button"
                onClick={() => setShowConfirm((prev) => !prev)}
                disabled={isSubmitting}
                aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 h-8 w-8 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
              className="min-h-[40px] cursor-pointer"
            >
              Cancel
            </Button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-brand bg-brand-hover text-white text-sm font-semibold inline-flex items-center justify-center shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30 disabled:pointer-events-none disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  <span>Updating...</span>
                </>
              ) : (
                <span>Update Password</span>
              )}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

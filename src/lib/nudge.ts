import type { PaymentStatus, UserRole } from '@/types/database';

/** Company-wide cooldown per target stage, shared by every sender. */
export const NUDGE_COOLDOWN_SECONDS = 180;

export const NUDGE_STAGES = [
  'VERIFIER',
  'APPROVER_APPROVAL',
  'APPROVER_OTP',
  'ACCOUNTS_OTP_DONE',
] as const;

export type NudgeStage = (typeof NUDGE_STAGES)[number];

interface NudgeStageConfig {
  /** At least one payment item must sit in this status before anyone can be alerted. */
  itemStatus: PaymentStatus;
  /** Roles allowed to send. Administrators are always allowed. */
  senderRoles: readonly UserRole[];
  targetRole: UserRole;
  targetLabel: string;
}

export const NUDGE_STAGE_CONFIG: Record<NudgeStage, NudgeStageConfig> = {
  VERIFIER: {
    itemStatus: 'PENDING_VERIFICATION',
    senderRoles: ['PREPARER'],
    targetRole: 'VERIFIER',
    targetLabel: 'Verifier',
  },
  APPROVER_APPROVAL: {
    itemStatus: 'PENDING_APPROVAL',
    senderRoles: ['VERIFIER', 'PREPARER'],
    targetRole: 'APPROVER',
    targetLabel: 'Approver',
  },
  APPROVER_OTP: {
    itemStatus: 'APPROVED',
    senderRoles: ['PREPARER'],
    targetRole: 'APPROVER',
    targetLabel: 'Approver',
  },
  ACCOUNTS_OTP_DONE: {
    itemStatus: 'APPROVED',
    senderRoles: ['APPROVER'],
    targetRole: 'PREPARER',
    targetLabel: 'Accounts',
  },
};

export function canSendNudge(stage: NudgeStage, role: UserRole, isAdmin: boolean): boolean {
  return isAdmin || NUDGE_STAGE_CONFIG[stage].senderRoles.includes(role);
}

/** UI visibility: same as `canSendNudge`, but an Approver is never offered a button that alerts Approvers. */
export function showsNudge(stage: NudgeStage, role: UserRole, isAdmin: boolean): boolean {
  if (role === 'APPROVER' && NUDGE_STAGE_CONFIG[stage].targetRole === 'APPROVER') return false;
  return canSendNudge(stage, role, isAdmin);
}

export function formatCountdown(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export interface NudgeCooldown {
  cooldownUntil: string;
  lastSentBy: string;
  /** Measured on the server, so a wrong clock on the user's device cannot distort the countdown. */
  remainingSeconds: number;
  isMine: boolean;
}

export type NudgeCooldownMap = Partial<Record<NudgeStage, NudgeCooldown>>;

export type NudgeResult =
  | ({ success: true; itemCount: number; notifiedCount: number } & NudgeCooldown)
  | ({ success: false; error: string } & Partial<NudgeCooldown>);

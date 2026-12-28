import { createHash } from 'node:crypto';
import type { createAdminClient } from '@/lib/supabase/admin';
import { NUDGE_COOLDOWN_SECONDS, type NudgeStage } from '@/lib/nudge';

/**
 * Server-only cooldown lock for manual nudges, stored as marker rows in public.audit_logs.
 *
 * "Read the last marker, then insert" would let two simultaneous senders both pass. Instead,
 * each marker's primary key is derived from the marker before it, so two senders who saw the
 * same previous marker compute the same id and Postgres lets only one of the inserts through.
 * Derived ids are negative, so they never collide with the table's BIGSERIAL sequence.
 */
const MARKER_TABLE_NAME = 'workflow_nudge';

type AdminClient = ReturnType<typeof createAdminClient>;

interface NudgeMarker {
  id: number;
  sentAtMs: number;
  senderId: string | null;
  senderName: string;
}

export type NudgeClaim =
  | { claimed: true; marker: NudgeMarker }
  | { claimed: false; marker: NudgeMarker };

export function cooldownRemainingSeconds(sentAtMs: number, nowMs: number): number {
  const remaining = Math.ceil((sentAtMs + NUDGE_COOLDOWN_SECONDS * 1000 - nowMs) / 1000);
  return Math.min(NUDGE_COOLDOWN_SECONDS, Math.max(0, remaining));
}

function successorId(companyId: string, stage: NudgeStage, previousId: number | null): number {
  const digest = createHash('sha256')
    .update(`nudge:${companyId}:${stage}:${previousId ?? 'first'}`)
    .digest('hex');
  // 48 bits stays well inside Number.MAX_SAFE_INTEGER.
  return -(parseInt(digest.slice(0, 12), 16) + 1);
}

export async function readLatestNudge(
  db: AdminClient,
  companyId: string,
  stage: NudgeStage
): Promise<NudgeMarker | null> {
  const { data, error } = await db
    .from('audit_logs')
    .select('id, created_at, changed_by, new_data')
    .eq('record_id', companyId)
    .eq('table_name', MARKER_TABLE_NAME)
    .eq('action', `NUDGE_${stage}`)
    .order('created_at', { ascending: false })
    .limit(1);

  if (error) throw new Error(error.message);

  const row = data?.[0] as
    | {
        id: number;
        created_at: string;
        changed_by: string | null;
        new_data: { sender_name?: string } | null;
      }
    | undefined;
  if (!row) return null;

  return {
    id: Number(row.id),
    sentAtMs: Date.parse(row.created_at),
    senderId: row.changed_by,
    senderName: row.new_data?.sender_name || 'A teammate',
  };
}

export async function claimNudgeSlot(
  db: AdminClient,
  params: {
    companyId: string;
    stage: NudgeStage;
    senderId: string;
    senderName: string;
  }
): Promise<NudgeClaim> {
  const { companyId, stage, senderId, senderName } = params;
  const nowMs = Date.now();

  const latest = await readLatestNudge(db, companyId, stage);
  if (latest && cooldownRemainingSeconds(latest.sentAtMs, nowMs) > 0) {
    return { claimed: false, marker: latest };
  }

  const id = successorId(companyId, stage, latest?.id ?? null);
  const { error } = await db.from('audit_logs').insert({
    id,
    table_name: MARKER_TABLE_NAME,
    record_id: companyId,
    company_id: companyId,
    action: `NUDGE_${stage}`,
    new_data: { target_stage: stage, sender_name: senderName },
    changed_by: senderId,
    created_at: new Date(nowMs).toISOString(),
  });

  if (!error) {
    return { claimed: true, marker: { id, sentAtMs: nowMs, senderId, senderName } };
  }

  // Unique violation: someone else claimed this slot between our read and our insert.
  if (error.code === '23505') {
    const winner = await readLatestNudge(db, companyId, stage);
    if (winner && cooldownRemainingSeconds(winner.sentAtMs, Date.now()) > 0) {
      return { claimed: false, marker: winner };
    }
  }

  throw new Error(error.message);
}

/** Frees the slot when the alert itself could not be saved, so the sender can retry at once. */
export async function releaseNudgeSlot(db: AdminClient, markerId: number): Promise<void> {
  const { error } = await db.from('audit_logs').delete().eq('id', markerId);
  if (error) console.warn('[Nudge] Could not release cooldown slot:', error.message);
}

import type { SupabaseClient } from '@supabase/supabase-js';

import { allowedPredecessors, isRecipientStatus } from '@/lib/broadcast-status';

export const BROADCAST_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface RecipientStatusFailure {
  code: number;
  title: string;
  details: string | null;
}

export interface RecipientStatusEvent {
  whatsappMessageId: string;
  status: string;
  occurredAt: string;
  failure: RecipientStatusFailure | null;
}

export type RecipientStatusOutcome = 'updated' | 'skipped' | 'error';

function failureMessage(failure: RecipientStatusFailure): string {
  return (
    `[${failure.code}] ${failure.title}` +
    (failure.details ? `: ${failure.details}` : '')
  );
}

export async function applyBroadcastRecipientStatus(
  db: SupabaseClient,
  accountId: string,
  event: RecipientStatusEvent
): Promise<RecipientStatusOutcome> {
  if (!isRecipientStatus(event.status)) return 'skipped';
  const predecessors = allowedPredecessors(event.status);
  if (predecessors.length === 0) return 'skipped';

  const update: Record<string, unknown> = { status: event.status };
  if (event.status === 'sent') update.sent_at = event.occurredAt;
  if (event.status === 'delivered') update.delivered_at = event.occurredAt;
  if (event.status === 'read') update.read_at = event.occurredAt;
  if (event.failure) update.error_message = failureMessage(event.failure);

  const { data: owned, error: lookupError } = await db
    .from('broadcast_recipients')
    .select('id, broadcasts!inner(account_id)')
    .eq('whatsapp_message_id', event.whatsappMessageId)
    .eq('broadcasts.account_id', accountId);

  if (lookupError) {
    console.error('Error finding broadcast recipient for status:', lookupError);
    return 'error';
  }
  if (!owned || owned.length === 0) return 'skipped';

  const { data, error } = await db
    .from('broadcast_recipients')
    .update(update)
    .in(
      'id',
      owned.map((recipient) => recipient.id)
    )
    .in('status', predecessors)
    .select('id');

  if (error) {
    console.error('Error updating broadcast recipient status:', error);
    return 'error';
  }
  return data && data.length > 0 ? 'updated' : 'skipped';
}

// Replay order, so a parked `delivered` lands before `read` and both timestamps are kept.
const REPLAY_ORDER = ['sent', 'delivered', 'read', 'failed'];

interface ParkedStatusRow {
  status: string;
  error_code: number | null;
  error_title: string | null;
  error_details: string | null;
  status_at: string | null;
}

/**
 * Apply statuses parked in `pending_message_statuses` because they arrived before the row had its wamid.
 * Called by both the sender and the webhook; safe to run twice. Needs a service-role client.
 */
export async function replayParkedBroadcastStatuses(
  db: SupabaseClient,
  accountId: string,
  wamid: string
): Promise<number> {
  if (!wamid) return 0;

  const { data: parked, error } = await db
    .from('pending_message_statuses')
    .select('status, error_code, error_title, error_details, status_at')
    .eq('account_id', accountId)
    .eq('wamid', wamid);
  if (error) {
    console.error('[broadcast-status] parked status lookup failed:', error.message);
    return 0;
  }
  const events = (parked ?? []) as ParkedStatusRow[];
  if (events.length === 0) return 0;

  const { data: rows, error: rowError } = await db
    .from('broadcast_recipients')
    .select('id, broadcasts!inner(account_id)')
    .eq('whatsapp_message_id', wamid)
    .eq('broadcasts.account_id', accountId)
    .limit(1);
  if (rowError) {
    console.error('[broadcast-status] recipient lookup failed:', rowError.message);
    return 0;
  }
  // Row not stamped yet: keep the events parked for the sender's replay.
  if (!rows || rows.length === 0) return 0;

  const ordered = [...events].sort(
    (a, b) => REPLAY_ORDER.indexOf(a.status) - REPLAY_ORDER.indexOf(b.status)
  );

  let applied = 0;
  for (const event of ordered) {
    const outcome = await applyBroadcastRecipientStatus(db, accountId, {
      whatsappMessageId: wamid,
      status: event.status,
      occurredAt: event.status_at ?? new Date().toISOString(),
      failure:
        event.status === 'failed' && event.error_code !== null
          ? {
              code: event.error_code,
              title: event.error_title ?? '',
              details: event.error_details,
            }
          : null,
    });
    if (outcome === 'updated') applied++;
  }

  const { error: clearError } = await db
    .from('pending_message_statuses')
    .delete()
    .eq('account_id', accountId)
    .eq('wamid', wamid);
  if (clearError) {
    console.error('[broadcast-status] clearing parked statuses failed:', clearError.message);
  }

  return applied;
}

interface LatestBroadcastRecipient {
  id: string;
  status: string;
  sent_at: string | null;
}

export function isReplyAttributable(
  recipient: LatestBroadcastRecipient,
  now: Date
): boolean {
  if (!isRecipientStatus(recipient.status)) return false;
  if (!allowedPredecessors('replied').includes(recipient.status)) return false;
  if (!recipient.sent_at) return false;
  const sentAt = Date.parse(recipient.sent_at);
  if (Number.isNaN(sentAt)) return false;
  return now.getTime() - sentAt <= BROADCAST_REPLY_WINDOW_MS;
}

export async function flagBroadcastReply(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  now: Date = new Date()
): Promise<RecipientStatusOutcome> {
  const { data: rows, error } = await db
    .from('broadcast_recipients')
    .select('id, status, sent_at, broadcasts!inner(account_id)')
    .eq('contact_id', contactId)
    .eq('broadcasts.account_id', accountId)
    .order('created_at', { ascending: false })
    .limit(1);

  if (error) {
    console.error('Error fetching latest broadcast recipient:', error);
    return 'error';
  }
  const latest = (rows?.[0] ?? null) as LatestBroadcastRecipient | null;
  if (!latest || !isReplyAttributable(latest, now)) return 'skipped';

  const { data: updated, error: updateError } = await db
    .from('broadcast_recipients')
    .update({ status: 'replied', replied_at: now.toISOString() })
    .eq('id', latest.id)
    .in('status', allowedPredecessors('replied'))
    .select('id');

  if (updateError) {
    console.error('Error marking broadcast recipient replied:', updateError);
    return 'error';
  }
  return updated && updated.length > 0 ? 'updated' : 'skipped';
}

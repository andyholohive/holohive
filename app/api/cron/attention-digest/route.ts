import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { TelegramService } from '@/lib/telegramService';
import { getDigestDestination } from '@/lib/dailyPulse';
import {
  loadDigestData, stateOf, diff, render, isEmpty, isMondayKst, STATE_KEY, type DigestState,
} from '@/lib/attentionDigest';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/cron/attention-digest — weekdays 06:30 UTC (15:30 KST).
 *
 * [2026-11-28, Jdot] Monday posts the full standing list; every other
 * weekday posts only what changed since the last post (a new red item, or a
 * renewal crossing 30 / 14 / 7 days), and nothing when nothing changed.
 * Renewals lead as their own block; every line names an owner and one
 * action. Stale initiatives, the "people with 5+ overdue" line and momentum
 * are no longer posted. Rules and the change-tracking live in
 * lib/attentionDigest.ts.
 *
 * Still gated by app_settings.attention_digest_enabled = 'true' (an outward
 * send). Disabled runs log the message they would have sent to agent_runs
 * and leave the saved state alone. Destination: attention_digest_chat_id /
 * _thread_id if set, else the Daily Pulse digest chat.
 *
 * Auth: Bearer ${CRON_SECRET}. `?weekly=1` forces the full list (testing).
 */

async function setting(sb: any, key: string): Promise<string | null> {
  const { data } = await sb.from('app_settings').select('value').eq('key', key).maybeSingle();
  return (data?.value as string | undefined) ?? null;
}

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 500 });
  if ((request.headers.get('authorization') || '') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  }) as any;
  const runStart = Date.now();
  const log = async (status: 'success' | 'failed', summary: string) => {
    try {
      await sb.from('agent_runs').insert({
        agent_name: 'ATTENTION_DIGEST', run_type: 'cron',
        started_at: new Date(runStart).toISOString(), completed_at: new Date().toISOString(),
        status, output_summary: summary, error_message: status === 'failed' ? summary : null,
      });
    } catch { /* never fail the cron on its own log */ }
  };
  const saveState = (s: DigestState) =>
    sb.from('app_settings').upsert({ key: STATE_KEY, value: JSON.stringify(s) }, { onConflict: 'key' });

  try {
    const weekly = isMondayKst() || new URL(request.url).searchParams.get('weekly') === '1';
    const [data, enabledRaw, chatOverride, threadOverride, pulseDest, stateRaw] = await Promise.all([
      loadDigestData(sb),
      setting(sb, 'attention_digest_enabled'), setting(sb, 'attention_digest_chat_id'), setting(sb, 'attention_digest_thread_id'),
      getDigestDestination(sb), setting(sb, STATE_KEY),
    ]);
    const enabled = enabledRaw === 'true';
    let prev: DigestState | null = null;
    try { prev = stateRaw ? JSON.parse(stateRaw) : null; } catch { prev = null; }
    const counts = `${data.renewals.length} renewals, ${data.red.length} red, ${data.thisWeek.length} this week`;

    // No memory yet: a weekday run sets the baseline instead of posting everything as new.
    if (!weekly && !prev) {
      if (enabled) await saveState(stateOf(data));
      await log('success', `baseline recorded, nothing posted (${counts}).`);
      return NextResponse.json({ posted: false, reason: 'baseline recorded' });
    }

    const toPost = weekly ? data : diff(data, prev!);
    if (isEmpty(toPost)) {
      if (enabled) await saveState(stateOf(data));
      await log('success', `${weekly ? 'weekly: nothing open' : 'no change since the last post'} (${counts}).`);
      return NextResponse.json({ posted: false, reason: weekly ? 'nothing open' : 'no change' });
    }
    const message = render(toPost, weekly ? 'weekly' : 'changes');

    if (!enabled) {
      await log('success', `PREVIEW (disabled, ${weekly ? 'weekly' : 'changes'}): ${counts}.\n\n${message}`);
      return NextResponse.json({ posted: false, reason: 'attention_digest_enabled is not true', preview: message });
    }
    const chatId = chatOverride || pulseDest.chatId;
    const threadId = threadOverride ? parseInt(threadOverride, 10) : pulseDest.threadId;
    if (!chatId) {
      await log('failed', 'enabled but no destination: set attention_digest_chat_id or the Daily Pulse digest chat.');
      return NextResponse.json({ posted: false, reason: 'no destination' }, { status: 500 });
    }
    let posted = false; let sendError: string | null = null;
    try { posted = await TelegramService.sendToChat(chatId, message, 'HTML', threadId ?? undefined); }
    catch (e: any) { sendError = e?.message ?? 'send threw'; }
    // Only a delivered post moves the baseline, so a failed send is retried as "new" tomorrow.
    if (posted) await saveState(stateOf(data));
    await log(posted ? 'success' : 'failed', posted
      ? `${weekly ? 'weekly list' : 'changes'} posted to ${chatId}${threadId ? `/${threadId}` : ''} (${counts}).`
      : `Telegram post FAILED${sendError ? `: ${sendError}` : ''} (${counts}).`);
    return NextResponse.json({ posted, weekly, counts: { renewals: data.renewals.length, red: data.red.length, thisWeek: data.thisWeek.length } });
  } catch (err: any) {
    await log('failed', err?.message ?? 'attention-digest crashed');
    return NextResponse.json({ error: 'attention-digest failed', detail: err?.message }, { status: 500 });
  }
}

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { TelegramService } from '@/lib/telegramService';
import { runReaderPostFlags } from '@/lib/readerPostFlags';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/cron/reader-post-flags — every 3 hours at :45.
 *
 * Week View Phase 1 (spec v19): flags lineup creators who mentioned the client
 * in their own Telegram channel this week (tg_mentions) with no content logged,
 * and posts one "Posted, not submitted" line per new flag to the Content topic
 * (app_settings.spa_chat_id + spa_chat_thread_id, where the submission
 * progress counts already go). Runs after the crawl (every 6h at :10) and the
 * mindshare scan (every 30 min), so a post is flagged within a few hours.
 *
 * ?dryRun=1 returns what would be flagged without writing or posting.
 * Auth: Bearer ${CRON_SECRET}. Logs to agent_runs as READER_POST_FLAGS.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || (request.headers.get('authorization') || '') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: 'Missing Supabase config' }, { status: 500 });
  const sb = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

  const dryRun = new URL(request.url).searchParams.get('dryRun') === '1';
  const startedAt = new Date();
  const log = async (status: 'completed' | 'failed', summary: string) => {
    if (dryRun) return;
    try {
      await (sb as any).from('agent_runs').insert({
        agent_name: 'READER_POST_FLAGS',
        run_type: 'cron',
        started_at: startedAt.toISOString(),
        completed_at: new Date().toISOString(),
        status,
        output_summary: summary,
      });
    } catch { /* never fail the run on its own log */ }
  };

  try {
    const [chat, thread] = await Promise.all([
      (sb as any).from('app_settings').select('value').eq('key', 'spa_chat_id').maybeSingle(),
      (sb as any).from('app_settings').select('value').eq('key', 'spa_chat_thread_id').maybeSingle(),
    ]);
    const chatId = (chat.data as any)?.value as string | undefined;
    const threadId = (thread.data as any)?.value as string | undefined;

    const result = await runReaderPostFlags(sb, {
      dryRun,
      send: chatId
        ? (html) => TelegramService.sendToChat(chatId, html, 'HTML', threadId ? parseInt(threadId, 10) : undefined)
        : undefined,
    });

    await log('completed',
      `${result.lineupsChecked} lineup(s), ${result.slotsChecked} slot(s); ${result.flagged.length} open flag(s), `
      + `${result.newlyFlagged} new, ${result.resolved} resolved; not monitored: ${result.notMonitored.length}`
      + `${chatId ? '' : '; no spa_chat_id, nothing posted'}`
      + `${result.notified === false ? '; Telegram post FAILED' : ''}.`);
    return NextResponse.json({ ok: true, dryRun, ...result });
  } catch (err: any) {
    await log('failed', err?.message ?? 'reader-post-flags crashed');
    return NextResponse.json({ ok: false, error: err?.message }, { status: 500 });
  }
}

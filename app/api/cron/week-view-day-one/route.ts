import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { TelegramService } from '@/lib/telegramService';
import { findNewMisses, renderDayOne } from '@/lib/weekViewAlerts';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/cron/week-view-day-one — Mon–Fri 00:00 UTC (09:00 KST).
 * The Week view day-one alert (spec v19 §9); rules in lib/weekViewAlerts.ts.
 * Auth: Bearer ${CRON_SECRET}.
 */
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 500 });
  if ((request.headers.get('authorization') || '') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  }) as any;
  const started = new Date().toISOString();
  const log = async (status: 'success' | 'failed', summary: string) => {
    try {
      await sb.from('agent_runs').insert({
        agent_name: 'WEEK_VIEW_DAY_ONE', run_type: 'cron', started_at: started, completed_at: new Date().toISOString(),
        status, output_summary: summary, error_message: status === 'failed' ? summary : null,
      });
    } catch { /* never fail on the log */ }
  };
  const setting = async (key: string) => {
    const { data } = await sb.from('app_settings').select('value').eq('key', key).maybeSingle();
    return String(data?.value ?? '').trim();
  };

  try {
    const mode = (await setting('day_one_alert_mode')) || 'off';
    if (mode === 'off') { await log('success', 'mode off, nothing built.'); return NextResponse.json({ mode }); }
    const misses = await findNewMisses(sb);
    if (!misses.length) { await log('success', `${mode}: no new misses.`); return NextResponse.json({ mode, misses: 0 }); }
    const message = renderDayOne(misses);
    if (mode !== 'live') {
      await log('success', `PREVIEW: ${misses.length} new misses.\n\n${message}`);
      return NextResponse.json({ mode, misses: misses.length, preview: message });
    }
    const ids = (await setting('day_one_alert_user_ids')).split(',').map(s => s.trim()).filter(Boolean);
    const { data: users } = ids.length ? await sb.from('users').select('id, name, telegram_id').in('id', ids) : { data: [] };
    const results: string[] = [];
    let anySent = false;
    for (const u of (users ?? []) as any[]) {
      if (!u.telegram_id) { results.push(`${u.name}: no telegram_id`); continue; }
      let ok = false;
      try { ok = await TelegramService.sendToChat(String(u.telegram_id), message, 'HTML'); } catch { ok = false; }
      anySent = anySent || ok;
      results.push(`${u.name}: ${ok ? 'sent' : 'FAILED'}`);
    }
    // Recorded only once delivered to someone, so a failed run retries tomorrow.
    if (anySent) {
      await sb.from('week_view_alerts_sent').upsert(
        misses.map(m => ({ item_key: m.key, title: `${m.client}: ${m.title}`, due_day: m.day, mode: 'live' })),
        { onConflict: 'item_key', ignoreDuplicates: true },
      );
    }
    await log(anySent ? 'success' : 'failed', `${misses.length} new misses; ${results.join(', ')}`);
    return NextResponse.json({ mode, misses: misses.length, results });
  } catch (e: any) {
    await log('failed', e?.message ?? 'crashed');
    return NextResponse.json({ error: e?.message ?? 'failed' }, { status: 500 });
  }
}

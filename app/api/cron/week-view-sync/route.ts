import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { syncDeliveryLogFromWeek } from '@/lib/weekViewThisWeek';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/cron/week-view-sync — hourly at :20.
 * Week View spec v19 §9: the delivery log writes itself. Every This Week row
 * (station, task, event) that has turned done gets one log entry, idempotent
 * on (source 'week_view', source_ref). No-op while week_view_switchoff is off.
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
        agent_name: 'WEEK_VIEW_SYNC', run_type: 'cron', started_at: started, completed_at: new Date().toISOString(),
        status, output_summary: summary, error_message: status === 'failed' ? summary : null,
      });
    } catch { /* never fail on the log */ }
  };
  try {
    const r = await syncDeliveryLogFromWeek(sb);
    await log('success', r.skipped ? 'switch off, nothing written.' : `${r.inserted} delivery-log entr${r.inserted === 1 ? 'y' : 'ies'} written.`);
    return NextResponse.json(r);
  } catch (e: any) {
    await log('failed', e?.message ?? 'crashed');
    return NextResponse.json({ error: e?.message ?? 'failed' }, { status: 500 });
  }
}

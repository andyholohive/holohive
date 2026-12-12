import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { runClientPulse } from '@/lib/clientPulse';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * GET /api/cron/client-pulse — Monday 00:00 UTC (09:00 KST).
 * Internal weekly digest of what happened around each client. Does nothing
 * while app_settings.client_pulse_mode is 'off' (the default).
 */
export async function GET(request: Request) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: 'Missing Supabase config' }, { status: 500 });
  const sb = createClient(url, key);

  const startedAt = new Date();
  const { data: runRow } = await (sb as any).from('agent_runs').insert({
    agent_name: 'CLIENT_PULSE', run_type: 'scheduled', status: 'running',
    started_at: startedAt.toISOString(), input_params: {},
  }).select('id').single();
  const finish = async (status: 'completed' | 'failed', output: any, error?: string) => {
    if (!runRow?.id) return;
    const end = new Date();
    await (sb as any).from('agent_runs').update({
      status, completed_at: end.toISOString(), duration_ms: end.getTime() - startedAt.getTime(),
      output_summary: output, error_message: error ?? null,
    }).eq('id', runRow.id);
  };

  try {
    const r = await runClientPulse(sb);
    const summary = 'skipped' in r
      ? { mode: r.mode, skipped: true }
      : { mode: r.mode, weekOf: r.weekOf, kept: r.digest.kept, scanned: r.digest.scanned, sourceErrors: r.errors, posted: !!r.posted, postError: r.postError };
    const failed = !('skipped' in r) && r.mode === 'live' && !r.posted;
    await finish(failed ? 'failed' : 'completed', summary, failed ? (r as any).postError : undefined);
    return NextResponse.json(summary);
  } catch (e: any) {
    await finish('failed', {}, e?.message ?? String(e));
    return NextResponse.json({ error: e?.message ?? 'failed' }, { status: 500 });
  }
}

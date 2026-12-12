import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireSuperAdmin } from '@/lib/requireSuperAdmin';
import { collectInputs, rankDigest, formatDigest } from '@/lib/clientPulse';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * POST /api/client-pulse/preview — build last week's digest and return it
 * WITHOUT posting or storing. Super-admin only (it spends X and Claude credits).
 */
export async function POST(request: Request) {
  const guard = await requireSuperAdmin(request);
  if (!guard.ok) return guard.response;
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  try {
    const { weekOf, inputs, errors } = await collectInputs(sb);
    const digest = await rankDigest(weekOf, inputs);
    return NextResponse.json({ html: formatDigest(digest), digest, sourceErrors: errors });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'failed' }, { status: 500 });
  }
}

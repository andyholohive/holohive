import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { authorizePortalEmail } from '@/lib/portalDocAuth';
import { portalThisWeek } from '@/lib/weekViewThisWeek';

export const dynamic = 'force-dynamic';

/**
 * POST /api/public/portal/[id]/this-week — the portal's This Week card once
 * the Week view switch is on (spec v19 §9). Body { email } re-passes the gate
 * email, same as the documents route. Returns `{ rows: null }` while the
 * switch is off, so the portal keeps today's card. Rows are switched-on items
 * in client wording, done and coming only: never a missed item, a lineup, or
 * posts out of slots.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const body = await request.json().catch(() => ({}));
  const email = typeof body.email === 'string' ? body.email : '';
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: 'server configuration error' }, { status: 500 });
  const admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  const auth = await authorizePortalEmail(admin as any, params.id, email);
  if (!auth.ok || !auth.clientId) return NextResponse.json({ error: 'not authorized' }, { status: 403 });
  try {
    return NextResponse.json({ rows: await portalThisWeek(admin, auth.clientId) });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'failed' }, { status: 500 });
  }
}

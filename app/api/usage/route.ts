import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireSuperAdmin } from '@/lib/requireSuperAdmin';

export const dynamic = 'force-dynamic';

/**
 * GET /api/usage?days=30 — page visits per (user, path) for the /usage page.
 *
 * Returns raw paths, not sections: the page maps paths to sidebar tabs with
 * NAV_REGISTRY, so renaming or moving a tab is reflected without a backfill.
 * Super-admin only (visit logs are about named people).
 */
const PAGE = 1000;
const MAX_ROWS = 100_000;

export async function GET(request: Request) {
  const guard = await requireSuperAdmin(request);
  if (!guard.ok) return guard.response;

  const daysParam = Number(new URL(request.url).searchParams.get('days') || 30);
  const days = [7, 30, 90, 365].includes(daysParam) ? daysParam : 30;
  const since = new Date(Date.now() - days * 86_400_000).toISOString();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  const admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

  // Page through the window; visits are small rows and the team is small.
  const rows: Array<{ user_id: string; path: string; viewed_at: string }> = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await (admin as any)
      .from('page_views')
      .select('user_id, path, viewed_at')
      .gte('viewed_at', since)
      .order('viewed_at', { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }

  // (user, path) → visits, distinct days, last visit.
  const agg = new Map<string, { user_id: string; path: string; views: number; days: Set<string>; last: string }>();
  for (const r of rows) {
    const k = `${r.user_id}|${r.path}`;
    const a = agg.get(k) || { user_id: r.user_id, path: r.path, views: 0, days: new Set<string>(), last: r.viewed_at };
    a.views += 1;
    a.days.add(r.viewed_at.slice(0, 10));
    if (r.viewed_at > a.last) a.last = r.viewed_at;
    agg.set(k, a);
  }

  const userIds = Array.from(new Set(rows.map((r) => r.user_id)));
  const { data: users } = userIds.length
    ? await (admin as any).from('users').select('id, name, role').in('id', userIds)
    : { data: [] };

  return NextResponse.json({
    days,
    since,
    total: rows.length,
    truncated: rows.length >= MAX_ROWS,
    firstVisit: rows.length ? rows[rows.length - 1].viewed_at : null,
    users: users || [],
    rows: Array.from(agg.values()).map((a) => ({
      user_id: a.user_id, path: a.path, views: a.views, days: a.days.size, last: a.last,
    })),
  });
}

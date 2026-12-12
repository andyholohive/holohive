import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/requireSuperAdmin';
import { adminSupabase } from '@/lib/dashboard/queries';
import { buildWeekView, mondayOf, leadershipIds, computeScorecards } from '@/lib/weekView';
import { kstIsoDate } from '@/lib/dateFormat';

export const dynamic = 'force-dynamic';

/** GET /api/week-view?week=YYYY-MM-DD — the This Week table (spec v19 §8). */
export async function GET(request: Request) {
  const guard = await requireRole(request, ['member', 'admin', 'super_admin']);
  if (!guard.ok) return guard.response;
  const sb = adminSupabase();
  const url = new URL(request.url);
  const week = url.searchParams.get('week');
  const weekOf = mondayOf(week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : kstIsoDate());
  try {
    const [view, leaders] = await Promise.all([buildWeekView(sb, weekOf), leadershipIds(sb)]);
    const canSeeLeadership = !!guard.user && leaders.includes(guard.user.id);
    // Scorecards are Leadership content: only sent to Leadership.
    let scorecards = null;
    if (canSeeLeadership) {
      const { data } = await (sb as any).from('app_settings').select('value').eq('key', 'scorecard_exclude_user_ids').maybeSingle();
      const exclude = String(data?.value ?? '').split(',').map((s: string) => s.trim()).filter(Boolean);
      scorecards = computeScorecards(view, exclude);
    }
    return NextResponse.json({ ...view, canSeeLeadership, scorecards });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'failed' }, { status: 500 });
  }
}

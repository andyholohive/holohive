import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireRole } from '@/lib/requireSuperAdmin';
import { postOrUpdateBrief, type LineupBrief } from '@/lib/lineupBrief';

export const dynamic = 'force-dynamic';

/**
 * GET  /api/lineups/[lineupId]/brief  — the brief, or defaults carried over
 *      from the campaign's previous saved brief (links only), plus the
 *      campaign roster for the Reposts picker.
 * POST /api/lineups/[lineupId]/brief  — save. Body: { goal, strategyDocUrl,
 *      creatorCardsUrl, repostKolIds }. Saving is the Brief station's proof;
 *      if the lineup is already confirmed it posts at once (spec v19 §7a).
 */

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

const TEAM = ['member', 'admin', 'super_admin'];

async function nameOf(sb: any, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const { data } = await sb.from('users').select('name, email').eq('id', userId).maybeSingle();
  return data?.name || data?.email?.split('@')[0] || null;
}

export async function GET(request: Request, { params }: { params: { lineupId: string } }) {
  const guard = await requireRole(request, TEAM);
  if (!guard.ok) return guard.response;
  const sb = admin() as any;

  const { data: lineup } = await sb
    .from('campaign_lineups')
    .select('id, campaign_id, week_number, status')
    .eq('id', params.lineupId)
    .maybeSingle();
  if (!lineup) return NextResponse.json({ error: 'Lineup not found.' }, { status: 404 });

  const { data: brief } = await sb.from('lineup_briefs').select('*').eq('lineup_id', params.lineupId).maybeSingle();

  // Links carry over from the campaign's most recent earlier saved brief.
  let carried: { strategy_doc_url: string | null; creator_cards_url: string | null } | null = null;
  if (!brief) {
    const { data: earlier } = await sb
      .from('campaign_lineups')
      .select('id, week_number')
      .eq('campaign_id', lineup.campaign_id)
      .lt('week_number', lineup.week_number)
      .order('week_number', { ascending: false })
      .limit(8);
    const ids = ((earlier as any[]) ?? []).map(l => l.id);
    if (ids.length) {
      const { data: prev } = await sb
        .from('lineup_briefs')
        .select('lineup_id, strategy_doc_url, creator_cards_url')
        .in('lineup_id', ids)
        .not('saved_at', 'is', null);
      const byLineup = new Map(((prev as any[]) ?? []).map(p => [p.lineup_id, p]));
      const hit = ids.map(id => byLineup.get(id)).find(Boolean);
      if (hit) carried = { strategy_doc_url: hit.strategy_doc_url, creator_cards_url: hit.creator_cards_url };
    }
  }

  const { data: ck } = await sb
    .from('campaign_kols')
    .select('master_kol_id, master_kols(id, name)')
    .eq('campaign_id', lineup.campaign_id);
  const roster = ((ck as any[]) ?? [])
    .map(r => r.master_kols)
    .filter(Boolean)
    .map((k: any) => ({ id: k.id, name: k.name }))
    .sort((a: any, b: any) => a.name.localeCompare(b.name));

  return NextResponse.json({
    brief: brief ?? null,
    savedByName: await nameOf(sb, (brief as LineupBrief | null)?.saved_by ?? null),
    carried,
    roster,
    lineupStatus: lineup.status,
  });
}

export async function POST(request: Request, { params }: { params: { lineupId: string } }) {
  const guard = await requireRole(request, TEAM);
  if (!guard.ok) return guard.response;
  const sb = admin() as any;
  const body = (await request.json().catch(() => ({}))) as {
    goal?: string | null;
    strategyDocUrl?: string | null;
    creatorCardsUrl?: string | null;
    repostKolIds?: string[];
  };

  const clean = (u?: string | null) => {
    const v = (u ?? '').trim();
    return v ? v : null;
  };
  const strategy = clean(body.strategyDocUrl);
  const cards = clean(body.creatorCardsUrl);
  for (const u of [strategy, cards]) {
    if (u && !/^https?:\/\//i.test(u)) {
      return NextResponse.json({ error: 'Links must start with http:// or https://' }, { status: 400 });
    }
  }
  // "Brief" means the strategy doc is final, so it is the one required field.
  if (!strategy) {
    return NextResponse.json({ error: 'Add the strategy doc link before saving.' }, { status: 400 });
  }

  const { data: lineup } = await sb.from('campaign_lineups').select('id').eq('id', params.lineupId).maybeSingle();
  if (!lineup) return NextResponse.json({ error: 'Lineup not found.' }, { status: 404 });

  const now = new Date().toISOString();
  const { error } = await sb.from('lineup_briefs').upsert(
    {
      lineup_id: params.lineupId,
      goal: clean(body.goal),
      strategy_doc_url: strategy,
      creator_cards_url: cards,
      repost_kol_ids: Array.isArray(body.repostKolIds) ? body.repostKolIds : [],
      saved_by: guard.user?.id ?? null,
      saved_at: now,
      updated_at: now,
    },
    { onConflict: 'lineup_id' },
  );
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const outcome = await postOrUpdateBrief(sb, params.lineupId);
  const { data: brief } = await sb.from('lineup_briefs').select('*').eq('lineup_id', params.lineupId).maybeSingle();
  return NextResponse.json({ brief, outcome, savedByName: await nameOf(sb, guard.user?.id ?? null) });
}

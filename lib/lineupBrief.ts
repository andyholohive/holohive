/**
 * The Brief card (Week View spec v19 §7a).
 *
 * The weekly handoff to the Korea team used to be typed by hand in APAC
 * Internal, restating the lineup. In eight handoffs it disagreed with HHP's
 * lineup five times. Now a person saves four fields (goal, strategy doc,
 * creator cards, reposts) and everything else is read from HHP.
 *
 * Rules:
 *   - Saving records the brief as final: the proof for the Brief station.
 *   - The bot posts once BOTH the brief is saved and the lineup is
 *     confirmed (or completed). Never on a draft or proposed lineup.
 *   - It posts even when the goal is empty.
 *   - If the lineup changes after posting, the bot edits its message and
 *     replies with what changed ("Venice: Raoni out, Mincho in").
 *
 * Destination: app_settings.brief_handoff_chat_id / _thread_id (APAC
 * Internal, Important). Cc: the user owning the role named in
 * app_settings.brief_handoff_cc_role (deliverable_role_owners).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { escapeHtml } from '@/lib/telegramHtml';
import { formatDateTimeKst } from '@/lib/dateFormat';
import { tg } from '@/lib/draftBot/tg';

export type LineupBrief = {
  id: string;
  lineup_id: string;
  goal: string | null;
  strategy_doc_url: string | null;
  creator_cards_url: string | null;
  repost_kol_ids: string[];
  saved_by: string | null;
  saved_at: string | null;
  posted_at: string | null;
  posted_chat_id: string | null;
  posted_thread_id: number | null;
  posted_message_id: number | null;
  posted_snapshot: BriefSnapshot | null;
  post_error: string | null;
};

/** Angle title -> creator names, in lineup order. Plus reposts. */
export type BriefSnapshot = {
  angles: Array<{ title: string; kols: string[] }>;
  reposts: string[];
};

const POSTABLE = ['confirmed', 'completed'];

function href(url: string): string {
  return escapeHtml(url).replace(/"/g, '%22');
}

async function setting(sb: SupabaseClient, key: string): Promise<string | null> {
  const { data } = await (sb as any).from('app_settings').select('value').eq('key', key).maybeSingle();
  const v = (data as any)?.value;
  return v == null || v === '' ? null : String(v);
}

/** The lineup as it stands: angles in order with creator names, plus repost names. */
export async function buildSnapshot(
  sb: SupabaseClient,
  lineupId: string,
  repostKolIds: string[],
): Promise<BriefSnapshot> {
  const { data: angles } = await (sb as any)
    .from('lineup_angles')
    .select('id, angle_name, sort_order')
    .eq('lineup_id', lineupId)
    .order('sort_order');
  const angleRows = (angles as Array<{ id: string; angle_name: string }>) ?? [];
  const { data: slots } = angleRows.length
    ? await (sb as any)
        .from('lineup_slots')
        .select('angle_id, kol_id, sort_order')
        .in('angle_id', angleRows.map(a => a.id))
        .order('sort_order')
    : { data: [] };
  const slotRows = (slots as Array<{ angle_id: string; kol_id: string }>) ?? [];
  const kolIds = [...new Set([...slotRows.map(s => s.kol_id), ...repostKolIds])];
  const { data: kols } = kolIds.length
    ? await (sb as any).from('master_kols').select('id, name').in('id', kolIds)
    : { data: [] };
  const nameById = new Map<string, string>(((kols as any[]) ?? []).map(k => [k.id, k.name]));
  return {
    angles: angleRows
      .map(a => ({
        title: a.angle_name,
        kols: slotRows.filter(s => s.angle_id === a.id).map(s => nameById.get(s.kol_id)).filter(Boolean) as string[],
      }))
      .filter(a => a.kols.length > 0),
    reposts: repostKolIds.map(id => nameById.get(id)).filter(Boolean) as string[],
  };
}

/**
 * What changed between two snapshots, as short lines. Creators are matched
 * across the whole lineup first, so a creator moved between angles reads as
 * "moved", not "out" + "in".
 */
export function diffSnapshots(prev: BriefSnapshot, next: BriefSnapshot): string[] {
  const lines: string[] = [];
  const angleOf = (s: BriefSnapshot) => {
    const m = new Map<string, string>();
    for (const a of s.angles) for (const k of a.kols) m.set(k, a.title);
    return m;
  };
  const before = angleOf(prev);
  const after = angleOf(next);
  const out = [...before.keys()].filter(k => !after.has(k));
  const inn = [...after.keys()].filter(k => !before.has(k));
  if (out.length || inn.length) {
    lines.push([out.length ? `${out.join(', ')} out` : '', inn.length ? `${inn.join(', ')} in` : ''].filter(Boolean).join(', '));
  }
  for (const [k, title] of after) {
    const was = before.get(k);
    if (was && was !== title) lines.push(`${k} moved to ${title}`);
  }
  const prevTitles = prev.angles.map(a => a.title);
  const nextTitles = next.angles.map(a => a.title);
  if (prevTitles.length === nextTitles.length && prevTitles.some((t, i) => t !== nextTitles[i])) {
    prevTitles.forEach((t, i) => { if (t !== nextTitles[i]) lines.push(`Angle "${t}" is now "${nextTitles[i]}"`); });
  }
  const rOut = prev.reposts.filter(r => !next.reposts.includes(r));
  const rIn = next.reposts.filter(r => !prev.reposts.includes(r));
  if (rOut.length || rIn.length) {
    lines.push(`Reposts: ${[rOut.length ? `${rOut.join(', ')} out` : '', rIn.length ? `${rIn.join(', ')} in` : ''].filter(Boolean).join(', ')}`);
  }
  return lines;
}

type Ctx = {
  clientName: string;
  weekNumber: number;
  confirmedBy: string | null;
  confirmedAt: string | null;
  cc: string | null;
};

export function formatBriefMessage(brief: LineupBrief, snap: BriefSnapshot, ctx: Ctx): string {
  const lines: string[] = [];
  lines.push(`<b>${escapeHtml(ctx.clientName)} · Week ${ctx.weekNumber} brief is ready</b>`);
  if (ctx.confirmedBy || ctx.confirmedAt) {
    lines.push(`Lineup confirmed by ${escapeHtml(ctx.confirmedBy || 'unknown')}${ctx.confirmedAt ? `, ${formatDateTimeKst(ctx.confirmedAt)}` : ''}`);
  }
  lines.push('');
  if (brief.goal?.trim()) {
    lines.push(`<b>Goal:</b> ${escapeHtml(brief.goal.trim())}`);
  }
  if (brief.strategy_doc_url) {
    lines.push(`<b>Strategy doc</b> (not for creators): <a href="${href(brief.strategy_doc_url)}">open</a>`);
  }
  if (brief.creator_cards_url) {
    lines.push(`<b>Creator cards:</b> <a href="${href(brief.creator_cards_url)}">open</a>`);
  }
  for (const a of snap.angles) {
    lines.push('');
    lines.push(`<b>${escapeHtml(a.title)}</b>`);
    for (const k of a.kols) lines.push(`  • ${escapeHtml(k)}`);
  }
  if (snap.reposts.length) {
    lines.push('');
    lines.push(`<b>Reposts:</b> ${snap.reposts.map(escapeHtml).join(', ')}`);
  }
  if (ctx.cc) {
    lines.push('');
    lines.push(`cc ${escapeHtml(ctx.cc)}`);
  }
  return lines.join('\n');
}

async function loadCtx(sb: SupabaseClient, lineup: any): Promise<Ctx> {
  const { data: campaign } = await (sb as any)
    .from('campaigns')
    .select('name, client_id')
    .eq('id', lineup.campaign_id)
    .maybeSingle();
  let clientName = (campaign as any)?.name || 'Client';
  if ((campaign as any)?.client_id) {
    const { data: client } = await (sb as any).from('clients').select('name').eq('id', (campaign as any).client_id).maybeSingle();
    if ((client as any)?.name) clientName = (client as any).name;
  }
  let confirmedBy: string | null = null;
  if (lineup.confirmed_by) {
    const { data: u } = await (sb as any).from('users').select('name, telegram_username, email').eq('id', lineup.confirmed_by).maybeSingle();
    confirmedBy = (u as any)?.name || (u as any)?.telegram_username || (u as any)?.email?.split('@')[0] || null;
  }
  let cc: string | null = null;
  const ccRole = await setting(sb, 'brief_handoff_cc_role');
  if (ccRole) {
    const { data: owner } = await (sb as any).from('deliverable_role_owners').select('user_id').eq('role_key', ccRole).maybeSingle();
    if ((owner as any)?.user_id) {
      const { data: u } = await (sb as any).from('users').select('name, telegram_username').eq('id', (owner as any).user_id).maybeSingle();
      cc = (u as any)?.telegram_username ? `@${(u as any).telegram_username}` : (u as any)?.name ?? null;
    }
  }
  return { clientName, weekNumber: lineup.week_number, confirmedBy, confirmedAt: lineup.confirmed_at, cc };
}

export type PostOutcome =
  | { state: 'waiting'; reason: string }
  | { state: 'posted' | 'updated' | 'unchanged' }
  | { state: 'failed'; error: string };

/**
 * Post the brief if it is due, or bring an existing post up to date.
 * Service-role client. Never throws: the outcome (and post_error) says
 * what happened, so a failed post never blocks a save or a confirm.
 */
export async function postOrUpdateBrief(sb: SupabaseClient, lineupId: string): Promise<PostOutcome> {
  try {
    const { data: brief } = await (sb as any).from('lineup_briefs').select('*').eq('lineup_id', lineupId).maybeSingle();
    if (!brief || !(brief as LineupBrief).saved_at) return { state: 'waiting', reason: 'Brief not saved yet.' };
    const b = brief as LineupBrief;
    const { data: lineup } = await (sb as any)
      .from('campaign_lineups')
      .select('id, campaign_id, week_number, status, confirmed_by, confirmed_at')
      .eq('id', lineupId)
      .maybeSingle();
    if (!lineup) return { state: 'failed', error: 'Lineup not found.' };
    if (!POSTABLE.includes((lineup as any).status)) {
      return { state: 'waiting', reason: 'Posts when the lineup is confirmed.' };
    }

    const snap = await buildSnapshot(sb, lineupId, b.repost_kol_ids ?? []);
    const ctx = await loadCtx(sb, lineup);
    const text = formatBriefMessage(b, snap, ctx);

    if (!b.posted_message_id) {
      const chatId = await setting(sb, 'brief_handoff_chat_id');
      const thread = await setting(sb, 'brief_handoff_chat_thread_id');
      if (!chatId) {
        const error = 'No handoff chat set (app_settings.brief_handoff_chat_id).';
        await (sb as any).from('lineup_briefs').update({ post_error: error }).eq('id', b.id);
        return { state: 'failed', error };
      }
      const res = await tg<{ message_id: number }>('sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(thread ? { message_thread_id: parseInt(thread, 10) } : {}),
      });
      if (!res.ok) {
        await (sb as any).from('lineup_briefs').update({ post_error: res.description }).eq('id', b.id);
        return { state: 'failed', error: res.description };
      }
      await (sb as any).from('lineup_briefs').update({
        posted_at: new Date().toISOString(),
        posted_chat_id: chatId,
        posted_thread_id: thread ? parseInt(thread, 10) : null,
        posted_message_id: res.result.message_id,
        posted_snapshot: snap,
        post_error: null,
      }).eq('id', b.id);
      return { state: 'posted' };
    }

    // Already posted: edit in place, and say what changed in the lineup.
    const prev = b.posted_snapshot ?? { angles: [], reposts: [] };
    const changes = diffSnapshots(prev, snap);
    const edit = await tg('editMessageText', {
      chat_id: b.posted_chat_id,
      message_id: b.posted_message_id,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
    // "message is not modified" just means nothing in the text moved.
    const editFailed = !edit.ok && !/not modified/i.test(edit.description);
    if (changes.length) {
      await tg('sendMessage', {
        chat_id: b.posted_chat_id,
        text: `<b>${escapeHtml(ctx.clientName)} · Week ${ctx.weekNumber}</b> lineup changed: ${escapeHtml(changes.join('; '))}`,
        parse_mode: 'HTML',
        reply_parameters: { message_id: b.posted_message_id, allow_sending_without_reply: true },
        ...(b.posted_thread_id ? { message_thread_id: b.posted_thread_id } : {}),
      });
    }
    await (sb as any).from('lineup_briefs').update({
      posted_snapshot: snap,
      post_error: editFailed ? (edit as any).description : null,
    }).eq('id', b.id);
    if (editFailed) return { state: 'failed', error: (edit as any).description };
    return { state: changes.length || edit.ok ? 'updated' : 'unchanged' };
  } catch (err: any) {
    return { state: 'failed', error: err?.message || 'unknown error' };
  }
}

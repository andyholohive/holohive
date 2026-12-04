/**
 * Posted, not submitted (Week View spec v19, Phase 1 — Andy 2026-12-04).
 *
 * Jdot's top recurring issue is creator posts that never get logged. The
 * Telegram crawl already reads creators' own channels (tg_channel_posts) and
 * the mindshare scan already matches client keywords in them (tg_mentions).
 * This compares those mentions with this week's lineup: a creator on the
 * lineup who mentioned the client in their channel during the lineup's week,
 * with no content row for that campaign and week, is flagged once in
 * reader_post_flags and announced in the Content topic. The flag closes by
 * itself when the content is logged.
 *
 * Weeks are Monday–Sunday, Korea time. This week and last week are checked so
 * a Sunday-night post crawled on Monday still counts for its own week.
 *
 * Limits, by design:
 *  - Only Telegram. Creators who post on X only (Potato, Loopy) are never seen.
 *  - Only channels the main account monitors; unmonitored lineup creators are
 *    returned in `notMonitored` so ops can add them.
 *  - A keyword match, not a judgement that the post is the paid one; the
 *    message links the post so a person can check.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { escapeHtml } from '@/lib/telegramHtml';
import { formatDateTimeKst } from '@/lib/dateFormat';

const DAY_MS = 86_400_000;
const KST_MS = 9 * 3_600_000;

/** Monday (YYYY-MM-DD) of the Korea-time week containing `now`, shifted by `weeks`. */
export function kstMonday(now: Date, weeks = 0): string {
  const k = new Date(now.getTime() + KST_MS);
  const dow = k.getUTCDay();
  const back = dow === 0 ? 6 : dow - 1;
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() - back + 7 * weeks)).toISOString().slice(0, 10);
}
/** UTC instant of 00:00 KST on a YYYY-MM-DD. */
function kstStart(isoDate: string): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) - KST_MS).toISOString();
}
function addDays(isoDate: string, n: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** "t.me/abc", "https://t.me/s/abc/12", "@abc", "abc" → "abc" (lowercase). Non-Telegram links → null. */
export function telegramHandle(telegramChannel: string | null, link: string | null): string | null {
  const fromChannel = (telegramChannel || '').trim().replace(/^(https?:\/\/)?(t\.me\/)?(s\/)?@?/i, '').split(/[/?]/)[0];
  if (fromChannel) return fromChannel.toLowerCase();
  const m = /^(?:https?:\/\/)?t\.me\/(?:s\/)?@?([^/?]+)/i.exec((link || '').trim());
  return m ? m[1].toLowerCase() : null;
}

export interface ReaderFlag {
  client: string; campaignId: string; kolId: string; kol: string; weekOf: string;
  postUrl: string | null; postedAt: string; keyword: string | null; isNew: boolean;
}
export interface ReaderRunResult {
  lineupsChecked: number;
  slotsChecked: number;
  flagged: ReaderFlag[];        // open flags this run (new or still open)
  newlyFlagged: number;
  resolved: number;
  notMonitored: Array<{ client: string; kol: string; handle: string }>;
  noTelegram: Array<{ client: string; kol: string }>;
  notified: boolean | null;     // null when nothing to send or dry run
}

export async function runReaderPostFlags(
  sb: SupabaseClient,
  opts: { dryRun?: boolean; now?: Date; send?: (html: string) => Promise<boolean> } = {},
): Promise<ReaderRunResult> {
  const db = sb as any;
  const now = opts.now ?? new Date();
  const weeks = [kstMonday(now, 0), kstMonday(now, -1)];
  const result: ReaderRunResult = {
    lineupsChecked: 0, slotsChecked: 0, flagged: [], newlyFlagged: 0, resolved: 0,
    notMonitored: [], noTelegram: [], notified: null,
  };

  // 1. Lineups for the two weeks, real campaigns only.
  const { data: lineups, error: lErr } = await db
    .from('campaign_lineups')
    .select('id, campaign_id, week_of, status, campaign:campaigns!inner(id, name, client_id, is_test, client:clients(name))')
    .in('week_of', weeks)
    .in('status', ['proposed', 'confirmed', 'completed']);
  if (lErr) throw new Error(`lineups: ${lErr.message}`);
  const live = ((lineups || []) as any[]).filter(l => l.campaign && l.campaign.is_test !== true);
  result.lineupsChecked = live.length;
  if (live.length === 0) return result;

  // 2. Slots → creators.
  const { data: angles } = await db.from('lineup_angles').select('id, lineup_id').in('lineup_id', live.map(l => l.id));
  const lineupByAngle = new Map<string, string>(((angles || []) as any[]).map(a => [a.id, a.lineup_id]));
  const { data: slots } = lineupByAngle.size
    ? await db.from('lineup_slots').select('kol_id, angle_id').in('angle_id', Array.from(lineupByAngle.keys()))
    : { data: [] };
  const kolsByLineup = new Map<string, Set<string>>();
  for (const s of (slots || []) as any[]) {
    const lid = lineupByAngle.get(s.angle_id);
    if (!lid) continue;
    const set = kolsByLineup.get(lid) || new Set<string>();
    set.add(s.kol_id);
    kolsByLineup.set(lid, set);
  }
  const kolIds = Array.from(new Set(((slots || []) as any[]).map(s => s.kol_id)));
  const { data: kols } = kolIds.length
    ? await db.from('master_kols').select('id, name, telegram_channel, link').in('id', kolIds)
    : { data: [] };
  const kolById = new Map<string, any>(((kols || []) as any[]).map(k => [k.id, k]));

  // 3. Monitored channels by handle (case-insensitive).
  const { data: channels } = await db.from('tg_monitored_channels').select('id, channel_username').eq('is_active', true);
  const channelByHandle = new Map<string, { id: string; username: string }>();
  for (const c of (channels || []) as any[]) {
    if (c.channel_username) channelByHandle.set(String(c.channel_username).toLowerCase(), { id: c.id, username: c.channel_username });
  }

  // 4. Mentions of the lineups' clients in those channels across both weeks.
  const clientIds = Array.from(new Set(live.map(l => l.campaign.client_id).filter(Boolean)));
  const channelIds = Array.from(new Set(Array.from(channelByHandle.values()).map(c => c.id)));
  const from = kstStart(weeks[1]);
  const to = kstStart(addDays(weeks[0], 7));
  const { data: mentions } = clientIds.length && channelIds.length
    ? await db.from('tg_mentions')
        .select('channel_id, client_id, matched_keyword, message_date')
        .in('client_id', clientIds)
        .in('channel_id', channelIds)
        .gte('message_date', from)
        .lt('message_date', to)
        .order('message_date', { ascending: true })
    : { data: [] };

  // 5. Content logged per (campaign, creator, date) for both weeks.
  const campaignIds = Array.from(new Set(live.map(l => l.campaign_id)));
  const { data: contents } = await db
    .from('contents')
    .select('campaign_id, activation_date, campaign_kols!inner(master_kol_id)')
    .in('campaign_id', campaignIds)
    .gte('activation_date', weeks[1])
    .lte('activation_date', addDays(weeks[0], 6));
  const contentKeys = new Set<string>();
  for (const c of (contents || []) as any[]) {
    const kol = c.campaign_kols?.master_kol_id;
    if (kol && c.activation_date) contentKeys.add(`${c.campaign_id}|${kol}|${c.activation_date}`);
  }
  const hasContentInWeek = (campaignId: string, kolId: string, weekOf: string) => {
    for (let i = 0; i < 7; i++) if (contentKeys.has(`${campaignId}|${kolId}|${addDays(weekOf, i)}`)) return true;
    return false;
  };

  // 6. Existing flags.
  const { data: existing } = await db.from('reader_post_flags')
    .select('id, lineup_id, kol_id, notified_at, resolved_at')
    .in('lineup_id', live.map(l => l.id));
  const flagByKey = new Map<string, any>(((existing || []) as any[]).map(f => [`${f.lineup_id}|${f.kol_id}`, f]));

  const upserts: any[] = [];
  const resolveIds: Array<{ id: string; reason: 'content_logged' | 'removed_from_lineup' }> = [];
  const toNotify: ReaderFlag[] = [];

  for (const l of live) {
    const clientName = l.campaign.client?.name || l.campaign.name;
    const weekStart = Date.parse(kstStart(l.week_of));
    const weekEnd = Date.parse(kstStart(addDays(l.week_of, 7)));
    const onLineup = kolsByLineup.get(l.id) || new Set<string>();

    for (const kolId of onLineup) {
      result.slotsChecked++;
      const kol = kolById.get(kolId);
      const handle = kol ? telegramHandle(kol.telegram_channel, kol.link) : null;
      if (!handle) { if (kol && l.week_of === weeks[0]) result.noTelegram.push({ client: clientName, kol: kol.name }); continue; }
      const channel = channelByHandle.get(handle);
      if (!channel) { if (l.week_of === weeks[0]) result.notMonitored.push({ client: clientName, kol: kol.name, handle }); continue; }

      const key = `${l.id}|${kolId}`;
      const open = flagByKey.get(key);
      if (hasContentInWeek(l.campaign_id, kolId, l.week_of)) {
        if (open && !open.resolved_at) resolveIds.push({ id: open.id, reason: 'content_logged' });
        continue;
      }
      const hit = ((mentions || []) as any[]).find(m =>
        m.channel_id === channel.id && m.client_id === l.campaign.client_id
        && Date.parse(m.message_date) >= weekStart && Date.parse(m.message_date) < weekEnd);
      if (!hit) continue;
      if (open?.resolved_at) continue; // closed before (e.g. content logged then removed): leave closed

      const { data: post } = await db.from('tg_channel_posts')
        .select('channel_handle, tg_message_id')
        .ilike('channel_handle', channel.username)
        .eq('posted_at', hit.message_date)
        .limit(1)
        .maybeSingle();
      const postUrl = post?.tg_message_id ? `https://t.me/${post.channel_handle}/${post.tg_message_id}` : null;
      const flag: ReaderFlag = {
        client: clientName, campaignId: l.campaign_id, kolId, kol: kol.name, weekOf: l.week_of,
        postUrl, postedAt: hit.message_date, keyword: hit.matched_keyword ?? null, isNew: !open,
      };
      result.flagged.push(flag);
      if (!open) {
        result.newlyFlagged++;
        upserts.push({
          lineup_id: l.id, campaign_id: l.campaign_id, client_id: l.campaign.client_id, kol_id: kolId,
          week_of: l.week_of, channel_username: channel.username, tg_message_id: post?.tg_message_id ?? null,
          post_url: postUrl, posted_at: hit.message_date, matched_keyword: hit.matched_keyword ?? null,
        });
      }
      if (!open || !open.notified_at) toNotify.push(flag);
    }

    // Open flags for creators no longer on this lineup.
    for (const f of (existing || []) as any[]) {
      if (f.lineup_id === l.id && !f.resolved_at && !onLineup.has(f.kol_id)) {
        resolveIds.push({ id: f.id, reason: 'removed_from_lineup' });
      }
    }
  }
  result.resolved = resolveIds.length;

  if (opts.dryRun) return result;

  if (upserts.length) {
    const { error } = await db.from('reader_post_flags').upsert(upserts, { onConflict: 'lineup_id,kol_id', ignoreDuplicates: true });
    if (error) throw new Error(`flag insert: ${error.message}`);
  }
  for (const r of resolveIds) {
    await db.from('reader_post_flags').update({ resolved_at: now.toISOString(), resolved_reason: r.reason }).eq('id', r.id);
  }

  if (toNotify.length && opts.send) {
    const lines = toNotify.map(f => {
      const post = f.postUrl ? `<a href="${escapeHtml(f.postUrl)}">post</a>` : 'post';
      return `• <b>${escapeHtml(f.client)}</b> · ${escapeHtml(f.kol)} — ${post}, ${escapeHtml(formatDateTimeKst(f.postedAt))}`;
    });
    const html = [
      '📣 <b>Posted, not submitted</b>',
      '',
      ...lines,
      '',
      'Found in their Telegram channel with no content logged for that week. Ask them to /submit it, or log it on the campaign\'s Content Dashboard.',
    ].join('\n');
    result.notified = await opts.send(html);
    if (result.notified) {
      for (const f of toNotify) {
        await db.from('reader_post_flags').update({ notified_at: now.toISOString() })
          .eq('campaign_id', f.campaignId).eq('kol_id', f.kolId).eq('week_of', f.weekOf).is('notified_at', null);
      }
    }
  }
  return result;
}

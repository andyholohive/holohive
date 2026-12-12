/**
 * Client Pulse: one internal Telegram post every Monday with what happened
 * around each active client last week, sorted into Shipped / Buzz / Watch,
 * plus a few angles for this week's briefs.
 *
 * Sources, all read-only:
 *   • the client's own X account          (X API, X_API_BEARER_TOKEN)
 *   • the client's announcement channel   (tg_channel_posts, when the scraper covers it)
 *   • the client's blog feed              (RSS / Atom)
 *   • Korean community mentions           (tg_mentions, already scraped)
 *
 * Claude only RANKS and summarizes. Every line must cite an input item id and
 * the link comes from our own copy of that item, so a summary can't point at
 * something we never collected. Items the model cites but we don't have are
 * dropped.
 *
 * Gate: app_settings.client_pulse_mode = off | preview | live.
 *   off     → cron does nothing.
 *   preview → builds and stores the digest, posts nothing.
 *   live    → builds, stores and posts to client_pulse_chat_id / _thread_id.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getClaudeClient } from '@/lib/claude';
import { getAppSetting } from '@/lib/appSettings';
import { tg } from '@/lib/draftBot/tg';
import { formatDate } from '@/lib/dateFormat';

const MODEL = 'claude-opus-5-5';
const MAX_ITEMS_PER_CLIENT = 40;

export type PulseKind = 'x' | 'announcement' | 'blog' | 'community';
export interface PulseItem {
  id: string;
  kind: PulseKind;
  text: string;
  url: string | null;
  at: string;
  /** Raw size signal: likes+reposts for X, views for TG, 0 for blog. */
  weight: number;
  source: string;
}
export interface ClientInput {
  clientId: string;
  name: string;
  items: PulseItem[];
  community: { thisWeek: number; lastWeek: number; negative: number };
}
export interface PulseLine { bucket: 'shipped' | 'buzz' | 'watch'; text: string; itemId: string; url: string | null }
export interface ClientPulse { clientId: string; name: string; lines: PulseLine[]; quiet: boolean; scanned: number }
export interface PulseDigest { weekOf: string; clients: ClientPulse[]; angles: string[]; scanned: number; kept: number }

// ── helpers ─────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** No em/en dashes in anything we post (house rule for bot copy). */
const undash = (s: string) => s.replace(/\s*[—–]\s*/g, ', ');
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Monday (UTC date) of the week that just ended, i.e. last week. */
export function lastWeekRange(now = new Date()): { from: Date; to: Date; weekOf: string } {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dow = (d.getUTCDay() + 6) % 7; // Mon = 0
  const thisMon = new Date(d.getTime() - dow * 86400000);
  const from = new Date(thisMon.getTime() - 7 * 86400000);
  return { from, to: thisMon, weekOf: thisMon.toISOString().slice(0, 10) };
}

// ── collectors ──────────────────────────────────────────────────────

async function collectX(handle: string, from: Date, to: Date): Promise<PulseItem[]> {
  const token = process.env.X_API_BEARER_TOKEN;
  const h = handle.replace(/^@/, '').trim();
  if (!token || !h) return [];
  const headers = { Authorization: `Bearer ${token}` };
  const u = await fetch(`https://api.x.com/2/users/by/username/${encodeURIComponent(h)}`, { headers, cache: 'no-store' });
  if (!u.ok) throw new Error(`X user lookup ${h}: HTTP ${u.status}`);
  const uid = (await u.json())?.data?.id;
  if (!uid) return [];
  const qs = new URLSearchParams({
    max_results: '50', exclude: 'replies',
    start_time: from.toISOString(), end_time: to.toISOString(),
    'tweet.fields': 'created_at,public_metrics',
  });
  const r = await fetch(`https://api.x.com/2/users/${uid}/tweets?${qs}`, { headers, cache: 'no-store' });
  if (!r.ok) throw new Error(`X timeline ${h}: HTTP ${r.status}`);
  const j = await r.json();
  return ((j?.data ?? []) as any[]).map(t => {
    const m = t.public_metrics ?? {};
    return {
      id: `x:${t.id}`, kind: 'x' as const, text: t.text ?? '', at: t.created_at,
      url: `https://x.com/${h}/status/${t.id}`,
      weight: (m.like_count ?? 0) + 2 * (m.retweet_count ?? 0) + (m.quote_count ?? 0),
      source: `@${h} on X`,
    };
  });
}

async function collectAnnouncements(sb: SupabaseClient, handle: string, from: Date, to: Date): Promise<PulseItem[]> {
  const h = handle.replace(/^@/, '').trim();
  if (!h) return [];
  const { data } = await (sb as any)
    .from('tg_channel_posts')
    .select('id, channel_handle, tg_message_id, posted_at, text, views')
    .ilike('channel_handle', h)
    .gte('posted_at', from.toISOString()).lt('posted_at', to.toISOString())
    .order('posted_at', { ascending: false }).limit(30);
  return ((data ?? []) as any[]).filter(p => (p.text ?? '').trim()).map(p => ({
    id: `tg:${p.id}`, kind: 'announcement' as const, text: p.text, at: p.posted_at,
    url: p.tg_message_id ? `https://t.me/${h}/${p.tg_message_id}` : null,
    weight: p.views ?? 0, source: `@${h} channel`,
  }));
}

async function collectBlog(url: string, from: Date, to: Date): Promise<PulseItem[]> {
  const res = await fetch(url, { cache: 'no-store', headers: { 'User-Agent': 'HoloHive-ClientPulse/1.0' } });
  if (!res.ok) throw new Error(`feed ${url}: HTTP ${res.status}`);
  const xml = await res.text();
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/g) ?? [];
  const pick = (b: string, tag: string) => {
    const m = b.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
    return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
  };
  const out: PulseItem[] = [];
  blocks.forEach((b, i) => {
    const title = pick(b, 'title');
    const link = pick(b, 'link') || (b.match(/<link[^>]*href="([^"]+)"/)?.[1] ?? '');
    const when = new Date(pick(b, 'pubDate') || pick(b, 'published') || pick(b, 'updated'));
    if (!title || isNaN(when.getTime()) || when < from || when >= to) return;
    const summary = pick(b, 'description') || pick(b, 'summary');
    out.push({
      id: `blog:${i}`, kind: 'blog', text: clip(`${title}. ${summary}`, 500), at: when.toISOString(),
      url: /^https?:\/\//i.test(link) ? link : null, weight: 0, source: 'blog',
    });
  });
  return out;
}

async function collectCommunity(sb: SupabaseClient, clientId: string, from: Date, to: Date) {
  const prev = new Date(from.getTime() - 7 * 86400000);
  const { data } = await (sb as any)
    .from('tg_mentions')
    .select('id, message_text, translated_text, sentiment, message_date, channel:tg_monitored_channels(channel_name, channel_username, member_count)')
    .eq('client_id', clientId)
    .gte('message_date', prev.toISOString()).lt('message_date', to.toISOString())
    .order('message_date', { ascending: false }).limit(500);
  const rows = (data ?? []) as any[];
  const thisWeek = rows.filter(r => new Date(r.message_date) >= from);
  const items: PulseItem[] = thisWeek
    .sort((a, b) => (b.channel?.member_count ?? 0) - (a.channel?.member_count ?? 0))
    .slice(0, 25)
    .map(r => ({
      id: `m:${r.id}`, kind: 'community' as const,
      text: clip((r.translated_text || r.message_text || '').trim(), 400),
      at: r.message_date,
      url: r.channel?.channel_username ? `https://t.me/${r.channel.channel_username}` : null,
      weight: r.channel?.member_count ?? 0,
      source: `${r.channel?.channel_name ?? 'KR channel'}${r.sentiment ? ` (${r.sentiment})` : ''}`,
    }));
  return {
    items,
    stats: {
      thisWeek: thisWeek.length,
      lastWeek: rows.length - thisWeek.length,
      negative: thisWeek.filter(r => /neg/i.test(r.sentiment ?? '')).length,
    },
  };
}

/** Gather every source for every active client. Source failures are recorded, not fatal. */
export async function collectInputs(sb: SupabaseClient, now = new Date()): Promise<{ weekOf: string; inputs: ClientInput[]; errors: string[] }> {
  const { from, to, weekOf } = lastWeekRange(now);
  const { data: clients } = await (sb as any)
    .from('clients').select('id, name').eq('is_active', true).is('archived_at', null).order('name');
  const { data: srcRows } = await (sb as any).from('client_pulse_sources').select('*');
  const sources = new Map<string, any>(((srcRows ?? []) as any[]).map(s => [s.client_id, s]));
  const errors: string[] = [];
  const inputs: ClientInput[] = [];

  for (const c of (clients ?? []) as any[]) {
    const src = sources.get(c.id);
    if (src && src.is_active === false) continue;
    if (/^test/i.test(c.name)) continue; // TestGo, Test Fo
    const items: PulseItem[] = [];
    const run = async (label: string, fn: () => Promise<PulseItem[]>) => {
      try { items.push(...(await fn())); } catch (e: any) { errors.push(`${c.name} ${label}: ${e?.message ?? e}`); }
    };
    if (src?.x_handle) await run('X', () => collectX(src.x_handle, from, to));
    if (src?.announcement_channel) await run('channel', () => collectAnnouncements(sb, src.announcement_channel, from, to));
    if (src?.rss_url) await run('blog', () => collectBlog(src.rss_url, from, to));
    const community = await collectCommunity(sb, c.id, from, to);
    items.push(...community.items);
    items.sort((a, b) => b.weight - a.weight);
    inputs.push({ clientId: c.id, name: c.name, items: items.slice(0, MAX_ITEMS_PER_CLIENT), community: community.stats });
  }
  return { weekOf, inputs, errors };
}

// ── ranking ─────────────────────────────────────────────────────────

const SYSTEM = [
  'You are writing an internal weekly briefing for a Korean crypto KOL agency (HoloHive).',
  'For each client you get last week\'s items from their own X account, announcement channel, blog, and Korean Telegram community mentions (already translated).',
  'Pick only what a campaign manager should know: product launches, partnerships, listings, token events, big community reactions, and anything that could hurt the campaign (FUD, delays, exploits, angry users).',
  'Skip routine posts: giveaways, GM posts, reposts of old news, generic hype.',
  'Rules:',
  '- Every line MUST cite exactly one input item id from that client. Never state anything that is not in the cited item.',
  '- One short sentence per line, plain English, no hype words, no em dashes, no emoji.',
  '- bucket: "shipped" = something the client launched or announced; "buzz" = notable community or creator reaction; "watch" = risk or negative signal.',
  '- At most 4 lines per client. Zero lines is fine for a quiet week.',
  '- "angles": up to 3 one-sentence ideas for this week\'s creator briefs, each tied to a line you kept. Empty if nothing fits.',
  'Return JSON only: {"clients":[{"clientId":string,"lines":[{"bucket":"shipped|buzz|watch","text":string,"itemId":string}]}],"angles":[string]}',
].join('\n');

function textOf(res: any): string {
  return ((res?.content ?? []) as any[]).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
}

export async function rankDigest(weekOf: string, inputs: ClientInput[]): Promise<PulseDigest> {
  const withItems = inputs.filter(i => i.items.length > 0);
  let parsed: any = { clients: [], angles: [] };
  if (withItems.length > 0) {
    const payload = withItems.map(i => ({
      clientId: i.clientId, client: i.name,
      communityMentions: i.community,
      items: i.items.map(it => ({ id: it.id, kind: it.kind, source: it.source, at: it.at, size: it.weight, text: clip(it.text, 600) })),
    }));
    const res = await getClaudeClient().messages.create({
      model: MODEL, max_tokens: 6000, system: SYSTEM,
      messages: [{ role: 'user', content: `Week starting ${weekOf} (last week).\n\n${JSON.stringify(payload)}` }],
    });
    const t = textOf(res);
    const a = t.indexOf('{'); const b = t.lastIndexOf('}');
    if (a === -1 || b <= a) throw new Error('Client Pulse: no JSON in model output');
    parsed = JSON.parse(t.slice(a, b + 1));
  }

  const byClient = new Map<string, any>(((parsed.clients ?? []) as any[]).map(c => [c.clientId, c]));
  let kept = 0;
  const clients: ClientPulse[] = inputs.map(i => {
    const itemById = new Map(i.items.map(it => [it.id, it]));
    const lines: PulseLine[] = [];
    for (const l of (byClient.get(i.clientId)?.lines ?? []) as any[]) {
      const item = itemById.get(l.itemId);
      if (!item) continue; // cited something we don't have: drop it
      if (!['shipped', 'buzz', 'watch'].includes(l.bucket)) continue;
      const text = undash(String(l.text ?? '').trim());
      if (!text) continue;
      lines.push({ bucket: l.bucket, text, itemId: item.id, url: item.url });
      if (lines.length >= 4) break;
    }
    kept += lines.length;
    return { clientId: i.clientId, name: i.name, lines, quiet: lines.length === 0, scanned: i.items.length };
  });
  const order = { watch: 0, shipped: 1, buzz: 2 } as const;
  clients.forEach(c => c.lines.sort((a, b) => order[a.bucket] - order[b.bucket]));
  clients.sort((a, b) => Number(a.quiet) - Number(b.quiet) || b.lines.length - a.lines.length || a.name.localeCompare(b.name));

  return {
    weekOf, clients, kept,
    scanned: inputs.reduce((n, i) => n + i.items.length, 0),
    angles: ((parsed.angles ?? []) as any[]).map(a => undash(String(a).trim())).filter(Boolean).slice(0, 3),
  };
}

// ── message ─────────────────────────────────────────────────────────

const LABEL: Record<PulseLine['bucket'], string> = { shipped: 'Shipped', buzz: 'Buzz', watch: 'Watch' };

export function formatDigest(d: PulseDigest): string {
  const active = d.clients.filter(c => !c.quiet);
  const quiet = d.clients.filter(c => c.quiet);
  const out: string[] = [
    `<b>Client Pulse · week of ${formatDate(d.weekOf + 'T00:00:00Z')}</b>`,
    `${d.clients.length} clients · ${d.kept} items kept of ${d.scanned} scanned`,
  ];
  for (const c of active) {
    out.push('', `<b>${esc(c.name)}</b>`);
    for (const l of c.lines) {
      const link = l.url ? ` <a href="${esc(l.url)}">source</a>` : '';
      out.push(`• <i>${LABEL[l.bucket]}:</i> ${esc(l.text)}${link}`);
    }
  }
  if (quiet.length) out.push('', `<i>Quiet week:</i> ${quiet.map(c => esc(c.name)).join(', ')}`);
  if (d.angles.length) {
    out.push('', '<b>Angles for this week</b>');
    for (const a of d.angles) out.push(`• ${esc(a)}`);
  }
  return out.join('\n');
}

// ── run ─────────────────────────────────────────────────────────────

export type PulseMode = 'off' | 'preview' | 'live';

export async function runClientPulse(sb: SupabaseClient, opts: { mode?: PulseMode; now?: Date } = {}) {
  const mode = (opts.mode ?? ((await getAppSetting(sb, 'client_pulse_mode')) as PulseMode) ?? 'off') || 'off';
  if (mode === 'off') return { mode, skipped: true as const };

  const { weekOf, inputs, errors } = await collectInputs(sb, opts.now);
  const digest = await rankDigest(weekOf, inputs);
  const html = formatDigest(digest);

  let posted: { chatId: string; messageId: number } | null = null;
  let postError: string | null = null;
  if (mode === 'live') {
    const chatId = await getAppSetting(sb, 'client_pulse_chat_id');
    const threadId = await getAppSetting(sb, 'client_pulse_thread_id');
    if (!chatId) postError = 'client_pulse_chat_id not set';
    else {
      const r = await tg<{ message_id: number }>('sendMessage', {
        chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true,
        ...(threadId ? { message_thread_id: Number(threadId) } : {}),
      });
      if (r.ok) posted = { chatId, messageId: r.result.message_id };
      else postError = r.description;
    }
  }

  await (sb as any).from('client_pulse_digests').insert({
    week_of: weekOf, mode, payload: { digest, sourceErrors: errors }, message_html: html,
    posted_chat_id: posted?.chatId ?? null, posted_message_id: posted?.messageId ?? null, post_error: postError,
  });
  return { mode, weekOf, html, digest, errors, posted, postError };
}

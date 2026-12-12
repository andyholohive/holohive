/**
 * Needs Attention digest for HH Bot Feed (the cron at /api/cron/attention-digest).
 *
 * [2026-11-28, Jdot] The old digest reposted the same 13-14 items every
 * weekday, so nobody read it, and the Venice renewal sat in it for over a
 * week. The rules now:
 *  - Weekdays: post only what CHANGED since the last post — a new red item,
 *    or a renewal crossing 30 / 14 / 7 days. No change, no post.
 *  - Monday: the full standing list instead.
 *  - Renewals sit on top in their own block. They first show at 30 days.
 *  - Every line names an owner and one action.
 *  - Out of the post entirely: stale initiatives, the public "people with 5+
 *    overdue" line, and momentum (Jdot is reviewing how it's calculated).
 *
 * "What changed" needs memory, so the last posted state is kept in
 * app_settings.attention_digest_state (JSON). With no saved state (first run
 * after this ships) a weekday run only records the baseline and posts
 * nothing, so the switch-over doesn't dump the whole list as "new".
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { escapeHtml } from '@/lib/telegramHtml';
import { formatDate } from '@/lib/dateFormat';
import { loadAttention, type AttentionItem } from '@/lib/attention';
import { getDashboardConfig } from '@/lib/dashboard/config';
import { getStandardClients, overdueToneFor } from '@/lib/dashboard/queries';
import { isSwitchedOff } from '@/lib/weekViewSwitch';
import { buildWeekView, mondayOf } from '@/lib/weekView';

const APP = 'https://app.holohive.io';
const DAY = 86_400_000;
const KST = 9 * 3_600_000;
export const STATE_KEY = 'attention_digest_state';
/** Optional: the person who owns renewal conversations. Else the client's campaign manager. */
export const RENEWAL_OWNER_KEY = 'attention_renewal_owner';

type Bucket = '30' | '14' | '7' | 'ended';
const BUCKET_RANK: Record<Bucket, number> = { '30': 1, '14': 2, '7': 3, ended: 4 };

export interface DigestLine {
  key: string;
  client: string;
  what: string;
  owner: string;
  action: string;
  href: string;
}
export interface Renewal extends DigestLine { bucket: Bucket; daysLeft: number }
export interface DigestState { redKeys: string[]; renewals: Record<string, Bucket>; savedAt: string }

export interface DigestData {
  renewals: Renewal[];
  red: DigestLine[];
  thisWeek: DigestLine[];
}

const todayKst = () => new Date(Date.now() + KST).toISOString().slice(0, 10);
export const isMondayKst = () => new Date(Date.now() + KST).getUTCDay() === 1;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

function bucketFor(daysLeft: number): Bucket | null {
  if (daysLeft < 0) return 'ended';
  if (daysLeft <= 7) return '7';
  if (daysLeft <= 14) return '14';
  if (daysLeft <= 30) return '30';
  return null;
}

const RENEWAL_ACTION: Record<Bucket, string> = {
  '30': 'start the renewal conversation',
  '14': 'send the renewal proposal',
  '7': 'get the renewal signed',
  ended: 'renew the term or close the client out',
};

/** One action per attention-item kind. */
function actionFor(it: AttentionItem): string {
  if (it.kind === 'lineup') return it.title.includes('draft') ? 'confirm the lineup' : "set up this week's lineup";
  if (it.kind === 'slots') return 'follow up the missed creators';
  if (it.kind === 'delivery') return 'review the delivery-log drafts';
  if (it.kind === 'report') return 'approve the Korea Signal report';
  return 'take a look';
}

export async function loadDigestData(db: SupabaseClient): Promise<DigestData> {
  const sb = db as any;
  const today = todayKst();
  const [items, cfg, clients, renewalOwnerRow] = await Promise.all([
    loadAttention(db),
    getDashboardConfig(),
    getStandardClients(db),
    sb.from('app_settings').select('value').eq('key', RENEWAL_OWNER_KEY).maybeSingle(),
  ]);
  const ids = clients.map((c) => c.id);
  const [{ data: coverage }, { data: stints }, { data: camps }, { data: tasks }] = await Promise.all([
    sb.from('client_coverage').select('client_id, covered_through').in('client_id', ids),
    sb.from('client_stints').select('client_id, end_date').in('client_id', ids),
    sb.from('campaigns').select('client_id, manager, status, is_test, archived_at').in('client_id', ids).is('archived_at', null),
    sb.from('tasks').select('id, task_name, due_date, status, assigned_to_name, client_id').neq('status', 'complete'),
  ]);

  // Owner of a client's delivery work: the manager of its live campaign.
  const managerIds = [...new Set(((camps ?? []) as any[]).map((c) => c.manager).filter(Boolean))];
  const { data: managers } = managerIds.length
    ? await sb.from('users').select('id, name').in('id', managerIds)
    : { data: [] };
  const nameOf = new Map<string, string>(((managers ?? []) as any[]).map((u) => [u.id, u.name]));
  const clientManager = new Map<string, string>();
  for (const c of ((camps ?? []) as any[]).filter((c) => !c.is_test)) {
    const n = nameOf.get(c.manager);
    if (n && (!clientManager.has(c.client_id) || c.status === 'Active')) clientManager.set(c.client_id, n);
  }
  const ownerOf = (clientId: string) => clientManager.get(clientId) ?? 'Unassigned';
  const renewalOwner = ((renewalOwnerRow?.data?.value as string | undefined) || '').trim();

  // ── Renewals: term end = client_coverage, else the latest stint end ──
  const termEnd = new Map<string, string>();
  for (const s of (stints ?? []) as any[]) {
    if (s.end_date && (!termEnd.has(s.client_id) || s.end_date > termEnd.get(s.client_id)!)) termEnd.set(s.client_id, s.end_date);
  }
  for (const c of (coverage ?? []) as any[]) if (c.covered_through) termEnd.set(c.client_id, c.covered_through);
  const renewals: Renewal[] = [];
  for (const c of clients) {
    const end = termEnd.get(c.id);
    if (!end) continue;
    const daysLeft = daysBetween(today, end);
    const bucket = bucketFor(daysLeft);
    if (!bucket) continue;
    renewals.push({
      key: `renewal:${c.id}`, client: c.name, bucket, daysLeft,
      what: daysLeft < 0 ? `term ended ${formatDate(end)}` : daysLeft === 0 ? 'term ends today' : `${daysLeft} days left (ends ${formatDate(end)})`,
      owner: renewalOwner || ownerOf(c.id),
      action: RENEWAL_ACTION[bucket],
      href: `/clients/${c.id}`,
    });
  }
  renewals.sort((a, b) => a.daysLeft - b.daysLeft);

  // ── Red: urgent attention items (engagement is the renewal block now) + red-overdue tasks ──
  const red: DigestLine[] = items
    .filter((it) => it.severity === 'urgent' && it.kind !== 'engagement')
    .map((it) => ({ key: it.id, client: it.clientName, what: it.title, owner: ownerOf(it.clientId), action: actionFor(it), href: it.href }));
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  for (const t of (tasks ?? []) as any[]) {
    if (overdueToneFor(t.due_date, t.status, cfg.overdue_yellow_days, cfg.overdue_red_days) !== 'red') continue;
    const late = daysBetween(t.due_date, today);
    red.push({
      key: `task:${t.id}`,
      client: (t.client_id && clientName.get(t.client_id)) || 'Task',
      what: `${t.task_name} (${late}d overdue)`,
      owner: t.assigned_to_name || 'Unassigned',
      action: 'finish it or move the due date',
      href: '/tasks',
    });
  }

  const thisWeek: DigestLine[] = items
    .filter((it) => it.severity === 'soon' && it.kind !== 'engagement')
    .map((it) => ({ key: it.id, client: it.clientName, what: it.title, owner: ownerOf(it.clientId), action: actionFor(it), href: it.href }));

  // [2026-12-12, Week View spec v19 §9] After switch-off the post lists the
  // Week view's missed items that can still be done (Red) and its red dots,
  // including the midweek "no posts yet" warning (This week). Missed post
  // slots are not listed: the week-closed post flags those. Renewals stay.
  if (await isSwitchedOff(db)) {
    const wv = await buildWeekView(db, mondayOf(today));
    const wvRed: DigestLine[] = [];
    const wvCheck: DigestLine[] = [];
    const line = (i: any, client: string, action: string): DigestLine => ({
      key: `wv:${i.key}`, client, what: i.title, owner: i.ownerName || 'Unassigned', action,
      href: i.href && i.href.startsWith('/') ? i.href : '/dashboard?problems=1',
    });
    for (const r of wv.rows) {
      const client = r.clientId ? r.name : 'Internal';
      for (const i of r.items) {
        if (i.key.endsWith(':done')) continue;
        if (i.state === 'missed') wvRed.push(line(i, client, i.canMark ? 'do it, then mark it done' : 'do it now'));
        else if (i.toCheck) wvCheck.push(line(i, client, 'check it is on track'));
      }
      if (r.posts?.flag) {
        wvCheck.push({
          key: `wv:posts:${r.key}:${wv.weekOf}`, client, what: `no posts yet, still due: ${r.posts.stillDue.join(', ')}`,
          owner: 'Campaign ops', action: 'chase the creators', href: '/dashboard?problems=1',
        });
      }
    }
    for (const i of wv.earlierOpen) {
      const row = wv.rows.find((r) => r.items.some((x) => x.key === i.key));
      wvRed.push(line(i, row?.clientId ? row.name : 'Earlier week', 'finish it or write it off'));
    }
    return { renewals, red: wvRed, thisWeek: wvCheck };
  }

  return { renewals, red, thisWeek };
}

export function stateOf(d: DigestData): DigestState {
  return {
    redKeys: d.red.map((r) => r.key),
    renewals: Object.fromEntries(d.renewals.map((r) => [r.key, r.bucket])),
    savedAt: new Date().toISOString(),
  };
}

/** What is new since `prev`: red items not posted before, renewals that crossed into a tighter bucket. */
export function diff(d: DigestData, prev: DigestState): DigestData {
  const seen = new Set(prev.redKeys);
  return {
    renewals: d.renewals.filter((r) => {
      const was = prev.renewals[r.key];
      return !was || BUCKET_RANK[r.bucket] > BUCKET_RANK[was];
    }),
    red: d.red.filter((r) => !seen.has(r.key)),
    thisWeek: [],
  };
}

const MAX = 10;
function renderLine(l: DigestLine): string {
  return `• <b>${escapeHtml(l.client)}</b> — ${escapeHtml(l.what)}\n   → <b>${escapeHtml(l.owner)}</b>: ${escapeHtml(l.action)} <a href="${APP}${l.href}">↗</a>`;
}
function block(title: string, lines: DigestLine[]): string[] {
  if (!lines.length) return [];
  const out = ['', title, ...lines.slice(0, MAX).map(renderLine)];
  if (lines.length > MAX) out.push(`  …and ${lines.length - MAX} more on /attention`);
  return out;
}

export function render(d: DigestData, mode: 'weekly' | 'changes'): string {
  const head = mode === 'weekly'
    ? `⚠️ <b>Needs attention · weekly list</b>`
    : `⚠️ <b>Needs attention · what changed</b>`;
  const lines = [
    head,
    ...block('📅 <b>Renewals</b>', d.renewals),
    ...block(mode === 'weekly' ? '🔴 <b>Red</b>' : '🔴 <b>New</b>', d.red),
    ...block('🟠 <b>This week</b>', d.thisWeek),
    '',
    `<a href="${APP}/attention">Full list</a> · <a href="${APP}/dashboard">Dashboard</a>`,
  ];
  return lines.join('\n');
}

export const isEmpty = (d: DigestData) => !d.renewals.length && !d.red.length && !d.thisWeek.length;

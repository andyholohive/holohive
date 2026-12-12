/**
 * Week View spec v19 §9 — the day-one alert.
 *
 * When an item that can still be done is missed, Bolt and Jdot each get one
 * DM the next morning listing that day's new misses. It never repeats for the
 * same item (week_view_alerts_sent). Missed post slots are not items, so they
 * are never in it; the week-closed post flags those. No pay consequence.
 *
 * Mode: app_settings.day_one_alert_mode = off | preview | live (default off).
 * Preview builds the message and logs it without sending or recording.
 * Recipients: app_settings.day_one_alert_user_ids (comma list of users.id).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildWeekView, mondayOf, type WeekItem } from '@/lib/weekView';
import { kstIsoDate, formatDate } from '@/lib/dateFormat';
import { escapeHtml } from '@/lib/telegramHtml';

const APP = 'https://app.holohive.io';
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const addDays = (iso: string, n: number) => {
  const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};

export interface NewMiss { key: string; client: string; title: string; owner: string | null; day: string }

/**
 * New misses: items whose due day fell in the last `lookbackDays` days (so a
 * Monday run still catches Friday and the weekend), missed, not alerted before.
 */
export async function findNewMisses(sb: SupabaseClient, opts: { now?: Date; lookbackDays?: number } = {}): Promise<NewMiss[]> {
  const now = opts.now ?? new Date();
  const today = kstIsoDate(now);
  const from = addDays(today, -(opts.lookbackDays ?? 3));
  const weeks = Array.from(new Set([mondayOf(from), mondayOf(today)]));
  const views = await Promise.all(weeks.map(w => buildWeekView(sb, w, { now })));
  const found = new Map<string, NewMiss>();
  for (const v of views) {
    for (const r of v.rows) {
      for (const i of r.items as WeekItem[]) {
        if (i.state !== 'missed' || i.key.endsWith(':done')) continue;
        if (i.day < from || i.day >= today) continue;
        found.set(i.key, { key: i.key, client: r.clientId ? r.name : 'Internal', title: i.title, owner: i.ownerName ?? null, day: i.day });
      }
    }
  }
  if (!found.size) return [];
  const { data: sent } = await (sb as any).from('week_view_alerts_sent').select('item_key').in('item_key', Array.from(found.keys()));
  for (const s of (sent ?? []) as any[]) found.delete(s.item_key);
  return Array.from(found.values()).sort((a, b) => a.day.localeCompare(b.day) || a.client.localeCompare(b.client));
}

export function renderDayOne(misses: NewMiss[]): string {
  const byDay = new Map<string, NewMiss[]>();
  for (const m of misses) byDay.set(m.day, [...(byDay.get(m.day) ?? []), m]);
  const out = [`🔴 <b>Missed, can still be done</b> · ${misses.length} new`];
  for (const [day, list] of byDay) {
    out.push('', `<b>${DOW[new Date(day + 'T00:00:00Z').getUTCDay()]} ${escapeHtml(formatDate(day + 'T00:00:00'))}</b>`);
    for (const m of list) out.push(`• <b>${escapeHtml(m.client)}</b>: ${escapeHtml(m.title)}${m.owner ? ` (${escapeHtml(m.owner)})` : ''}`);
  }
  out.push('', `<a href="${APP}/dashboard?problems=1">Open This Week, problems only</a>`);
  return out.join('\n');
}

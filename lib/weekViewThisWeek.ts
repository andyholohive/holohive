/**
 * Week View spec v19 §9, phase 4: one "This Week" list per client.
 *
 * Replaces the Weekly Update form's Zone A (internal rows that became HQ
 * tasks on Submit) and Zone B (hand-typed client lines with a hand-flipped
 * status dot). Three kinds of row:
 *   - station: drawn from the client's template via the Week view; nothing typed;
 *   - task:    an HQ task with client_id (done when that task is completed);
 *   - event:   a date and some words, no owner, no HQ task (done once its date arrives).
 * Nobody ticks a status. What the client sees is a switch per task/event row
 * (off by default) plus optional client wording; for stations it is set once
 * on the template (deliverable_template_steps.client_visibility/client_label,
 * 'locked' never shows).
 *
 * Person-added rows live in client_week_entries.entries (jsonb), keyed
 * (client_id, week_of). Not on client_weekly_updates: that table has an anon
 * SELECT policy for the portal, and internal task rows must not be readable
 * there. The portal gets client-visible rows only, via
 * /api/public/portal/[id]/this-week. Everything here is only read once
 * app_settings.week_view_switchoff = 'on'.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildWeekView, type WeekView, type WeekItem } from '@/lib/weekView';
import { isSwitchedOff } from '@/lib/weekViewSwitch';

export interface ThisWeekEntry {
  id: string;
  kind: 'task' | 'event';
  /** Internal wording. For a task it mirrors the HQ task name at creation. */
  text: string;
  /** 'YYYY-MM-DD'. */
  date: string | null;
  task_id?: string | null;
  client_visible: boolean;
  client_label?: string | null;
}

export type RowState = 'done' | 'upcoming' | 'missed';

export interface ThisWeekRow {
  key: string;
  kind: 'station' | 'task' | 'event' | 'posts';
  title: string;
  day: string | null;
  state: RowState;
  ownerName: string | null;
  /** Station: from the template. Task/event: the row's switch. Posts: never. */
  clientVisible: boolean;
  /** True when the client wording can never be switched on (Lineup, Posts, internal stations). */
  locked: boolean;
  /** Station set 'locked' on the template (Lineup, Posts): never shown to the client, by rule. */
  neverShown?: boolean;
  clientLabel: string | null;
  /** Task/event rows only: the stored entry, so the form can edit its switch. */
  entry?: ThisWeekEntry;
  doneAt: string | null;
}

const KST = 9 * 3_600_000;
export const kstToday = (now = new Date()) => new Date(now.getTime() + KST).toISOString().slice(0, 10);

/** Station visibility + wording for a set of template step ids. */
export async function loadStepVisibility(sb: SupabaseClient | any, stepIds: string[]) {
  const out = new Map<string, { visibility: string; label: string | null }>();
  if (!stepIds.length) return out;
  const { data } = await (sb as any).from('deliverable_template_steps')
    .select('id, client_visibility, client_label').in('id', stepIds);
  for (const s of (data ?? []) as any[]) out.set(s.id, { visibility: s.client_visibility ?? 'internal', label: s.client_label ?? null });
  return out;
}

/**
 * Merge one client's Week view row with its stored task/event entries into
 * the single list. Pure apart from the inputs, so the form (client side) and
 * the portal / delivery-log sync (server side) all draw the same list.
 */
export function mergeThisWeek(opts: {
  items: WeekItem[];
  posts: { posted: number; total: number } | null;
  entries: ThisWeekEntry[];
  stepVis: Map<string, { visibility: string; label: string | null }>;
  /** HQ task status by id, for tasks the Week view didn't draw (e.g. due outside the week). */
  taskState?: Map<string, { done: boolean; doneAt: string | null; owner: string | null }>;
  today: string;
}): ThisWeekRow[] {
  const { items, posts, entries, stepVis, taskState, today } = opts;
  const rows: ThisWeekRow[] = [];
  const entryByTask = new Map(entries.filter(e => e.kind === 'task' && e.task_id).map(e => [e.task_id!, e]));
  const seenTasks = new Set<string>();

  for (const i of items) {
    if (i.key.endsWith(':done')) continue; // a late item is one row here, shown done
    if (i.kind === 'station') {
      const vis = i.stepId ? stepVis.get(i.stepId) : undefined;
      const visibility = vis?.visibility ?? 'internal';
      rows.push({
        key: i.key, kind: 'station', title: i.title, day: i.day,
        state: i.doneAt ? 'done' : i.state,
        ownerName: i.ownerName, clientVisible: visibility === 'client', locked: visibility !== 'client', neverShown: visibility === 'locked',
        clientLabel: visibility === 'client' ? (vis?.label || i.title) : null, doneAt: i.doneAt,
      });
    } else {
      const taskId = i.key.replace(/^task:/, '');
      seenTasks.add(taskId);
      const entry = entryByTask.get(taskId);
      rows.push({
        key: i.key, kind: 'task', title: i.title, day: i.day || null,
        state: i.doneAt ? 'done' : i.state,
        ownerName: i.ownerName, clientVisible: !!entry?.client_visible, locked: false,
        clientLabel: entry?.client_label || null, entry, doneAt: i.doneAt,
      });
    }
  }

  // Task entries the Week view didn't draw this week (dated outside it, or no owner yet).
  for (const e of entries) {
    if (e.kind !== 'task' || !e.task_id || seenTasks.has(e.task_id)) continue;
    const st = taskState?.get(e.task_id);
    rows.push({
      key: `task:${e.task_id}`, kind: 'task', title: e.text, day: e.date,
      state: st?.done ? 'done' : (e.date && e.date < today ? 'missed' : 'upcoming'),
      ownerName: st?.owner ?? null, clientVisible: e.client_visible, locked: false,
      clientLabel: e.client_label || null, entry: e, doneAt: st?.doneAt ?? null,
    });
  }

  for (const e of entries) {
    if (e.kind !== 'event') continue;
    const done = !!e.date && e.date <= today;
    rows.push({
      key: `event:${e.id}`, kind: 'event', title: e.text, day: e.date,
      state: done ? 'done' : 'upcoming', ownerName: null,
      clientVisible: e.client_visible, locked: false, clientLabel: e.client_label || null, entry: e,
      doneAt: done ? `${e.date}T00:00:00+09:00` : null,
    });
  }

  if (posts) {
    rows.push({
      key: 'posts', kind: 'posts', title: `Posts, ${posts.posted} of ${posts.total} live`, day: null,
      state: posts.total > 0 && posts.posted >= posts.total ? 'done' : 'upcoming', ownerName: null,
      clientVisible: false, locked: true, neverShown: true, clientLabel: null, doneAt: null,
    });
  }

  return rows.sort((a, b) => (a.day ?? '9999').localeCompare(b.day ?? '9999'));
}

/** Stored entries for one client-week. */
export async function loadEntries(sb: SupabaseClient | any, clientId: string, weekOf: string) {
  const { data } = await (sb as any).from('client_week_entries')
    .select('entries').eq('client_id', clientId).eq('week_of', weekOf).maybeSingle();
  return Array.isArray(data?.entries) ? (data.entries as ThisWeekEntry[]) : [];
}

export async function taskStates(sb: SupabaseClient | any, ids: string[]) {
  const out = new Map<string, { done: boolean; doneAt: string | null; owner: string | null }>();
  if (!ids.length) return out;
  const { data } = await (sb as any).from('tasks').select('id, status, completed_at, assigned_to_name').in('id', ids);
  for (const t of (data ?? []) as any[]) out.set(t.id, { done: t.status === 'complete', doneAt: t.completed_at ?? null, owner: t.assigned_to_name ?? null });
  return out;
}

/** The merged list for every client in a Week view (server side). */
export async function thisWeekForView(sb: SupabaseClient | any, view: WeekView) {
  const clientRows = view.rows.filter(r => r.clientId);
  const stepIds = [...new Set(clientRows.flatMap(r => r.items.map(i => i.stepId).filter(Boolean) as string[]))];
  const stepVis = await loadStepVisibility(sb, stepIds);
  const { data: weekly } = await (sb as any).from('client_week_entries')
    .select('client_id, entries').eq('week_of', view.weekOf).in('client_id', clientRows.map(r => r.clientId));
  const entriesBy = new Map<string, ThisWeekEntry[]>();
  for (const w of (weekly ?? []) as any[]) if (Array.isArray(w.entries)) entriesBy.set(w.client_id, w.entries);
  const taskIds = [...entriesBy.values()].flat().filter(e => e.kind === 'task' && e.task_id).map(e => e.task_id!) ;
  const ts = await taskStates(sb, taskIds);
  const out = new Map<string, ThisWeekRow[]>();
  for (const r of clientRows) {
    out.set(r.clientId!, mergeThisWeek({
      items: r.items, posts: r.posts, entries: entriesBy.get(r.clientId!) ?? [], stepVis, taskState: ts, today: view.today,
    }));
  }
  return out;
}

/** The merged list for one client-week (the Weekly Update form). */
export async function clientThisWeek(sb: SupabaseClient | any, clientId: string, weekOf: string, view?: WeekView) {
  const v = view ?? await buildWeekView(sb, weekOf);
  const lists = await thisWeekForView(sb, v);
  const rows = lists.get(clientId);
  if (rows) return rows;
  const entries = await loadEntries(sb, clientId, weekOf);
  const ts = await taskStates(sb, entries.filter(e => e.task_id).map(e => e.task_id!));
  return mergeThisWeek({ items: [], posts: null, entries, stepVis: new Map(), taskState: ts, today: v.today });
}

/**
 * Portal card rows for one client: switched-on rows in client wording, done
 * and coming only. Never red, never a missed item, a lineup, or posts out of
 * slots. Returns null while the switch is off, so the portal keeps today's card.
 */
export async function portalThisWeek(sb: SupabaseClient | any, clientId: string, now = new Date()) {
  if (!(await isSwitchedOff(sb))) return null;
  const today = kstToday(now);
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const weekOf = d.toISOString().slice(0, 10);
  const view = await buildWeekView(sb, weekOf, { now });
  const lists = await thisWeekForView(sb, view);
  let rows = lists.get(clientId);
  if (!rows) {
    // A client not on stations still has its task/event entries.
    const entries = await loadEntries(sb, clientId, weekOf);
    const ts = await taskStates(sb, entries.filter(e => e.task_id).map(e => e.task_id!));
    rows = mergeThisWeek({ items: [], posts: null, entries, stepVis: new Map(), taskState: ts, today });
  }
  return rows
    .filter(r => r.clientVisible && !r.locked && r.kind !== 'posts' && r.state !== 'missed')
    .map(r => ({ text: r.clientLabel || r.title, date: r.day, status: r.state === 'done' ? 'done' as const : 'pending' as const }))
    .sort((a, b) => (a.status === b.status ? (a.date ?? '').localeCompare(b.date ?? '') : a.status === 'pending' ? -1 : 1));
}

/**
 * The delivery log writes itself (spec §9): every row that has turned done
 * gets one log entry, client-visible rows as Client-Facing (in client
 * wording), the rest as Internal. No pending review. Idempotent on
 * (client_id, source 'week_view', source_ref = row key), so it is safe to run
 * from a cron as often as wanted. No-op while the switch is off.
 */
export async function syncDeliveryLogFromWeek(sb: SupabaseClient | any, view?: WeekView): Promise<{ inserted: number; skipped: boolean }> {
  if (!(await isSwitchedOff(sb))) return { inserted: 0, skipped: true };
  if (!view) {
    const today = kstToday();
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    view = await buildWeekView(sb, d.toISOString().slice(0, 10));
  }
  const lists = await thisWeekForView(sb, view);
  const candidates: Array<{ client_id: string; source_ref: string; work_type: string; action: string; logged_at: string }> = [];
  for (const [clientId, rows] of lists) {
    for (const r of rows) {
      if (r.state !== 'done' || r.kind === 'posts') continue;
      const day = r.doneAt ? kstToday(new Date(r.doneAt)) : (r.day ?? view.today);
      candidates.push({
        client_id: clientId,
        source_ref: r.key,
        work_type: r.clientVisible && !r.locked ? 'Client-Facing' : 'Internal',
        action: (r.clientVisible && !r.locked && r.clientLabel) || r.title,
        logged_at: day,
      });
    }
  }
  if (!candidates.length) return { inserted: 0, skipped: false };
  const { data: existing } = await (sb as any).from('client_delivery_log')
    .select('client_id, source_ref').eq('source', 'week_view').in('source_ref', candidates.map(c => c.source_ref));
  const have = new Set(((existing ?? []) as any[]).map(e => `${e.client_id}|${e.source_ref}`));
  const fresh = candidates.filter(c => !have.has(`${c.client_id}|${c.source_ref}`));
  if (!fresh.length) return { inserted: 0, skipped: false };
  const { error } = await (sb as any).from('client_delivery_log').insert(fresh.map(c => ({
    ...c, source: 'week_view', pending_review: false, sort_order: 0, created_by: null,
  })));
  if (error) throw new Error(error.message);
  return { inserted: fresh.length, skipped: false };
}

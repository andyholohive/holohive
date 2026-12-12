/**
 * Week View (spec v19 §8): one row per client for a displayed week, built
 * from station records. Nothing here is typed by hand except the two
 * hand-entered proofs (marked done, count entered), which live in
 * station_marks.
 *
 * All days and cutoffs are Korea time. An item is missed at 00:00 KST on the
 * day after it was due.
 *
 * Server-side only (service-role client): it reads across every client.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { kstIsoDate, formatDate } from '@/lib/dateFormat';

// ── types ───────────────────────────────────────────────────────────

export type ItemState = 'upcoming' | 'done' | 'missed';
export type ItemKind = 'station' | 'task';

/** Title keywords for file_shared stations' proof_config.doc (weekly_report uses report_week). */
const DOC_KEYWORDS: Record<string, RegExp> = {
  baseline: /baseline/i,
  overview: /overview/i,
  survey_findings: /survey|findings/i,
  product_guide: /guide/i,
  day30_report: /day.?30/i,
  pilot_review: /pilot review|review/i,
};

export interface WeekItem {
  key: string;
  kind: ItemKind;
  title: string;
  /** 'YYYY-MM-DD' the item sits on. */
  day: string;
  state: ItemState;
  /** Not missed yet, but at risk. Never set on done or missed items. */
  toCheck: boolean;
  ownerId: string | null;
  ownerName: string | null;
  href: string | null;
  /** Station proof is "marked done" / "count entered" (or a record we can't read yet). */
  canMark: boolean;
  markKind?: 'done' | 'count';
  stepId?: string;
  /** week_of to write a mark against (null for dated stations). */
  markWeek?: string | null;
  doneAt: string | null;
  /** Completed after it was due: drawn missed on its day, plus done on the completion day. */
  late?: boolean;
  note?: string | null;
  inScorecard: boolean;
}

export interface PostsSummary {
  lineupId: string | null;
  posted: number;
  total: number;
  stillDue: string[];
  /** Red dot on Still due: none live from the station's check day on. */
  flag: boolean;
}

export interface WeekRow {
  key: string;
  clientId: string | null;
  name: string;
  logoUrl: string | null;
  templateName: string | null;
  weekNumber: number | null;
  termEnd: string | null;
  items: WeekItem[];
  posts: PostsSummary | null;
  lastWeek: { posted: number; total: number; missedNames: string[] } | null;
  missed: number;
  toCheck: number;
  nextUpcoming: WeekItem | null;
}

export interface WeekView {
  weekOf: string;
  today: string;
  /** Mon–Fri + the following Monday; weekend days only when something is dated on them. */
  days: string[];
  rows: WeekRow[];
  earlierOpen: WeekItem[];
  tray: WeekItem[];
  overdueTasks: number;
  generatedAt: string;
}

export interface StationSetup {
  client_id: string;
  template_id: string;
  start_date: string | null;
  station_owners: Record<string, string>;
  stations_off: Record<string, string>;
  station_dates: Record<string, string>;
  call_invite_required: string[];
}

// ── date helpers (KST) ──────────────────────────────────────────────

export const addDays = (iso: string, n: number) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Monday (KST) of the week containing `iso`. */
export function mondayOf(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z');
  return addDays(iso, -((d.getUTCDay() + 6) % 7));
}
const kstStart = (iso: string) => new Date(`${iso}T00:00:00+09:00`).getTime();
/** Missed at 00:00 KST the day after `iso`. */
const isPast = (iso: string, nowMs: number) => nowMs >= kstStart(addDays(iso, 1));
const kstDayOf = (ts: string | null | undefined) => (ts ? kstIsoDate(ts) : null);

const OPEN_TASK = (s: string | null | undefined) => s !== 'complete';

// ── loaders ─────────────────────────────────────────────────────────

async function loadSetups(sb: SupabaseClient): Promise<StationSetup[]> {
  const { data } = await (sb as any).from('client_station_setups').select('*').eq('active', true);
  return (data ?? []) as StationSetup[];
}

/**
 * Build the Week view for the week starting `weekOf` (a KST Monday).
 * `setupsOverride` lets a dry run evaluate setups that aren't saved.
 */
export async function buildWeekView(
  sb: SupabaseClient,
  weekOf: string,
  opts: { now?: Date; setupsOverride?: StationSetup[] } = {},
): Promise<WeekView> {
  const nowMs = (opts.now ?? new Date()).getTime();
  const today = kstIsoDate(new Date(nowMs));
  const W = mondayOf(weekOf);
  const nextMon = addDays(W, 7);
  const prevMon = addDays(W, -7);

  const setups = opts.setupsOverride ?? (await loadSetups(sb));
  const clientIds = Array.from(new Set(setups.map(s => s.client_id)));
  const templateIds = Array.from(new Set(setups.map(s => s.template_id)));

  const [
    { data: clients }, { data: templates }, { data: steps }, { data: users }, { data: roleOwnerRows },
    { data: campaigns },
  ] = await Promise.all([
    (sb as any).from('clients').select('id, name, logo_url, is_active, archived_at').in('id', clientIds.length ? clientIds : ['00000000-0000-0000-0000-000000000000']),
    (sb as any).from('deliverable_templates').select('id, name').in('id', templateIds.length ? templateIds : ['00000000-0000-0000-0000-000000000000']),
    (sb as any).from('deliverable_template_steps').select('*').in('template_id', templateIds.length ? templateIds : ['00000000-0000-0000-0000-000000000000']).order('step_order'),
    (sb as any).from('users').select('id, name'),
    (sb as any).from('deliverable_role_owners').select('role_key, user_id'),
    (sb as any).from('campaigns').select('id, client_id, name, status, is_test, archived_at').in('client_id', clientIds.length ? clientIds : ['00000000-0000-0000-0000-000000000000']),
  ]);

  const userName = new Map<string, string>(((users ?? []) as any[]).map(u => [u.id, u.name]));
  const roleOwners = new Map<string, string>(((roleOwnerRows ?? []) as any[]).map(r => [r.role_key, r.user_id]));
  const stepsByTemplate = new Map<string, any[]>();
  for (const s of (steps ?? []) as any[]) {
    if (!stepsByTemplate.has(s.template_id)) stepsByTemplate.set(s.template_id, []);
    stepsByTemplate.get(s.template_id)!.push(s);
  }
  const clientById = new Map<string, any>(((clients ?? []) as any[]).map(c => [c.id, c]));
  const templateName = new Map<string, string>(((templates ?? []) as any[]).map(t => [t.id, t.name]));

  // A client's campaigns: the live, non-test ones carry its lineups.
  const campaignsByClient = new Map<string, any[]>();
  for (const c of (campaigns ?? []) as any[]) {
    if (c.is_test || c.archived_at) continue;
    if (!campaignsByClient.has(c.client_id)) campaignsByClient.set(c.client_id, []);
    campaignsByClient.get(c.client_id)!.push(c);
  }
  const campaignIds = Array.from(campaignsByClient.values()).flat().map(c => c.id);
  const campaignClient = new Map<string, string>(Array.from(campaignsByClient.values()).flat().map(c => [c.id, c.client_id]));

  // Lineups for last, this and next week, with their slots.
  const { data: lineups } = campaignIds.length
    ? await (sb as any).from('campaign_lineups')
        .select('id, campaign_id, week_number, week_of, status, confirmed_at, confirmed_by')
        .in('campaign_id', campaignIds).in('week_of', [prevMon, W, nextMon])
    : { data: [] };
  const lineupIds = ((lineups ?? []) as any[]).map(l => l.id);
  const [{ data: angles }, { data: briefs }] = await Promise.all([
    lineupIds.length
      ? (sb as any).from('lineup_angles').select('id, lineup_id, lineup_slots(id, status, kol_id, status_set_at)').in('lineup_id', lineupIds)
      : { data: [] },
    lineupIds.length
      ? (sb as any).from('lineup_briefs').select('lineup_id, saved_at').in('lineup_id', lineupIds)
      : { data: [] },
  ]);
  const kolIds = Array.from(new Set(((angles ?? []) as any[]).flatMap(a => (a.lineup_slots ?? []).map((s: any) => s.kol_id)).filter(Boolean)));
  const { data: kols } = kolIds.length
    ? await (sb as any).from('master_kols').select('id, name').in('id', kolIds)
    : { data: [] };
  const kolName = new Map<string, string>(((kols ?? []) as any[]).map(k => [k.id, k.name]));
  const slotsByLineup = new Map<string, any[]>();
  for (const a of (angles ?? []) as any[]) {
    if (!slotsByLineup.has(a.lineup_id)) slotsByLineup.set(a.lineup_id, []);
    slotsByLineup.get(a.lineup_id)!.push(...(a.lineup_slots ?? []));
  }
  const briefByLineup = new Map<string, any>(((briefs ?? []) as any[]).map(b => [b.lineup_id, b]));
  /** One lineup per client per week; the client's first campaign with one wins. */
  const lineupFor = (clientId: string, week: string) =>
    ((lineups ?? []) as any[]).find(l => campaignClient.get(l.campaign_id) === clientId && l.week_of === week) ?? null;

  // Term ends (for skip-last-week and the sort).
  const { data: windows } = campaignIds.length
    ? await (sb as any).from('campaign_week_window').select('campaign_id, term_end').in('campaign_id', campaignIds)
    : { data: [] };
  const termEndByClient = new Map<string, string>();
  for (const w of (windows ?? []) as any[]) {
    const cid = campaignClient.get(w.campaign_id);
    if (!cid || !w.term_end) continue;
    const prev = termEndByClient.get(cid);
    if (!prev || w.term_end > prev) termEndByClient.set(cid, w.term_end);
  }

  // Other proofs, loaded once.
  const rangeFrom = new Date(kstStart(prevMon)).toISOString();
  const rangeTo = new Date(kstStart(addDays(nextMon, 8))).toISOString();
  const [{ data: weekly }, { data: links }, { data: notes }, { data: marks }, { data: docs }] = await Promise.all([
    (sb as any).from('client_weekly_updates').select('client_id, week_of, strategic_notes_updated_at')
      .in('client_id', clientIds.length ? clientIds : ['00000000-0000-0000-0000-000000000000'])
      .gte('strategic_notes_updated_at', rangeFrom).lt('strategic_notes_updated_at', rangeTo),
    (sb as any).from('links').select('id, client_id, name, link_types, created_at, url')
      .in('client_id', clientIds.length ? clientIds : ['00000000-0000-0000-0000-000000000000'])
      .gte('created_at', rangeFrom).lt('created_at', rangeTo),
    (sb as any).from('client_meeting_notes').select('client_id, meeting_date, created_at')
      .in('client_id', clientIds.length ? clientIds : ['00000000-0000-0000-0000-000000000000'])
      .gte('created_at', rangeFrom).lt('created_at', rangeTo),
    (sb as any).from('station_marks').select('*')
      .in('client_id', clientIds.length ? clientIds : ['00000000-0000-0000-0000-000000000000']),
    // [2026-12-12] Reports and pilot files are shared as HHP documents, not
    // Links (Links has had no rows since 11/11). Shared = the proof.
    (sb as any).from('documents').select('id, client_id, title, report_week, shared, shared_at')
      .in('client_id', clientIds.length ? clientIds : ['00000000-0000-0000-0000-000000000000'])
      .eq('shared', true).gte('shared_at', rangeFrom).lt('shared_at', rangeTo),
  ]);

  const within = (ts: string | null | undefined, fromIso: string, toIsoExcl: string) =>
    !!ts && new Date(ts).getTime() >= kstStart(fromIso) && new Date(ts).getTime() < kstStart(toIsoExcl);

  const rows: WeekRow[] = [];
  const datedDays = new Set<string>();

  for (const setup of setups) {
    const client = clientById.get(setup.client_id);
    if (!client || client.is_active === false || client.archived_at) continue;
    const termEnd = termEndByClient.get(setup.client_id) ?? null;
    const lastWeekOfTerm = !!termEnd && termEnd >= W && termEnd < nextMon;
    const items: WeekItem[] = [];
    let posts: PostsSummary | null = null;

    for (const st of stepsByTemplate.get(setup.template_id) ?? []) {
      if (setup.stations_off?.[st.id] !== undefined) continue;
      if (st.skip_last_week && lastWeekOfTerm) continue;
      const ownerId = setup.station_owners?.[st.id] || st.default_assignee_id || (st.default_role ? roleOwners.get(st.default_role) ?? null : null);
      const recordWeek = st.reads_week === 'next' ? nextMon : W;
      const cfg = (st.proof_config ?? {}) as Record<string, any>;

      // ── Posts: never drawn on a day; it's the bar in the left column.
      if (st.proof_type === 'record_status' && cfg.record === 'lineup_slots') {
        const lu = lineupFor(setup.client_id, W);
        const slots = lu ? slotsByLineup.get(lu.id) ?? [] : [];
        const postedByNow = (s: any) => s.status === 'posted' && (!s.status_set_at || new Date(s.status_set_at).getTime() <= nowMs);
        const posted = slots.filter(postedByNow).length;
        const stillDue = slots.filter(s => !postedByNow(s) && s.status !== 'missed').map(s => kolName.get(s.kol_id) ?? 'Creator');
        const checkFrom = addDays(W, st.check_from_day ?? 2);
        posts = {
          lineupId: lu?.id ?? null, posted, total: slots.length, stillDue,
          flag: slots.length > 0 && posted === 0 && today >= checkFrom && today < nextMon,
        };
        continue;
      }

      // ── Due day.
      let day: string;
      if (st.due_kind === 'date') {
        const moved = setup.station_dates?.[st.id];
        if (moved) day = moved;
        else if (setup.start_date) day = addDays(setup.start_date, st.day_offset ?? 0);
        else continue; // dated station with no start date: flagged in Client setup
        if (day < W || day > nextMon) continue;
      } else {
        day = addDays(W, st.due_day ?? 0);
      }

      // ── Proof.
      let doneAt: string | null = null;
      let href: string | null = null;
      let canMark = false;
      let markKind: 'done' | 'count' | undefined;
      let note: string | null = null;
      const markWeek = st.due_kind === 'date' ? null : W;
      const mark = ((marks ?? []) as any[]).find(m => m.step_id === st.id && m.client_id === setup.client_id && (m.week_of ?? null) === markWeek);

      switch (st.proof_type) {
        case 'field_edited': {
          const hit = ((weekly ?? []) as any[])
            .filter(w => w.client_id === setup.client_id && within(w.strategic_notes_updated_at, W, nextMon))
            .sort((a, b) => a.strategic_notes_updated_at.localeCompare(b.strategic_notes_updated_at))[0];
          doneAt = hit?.strategic_notes_updated_at ?? null;
          href = `/clients?clientId=${setup.client_id}`;
          break;
        }
        case 'brief_saved': {
          const lu = lineupFor(setup.client_id, recordWeek);
          doneAt = lu ? briefByLineup.get(lu.id)?.saved_at ?? null : null;
          href = lu ? `/campaigns/${lu.campaign_id}?tab=lineups` : null;
          if (!lu) note = 'No lineup yet';
          break;
        }
        case 'record_status': {
          if (cfg.record === 'lineup') {
            const lu = lineupFor(setup.client_id, recordWeek);
            if (lu && (lu.status === 'confirmed' || lu.status === 'completed')) doneAt = lu.confirmed_at ?? null;
            href = lu ? `/campaigns/${lu.campaign_id}?tab=lineups` : null;
            if (!lu) note = 'No lineup yet';
            else if (!doneAt) note = lu.status === 'proposed' ? 'Proposed' : null;
          } else {
            // Records we can't read yet (onboarding board, brief page live,
            // tracker roster): the owner marks it done until a reader exists.
            canMark = true; markKind = 'done';
            doneAt = mark?.marked_at ?? null;
          }
          break;
        }
        case 'file_shared': {
          const isReport = cfg.doc === 'weekly_report';
          const kw = DOC_KEYWORDS[String(cfg.doc ?? '')] ?? null;
          const from = isReport ? addDays(W, 4) : addDays(day, -14);
          const to = addDays(day, 1);
          // 1) A shared document. The weekly report is matched by its
          //    report_week when set (the uploader's week picker), else by a
          //    report title shared in the window. Other files by title keyword.
          const doc = ((docs ?? []) as any[]).find(d =>
            d.client_id === setup.client_id && !/internal/i.test(d.title ?? '') && (
              isReport
                ? (d.report_week ? d.report_week === W : /report/i.test(d.title ?? '') && within(d.shared_at, from, to))
                : !!kw && kw.test(d.title ?? '') && within(d.shared_at, from, to)
            ));
          // 2) Legacy: a Links row.
          const hit = doc ? null : ((links ?? []) as any[]).find(l =>
            l.client_id === setup.client_id
            && (isReport ? (l.link_types ?? []).includes('report/research') : !kw || kw.test(l.name ?? ''))
            && within(l.created_at, from, to),
          );
          doneAt = doc?.shared_at ?? hit?.created_at ?? mark?.marked_at ?? null;
          href = doc ? `/documents/${doc.id}` : hit?.url ?? `/clients?clientId=${setup.client_id}`;
          if (isReport) note = `Week of ${formatDate(W + 'T00:00:00')}`;
          break;
        }
        case 'call_note_saved': {
          const hit = ((notes ?? []) as any[]).find(n => n.client_id === setup.client_id && (n.meeting_date ?? kstDayOf(n.created_at)) === day);
          doneAt = hit?.created_at ?? null;
          href = `/clients?clientId=${setup.client_id}`;
          break;
        }
        case 'count_entered': {
          canMark = true; markKind = 'count';
          if (mark && mark.count_value != null) {
            const below = mark.count_total != null && mark.count_value < mark.count_total;
            note = `${mark.count_value}${mark.count_total != null ? ` of ${mark.count_total}` : ''}`;
            doneAt = below ? null : mark.marked_at;
            if (below) note += ', to check';
          }
          break;
        }
        case 'marked_done':
        default: {
          canMark = true; markKind = 'done';
          doneAt = mark?.marked_at ?? null;
          if (mark?.note) note = mark.note;
          break;
        }
      }

      // A proof stamped after `now` doesn't exist yet (matters for dry runs of past weeks).
      if (doneAt && new Date(doneAt).getTime() > nowMs) doneAt = null;
      const doneDay = kstDayOf(doneAt);
      const late = !!doneDay && doneDay > day;
      const state: ItemState = doneAt && !late ? 'done' : (isPast(day, nowMs) ? 'missed' : (doneAt ? 'done' : 'upcoming'));
      const countBelow = st.proof_type === 'count_entered' && !!mark && !doneAt;
      const base: WeekItem = {
        key: `st:${setup.client_id}:${st.id}:${day}`,
        kind: 'station', title: st.step_name, day, state,
        toCheck: state === 'upcoming' && (day <= today || countBelow),
        ownerId, ownerName: ownerId ? userName.get(ownerId) ?? null : null,
        href, canMark: canMark && state !== 'done', markKind, stepId: st.id, markWeek,
        doneAt, late: late || undefined, note, inScorecard: st.in_scorecard !== false,
      };
      items.push(base);
      if (late && doneDay && doneDay >= W && doneDay <= nextMon) {
        items.push({ ...base, key: base.key + ':done', day: doneDay, state: 'done', toCheck: false, canMark: false, late: true });
      }
      if (st.due_kind === 'date') datedDays.add(day);
    }

    // Last week's posts: a closed result, never an open item.
    const prevLu = lineupFor(setup.client_id, prevMon);
    const prevSlots = prevLu ? slotsByLineup.get(prevLu.id) ?? [] : [];
    const lastWeek = prevLu
      ? {
          posted: prevSlots.filter(s => s.status === 'posted').length,
          total: prevSlots.length,
          missedNames: prevSlots.filter(s => s.status === 'missed').map(s => kolName.get(s.kol_id) ?? 'Creator'),
        }
      : null;

    rows.push({
      key: setup.client_id + ':' + setup.template_id,
      clientId: setup.client_id,
      name: client.name,
      logoUrl: client.logo_url ?? null,
      templateName: templateName.get(setup.template_id) ?? null,
      weekNumber: lineupFor(setup.client_id, W)?.week_number ?? null,
      termEnd,
      items, posts, lastWeek,
      missed: 0, toCheck: 0, nextUpcoming: null,
    });
  }

  // ── One-off HQ tasks (not generated steps). Client rows + an Internal row.
  const { data: deliverableParents } = await (sb as any).from('deliverables').select('parent_task_id');
  const parentIds = new Set(((deliverableParents ?? []) as any[]).map(d => d.parent_task_id));
  const { data: tasks } = await (sb as any).from('tasks')
    .select('id, task_name, assigned_to, assigned_to_name, due_date, status, client_id, parent_task_id, source, completed_at')
    .is('parent_task_id', null)
    .or('source.is.null,source.neq.recurring_deliverable')
    .or(`status.neq.complete,completed_at.gte.${new Date(kstStart(W)).toISOString()}`);
  const oneOff = ((tasks ?? []) as any[]).filter(t => !parentIds.has(t.id));

  const earlierOpen: WeekItem[] = [];
  const tray: WeekItem[] = [];
  let overdueTasks = 0;
  const internal: WeekRow = {
    key: 'internal', clientId: null, name: 'Internal', logoUrl: null, templateName: null, weekNumber: null,
    termEnd: null, items: [], posts: null, lastWeek: null, missed: 0, toCheck: 0, nextUpcoming: null,
  };
  const rowByClient = new Map(rows.map(r => [r.clientId, r]));

  for (const t of oneOff) {
    const open = OPEN_TASK(t.status);
    const due: string | null = t.due_date ? String(t.due_date).slice(0, 10) : null;
    const completedAt = t.completed_at && new Date(t.completed_at).getTime() <= nowMs ? t.completed_at : null;
    const isOpen = open || !completedAt;
    if (isOpen && due && isPast(due, nowMs)) overdueTasks += 1;
    const doneDay = kstDayOf(completedAt);
    const item: WeekItem = {
      key: `task:${t.id}`, kind: 'task', title: t.task_name, day: due ?? '',
      state: !isOpen ? 'done' : (due && isPast(due, nowMs) ? 'missed' : 'upcoming'),
      toCheck: isOpen && !!due && due === today,
      ownerId: t.assigned_to ?? null, ownerName: t.assigned_to_name ?? (t.assigned_to ? userName.get(t.assigned_to) ?? null : null),
      href: t.client_id ? `/tasks?client=${t.client_id}` : '/tasks', canMark: false, doneAt: completedAt, inScorecard: true,
    };
    if (!isOpen) {
      // Completed tasks show only within the displayed week (on their due day, or completion day if late).
      if (!due || due < W || due > nextMon) continue;
      if (doneDay && doneDay > due) { item.late = true; item.state = 'missed'; }
    } else if (!due || !t.assigned_to) {
      tray.push(item); continue;
    } else if (due > nextMon) {
      tray.push(item); continue;
    } else if (due < W) {
      earlierOpen.push(item); continue;
    }
    const row = t.client_id ? rowByClient.get(t.client_id) : internal;
    if (!row) {
      // Client task for a client not on stations: keep it visible in the Internal row.
      internal.items.push({ ...item, title: item.title });
      continue;
    }
    row.items.push(item);
    if (item.late && doneDay && doneDay <= nextMon) row.items.push({ ...item, key: item.key + ':done', day: doneDay, state: 'done', toCheck: false });
  }
  if (internal.items.length) rows.push(internal);

  // ── Counts, folding target, order.
  for (const r of rows) {
    r.items.sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title));
    r.missed = r.items.filter(i => i.state === 'missed').length;
    r.toCheck = r.items.filter(i => i.toCheck).length + (r.posts?.flag ? 1 : 0);
    r.nextUpcoming = r.items.find(i => i.state === 'upcoming') ?? null;
  }
  rows.sort((a, b) =>
    b.missed - a.missed
    || b.toCheck - a.toCheck
    || (a.termEnd ?? '9999').localeCompare(b.termEnd ?? '9999')
    || a.name.localeCompare(b.name));

  const days = [0, 1, 2, 3, 4].map(n => addDays(W, n));
  for (const wd of [5, 6].map(n => addDays(W, n))) if (datedDays.has(wd) || rows.some(r => r.items.some(i => i.day === wd))) days.push(wd);
  days.push(nextMon);

  // Written-off items leave the "still open" list.
  if (earlierOpen.length) {
    const { data: wo } = await (sb as any).from('week_view_writeoffs').select('item_key').in('item_key', earlierOpen.map(i => i.key));
    const gone = new Set(((wo ?? []) as any[]).map(w => w.item_key));
    for (let i = earlierOpen.length - 1; i >= 0; i--) if (gone.has(earlierOpen[i].key)) earlierOpen.splice(i, 1);
  }
  earlierOpen.sort((a, b) => a.day.localeCompare(b.day));
  return { weekOf: W, today, days, rows, earlierOpen, tray: tray.slice(0, 40), overdueTasks, generatedAt: new Date(nowMs).toISOString() };
}

/** Leadership access: Jdot + Yano (spec §8), by user id from app_settings. */
export async function leadershipIds(sb: SupabaseClient): Promise<string[]> {
  const { data } = await (sb as any).from('app_settings').select('value').eq('key', 'leadership_user_ids').maybeSingle();
  return String(data?.value ?? '').split(',').map((s: string) => s.trim()).filter(Boolean);
}

// ── scorecards (spec §8, Jdot 2026-12-04) ────────────────────────────

export interface Scorecard {
  userId: string;
  name: string;
  due: number;
  onTime: number;
  pct: number | null;
  missed: string[];
  nextDue: string | null;
}

/**
 * One formula for everyone: stations and one-off tasks assigned to the
 * person and done on time, out of all that were due so far in the week.
 * Posts is never an item, so it is never counted. People in `excludeIds`
 * (Jdot) get no scorecard.
 */
export function computeScorecards(view: WeekView, excludeIds: string[]): Scorecard[] {
  const by = new Map<string, Scorecard>();
  for (const r of view.rows) {
    for (const i of r.items) {
      if (!i.ownerId || excludeIds.includes(i.ownerId) || !i.inScorecard) continue;
      if (i.key.endsWith(':done')) continue; // the completion-day copy of a late item
      const sc = by.get(i.ownerId) ?? { userId: i.ownerId, name: i.ownerName ?? 'Unknown', due: 0, onTime: 0, pct: null, missed: [], nextDue: null };
      const dueSoFar = i.day <= view.today && i.state !== 'upcoming';
      if (dueSoFar) {
        sc.due += 1;
        if (i.state === 'done' && !i.late) sc.onTime += 1;
        else sc.missed.push(`${i.title}${r.clientId ? ` (${r.name})` : ''}`);
      } else if (i.state === 'upcoming' && !sc.nextDue) {
        sc.nextDue = `${i.title}${r.clientId ? ` (${r.name})` : ''}, ${i.day}`;
      }
      by.set(i.ownerId, sc);
    }
  }
  return Array.from(by.values())
    .map(s => ({ ...s, pct: s.due ? Math.round((s.onTime / s.due) * 100) : null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

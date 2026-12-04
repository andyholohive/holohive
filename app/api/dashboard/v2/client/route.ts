/**
 * GET /api/dashboard/v2/client — Layer 2: Client Success
 *
 * Answers "are clients getting results?" Returns:
 *   - outputSignals: 4 KPIs above the Health table per spec § 4.1
 *     (Content posted 7d, Active campaigns, Activations live + names,
 *      Total ext. visits 7d). Aggregated across standard clients only.
 *   - clientHealth: per-standard-client row with week number, engagement
 *     context, content posted this week (and all-time), open/overdue
 *     task counts, ext. visits 7d, the renewal tone (red < 14d / amber
 *     < 30d / green), and the computed health tone (0 overdue=green,
 *     1-2=amber, 3+=red).
 *   - callNotes: recent client_meeting_notes (last 10 across all
 *     standard clients) with open action_items count.
 *   - adHocClients: side-list of ad-hoc clients so they're visible
 *     but explicitly NOT in the rollups above.
 *
 * Ad-hoc clients (Impossible, Robonet) are EXCLUDED from clientHealth.
 *
 * Ext. visits (2026-06-15): backed by `portal_visits` table (created
 * by portal_visits_skeleton migration). Reads COUNT(*) per client
 * WHERE is_external = true AND visited_at >= weekStart. Until the
 * portal-side instrumentation lands (TODO: /api/portal/log-visit), the
 * table is empty, so counts return 0. The UI subtitle still surfaces
 * "TBD" while empty so users don't read 0 as healthy. Once visits
 * start flowing, the dashboard light-flips with no code change.
 */

import { NextResponse } from 'next/server';
import { fetchAllRows } from '@/lib/paginateSelect';
import { adminSupabase, getStandardClients, getAdHocClients, renewalToneFor, overdueToneFor } from '@/lib/dashboard/queries';
import { getCampaignWeek } from '@/lib/campaignWeekHelpers';
import { getDashboardConfig } from '@/lib/dashboard/config';
import { getThisWeekKolDelivery } from '@/lib/clientDeliveryService';
import { requireRole } from '@/lib/requireSuperAdmin';
import { isInternalVisitor } from '@/lib/portalVisitorFilter';
import { kstIsoDate } from '@/lib/dateFormat';

export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 60_000;
let cached: { value: any; at: number } | null = null;

function startOfWeekUtc(): Date {
  const x = new Date();
  const day = x.getUTCDay();
  const diff = day === 0 ? 6 : day - 1;
  x.setUTCDate(x.getUTCDate() - diff);
  x.setUTCHours(0, 0, 0, 0);
  return x;
}

export async function GET(request: Request) {
  // [2026-12-04, spec v19 §11] These routes had no role check, only the
  // session middleware: a guest or a pending sign-up could read team,
  // client and pipeline data directly. Leadership-only access is Phase 3.
  const guard = await requireRole(request, ['member', 'admin', 'super_admin']);
  if (!guard.ok) return guard.response;

  // ?fresh=1 bypasses the 60s in-memory cache. Used by the Client
  // Context modal close handler so a freshly-saved call note shows up
  // immediately instead of after the next TTL window.
  const url = new URL(request.url);
  const force = url.searchParams.get('fresh') === '1';
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return NextResponse.json(cached.value);
  }

  try {
    const sb = adminSupabase();
    const cfg = await getDashboardConfig();
    const weekStartIso = startOfWeekUtc().toISOString();
    /**
     * Ext. Visits is named "last 7 days" and is now measured that way
     * [2026-07-27]. It previously reused weekStartIso — Monday 00:00 UTC of the
     * current calendar week — so on a Monday morning the column read ~0 and
     * every client looked disengaged, then climbed through the week and reset.
     * A rolling window is what "recent engagement" means and what the field
     * name promises. Other metrics keep the calendar-week anchor deliberately:
     * they answer "what happened this week", which is a different question.
     */
    const rolling7dIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const [standardClients, adHocClients] = await Promise.all([
      getStandardClients(sb),
      getAdHocClients(sb),
    ]);

    const standardClientIds = standardClients.map(c => c.id);
    // [2026-07-06] Coverage-aware status per the Clients page — a standard
    // client whose coverage has lapsed is Paused, not Active. Used to scope
    // the "Active Campaigns" KPI and to badge each Client Health row so the
    // dashboard matches what /clients shows.
    const todayIso = new Date().toISOString().slice(0, 10);
    const clientStatusOf = (c: { covered_through: string | null }): 'active' | 'paused' =>
      c.covered_through && c.covered_through >= todayIso ? 'active' : 'paused';
    const activeStandardIdSet = new Set(
      standardClients.filter(c => clientStatusOf(c) === 'active').map(c => c.id),
    );
    // [2026-06-16] Recent Call Notes spans ALL live clients (standard +
    // ad-hoc). KPI rollups stay standard-only — the spec only excludes
    // ad-hoc from "average client" math, not from conversation logs.
    const adHocClientIds = adHocClients.map(c => c.id);
    const allLiveClientIds = [...standardClientIds, ...adHocClientIds];
    if (standardClientIds.length === 0) {
      const empty = {
        asOf: new Date().toISOString(),
        thresholds: cfg,
        outputSignals: {
          contentPostedLast7d: 0,
          activeCampaigns: 0,
          activationsLive: { count: 0, names: [] as string[] },
          totalExtVisitsLast7d: 0,
        },
        clientHealth: [],
        callNotes: [],
        adHocClients,
      };
      cached = { value: empty, at: Date.now() };
      return NextResponse.json(empty);
    }

    const [tasksRes, contentsThisWeekRes, contentsAllTimeRes, campaignsRes, meetingNotesRes, extVisitsRes, docOpensRes] = await Promise.all([
      // Open tasks linked to standard clients
      (sb as any)
        .from('tasks')
        .select('id, client_id, status, due_date, completed_at')
        .in('client_id', standardClientIds),
      // Content posted this week per standard client.
      // [2026-06-17] Fixed Flow D bug — contents has no client_id column.
      // Embed the campaign so we can derive the client_id via campaign_id.
      // Previously the query silently errored (.in('client_id', ...) on a
      // non-existent column), zeroing out the entire KPI.
      // [2026-07-05 AUDIT-FIX] multipost_group_id included so the
      // aggregation below can collapse cross-platform mirrors to one
      // counted post (same dedup rule as the company leaderboard).
      (sb as any)
        .from('contents')
        .select('id, status, activation_date, campaign_id, multipost_group_id, campaigns!inner(client_id)')
        .eq('status', 'posted')
        .gte('activation_date', weekStartIso.slice(0, 10))
        .in('campaigns.client_id', standardClientIds),
      // [2026-06-11] All-time content posted per client — drives spec § 4.2's
      // "Content Posted" column (total count, not just this week).
      // [2026-06-17] Same client_id-via-campaign fix as above.
      // Paginated (audit H4): the all-time posted-contents scan capped at 1000
      // rows and every client's "Content Posted" total silently plateaued.
      fetchAllRows(() => (sb as any)
        .from('contents')
        .select('id, campaign_id, multipost_group_id, campaigns!inner(client_id)')
        .eq('status', 'posted')
        .in('campaigns.client_id', standardClientIds)),
      // [2026-06-11] Active campaigns for the Output Signals KPI row — spec
      // § 4.1. status is TitleCase ("Active") not lowercase per a sample query.
      (sb as any)
        .from('campaigns')
        .select('id, client_id, status')
        .in('client_id', standardClientIds)
        // [2026-07-29 per Andy] 'Planning' counts as live — see the note in
        // app/api/telegram/webhook/route.ts. Nobody advances the status field
        // and it has no reachable control, so gating on it silently hid Umia
        // and Tria from this KPI while both were mid-campaign.
        .in('status', ['Active', 'Planning'])
        .is('archived_at', null)
        // [2026-07-28] Newest first so campaignIdByClient below picks the
        // most recent when a client runs more than one active campaign.
        // Ordering matters only for that pick — the KPI count is unaffected.
        .order('created_at', { ascending: false }),
      // [2026-06-15] Per HHP Team Dashboard Spec § 4.3 — call notes
      // are pulled from the "portal context field," now backed by
      // `client_context.call_notes` JSONB. Replaces the earlier read
      // from client_meeting_notes + meeting_action_items (parallel
      // tables that were built but never wired to a UI entry point).
      // Each call_notes element holds the meeting date, content,
      // action items, and TG send stamps inline — we flatten them
      // below into the same DTO shape so /dashboard/_tabs/ClientTab.tsx
      // doesn't change.
      // [2026-06-16] Reads across ALL live clients (standard + ad-hoc)
      // so notes logged against an ad-hoc engagement still surface.
      (sb as any)
        .from('client_context')
        .select('client_id, call_notes')
        .in('client_id', allLiveClientIds),
      // [2026-06-15] External portal visits per client this week —
      // wired against portal_visits (created by portal_visits_skeleton
      // migration). Empty table → counts return 0. Once the
      // /api/portal/log-visit instrumentation lands, this lights up
      // automatically with no UI change.
      (sb as any)
        .from('portal_visits')
        .select('client_id')
        .in('client_id', standardClientIds)
        .eq('is_external', true)
        .gte('visited_at', rolling7dIso),
      // [2026-07-17 Document Portal] External document opens in the same window
      // feed the Ext. Visits column — a client reading a hosted delivery PDF is
      // an external engagement. Distinct (client, session) doc_opened events
      // from a non-@holohive.io viewer, deduped below so a multi-open session
      // counts once.
      (sb as any)
        .from('document_access_log')
        .select('client_id, session_id, viewer_email')
        .eq('event_type', 'doc_opened')
        .in('client_id', standardClientIds)
        .gte('occurred_at', rolling7dIso),
    ]);

    const tasks = (tasksRes.data ?? []) as any[];
    const contentsThisWeek = (contentsThisWeekRes.data ?? []) as any[];
    const contentsAllTime = (contentsAllTimeRes.data ?? []) as any[];
    const activeCampaigns = (campaignsRes.data ?? []) as any[];

    // [2026-07-28] One active campaign per client, so the Client Health
    // table can link a row straight to its campaign page.
    //
    // A client can hold more than one active campaign (Venice has two).
    // First wins, and the query is ordered created_at desc, so that's the
    // newest — the one someone clicking from a "this week" health table
    // means. Clients with no active campaign map to null and the UI falls
    // back rather than linking somewhere that 404s.
    const campaignIdByClient = new Map<string, string>();
    for (const c of activeCampaigns) {
      if (c.client_id && c.id && !campaignIdByClient.has(c.client_id)) {
        campaignIdByClient.set(c.client_id, c.id);
      }
    }
    const extVisitsLast7d = (extVisitsRes.data ?? []) as Array<{ client_id: string }>;
    const contextRows = (meetingNotesRes.data ?? []) as Array<{
      client_id: string;
      call_notes: Array<{
        id: string;
        meeting_date: string;
        content: string;
        action_items: Array<{
          id: string;
          text: string;
          owner_user_id: string | null;
          owner_client_side: boolean;
          is_done: boolean;
        }>;
        sent_to_client_tg_at: string | null;
        sent_to_client_tg_by: string | null;
        created_at: string;
      }> | null;
    }>;

    // Per-client task aggregations
    const taskAgg = new Map<string, { open: number; overdue: number; doneThisWeek: number }>();
    for (const t of tasks) {
      const cur = taskAgg.get(t.client_id) ?? { open: 0, overdue: 0, doneThisWeek: 0 };
      if (t.status === 'complete') {
        if (t.completed_at && t.completed_at >= weekStartIso) cur.doneThisWeek += 1;
      } else {
        cur.open += 1;
        if (overdueToneFor(t.due_date, t.status, cfg.overdue_yellow_days, cfg.overdue_red_days) !== 'none') {
          cur.overdue += 1;
        }
      }
      taskAgg.set(t.client_id, cur);
    }

    // Per-client content posted-this-week + all-time counts.
    // [2026-06-17] client_id resolves via the embedded campaigns row
    // (contents has no client_id column — fixed in the fetch above).
    // [2026-07-05 AUDIT-FIX] multipost dedup — a cross-platform mirror
    // group counts as ONE post (first row per multipost_group_id wins;
    // counts don't care which group member represents it).
    const countDeduped = (rows: any[]): Map<string, number> => {
      const byClient = new Map<string, number>();
      const seenGroups = new Set<string>();
      for (const c of rows) {
        const clientId = c.campaigns?.client_id;
        if (!clientId) continue;
        if (c.multipost_group_id) {
          if (seenGroups.has(c.multipost_group_id)) continue;
          seenGroups.add(c.multipost_group_id);
        }
        byClient.set(clientId, (byClient.get(clientId) ?? 0) + 1);
      }
      return byClient;
    };
    const contentThisWeekByClient = countDeduped(contentsThisWeek);
    const contentAllTimeByClient = countDeduped(contentsAllTime);

    // Per-client external visit counts over the rolling 7 days.
    const extVisitsByClient = new Map<string, number>();
    for (const v of extVisitsLast7d) {
      extVisitsByClient.set(v.client_id, (extVisitsByClient.get(v.client_id) ?? 0) + 1);
    }

    // [2026-07-17 Document Portal] Supplement with external document opens.
    // Count each (client, session) once, and only external viewers (a null or
    // @holohive.io email is a team preview and must not inflate client engagement).
    const docOpens = (docOpensRes.data ?? []) as Array<{ client_id: string; session_id: string | null; viewer_email: string | null }>;
    const docOpenSessions = new Set<string>();
    let extDocOpensTotal = 0;
    // Team accounts and test logins are previews, not client engagement
    // [spec v19 §11] — same rule as portal visits. One lookup per email.
    const internalByEmail = new Map<string, boolean>();
    for (const e of Array.from(new Set(docOpens.map(o => (o.viewer_email || '').toLowerCase()).filter(Boolean)))) {
      internalByEmail.set(e, await isInternalVisitor(sb as any, e));
    }
    for (const o of docOpens) {
      const email = (o.viewer_email || '').toLowerCase();
      if (!email || internalByEmail.get(email)) continue; // team preview / test login — skip
      const key = `${o.client_id}::${o.session_id ?? email}`;
      if (docOpenSessions.has(key)) continue;
      docOpenSessions.add(key);
      extVisitsByClient.set(o.client_id, (extVisitsByClient.get(o.client_id) ?? 0) + 1);
      extDocOpensTotal += 1;
    }

    // [2026-06-11] Output Signals row — spec § 4.1.
    // Activations live. [2026-12-04, spec v19 §11] This read only the
    // hand-filled clients.activations[] array — which nothing in the UI
    // writes and getStandardClients didn't even select — so it was always 0.
    // Now: activations synced from the microsites (activation_snapshots)
    // that are live today (Korea date), for campaigns of active standard
    // clients, plus any names still typed into clients.activations[].
    const todayKst = kstIsoDate();
    const standardIds = standardClients.map(c => c.id);
    const { data: liveSnaps } = standardIds.length
      ? await (sb as any)
          .from('activation_snapshots')
          .select('activation_name, status, start_date, end_date, campaigns!inner(client_id)')
          .in('campaigns.client_id', standardIds)
      : { data: [] };
    const activationNames: string[] = [];
    for (const a of (liveSnaps ?? []) as any[]) {
      const started = !a.start_date || a.start_date <= todayKst;
      const notEnded = !a.end_date || a.end_date >= todayKst;
      if (a.status === 'live' && started && notEnded && activeStandardIdSet.has(a.campaigns?.client_id)) {
        activationNames.push(a.activation_name);
      }
    }
    for (const c of standardClients) {
      const acts = (c as any).activations as string[] | null | undefined;
      if (Array.isArray(acts)) for (const n of acts) if (n && !activationNames.includes(n)) activationNames.push(n);
    }
    // [2026-07-06] Only campaigns of ACTIVE-bucket clients count toward the
    // "Active Campaigns" KPI — a Paused client's campaign shouldn't inflate
    // it, matching the Clients page (which shows that client under Paused).
    const activeCampaignsScoped = activeCampaigns.filter(c => activeStandardIdSet.has(c.client_id));
    const outputSignals = {
      contentPostedLast7d: contentsThisWeek.length,
      activeCampaigns: activeCampaignsScoped.length,
      activationsLive: {
        count: activationNames.length,
        names: activationNames,
      },
      // Ext. visits — portal page visits (portal_visits) + external document
      // opens (document_access_log). Both are real external engagement signals.
      totalExtVisitsLast7d: extVisitsLast7d.length + extDocOpensTotal,
    };

    // [2026-06-15] Flatten client_context.call_notes JSONB into the
    // same shape ClientTab.tsx expects. Each row contributes 0+ notes;
    // we sort newest-first and cap at 10 (legacy behaviour).
    type ActionItemDto = {
      id: string;
      text: string;
      owner: string;
      ownerSide: 'hh' | 'client';
      done: boolean;
    };
    type CallNoteDto = {
      id: string;
      client_id: string;
      client_name: string | null;
      client_logo_url: string | null;
      client_renewal_tone: 'green' | 'amber' | 'red' | 'unknown';
      title: string;
      content: string;
      meeting_date: string;
      attendees: string | null;
      sent_to_client_tg_at: string | null;
      openHhActionItems: number;
      actionItems: ActionItemDto[];
    };

    // Resolve HH owner names (single round-trip across all HH-side items
    // across all flattened call notes).
    const userIdsForActionItems = new Set<string>();
    for (const row of contextRows) {
      for (const n of row.call_notes ?? []) {
        for (const ai of n.action_items ?? []) {
          if (ai.owner_user_id && !ai.owner_client_side) {
            userIdsForActionItems.add(ai.owner_user_id);
          }
        }
      }
    }
    const ownerNameLookup = new Map<string, string>();
    if (userIdsForActionItems.size > 0) {
      const { data: ownerUsers } = await (sb as any)
        .from('users')
        .select('id, name')
        .in('id', Array.from(userIdsForActionItems));
      for (const u of (ownerUsers ?? []) as Array<{ id: string; name: string }>) {
        ownerNameLookup.set(u.id, u.name);
      }
    }

    const flatCallNotes: CallNoteDto[] = [];
    for (const row of contextRows) {
      for (const n of row.call_notes ?? []) {
        const items: ActionItemDto[] = (n.action_items ?? []).map(ai => ({
          id: ai.id,
          text: ai.text,
          owner: ai.owner_client_side
            ? 'Client'
            : (ai.owner_user_id ? ownerNameLookup.get(ai.owner_user_id) ?? 'Holo Hive' : 'Holo Hive'),
          ownerSide: ai.owner_client_side ? 'client' : 'hh',
          done: !!ai.is_done,
        }));
        const openHh = items.filter(i => i.ownerSide === 'hh' && !i.done).length;
        flatCallNotes.push({
          id: n.id,
          client_id: row.client_id,
          client_name: null, // filled in below
          client_logo_url: null, // filled in below
          client_renewal_tone: 'unknown', // filled in below
          title: '', // free-form notes don't have a title in the spec'd shape
          content: n.content,
          meeting_date: n.meeting_date,
          attendees: null,
          sent_to_client_tg_at: n.sent_to_client_tg_at,
          openHhActionItems: openHh,
          actionItems: items,
        });
      }
    }
    flatCallNotes.sort((a, b) => (b.meeting_date || '').localeCompare(a.meeting_date || ''));

    // Client name + logo + renewal-tone lookup so the call note card
    // can render the client header without a per-row join in the UI.
    // Ad-hoc clients are included so notes against them resolve to a
    // name, not "null".
    type ClientMeta = {
      name: string;
      logo_url: string | null;
      renewal_tone: 'green' | 'amber' | 'red' | 'unknown';
    };
    const clientMetaById = new Map<string, ClientMeta>();
    for (const c of standardClients) {
      // [F1 2026-07-02] Legacy engagement_end_date column dropped;
      // renewal math sources purely from covered_through.
      const renewalDate = c.covered_through;
      const renewal = renewalToneFor(renewalDate, cfg.renewal_red_days, cfg.renewal_amber_days);
      clientMetaById.set(c.id, {
        name: c.name,
        logo_url: (c as any).logo_url ?? null,
        renewal_tone: renewalDate ? renewal.tone : 'unknown',
      });
    }
    for (const c of adHocClients) {
      clientMetaById.set(c.id, {
        name: c.name,
        logo_url: c.logo_url ?? null,
        // Ad-hoc engagements have no SLA renewal window — tone stays
        // 'unknown' so the rail / fallback tile use the neutral palette.
        renewal_tone: 'unknown',
      });
    }

    // [2026-07-10] Week number now uses the canonical Monday-anchored
    // helper (lib/campaignWeekHelpers). The old raw FLOOR((NOW-start)/7)+1
    // counted the partial pre-Monday week, so a Thursday-start client
    // read one week AHEAD of the campaign page (Jdot: "Campaign page
    // says Week 9, Team Dashboard says Wk 10"). Supersedes the literal
    // spec § 4.2 formula — one week rule app-wide per the 2026-06-23
    // consolidation.
    const weekNumberFor = (startedDate: string | null | undefined): number | null =>
      getCampaignWeek(startedDate)?.weekNumber ?? null;

    // [2026-06-11] Health tone per spec § 4.2:
    // 0 overdue = green/healthy, 1-2 = amber/needs attention, 3+ = red/at risk.
    // No subjective weighting per spec § 12 locked decisions.
    const healthToneFor = (overdueCount: number): 'green' | 'amber' | 'red' => {
      if (overdueCount === 0) return 'green';
      if (overdueCount <= 2) return 'amber';
      return 'red';
    };

    // [2026-06-25] This-Week KOL delivery roll-up per client. Pulls
    // the confirmed/completed lineup for each client's active campaigns
    // and joins against content_submissions to bucket each KOL into
    // Approved / In QA / Not submitted. See lib/clientDeliveryService.
    const deliveryByClient = await getThisWeekKolDelivery(sb as any, standardClientIds);

    // [2026-07-10] TG Comment Sentiment v3 — FUD-spike client alert
    // (threshold confirmed by Jdot: fud >= 15% of scored comments in the
    // last 14 days, or 5+ FUD comments on a single post).
    const fudAlertByClient = new Map<string, boolean>();
    /** What fired the alert, for the Client Health row expansion. */
    type FudDetail = {
      fud: number; scored: number; sharePct: number; maxOnPost: number;
      reason: 'share' | 'concentration' | 'share + concentration' | null;
      comments: Array<{ text: string; original: string | null; sentAt: string; reactions: number; link: string | null }>;
    };
    const fudDetailByClient = new Map<string, FudDetail>();
    try {
      const since14 = new Date(Date.now() - 14 * 86_400_000).toISOString();
      const { data: scoredRows } = await (sb as any)
        .from('post_comments')
        .select('content_id, sentiment_label, contents!inner(campaigns!inner(client_id))')
        .in('sentiment_label', ['positive', 'negative', 'fud'])
        .gte('sent_at', since14)
        .limit(10000);
      // [2026-08-14 per Andy] Complimentary posts don't raise a FUD alert.
      // Their threads are a crowd reacting to ANOTHER project that our client
      // was mentioned alongside, so FUD there isn't FUD about our client —
      // and this alert is the one that would wake someone up over it. Same
      // exclusion the campaign sentiment rollup applies.
      const { data: compRows } = await (sb as any)
        .from('content_tag_assignments')
        .select('content_id, content_tags!inner(name)')
        .eq('content_tags.name', 'Complimentary');
      const complimentary = new Set(((compRows ?? []) as Array<{ content_id: string }>).map(r => r.content_id));

      const agg = new Map<string, { scored: number; fud: number; fudByPost: Map<string, number> }>();
      for (const r of ((scoredRows ?? []) as any[])) {
        const clientId = r?.contents?.campaigns?.client_id;
        if (!clientId) continue;
        if (complimentary.has(r.content_id)) continue;
        const a = agg.get(clientId) ?? { scored: 0, fud: 0, fudByPost: new Map() };
        a.scored++;
        if (r.sentiment_label === 'fud') {
          a.fud++;
          a.fudByPost.set(r.content_id, (a.fudByPost.get(r.content_id) || 0) + 1);
        }
        agg.set(clientId, a);
      }
      for (const [clientId, a] of agg) {
        const maxOnPost = Math.max(0, ...a.fudByPost.values());
        const byShare = a.scored > 0 && a.fud / a.scored >= 0.15;
        const byPost = maxOnPost >= 5;
        fudAlertByClient.set(clientId, byShare || byPost);

        // [2026-08-14 per Andy] A red flag with no explanation is unactionable
        // — you can see THAT a client tripped the alert but not what was said.
        // Carry the arithmetic and the actual comments so the row expansion
        // can show what fired it.
        fudDetailByClient.set(clientId, {
          fud: a.fud,
          scored: a.scored,
          sharePct: a.scored > 0 ? Math.round((a.fud / a.scored) * 100) : 0,
          maxOnPost,
          reason: byShare && byPost ? 'share + concentration'
            : byShare ? 'share' : byPost ? 'concentration' : null,
          comments: [],
        });
      }

      // Verbatims for the clients that actually tripped it. Fetched only for
      // those, and capped — this is a dashboard row expansion, not the quote
      // bank on the campaign page.
      const alerted = [...fudAlertByClient.entries()].filter(([, on]) => on).map(([id]) => id);
      if (alerted.length > 0) {
        const { data: fudRows } = await (sb as any)
          .from('post_comments')
          .select('content_id, text, en_gloss, sent_at, reaction_total, contents!inner(content_link, campaigns!inner(client_id))')
          .eq('sentiment_label', 'fud')
          .gte('sent_at', since14)
          .order('reaction_total', { ascending: false, nullsFirst: false })
          .limit(200);
        for (const r of ((fudRows ?? []) as any[])) {
          const clientId = r?.contents?.campaigns?.client_id;
          if (!clientId || !fudAlertByClient.get(clientId)) continue;
          if (complimentary.has(r.content_id)) continue;
          const d = fudDetailByClient.get(clientId);
          if (!d || d.comments.length >= 5) continue;
          d.comments.push({
            text: r.en_gloss || r.text,
            original: r.en_gloss ? r.text : null,
            sentAt: r.sent_at,
            reactions: Number(r.reaction_total) || 0,
            link: r?.contents?.content_link ?? null,
          });
        }
      }
    } catch { /* sentiment tables optional — alert stays off */ }

    // Build client health rows — ACTIVE-bucket clients only. Per Andy
    // 2026-07-06, Paused clients (coverage lapsed) are excluded from the
    // health table entirely, matching the Clients page's Active tab.
    const clientHealth = standardClients.filter(c => clientStatusOf(c) === 'active').map(c => {
      const t = taskAgg.get(c.id) ?? { open: 0, overdue: 0, doneThisWeek: 0 };
      // [F1 2026-07-02] Legacy engagement_end_date column dropped.
      const renewalDate = c.covered_through;
      const renewal = renewalToneFor(renewalDate, cfg.renewal_red_days, cfg.renewal_amber_days);
      const delivery = deliveryByClient[c.id];
      return {
        id: c.id,
        name: c.name,
        slug: c.slug,
        logo_url: c.logo_url,
        // [2026-07-28] Newest active campaign, so the Client Health row
        // can link straight to it. null when the client has none — the
        // UI falls back to the client record instead of a dead link.
        campaignId: campaignIdByClient.get(c.id) ?? null,
        // [2026-07-06] Coverage-aware status matching the Clients page so
        // the UI can badge Paused engagements distinctly from Active.
        status: clientStatusOf(c),
        // Kept in response for callers that still surface engagement dates;
        // now sourced from the active stint via client_coverage_status.
        engagement_start_date: c.stint_start,
        engagement_end_date: c.covered_through,
        weekNumber: weekNumberFor(c.stint_start),
        // Renewal tone/days kept for callers that still read them
        // (e.g. callNotes header tints). The Client Success tab itself
        // no longer renders a Renewal column post-2026-06-25 — the
        // Renewals & Pipeline tab is the single source of truth.
        renewal_tone: renewal.tone,
        renewal_days_left: renewal.daysLeft,
        openTasks: t.open,
        overdueTasks: t.overdue,
        completedThisWeek: t.doneThisWeek,
        contentPostedThisWeek: contentThisWeekByClient.get(c.id) ?? 0,
        totalContentPosted: contentAllTimeByClient.get(c.id) ?? 0,
        // Ext. visits — backed by portal_visits. 0 until portal-side
        // instrumentation lands.
        extVisitsLast7d: extVisitsByClient.get(c.id) ?? 0,
        healthTone: healthToneFor(t.overdue),
        fudAlert: fudAlertByClient.get(c.id) ?? false,
        fudDetail: fudAlertByClient.get(c.id) ? (fudDetailByClient.get(c.id) ?? null) : null,
        is_whitelisted: c.is_whitelisted ?? false,
        kolDelivery: delivery
          ? {
              week_number: delivery.week_number,
              approved: delivery.approved,
              total: delivery.total,
              rows: delivery.rows,
            }
          : { week_number: null, approved: 0, total: 0, rows: [] },
      };
    });

    const callNotes = flatCallNotes.slice(0, 10).map(n => {
      const meta = clientMetaById.get(n.client_id);
      return {
        ...n,
        client_name: meta?.name ?? null,
        client_logo_url: meta?.logo_url ?? null,
        client_renewal_tone: meta?.renewal_tone ?? 'unknown',
      };
    });

    const payload = {
      asOf: new Date().toISOString(),
      thresholds: cfg,
      outputSignals,
      clientHealth,
      // Count of standard clients hidden from the health table because
      // their coverage lapsed (Paused). Surfaced in the header subtitle.
      pausedExcludedCount: standardClients.length - activeStandardIdSet.size,
      callNotes,
      adHocClients,
    };

    cached = { value: payload, at: Date.now() };
    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: 'Failed to load Client Success layer', detail: (err as Error).message },
      { status: 500 },
    );
  }
}

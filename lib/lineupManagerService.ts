/**
 * Lineup Manager service layer.
 *
 * Per-week KOL selection + approval flow per HHP Lineup Manager Spec
 * (Jdot, 2026-06-01). Implements CRUD for lineups + angles + slots,
 * state transitions (draft → proposed → confirmed → completed),
 * audit log writes, and confirm-time side effects (auto-add KOLs to
 * campaign_kols + post lineup to TG ops chat + DM Jdot/Quazo).
 *
 * Permission gating per § 4.3 lives here, not in RLS, because
 * status-dependent rules (Quazo can propose but only on Drafts; Jdot
 * is the only one who can Confirm) need application context.
 *
 * Client-side import via `LineupManagerService` from this file.
 */

import { formatDateTimeKst } from '@/lib/dateFormat';
import { SupabaseClient } from '@supabase/supabase-js';
import { addWeeks, canStartLineup, lineupWeekEnded } from './lineupDeadline';
import { renderTemplate } from './messageTemplates';
import { escapeHtml } from './telegramHtml';
import { slotStatusFromExistingContent } from './lineupSlotSync';
import {
  getCampaignWeek,
  mondayOfCampaignWeek as mondayOfCampaignWeekHelper,
} from '@/lib/campaignWeekHelpers';

// ─── Types ──────────────────────────────────────────────────────────

export type LineupStatus = 'draft' | 'proposed' | 'confirmed' | 'completed';

/**
 * Extended weekly lifecycle (KOL Brief Delivery spec, 2026-07):
 * Proposed → Confirmed → Brief preview → Approved (links minted) → Delivered.
 *
 * The three brief-delivery stages are DISPLAY sub-states of `confirmed`,
 * derived live from `kol_brief_tokens` — they are never written to
 * `campaign_lineups.status` (the `lineup_status` enum is untouched, so the
 * Propose/Confirm gate, ops-group post, and activity log all keep working
 * on the four stored statuses).
 *
 *   brief_preview — confirmed, links not yet minted. The Briefs & Delivery
 *                   console is showing the QC/preview gate.
 *   approved      — per-KOL links minted (QC approved), not all sent yet.
 *   delivered     — every minted link has been copied/sent to its KOL.
 */
export type LineupLifecycleStage =
  | LineupStatus
  | 'brief_preview'
  | 'approved'
  | 'delivered';

/** Token mint/sent counts for one lineup — see KolBriefService.getTokenStatsByLineup. */
export type LineupBriefStats = { minted: number; sent: number };

/**
 * Derive the extended lifecycle stage for a lineup. Pure — pass the stored
 * status plus that lineup's brief-token stats (null/undefined when no tokens
 * were fetched or none exist).
 */
export function deriveLineupLifecycleStage(
  status: LineupStatus,
  brief: LineupBriefStats | null | undefined,
  /** `campaign_lineups.week_of` (YYYY-MM-DD). Pass it wherever it's on hand. */
  weekOf?: string | null,
): LineupLifecycleStage {
  if (status !== 'confirmed') return status;
  // A week that is over is over. The brief stages describe work in flight,
  // so once the week has ended they stop being the useful fact — a week
  // whose links were never minted was reading "Brief Preview" weeks later.
  // Same rule the LINEUP_COMPLETION cron flips the stored status on
  // (week_of + 6 < today); this just doesn't wait for 06:00 UTC.
  if (weekOf && hasWeekEnded(weekOf)) return 'completed';
  if (!brief || brief.minted === 0) return 'brief_preview';
  return brief.sent >= brief.minted ? 'delivered' : 'approved';
}

/** Has the Mon-anchored week starting `weekOf` (YYYY-MM-DD) finished? */
export function hasWeekEnded(weekOf: string): boolean {
  const end = new Date(`${weekOf}T00:00:00Z`);
  if (Number.isNaN(end.getTime())) return false;
  end.setUTCDate(end.getUTCDate() + 6);
  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return end.getTime() < todayUtc;
}

export type LineupSlotStatus = 'pending' | 'posted' | 'missed';
export type LineupDraftState = 'in_review' | 'changes_requested' | 'approved';
export type LineupActivityAction =
  | 'draft_saved' | 'proposed' | 'confirmed' | 'completed' | 'unlocked'
  | 'duplicated' | 'kol_added' | 'kol_removed' | 'angle_added'
  | 'angle_removed' | 'angle_renamed' | 'slot_reordered' | 'slot_status_set';

export type CampaignLineup = {
  id: string;
  campaign_id: string;
  week_number: number;
  week_of: string; // YYYY-MM-DD
  status: LineupStatus;
  proposed_by: string | null;
  proposed_at: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  /** Internal-only weekly notes. Never rendered on a client-facing surface. */
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type LineupAngle = {
  id: string;
  lineup_id: string;
  angle_name: string;
  sort_order: number;
  created_at: string;
};

export type LineupSlot = {
  id: string;
  angle_id: string;
  kol_id: string;
  sort_order: number;
  status: LineupSlotStatus;
  created_at: string;
  /** Set when an admin overrode the status by hand (see setSlotStatus). */
  status_set_by?: string | null;
  status_set_at?: string | null;
  status_reason?: string | null;
  /**
   * Derived at read time from the latest /draft for this slot, never stored
   * [Jdot spec 2026-11-12]. Only meaningful while `status` is 'pending':
   * posted and missed win over it.
   */
  draft_state?: LineupDraftState | null;
};

export type LineupActivityLogRow = {
  id: string;
  lineup_id: string;
  action: LineupActivityAction;
  actor: string | null;
  /** Joined from `users.name` — null when the actor row is missing or
      the system performed the action (cron, server-side). */
  actor_name?: string | null;
  details: string | null;
  ts: string;
};

/** Composite returned by `getLineupFull` — what the UI usually wants. */
export type LineupFull = CampaignLineup & {
  angles: Array<LineupAngle & { slots: LineupSlot[] }>;
  // [2026-07-02] Joined `users.name` for proposed_by / confirmed_by so the
  // read-only summary panel can show "Confirmed by Andy" without an extra
  // fetch. Nullable when the actor row is missing or the field itself is null.
  proposed_by_name?: string | null;
  confirmed_by_name?: string | null;
};

/**
 * End-of-week close-out summary for one lineup (per Andy 2026-07-13).
 * Produced by `markCompletedIfWeekEnded` so the cron can post a single
 * ops-terminal line — "«campaign» Wk N closed. X/Y posted, missed: …".
 */
export type LineupCloseOut = {
  lineupId: string;
  campaignId: string | null;
  campaignName: string;
  weekNumber: number;
  /** Slots that reached 'posted' (content landed). */
  posted: number;
  /** Total slots in the lineup. */
  total: number;
  /** KOL names whose slots were still pending → flipped to missed. */
  missedNames: string[];
  /** Per-campaign ops chat fallback (campaigns.tg_ops_group_id). */
  opsChatId: string | null;
  /** Test campaigns get marked completed but never post to TG. */
  isTest: boolean;
};

// ─── Helpers ────────────────────────────────────────────────────────

/**
 * Compute the Monday-anchored ISO date for week N of a campaign.
 *
 * [2026-06-23] Behaviour change: Week 1 now anchors to the **first
 * Monday on or after** start_date (not the Monday containing start).
 * This aligns lineup weeks across all campaigns regardless of which
 * day the campaign starts on — per Andy's spec.
 *
 * Delegates to lib/campaignWeekHelpers.ts so the math stays in lockstep
 * with the campaign hero, public portal, and any other week-counter
 * surfaces. Anything that wants to compute campaign weeks should call
 * those helpers directly; this function is preserved for the lineup
 * service's existing callers.
 */
export function mondayOfCampaignWeek(campaignStartDate: string, weekNumber: number): string {
  const monday = mondayOfCampaignWeekHelper(campaignStartDate, weekNumber);
  if (!monday) {
    // Defensive fallback — preserves the old return shape so callers
    // don't have to handle null. Returns the input date as-is.
    return campaignStartDate.slice(0, 10);
  }
  // Use local Y-M-D so we return the visible Monday's calendar date,
  // not a UTC-shifted one.
  const y = monday.getFullYear();
  const m = String(monday.getMonth() + 1).padStart(2, '0');
  const d = String(monday.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Compute "what week of the campaign are we in right now?" Used to
 * preselect the current week in the Week Selector.
 *
 * [2026-06-23] Returns 1 for any date before Week 1's Monday (per
 * Andy's call: no Week 0 state on already-running campaigns).
 * Anchored on the first Monday on/after start per
 * lib/campaignWeekHelpers.ts.
 */
export function currentWeekNumber(campaignStartDate: string, now = new Date()): number | null {
  const week = getCampaignWeek(campaignStartDate, now);
  return week?.weekNumber ?? null;
}

// ─── Service ────────────────────────────────────────────────────────

export class LineupManagerService {
  constructor(private readonly supabase: SupabaseClient) {}

  // ── Lineups ──────────────────────────────────────────────────────

  /** Get a single lineup with all its angles and slots. */
  async getLineupFull(lineupId: string): Promise<LineupFull | null> {
    const { data: lineup, error: lErr } = await (this.supabase as any)
      .from('campaign_lineups')
      .select('*')
      .eq('id', lineupId)
      .maybeSingle();
    if (lErr) throw lErr;
    if (!lineup) return null;

    const { data: angles, error: aErr } = await (this.supabase as any)
      .from('lineup_angles')
      .select('*')
      .eq('lineup_id', lineupId)
      .order('sort_order');
    if (aErr) throw aErr;

    if (!angles || angles.length === 0) {
      return { ...(lineup as CampaignLineup), angles: [] };
    }

    const angleIds = (angles as LineupAngle[]).map(a => a.id);
    const { data: slots, error: sErr } = await (this.supabase as any)
      .from('lineup_slots')
      .select('*')
      .in('angle_id', angleIds)
      .order('sort_order');
    if (sErr) throw sErr;

    // Draft state per slot: the newest /draft row decides. A failed read
    // just leaves the slots on their base status.
    const draftStateBySlot = new Map<string, LineupDraftState>();
    const slotIds = ((slots || []) as LineupSlot[]).map(s => s.id);
    if (slotIds.length > 0) {
      const { data: drafts } = await (this.supabase as any)
        .from('content_drafts')
        .select('lineup_slot_id, status, version_n')
        .in('lineup_slot_id', slotIds)
        .order('version_n', { ascending: false });
      const seen = new Set<string>();
      for (const d of (drafts || []) as Array<{ lineup_slot_id: string; status: string }>) {
        if (seen.has(d.lineup_slot_id)) continue;
        seen.add(d.lineup_slot_id);
        const state: LineupDraftState | null =
          d.status === 'pending_review' ? 'in_review'
          : d.status === 'changes_requested' ? 'changes_requested'
          : d.status === 'approved' ? 'approved'
          : null;
        if (state) draftStateBySlot.set(d.lineup_slot_id, state);
      }
    }

    const slotsByAngle = new Map<string, LineupSlot[]>();
    for (const s of (slots || []) as LineupSlot[]) {
      s.draft_state = draftStateBySlot.get(s.id) ?? null;
      const arr = slotsByAngle.get(s.angle_id) || [];
      arr.push(s);
      slotsByAngle.set(s.angle_id, arr);
    }

    // [2026-07-02] Join the actor names for proposed_by / confirmed_by so
    // the read-only summary panel can render "Confirmed by <name>". One tiny
    // extra roundtrip; keeps the concern in the service so every consumer
    // gets the same shape.
    const actorIds = Array.from(new Set(
      [lineup.proposed_by, lineup.confirmed_by].filter(Boolean) as string[]
    ));
    const nameById = new Map<string, string>();
    if (actorIds.length > 0) {
      const { data: users } = await (this.supabase as any)
        .from('users')
        .select('id, name')
        .in('id', actorIds);
      for (const u of (users || []) as Array<{ id: string; name: string | null }>) {
        if (u.name) nameById.set(u.id, u.name);
      }
    }

    return {
      ...(lineup as CampaignLineup),
      proposed_by_name: lineup.proposed_by ? (nameById.get(lineup.proposed_by) ?? null) : null,
      confirmed_by_name: lineup.confirmed_by ? (nameById.get(lineup.confirmed_by) ?? null) : null,
      angles: (angles as LineupAngle[]).map(a => ({
        ...a,
        slots: slotsByAngle.get(a.id) || [],
      })),
    };
  }

  /** List all lineups for a campaign, newest-week first. */
  async listForCampaign(campaignId: string): Promise<CampaignLineup[]> {
    const { data, error } = await (this.supabase as any)
      .from('campaign_lineups')
      .select('*')
      .eq('campaign_id', campaignId)
      .order('week_number', { ascending: false });
    if (error) throw error;
    return (data || []) as CampaignLineup[];
  }

  /**
   * Get the lineup for a specific (campaign, week_number), creating
   * an empty draft if none exists yet. Idempotent — repeated calls
   * for the same week return the same row.
   */
  async getOrCreateForWeek(
    campaignId: string,
    weekNumber: number,
    weekOf: string,
    actorId: string | null,
  ): Promise<CampaignLineup> {
    const { data: existing } = await (this.supabase as any)
      .from('campaign_lineups')
      .select('*')
      .eq('campaign_id', campaignId)
      .eq('week_number', weekNumber)
      .maybeSingle();
    if (existing) return existing as CampaignLineup;

    // Setup deadline: no new lineups for a week past its cutoff (the Friday before, KST),
    // and none for weeks that have ended. The DB trigger enforces the same.
    const allowed = canStartLineup(weekOf, weekNumber);
    if (!allowed.ok) throw new Error(allowed.reason);

    const { data, error } = await (this.supabase as any)
      .from('campaign_lineups')
      .insert({
        campaign_id: campaignId,
        week_number: weekNumber,
        week_of: weekOf,
        status: 'draft',
      })
      .select('*')
      .single();
    if (error) throw error;

    await this.logActivity(data.id, 'draft_saved', actorId, 'Lineup created.');
    return data as CampaignLineup;
  }

  // ── Angles ───────────────────────────────────────────────────────

  async createAngle(
    lineupId: string,
    angleName: string,
    sortOrder: number,
    actorId: string | null,
  ): Promise<LineupAngle> {
    await this.assertEditable(lineupId);
    const { data, error } = await (this.supabase as any)
      .from('lineup_angles')
      .insert({ lineup_id: lineupId, angle_name: angleName, sort_order: sortOrder })
      .select('*')
      .single();
    if (error) throw error;
    await this.logActivity(lineupId, 'angle_added', actorId, angleName);
    return data as LineupAngle;
  }

  async renameAngle(angleId: string, newName: string, actorId: string | null): Promise<void> {
    const lineupId = await this.lineupIdForAngle(angleId);
    await this.assertEditable(lineupId);
    const { error } = await (this.supabase as any)
      .from('lineup_angles')
      .update({ angle_name: newName })
      .eq('id', angleId);
    if (error) throw error;
    await this.logActivity(lineupId, 'angle_renamed', actorId, newName);
  }

  async deleteAngle(angleId: string, actorId: string | null): Promise<void> {
    const lineupId = await this.lineupIdForAngle(angleId);
    await this.assertEditable(lineupId);
    // Fetch the name for the audit log before delete.
    const { data: angle } = await (this.supabase as any)
      .from('lineup_angles')
      .select('angle_name')
      .eq('id', angleId)
      .single();
    // The slots go with the angle (FK cascade) but used to leave no
    // kol_removed entry, so the Changes chips said "No swaps" after a whole
    // angle of creators was dropped [spec v19 §11, 2026-12-04]. Read the
    // creators first and log each removal.
    const { data: slotRows } = await (this.supabase as any)
      .from('lineup_slots')
      .select('kol_id, kol:master_kols(name)')
      .eq('angle_id', angleId);
    const { error } = await (this.supabase as any)
      .from('lineup_angles')
      .delete()
      .eq('id', angleId);
    if (error) throw error;
    await this.logActivity(lineupId, 'angle_removed', actorId, angle?.angle_name || null);
    for (const r of ((slotRows || []) as any[])) {
      await this.logActivity(lineupId, 'kol_removed', actorId, r.kol?.name || r.kol_id);
    }
  }

  /**
   * Delete an entire lineup record. Cascades to lineup_angles,
   * lineup_slots, and lineup_activity_log via FK ON DELETE CASCADE.
   *
   * Allowed from any status — including confirmed/completed — so admins
   * can clean up a lineup that was confirmed by mistake. The caller
   * (UI) is responsible for showing a sufficiently scary confirmation
   * dialog. Unlike `unlock`, this is destructive: the audit trail goes
   * away with the lineup.
   *
   * Note: side effects from a prior `confirm` (auto-added campaign_kols,
   * TG messages) are NOT undone — those are tracked on
   * `campaign_kols.added_via_lineup_id` so they linger as orphans. That's
   * intentional; the KOLs may still be running content even if the
   * lineup record itself was wrong.
   */
  async deleteLineup(lineupId: string, _actorId: string | null): Promise<void> {
    const { error } = await (this.supabase as any)
      .from('campaign_lineups')
      .delete()
      .eq('id', lineupId);
    if (error) throw error;
    // No activity log write — the log row is cascade-deleted with the
    // parent. Caller surfaces the action via toast instead.
  }

  // ── Slots (KOL assignments) ──────────────────────────────────────

  async addSlot(
    angleId: string,
    kolId: string,
    sortOrder: number,
    actorId: string | null,
  ): Promise<LineupSlot> {
    const lineupId = await this.lineupIdForAngle(angleId);
    await this.assertEditable(lineupId);

    // Don't assume a new slot is unposted. Moving a KOL between angles is
    // remove + add, so a hardcoded 'pending' here erased a post that had
    // already been logged [Bolt 2026-09-18]. Ask the content table instead.
    const lineup = await this.getLineup(lineupId);
    const status = await slotStatusFromExistingContent(this.supabase, {
      campaignId: lineup.campaign_id,
      kolId,
      weekOf: lineup.week_of,
    });

    const { data, error } = await (this.supabase as any)
      .from('lineup_slots')
      .insert({ angle_id: angleId, kol_id: kolId, sort_order: sortOrder, status })
      .select('*')
      .single();
    if (error) throw error;
    // Look up the KOL name for the audit log.
    const { data: kol } = await (this.supabase as any)
      .from('master_kols')
      .select('name')
      .eq('id', kolId)
      .single();
    await this.logActivity(lineupId, 'kol_added', actorId, kol?.name || kolId);
    return data as LineupSlot;
  }

  /**
   * [2026-11-03, Bolt] Manual status override for one slot, with a reason.
   *
   * Posted/missed are normally decided by content matching (markLineupSlotPosted)
   * and the weekly close (markCompletedIfWeekEnded). Neither can see a post that
   * happened before the week opened, or a post the team agreed to count anyway,
   * so ops had to ask for a DB edit. This is the attributable version: the slot
   * records who set it and why, and the lineup's activity log gets a line.
   *
   * The automatic paths still run afterwards: a real post for this KOL inside
   * the week flips missed→posted; the close job flips a pending slot to missed.
   * Both are what a human would do too, so the override does not fight them.
   */
  async setSlotStatus(
    slotId: string,
    status: LineupSlotStatus,
    reason: string,
    actorId: string | null,
  ): Promise<void> {
    const why = reason.trim();
    if (!why) throw new Error('A reason is required to set a slot status by hand.');
    const { data: slot, error: sErr } = await (this.supabase as any)
      .from('lineup_slots')
      .select('id, status, kol_id, angle:lineup_angles!inner(lineup_id), kol:master_kols(name)')
      .eq('id', slotId)
      .maybeSingle();
    if (sErr) throw sErr;
    if (!slot) throw new Error('Slot not found.');
    const { error } = await (this.supabase as any)
      .from('lineup_slots')
      .update({
        status,
        status_set_by: actorId,
        status_set_at: new Date().toISOString(),
        status_reason: why,
      })
      .eq('id', slotId);
    if (error) throw error;
    const lineupId = (slot as any).angle?.lineup_id as string | undefined;
    if (lineupId) {
      const kolName = (slot as any).kol?.name || (slot as any).kol_id;
      await this.logActivity(lineupId, 'slot_status_set', actorId,
        `${kolName}: ${(slot as any).status} → ${status} — ${why}`);
    }
  }

  async removeSlot(slotId: string, actorId: string | null): Promise<void> {
    const { data: slot } = await (this.supabase as any)
      .from('lineup_slots')
      .select('angle_id, kol_id')
      .eq('id', slotId)
      .single();
    if (!slot) return;
    const lineupId = await this.lineupIdForAngle(slot.angle_id);
    await this.assertEditable(lineupId);
    const { data: kol } = await (this.supabase as any)
      .from('master_kols')
      .select('name')
      .eq('id', slot.kol_id)
      .single();
    const { error } = await (this.supabase as any)
      .from('lineup_slots')
      .delete()
      .eq('id', slotId);
    if (error) throw error;
    await this.logActivity(lineupId, 'kol_removed', actorId, kol?.name || slot.kol_id);
  }

  /**
   * Bulk-reorder slots within an angle. Used by the drag-reorder UX.
   * Accepts ordered list of slotIds; updates sort_order to match.
   */
  async reorderSlots(angleId: string, orderedSlotIds: string[], actorId: string | null): Promise<void> {
    const lineupId = await this.lineupIdForAngle(angleId);
    await this.assertEditable(lineupId);
    // Sequential updates because Supabase doesn't have bulk-update-by-id-with-different-values.
    // The list is small (typically <20 slots per angle) so this is fine.
    for (let i = 0; i < orderedSlotIds.length; i++) {
      const { error } = await (this.supabase as any)
        .from('lineup_slots')
        .update({ sort_order: i })
        .eq('id', orderedSlotIds[i]);
      if (error) throw error;
    }
    await this.logActivity(lineupId, 'slot_reordered', actorId, null);
  }

  // ── State transitions ────────────────────────────────────────────

  /** Spec § 4.3: "Save Draft" — keep status at draft / proposed unchanged. */
  async saveDraft(lineupId: string, actorId: string | null): Promise<void> {
    const lineup = await this.getLineup(lineupId);
    if (lineup.status === 'confirmed' || lineup.status === 'completed') {
      throw new Error(`Cannot save draft on a ${lineup.status} lineup. Unlock first.`);
    }
    await this.logActivity(lineupId, 'draft_saved', actorId, null);
  }

  /**
   * Spec § 4.3: Propose. Marks Draft → Proposed. Sends DM to Jdot
   * (delegated to caller via the returned action).
   */
  async propose(lineupId: string, actorId: string | null): Promise<void> {
    const lineup = await this.getLineup(lineupId);
    if (lineup.status !== 'draft') {
      throw new Error(`Can only propose a draft lineup. Current status: ${lineup.status}.`);
    }
    const { error } = await (this.supabase as any)
      .from('campaign_lineups')
      .update({
        status: 'proposed',
        proposed_by: actorId,
        proposed_at: new Date().toISOString(),
      })
      .eq('id', lineupId);
    if (error) throw error;
    await this.logActivity(lineupId, 'proposed', actorId, null);
    // Notification delegated — see notifyLineupProposed() below for
    // the formatter the API route should call after this returns.
  }

  /**
   * Spec § 4.3: Confirm. Locks the lineup. Per § 6, also triggers
   * auto-add of new KOLs to campaign_kols (with status=Curated) and
   * the TG group chat post. Both are best-effort — the lineup
   * confirmation succeeds even if side effects fail; failures are
   * logged + caller-visible.
   */
  async confirm(lineupId: string, actorId: string | null): Promise<{
    lineup: CampaignLineup;
    autoAddedKols: string[];
    sideEffectErrors: string[];
  }> {
    const lineup = await this.getLineup(lineupId);
    if (lineup.status !== 'proposed' && lineup.status !== 'draft') {
      throw new Error(`Can only confirm a draft or proposed lineup. Current status: ${lineup.status}.`);
    }
    const { data: updated, error } = await (this.supabase as any)
      .from('campaign_lineups')
      .update({
        status: 'confirmed',
        confirmed_by: actorId,
        confirmed_at: new Date().toISOString(),
      })
      .eq('id', lineupId)
      .select('*')
      .single();
    if (error) throw error;
    await this.logActivity(lineupId, 'confirmed', actorId, null);

    // ─── § 6.1 — Auto-add any KOLs not yet in campaign_kols ──
    const sideEffectErrors: string[] = [];
    let autoAddedKols: string[] = [];
    try {
      autoAddedKols = await this.autoAddNewKolsToTracker(lineupId, lineup.campaign_id);
    } catch (err: any) {
      sideEffectErrors.push(`Auto-add KOLs: ${err?.message || err}`);
    }

    // Confirming a lineup means those KOLs are locked in for the
    // campaign → advance their tracker status to 'Onboarded'. Runs
    // after the auto-add above so freshly-added rows are covered too.
    // Promotes from earlier stages AND reactivates a previously
    // 'Concluded' KOL back to 'Onboarded' [2026-07-21, per Andy] — being
    // re-slotted means they're active again (and can /submit).
    // Already-Onboarded KOLs are untouched.
    try {
      await this.markConfirmedKolsOnboarded(lineupId, lineup.campaign_id);
    } catch (err: any) {
      sideEffectErrors.push(`Mark Onboarded: ${err?.message || err}`);
    }

    return {
      lineup: updated as CampaignLineup,
      autoAddedKols,
      sideEffectErrors,
    };
    // The TG group-chat post (§ 6.3) is fired by the API route
    // *after* this returns, using the formatLineupForGroupPost
    // helper below. Done in the route so the bot send infrastructure
    // is owned in one place.
  }

  /**
   * Spec § 4.3: Unlock. Confirmed → Draft. Logs the unlock with
   * timestamp so the audit log shows who reopened.
   */
  async unlock(lineupId: string, actorId: string | null, reason?: string): Promise<void> {
    const lineup = await this.getLineup(lineupId);
    if (lineup.status !== 'confirmed') {
      throw new Error(`Can only unlock a confirmed lineup. Current status: ${lineup.status}.`);
    }
    if (lineupWeekEnded(lineup.week_of)) {
      throw new Error(`Week ${lineup.week_number} has ended, so its lineup can't be reopened.`);
    }
    const { error } = await (this.supabase as any)
      .from('campaign_lineups')
      .update({ status: 'draft', confirmed_by: null, confirmed_at: null })
      .eq('id', lineupId);
    if (error) throw error;
    await this.logActivity(lineupId, 'unlocked', actorId, reason || null);
  }

  /**
   * Spec § 4.3: Duplicate. Copy this week's full structure (angles
   * + slots) into next week as a fresh Draft. If next week already
   * exists, overwrite-with-confirm is left to the caller (this method
   * throws if the next-week lineup exists already with content).
   */
  async duplicateToNextWeek(
    lineupId: string,
    actorId: string | null,
  ): Promise<CampaignLineup> {
    const source = await this.getLineupFull(lineupId);
    if (!source) throw new Error('Source lineup not found.');

    // Target: the next week still open for a new lineup. A week past its
    // setup deadline is skipped rather than filled after the fact — that
    // is how Umia got a lineup for a week that had already ended.
    let offset = 1;
    while (!canStartLineup(addWeeks(source.week_of, offset), source.week_number + offset).ok) offset++;
    const nextWeekNumber = source.week_number + offset;
    const nextWeekOf = addWeeks(source.week_of, offset);
    const skipped = offset > 1
      ? ` Skipped Week${offset > 2 ? 's' : ''} ${Array.from({ length: offset - 1 }, (_, i) => source.week_number + 1 + i).join(', ')}, past their setup deadline.`
      : '';

    // Refuse if that week already has content (don't silently
    // overwrite). The caller can delete the existing one first
    // if a fresh duplicate is wanted.
    const { data: existing } = await (this.supabase as any)
      .from('campaign_lineups')
      .select('id, status')
      .eq('campaign_id', source.campaign_id)
      .eq('week_number', nextWeekNumber)
      .maybeSingle();
    if (existing) {
      throw new Error(
        `Week ${nextWeekNumber} already has a lineup (${existing.status}). Delete or unlock it first.`,
      );
    }

    const { data: newLineup, error } = await (this.supabase as any)
      .from('campaign_lineups')
      .insert({
        campaign_id: source.campaign_id,
        week_number: nextWeekNumber,
        week_of: nextWeekOf,
        status: 'draft',
      })
      .select('*')
      .single();
    if (error) throw error;

    // Copy angles + slots in order.
    for (const angle of source.angles) {
      const { data: newAngle } = await (this.supabase as any)
        .from('lineup_angles')
        .insert({
          lineup_id: newLineup.id,
          angle_name: angle.angle_name,
          sort_order: angle.sort_order,
        })
        .select('id')
        .single();
      if (!newAngle) continue;
      for (const slot of angle.slots) {
        await (this.supabase as any)
          .from('lineup_slots')
          .insert({
            angle_id: newAngle.id,
            kol_id: slot.kol_id,
            sort_order: slot.sort_order,
            status: 'pending',
          });
      }
    }

    await this.logActivity(
      newLineup.id,
      'duplicated',
      actorId,
      `Duplicated from Week ${source.week_number}.${skipped}`,
    );
    return newLineup as CampaignLineup;
  }

  // ── Completed transition (cron-driven) ──────────────────────────

  /**
   * Spec § 4.1 — Completed status. Auto-transition any confirmed
   * lineup whose week has ended (week_of + 7 days <= today UTC).
   * Returns count of updated rows for cron telemetry.
   *
   * [2026-07-13] End-of-week close-out (per Andy): at rollover, any
   * lineup_slot still 'pending' flips to 'missed' — so a KOL who
   * flaked leaves a record instead of silently falling off the
   * dashboard. Returns per-lineup close-out data (posted/total +
   * missed KOL names + the campaign's ops chat) so the cron can post
   * one summary line per lineup to the ops terminal. Slots reach
   * 'posted' via lib/lineupSlotSync when content lands; everything
   * left over is a no-show.
   *
   * Note: this is the auto-transition per spec § 4.1 Completed
   * (blue) status. Manual "Mark as Completed" can be added later
   * if Jdot prefers explicit control — for now, time-based is the
   * lowest-friction default (open question #4 in the Jdot message).
   */
  async markCompletedIfWeekEnded(): Promise<{
    updated: number;
    ids: string[];
    closeOuts: LineupCloseOut[];
  }> {
    const today = new Date().toISOString().slice(0, 10);
    const { data: candidates, error: cErr } = await (this.supabase as any)
      .from('campaign_lineups')
      .select('id, week_of, week_number, campaign:campaigns(id, name, tg_ops_group_id, is_test)')
      .eq('status', 'confirmed');
    if (cErr) throw cErr;

    const ended = ((candidates || []) as Array<{
      id: string;
      week_of: string;
      week_number: number;
      campaign: { id: string; name: string; tg_ops_group_id: string | null; is_test: boolean | null } | null;
    }>).filter(c => {
      // week_of is the Monday; the week ends 6 days later (Sunday inclusive).
      const weekEnd = new Date(c.week_of + 'T00:00:00Z');
      weekEnd.setUTCDate(weekEnd.getUTCDate() + 6); // Sunday
      const todayMs = new Date(today + 'T00:00:00Z').getTime();
      return todayMs > weekEnd.getTime();
    });

    if (ended.length === 0) return { updated: 0, ids: [], closeOuts: [] };

    const ids = ended.map(c => c.id);
    const closeOuts: LineupCloseOut[] = [];

    for (const lineup of ended) {
      // Slots hang off angles, not the lineup directly.
      const { data: angles } = await (this.supabase as any)
        .from('lineup_angles')
        .select('id')
        .eq('lineup_id', lineup.id);
      const angleIds = ((angles as any[]) ?? []).map(a => a.id);

      let posted = 0;
      let total = 0;
      const missedNames: string[] = [];

      if (angleIds.length > 0) {
        // Pull every slot with the KOL name so we can (a) flip the
        // pending ones to missed and (b) name the no-shows in the post.
        const { data: slots } = await (this.supabase as any)
          .from('lineup_slots')
          .select('id, status, kol_id, kol:master_kols(name)')
          .in('angle_id', angleIds);
        const slotRows = ((slots as any[]) ?? []);
        total = slotRows.length;

        // [2026-09-09] Check contents before calling anyone a no-show.
        //
        // This used to trust lineup_slots.status alone, which is only correct
        // if the slot got flipped when the post was logged. Two orderings
        // break that and neither is unusual: content logged before the lineup
        // exists (the slot isn't there to flip), and content logged through a
        // path that looked the post up against the wrong week. Umia Wk 7
        // closed as 0/4 with EWL, Manbull, Degen Guy and Mincho named as
        // misses in the ops chat while nine posts for that exact week sat in
        // `contents`.
        //
        // Reading the source of truth at close time makes the outcome
        // independent of what happened in what order. A slot is only a miss
        // if the KOL genuinely has nothing inside the week.
        const weekEndDate = new Date(lineup.week_of + 'T00:00:00Z');
        weekEndDate.setUTCDate(weekEndDate.getUTCDate() + 6);
        const weekEndIso = weekEndDate.toISOString().slice(0, 10);

        const postedKolIds = new Set<string>();
        if (lineup.campaign?.id) {
          const { data: postedRows } = await (this.supabase as any)
            .from('contents')
            .select('campaign_kol:campaign_kols!inner(master_kol_id)')
            .eq('campaign_id', lineup.campaign.id)
            .gte('activation_date', lineup.week_of)
            .lte('activation_date', weekEndIso);
          for (const r of ((postedRows as any[]) ?? [])) {
            const id = r?.campaign_kol?.master_kol_id;
            if (id) postedKolIds.add(id);
          }
        }

        const reconcileIds = slotRows
          .filter(s => s.status !== 'posted' && s.kol_id && postedKolIds.has(s.kol_id))
          .map(s => s.id);
        const pendingIds = slotRows
          .filter(s => s.status === 'pending' && !(s.kol_id && postedKolIds.has(s.kol_id)))
          .map(s => s.id);
        for (const s of slotRows) {
          if (s.status === 'pending' && !(s.kol_id && postedKolIds.has(s.kol_id))) {
            missedNames.push(s.kol?.name || 'Unknown');
          }
        }

        if (reconcileIds.length > 0) {
          await (this.supabase as any)
            .from('lineup_slots')
            .update({ status: 'posted' })
            .in('id', reconcileIds);
        }
        if (pendingIds.length > 0) {
          await (this.supabase as any)
            .from('lineup_slots')
            .update({ status: 'missed' })
            .in('id', pendingIds);
        }

        // Counted after reconciling so the number the ops chat reports is the
        // number the board will show.
        posted = slotRows.filter(
          s => s.status === 'posted' || (s.kol_id && postedKolIds.has(s.kol_id)),
        ).length;
      }

      closeOuts.push({
        lineupId: lineup.id,
        campaignId: lineup.campaign?.id ?? null,
        campaignName: lineup.campaign?.name ?? 'Campaign',
        weekNumber: lineup.week_number,
        posted,
        total,
        missedNames,
        opsChatId: lineup.campaign?.tg_ops_group_id ?? null,
        isTest: lineup.campaign?.is_test === true,
      });
    }

    const { error: uErr } = await (this.supabase as any)
      .from('campaign_lineups')
      .update({ status: 'completed' })
      .in('id', ids);
    if (uErr) throw uErr;

    // Best-effort activity log writes — one per lineup.
    for (const co of closeOuts) {
      try {
        const missedNote = co.missedNames.length > 0
          ? ` ${co.missedNames.length} slot(s) flipped to missed: ${co.missedNames.join(', ')}.`
          : '';
        await (this.supabase as any)
          .from('lineup_activity_log')
          .insert({
            lineup_id: co.lineupId,
            action: 'completed',
            actor: null,
            details: `Auto-transitioned to Completed (week ended). ${co.posted}/${co.total} posted.${missedNote}`,
          });
      } catch { /* swallow */ }
    }

    return { updated: ids.length, ids, closeOuts };
  }

  // ── Activity log ─────────────────────────────────────────────────

  /**
   * Save the week's internal notes.
   *
   * Not logged to lineup_activity_log: the log records roster decisions, and
   * an entry per keystroke-batch of prose would bury the add/remove events the
   * Changes summary is built from.
   */
  async updateNotes(lineupId: string, notes: string): Promise<void> {
    const { error } = await (this.supabase as any)
      .from('campaign_lineups')
      .update({ notes: notes.trim() || null, updated_at: new Date().toISOString() })
      .eq('id', lineupId);
    if (error) throw error;
  }

  /**
   * Who came out of this week's lineup and who went in.
   *
   * Derived from the activity log rather than stored, because the swap is not
   * a thing anyone records — it is a removal and an addition that happen to be
   * related. Reconstructing it is what makes it visible: 12 KOLs were removed
   * from one Fogo week and nothing on the page said so.
   *
   * Two rules keep this to actual swaps:
   *
   * Netting — a KOL added, removed, then re-added is not a swap, so a name is
   * placed by its LAST event, and can never appear on both sides.
   *
   * Replacements only — every current member has a kol_added event, so "added"
   * on its own would list the entire roster and mean nothing. An addition
   * counts as a swap-in only if it happened after the first removal. A week
   * with no removals has no swaps, which is the correct answer.
   */
  /**
   * What changed between PROPOSED and now — the review diff, not the build log.
   *
   * [2026-08-31, Jdot] "this is supposed to be proposed -> confirmed changes /
   * all i see are changes that happened before it was proposed."
   *
   * He was right. The first version anchored on the first removal in the log,
   * on the theory that everything before it was the initial build. That falls
   * apart the moment anyone churns while drafting: on Venice Wk 17 he added
   * Degen Guy and Gorochi, removed them, re-added — all before proposing — and
   * that early removal then promoted every later build addition into the
   * "swapped in" list. Potato and Loopy showed as changes when they were part
   * of the original proposal.
   *
   * The lineup already records exactly the right anchor: proposed_at. Only
   * events after it are changes to a thing anyone has seen. Before that it is
   * just someone building a draft, and nobody needs a diff of that.
   *
   * A KOL removed and re-added after the proposal nets out and is listed on
   * neither side, and so does a KOL moved between angles (see the net count
   * below).
   */
  async getRosterChanges(lineupId: string): Promise<{
    out: Array<{ name: string; ts: string; actor: string | null }>;
    in_: Array<{ name: string; ts: string; actor: string | null }>;
  }> {
    // [2026-09-01, Quazo] Anchored on the FIRST proposal, from the activity
    // log, not on campaign_lineups.proposed_at.
    //
    // propose() overwrites proposed_at with now(). So unlock → swap →
    // re-propose moved the anchor PAST the swaps: the new change did not show,
    // and every change from the first cycle disappeared with it. Exactly what
    // Quazo hit — "it also wiped the log of the previous change".
    //
    // The activity log is append-only and keeps a row per proposal, so its
    // earliest one is stable across any number of unlock cycles. "Changes"
    // means changes since the thing was first put in front of anyone, which
    // does not reset because someone reopened it.
    const { data: firstProposal } = await (this.supabase as any)
      .from('lineup_activity_log')
      .select('ts')
      .eq('lineup_id', lineupId)
      .eq('action', 'proposed')
      .order('ts', { ascending: true })
      .limit(1)
      .maybeSingle();

    let proposedAt: string | null = (firstProposal as any)?.ts ?? null;

    // Fallback for lineups proposed before the log carried the event.
    if (!proposedAt) {
      const { data: lineupRow } = await (this.supabase as any)
        .from('campaign_lineups')
        .select('proposed_at')
        .eq('id', lineupId)
        .maybeSingle();
      proposedAt = (lineupRow as any)?.proposed_at ?? null;
    }

    // Still a draft, never proposed: there is nothing to diff against, so
    // there are no changes yet. Empty is the honest answer, not the whole
    // build history.
    if (!proposedAt) return { out: [], in_: [] };

    const { data, error } = await (this.supabase as any)
      .from('lineup_activity_log')
      .select('action, details, ts, actor_user:users!lineup_activity_log_actor_fkey(name)')
      .eq('lineup_id', lineupId)
      .in('action', ['kol_added', 'kol_removed'])
      .gt('ts', proposedAt)
      .order('ts', { ascending: true });
    if (error) throw error;

    // [2026-12-04, spec v19 §11] Net effect per name, checked against the
    // roster as it stands — not "last event wins". Moving a creator between
    // angles is add (new angle) then remove (old angle): the last event said
    // "removed" although they never left the lineup. Counting adds against
    // removes nets a move to zero, and the current roster settles the rest:
    // in = net added AND on the lineup now; out = net removed AND not on it.
    const net = new Map<string, { n: number; ts: string; actor: string | null }>();
    for (const r of ((data || []) as any[])) {
      const name = (r.details || '').trim();
      if (!name) continue;
      const cur = net.get(name) || { n: 0, ts: r.ts, actor: null };
      cur.n += r.action === 'kol_added' ? 1 : -1;
      cur.ts = r.ts;
      cur.actor = r.actor_user?.name ?? null;
      net.set(name, cur);
    }

    const full = await this.getLineupFull(lineupId);
    const currentIds = (full?.angles ?? []).flatMap(a => a.slots.map(sl => sl.kol_id));
    const { data: currentKols } = currentIds.length
      ? await (this.supabase as any).from('master_kols').select('id, name').in('id', currentIds)
      : { data: [] };
    const onLineup = new Set<string>();
    for (const k of ((currentKols || []) as Array<{ id: string; name: string }>)) {
      onLineup.add(k.id);
      if (k.name) onLineup.add(k.name.trim());
    }

    const out: Array<{ name: string; ts: string; actor: string | null }> = [];
    const in_: Array<{ name: string; ts: string; actor: string | null }> = [];
    for (const [name, e] of net) {
      if (e.n > 0 && onLineup.has(name)) in_.push({ name, ts: e.ts, actor: e.actor });
      else if (e.n < 0 && !onLineup.has(name)) out.push({ name, ts: e.ts, actor: e.actor });
    }
    const byTs = (a: { ts: string }, b: { ts: string }) => (a.ts < b.ts ? 1 : -1);
    return { out: out.sort(byTs), in_: in_.sort(byTs) };
  }

  async getActivityLog(lineupId: string): Promise<LineupActivityLogRow[]> {
    // Join the actor's display name so the popover can show who did
    // what (instead of a UUID). RLS on users is permissive enough for
    // signed-in teammates to read each other's name.
    const { data, error } = await (this.supabase as any)
      .from('lineup_activity_log')
      .select('*, actor_user:users!lineup_activity_log_actor_fkey(name)')
      .eq('lineup_id', lineupId)
      .order('ts', { ascending: false });
    if (error) throw error;
    return (data || []).map((r: any) => ({
      id: r.id,
      lineup_id: r.lineup_id,
      action: r.action,
      actor: r.actor,
      actor_name: r.actor_user?.name ?? null,
      details: r.details,
      ts: r.ts,
    })) as LineupActivityLogRow[];
  }

  // ── TG group chat formatter (§ 7.2) ──────────────────────────────

  /**
   * Format the confirmed lineup as a Telegram group-chat post.
   * The API route that calls confirm() should call this and dispatch
   * the result via the bot's existing send-message infrastructure.
   *
   * Emits HTML (parse_mode 'HTML'); names link to the creator's profile.
   * Awaiting Jdot's clarification (open question #6) on whether
   * Telegram MessageEntity mentions are preferred.
   */
  async formatLineupForGroupPost(
    lineupId: string,
    campaignName: string,
    confirmedByName: string,
    // [2026-07-06] Optional custom header line (Markdown; vars
    // {campaign} {week} {by}) — resolved from app_settings by the
    // notify route. Omitted → the original hardcoded header.
    headerTemplate?: string,
  ): Promise<string> {
    const full = await this.getLineupFull(lineupId);
    if (!full) throw new Error('Lineup not found for group post.');

    // [2026-12-04, spec v19 §11] HTML, not Markdown: a creator or campaign
    // name containing _ or * broke Telegram's Markdown parse and the whole
    // post was rejected silently. Names are escaped; a custom header template
    // (written in Markdown) keeps its *bold* by converting it after escaping.
    const lines: string[] = [];
    lines.push(headerTemplate
      ? renderTemplate(headerTemplate, {
          campaign: escapeHtml(campaignName),
          week: String(full.week_number),
          by: escapeHtml(confirmedByName),
        }).replace(/\*([^*\n]+)\*/g, '<b>$1</b>')
      : `<b>${escapeHtml(campaignName)}</b> Week ${full.week_number} Lineup Confirmed`);
    lines.push('');
    const roster = await this.formatLineupRoster(lineupId, 'HTML');
    if (roster) {
      lines.push(roster);
      lines.push('');
    }
    // KST, not the server's UTC: the post was printing nine hours off HHP [spec v19 §11].
    lines.push(`Confirmed by ${escapeHtml(confirmedByName)} | ${formatDateTimeKst(full.confirmed_at || new Date())}`);
    return lines.join('\n');
  }

  /**
   * The angle → KOL block, on its own so more than one message can
   * carry it. Confirmed posts have shown this since § 7.2; [2026-08-06
   * per Andy] the proposed broadcast now shows it too, so approvers can
   * see who's in the lineup without opening HHP.
   *
   * Both parse modes are supported because the two senders differ:
   * confirmed posts Markdown, the proposed broadcast posts HTML. Names
   * are only escaped in the HTML branch — Telegram's Markdown mode has
   * no escape that survives inside a link label, and the confirmed post
   * has always emitted names raw. Returns null when the lineup has no
   * slots, so callers can drop the section rather than print a heading
   * over nothing.
   */
  async formatLineupRoster(
    lineupId: string,
    format: 'HTML' | 'Markdown',
  ): Promise<string | null> {
    const full = await this.getLineupFull(lineupId);
    if (!full) return null;

    // Pull KOL names + handles.
    const allKolIds = full.angles.flatMap(a => a.slots.map(s => s.kol_id));
    if (allKolIds.length === 0) return null;
    const { data: kols } = await (this.supabase as any)
      .from('master_kols')
      .select('id, name, link')
      .in('id', allKolIds);
    const kolById = new Map<string, { name: string; link: string | null }>();
    for (const k of (kols || []) as Array<{ id: string; name: string; link: string | null }>) {
      kolById.set(k.id, { name: k.name, link: k.link });
    }

    const html = format === 'HTML';
    const blocks: string[] = [];
    for (const angle of full.angles) {
      if (angle.slots.length === 0) continue;
      const lines: string[] = [];
      const count = `(${angle.slots.length} KOL${angle.slots.length === 1 ? '' : 's'})`;
      lines.push(html
        ? `<b>${escapeHtml(angle.angle_name)}</b> ${count}`
        : `*${angle.angle_name}* ${count}`);
      for (const slot of angle.slots) {
        const kol = kolById.get(slot.kol_id);
        if (!kol) continue;
        // Linked name if we have a profile URL, plain text otherwise.
        const display = html
          ? (kol.link ? `<a href="${escapeHtml(kol.link)}">${escapeHtml(kol.name)}</a>` : escapeHtml(kol.name))
          : (kol.link ? `[${kol.name}](${kol.link})` : kol.name);
        lines.push(`  • ${display}`);
      }
      // An angle whose every slot pointed at a since-deleted KOL would
      // otherwise print a heading with nothing under it.
      if (lines.length > 1) blocks.push(lines.join('\n'));
    }
    return blocks.length > 0 ? blocks.join('\n\n') : null;
  }

  // ── Weekly Content Recap (§ Andy 2026-07-13) ─────────────────────

  /**
   * Format the just-ended week's lineup as a client-facing "Weekly
   * Content Recap" (per Andy): angles in order, each with only the KOLs
   * who actually posted, each name hyperlinked to their content. KOLs
   * with no posted content that week are dropped ("remove unposted
   * kols"). Returns null when nothing posted ("no content = no post").
   *
   * Posted = a `contents` row for that campaign+KOL with status 'posted'
   * and activation_date inside the lineup week (week_of .. week_of+6).
   * The slot's own 'posted' status isn't trusted here — the content row
   * is the source of truth, and it's what carries the link + preview.
   *
   * HTML output; web preview left ON by the sender so the first content
   * link renders its image.
   */
  async formatWeeklyContentRecap(
    campaignId: string,
    campaignName: string,
    weekOf: string,
    headerTemplate?: string,
  ): Promise<string | null> {
    // Find the week's lineup (confirmed or completed — the close-out
    // cron flips confirmed→completed Monday 06:00, before this runs).
    const { data: lineups } = await (this.supabase as any)
      .from('campaign_lineups')
      .select('id, week_number, week_of, status')
      .eq('campaign_id', campaignId)
      .eq('week_of', weekOf)
      .in('status', ['confirmed', 'completed'])
      .order('week_number', { ascending: false })
      .limit(1);
    const lineup = (lineups as any[])?.[0];
    if (!lineup) return null;

    const full = await this.getLineupFull(lineup.id);
    if (!full || full.angles.length === 0) return null;

    // Week window end (Sunday).
    const weekEnd = new Date(weekOf + 'T00:00:00Z');
    weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);
    const weekEndStr = weekEnd.toISOString().slice(0, 10);

    // Posted content for the campaign in this week, keyed by master_kol_id
    // (latest wins). contents → campaign_kols(master_kol_id).
    const { data: contentRows } = await (this.supabase as any)
      .from('contents')
      .select('content_link, activation_date, campaign_kols:campaign_kols_id(master_kol_id)')
      .eq('campaign_id', campaignId)
      .eq('status', 'posted')
      .gte('activation_date', weekOf)
      .lte('activation_date', weekEndStr)
      .order('activation_date', { ascending: true });
    const linkByKol = new Map<string, string>();
    for (const r of ((contentRows as any[]) ?? [])) {
      const kolId = r.campaign_kols?.master_kol_id;
      const link = (r.content_link || '').trim();
      if (kolId && link) linkByKol.set(kolId, link); // ascending order → last (latest) wins
    }
    if (linkByKol.size === 0) return null; // no content = no post

    // KOL display names for the slots.
    const allKolIds = full.angles.flatMap(a => a.slots.map(s => s.kol_id));
    const { data: kols } = await (this.supabase as any)
      .from('master_kols')
      .select('id, name')
      .in('id', allKolIds.length > 0 ? allKolIds : ['00000000-0000-0000-0000-000000000000']);
    const nameByKol = new Map<string, string>();
    for (const k of ((kols as any[]) ?? [])) nameByKol.set(k.id, k.name);

    const header = headerTemplate
      ? renderTemplate(headerTemplate, { campaign: escapeHtml(campaignName), week: String(lineup.week_number) })
      : `<b>${escapeHtml(campaignName)} Weekly Content Recap</b>`;

    const blocks: string[] = [];
    for (const angle of full.angles) {
      // Only KOLs in this angle who actually posted (have a content link).
      const posted = angle.slots.filter(s => linkByKol.has(s.kol_id));
      if (posted.length === 0) continue; // drop empty angles
      const lines = [`<b>${escapeHtml(angle.angle_name)}</b> (${posted.length} KOL${posted.length === 1 ? '' : 's'})`];
      for (const slot of posted) {
        const name = nameByKol.get(slot.kol_id) || 'KOL';
        const link = linkByKol.get(slot.kol_id)!;
        lines.push(`  • <a href="${escapeHtml(link)}">${escapeHtml(name)}</a>`);
      }
      blocks.push(lines.join('\n'));
    }
    if (blocks.length === 0) return null;

    return [header, '', blocks.join('\n\n')].join('\n');
  }

  // ── Internal helpers ─────────────────────────────────────────────

  private async getLineup(lineupId: string): Promise<CampaignLineup> {
    const { data, error } = await (this.supabase as any)
      .from('campaign_lineups')
      .select('*')
      .eq('id', lineupId)
      .single();
    if (error) throw error;
    return data as CampaignLineup;
  }

  private async lineupIdForAngle(angleId: string): Promise<string> {
    const { data, error } = await (this.supabase as any)
      .from('lineup_angles')
      .select('lineup_id')
      .eq('id', angleId)
      .single();
    if (error) throw error;
    return data.lineup_id as string;
  }

  /** Throws if the lineup is in a non-editable state. */
  private async assertEditable(lineupId: string): Promise<void> {
    const lineup = await this.getLineup(lineupId);
    if (lineup.status === 'confirmed' || lineup.status === 'completed') {
      throw new Error(`Cannot edit a ${lineup.status} lineup. Unlock first.`);
    }
    if (lineupWeekEnded(lineup.week_of)) {
      throw new Error(`Week ${lineup.week_number} has ended, so its lineup can't change.`);
    }
  }

  private async logActivity(
    lineupId: string,
    action: LineupActivityAction,
    actor: string | null,
    details: string | null,
  ): Promise<void> {
    // Best-effort — log failure shouldn't fail the parent op.
    try {
      await (this.supabase as any)
        .from('lineup_activity_log')
        .insert({ lineup_id: lineupId, action, actor, details });
    } catch (err) {
      console.warn('LineupManager: activity log write failed', err);
    }
  }

  /**
   * § 6.1 — for every kol_id in the lineup that doesn't have a
   * campaign_kols row, create one with hh_status='Curated'. Returns
   * the names of newly-added KOLs for the confirm response toast.
   */
  private async autoAddNewKolsToTracker(
    lineupId: string,
    campaignId: string,
  ): Promise<string[]> {
    // All kol_ids in the lineup.
    const { data: slotRows } = await (this.supabase as any)
      .from('lineup_slots')
      .select('kol_id, angle_id')
      .in(
        'angle_id',
        (
          await (this.supabase as any)
            .from('lineup_angles')
            .select('id')
            .eq('lineup_id', lineupId)
        ).data?.map((a: { id: string }) => a.id) || [],
      );
    const lineupKolIds = Array.from(
      new Set(((slotRows || []) as Array<{ kol_id: string }>).map(r => r.kol_id)),
    );
    if (lineupKolIds.length === 0) return [];

    // KOLs already in the tracker.
    const { data: existing } = await (this.supabase as any)
      .from('campaign_kols')
      .select('master_kol_id')
      .eq('campaign_id', campaignId)
      .in('master_kol_id', lineupKolIds);
    const existingIds = new Set(
      ((existing || []) as Array<{ master_kol_id: string }>).map(r => r.master_kol_id),
    );

    const toAdd = lineupKolIds.filter(id => !existingIds.has(id));
    if (toAdd.length === 0) return [];

    // Pull names for the response.
    const { data: nameRows } = await (this.supabase as any)
      .from('master_kols')
      .select('id, name')
      .in('id', toAdd);
    const nameById = new Map<string, string>();
    for (const r of (nameRows || []) as Array<{ id: string; name: string }>) {
      nameById.set(r.id, r.name);
    }

    // Bulk insert.
    const { error } = await (this.supabase as any)
      .from('campaign_kols')
      .insert(toAdd.map(id => ({
        campaign_id: campaignId,
        master_kol_id: id,
        hh_status: 'Curated',
      })));
    if (error) throw error;

    return toAdd.map(id => nameById.get(id) || id);
  }

  /**
   * On confirm — advance every KOL slotted in the lineup to
   * hh_status='Onboarded' on their campaign_kols row. Promotes KOLs
   * earlier in the pipeline (Curated / Contacted / Interested / unset)
   * AND reactivates any that were marked Concluded — re-slotting a
   * concluded KOL into a confirmed lineup means they're active on the
   * campaign again, so they should be Onboarded (and thus able to
   * /submit). [2026-07-21, per Andy] Already-Onboarded KOLs are a no-op.
   */
  private async markConfirmedKolsOnboarded(
    lineupId: string,
    campaignId: string,
  ): Promise<void> {
    const { data: angleRows } = await (this.supabase as any)
      .from('lineup_angles')
      .select('id')
      .eq('lineup_id', lineupId);
    const angleIds = ((angleRows || []) as Array<{ id: string }>).map(a => a.id);
    if (angleIds.length === 0) return;

    const { data: slotRows } = await (this.supabase as any)
      .from('lineup_slots')
      .select('kol_id')
      .in('angle_id', angleIds);
    const kolIds = Array.from(
      new Set(((slotRows || []) as Array<{ kol_id: string }>).map(r => r.kol_id)),
    );
    if (kolIds.length === 0) return;

    const { error } = await (this.supabase as any)
      .from('campaign_kols')
      .update({ hh_status: 'Onboarded' })
      .eq('campaign_id', campaignId)
      .in('master_kol_id', kolIds)
      .or('hh_status.in.(Curated,Contacted,Interested,Concluded),hh_status.is.null');
    if (error) throw error;
  }
}

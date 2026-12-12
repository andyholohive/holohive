'use client';

/**
 * Lineups tab on the campaign admin page.
 *
 * HHP Lineup Manager Spec (Jdot, 2026-06-01). Per-week KOL selection
 * with angle groupings + state machine (Draft → Proposed → Confirmed
 * → Completed). Self-contained component so the campaign admin page
 * doesn't grow.
 *
 * [2026-07-25] KOL Brief Delivery lifecycle extension: on confirmed
 * weeks the status badge + week selector show the derived brief stage
 * (Brief Preview → Approved · Links Minted → Delivered) computed from
 * kol_brief_tokens via deriveLineupLifecycleStage. Display-only — the
 * stored status, Propose/Confirm gate, ops-group post, and activity
 * log are unchanged.
 *
 * Feature inventory after Day 5 polish:
 *   • Week selector with status badges + current-week preselect
 *   • Roster panel (left): full campaign roster + performance data,
 *     search
 *   • Lineup panel (right): drag-and-drop assignment via @dnd-kit,
 *     drag-reorder within angles
 *   • Actions bar (status-gated): Save Draft / Propose / Confirm /
 *     Unlock / Duplicate
 *   • Audit log popover from the actions bar
 *   • Read-only summary panel for confirmed/completed lineups
 *   • TG notifications fire on every state transition via
 *     /api/lineups/[lineupId]/notify
 *
 * Notes:
 *   • DnD-kit is configured for click-or-drag — single-click on the
 *     KOL "+ A" button still works for keyboard users; drag for
 *     pointer fluency. Keeps accessibility from regressing vs the
 *     previous button-only iteration.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useGuestPermissions } from '@/hooks/useGuestPermissions';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { RequiredAsterisk } from '@/components/ui/required-asterisk';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge, type BadgeTone } from '@/components/ui/status-badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import {
  Plus, X, ChevronDown, Send, CheckCircle2, Unlock, Copy,
  Save, Users, Activity, Trash2, Edit2, History, GripVertical,
  AlertTriangle, ListChecks, UserPlus,
} from 'lucide-react';
import {
  DndContext, DragOverlay, type DragEndEvent, type DragStartEvent,
  PointerSensor, KeyboardSensor, useSensor, useSensors,
  useDraggable, useDroppable,
} from '@dnd-kit/core';
import {
  SortableContext, useSortable, verticalListSortingStrategy,
  sortableKeyboardCoordinates, arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { usePortalContainer } from '@/components/ui/portal-container';
import { supabase } from '@/lib/supabase';
import { ChatThreadPicker } from '@/components/telegram/ChatThreadPicker';
import { AddKOLsDialog } from '@/components/campaign/AddKOLsDialog';
import BriefDeliveryPanel from '@/components/campaign/BriefDeliveryPanel';
import WeeklyBriefCard from '@/components/campaign/WeeklyBriefCard';
import { formatDateTime } from '@/lib/dateFormat';
import {
  LineupManagerService,
  deriveLineupLifecycleStage,
  type LineupStatus,
  type LineupLifecycleStage,
  type LineupBriefStats,
  type LineupFull,
  type CampaignLineup,
  type LineupActivityLogRow,
  type LineupActivityAction,
  mondayOfCampaignWeek,
  currentWeekNumber,
} from '@/lib/lineupManagerService';
import { addWeeks, canStartLineup, deadlineLabel, lineupSetupDeadline, lineupWeekEnded } from '@/lib/lineupDeadline';
import { KolBriefService } from '@/lib/kolBriefService';
import { getCampaignWeekState } from '@/lib/campaignWeekHelpers';

// ─── Types specific to this UI ─────────────────────────────────────

type RosterKol = {
  id: string;           // master_kol id (used as drag id)
  campaign_kol_id: string;
  name: string;
  link: string | null;
  followers: number | null;
  platform: string[] | null;
  // region intentionally kept on the row for filtering but no longer
  // rendered per Jdot 2026-06-11 — keeps the meta line scannable.
  region: string | null;
  hh_status: string | null;
  // Performance aggregates this campaign. Engagement rate is shown
  // instead of total engagements per Jdot 2026-06-11 — relative
  // signal reads better than absolute volume when comparing KOLs
  // mid-campaign.
  content_count: number;
  total_views: number;
  total_engagements: number;
  // Activation recency — last week_number this KOL was in a confirmed
  // lineup, or null if never.
  last_active_week: number | null;
};

/**
 * Which week the selector opens on. [2026-07-25 per Andy]
 *
 * Prefers the MOST RECENT lineup — the week ops actually worked on last —
 * over the calendar week. These diverge constantly: lineups are built a week
 * ahead, so on a Monday the calendar said Week 6 while the newest lineup was
 * Week 7, and the tab opened on an empty week. `listForCampaign` already
 * orders by week_number desc, so the max is the head of the list.
 *
 * Falls back to the current campaign week when a campaign has no lineups yet
 * (nothing to be "most recent"), and to Week 1 when even the start date
 * hasn't resolved. Never returns above `totalWeeks`.
 */
function defaultWeekFor(
  lineups: ReadonlyArray<{ week_number: number }>,
  campaignStartDate: string,
  totalWeeks: number,
): number {
  const latest = lineups.length
    ? Math.max(...lineups.map(l => l.week_number))
    : null;
  const target = latest ?? currentWeekNumber(campaignStartDate) ?? 1;
  return Math.max(1, Math.min(target, Math.max(1, totalWeeks)));
}

// Extended lifecycle (KOL Brief Delivery spec): the three brief-delivery
// stages are display sub-states of `confirmed`, derived from the token
// store via deriveLineupLifecycleStage — the stored lineup_status enum and
// every status-gated action below still run on the four base statuses.
const STATUS_TONE: Record<LineupLifecycleStage, BadgeTone> = {
  draft:         'neutral',
  proposed:      'warning',
  confirmed:     'success',
  brief_preview: 'info',
  approved:      'brand',
  delivered:     'success',
  completed:     'info',
};

const STATUS_LABEL: Record<LineupLifecycleStage, string> = {
  draft:         'Draft',
  proposed:      'Proposed',
  confirmed:     'Confirmed',
  brief_preview: 'Brief Preview',
  approved:      'Approved · Links Minted',
  delivered:     'Delivered',
  completed:     'Completed',
};

const ACTION_LABEL: Record<LineupActivityAction, string> = {
  draft_saved:    'Draft saved',
  proposed:       'Proposed',
  confirmed:      'Confirmed',
  completed:      'Marked completed',
  unlocked:       'Unlocked',
  duplicated:     'Duplicated',
  kol_added:      'KOL added',
  kol_removed:    'KOL removed',
  angle_added:    'Angle added',
  angle_removed:  'Angle removed',
  angle_renamed:  'Angle renamed',
  slot_reordered: 'Slots reordered',
  slot_status_set: 'Status set by hand',
};

function shortNum(n: number | null | undefined): string {
  if (n == null || n === 0) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
}

// ─── Component ──────────────────────────────────────────────────────

export default function LineupsTab({
  campaignId,
  campaignStartDate,
  campaignCoveredThrough,
  currentUserId,
  currentUserName,
  campaignName,
  embedded = false,
}: {
  campaignId: string;
  campaignStartDate: string;
  /** Engagement term end from `campaign_week_window` — the ONLY source of M. */
  campaignCoveredThrough?: string | null;
  currentUserId: string | null;
  currentUserName: string;
  campaignName: string;
  /**
   * Rendered inside a dialog (the All Lineups rollup on /campaigns) rather
   * than as the campaign page's tab. Two things change:
   *
   * 1. `AddKOLsDialog` runs standalone (gets `campaignId`, loads its own
   *    available-KOL list) because there is no CampaignDetailProvider here.
   *    It used to be hidden for that reason; Quazo needed to add KOLs from
   *    the rollup [2026-12-07]. The payment-terms prompt stays page-only.
   * 2. The split panes drop their `100vh`-relative max height, which is
   *    measured against the window and so overflows a dialog that is itself
   *    only 85vh tall.
   */
  embedded?: boolean;
}) {
  const { toast } = useToast();
  const service = useMemo(() => new LineupManagerService(supabase as any), []);
  const briefService = useMemo(() => new KolBriefService(supabase as any), []);

  // ─── State ────────────────────────────────────────────────────────
  const [allLineups, setAllLineups] = useState<CampaignLineup[]>([]);
  // Brief-token mint/sent counts per lineup id — drives the extended
  // lifecycle stages (Brief preview / Approved / Delivered) on confirmed
  // weeks. Missing entry = no links minted yet.
  const [briefStats, setBriefStats] = useState<Map<string, LineupBriefStats>>(new Map());
  const [selectedWeek, setSelectedWeek] = useState<number>(1);
  const [lineup, setLineup] = useState<LineupFull | null>(null);
  // Mirrors selectedWeek for async guards. Every getLineupFull below is a
  // slow call that can resolve after the user (or the auto-select effect)
  // has moved to a different week; without this, a late reply overwrites
  // the right lineup with a stale one. See the header comment on the
  // week-switch effect.
  const selectedWeekRef = useRef(selectedWeek);
  selectedWeekRef.current = selectedWeek;
  const [roster, setRoster] = useState<RosterKol[]>([]);
  const [loading, setLoading] = useState(true);
  const [rosterSearch, setRosterSearch] = useState('');
  // Roster sort key. Default = name A→Z to match the prior behavior.
  // 'views' (campaign views, desc) lets CMs prioritize high-performing
  // KOLs when picking the next angle.
  const [rosterSort, setRosterSort] = useState<'name' | 'views' | 'engagement' | 'followers'>('name');
  const [busy, setBusy] = useState(false);
  // DnD overlay item — the KOL being dragged, for the ghost preview.
  const [draggingKolId, setDraggingKolId] = useState<string | null>(null);
  // Add-KOLs dialog (reuses AddKOLsDialog from the KOL Dashboard tab —
  // both flows insert into campaign_kols, so we share the form rather
  // than build a slimmer per-tab variant).
  const [addKolsOpen, setAddKolsOpen] = useState(false);

  // ─── Custom dialog state (replaces native window.prompt/confirm) ──
  // Rename angle dialog
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null);
  const [renameValue, setRenameValue] = useState('');
  // Delete angle confirm
  const [deleteAngleTarget, setDeleteAngleTarget] = useState<{ id: string; name: string; slotCount: number } | null>(null);
  // Unlock confirmed lineup
  const [unlockOpen, setUnlockOpen] = useState(false);
  // Delete whole lineup confirm
  const [deleteLineupOpen, setDeleteLineupOpen] = useState(false);
  // Pick-ops-chat dialog state — opens when confirm fires but the
  // campaign has no tg_ops_group_id set. Lets the user attach a chat
  // inline and retry the confirm dispatch without leaving the tab.
  const [pickOpsChatOpen, setPickOpsChatOpen] = useState(false);
  const [pickOpsChatId, setPickOpsChatId] = useState<string>('');
  const [pickOpsChatThreadId, setPickOpsChatThreadId] = useState<string>('');
  const [pickOpsChatSaving, setPickOpsChatSaving] = useState(false);
  const [pickOpsLineupId, setPickOpsLineupId] = useState<string | null>(null);

  // ─── Derived ──────────────────────────────────────────────────────

  // [2026-07-25] Week count spans the client's ENGAGEMENT (stint term_end via
  // `campaign_week_window`), never the campaign's own end_date — matches the
  // campaign hero's "Week N of M". campaigns.end_date is hand-typed and goes
  // stale in both directions (Altura ran 9 weeks past its real engagement end;
  // Venice showed 9 weeks to Jul 6 instead of 13 to the Aug 7 renewal).
  // With no terms on file we let the selector run out to the current week so
  // ops can still build a lineup for today.
  const totalWeeks = useMemo(() => {
    const state = getCampaignWeekState(campaignStartDate, campaignCoveredThrough ?? null);
    if (!state) return 1;
    return Math.max(1, state.totalWeeks ?? state.weekNumber);
  }, [campaignStartDate, campaignCoveredThrough]);

  const lineupByWeek = useMemo(() => {
    const m = new Map<number, CampaignLineup>();
    for (const l of allLineups) m.set(l.week_number, l);
    return m;
  }, [allLineups]);

  const selectedKolIds = useMemo(() => {
    const s = new Set<string>();
    if (!lineup) return s;
    for (const angle of lineup.angles) {
      for (const slot of angle.slots) s.add(slot.kol_id);
    }
    return s;
  }, [lineup]);

  const filteredRoster = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase();
    const filtered = !q ? roster : roster.filter(r =>
      r.name.toLowerCase().includes(q) ||
      (r.region && r.region.toLowerCase().includes(q)) ||
      (r.platform && r.platform.some(p => p.toLowerCase().includes(q))),
    );
    const sorted = [...filtered];
    if (rosterSort === 'name') {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    } else if (rosterSort === 'views') {
      sorted.sort((a, b) => (b.total_views || 0) - (a.total_views || 0));
    } else if (rosterSort === 'engagement') {
      const er = (k: RosterKol) => (k.total_views > 0 ? k.total_engagements / k.total_views : 0);
      sorted.sort((a, b) => er(b) - er(a));
    } else if (rosterSort === 'followers') {
      sorted.sort((a, b) => (b.followers || 0) - (a.followers || 0));
    }
    return sorted;
  }, [roster, rosterSearch, rosterSort]);

  /** Roster lookup by master_kol id — used by drag-to-drop. */
  const rosterById = useMemo(() => {
    const m = new Map<string, RosterKol>();
    for (const r of roster) m.set(r.id, r);
    return m;
  }, [roster]);

  // ─── DnD sensors ─────────────────────────────────────────────────

  const sensors = useSensors(
    // Slight activation distance so a single click on the KOL row
    // doesn't accidentally start a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // ─── Initial load (single fetch — no double-flash) ───────────────
  //
  // Originally split across two useEffects (roster+list, then per-week
  // full lineup), which made the tab appear to load twice when clicked.
  // Now merged: we load everything serially, then derive the current
  // week's full lineup in the same effect before setLoading(false).
  //
  // Dep is `campaignId` only — campaignStartDate may be a Date object
  // created on parent renders, which would cause this effect to refire
  // every time the parent updates anything. We snapshot it via ref.

  const campaignStartDateRef = useRef(campaignStartDate);
  campaignStartDateRef.current = campaignStartDate;
  // True once the user manually picks a week — stops the auto-select
  // effect below from snapping back to the current week. Reset per campaign.
  const userPickedWeekRef = useRef(false);

  useEffect(() => {
    userPickedWeekRef.current = false; // new campaign → auto-select is live again
    (async () => {
      setLoading(true);
      try {
        const [lineups, rosterRows] = await Promise.all([
          service.listForCampaign(campaignId),
          fetchRosterWithPerformance(campaignId),
        ]);
        setAllLineups(lineups);
        setRoster(rosterRows);
        void loadBriefStats(lineups);
        const week = defaultWeekFor(lineups, campaignStartDateRef.current, totalWeeks);
        setSelectedWeek(week);
        // Fetch the selected week's full lineup right here so loading
        // stays true until both phases finish.
        const existing = lineups.find(l => l.week_number === week);
        if (existing) {
          const full = await service.getLineupFull(existing.id);
          // Only adopt this if the week we fetched is still the selected one.
          // `week` here can be computed from a stale `totalWeeks` (term_end
          // often resolves after mount), in which case the re-derive effect
          // below has already moved us on while this fetch was in flight.
          if (selectedWeekRef.current === week) setLineup(full);
        } else if (selectedWeekRef.current === week) {
          setLineup(null);
        }
      } catch (err: any) {
        toast({ title: 'Failed to load lineups', description: err?.message, variant: 'destructive' });
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId]);

  // ─── Switch weeks (no spinner — fires when user changes the week) ──
  //
  // [2026-07-31] `loading` is in the deps, and that is the whole fix for a
  // bug Jdot hit: opening the tab showed "Week 13" in the header and selector
  // while rendering Week 12's lineup underneath, and only flipping to 12 and
  // back corrected it.
  //
  // The guard below has always been here, but `loading` was NOT a dependency.
  // So a week change that happened *during* the initial load hit the early
  // return and was never retried — the effect had no reason to re-run once
  // loading went false. And a week change during load is the normal case, not
  // an edge one: the re-derive effect further down exists precisely because
  // `totalWeeks` arrives late (term_end resolves after mount), which first
  // clamps the default down and then corrects it a moment later.
  //
  // Concretely: the load effect computed week 12 from a stale totalWeeks and
  // started a slow getLineupFull(W12); totalWeeks resolved; the re-derive
  // effect moved to 13; this effect skipped because loading was still true;
  // the slow W12 fetch then landed. Header 13, body 12, stuck.
  //
  // With `loading` in the deps this re-runs the moment the initial load
  // finishes, and the cancellation guard stops a slow in-flight reply from
  // overwriting a newer week's data.
  useEffect(() => {
    if (loading) return;
    let cancelled = false;
    const week = selectedWeek;
    (async () => {
      try {
        const existing = lineupByWeek.get(week);
        if (existing) {
          const full = await service.getLineupFull(existing.id);
          if (!cancelled && selectedWeekRef.current === week) setLineup(full);
        } else if (!cancelled && selectedWeekRef.current === week) {
          setLineup(null);
        }
      } catch (err: any) {
        if (!cancelled) {
          toast({ title: 'Load failed', description: err?.message, variant: 'destructive' });
        }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedWeek, allLineups, loading]);

  // Keep re-deriving the default as the inputs resolve. The [campaignId] load
  // effect above runs once on mount, where `totalWeeks` can still be 1
  // (term_end not loaded yet), which clamps the default down to Week 1 and
  // never recovers. This effect recomputes whenever the start date, the
  // total-week count, or the lineup list changes — until the user picks a
  // week themselves [Andy 2026-07-16]. `allLineups` is in the deps because
  // the default now depends on it [2026-07-25].
  useEffect(() => {
    if (userPickedWeekRef.current) return;
    if (!allLineups.length && currentWeekNumber(campaignStartDate) == null) return;
    const week = defaultWeekFor(allLineups, campaignStartDate, totalWeeks);
    setSelectedWeek(prev => (prev === week ? prev : week));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignStartDate, totalWeeks, campaignId, allLineups]);

  // ─── Helpers ─────────────────────────────────────────────────────

  /**
   * Fetch brief-token stats for the confirmed weeks so the header badge +
   * week selector can show the extended lifecycle stage. Best-effort — on
   * failure the chips just degrade to the base "Confirmed" status.
   */
  async function loadBriefStats(lineups: CampaignLineup[]) {
    try {
      const confirmedIds = lineups.filter(l => l.status === 'confirmed').map(l => l.id);
      setBriefStats(await briefService.getTokenStatsByLineup(confirmedIds));
    } catch {
      /* non-fatal — extended stages are cosmetic */
    }
  }

  /** Extended lifecycle stage for one lineup (display only). */
  function lifecycleStage(l: Pick<CampaignLineup, 'id' | 'status' | 'week_of'>): LineupLifecycleStage {
    return deriveLineupLifecycleStage(l.status, briefStats.get(l.id) ?? null, l.week_of);
  }

  async function refreshLineup() {
    if (!lineup) return;
    const fresh = await service.getLineupFull(lineup.id);
    setLineup(fresh);
  }

  // [2026-11-03, Bolt] Manual posted/missed/pending override on a slot, admin
  // and up, reason required. See LineupManagerService.setSlotStatus.
  const { userProfile } = useAuth();
  // Members edit but do not delete (lib/memberAccess).
  const { canDeleteClientWork } = useGuestPermissions();
  const canOverrideSlotStatus = userProfile?.role === 'admin' || userProfile?.role === 'super_admin';
  async function handleSetSlotStatus(slotId: string, status: 'pending' | 'posted' | 'missed', reason: string) {
    setBusy(true);
    try {
      await service.setSlotStatus(slotId, status, reason, currentUserId);
      await refreshLineup();
      toast({ title: `Marked ${status}`, description: 'Recorded in the lineup activity log.' });
    } catch (err: any) {
      toast({ title: 'Could not set status', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  async function refreshAll() {
    const list = await service.listForCampaign(campaignId);
    setAllLineups(list);
    void loadBriefStats(list);
    if (lineup) {
      const fresh = await service.getLineupFull(lineup.id);
      setLineup(fresh);
    }
  }

  async function refreshRoster() {
    try {
      const rosterRows = await fetchRosterWithPerformance(campaignId);
      setRoster(rosterRows);
    } catch (err: any) {
      toast({
        title: 'Failed to refresh roster',
        description: err?.message,
        variant: 'destructive',
      });
    }
  }

  async function handleStartLineup() {
    setBusy(true);
    try {
      const weekOf = mondayOfCampaignWeek(campaignStartDate, selectedWeek);
      const created = await service.getOrCreateForWeek(
        campaignId, selectedWeek, weekOf, currentUserId,
      );
      const full = await service.getLineupFull(created.id);
      setLineup(full);
      setAllLineups(prev => [created, ...prev]);
      toast({ title: `Week ${selectedWeek} draft started` });
    } catch (err: any) {
      toast({ title: 'Failed to start lineup', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  async function handleAddAngle() {
    if (!lineup) return;
    // Per Andy 2026-06-18: number angles instead of lettering them.
    // Naming is 1-indexed and follows the position the new angle will occupy.
    const nextNumber = lineup.angles.length + 1;
    setBusy(true);
    try {
      await service.createAngle(lineup.id, `Angle ${nextNumber}`, lineup.angles.length, currentUserId);
      await refreshLineup();
    } catch (err: any) {
      toast({ title: 'Failed to add angle', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  async function handleAddKolToAngle(angleId: string, kolId: string) {
    setBusy(true);
    // Optimistic insert — drop the KOL into the angle's slot list
    // immediately so the UI updates the instant the user releases the
    // mouse. Real slot row replaces the temp one on server response;
    // on error we full-refresh to revert.
    const tempId = `temp-${Math.random().toString(36).slice(2)}`;
    const angle = lineup?.angles.find(a => a.id === angleId);
    const nextOrder = angle ? angle.slots.length : 0;
    setLineup((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        angles: prev.angles.map(a => a.id === angleId
          ? { ...a, slots: [...a.slots, { id: tempId, angle_id: angleId, kol_id: kolId, sort_order: nextOrder, status: 'pending' } as any] }
          : a),
      };
    });
    try {
      const slot = await service.addSlot(angleId, kolId, nextOrder, currentUserId);
      setLineup((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          angles: prev.angles.map(a => a.id === angleId
            ? { ...a, slots: a.slots.map(s => s.id === tempId ? (slot as any) : s) }
            : a),
        };
      });
    } catch (err: any) {
      toast({ title: 'Failed to add KOL', description: err?.message, variant: 'destructive' });
      await refreshLineup();
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveSlot(slotId: string) {
    setBusy(true);
    try {
      await service.removeSlot(slotId, currentUserId);
      await refreshLineup();
    } catch (err: any) {
      toast({ title: 'Failed to remove KOL', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  /** Open the confirm-delete-angle dialog. Actual delete fires on confirm. */
  function handleRemoveAngle(angleId: string) {
    if (!lineup) return;
    const angle = lineup.angles.find(a => a.id === angleId);
    if (!angle) return;
    setDeleteAngleTarget({
      id: angle.id,
      name: angle.angle_name,
      slotCount: angle.slots.length,
    });
  }

  async function confirmDeleteAngle() {
    if (!deleteAngleTarget) return;
    setBusy(true);
    try {
      await service.deleteAngle(deleteAngleTarget.id, currentUserId);
      await refreshLineup();
      setDeleteAngleTarget(null);
    } catch (err: any) {
      toast({ title: 'Failed to remove angle', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  /** Open the rename-angle dialog. Actual rename fires on save. */
  function handleRenameAngle(angleId: string, currentName: string) {
    setRenameTarget({ id: angleId, name: currentName });
    setRenameValue(currentName);
  }

  async function confirmRenameAngle() {
    if (!renameTarget) return;
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    setBusy(true);
    try {
      await service.renameAngle(renameTarget.id, trimmed, currentUserId);
      await refreshLineup();
      setRenameTarget(null);
    } catch (err: any) {
      toast({ title: 'Failed to rename', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  async function handlePropose() {
    if (!lineup) return;
    setBusy(true);
    try {
      await service.propose(lineup.id, currentUserId);
      await refreshAll();
      toast({ title: 'Lineup proposed', description: 'Posting to the lineup channel…' });
      await notifyTransition(lineup.id, 'proposed', toast);
    } catch (err: any) {
      toast({ title: 'Propose failed', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm() {
    if (!lineup) return;
    setBusy(true);
    try {
      const result = await service.confirm(lineup.id, currentUserId);
      await refreshAll();
      const desc =
        result.autoAddedKols.length > 0
          ? `Locked. Auto-added ${result.autoAddedKols.length} new KOL${result.autoAddedKols.length === 1 ? '' : 's'} to the tracker.`
          : 'Locked.';
      toast({ title: `Week ${lineup.week_number} confirmed`, description: desc });
      if (result.sideEffectErrors.length > 0) {
        toast({
          title: 'Some side effects failed',
          description: result.sideEffectErrors.join('; '),
          variant: 'destructive',
        });
      }
      const notifyResult = await notifyTransition(lineup.id, 'confirmed', toast, { silent: true });
      // If the API skipped because the campaign has no ops chat
      // configured, open the picker dialog so the user can set one
      // without bouncing to /admin/telegram-comm. Per Andy 2026-06-19.
      if (notifyResult.skipped && /tg_ops_group_id/.test(notifyResult.reason || '')) {
        setPickOpsLineupId(lineup.id);
        setPickOpsChatId('');
        setPickOpsChatThreadId('');
        setPickOpsChatOpen(true);
      } else if (notifyResult.skipped) {
        toast({ title: 'Notification skipped', description: notifyResult.reason || 'Bot dispatch not configured.' });
      } else if (notifyResult.ok) {
        toast({ title: 'Ops chat post sent', description: notifyResult.recipient ? `→ ${notifyResult.recipient}` : undefined });
      } else {
        // A failed send with no error text used to show nothing at all.
        toast({ title: 'Notification failed', description: notifyResult.error || 'The bot could not post the confirmed lineup.', variant: 'destructive' });
      }
    } catch (err: any) {
      toast({ title: 'Confirm failed', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  async function savePickedOpsChat() {
    if (!pickOpsLineupId || !pickOpsChatId) return;
    setPickOpsChatSaving(true);
    try {
      const { error } = await (supabase as any)
        .from('campaigns')
        .update({ tg_ops_group_id: pickOpsChatId })
        .eq('id', campaignId);
      if (error) throw error;
      const result = await notifyTransition(pickOpsLineupId, 'confirmed', toast, { silent: true });
      if (result.ok) {
        toast({ title: 'Ops chat saved + post sent' });
      } else if (result.skipped) {
        toast({ title: 'Saved chat, but post skipped', description: result.reason });
      } else {
        toast({ title: 'Saved chat, but post failed', description: result.error || `HTTP ${result.status}`, variant: 'destructive' });
      }
      setPickOpsChatOpen(false);
      setPickOpsLineupId(null);
    } catch (err: any) {
      toast({ title: 'Save failed', description: err?.message, variant: 'destructive' });
    } finally {
      setPickOpsChatSaving(false);
    }
  }

  /** Open the unlock confirmation dialog. Actual unlock fires on confirm. */
  function handleUnlock() {
    if (!lineup) return;
    setUnlockOpen(true);
  }

  async function confirmUnlock() {
    if (!lineup) return;
    setBusy(true);
    try {
      const idForNotify = lineup.id;
      await service.unlock(lineup.id, currentUserId);
      await refreshAll();
      setUnlockOpen(false);
      toast({ title: 'Lineup unlocked', description: 'Reverted to draft.' });
      await notifyTransition(idForNotify, 'unlocked', toast);
    } catch (err: any) {
      toast({ title: 'Unlock failed', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  /** Open the destructive delete-lineup confirmation. */
  function handleDeleteLineup() {
    if (!lineup) return;
    setDeleteLineupOpen(true);
  }

  async function confirmDeleteLineup() {
    if (!lineup) return;
    setBusy(true);
    try {
      const deletedWeek = lineup.week_number;
      await service.deleteLineup(lineup.id, currentUserId);
      // Clear local state and refresh the master list.
      setLineup(null);
      setAllLineups(prev => prev.filter(l => l.id !== lineup.id));
      setDeleteLineupOpen(false);
      toast({
        title: `Week ${deletedWeek} lineup deleted`,
        description: 'Angles, KOL slots, and the audit log were removed.',
      });
    } catch (err: any) {
      toast({ title: 'Delete failed', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  async function handleDuplicate() {
    if (!lineup) return;
    setBusy(true);
    try {
      const next = await service.duplicateToNextWeek(lineup.id, currentUserId);
      await refreshAll();
      toast({ title: `Duplicated to Week ${next.week_number}` });
      userPickedWeekRef.current = true; // jump to the duplicated week; don't let auto-select override
      setSelectedWeek(next.week_number);
    } catch (err: any) {
      toast({ title: 'Duplicate failed', description: err?.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }

  // ─── DnD handlers ────────────────────────────────────────────────

  function handleDragStart(e: DragStartEvent) {
    setDraggingKolId(String(e.active.id));
  }

  async function handleDragEnd(e: DragEndEvent) {
    setDraggingKolId(null);
    if (!lineup || !e.over) return;
    const activeId = String(e.active.id);
    const overId = String(e.over.id);

    // The dragged item is either a roster row (id = kolId) or an
    // existing slot (id = `slot:<id>`). Resolve both to a kolId +
    // an optional sourceSlot reference.
    let kolId: string;
    let sourceSlot: LineupFull['angles'][number]['slots'][number] | undefined;
    if (activeId.startsWith('slot:')) {
      const sourceSlotId = activeId.slice('slot:'.length);
      sourceSlot = lineup.angles.flatMap(a => a.slots).find(s => s.id === sourceSlotId);
      if (!sourceSlot) return;
      kolId = sourceSlot.kol_id;
    } else {
      kolId = activeId;
      sourceSlot = lineup.angles.flatMap(a => a.slots).find(s => s.kol_id === kolId);
    }

    // Drop target is either `angle:<id>` (drop on angle to add) or
    // `slot:<id>` (drop on existing slot to reorder within angle).
    if (overId.startsWith('angle:')) {
      const angleId = overId.slice('angle:'.length);
      const angle = lineup.angles.find(a => a.id === angleId);
      if (!angle) return;
      if (sourceSlot && sourceSlot.angle_id === angleId) return; // same angle, no-op
      if (angle.slots.some(s => s.kol_id === kolId)) return;
      if (sourceSlot) {
        await moveSlotBetweenAngles(sourceSlot, angleId);
      } else {
        await handleAddKolToAngle(angleId, kolId);
      }
      return;
    }

    if (overId.startsWith('slot:')) {
      const targetSlotId = overId.slice('slot:'.length);
      const targetAngle = lineup.angles.find(a => a.slots.some(s => s.id === targetSlotId));
      if (!targetAngle) return;
      // Drag from roster to existing slot → add to that angle.
      if (!sourceSlot) {
        await handleAddKolToAngle(targetAngle.id, kolId);
        return;
      }
      const src = sourceSlot;
      // Reorder within the same angle.
      if (src.angle_id === targetAngle.id) {
        const oldIdx = targetAngle.slots.findIndex(s => s.id === src.id);
        const newIdx = targetAngle.slots.findIndex(s => s.id === targetSlotId);
        if (oldIdx === -1 || newIdx === -1 || oldIdx === newIdx) return;
        const reordered = arrayMove(targetAngle.slots, oldIdx, newIdx);
        // Optimistic reorder — apply immediately, then persist.
        setLineup((prev) => prev && {
          ...prev,
          angles: prev.angles.map(a => a.id === targetAngle.id
            ? { ...a, slots: reordered.map((s, idx) => ({ ...s, sort_order: idx })) }
            : a),
        });
        try {
          await service.reorderSlots(targetAngle.id, reordered.map(s => s.id), currentUserId);
        } catch (err: any) {
          toast({ title: 'Reorder failed', description: err?.message, variant: 'destructive' });
          await refreshLineup();
        }
        return;
      }
      // Cross-angle drop on a slot → move to target angle.
      await moveSlotBetweenAngles(src, targetAngle.id);
    }
  }

  /** Move an existing slot from its current angle to another. Optimistic. */
  async function moveSlotBetweenAngles(
    sourceSlot: LineupFull['angles'][number]['slots'][number],
    targetAngleId: string,
  ) {
    if (!lineup) return;
    setBusy(true);
    const targetAngle = lineup.angles.find(a => a.id === targetAngleId);
    const nextOrder = targetAngle ? targetAngle.slots.length : 0;
    const tempId = `temp-${Math.random().toString(36).slice(2)}`;
    // Optimistic: remove from source, append to target.
    setLineup((prev) => prev && {
      ...prev,
      angles: prev.angles.map(a => {
        if (a.id === sourceSlot.angle_id) {
          return { ...a, slots: a.slots.filter(s => s.id !== sourceSlot.id) };
        }
        if (a.id === targetAngleId) {
          return { ...a, slots: [...a.slots, { ...sourceSlot, id: tempId, angle_id: targetAngleId, sort_order: nextOrder }] };
        }
        return a;
      }),
    });
    try {
      // Add-then-remove, NOT remove-then-add (audit H3). This is a non-atomic
      // pair; ordering it this way makes the failure modes safe:
      //   • addSlot throws  → source slot untouched in the DB, no loss (refresh restores it).
      //   • removeSlot throws → KOL briefly in BOTH angles — a visible, recoverable
      //     duplicate. The old order lost the KOL from both angles entirely.
      const newSlot = await service.addSlot(targetAngleId, sourceSlot.kol_id, nextOrder, currentUserId);
      await service.removeSlot(sourceSlot.id, currentUserId);
      setLineup((prev) => prev && {
        ...prev,
        angles: prev.angles.map(a => a.id === targetAngleId
          ? { ...a, slots: a.slots.map(s => s.id === tempId ? (newSlot as any) : s) }
          : a),
      });
    } catch (err: any) {
      toast({ title: 'Move failed', description: err?.message, variant: 'destructive' });
      await refreshLineup();
    } finally {
      setBusy(false);
    }
  }

  // ─── Render ──────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-10 rounded-md max-w-[300px]" />
        <div className="grid grid-cols-2 gap-4">
          <Skeleton className="h-96 rounded-lg" />
          <Skeleton className="h-96 rounded-lg" />
        </div>
      </div>
    );
  }

  const isEditable = lineup
    ? lineup.status === 'draft' || lineup.status === 'proposed'
    : false;
  const isReadOnlySummary = lineup
    ? lineup.status === 'confirmed' || lineup.status === 'completed'
    : false;

  return (
    <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <div className="space-y-4">
        {/* ─── Header — v11 kicker pattern matching BacklogTab / SpecsTab ─── */}
        <div className="flex items-start justify-between gap-3 flex-wrap pb-3 border-b border-cream-200">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.18em] font-semibold text-brand mb-1">
              Campaign · Lineups
            </p>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-xl font-bold text-ink-warm-900">
                Week {selectedWeek}
              </h2>
              {lineup && (
                <StatusBadge tone={STATUS_TONE[lifecycleStage(lineup)]}>
                  {STATUS_LABEL[lifecycleStage(lineup)]}
                </StatusBadge>
              )}
              {lineup?.confirmed_at && (
                <span className="text-[11px] text-ink-warm-500">
                  Confirmed{lineup.confirmed_by_name ? ` by ${lineup.confirmed_by_name}` : ''} · {formatDateTime(lineup.confirmed_at)}
                </span>
              )}
            </div>
            <p className="text-xs text-ink-warm-500 mt-1">
              Pick KOLs from the roster, group by angle, propose for approval.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <Select value={String(selectedWeek)} onValueChange={(v) => { userPickedWeekRef.current = true; setSelectedWeek(parseInt(v, 10)); }}>
              <SelectTrigger className="w-[160px] h-9 focus-brand">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: totalWeeks }, (_, i) => i + 1).map(n => {
                  const existing = lineupByWeek.get(n);
                  return (
                    <SelectItem key={n} value={String(n)}>
                      Week {n}
                      {existing && (
                        <span className="ml-2 text-[10px] text-ink-warm-500">
                          · {STATUS_LABEL[lifecycleStage(existing)]}
                        </span>
                      )}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* ─── Actions row — status-gated ─── */}
        {lineup && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {lineup.status === 'draft' && (
              <>
                <Button size="sm" variant="outline" onClick={() => toast({ title: 'Saved' })}>
                  <Save className="h-3.5 w-3.5 mr-1" />
                  Save Draft
                </Button>
                <Button size="sm" variant="brand" onClick={handlePropose} disabled={busy || lineup.angles.length === 0}>
                  <Send className="h-3.5 w-3.5 mr-1" />
                  Propose
                </Button>
              </>
            )}
            {lineup.status === 'proposed' && (
              <Button size="sm" variant="brand" onClick={handleConfirm} disabled={busy}>
                <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                Confirm
              </Button>
            )}
            {lineup.status === 'confirmed' && !lineupWeekEnded(lineup.week_of) && (
              <Button size="sm" variant="outline" onClick={handleUnlock} disabled={busy}>
                <Unlock className="h-3.5 w-3.5 mr-1" />
                Unlock
              </Button>
            )}
            {(() => {
              // Same target the service picks: the next week still open for a new lineup.
              let offset = 1;
              while (!canStartLineup(addWeeks(lineup.week_of, offset), lineup.week_number + offset).ok) offset++;
              const target = lineup.week_number + offset;
              return (
                <Button size="sm" variant="ghost" onClick={handleDuplicate} disabled={busy}
                  title={offset > 1
                    ? `Copies this lineup to Week ${target}. Earlier weeks are past their setup deadline.`
                    : `Copies this lineup to Week ${target} as a draft.`}>
                  <Copy className="h-3.5 w-3.5 mr-1" />
                  Duplicate to Week {target}
                </Button>
              );
            })()}
            <AuditLogButton lineupId={lineup.id} service={service} />
            {canDeleteClientWork && (
            <div className="ml-auto">
              <Button
                size="sm"
                variant="outline"
                onClick={handleDeleteLineup}
                disabled={busy}
                className="border-rose-300 text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                title="Delete this lineup entirely"
              >
                <Trash2 className="h-3.5 w-3.5 mr-1" />
                Delete lineup
              </Button>
            </div>
            )}
          </div>
        )}

        {/* Swaps + internal notes. Above the body because both describe the
            whole week rather than any one angle, and the swap list is the
            thing nobody could see: one Fogo week had 8 KOLs removed with
            nothing on the page saying so. */}
        {lineup && (
          <LineupChangesAndNotes
            lineup={lineup}
            service={service}
            /* Refetch trigger. The effect below cannot key on `lineup` alone:
               refreshLineup() replaces the object on every edit, but id and
               notes are unchanged by a swap, so the changes list never
               refetched — [Jdot] "swapped quite a few, nothing updating".
               A fingerprint of who is actually in the roster does change. */
            rosterKey={lineup.angles
              .flatMap(a => a.slots.map(sl => sl.id))
              .sort()
              .join(',')}
          />
        )}

        {/* ─── Body ─── */}
        {!lineup ? (() => {
          // Setup deadline (Friday before the week, KST) [Bolt 2026-10-06, moved 2026-12-04]: say it before anyone hits it.
          const weekOf = mondayOfCampaignWeek(campaignStartDate, selectedWeek);
          const allowed = canStartLineup(weekOf, selectedWeek);
          // The cutoff is now the Friday BEFORE the week, so a week that has
          // started is already closed; flag the deadline once it is under a week away.
          const deadlineSoon = lineupSetupDeadline(weekOf).getTime() - Date.now() < 7 * 86_400_000;
          return (
            <div className="border border-cream-200 rounded-lg bg-white">
              <EmptyState
                icon={ListChecks}
                title={allowed.ok ? `No lineup for Week ${selectedWeek} yet` : `No lineup for Week ${selectedWeek}`}
                description={allowed.ok
                  ? `Start a draft, pick KOLs from the roster, propose for review.${deadlineSoon ? ` Set it up by ${deadlineLabel(weekOf)} (Korea time).` : ''}`
                  : allowed.reason}
                className="py-12"
              >
                {allowed.ok && (
                  <Button variant="brand" onClick={handleStartLineup} disabled={busy}>
                    <Plus className="h-4 w-4 mr-1.5" />
                    Start lineup for Week {selectedWeek}
                  </Button>
                )}
              </EmptyState>
            </div>
          );
        })() : isReadOnlySummary ? (
          <>
            <SummaryView lineup={lineup} rosterById={rosterById} onSetSlotStatus={canOverrideSlotStatus ? handleSetSlotStatus : undefined} />
            <WeeklyBriefCard lineupId={lineup.id} lineupStatus={lineup.status} weekNumber={lineup.week_number} />
            {lineup.status === 'confirmed' && (
              <BriefDeliveryPanel
                lineupId={lineup.id}
                campaignId={campaignId}
                currentUserId={currentUserId}
                onDeliveryChange={(lineupId, stats) =>
                  setBriefStats(prev => {
                    const next = new Map(prev);
                    next.set(lineupId, stats);
                    return next;
                  })
                }
              />
            )}
          </>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* ─── Left: Roster ─── */}
            <div className={`border border-cream-200 rounded-lg bg-white overflow-hidden flex flex-col ${embedded ? 'max-h-[46vh]' : 'max-h-[calc(100vh-280px)]'}`}>
              <div className="px-4 py-3 border-b border-cream-200 flex items-center gap-2 shrink-0">
                <Users className="h-3.5 w-3.5 text-brand" />
                <p className="text-[10px] uppercase tracking-[0.18em] font-semibold text-ink-warm-700">
                  Campaign Roster
                </p>
                <span className="text-[10px] text-ink-warm-500 ml-auto tabular-nums">
                  {filteredRoster.length} of {roster.length}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 focus-brand"
                  onClick={() => setAddKolsOpen(true)}
                  title="Add KOLs to the campaign roster"
                >
                  <UserPlus className="h-3 w-3 mr-1" />
                  Add KOL
                </Button>
              </div>
              <div className="px-3 py-2 border-b border-cream-100 shrink-0 flex items-center gap-2">
                <Input
                  placeholder="Search by name or platform…"
                  value={rosterSearch}
                  onChange={(e) => setRosterSearch(e.target.value)}
                  className="focus-brand h-9 text-sm flex-1"
                />
                <Select value={rosterSort} onValueChange={(v) => setRosterSort(v as typeof rosterSort)}>
                  <SelectTrigger className="focus-brand h-9 w-[120px] text-xs shrink-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="name">Name A→Z</SelectItem>
                    <SelectItem value="views">Views</SelectItem>
                    <SelectItem value="engagement">Engagement</SelectItem>
                    <SelectItem value="followers">Followers</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="overflow-y-auto flex-1 divide-y divide-cream-100">
                {filteredRoster.length === 0 ? (
                  <EmptyState
                    icon={Users}
                    title="No KOLs match"
                    description="Try widening the search."
                    className="py-10"
                  />
                ) : (
                  filteredRoster.map(kol => (
                    <RosterRow
                      key={kol.id}
                      kol={kol}
                      alreadyIn={selectedKolIds.has(kol.id)}
                      angles={lineup.angles}
                      isEditable={isEditable}
                      onAddToAngle={handleAddKolToAngle}
                    />
                  ))
                )}
              </div>
            </div>

            {/* ─── Right: Lineup builder ─── */}
            <div className={`border border-cream-200 rounded-lg bg-white overflow-hidden flex flex-col ${embedded ? 'max-h-[46vh]' : 'max-h-[calc(100vh-280px)]'}`}>
              <div className="px-4 py-3 border-b border-cream-200 flex items-center gap-2 shrink-0">
                <ListChecks className="h-3.5 w-3.5 text-brand" />
                <p className="text-[10px] uppercase tracking-[0.18em] font-semibold text-ink-warm-700">
                  Week {lineup.week_number} Lineup
                </p>
                <span className="text-[10px] text-ink-warm-500 ml-auto tabular-nums">
                  {selectedKolIds.size} KOL{selectedKolIds.size === 1 ? '' : 's'}
                </span>
              </div>
              <div className="overflow-y-auto flex-1 p-3 space-y-3">
                {lineup.angles.length === 0 && (
                  <EmptyState
                    icon={ChevronDown}
                    title="No angles yet"
                    description="Add one to start placing KOLs (or drag a KOL onto the area below once an angle exists)."
                    className="py-8"
                  />
                )}
                {lineup.angles.map((angle, angleIndex) => (
                  <AngleCard
                    key={angle.id}
                    angle={angle}
                    angleIndex={angleIndex}
                    rosterById={rosterById}
                    isEditable={isEditable}
                    onRename={handleRenameAngle}
                    onRemove={handleRemoveAngle}
                    onRemoveSlot={handleRemoveSlot}
                  />
                ))}
                {isEditable && (
                  <Button size="sm" variant="outline" onClick={handleAddAngle} disabled={busy} className="w-full focus-brand">
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    Add angle
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
        {lineup && isEditable && (
          <WeeklyBriefCard lineupId={lineup.id} lineupStatus={lineup.status} weekNumber={lineup.week_number} />
        )}
      </div>

      {/* ─── Drag overlay (ghost during drag) ─── */}
      <DragOverlay>
        {draggingKolId ? (() => {
          const k = rosterById.get(draggingKolId);
          if (!k) return null;
          return (
            <div className="bg-white border border-brand/40 shadow-lg rounded-md px-3 py-1.5 text-sm font-medium text-ink-warm-900">
              {k.name}
            </div>
          );
        })() : null}
      </DragOverlay>

      {/* ─── Rename angle dialog ─── */}
      <Dialog
        open={!!renameTarget}
        onOpenChange={(open) => { if (!open) setRenameTarget(null); }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Rename angle</DialogTitle>
            <DialogDescription>
              Update the name for this angle. KOLs and ordering stay put.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="angle-rename-input">
              Angle name <RequiredAsterisk />
            </Label>
            {/* [2026-08-03 per Andy] Was a single-line <Input>. Angle names
                carry the actual messaging brief for the KOLs on that angle, not
                just a label, so one line meant writing into a slot that showed
                ~40 characters at a time. Textarea with room for a few lines.

                Enter now inserts a newline instead of submitting — the whole
                point is multi-line. Cmd/Ctrl+Enter keeps the fast path for
                anyone used to typing and hitting enter. */}
            <Textarea
              id="angle-rename-input"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && renameValue.trim()) {
                  e.preventDefault();
                  void confirmRenameAngle();
                }
              }}
              className="focus-brand min-h-[140px] resize-y"
              autoFocus
              disabled={busy}
            />
          </div>
          <DialogFooter className="border-t border-cream-200 pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRenameTarget(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              variant="brand"
              size="sm"
              onClick={() => void confirmRenameAngle()}
              disabled={busy || !renameValue.trim()}
            >
              {busy ? 'Saving…' : 'Save name'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Delete angle confirm ─── */}
      <Dialog
        open={!!deleteAngleTarget}
        onOpenChange={(open) => { if (!open) setDeleteAngleTarget(null); }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Trash2 className="h-4 w-4 text-rose-600" />
              Remove angle?
            </DialogTitle>
            <DialogDescription>
              {deleteAngleTarget && (
                <>
                  This removes <span className="font-medium text-ink-warm-900">{deleteAngleTarget.name}</span>
                  {deleteAngleTarget.slotCount > 0 && (
                    <> and unassigns {deleteAngleTarget.slotCount} KOL slot{deleteAngleTarget.slotCount === 1 ? '' : 's'}</>
                  )}
                  . You can re-add the angle later, but the KOL ordering will be lost.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="border-t border-cream-200 pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDeleteAngleTarget(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void confirmDeleteAngle()}
              disabled={busy}
            >
              {busy ? 'Removing…' : 'Remove angle'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Unlock confirmed lineup confirm ─── */}
      <Dialog open={unlockOpen} onOpenChange={setUnlockOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Unlock className="h-4 w-4 text-brand" />
              Unlock this lineup?
            </DialogTitle>
            <DialogDescription>
              The lineup goes back to Draft so you can edit it. The TG proposer DM
              will be re-sent if you propose again. Side effects from the original
              confirmation (auto-added KOLs, ops chat post) are NOT reverted.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="border-t border-cream-200 pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setUnlockOpen(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              variant="brand"
              size="sm"
              onClick={() => void confirmUnlock()}
              disabled={busy}
            >
              {busy ? 'Unlocking…' : 'Unlock & revert to draft'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Delete WHOLE lineup confirm — destructive ─── */}
      <Dialog open={deleteLineupOpen} onOpenChange={setDeleteLineupOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-600" />
              Delete Week {lineup?.week_number} lineup?
            </DialogTitle>
            <DialogDescription>
              This permanently removes the lineup record, every angle, every KOL slot,
              and the full audit log for this week. Auto-added campaign KOLs and any
              TG posts already sent will NOT be undone — clean those up separately
              if needed.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md border border-rose-200 bg-rose-50/60 px-3 py-2 text-xs text-rose-700">
            This cannot be undone.
          </div>
          <DialogFooter className="border-t border-cream-200 pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDeleteLineupOpen(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void confirmDeleteLineup()}
              disabled={busy}
            >
              {busy ? 'Deleting…' : 'Delete lineup'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Pick ops chat dialog — confirm-time fallback when the
          campaign has no tg_ops_group_id. Per Andy 2026-06-19. ─── */}
      <Dialog open={pickOpsChatOpen} onOpenChange={(v) => { if (!v) setPickOpsChatOpen(false); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Pick an ops chat</DialogTitle>
            <DialogDescription>
              This campaign doesn&apos;t have an internal ops chat set yet, so
              the confirm message has nowhere to land. Pick a chat below — it
              saves on the campaign and posts the confirm message right after.
            </DialogDescription>
          </DialogHeader>
          <ChatThreadPicker
            chatId={pickOpsChatId}
            threadId={pickOpsChatThreadId}
            onChange={({ chatId: c, threadId: t }) => {
              setPickOpsChatId(c);
              setPickOpsChatThreadId(t);
            }}
            label="Ops chat"
            disabled={pickOpsChatSaving}
          />
          <DialogFooter className="border-t border-cream-200 pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPickOpsChatOpen(false)}
              disabled={pickOpsChatSaving}
            >
              Skip
            </Button>
            <Button
              variant="brand"
              size="sm"
              onClick={() => void savePickedOpsChat()}
              disabled={pickOpsChatSaving || !pickOpsChatId}
            >
              {pickOpsChatSaving ? 'Saving…' : 'Save + post'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add KOLs dialog — reused from the KOL Dashboard tab. Reads
          campaign + availableKOLs from useCampaignDetail(); on close
          we refresh the Lineups roster so newly-added KOLs appear
          without a tab switch. */}
      {/* Standalone when embedded — see the `embedded` prop note. */}
      <AddKOLsDialog
        open={addKolsOpen}
        campaignId={embedded ? campaignId : undefined}
        onOpenChange={(open) => {
          setAddKolsOpen(open);
          if (!open) void refreshRoster();
        }}
      />
    </DndContext>
  );
}

// ─── Subcomponents ──────────────────────────────────────────────────

function RosterRow({
  kol, alreadyIn, angles, isEditable, onAddToAngle,
}: {
  kol: RosterKol;
  alreadyIn: boolean;
  angles: LineupFull['angles'];
  isEditable: boolean;
  onAddToAngle: (angleId: string, kolId: string) => void;
}) {
  // Roster rows are draggable so they can be dropped onto angles.
  // No `transform` applied to the source — the DragOverlay portal
  // renders the ghost. Applying transform here ALSO moves the source
  // row in the scroll container, expanding its scrollHeight and
  // making a scrollbar appear mid-drag.
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: kol.id,
    disabled: !isEditable || alreadyIn,
  });

  // Engagement rate = total engagements / total views, expressed as %.
  // Per Jdot 2026-06-11 — replaces the raw engagement count which
  // doesn't scale across KOLs with different reach. NaN-safe.
  const engagementRatePct = kol.total_views > 0
    ? (kol.total_engagements / kol.total_views) * 100
    : null;

  return (
    <div
      ref={setNodeRef}
      className={`px-3 py-2 hover:bg-cream-50/40 transition-colors ${alreadyIn ? 'opacity-50' : ''} ${isDragging ? 'opacity-30' : ''}`}
    >
      <div className="flex items-start gap-2">
        {/* Drag handle — only when editable + not already in */}
        {isEditable && !alreadyIn && (
          <button
            type="button"
            {...listeners}
            {...attributes}
            className="shrink-0 text-ink-warm-300 hover:text-ink-warm-500 cursor-grab active:cursor-grabbing mt-1"
            title="Drag to an angle"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink-warm-900 truncate">
            {kol.name}
            {alreadyIn && (
              <span className="ml-1.5 text-[10px] font-normal text-brand">· In lineup</span>
            )}
          </p>
          {/* Meta line — region intentionally hidden per Jdot 2026-06-11.
              Region is still searchable via the search box. */}
          <div className="flex items-center gap-2 text-[10px] text-ink-warm-500 mt-0.5">
            {kol.platform && kol.platform.length > 0 && (
              <span>{kol.platform.join('/')}</span>
            )}
            {kol.followers != null && (
              <>
                {kol.platform && kol.platform.length > 0 && <span>·</span>}
                <span className="tabular-nums">{shortNum(kol.followers)} followers</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-3 mt-1.5 text-[10px] text-ink-warm-600">
            <span title="Content posted this campaign">
              <Activity className="h-2.5 w-2.5 inline mr-0.5 text-ink-warm-400" />
              <span className="tabular-nums">{kol.content_count}</span>
            </span>
            <span title="Total views this campaign">
              <span className="tabular-nums">{shortNum(kol.total_views)}</span>{' '}
              <span className="text-ink-warm-400">views</span>
            </span>
            {/* Engagement rate % — replaces total engagement count
                per Jdot 2026-06-11. Relative signal compares cleanly
                across KOLs with different reach. */}
            <span title={`Engagement rate (engagements / views) — ${kol.total_engagements.toLocaleString()} engagements on ${kol.total_views.toLocaleString()} views`}>
              {engagementRatePct != null ? (
                <>
                  <span className="tabular-nums">{engagementRatePct.toFixed(1)}%</span>{' '}
                  <span className="text-ink-warm-400">ER</span>
                </>
              ) : (
                <span className="text-ink-warm-400">— ER</span>
              )}
            </span>
            {kol.last_active_week != null && (
              <span title="Last week confirmed in a lineup" className="ml-auto text-[10px] text-ink-warm-500">
                Last: Wk {kol.last_active_week}
              </span>
            )}
          </div>
        </div>
        {/* Per-angle add buttons. Availability cycle removed per Jdot
            2026-06-11. */}
        {isEditable && !alreadyIn && angles.length > 0 && (
          <div className="flex flex-col gap-1 shrink-0">
            {angles.map((angle, angleIndex) => {
              const { number, label } = angleParts(angleIndex, angle.angle_name);
              return (
                <button
                  key={angle.id}
                  type="button"
                  onClick={() => onAddToAngle(angle.id, kol.id)}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-brand/10 text-brand hover:bg-brand/20 transition-colors whitespace-nowrap"
                  title={label ? `Add to angle ${number} — ${label}` : `Add to angle ${number}`}
                >
                  + {number}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Display parts for an angle. [2026-07-25]
 *
 * The number is derived from the angle's POSITION, never parsed out of
 * `angle_name`. Angles were seeded as the literal string "Angle 1"/"Angle 2"
 * (and, before 2026-06-18, "Angle A"/"Angle B"), so the number lived only
 * inside free text: renaming an angle to "Meme angle" permanently destroyed
 * it, and a lineup duplicated from an older week still carried letters. Now
 * the number always renders, and whatever the user typed shows beside it.
 *
 * `angles` comes back ordered by `sort_order` from getLineupFull, so index
 * order is the authoring order.
 */
function angleParts(index: number, name: string): { number: number; label: string | null } {
  // Strip a leading "Angle 1 —"/"Angle A:" so a still-default name doesn't
  // render as "Angle 1 · Angle 1".
  const label = (name || '').trim().replace(/^Angle\s*[0-9A-Za-z]*\s*[-–—:·]?\s*/i, '').trim();
  return { number: index + 1, label: label || null };
}

function AngleCard({
  angle, angleIndex, rosterById, isEditable, onRename, onRemove, onRemoveSlot,
}: {
  angle: LineupFull['angles'][number];
  angleIndex: number;
  rosterById: Map<string, RosterKol>;
  isEditable: boolean;
  onRename: (angleId: string, current: string) => void;
  onRemove: (angleId: string) => void;
  onRemoveSlot: (slotId: string) => void;
}) {
  // Angle cards are drop targets for KOLs being dragged onto them.
  const { isOver, setNodeRef } = useDroppable({
    id: `angle:${angle.id}`,
    disabled: !isEditable,
  });

  return (
    <div
      ref={setNodeRef}
      className={`border rounded-md overflow-hidden transition-colors ${isOver ? 'border-brand bg-brand/5' : 'border-cream-200'}`}
    >
      <div className="px-3 py-2 border-b border-cream-100 bg-cream-50/40 flex items-center gap-2">
        <span className="shrink-0 inline-flex items-center justify-center h-5 min-w-5 px-1 rounded bg-brand/10 text-brand text-[11px] font-semibold tabular-nums">
          {angleParts(angleIndex, angle.angle_name).number}
        </span>
        <p className="text-sm font-medium text-ink-warm-900 truncate">
          {angleParts(angleIndex, angle.angle_name).label ?? 'Angle'}
        </p>
        <span className="text-[10px] text-ink-warm-500 tabular-nums shrink-0">
          {angle.slots.length} KOL{angle.slots.length === 1 ? '' : 's'}
        </span>
        {isEditable && (
          <div className="ml-auto flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => onRename(angle.id, angle.angle_name)}
              className="text-ink-warm-400 hover:text-brand h-6 w-6 inline-flex items-center justify-center"
              title="Rename angle"
            >
              <Edit2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => onRemove(angle.id)}
              className="text-ink-warm-400 hover:text-rose-600 h-6 w-6 inline-flex items-center justify-center"
              title="Remove angle"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>
      <SortableContext
        items={angle.slots.map(s => `slot:${s.id}`)}
        strategy={verticalListSortingStrategy}
      >
        <ul className="divide-y divide-cream-100">
          {angle.slots.length === 0 ? (
            <li className="px-3 py-3 text-[11px] text-ink-warm-500 italic">
              {isEditable ? 'Drag a KOL here or use the + button.' : 'Empty.'}
            </li>
          ) : (
            angle.slots.map(slot => (
              <SortableSlot
                key={slot.id}
                slot={slot}
                rosterKol={rosterById.get(slot.kol_id)}
                isEditable={isEditable}
                onRemove={onRemoveSlot}
              />
            ))
          )}
        </ul>
      </SortableContext>
    </div>
  );
}

function SortableSlot({
  slot, rosterKol, isEditable, onRemove,
}: {
  slot: LineupFull['angles'][number]['slots'][number];
  rosterKol: RosterKol | undefined;
  isEditable: boolean;
  onRemove: (slotId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `slot:${slot.id}`,
    disabled: !isEditable,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };

  return (
    <li ref={setNodeRef} style={style} className="px-3 py-2 flex items-center gap-2 bg-white">
      {isEditable && (
        <button
          type="button"
          {...listeners}
          {...attributes}
          className="text-ink-warm-300 hover:text-ink-warm-500 cursor-grab active:cursor-grabbing"
          title="Drag to reorder"
        >
          <GripVertical className="h-3 w-3" />
        </button>
      )}
      <span className="text-sm text-ink-warm-900 truncate flex-1">
        {rosterKol?.name || slot.kol_id.slice(0, 8)}
      </span>
      {rosterKol && rosterKol.followers != null && (
        <span className="text-[10px] text-ink-warm-500 tabular-nums">
          {shortNum(rosterKol.followers)}
        </span>
      )}
      {isEditable && (
        <button
          type="button"
          onClick={() => onRemove(slot.id)}
          className="text-ink-warm-400 hover:text-rose-600 h-6 w-6 inline-flex items-center justify-center shrink-0"
          title="Remove from lineup"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </li>
  );
}

// ─── Summary view (confirmed/completed) ────────────────────────────

const SLOT_STATUS_TONE: Record<'pending' | 'posted' | 'missed', BadgeTone> = { posted: 'success', missed: 'danger', pending: 'neutral' };
const SLOT_STATUS_LABEL: Record<'pending' | 'posted' | 'missed', string> = { posted: 'Posted', missed: 'Missed', pending: 'Pending' };

// Draft states sit between Pending and Posted. They come from /draft and are
// derived on read; posted and missed always win.
const DRAFT_STATE_TONE: Record<'in_review' | 'changes_requested' | 'approved', BadgeTone> = { in_review: 'info', changes_requested: 'warning', approved: 'brand' };
const DRAFT_STATE_LABEL: Record<'in_review' | 'changes_requested' | 'approved', string> = { in_review: 'Draft in review', changes_requested: 'Changes requested', approved: 'Draft approved' };

function SlotStatusBadge({ slot }: { slot: LineupFull['angles'][number]['slots'][number] }) {
  if (slot.status === 'pending' && slot.draft_state) {
    return (
      <StatusBadge tone={DRAFT_STATE_TONE[slot.draft_state]} size="sm">
        {DRAFT_STATE_LABEL[slot.draft_state]}
      </StatusBadge>
    );
  }
  return (
    <StatusBadge tone={SLOT_STATUS_TONE[slot.status]} size="sm">
      {SLOT_STATUS_LABEL[slot.status]}{slot.status_reason ? ' ·' : ''}
      {slot.status_reason && <span className="sr-only"> set by hand</span>}
    </StatusBadge>
  );
}

/**
 * [2026-11-03, Bolt] Admin override for one slot. The badge is the trigger; the
 * popover offers the three statuses and insists on a reason, which lands on the
 * slot and in the lineup's activity log so a later reader can see it was a
 * human call ("posted Sunday, counted for Wk 16").
 */
function SlotStatusControl({
  slot,
  onSave,
}: {
  slot: LineupFull['angles'][number]['slots'][number];
  onSave: (slotId: string, status: 'pending' | 'posted' | 'missed', reason: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [next, setNext] = useState<'pending' | 'posted' | 'missed'>(slot.status);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const dirty = next !== slot.status;
  const container = usePortalContainer();
  async function save() {
    if (!dirty || !reason.trim()) return;
    setSaving(true);
    try {
      await onSave(slot.id, next, reason.trim());
      setOpen(false);
      setReason('');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o) { setNext(slot.status); setReason(''); } }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-full focus-brand"
          aria-label={`Set status for this slot (currently ${SLOT_STATUS_LABEL[slot.status]})`}
          title={slot.status_reason ? `Set by hand: ${slot.status_reason}` : 'Set status by hand'}
        >
          <SlotStatusBadge slot={slot} />
          <ChevronDown className="h-3 w-3 text-ink-warm-400" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" container={container} className="w-72 p-3 space-y-3 !bg-white border shadow-md z-[80]">
        <div>
          <p className="text-[10px] uppercase tracking-[0.18em] font-semibold text-ink-warm-500 mb-1.5">Set status by hand</p>
          <div className="flex gap-1.5">
            {(['posted', 'missed', 'pending'] as const).map((s) => (
              <Button
                key={s}
                type="button"
                size="sm"
                variant={next === s ? 'brand' : 'outline'}
                className="h-7 px-2.5 text-xs flex-1"
                onClick={() => setNext(s)}
              >
                {SLOT_STATUS_LABEL[s]}
              </Button>
            ))}
          </div>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Reason <RequiredAsterisk /></Label>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Posted Sunday 11/01, counted toward this week"
            className="focus-brand text-sm min-h-[64px]"
          />
          <p className="text-[11px] text-ink-warm-500">Goes on the slot and into the lineup activity log.</p>
        </div>
        {slot.status_reason && (
          <p className="text-[11px] text-ink-warm-500 border-t border-cream-100 pt-2">Currently set by hand: {slot.status_reason}</p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="button" variant="brand" size="sm" className="h-7" disabled={!dirty || !reason.trim() || saving} onClick={save}>
            {saving ? 'Saving…' : `Mark ${SLOT_STATUS_LABEL[next]}`}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SummaryView({
  lineup,
  rosterById,
  onSetSlotStatus,
}: {
  lineup: LineupFull;
  rosterById: Map<string, RosterKol>;
  /** Present for admin+ only: lets a slot's status be set by hand, with a reason. */
  onSetSlotStatus?: (slotId: string, status: 'pending' | 'posted' | 'missed', reason: string) => Promise<void>;
}) {
  const totalKols = lineup.angles.reduce((s, a) => s + a.slots.length, 0);
  return (
    <div className="border border-cream-200 rounded-lg bg-white p-5 space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap pb-3 border-b border-cream-100">
        <div>
          <p className="text-[10px] uppercase tracking-[0.18em] font-semibold text-brand mb-1">
            Week {lineup.week_number} · Summary
          </p>
          <p className="text-lg font-bold text-ink-warm-900">
            {totalKols} KOL{totalKols === 1 ? '' : 's'} across {lineup.angles.length} angle{lineup.angles.length === 1 ? '' : 's'}
          </p>
        </div>
        <div className="text-right text-xs text-ink-warm-500 space-y-0.5">
          {lineup.confirmed_by_name && (
            <p>Confirmed by <span className="font-semibold text-ink-warm-700">{lineup.confirmed_by_name}</span></p>
          )}
          {lineup.confirmed_at && (
            <p>{formatDateTime(lineup.confirmed_at)}</p>
          )}
        </div>
      </div>

      <div className="space-y-3">
        {lineup.angles.map((angle, angleIndex) => (
          <div key={angle.id} className="border border-cream-200 rounded-md overflow-hidden">
            <div className="px-3 py-2 border-b border-cream-200 flex items-center gap-2">
              <span className="shrink-0 inline-flex items-center justify-center h-5 min-w-5 px-1 rounded bg-brand/10 text-brand text-[11px] font-semibold tabular-nums">
                {angleParts(angleIndex, angle.angle_name).number}
              </span>
              <p className="text-[10px] uppercase tracking-[0.18em] font-semibold text-ink-warm-700 truncate">
                {angleParts(angleIndex, angle.angle_name).label ?? 'Angle'}
              </p>
              <span className="text-[10px] text-ink-warm-500 tabular-nums shrink-0">
                {angle.slots.length} KOL{angle.slots.length === 1 ? '' : 's'}
              </span>
            </div>
            <ul className="divide-y divide-cream-100">
              {angle.slots.map(slot => {
                const k = rosterById.get(slot.kol_id);
                return (
                  <li key={slot.id} className="px-3 py-2 flex items-center gap-2">
                    <span className="text-sm text-ink-warm-900 truncate flex-1">
                      {k?.name || slot.kol_id.slice(0, 8)}
                    </span>
                    {onSetSlotStatus ? (
                      <SlotStatusControl slot={slot} onSave={onSetSlotStatus} />
                    ) : (
                      <SlotStatusBadge slot={slot} />
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      {lineup.status === 'completed' && (
        <div className="border-t border-cream-100 pt-3 text-xs text-ink-warm-500">
          {(() => {
            const posted = lineup.angles.flatMap(a => a.slots).filter(s => s.status === 'posted').length;
            return <p>{posted} of {totalKols} KOLs posted.</p>;
          })()}
        </div>
      )}
    </div>
  );
}

// ─── Roster changes + weekly notes ─────────────────────────────────

/**
 * What changed in this week's roster, and somewhere to say why.
 *
 * The swap list is reconstructed from the activity log (see
 * getRosterChanges) — a swap is never recorded as such, it is a removal and
 * an addition that happen to be related, so it was invisible until you opened
 * the audit popover and read raw events.
 *
 * Notes are internal-only. Nothing under app/public reads campaign_lineups,
 * and the public tracker builds its KOL list from approved contents, so this
 * is the right home for candid "swapped X out, kept going dark" reasoning.
 */
function LineupChangesAndNotes({
  lineup,
  service,
  rosterKey,
}: {
  lineup: { id: string; notes?: string | null };
  service: LineupManagerService;
  /** Changes whenever a slot is added or removed — see the call site. */
  rosterKey: string;
}) {
  const { toast } = useToast();
  const [changes, setChanges] = useState<{
    out: Array<{ name: string; ts: string; actor: string | null }>;
    in_: Array<{ name: string; ts: string; actor: string | null }>;
  } | null>(null);
  const [notes, setNotes] = useState(lineup.notes ?? '');
  const [savedNotes, setSavedNotes] = useState(lineup.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [openNotes, setOpenNotes] = useState(!!lineup.notes);

  useEffect(() => {
    setNotes(lineup.notes ?? '');
    setSavedNotes(lineup.notes ?? '');
    setOpenNotes(!!lineup.notes);
    let alive = true;
    service.getRosterChanges(lineup.id)
      .then(c => { if (alive) setChanges(c); })
      .catch(() => { if (alive) setChanges({ out: [], in_: [] }); });
    return () => { alive = false; };
  }, [lineup.id, lineup.notes, rosterKey, service]);

  const saveNotes = async () => {
    setSaving(true);
    try {
      await service.updateNotes(lineup.id, notes);
      setSavedNotes(notes.trim());
      toast({ title: 'Notes saved', duration: 1500 });
    } catch (err: any) {
      toast({ title: 'Could not save notes', description: err?.message, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const swapped = (changes?.out.length ?? 0) > 0;
  const dirty = notes.trim() !== savedNotes;

  return (
    <div className="rounded-lg border border-cream-200 bg-white px-3 py-2.5 space-y-2">
      <div className="flex items-start gap-2 flex-wrap">
        <span className="text-[10px] uppercase tracking-[0.18em] text-ink-warm-500 mt-1">Changes</span>
        {changes === null ? (
          <Skeleton className="h-5 w-40 rounded" />
        ) : !swapped ? (
          <span className="text-xs text-ink-warm-400">No swaps this week.</span>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {changes.out.map(k => (
              <StatusBadge key={`out-${k.name}`} tone="danger" size="sm">
                <span title={`Removed ${formatDateTime(k.ts)}${k.actor ? ` by ${k.actor}` : ''}`}>
                  − {k.name}
                </span>
              </StatusBadge>
            ))}
            {changes.in_.map(k => (
              <StatusBadge key={`in-${k.name}`} tone="success" size="sm">
                <span title={`Added ${formatDateTime(k.ts)}${k.actor ? ` by ${k.actor}` : ''}`}>
                  + {k.name}
                </span>
              </StatusBadge>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => setOpenNotes(o => !o)}
          className="ml-auto text-xs text-brand hover:underline"
        >
          {openNotes ? 'Hide notes' : savedNotes ? 'Notes' : 'Add notes'}
        </button>
      </div>

      {openNotes && (
        <div className="space-y-1.5">
          <Textarea
            value={notes}
            onChange={e => setNotes(e.target.value)}
            rows={3}
            placeholder="Internal notes for this week — why a KOL was swapped, what to watch, anything the next person needs."
            className="focus-brand text-sm"
          />
          <div className="flex items-center gap-2">
            <Button size="sm" variant="brand" onClick={saveNotes} disabled={saving || !dirty}>
              {saving ? 'Saving…' : 'Save notes'}
            </Button>
            <span className="text-[11px] text-ink-warm-400">Internal only — never shown to the client.</span>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Audit log popover ─────────────────────────────────────────────

function AuditLogButton({
  lineupId,
  service,
}: {
  lineupId: string;
  service: LineupManagerService;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<LineupActivityLogRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  // This tab also renders inside the all-lineups dialog. There, a popover
  // portalled to the body falls outside the dialog's scroll exemption and the
  // log will not scroll, so portal into the dialog when there is one.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    setContainer(triggerRef.current?.closest('[role="dialog"]') as HTMLElement | null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    service.getActivityLog(lineupId)
      .then(setRows)
      .catch(() => setRows([]))
      .finally(() => setLoading(false));
  }, [open, lineupId, service]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button ref={triggerRef} size="sm" variant="ghost" title="Audit log">
          <History className="h-3.5 w-3.5 mr-1" />
          Audit
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[420px] p-0" align="end" container={container}>
        <div className="p-3 border-b border-cream-100">
          <p className="text-sm font-semibold text-ink-warm-900">Activity log</p>
          <p className="text-[11px] text-ink-warm-500">Reverse chronological. Limit: latest 200.</p>
        </div>
        <div className="max-h-[400px] overflow-y-auto">
          {loading ? (
            <div className="p-4 space-y-2">
              <Skeleton className="h-6 rounded" />
              <Skeleton className="h-6 rounded" />
              <Skeleton className="h-6 rounded" />
            </div>
          ) : !rows || rows.length === 0 ? (
            <p className="p-6 text-center text-xs text-ink-warm-500 italic">No activity yet.</p>
          ) : (
            <ul className="divide-y divide-cream-100">
              {rows.slice(0, 200).map(r => (
                <li key={r.id} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-ink-warm-900">{ACTION_LABEL[r.action]}</p>
                    <span className="text-[10px] text-ink-warm-500 tabular-nums shrink-0">
                      {formatDateTime(r.ts)}
                    </span>
                  </div>
                  <p className="text-[11px] text-ink-warm-500 mt-0.5">
                    <span className="text-ink-warm-700 font-medium">
                      {r.actor_name || (r.actor ? 'Unknown user' : 'System')}
                    </span>
                    {r.details ? <> · {r.details}</> : null}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ─── TG notification dispatch ──────────────────────────────────────

type NotifyResult = {
  status: number;
  ok?: boolean;
  skipped?: boolean;
  reason?: string;
  error?: string;
  recipient?: string;
};

async function notifyTransition(
  lineupId: string,
  event: 'proposed' | 'confirmed' | 'unlocked',
  toast: (args: { title: string; description?: string; variant?: 'destructive' }) => void,
  opts?: { silent?: boolean },
): Promise<NotifyResult> {
  try {
    const res = await fetch(`/api/lineups/${lineupId}/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event }),
    });
    const json = await res.json().catch(() => ({}));
    const result: NotifyResult = { status: res.status, ...json };
    if (opts?.silent) return result;
    if (!res.ok) {
      toast({
        title: 'Notification failed',
        description: json?.error || `HTTP ${res.status}`,
        variant: 'destructive',
      });
      return result;
    }
    if (json?.skipped) {
      toast({
        title: 'Notification skipped',
        description: json.reason || 'Bot dispatch not configured for this event.',
      });
      return result;
    }
    // [2026-07-14] The route returns HTTP 200 even when the Telegram send
    // itself fails (e.g. bot not in the target chat, or the topic/thread
    // is gone) — the failure rides in `ok: false` + `chatPostError`.
    // Without this branch that case fell through every toast, so a lineup
    // "proposed" but never landed in the channel with zero visible error.
    if (json && json.ok === false) {
      toast({
        title: 'Notification failed',
        description:
          json.error || json.chatPostError ||
          'Telegram send failed — check the bot is a member of the target chat/topic.',
        variant: 'destructive',
      });
      return result;
    }
    if (json?.ok) {
      const label =
        event === 'proposed' ? 'Lineup channel post' :
        event === 'confirmed' ? 'Ops chat post' :
        'Proposer DM';
      toast({
        title: `${label} sent`,
        description: json.recipient ? `→ ${json.recipient}` : undefined,
      });
    }
    return result;
  } catch (err: any) {
    toast({
      title: 'Notification failed',
      description: err?.message || 'Network error',
      variant: 'destructive',
    });
    return { status: 0, error: err?.message };
  }
}

// ─── Roster fetch with performance data ────────────────────────────

async function fetchRosterWithPerformance(campaignId: string): Promise<RosterKol[]> {
  // Hidden KOLs are intentionally excluded — they shouldn't appear in the
  // lineup builder roster panel since hidden = "not part of this campaign
  // in any user-facing sense." Per Andy 2026-06-18.
  const { data: kolRows, error: kErr } = await (supabase as any)
    .from('campaign_kols')
    .select(`
      id, hh_status,
      master_kol:master_kols(id, name, link, followers, platform, region)
    `)
    .eq('campaign_id', campaignId)
    .or('hidden.is.null,hidden.eq.false')
    .is('deleted_at', null);
  if (kErr) throw kErr;

  type Row = {
    id: string;
    hh_status: string | null;
    master_kol: {
      id: string;
      name: string;
      link: string | null;
      followers: number | null;
      platform: string[] | null;
      region: string | null;
    } | null;
  };

  const rows = (kolRows || []) as Row[];
  if (rows.length === 0) return [];

  const campaignKolIds = rows.map(r => r.id);
  const { data: contentAgg } = await (supabase as any)
    .from('contents')
    .select('campaign_kols_id, impressions, likes, comments, retweets, bookmarks')
    .in('campaign_kols_id', campaignKolIds);
  const aggByKolId = new Map<string, { count: number; views: number; eng: number }>();
  for (const c of (contentAgg || []) as Array<{
    campaign_kols_id: string;
    impressions: number | null;
    likes: number | null;
    comments: number | null;
    retweets: number | null;
    bookmarks: number | null;
  }>) {
    const prev = aggByKolId.get(c.campaign_kols_id) || { count: 0, views: 0, eng: 0 };
    aggByKolId.set(c.campaign_kols_id, {
      count: prev.count + 1,
      views: prev.views + (c.impressions || 0),
      eng: prev.eng + (c.likes || 0) + (c.comments || 0) + (c.retweets || 0) + (c.bookmarks || 0),
    });
  }

  const masterKolIds = rows.map(r => r.master_kol?.id).filter(Boolean) as string[];
  const { data: lineupHist } = await (supabase as any)
    .from('lineup_slots')
    .select('kol_id, lineup_angles!inner(lineup_id, campaign_lineups!inner(week_number, campaign_id, status))')
    .in('kol_id', masterKolIds.length > 0 ? masterKolIds : ['00000000-0000-0000-0000-000000000000']);
  const lastWeekByKol = new Map<string, number>();
  for (const row of (lineupHist || []) as any[] /* eslint-disable-line @typescript-eslint/no-explicit-any */) {
    const lineup = row.lineup_angles?.campaign_lineups;
    if (!lineup || lineup.campaign_id !== campaignId) continue;
    if (lineup.status !== 'confirmed' && lineup.status !== 'completed') continue;
    const wn = lineup.week_number as number;
    const prev = lastWeekByKol.get(row.kol_id);
    if (prev == null || wn > prev) lastWeekByKol.set(row.kol_id, wn);
  }

  return rows
    .filter(r => r.master_kol)
    .map(r => {
      const mk = r.master_kol!;
      const agg = aggByKolId.get(r.id) || { count: 0, views: 0, eng: 0 };
      return {
        id: mk.id,
        campaign_kol_id: r.id,
        name: mk.name,
        link: mk.link,
        followers: mk.followers,
        platform: mk.platform,
        region: mk.region,
        hh_status: r.hh_status,
        content_count: agg.count,
        total_views: agg.views,
        total_engagements: agg.eng,
        last_active_week: lastWeekByKol.get(mk.id) ?? null,
      } as RosterKol;
    })
    .sort((a, b) => (b.followers || 0) - (a.followers || 0));
}

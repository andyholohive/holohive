/**
 * Shared approve-side helper for content_submissions.
 *
 * Both the web fallback (`/api/content-submissions/[id]/review`) and the
 * Telegram-bot inline Approve button call this so the campaign-side
 * `contents` row gets created either way. Previously only the web route
 * inserted into `contents`; the TG path updated `content_submissions` +
 * `content_items` but never created the row that the Content Dashboard
 * actually renders, so approvals from TG looked broken on the campaign.
 *
 * `platform` and `content_type` come from `content_submissions`, which
 * stores friendlier values (`'X (Twitter)'`, `'tweet'`) than `contents`
 * accepts. We map here so the CHECK constraints pass.
 */

import { kstIsoDate } from '@/lib/dateFormat';
import { applyTelegramMetrics, telegramPostedDateKst } from '@/lib/telegramPostMetrics';
import type { SupabaseClient } from '@supabase/supabase-js';
import { markLineupSlotPosted } from './lineupSlotSync';
import { KOL_RATE_COLUMNS, resolvePaymentAmount } from './kolRate';

export interface ApproveSubmissionInput {
  submissionId: string;
  campaignId: string;
  kolId: string;
  link: string;
  platform: string | null | undefined;
  contentType: string | null | undefined;
  /**
   * The approving team member's `users.id`. Stamped onto both the contents
   * row and its auto-created payment.
   *
   * [2026-08-10] This path runs on the service-role client, so `auth.uid()`
   * is null and the DB audit trigger records no actor. Without this, an
   * approval — which creates a payment — was completely unattributable;
   * tracing one took a log dig and still only produced a guess.
   */
  approvedBy?: string | null;
}

export interface ApproveResult {
  contentId: string | null;
  error: string | null;
}

/**
 * Insert a `contents` row for an approved submission. Idempotent at the
 * boundary — duplicate (campaign_id, content_link) just returns the
 * existing row's id rather than erroring.
 *
 * [2026-07-15, per Andy] Status lands directly at 'posted' — approve is the
 * single human gate (admin+ only, same on TG and web), so the separate
 * 'pending_verification' → Verify step was redundant and confused users. The
 * Content Dashboard's Verify button still works for any manually-created
 * pending rows.
 */
export async function createApprovedContentsRow(
  admin: SupabaseClient,
  input: ApproveSubmissionInput,
): Promise<ApproveResult> {
  // [2026-07-05 AUDIT-FIX] order+limit(1) instead of bare .maybeSingle():
  // a duplicate (campaign, kol) roster pair would make .maybeSingle()
  // error out AFTER the submission was already marked approved, producing
  // a spurious "KOL is not on this campaign" with no retry path. No dups
  // exist in prod today; this is a cheap guard against the edge.
  const { data: campaignKol } = await (admin as any)
    .from('campaign_kols')
    .select(`id, agreed_rate, master_kol:master_kols(id, ${KOL_RATE_COLUMNS})`)
    .eq('campaign_id', input.campaignId)
    .eq('master_kol_id', input.kolId)
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!campaignKol?.id) {
    return { contentId: null, error: 'KOL is not on this campaign (campaign_kols row missing).' };
  }

  const contentsType = mapSubmissionTypeToContents(input.contentType);

  // Use the KOL-reported post date (content_items.posted_at, captured at
  // /submit) as the activation_date, not the approval date [Andy + Jdot
  // 2026-07-15]. Falls back to today when absent (legacy submissions). Keeps
  // the Content Dashboard's activation_date consistent with the SPA's week
  // bucketing.
  // Fallback is today in KOREA time: the UTC day dated a post approved
  // 00:00–08:59 KST to the day before [spec v19 §11].
  let activationDate = kstIsoDate();
  const { data: itemRow } = await (admin as any)
    .from('content_items')
    .select('posted_at, posted_at_source')
    .eq('campaign_id', input.campaignId)
    .eq('link', input.link)
    .neq('status', 'rejected')
    .order('submitted_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if ((itemRow as any)?.posted_at) activationDate = (itemRow as any).posted_at;
  // [T-1723 2026-12-05] Telegram's own timestamp beats a defaulted date, so a
  // Sunday post submitted Monday stays in its week. A date the KOL set with the
  // receipt's post-date buttons (source 'manual') or one already taken from
  // Telegram/X at /submit is kept as is.
  const source = (itemRow as any)?.posted_at_source as string | undefined;
  if (!source || source === 'submit_default') {
    const tgDate = await telegramPostedDateKst(input.link).catch(() => null);
    if (tgDate) activationDate = tgDate;
  }

  const { data: contentRow, error: contentErr } = await (admin as any)
    .from('contents')
    .insert({
      campaign_kols_id: campaignKol.id,
      campaign_id: input.campaignId,
      content_link: input.link,
      platform: mapSubmissionPlatformToContents(input.platform, input.link),
      type: contentsType,
      status: 'posted',
      activation_date: activationDate,
      created_by: input.approvedBy ?? null,
    })
    .select('id')
    .single();

  if (contentErr) {
    // 23505 = unique violation. If the campaign already has this link
    // (e.g. retry-after-failure, double tap), look up the existing row
    // and treat the approval as already-landed rather than erroring.
    if ((contentErr as any).code === '23505') {
      const { data: existing } = await (admin as any)
        .from('contents')
        .select('id')
        .eq('campaign_id', input.campaignId)
        .eq('content_link', input.link)
        .maybeSingle();
      return { contentId: (existing as any)?.id ?? null, error: null };
    }
    return { contentId: null, error: (contentErr as any).message ?? 'contents insert failed' };
  }

  const contentId = (contentRow as any)?.id ?? null;

  // [2026-10-19] Pull views + reactions straight away for Telegram posts, so
  // the row lands with numbers instead of waiting ~2 days for the cron. Best
  // effort: a miss here is picked up by the daily pass.
  if (contentId) void applyTelegramMetrics(admin as any, contentId).catch(() => null);

  // [2026-07-06] Flip this KOL's slot in the current week's lineup to
  // 'posted' (best-effort — powers the Thursday "not all posted" ping).
  if (contentId) {
    void markLineupSlotPosted(admin, {
      campaignId: input.campaignId,
      masterKolId: input.kolId,
      // [2026-09-09] `activationDate`, not today. This passed the approval
      // date, so a post made on the Wednesday but approved the following
      // Tuesday was looked up against the wrong week — markLineupSlotPosted
      // finds the lineup containing the date it is given, decides the date
      // falls outside that week, and returns without flipping anything. The
      // slot then sat pending until the close job called it a miss. Umia Wk 7
      // is the case: four KOLs posted inside the week, all four read as
      // no-shows. The Content Dashboard caller always passed activation_date;
      // only this path drifted.
      dateIso: activationDate,
    });
  }

  // [2026-07-03] Mirror the manual /campaigns/[id] add-content flow —
  // auto-create a payment row keyed to this content. Amount priority now lives
  // in lib/kolRate.ts, shared with KolDashboardTableView so the two flows can't
  // drift again. Payment insert is best-effort: failures are logged but do NOT
  // roll back the contents row — team can add a payment manually.
  if (contentId) {
    // [2026-07-29] Cascade moved into lib/kolRate.ts. It now reads post_price
    // (what the UI actually writes — 189 KOLs have it with standard_rate NULL)
    // and stops treating a stored agreed_rate of 0 as a negotiated rate.
    // [2026-09-08, Quazo/Jdot] The last amount this KOL was actually paid,
    // used as the final fallback before 0.
    //
    // Loopy and Potato have been paid $150 several times but have no
    // post_price stored, so this path resolved them to $0 while the manual
    // add-content flow resolved the same KOL to $150 — it passes this
    // fallback and this one did not. Worse, the Pricing column on /kols shows
    // the last-paid amount as its primary value, so both read "$150" on
    // screen while the bot booked $0. Same KOL, same week, two answers,
    // depending only on which door the content came through.
    //
    // Best-effort: if the lookup fails we fall through to 0 exactly as before.
    let lastPaid: number | null = null;
    try {
      const { data: prior } = await (admin as any)
        .from('payments')
        .select('amount, payment_date, campaign_kol:campaign_kols!inner(master_kol_id)')
        .eq('campaign_kol.master_kol_id', input.kolId)
        .not('payment_date', 'is', null)
        .gt('amount', 0)
        .order('payment_date', { ascending: false })
        .limit(1);
      const top = (prior ?? [])[0];
      if (top?.amount != null) lastPaid = Number(top.amount);
    } catch {
      /* no history is not an error — the cascade just ends at 0 */
    }

    const amount = resolvePaymentAmount({
      contentType: contentsType,
      agreedRate: (campaignKol as any).agreed_rate,
      kol: (campaignKol as any).master_kol,
      fallback: lastPaid,
    });

    const { error: paymentErr } = await (admin as any)
      .from('payments')
      .insert({
        campaign_id: input.campaignId,
        campaign_kol_id: (campaignKol as any).id,
        content_id: [contentId],
        amount,
        payment_date: null,
        payment_method: 'Fiat',
        notes: null,
        created_by: input.approvedBy ?? null,
      });
    if (paymentErr) {
      console.warn('[approve] payment auto-insert failed:', paymentErr);
    }
  }

  return { contentId, error: null };
}

/**
 * contents.platform CHECK: ('X', 'Telegram', 'YouTube')
 *
 * The link is the source of truth — a stored `platform` string can be stale
 * or wrong (e.g. a submission logged before the detector was fixed), and the
 * CHECK has no "Other" bucket, so a bare string map used to default EVERYTHING
 * unrecognized to 'X'. That mislabelled non-X links as X [Jdot 2026-07-14].
 * We now derive from the link host first, only falling back to the stored
 * string, and only landing on 'X' when the link genuinely looks like X.
 */
export function mapSubmissionPlatformToContents(
  p: string | null | undefined,
  link?: string | null,
): string {
  const fromLink = platformFromLinkHost(link);
  if (fromLink) return fromLink;

  const s = (p ?? '').toLowerCase();
  if (s.includes('telegram') || s === 'tg') return 'Telegram';
  if (s.includes('youtube') || s === 'yt') return 'YouTube';
  if (s.includes('x') || s.includes('twitter')) return 'X';
  // Genuinely unknown: default to X (constraint has no Other), but this is
  // now only reached when neither the link nor the stored string identify a
  // supported platform.
  return 'X';
}

/**
 * Map a submitted link's host to a contents.platform value, or null when the
 * host isn't a recognized platform. Exact-host / true-subdomain match only —
 * never a bare `endsWith`, which would match e.g. netflix.com as x.com.
 */
function platformFromLinkHost(link: string | null | undefined): 'X' | 'Telegram' | 'YouTube' | null {
  if (!link) return null;
  let host: string;
  try {
    host = new URL(link.trim()).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
  const matches = (domain: string) => host === domain || host.endsWith('.' + domain);
  if (matches('t.me') || matches('telegram.me')) return 'Telegram';
  if (matches('youtube.com') || matches('youtu.be')) return 'YouTube';
  if (matches('x.com') || matches('twitter.com')) return 'X';
  return null;
}

/**
 * contents.type CHECK: ('Post', 'Video', 'Article', 'AMA', 'Ambassadorship',
 *                       'Alpha', 'Repost', 'Thread', 'Spaces', 'Newsletter') — QRT renamed 2026-07-06
 */
export function mapSubmissionTypeToContents(t: string | null | undefined): string {
  const s = (t ?? '').toLowerCase();
  if (s === 'tweet' || s === 'tg_post' || s === 'post') return 'Post';
  if (s === 'video') return 'Video';
  if (s === 'article') return 'Article';
  if (s === 'ama') return 'AMA';
  if (s === 'thread') return 'Thread';
  if (s === 'qrt' || s === 'quote_rt' || s === 'repost') return 'Repost';
  if (s === 'spaces') return 'Spaces';
  return 'Post';
}

'use client';

/**
 * Activation Results — the canonical render for a campaign's activation
 * snapshots. Lifted verbatim from the public campaign tracker so the
 * internal campaign admin page (Activations tab) shows the client exactly
 * what the client sees. Single source of truth: edit here, both surfaces
 * update.
 *
 * Each sub-block renders only when its own data blob is present — a simple
 * PFP activation shows 3-4 blocks; a Trader-Card style shows all 8.
 *
 * Props:
 *  - activations: the snapshot rows (Bolt wraps array payloads in an object
 *    envelope — `{series}`, `{kols}` — which we normalize here).
 *  - kols: optional id→name map so an entry that carries `kol_id` resolves to
 *    the roster name; entries usually carry only Bolt's `handle`.
 *  - maskHandles: showcase masking. The public page passes its showcase flag;
 *    the internal admin view always shows real names (default false).
 */

import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, PieChart, Pie, Cell,
} from 'recharts';
import { ExternalLink } from 'lucide-react';
import { formatDate } from '@/lib/dateFormat';
import { StatusBadge } from '@/components/ui/status-badge';

export type ActivationSnapshotView = {
  id: string;
  activation_name: string | null;
  activation_type: string | null;
  status: string | null;
  start_date: string | null;
  end_date: string | null;
  summary_json: any;
  entries_daily_json: any;
  entries_by_kol_json: any;
  clicks_json: any;
  ugc_json: any;
  show_on_portal?: boolean;
};

type KolLite = { id: string; name: string };

const getStatusBadge = (status: string) => {
  switch (status) {
    case 'Active':
      return 'bg-emerald-100 text-emerald-800';
    case 'Planning':
      return 'bg-blue-100 text-blue-800';
    case 'Paused':
      return 'bg-yellow-100 text-yellow-800';
    case 'Completed':
      return 'bg-cream-100 text-ink-warm-800';
    default:
      return 'bg-cream-100 text-ink-warm-800';
  }
};

const ACRONYMS: Record<string, string> = {
  pfp: 'PFP', ugc: 'UGC', nft: 'NFT', dapp: 'dApp', dex: 'DEX',
  kol: 'KOL', defi: 'DeFi', ai: 'AI', p2e: 'P2E', tg: 'TG',
};
const prettify = (raw: string | null | undefined): string => {
  if (!raw) return '';
  return String(raw)
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => ACRONYMS[w.toLowerCase()] ?? (w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
};

const formatNum = (n: number | null | undefined): string => {
  if (n == null) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
};

// Money: "$461.1K" / "$1.2M" / "$853".
const formatUsd = (n: number | null | undefined): string => {
  if (n == null || Number.isNaN(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `$${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (abs >= 1_000) return `$${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return `$${Math.round(n).toLocaleString()}`;
};
const formatUsdFull = (n: number): string => `$${Math.round(n).toLocaleString()}`;

// prize_pool arrives as a number, a string ("5,000 USDC") or an object
// ({ amount, currency }) depending on the vendor — render all three.
const prizeLabel = (p: any): string | null => {
  if (p == null || p === '') return null;
  if (typeof p === 'number') return `${p.toLocaleString()} USDC`;
  if (typeof p === 'string') return p;
  if (typeof p === 'object') {
    const amt = p.amount ?? p.value ?? p.total;
    const cur = p.currency ?? p.token ?? '';
    if (amt == null) return null;
    return `${typeof amt === 'number' ? amt.toLocaleString() : amt} ${cur}`.trim();
  }
  return null;
};

// "Closes in 24d 2h" — end_date is a KST calendar day; the competition runs
// to 23:59 KST on it. Null once it has passed or when there's no end date.
const closesIn = (endDate: string | null, status: string | null): string | null => {
  if (!endDate || (status && status.toLowerCase() === 'completed')) return null;
  const end = new Date(`${String(endDate).slice(0, 10)}T23:59:59+09:00`).getTime();
  const ms = end - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  if (d > 0) return `${d}d ${h}h`;
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return `${h}h ${m}m`;
};

// Axis tick: "12/03" (mm/dd of the canonical format, year dropped for room).
const dayTick = (d: string): string => formatDate(d).slice(0, 5) || d;

const num = (v: any): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

// Donut palette — recycle through 8 colors so a 20-KOL chart still reads.
const PIE = ['rgb(var(--c-brand))', '#8b5cf6', '#f59e0b', '#10b981', '#ec4899', '#0ea5e9', '#ef4444', 'var(--ink-muted)'];

export default function ActivationResultsSection({
  activations,
  kols = [],
  maskHandles = false,
  showPortalState = false,
}: {
  activations: ActivationSnapshotView[];
  kols?: KolLite[];
  maskHandles?: boolean;
  /** Internal view: badge activations that are hidden from the client portal. */
  showPortalState?: boolean;
}) {
  if (!activations || activations.length === 0) return null;

  const maskedKolName = (name: string, idx: number): string =>
    maskHandles ? `KOL #${idx + 1}` : name;

  return (
    <>
      {activations.map((activation) => (
        <div key={activation.id} className="mb-8 last:mb-0">{(() => {
          const s = activation.summary_json;
          // Bolt wraps the array payloads in an object envelope
          // (`{ series: [...] }`, `{ kols: [...] }`); older manual
          // snapshots stored a bare array. Normalize both shapes so
          // the chart/reduce code always sees a plain array.
          const dailyRaw: any = activation.entries_daily_json;
          const daily: any[] | null = Array.isArray(dailyRaw) ? dailyRaw : (dailyRaw?.series ?? null);
          const byKolRaw: any = activation.entries_by_kol_json;
          const byKol: any[] | null = Array.isArray(byKolRaw) ? byKolRaw : (byKolRaw?.kols ?? null);
          const clicks = activation.clicks_json;
          // Trading activations (Jumper Perps) report USD volume: per-day
          // volume_usd on the daily series and top_traders on the summary.
          const hasDailyVolume = !!daily?.some((d) => num(d.volume_usd) != null);
          const dailyVolume = hasDailyVolume
            ? daily!.map((d) => ({ date: d.date, volume: num(d.volume_usd) ?? 0 }))
            : [];
          // Entry-style series: `entries`, or `registrations` on trading ones.
          const dailyEntries = daily
            ? daily
                .map((d) => ({ date: d.date, entries: num(d.entries) ?? num(d.registrations) }))
                .filter((d) => d.entries != null)
            : [];
          const entriesLabel = daily?.some((d) => num(d.entries) != null) ? 'Entries' : 'Registrations';
          const topTradersRaw: any = s?.top_traders;
          const topTraders: any[] = Array.isArray(topTradersRaw) ? topTradersRaw : (topTradersRaw?.traders ?? []);
          // Prize structure, as the competition site shows it: the top-10 pool
          // with its per-rank split, and the random draw.
          const prizes: any = s?.prizes ?? s?.prize_breakdown ?? null;
          const split: number[] = Array.isArray(prizes?.top10_split) ? prizes.top10_split : [];
          const prizeFor = (t: any, rank: number): number | null =>
            num(t.prize_usd) ?? num(t.prize) ?? (split.length ? num(split[rank - 1]) : null);
          const showPrizeCol = topTraders.some((t, i) => prizeFor(t, num(t.rank) ?? i + 1) != null);
          const rankChange = (t: any): number | null => num(t.rank_change) ?? num(t.rank_delta);
          const winnersRaw: any = s?.winners;
          const winners: any[] = Array.isArray(winnersRaw) ? winnersRaw : (winnersRaw?.winners ?? []);
          const countdown = (num(s?.total_volume_usd) != null || topTraders.length > 0)
            ? closesIn(activation.end_date, activation.status) : null;
          const ugc = activation.ugc_json;

          // Build per-KOL labels with showcase masking applied. Look up the
          // campaign_kol by kol_id when the snapshot provides it; fall back
          // to the activation API's `handle`, then a legacy `label`.
          const labelForKol = (entry: { kol_id?: string; label?: string; handle?: string }, idx: number): string => {
            if (entry.kol_id) {
              const match = kols.find(k => k.id === entry.kol_id);
              if (match) return maskedKolName(match.name, idx);
            }
            return maskHandles ? `KOL #${idx + 1}` : (entry.handle || entry.label || `KOL #${idx + 1}`);
          };

          const totalEntries = byKol ? byKol.reduce((sum, e) => sum + (e.entries || 0), 0) : 0;
          const sortedByKol = byKol
            ? [...byKol].sort((a, b) => (b.entries || 0) - (a.entries || 0))
            : [];

          return (
            <div className="mb-6 border border-brand/20 rounded-xl overflow-hidden bg-gradient-to-br from-brand/[0.03] to-transparent">
              {/* ─── Activation Hero ───────────────────── */}
              <div className="p-6 border-b border-brand/15 bg-white">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] uppercase tracking-[0.18em] font-semibold text-brand mb-1">Activation Results</p>
                    <h3 className="text-2xl font-bold text-ink-warm-900">
                      {activation.activation_name || 'Live Activation'}
                    </h3>
                    <div className="flex items-center gap-3 mt-1.5 text-sm text-ink-warm-700 flex-wrap">
                      {activation.activation_type && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-brand/10 text-brand">
                          {prettify(activation.activation_type)}
                        </span>
                      )}
                      {activation.start_date && activation.end_date && (
                        <span>
                          {formatDate(activation.start_date)} – {formatDate(activation.end_date)}
                        </span>
                      )}
                      {s?.target_market && (
                        <span className="text-ink-warm-500">· {s.target_market}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap justify-end">
                  {showPortalState && activation.show_on_portal === false && (
                    <StatusBadge tone="warning">Not on client portal</StatusBadge>
                  )}
                  {countdown && (
                    <StatusBadge tone="neutral">Closes in {countdown}</StatusBadge>
                  )}
                  {activation.status && (
                    <span className={`px-3 py-1 rounded-full text-xs font-medium ${getStatusBadge(activation.status)}`}>
                      {/* Title-case the lowercase DB status ("active",
                          "completed", "in_progress") so the badge reads cleanly. */}
                      {activation.status
                        .replace(/[_-]/g, ' ')
                        .split(' ')
                        .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
                        .join(' ')}
                    </span>
                  )}
                  </div>
                </div>
              </div>

              <div className="p-6 space-y-6">
                {/* ─── Prize structure (trading competitions) ─── */}
                {prizes && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {prizeLabel(s?.prize_pool) && (
                      <div className="bg-white border border-cream-200 rounded-lg p-3">
                        <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-1">Total Prize</p>
                        <p className="text-xl font-bold text-ink-warm-900 tabular-nums">{prizeLabel(s?.prize_pool)}</p>
                      </div>
                    )}
                    {num(prizes.top10_pool_usd) != null && (
                      <div className="bg-white border border-cream-200 rounded-lg p-3">
                        <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-1">Volume Top 10</p>
                        <p className="text-xl font-bold text-ink-warm-900 tabular-nums">{formatUsdFull(num(prizes.top10_pool_usd)!)}</p>
                        {split.length > 0 && <p className="text-[10px] text-ink-warm-500 mt-0.5">1st {formatUsdFull(split[0])}</p>}
                      </div>
                    )}
                    {num(prizes.draw_winners) != null && num(prizes.draw_prize_usd) != null && (
                      <div className="bg-white border border-cream-200 rounded-lg p-3">
                        <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-1">Random Draw</p>
                        <p className="text-xl font-bold text-ink-warm-900 tabular-nums">{num(prizes.draw_winners)} × {formatUsdFull(num(prizes.draw_prize_usd)!)}</p>
                        {num(prizes.draw_min_volume_usd) != null && (
                          <p className="text-[10px] text-ink-warm-500 mt-0.5">Wallets with {formatUsd(num(prizes.draw_min_volume_usd))}+ volume</p>
                        )}
                      </div>
                    )}
                    {(prizes.draw_date || prizes.payout_by) && (
                      <div className="bg-white border border-cream-200 rounded-lg p-3">
                        <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-1">Draw &amp; Payout</p>
                        <p className="text-sm font-semibold text-ink-warm-900 tabular-nums">
                          {prizes.draw_date ? `Draw ${formatDate(prizes.draw_date)}` : ''}
                        </p>
                        {prizes.payout_by && <p className="text-[10px] text-ink-warm-500 mt-0.5">Paid by {formatDate(prizes.payout_by)} · USDC</p>}
                      </div>
                    )}
                  </div>
                )}

                {/* ─── KPI cards — each renders only if its key exists. ─── */}
                {s && (() => {
                  const cards: Array<{ key: string; label: string; value: any; money?: boolean }> = [
                    { key: 'total_volume_usd',  label: 'Total Volume',        value: num(s.total_volume_usd), money: true },
                    { key: 'traders_with_volume', label: 'Active Traders',    value: num(s.traders_with_volume) },
                    { key: 'draw_eligible_wallets', label: 'Draw Eligible',   value: num(s.draw_eligible_wallets) },
                    { key: 'total_entries',     label: 'Total Entries',       value: s.total_entries },
                    { key: 'unique_participants', label: 'Unique Participants', value: s.unique_participants },
                    { key: 'kols_activated',    label: 'KOLs Activated',      value: s.kols_activated },
                    { key: 'wallets_registered',label: 'Wallets Registered',  value: s.wallets_registered },
                    { key: 'cards_minted',      label: 'Cards Minted',        value: s.cards_minted },
                    { key: 'frames_created',    label: 'Frames Created',      value: s.frames_created },
                  ].filter(c => typeof c.value === 'number');

                  if (cards.length === 0) return null;
                  return (
                    <div className={`grid grid-cols-2 md:grid-cols-3 gap-3 ${cards.length <= 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-6'}`}>
                      {cards.map(c => (
                        <div key={c.key} className="bg-white border border-cream-200 rounded-lg p-3">
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-1">{c.label}</p>
                          <p className="text-2xl font-bold text-ink-warm-900 tabular-nums">{c.money ? formatUsd(c.value) : formatNum(c.value)}</p>
                          {s.context_sublabels?.[c.key] && (
                            <p className="text-[10px] text-ink-warm-500 mt-0.5">{s.context_sublabels[c.key]}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })()}

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* ─── Daily entries chart ──────────── */}
                  {/* ─── Daily volume chart (trading activations) ── */}
                  {hasDailyVolume && (
                    <div className="bg-white border border-cream-200 rounded-lg p-4">
                      <p className="text-sm font-semibold text-ink-warm-900 mb-3">Daily Volume</p>
                      <div className="h-56">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={dailyVolume} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                            <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: 'var(--ink-faint)' }} tickFormatter={dayTick} />
                            <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: 'var(--ink-faint)' }} tickFormatter={(v: number) => formatUsd(v)} width={56} />
                            <Tooltip
                              contentStyle={{ backgroundColor: 'var(--surface)', border: '1px solid var(--hairline)', borderRadius: '8px', fontSize: '12px' }}
                              formatter={(value: number) => [formatUsdFull(value), 'Volume']}
                              labelFormatter={(d: string) => formatDate(d) || d}
                            />
                            <Bar dataKey="volume" fill="rgb(var(--c-brand))" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {dailyEntries.length > 0 && (
                    <div className="bg-white border border-cream-200 rounded-lg p-4">
                      <p className="text-sm font-semibold text-ink-warm-900 mb-3">Daily {entriesLabel}</p>
                      <div className="h-56">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={dailyEntries} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                            <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: 'var(--ink-faint)' }} tickFormatter={dayTick} />
                            <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: 'var(--ink-faint)' }} />
                            <Tooltip
                              contentStyle={{ backgroundColor: 'var(--surface)', border: '1px solid #e2e8f0', borderRadius: '8px', fontSize: '12px' }}
                              formatter={(value: number) => [value.toLocaleString(), entriesLabel]}
                              labelFormatter={(d: string) => formatDate(d) || d}
                            />
                            <Bar dataKey="entries" fill="rgb(var(--c-brand))" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {/* ─── Entries by KOL channel donut ── */}
                  {byKol && byKol.length > 0 && (
                    <div className="bg-white border border-cream-200 rounded-lg p-4">
                      <p className="text-sm font-semibold text-ink-warm-900 mb-3">Entries by KOL Channel</p>
                      <div className="h-56">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={sortedByKol.map((e, idx) => ({
                                name: labelForKol(e, idx),
                                value: e.entries,
                              }))}
                              dataKey="value"
                              innerRadius={50}
                              outerRadius={80}
                              paddingAngle={2}
                            >
                              {sortedByKol.map((_, idx) => (
                                <Cell key={idx} fill={PIE[idx % PIE.length]} />
                              ))}
                            </Pie>
                            <Tooltip
                              contentStyle={{ backgroundColor: 'var(--surface)', border: '1px solid #e2e8f0', borderRadius: '8px', fontSize: '12px' }}
                              formatter={(value: number, name: string) => [value.toLocaleString(), name]}
                            />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                </div>

                {/* ─── Top traders (trading activations) ─── */}
                {topTraders.length > 0 && (
                  <div className="bg-white border border-cream-200 rounded-lg overflow-hidden">
                    <div className="px-4 py-3 border-b border-cream-100 bg-cream-50/60">
                      <p className="text-sm font-semibold text-ink-warm-900">Leaderboard</p>
                      <p className="text-[11px] text-ink-warm-500 mt-0.5">
                        Top {topTraders.length} by trading volume · provisional until the final review
                        {num(s?.draw_eligible_wallets) != null && <> · {num(s?.draw_eligible_wallets)} wallet{num(s?.draw_eligible_wallets) === 1 ? '' : 's'} eligible for the draw</>}
                      </p>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-cream-50 text-[10px] uppercase tracking-wider text-ink-warm-500">
                          <tr>
                            <th className="text-left py-2 px-4 w-12">#</th>
                            <th className="text-left py-2 px-4">Wallet</th>
                            <th className="text-right py-2 px-4 w-32">Volume</th>
                            {showPrizeCol && <th className="text-right py-2 px-4 w-24">Prize</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {topTraders.map((t, idx) => {
                            const wallet = t.short_address || t.address || t.wallet || '—';
                            const vol = num(t.volume_usd);
                            const rank = num(t.rank) ?? idx + 1;
                            const delta = rankChange(t);
                            const prize = prizeFor(t, rank);
                            return (
                              <tr key={`${wallet}-${idx}`} className="border-t border-cream-100">
                                <td className="py-2 px-4 text-ink-warm-500 tabular-nums whitespace-nowrap">
                                  {rank}
                                  {delta != null && delta !== 0 && (
                                    <span className={`ml-1.5 text-[10px] ${delta > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                      {delta > 0 ? '▲' : '▼'}{Math.abs(delta)}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-4 font-mono text-xs text-ink-warm-900">{wallet}</td>
                                <td className="py-2 px-4 text-right tabular-nums text-ink-warm-900 font-medium">{vol == null ? '—' : formatUsdFull(vol)}</td>
                                {showPrizeCol && (
                                  <td className="py-2 px-4 text-right tabular-nums text-brand font-medium">{prize == null ? '—' : formatUsdFull(prize)}</td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* ─── Winners (after the draw) ─── */}
                {winners.length > 0 && (
                  <div className="bg-white border border-cream-200 rounded-lg overflow-hidden">
                    <div className="px-4 py-3 border-b border-cream-100 bg-cream-50/60">
                      <p className="text-sm font-semibold text-ink-warm-900">Winners</p>
                      <p className="text-[11px] text-ink-warm-500 mt-0.5">{winners.length} wallets · paid in USDC</p>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-cream-50 text-[10px] uppercase tracking-wider text-ink-warm-500">
                          <tr>
                            <th className="text-left py-2 px-4">Wallet</th>
                            <th className="text-left py-2 px-4 w-32">Prize type</th>
                            <th className="text-right py-2 px-4 w-24">Prize</th>
                            <th className="text-right py-2 px-4 w-24">Payout</th>
                          </tr>
                        </thead>
                        <tbody>
                          {winners.map((w, idx) => {
                            const wallet = w.short_address || w.address || w.wallet || '—';
                            const cat = String(w.category || '').toLowerCase();
                            const tx: string | null = typeof w.tx_url === "string" && /^https:\/\//.test(w.tx_url) ? w.tx_url : null;
                            return (
                              <tr key={`${wallet}-${idx}`} className="border-t border-cream-100">
                                <td className="py-2 px-4 font-mono text-xs text-ink-warm-900">{wallet}</td>
                                <td className="py-2 px-4 text-xs text-ink-warm-700">
                                  {cat === 'draw' ? 'Random draw' : cat ? `Top 10${num(w.rank) != null ? ` · #${num(w.rank)}` : ''}` : '—'}
                                </td>
                                <td className="py-2 px-4 text-right tabular-nums text-ink-warm-900 font-medium">{num(w.prize_usd) == null ? '—' : formatUsdFull(num(w.prize_usd)!)}</td>
                                <td className="py-2 px-4 text-right">
                                  {tx ? (
                                    <a href={tx} target="_blank" rel="noopener noreferrer" className="inline-flex items-center text-brand hover:text-brand/80 text-xs">
                                      Tx <ExternalLink className="h-3 w-3 ml-0.5" />
                                    </a>
                                  ) : <span className="text-xs text-ink-warm-400">{w.tx_hash ? 'Sent' : 'Pending'}</span>}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* ─── KOL performance breakdown ──────── */}
                {byKol && byKol.length > 0 && (
                  <div className="bg-white border border-cream-200 rounded-lg overflow-hidden">
                    <div className="px-4 py-3 border-b border-cream-100 bg-cream-50/60">
                      <p className="text-sm font-semibold text-ink-warm-900">KOL Performance</p>
                      <p className="text-[11px] text-ink-warm-500 mt-0.5">Ranked by entries · share-of-pie shown below name.</p>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-cream-50 text-[10px] uppercase tracking-wider text-ink-warm-500">
                          <tr>
                            <th className="text-left py-2 px-4 w-12">#</th>
                            <th className="text-left py-2 px-4">KOL</th>
                            <th className="text-right py-2 px-4 w-24">Entries</th>
                            <th className="text-left py-2 px-4 w-[30%]">Share</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sortedByKol.map((e, idx) => {
                            const sharePct = totalEntries > 0 ? (e.entries / totalEntries) * 100 : 0;
                            return (
                              <tr key={`${e.kol_id || e.label || idx}`} className="border-t border-cream-100">
                                <td className="py-2 px-4 text-ink-warm-500 tabular-nums">{idx + 1}</td>
                                <td className="py-2 px-4 font-medium text-ink-warm-900 truncate">{labelForKol(e, idx)}</td>
                                <td className="py-2 px-4 text-right tabular-nums text-ink-warm-900 font-medium">{formatNum(e.entries)}</td>
                                <td className="py-2 px-4">
                                  <div className="flex items-center gap-2">
                                    <div className="flex-1 h-1.5 rounded-full bg-cream-100 overflow-hidden">
                                      <div className="h-full bg-brand" style={{ width: `${Math.max(2, Math.min(100, sharePct))}%` }} />
                                    </div>
                                    <span className="text-[11px] text-ink-warm-500 tabular-nums w-12 text-right">{sharePct.toFixed(1)}%</span>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* ─── Ecosystem engagement ─────────── */}
                  {!!(clicks && (clicks.by_protocol?.length || clicks.by_source?.length || clicks.total_referrals)) && (
                    <div className="bg-white border border-cream-200 rounded-lg p-4 space-y-3">
                      <p className="text-sm font-semibold text-ink-warm-900">Ecosystem Engagement</p>
                      {typeof clicks.total_referrals === 'number' && (
                        <div className="flex items-baseline gap-1.5">
                          <span className="text-2xl font-bold text-ink-warm-900 tabular-nums">{formatNum(clicks.total_referrals)}</span>
                          <span className="text-xs text-ink-warm-500">total referrals</span>
                        </div>
                      )}
                      {clicks.by_protocol && clicks.by_protocol.length > 0 && (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-1.5">dApp clicks by protocol</p>
                          <ul className="space-y-1.5">
                            {clicks.by_protocol.map((p: any, idx: number) => (
                              <li key={p.protocol + idx} className="flex items-center justify-between text-xs">
                                <span className="text-ink-warm-700">{prettify(p.protocol)}</span>
                                <span className="font-medium text-ink-warm-900 tabular-nums">{formatNum(p.clicks)}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {clicks.by_source && clicks.by_source.length > 0 && (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-1.5">By source</p>
                          <ul className="space-y-1.5">
                            {clicks.by_source.map((p: any, idx: number) => (
                              <li key={p.source + idx} className="flex items-center justify-between text-xs">
                                <span className="text-ink-warm-700">{prettify(p.source)}</span>
                                <span className="font-medium text-ink-warm-900 tabular-nums">{formatNum(p.clicks)}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ─── Points and prizes ────────────── */}
                  {s && !prizes && (prizeLabel(s.prize_pool) || s.draw_structure || s.points_by_source) && (
                    <div className="bg-white border border-cream-200 rounded-lg p-4 space-y-3">
                      <p className="text-sm font-semibold text-ink-warm-900">Points & Prizes</p>
                      {prizeLabel(s.prize_pool) && (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500">Prize pool</p>
                          <p className="text-xl font-bold text-ink-warm-900 tabular-nums">{prizeLabel(s.prize_pool)}</p>
                        </div>
                      )}
                      {typeof s.draw_structure === 'string' && s.draw_structure && (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-0.5">Draw structure</p>
                          <p className="text-xs text-ink-warm-700">{s.draw_structure}</p>
                        </div>
                      )}
                      {Array.isArray(s.points_by_source) && s.points_by_source.length > 0 && (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-1.5">Points by source</p>
                          <ul className="space-y-1.5">
                            {s.points_by_source.map((p: any, idx: number) => (
                              <li key={p.source + idx} className="flex items-center justify-between text-xs">
                                <span className="text-ink-warm-700">{prettify(p.source)}</span>
                                <span className="font-medium text-ink-warm-900 tabular-nums">{formatNum(p.points)}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* ─── UGC performance ──────────────── */}
                {ugc && (ugc.posts_approved || ugc.creators || ugc.views || ugc.top_post) && (
                  <div className="bg-white border border-cream-200 rounded-lg p-4">
                    <p className="text-sm font-semibold text-ink-warm-900 mb-3">UGC Performance</p>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                      {typeof ugc.posts_approved === 'number' && (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500">Posts Approved</p>
                          <p className="text-lg font-bold text-ink-warm-900 tabular-nums">{formatNum(ugc.posts_approved)}</p>
                        </div>
                      )}
                      {typeof ugc.creators === 'number' && (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500">Creators</p>
                          <p className="text-lg font-bold text-ink-warm-900 tabular-nums">{formatNum(ugc.creators)}</p>
                        </div>
                      )}
                      {typeof ugc.approval_rate === 'number' && (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500">Approval Rate</p>
                          <p className="text-lg font-bold text-ink-warm-900 tabular-nums">{(ugc.approval_rate * 100).toFixed(1)}%</p>
                        </div>
                      )}
                      {typeof ugc.views === 'number' && (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-ink-warm-500">Views</p>
                          <p className="text-lg font-bold text-ink-warm-900 tabular-nums">{formatNum(ugc.views)}</p>
                        </div>
                      )}
                    </div>
                    {ugc.top_post && (
                      <div className="border-t border-cream-100 pt-3">
                        <p className="text-[10px] uppercase tracking-wider text-ink-warm-500 mb-1.5">Top Post</p>
                        <div className="flex items-start gap-3">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-ink-warm-900">
                              {maskHandles ? 'Top creator' : (ugc.top_post.creator_label || 'Creator')}
                            </p>
                            {ugc.top_post.snippet && (
                              <p className="text-xs text-ink-warm-700 italic mt-0.5 line-clamp-3">&ldquo;{ugc.top_post.snippet}&rdquo;</p>
                            )}
                            <div className="flex items-center gap-3 mt-1.5 text-[11px] text-ink-warm-500 tabular-nums">
                              {typeof ugc.top_post.views === 'number' && <span>{formatNum(ugc.top_post.views)} views</span>}
                              {typeof ugc.top_post.likes === 'number' && <span>{formatNum(ugc.top_post.likes)} reactions</span>}
                            </div>
                          </div>
                          {!maskHandles && ugc.top_post.link && (
                            <a href={ugc.top_post.link} target="_blank" rel="noopener noreferrer" className="text-brand hover:text-brand/80 shrink-0">
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })()}</div>
      ))}
    </>
  );
}

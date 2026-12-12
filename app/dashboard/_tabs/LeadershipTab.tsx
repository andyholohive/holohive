'use client';

/**
 * Leadership tab (Week View spec v19 §8, Leadership Dashboard Mock v3).
 * Jdot, Yano and Andy only: the page hides the tab for everyone else and
 * /api/dashboard/v2/internal + /renewals-pipeline return 403.
 *
 * Sections, in mock order:
 *   01 KPIs                  · /api/dashboard/v2/internal
 *   02 Scorecards            · the Week view (one formula for everyone)
 *   03 Workload              · /api/dashboard/v2/internal
 *   04 Clients and renewals  · /renewals-pipeline + Client Health leftovers
 *                              (portal visits, health badge) from /client
 *   05 Pipeline              · /renewals-pipeline
 *
 * Not carried over (Jdot, 12/04/2026): My Work's In Progress count and
 * Recently Completed, the Q4 Overdue list, the Initiatives card, Recent
 * Call Notes, per-client and total content delivered, and Client Health's
 * Approved column. The health badge is carried as it is; nobody relies on it.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { KpiCard } from '@/components/ui/kpi-card';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge, type BadgeTone } from '@/components/ui/status-badge';
import { SectionHeader } from '@/components/ui/section-header';
import { CardHeaderEditorial } from '@/components/ui/card-header-editorial';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDate } from '@/lib/dateFormat';
import type { Scorecard } from '@/lib/weekView';
import {
  AlertCircle, Building2, Calendar, CheckCircle2, Clock, Compass, DollarSign, Flame, Handshake, Heart,
  ListTodo, Target, TrendingUp, Users,
} from 'lucide-react';

type Tone3 = 'red' | 'amber' | 'green';

type KpiSet = {
  openTasks: number; overdueTasks: number; completedThisWeek: number; completionRate: number;
  openTasksDelta: number; overdueDelta: number; completedThisWeekDelta: number; completionRateDelta: number;
};
type InternalPayload = {
  kpis: KpiSet & { lastWeek: KpiSet };
  workload: Array<{ id: string | null; name: string; open: number; overdue: number; completed: number }>;
};
type RenewalsPayload = {
  thresholds: { renewal_red_days: number; renewal_amber_days: number };
  retention: { clientRetentionPct: number; activeClients: number; pausedClients: number; churnedClients: number; avgEngagementWeeks: number };
  renewals: {
    all: Array<{
      id: string; name: string; engagement_start_date: string | null; engagement_end_date: string | null;
      renewal_anchor: string | null; weekNumber: number | null; tone: Tone3; daysLeft: number | null;
    }>;
    countsByTone: { red: number; amber: number; green: number };
  };
  pipeline: {
    totalOpenValue: number; totalOpenCount: number;
    countByStage: Array<{ stage: string; count: number; totalValue: number }>;
    activeStages: { count: number; totalValue: number };
  };
};
type ClientPayload = {
  clientHealth: Array<{ id: string; extVisitsLast7d: number; healthTone: Tone3; fudAlert?: boolean }>;
};
export type ScorecardData = { weekOf: string; today: string; cards: Scorecard[] } | null;

const TH = 'py-2.5 px-5 text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-warm-500';
const RENEWAL_BADGE: Record<Tone3, BadgeTone> = { red: 'danger', amber: 'warning', green: 'success' };
const RENEWAL_LABEL: Record<Tone3, string> = { red: 'Critical', amber: 'Soon', green: 'Healthy' };
const HEALTH_BADGE: Record<Tone3, BadgeTone> = { green: 'success', amber: 'warning', red: 'danger' };
const HEALTH_LABEL: Record<Tone3, string> = { green: 'Healthy', amber: 'Needs attention', red: 'At risk' };
const SHOWN_STAGES = 7;

const money = (n: number) =>
  n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `$${(n / 1_000).toFixed(0)}K` : `$${Number(n).toLocaleString('en-US')}`;
const stageLabel = (s: string) => s.replace(/_/g, ' ').replace(/\bv2\b/i, 'V2').replace(/^\w/, c => c.toUpperCase());

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(res.status === 403 ? 'Leadership only' : `HTTP ${res.status}`);
  return res.json();
}

function Scorecards({ data }: { data: ScorecardData }) {
  if (!data) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-32 rounded-xl" />)}
      </div>
    );
  }
  if (data.cards.length === 0) {
    return <EmptyState icon={Target} title="No scorecards yet" description="Nobody has a station or one-off task due this week." />;
  }
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {data.cards.map(c => (
          <div key={c.userId} className="rounded-xl border border-cream-200 bg-surface p-4 space-y-1">
            <div className="text-sm font-semibold text-ink-warm-900">{c.name}</div>
            <div className={`text-2xl font-bold tabular-nums ${c.pct == null ? 'text-ink-warm-400' : c.pct < 80 ? 'text-rose-600' : 'text-ink-warm-900'}`}>
              {c.pct == null ? '–' : `${c.pct}%`}
            </div>
            <div className="text-[11.5px] text-ink-warm-600">{c.due ? `${c.onTime} of ${c.due} due so far, done on time` : 'Nothing due yet this week'}</div>
            {c.missed.length > 0 && <div className="text-[11.5px] text-rose-600">Missed: {c.missed.slice(0, 3).join('; ')}{c.missed.length > 3 ? ` +${c.missed.length - 3}` : ''}</div>}
            {c.nextDue && <div className="text-[11.5px] text-ink-warm-500">Next due: {c.nextDue.replace(/(\d{4}-\d{2}-\d{2})$/, (d) => formatDate(d + 'T00:00:00'))}</div>}
          </div>
        ))}
      </div>
      <p className="text-[11.5px] text-ink-warm-500">
        One formula for everyone: stations and one-off tasks assigned to the person and done on time, out of all that were due.
        Posts is never counted. Jdot has no scorecard. Week of {formatDate(data.weekOf + 'T00:00:00')}, so far.
      </p>
    </div>
  );
}

function TableSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <Card className="border-cream-200 overflow-hidden p-4 space-y-3">
      <Skeleton className="h-4 w-40" />
      {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-8" />)}
    </Card>
  );
}

export default function LeadershipTab({ scorecards }: { scorecards: ScorecardData }) {
  const [internal, setInternal] = useState<InternalPayload | null>(null);
  const [renewals, setRenewals] = useState<RenewalsPayload | null>(null);
  const [clients, setClients] = useState<ClientPayload | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [period, setPeriod] = useState<'this' | 'last'>('this');
  const [allStages, setAllStages] = useState(false);

  useEffect(() => {
    let live = true;
    const run = <T,>(key: string, url: string, set: (v: T) => void) =>
      getJson<T>(url).then(v => live && set(v)).catch((e: Error) => live && setErrors(p => ({ ...p, [key]: e.message })));
    void run<InternalPayload>('internal', '/api/dashboard/v2/internal', setInternal);
    void run<RenewalsPayload>('renewals', '/api/dashboard/v2/renewals-pipeline', setRenewals);
    void run<ClientPayload>('client', '/api/dashboard/v2/client', setClients);
    return () => { live = false; };
  }, []);

  const k: KpiSet | null = internal ? (period === 'last' ? internal.kpis.lastWeek : internal.kpis) : null;
  const health = new Map((clients?.clientHealth ?? []).map(c => [c.id, c]));
  const stages = renewals?.pipeline.countByStage ?? [];
  const stageCount = (name: string) => stages.find(s => s.stage === name)?.count ?? 0;
  const v2Contract = stages.filter(s => /^v2_contract/.test(s.stage)).reduce((n, s) => n + s.count, 0);

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center rounded-md border border-cream-200 p-0.5">
          {(['this', 'last'] as const).map(p => (
            <button
              key={p} type="button" onClick={() => setPeriod(p)}
              className={`h-8 px-3 rounded text-xs font-medium ${period === p ? 'bg-ink-warm-900 text-cream-50' : 'text-ink-warm-600 hover:bg-cream-100'}`}
            >{p === 'this' ? 'This week' : 'Last week'}</button>
          ))}
        </div>
        <span className="text-[11.5px] text-ink-warm-500">Visible to Jdot, Yano and Andy only</span>
      </div>

      {/* 01 · KPIs */}
      <div className="space-y-4">
        <SectionHeader label="Team" dot="sky" counter="01 · KPIs · from Internal Success" first />
        {errors.internal ? (
          <EmptyState icon={AlertCircle} title="Couldn't load team KPIs" description={errors.internal} />
        ) : !k ? (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <KpiCard icon={ListTodo} label="Active tasks" value={k.openTasks} sub={period === 'last' ? 'open · at week start' : 'open · all clients'} accent="sky" topAccent trend={{ delta: k.openTasksDelta, upIsGood: false }} />
            <KpiCard icon={AlertCircle} label="Overdue" value={k.overdueTasks} sub="past due" accent="rose" topAccent trend={{ delta: k.overdueDelta, upIsGood: false }} />
            <KpiCard icon={CheckCircle2} label="Completed (7d)" value={k.completedThisWeek} sub={period === 'last' ? 'last week' : 'this week'} accent="emerald" topAccent trend={{ delta: k.completedThisWeekDelta, upIsGood: true }} />
            <KpiCard
              icon={Compass} label="Completion rate (7d)" value={`${k.completionRate}%`} sub="completed / total" accent="brand" topAccent
              trend={{ delta: k.completionRateDelta, upIsGood: true, label: `${k.completionRateDelta > 0 ? '+' : ''}${k.completionRateDelta}pp` }}
            />
          </div>
        )}
      </div>

      {/* 02 · Scorecards */}
      <div className="space-y-4">
        <SectionHeader label="Scorecards" dot="brand" counter="02 · Done on time ÷ due · stations + one-offs · everyone" />
        {period === 'last' && <p className="text-[11.5px] text-ink-warm-500">Scorecards follow the week picked on This Week.</p>}
        <Scorecards data={scorecards} />
      </div>

      {/* 03 · Workload */}
      <div className="space-y-4">
        <SectionHeader label="Workload" dot="sky" counter="03 · Open tasks per teammate · from Internal Success" />
        {errors.internal ? null : !internal ? <TableSkeleton rows={5} /> : internal.workload.length === 0 ? (
          <EmptyState icon={ListTodo} title="No open tasks" description="Everyone's clear." />
        ) : (
          <Card className="border-cream-200 overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow className="bg-cream-50/80 hover:bg-cream-50/80">
                  <TableHead className={TH}>Teammate</TableHead>
                  <TableHead className={`${TH} text-right`}>To do</TableHead>
                  <TableHead className={`${TH} text-right`}>Overdue</TableHead>
                  <TableHead className={`${TH} text-right`}>Completed (7d)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {internal.workload.map(w => (
                  <TableRow key={w.id ?? w.name} className="border-cream-100">
                    <TableCell className="py-3 px-5 font-medium text-ink-warm-900">{w.name}</TableCell>
                    <TableCell className="py-3 px-5 text-right tabular-nums">{w.open}</TableCell>
                    <TableCell className={`py-3 px-5 text-right tabular-nums ${w.overdue > 0 ? 'text-rose-600 font-semibold' : 'text-ink-warm-700'}`}>{w.overdue}</TableCell>
                    <TableCell className="py-3 px-5 text-right tabular-nums text-ink-warm-700">{w.completed}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}
      </div>

      {/* 04 · Clients and renewals */}
      <div className="space-y-4">
        <SectionHeader label="Clients and renewals" dot="rose" counter="04 · Renewals queue + Client Health leftovers" />
        {errors.renewals ? (
          <EmptyState icon={AlertCircle} title="Couldn't load renewals" description={errors.renewals} />
        ) : !renewals ? (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
            </div>
            <TableSkeleton rows={5} />
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <KpiCard icon={AlertCircle} label="Renewal: red" value={renewals.renewals.countsByTone.red} sub={`within ${renewals.thresholds.renewal_red_days}d`} accent="rose" topAccent />
              <KpiCard icon={Calendar} label="Renewal: amber" value={renewals.renewals.countsByTone.amber} sub={`within ${renewals.thresholds.renewal_amber_days}d`} accent="amber" topAccent />
              <KpiCard
                icon={Heart} label="Client retention" value={`${renewals.retention.clientRetentionPct}%`}
                sub={`${renewals.retention.activeClients} active / ${renewals.retention.churnedClients} churned`} accent="emerald" topAccent
              />
              <KpiCard
                icon={Clock} label="Average engagement"
                value={`${renewals.retention.avgEngagementWeeks} week${renewals.retention.avgEngagementWeeks === 1 ? '' : 's'}`}
                sub={`across ${renewals.retention.activeClients} active clients`} accent="brand" topAccent
              />
            </div>
            <Card className="border-cream-200 overflow-hidden">
              <CardHeaderEditorial
                icon={Calendar}
                title="Renewals Queue"
                subtitle={`${renewals.renewals.all.length} with end dates · sorted by urgency · visits and health moved here from Client Health`}
              />
              {renewals.renewals.all.length === 0 ? (
                <div className="p-8"><EmptyState icon={Calendar} title="No upcoming renewals" description="No standard client has an end date set." /></div>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-cream-50/80 hover:bg-cream-50/80">
                        <TableHead className={TH}>Client</TableHead>
                        <TableHead className={`${TH} text-right`}>Week</TableHead>
                        <TableHead className={TH}>Started</TableHead>
                        <TableHead className={TH}>Ends</TableHead>
                        <TableHead className={`${TH} text-right`}>Days left</TableHead>
                        <TableHead className={TH}>Tone</TableHead>
                        <TableHead className={`${TH} text-right`}>Portal visits (7d)</TableHead>
                        <TableHead className={TH}>Health</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {renewals.renewals.all.map(r => {
                        const h = health.get(r.id);
                        return (
                          <TableRow key={r.id} className="border-cream-100">
                            <TableCell className="py-3 px-5">
                              <Link href={`/clients/${r.id}`} className="font-medium text-ink-warm-900 hover:text-brand transition-colors">{r.name}</Link>
                              {h?.fudAlert && (
                                <span className="ml-2 inline-flex align-middle">
                                  <StatusBadge tone="danger" size="sm"><Flame className="h-3 w-3 mr-0.5" />FUD spike</StatusBadge>
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="py-3 px-5 text-right tabular-nums text-ink-warm-700">{r.weekNumber != null ? `W${r.weekNumber}` : '–'}</TableCell>
                            <TableCell className="py-3 px-5 text-sm text-ink-warm-700">{r.engagement_start_date ? formatDate(r.engagement_start_date) : '–'}</TableCell>
                            <TableCell className="py-3 px-5 text-sm text-ink-warm-700">{formatDate(r.renewal_anchor ?? r.engagement_end_date)}</TableCell>
                            <TableCell className={`py-3 px-5 text-right tabular-nums ${r.tone === 'red' ? 'text-rose-600 font-semibold' : r.tone === 'amber' ? 'text-amber-700 font-medium' : 'text-ink-warm-700'}`}>
                              {r.daysLeft != null ? `${r.daysLeft}d` : '–'}
                            </TableCell>
                            <TableCell className="py-3 px-5">
                              <StatusBadge tone={RENEWAL_BADGE[r.tone]} size="sm">{RENEWAL_LABEL[r.tone]}</StatusBadge>
                            </TableCell>
                            <TableCell className="py-3 px-5 text-right tabular-nums text-ink-warm-700">{h ? h.extVisitsLast7d : '–'}</TableCell>
                            <TableCell className="py-3 px-5">
                              {h ? <StatusBadge tone={HEALTH_BADGE[h.healthTone]} size="sm">{HEALTH_LABEL[h.healthTone]}</StatusBadge> : <span className="text-ink-warm-400">–</span>}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Card>
          </>
        )}
      </div>

      {/* 05 · Pipeline */}
      <div className="space-y-4">
        <SectionHeader label="Pipeline" dot="violet" counter="05 · From Renewals & Pipeline" />
        {errors.renewals ? null : !renewals ? (
          <>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
            </div>
            <TableSkeleton rows={6} />
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              <KpiCard icon={Building2} label="Active pipeline" value={renewals.pipeline.activeStages.count} sub={`${money(renewals.pipeline.activeStages.totalValue)} value`} accent="brand" topAccent />
              <KpiCard icon={DollarSign} label="Total open" value={money(renewals.pipeline.totalOpenValue)} sub={`${renewals.pipeline.totalOpenCount} opps`} accent="sky" topAccent />
              <KpiCard icon={Users} label="Warm" value={stageCount('warm')} sub={`${money(stages.find(s => s.stage === 'warm')?.totalValue ?? 0)} value`} accent="amber" topAccent />
              <KpiCard icon={Target} label="Deal qualified" value={stageCount('deal_qualified')} sub="open opps" accent="purple" topAccent />
              <KpiCard icon={Handshake} label="Negotiation" value={stageCount('negotiation')} sub="open opps" accent="purple" topAccent />
              <KpiCard
                icon={CheckCircle2} label="Contract" value={stageCount('contract')}
                sub={v2Contract > 0 ? `open opps · plus ${v2Contract} in V2 Contract` : 'open opps'} accent="emerald" topAccent
              />
            </div>
            <Card className="border-cream-200 overflow-hidden">
              <CardHeaderEditorial
                icon={TrendingUp}
                title="Pipeline by Stage"
                subtitle="Open opportunities · live"
                action={<Link href="/crm/sales-pipeline" className="text-xs font-medium text-brand hover:underline">Open CRM →</Link>}
              />
              {stages.length === 0 ? (
                <div className="p-8"><EmptyState icon={TrendingUp} title="No open pipeline" description="Add opportunities in the CRM." /></div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="bg-cream-50/80 hover:bg-cream-50/80">
                      <TableHead className={TH}>Stage</TableHead>
                      <TableHead className={`${TH} text-right`}>Open opps</TableHead>
                      <TableHead className={`${TH} text-right`}>Total value</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(allStages ? stages : stages.slice(0, SHOWN_STAGES)).map(s => (
                      <TableRow key={s.stage} className="border-cream-100">
                        <TableCell className="py-3 px-5 font-medium text-ink-warm-900">{stageLabel(s.stage)}</TableCell>
                        <TableCell className="py-3 px-5 text-right tabular-nums">{s.count}</TableCell>
                        <TableCell className="py-3 px-5 text-right tabular-nums text-ink-warm-700">{s.totalValue > 0 ? money(s.totalValue) : '–'}</TableCell>
                      </TableRow>
                    ))}
                    {stages.length > SHOWN_STAGES && (
                      <TableRow className="border-cream-100 hover:bg-transparent">
                        <TableCell colSpan={3} className="py-2.5 px-5">
                          <button type="button" onClick={() => setAllStages(a => !a)} className="text-xs font-medium text-brand hover:underline">
                            {allStages ? 'Show fewer stages' : `${stages.length - SHOWN_STAGES} more stages`}
                          </button>
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              )}
            </Card>
          </>
        )}
      </div>
    </div>
  );
}

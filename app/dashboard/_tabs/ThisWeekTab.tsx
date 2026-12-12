'use client';

/**
 * This Week (Week View spec v19 §8). One table, one row per client, drawn
 * from station records via /api/week-view. Missed is solid rose and nothing
 * else is; a red dot means "to check". Posts is never on a day: it's the bar
 * in the client's left column.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RequiredAsterisk } from '@/components/ui/required-asterisk';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AllClientsRollupDialog, type RollupMode } from '@/components/campaign/AllClientsRollupDialog';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { useGuestPermissions } from '@/hooks/useGuestPermissions';
import { formatDate } from '@/lib/dateFormat';
import type { WeekItem, WeekRow, WeekView, Scorecard } from '@/lib/weekView';
import {
  CalendarRange, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, ListChecks, Wallet, Check,
} from 'lucide-react';

type Payload = WeekView & { canSeeLeadership: boolean; scorecards: Scorecard[] | null };
type Signals = { contentPostedLast7d: number; activeCampaigns: number; activationsLive: { count: number }; totalExtVisitsLast7d: number };

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const dayLabel = (iso: string) => DOW[(new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7];
const shortDate = (iso: string) => formatDate(iso + 'T00:00:00').slice(0, 5); // mm/dd
const addDays = (iso: string, n: number) => {
  const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};

// ── item chip ───────────────────────────────────────────────────────

function ItemChip({ item, onMark }: { item: WeekItem; onMark: (i: WeekItem) => void }) {
  const edge = item.kind === 'task' ? 'border-l-purple-400' : 'border-l-brand';
  const fill = item.state === 'missed'
    ? 'bg-rose-600 text-white border-rose-600'
    : item.state === 'done'
      ? 'bg-emerald-50 text-ink-warm-600 border-emerald-200'
      : 'bg-surface text-ink-warm-900 border-cream-200';
  const body = (
    <>
      {item.state === 'missed' && <div className="text-[10px] font-bold tracking-wider">MISSED</div>}
      <div className="flex items-start gap-1.5">
        {item.toCheck && <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-rose-500 shrink-0" aria-label="To check" />}
        {item.state === 'done' && <Check className="mt-0.5 h-3 w-3 text-emerald-600 shrink-0" />}
        <span className="text-[12px] leading-snug line-clamp-2">{item.title}</span>
      </div>
      <div className={`text-[11.5px] leading-snug ${item.state === 'missed' ? 'text-rose-50' : 'text-ink-warm-500'}`}>
        {[item.ownerName, item.note, item.late && item.state === 'done' ? 'done late' : null].filter(Boolean).join(' · ')}
      </div>
    </>
  );
  return (
    <div className={`rounded-md border border-l-[3px] ${edge} ${fill} px-2 py-1.5`}>
      {item.href ? (
        <Link href={item.href} target={item.href.startsWith('http') ? '_blank' : undefined} className="block">{body}</Link>
      ) : body}
      {item.canMark && (
        <button
          type="button"
          onClick={() => onMark(item)}
          className={`mt-1 text-[11.5px] font-medium underline-offset-2 hover:underline ${item.state === 'missed' ? 'text-white' : 'text-brand'}`}
        >
          {item.markKind === 'count' ? 'Enter count' : 'Mark done'}
        </button>
      )}
    </div>
  );
}

function DayCell({ items, onMark }: { items: WeekItem[]; onMark: (i: WeekItem) => void }) {
  const shown = items.slice(0, 3);
  const rest = items.slice(3);
  return (
    <div className="space-y-1.5">
      {shown.map(i => <ItemChip key={i.key} item={i} onMark={onMark} />)}
      {rest.length > 0 && (
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className="text-[11.5px] font-medium text-brand hover:underline">+{rest.length} more</button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-2 space-y-1.5 !bg-white" align="start">
            {rest.map(i => <ItemChip key={i.key} item={i} onMark={onMark} />)}
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

function StatusPill({ row }: { row: WeekRow }) {
  if (row.missed > 0) {
    return <span className="inline-flex items-center rounded-full bg-rose-600 px-2 py-0.5 text-[11.5px] font-semibold text-white">{row.missed} missed</span>;
  }
  if (row.toCheck > 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-cream-300 bg-surface px-2 py-0.5 text-[11.5px] font-medium text-ink-warm-800">
        <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />{row.toCheck} to check
      </span>
    );
  }
  return null;
}

function ClientCell({ row, folded, onToggle }: { row: WeekRow; folded: boolean; onToggle: () => void }) {
  const pct = row.posts && row.posts.total > 0 ? Math.round((row.posts.posted / row.posts.total) * 100) : 0;
  return (
    <div className="space-y-1.5 min-w-0">
      <button type="button" onClick={onToggle} className="flex items-center gap-2 min-w-0 text-left w-full">
        {row.logoUrl
          ? <img src={row.logoUrl} alt="" className="h-6 w-6 rounded-md object-cover shrink-0" />
          : <span className="h-6 w-6 rounded-md bg-cream-100 text-ink-warm-600 text-[11px] font-semibold flex items-center justify-center shrink-0">{row.name.charAt(0)}</span>}
        <span className="font-semibold text-sm text-ink-warm-900 truncate">{row.name}</span>
        <StatusPill row={row} />
        {folded ? <ChevronRight className="h-3.5 w-3.5 text-ink-warm-400 ml-auto shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 text-ink-warm-400 ml-auto shrink-0" />}
      </button>
      {folded ? (
        <p className="text-[11.5px] text-ink-warm-500 truncate">
          {row.nextUpcoming ? `Next: ${row.nextUpcoming.title}, ${dayLabel(row.nextUpcoming.day)}` : 'Nothing else this week'}
        </p>
      ) : (
        <>
          {row.weekNumber != null && <p className="text-[11.5px] text-ink-warm-500">Week {row.weekNumber}{row.templateName ? ` · ${row.templateName}` : ''}</p>}
          {row.posts && (
            row.posts.total > 0 ? (
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <div className="h-1.5 flex-1 rounded-full bg-cream-100 overflow-hidden">
                    <div className="h-full bg-brand" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="text-[11.5px] tabular-nums text-ink-warm-700">Posts {row.posts.posted} of {row.posts.total}</span>
                </div>
                {row.posts.stillDue.length > 0 && (
                  <p className="text-[11.5px] text-ink-warm-600 flex items-start gap-1">
                    {row.posts.flag && <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-rose-500 shrink-0" aria-label="None live yet" />}
                    <span>Still due: {row.posts.stillDue.join(', ')}</span>
                  </p>
                )}
              </div>
            ) : <p className="text-[11.5px] text-ink-warm-500">No lineup this week</p>
          )}
          {row.lastWeek && row.lastWeek.total > 0 && (
            <p className="text-[11.5px] text-ink-warm-500">
              Last week {row.lastWeek.posted} of {row.lastWeek.total}
              {row.lastWeek.missedNames.length > 0 && <>, missed: <span className="text-rose-600">{row.lastWeek.missedNames.join(', ')}</span></>}
            </p>
          )}
        </>
      )}
    </div>
  );
}

// ── mark dialog ─────────────────────────────────────────────────────

function MarkDialog({ item, clientId, onClose, onSaved }: { item: WeekItem | null; clientId: string | null; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [link, setLink] = useState('');
  const [note, setNote] = useState('');
  const [count, setCount] = useState('');
  const [total, setTotal] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setLink(''); setNote(''); setCount(''); setTotal(''); }, [item]);
  if (!item) return null;
  const isCount = item.markKind === 'count';
  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/week-view/mark', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, stepId: item.stepId, weekOf: item.markWeek ?? null, link, note, count: isCount ? count : null, total: isCount ? total : null }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error ?? `HTTP ${res.status}`);
      toast({ title: isCount ? 'Count saved' : 'Marked done', description: item.title });
      onSaved(); onClose();
    } catch (e: any) {
      toast({ title: 'Save failed', description: e?.message ?? 'Unknown error', variant: 'destructive' });
    } finally { setSaving(false); }
  };
  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{isCount ? 'Enter count' : 'Mark done'}</DialogTitle>
          <DialogDescription>{item.title}{item.day ? ` · due ${formatDate(item.day + 'T00:00:00')}` : ''}. HHP records who and when.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-1">
          {isCount && (
            <div className="flex items-end gap-2">
              <div className="space-y-1 flex-1"><Label className="text-xs">Count</Label><Input className="h-9 focus-brand" inputMode="numeric" value={count} onChange={e => setCount(e.target.value.replace(/\D/g, ''))} placeholder="8" /></div>
              <span className="pb-2 text-sm text-ink-warm-500">of</span>
              <div className="space-y-1 flex-1"><Label className="text-xs">Total</Label><Input className="h-9 focus-brand" inputMode="numeric" value={total} onChange={e => setTotal(e.target.value.replace(/\D/g, ''))} placeholder="8" /></div>
            </div>
          )}
          <div className="space-y-1"><Label className="text-xs">Link</Label><Input className="h-9 focus-brand" value={link} onChange={e => setLink(e.target.value)} placeholder="https://t.me/c/…" /></div>
          <div className="space-y-1"><Label className="text-xs">Note</Label><Input className="h-9 focus-brand" value={note} onChange={e => setNote(e.target.value)} placeholder="Optional" /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="brand" onClick={save} disabled={saving || (isCount && !count)}>{saving ? 'Saving…' : 'Save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WriteOffDialog({ item, onClose, onDone }: { item: WeekItem | null; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setReason(''); }, [item]);
  if (!item) return null;
  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/week-view/writeoff', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemKey: item.key, title: item.title, reason }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error ?? `HTTP ${res.status}`);
      toast({ title: 'Written off', description: item.title });
      onDone(); onClose();
    } catch (e: any) {
      toast({ title: 'Write-off failed', description: e?.message ?? 'Unknown error', variant: 'destructive' });
    } finally { setSaving(false); }
  };
  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Write off</DialogTitle>
          <DialogDescription>{item.title}. It leaves the still-open list; your name, the time and the reason are kept.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1 py-1">
          <Label className="text-xs">Reason <RequiredAsterisk /></Label>
          <Input className="h-9 focus-brand" value={reason} onChange={e => setReason(e.target.value)} placeholder="Client cancelled the report for that week" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" onClick={save} disabled={saving || !reason.trim()}>{saving ? 'Saving…' : 'Write off'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── tab ─────────────────────────────────────────────────────────────

export default function ThisWeekTab({ onLeadership, onScorecards, problemsOnlyDefault = false }: {
  onLeadership?: (can: boolean) => void;
  onScorecards?: (s: { weekOf: string; today: string; cards: Scorecard[] } | null) => void;
  problemsOnlyDefault?: boolean;
}) {
  const { user } = useAuth();
  const { canSeeMoney } = useGuestPermissions();
  const [week, setWeek] = useState<string | null>(null);
  const [data, setData] = useState<Payload | null>(null);
  const [signals, setSignals] = useState<Signals | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [who, setWho] = useState<string>('everyone');
  const [problemsOnly, setProblemsOnly] = useState(problemsOnlyDefault);
  const [routineOnly, setRoutineOnly] = useState(false);
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [earlierOpen, setEarlierOpen] = useState(false);
  const [rollup, setRollup] = useState<RollupMode | null>(null);
  const [marking, setMarking] = useState<{ item: WeekItem; clientId: string | null } | null>(null);
  const [writingOff, setWritingOff] = useState<WeekItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setFailed(null);
    try {
      const res = await fetch(`/api/week-view${week ? `?week=${week}` : ''}`);
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error ?? `HTTP ${res.status}`);
      setData(j); onLeadership?.(!!j.canSeeLeadership);
      onScorecards?.(j.scorecards ? { weekOf: j.weekOf, today: j.today, cards: j.scorecards } : null);
      if (!week) setWeek(j.weekOf);
    } catch (e: any) {
      setFailed(e?.message ?? 'Failed to load');
    } finally { setLoading(false); }
  }, [week, onLeadership, onScorecards]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/dashboard/v2/client');
        if (res.ok) setSignals((await res.json()).outputSignals ?? null);
      } catch { /* the strip just stays empty */ }
    })();
  }, []);

  const people = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of data?.rows ?? []) for (const i of r.items) if (i.ownerId && i.ownerName) m.set(i.ownerId, i.ownerName);
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [data]);

  const ownerFilter = who === 'me' ? user?.id ?? '__none__' : who === 'everyone' ? null : who;
  const rows = useMemo(() => {
    if (!data) return [];
    return data.rows.map(r => {
      let items = r.items;
      if (routineOnly) items = items.filter(i => i.kind === 'station');
      if (ownerFilter) items = items.filter(i => i.ownerId === ownerFilter);
      if (problemsOnly) items = items.filter(i => i.state === 'missed' || i.toCheck);
      const missed = items.filter(i => i.state === 'missed').length;
      const toCheck = items.filter(i => i.toCheck).length + (r.posts?.flag && !ownerFilter ? 1 : 0);
      return { ...r, items, missed, toCheck };
    }).filter(r => {
      if (problemsOnly && r.missed === 0 && r.toCheck === 0) return false;
      if (ownerFilter && r.items.length === 0) return false;
      if (routineOnly && r.clientId === null) return false;
      return true;
    });
  }, [data, routineOnly, ownerFilter, problemsOnly]);

  const nextMon = data ? addDays(data.weekOf, 7) : null;
  const gridCols = data ? `minmax(220px, 260px) repeat(${data.days.length}, minmax(130px, 1fr))` : '';

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-1">
        <Button variant="outline" size="sm" className="h-9 w-9 p-0" aria-label="Previous week" onClick={() => data && setWeek(addDays(data.weekOf, -7))}><ChevronLeft className="h-4 w-4" /></Button>
        <span className="px-2 text-sm font-medium text-ink-warm-900 tabular-nums min-w-[150px] text-center">
          {data ? `Week of ${formatDate(data.weekOf + 'T00:00:00')}` : '…'}
        </span>
        <Button variant="outline" size="sm" className="h-9 w-9 p-0" aria-label="Next week" onClick={() => data && setWeek(addDays(data.weekOf, 7))}><ChevronRight className="h-4 w-4" /></Button>
        <Button variant="ghost" size="sm" className="h-9 text-xs" onClick={() => setWeek(null)}>Today</Button>
      </div>
      {/* The biggest control on the page (spec §8). */}
      <div className="flex items-center rounded-lg border border-cream-200 bg-cream-50 p-1">
        {(['me', 'everyone'] as const).map(k => (
          <button
            key={k} type="button" onClick={() => setWho(k)}
            className={`h-9 px-4 rounded-md text-sm font-semibold transition-colors ${who === k ? 'bg-brand text-white' : 'text-ink-warm-700 hover:bg-cream-100'}`}
          >{k === 'me' ? 'Me' : 'Everyone'}</button>
        ))}
        <Select value={who !== 'me' && who !== 'everyone' ? who : ''} onValueChange={setWho}>
          <SelectTrigger className={`h-9 w-36 border-0 bg-transparent text-sm font-semibold focus-brand ${who !== 'me' && who !== 'everyone' ? 'text-brand' : 'text-ink-warm-700'}`}>
            <SelectValue placeholder="Pick a person" />
          </SelectTrigger>
          <SelectContent>{people.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="flex items-center rounded-md border border-cream-200 p-0.5">
        {[false, true].map(v => (
          <button key={String(v)} type="button" onClick={() => setProblemsOnly(v)}
            className={`h-8 px-3 rounded text-xs font-medium ${problemsOnly === v ? 'bg-ink-warm-900 text-cream-50' : 'text-ink-warm-600 hover:bg-cream-100'}`}>
            {v ? 'Problems only' : 'All'}
          </button>
        ))}
      </div>
      <div className="flex items-center rounded-md border border-cream-200 p-0.5">
        {[false, true].map(v => (
          <button key={String(v)} type="button" onClick={() => setRoutineOnly(v)}
            className={`h-8 px-3 rounded text-xs font-medium ${routineOnly === v ? 'bg-ink-warm-900 text-cream-50' : 'text-ink-warm-600 hover:bg-cream-100'}`}>
            {v ? 'Routine only' : 'Full'}
          </button>
        ))}
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Button asChild variant="outline" size="sm"><Link href="/clients?weeklyHub=1"><ClipboardList className="h-4 w-4 mr-2" />Weekly Updates</Link></Button>
        <Button variant="outline" size="sm" onClick={() => setRollup('lineups')}><ListChecks className="h-4 w-4 mr-2" />All Lineups</Button>
        {canSeeMoney && <Button variant="outline" size="sm" onClick={() => setRollup('budgets')}><Wallet className="h-4 w-4 mr-2" />All Budgets</Button>}
      </div>
    </div>
  );

  const signalStrip = (
    <div className="grid grid-cols-2 md:grid-cols-5 rounded-lg border border-cream-200 bg-surface divide-x divide-cream-100 overflow-hidden">
      {[
        { n: signals?.contentPostedLast7d, l: 'Content posted, 7 days' },
        { n: signals?.activeCampaigns, l: 'Active campaigns' },
        { n: signals?.activationsLive?.count, l: 'Activations live' },
        { n: signals?.totalExtVisitsLast7d, l: 'External visits, 7 days' },
      ].map(s => (
        <div key={s.l} className="px-4 py-2.5">
          <div className="text-xl font-bold tabular-nums text-ink-warm-900">{s.n ?? '–'}</div>
          <div className="text-[11.5px] text-ink-warm-500">{s.l}</div>
        </div>
      ))}
      <Link href="/tasks" className="px-4 py-2.5 hover:bg-rose-50 transition-colors">
        <div className="text-xl font-bold tabular-nums text-rose-600">{data?.overdueTasks ?? '–'}</div>
        <div className="text-[11.5px] text-rose-600">Overdue tasks, all</div>
      </Link>
    </div>
  );

  if (loading && !data) {
    return (
      <div className="space-y-4">
        {header}
        <Skeleton className="h-16 rounded-lg" />
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-lg" />)}
      </div>
    );
  }
  if (failed && !data) {
    return <div className="space-y-4">{header}<EmptyState icon={CalendarRange} title="Couldn't load the week" description={failed} /></div>;
  }
  if (!data) return null;

  return (
    <div className="space-y-4">
      {header}
      {signalStrip}

      {data.earlierOpen.length > 0 && (
        <div className="rounded-lg border border-cream-200 bg-surface">
          <button type="button" onClick={() => setEarlierOpen(o => !o)} className="w-full flex items-center gap-2 px-4 py-2.5 text-left">
            {earlierOpen ? <ChevronDown className="h-4 w-4 text-ink-warm-400" /> : <ChevronRight className="h-4 w-4 text-ink-warm-400" />}
            <span className="text-sm font-medium text-ink-warm-900">Missed in earlier weeks, still open</span>
            <span className="rounded-full bg-rose-600 px-2 text-[11.5px] font-semibold text-white tabular-nums">{data.earlierOpen.length}</span>
          </button>
          {earlierOpen && (
            <div className="border-t border-cream-100 px-4 py-3 grid grid-cols-1 md:grid-cols-3 gap-2">
              {data.earlierOpen.map(i => (
                <div key={i.key} className="space-y-0.5">
                  <div className="text-[11.5px] text-ink-warm-500">{formatDate(i.day + 'T00:00:00')}</div>
                  <ItemChip item={i} onMark={() => {}} />
                  <button type="button" onClick={() => setWritingOff(i)} className="text-[11.5px] font-medium text-rose-600 hover:underline">Write off</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between text-[11.5px] text-ink-warm-500">
        <span className="font-semibold uppercase tracking-[0.14em]">{rows.length} row{rows.length === 1 ? '' : 's'}</span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1"><span className="h-3 w-1 bg-brand" />Station</span>
          <span className="flex items-center gap-1"><span className="h-3 w-1 bg-purple-400" />Task</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-100 border border-emerald-200" />Done</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-rose-600" />Missed</span>
          <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-rose-500" />To check</span>
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={CalendarRange}
          title={problemsOnly ? 'Nothing wrong this week' : data.rows.length === 0 ? 'No clients on stations yet' : 'Nothing for this person'}
          description={data.rows.length === 0 ? 'Set a client up in SOPs, Client Setup · Stations, and it appears here.' : 'Try Everyone or All.'}
        />
      ) : (
        <div className="rounded-lg border border-cream-200 bg-surface overflow-x-auto">
          <div className="min-w-[980px]">
            <div className="grid sticky top-0 z-10 bg-cream-50 border-b border-cream-200" style={{ gridTemplateColumns: gridCols }}>
              <div className="px-3 py-2 text-[11.5px] font-semibold uppercase tracking-[0.14em] text-ink-warm-500">Client</div>
              {data.days.map(d => {
                const isToday = d === data.today;
                const isNext = d === nextMon;
                return (
                  <div key={d} className={`px-3 py-2 text-[11.5px] ${isNext ? 'border-l border-dashed border-cream-300' : ''} ${isToday ? 'bg-brand/10' : ''}`}>
                    <span className={`font-semibold ${isToday ? 'text-brand' : 'text-ink-warm-700'}`}>{isNext ? 'Next week' : dayLabel(d)}</span>
                    <span className="ml-1 text-ink-warm-500 tabular-nums">{isNext ? `${dayLabel(d)} ${shortDate(d)}` : shortDate(d)}</span>
                    {isToday && <span className="ml-1 font-semibold text-brand">· Today</span>}
                  </div>
                );
              })}
            </div>
            {rows.map(r => {
              const autoFold = r.missed === 0 && r.toCheck === 0;
              const folded = openRows[r.key] === undefined ? autoFold : !openRows[r.key];
              return (
                <div key={r.key} className="grid border-b border-cream-100 last:border-0" style={{ gridTemplateColumns: gridCols }}>
                  <div className="px-3 py-3 border-r border-cream-100">
                    <ClientCell row={r} folded={folded} onToggle={() => setOpenRows(p => ({ ...p, [r.key]: folded }))} />
                  </div>
                  {data.days.map(d => (
                    <div key={d} className={`px-2 py-2 ${d === nextMon ? 'border-l border-dashed border-cream-300' : ''} ${d === data.today ? 'bg-brand/5' : ''}`}>
                      {!folded && <DayCell items={r.items.filter(i => i.day === d)} onMark={(i) => setMarking({ item: i, clientId: r.clientId })} />}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {data.tray.length > 0 && !problemsOnly && (
        <div className="rounded-lg border border-cream-200 bg-surface px-4 py-3 space-y-2">
          <div className="text-[11.5px] font-semibold uppercase tracking-[0.14em] text-ink-warm-500">Later or no date</div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            {data.tray.filter(i => !ownerFilter || i.ownerId === ownerFilter).map(i => (
              <div key={i.key} className="space-y-0.5">
                <div className="text-[11.5px] text-ink-warm-500">{i.day ? formatDate(i.day + 'T00:00:00') : 'No date'}{!i.ownerId ? ' · no owner' : ''}</div>
                <ItemChip item={i} onMark={() => {}} />
              </div>
            ))}
          </div>
        </div>
      )}

      <AllClientsRollupDialog mode={rollup ?? 'lineups'} open={rollup !== null} onOpenChange={(o) => { if (!o) setRollup(null); }} />
      <WriteOffDialog item={writingOff} onClose={() => setWritingOff(null)} onDone={load} />
      <MarkDialog item={marking?.item ?? null} clientId={marking?.clientId ?? null} onClose={() => setMarking(null)} onSaved={load} />
    </div>
  );
}

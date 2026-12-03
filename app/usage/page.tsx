'use client';

/**
 * Usage — which HHP tabs each person opens (HQ T-1719, Andy 2026-12-04).
 *
 * Visits come from `page_views`, written by usePageViewTracking in the
 * Sidebar shell. Paths are mapped to tabs here with NAV_REGISTRY (longest
 * matching href wins), so the report follows the sidebar's own names.
 *
 * Super-admin only: the gate here is UX, /api/usage enforces it.
 */
import { useEffect, useMemo, useState } from 'react';
import { Activity, AlertCircle, Users, LayoutGrid, MousePointerClick } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { PageHeader } from '@/components/ui/page-header';
import { KpiCard } from '@/components/ui/kpi-card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Card } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { NAV_REGISTRY } from '@/components/SidebarCustomize';
import { formatDate, formatRelativeShort } from '@/lib/dateFormat';

interface UsageRow { user_id: string; path: string; views: number; days: number; last: string }
interface UsageResponse {
  days: number; total: number; truncated: boolean; firstVisit: string | null;
  users: Array<{ id: string; name: string; role: string }>;
  rows: UsageRow[];
}

const TRACKING_STARTED = '2026-12-04';
const fmtInt = (n: number) => new Intl.NumberFormat('en-US').format(n);
const HEAD = 'h-9 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500';

// Longest href first, so /campaigns/overview beats /campaigns.
const TABS = [...NAV_REGISTRY]
  .map((n) => ({ href: n.href, label: n.label, section: n.section }))
  .sort((a, b) => b.href.length - a.href.length);

function tabFor(path: string): { label: string; section: string } {
  const hit = TABS.find((t) => path === t.href || path.startsWith(t.href + '/'));
  if (hit) return { label: hit.label, section: hit.section };
  const first = path.split('/').filter(Boolean)[0] || 'home';
  return { label: `/${first}`, section: 'Not in sidebar' };
}

export default function UsagePage() {
  const { userProfile } = useAuth();
  const isSuperAdmin = userProfile?.role === 'super_admin';
  const [days, setDays] = useState('30');
  const [data, setData] = useState<UsageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isSuperAdmin) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/usage?days=${days}`, { cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.text()).slice(0, 200));
        return r.json();
      })
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e?.message || 'Could not load usage'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [days, isSuperAdmin]);

  const model = useMemo(() => {
    if (!data) return null;
    const nameOf = new Map(data.users.map((u) => [u.id, u.name]));
    const byTab = new Map<string, { label: string; section: string; views: number; people: Map<string, number> }>();
    const byUser = new Map<string, { name: string; views: number; last: string; tabs: Map<string, number> }>();
    for (const r of data.rows) {
      const t = tabFor(r.path);
      const tab = byTab.get(t.label) || { ...t, views: 0, people: new Map<string, number>() };
      tab.views += r.views;
      tab.people.set(r.user_id, (tab.people.get(r.user_id) || 0) + r.views);
      byTab.set(t.label, tab);
      const u = byUser.get(r.user_id) || { name: nameOf.get(r.user_id) || 'Unknown', views: 0, last: r.last, tabs: new Map<string, number>() };
      u.views += r.views;
      if (r.last > u.last) u.last = r.last;
      u.tabs.set(t.label, (u.tabs.get(t.label) || 0) + r.views);
      byUser.set(r.user_id, u);
    }
    const tabs = Array.from(byTab.values()).sort((a, b) => b.views - a.views);
    const people = Array.from(byUser.entries())
      .map(([id, u]) => ({ id, ...u }))
      .sort((a, b) => b.views - a.views);
    return { tabs, people, nameOf };
  }, [data]);

  const header = (
    <PageHeader
      icon={Activity}
      title="Usage"
      subtitle="Which HHP tabs each person opens"
      kicker="Admin · Usage"
      kickerDot="brand"
      actions={isSuperAdmin ? (
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="w-[150px] h-9 text-sm focus-brand"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="7">Last 7 days</SelectItem>
            <SelectItem value="30">Last 30 days</SelectItem>
            <SelectItem value="90">Last 90 days</SelectItem>
            <SelectItem value="365">Last 12 months</SelectItem>
          </SelectContent>
        </Select>
      ) : undefined}
    />
  );

  if (!isSuperAdmin) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState icon={AlertCircle} title="Super-admin only" description="Usage shows named people's activity, so it is limited to super-admin accounts." />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-6">
        {header}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
        </div>
        <Skeleton className="h-64 rounded-lg" />
        <Skeleton className="h-64 rounded-lg" />
      </div>
    );
  }

  if (error || !data || !model) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState icon={AlertCircle} title="Usage did not load" description={error || 'Try reloading the page.'} />
      </div>
    );
  }

  if (data.total === 0) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState
          icon={Activity}
          title="No visits recorded yet"
          description={`Tracking started ${formatDate(TRACKING_STARTED)}. Visits appear here as people use HHP.`}
        />
      </div>
    );
  }

  const topTab = model.tabs[0];
  return (
    <div className="space-y-6">
      {header}

      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <KpiCard icon={MousePointerClick} label="Page visits" value={fmtInt(data.total)} sub={`Since ${formatDate(data.firstVisit)}`} accent="brand" />
        <KpiCard icon={Users} label="Active people" value={model.people.length} sub="Opened at least one page" accent="emerald" />
        <KpiCard icon={LayoutGrid} label="Most-used tab" value={topTab?.label ?? '—'} sub={topTab ? `${fmtInt(topTab.views)} visits` : ''} accent="sky" />
        <KpiCard icon={Activity} label="Tabs used" value={model.tabs.length} sub={`Of ${NAV_REGISTRY.length} in the sidebar`} accent="purple" />
      </div>

      {data.truncated && (
        <p className="text-xs text-amber-700">Showing the most recent 100,000 visits; pick a shorter period for exact counts.</p>
      )}

      <Card className="border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex items-center gap-2">
          <LayoutGrid className="h-4 w-4 text-gray-400" />
          <span className="text-sm font-semibold text-gray-900">By tab</span>
          <span className="ml-auto text-xs text-gray-500">{model.tabs.length} tabs</span>
        </div>
        <Table>
          <TableHeader>
            <TableRow className="bg-gray-50/80 hover:bg-gray-50/80">
              <TableHead className={HEAD}>Tab</TableHead>
              <TableHead className={HEAD}>Section</TableHead>
              <TableHead className={`${HEAD} text-right`}>Visits</TableHead>
              <TableHead className={`${HEAD} text-right`}>People</TableHead>
              <TableHead className={HEAD}>Used most by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {model.tabs.map((t) => {
              const top = Array.from(t.people.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3);
              return (
                <TableRow key={t.label} className="border-gray-100">
                  <TableCell className="py-3 font-medium">{t.label}</TableCell>
                  <TableCell className="py-3 text-gray-500 text-sm">{t.section}</TableCell>
                  <TableCell className="py-3 text-right tabular-nums">{fmtInt(t.views)}</TableCell>
                  <TableCell className="py-3 text-right tabular-nums">{t.people.size}</TableCell>
                  <TableCell className="py-3 text-sm text-gray-600">
                    {top.map(([id, n]) => `${model.nameOf.get(id) || 'Unknown'} (${n})`).join(', ')}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>

      <Card className="border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex items-center gap-2">
          <Users className="h-4 w-4 text-gray-400" />
          <span className="text-sm font-semibold text-gray-900">By person</span>
          <span className="ml-auto text-xs text-gray-500">{model.people.length} people</span>
        </div>
        <Table>
          <TableHeader>
            <TableRow className="bg-gray-50/80 hover:bg-gray-50/80">
              <TableHead className={HEAD}>Person</TableHead>
              <TableHead className={`${HEAD} text-right`}>Visits</TableHead>
              <TableHead className={HEAD}>Top tabs</TableHead>
              <TableHead className={HEAD}>Last seen</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {model.people.map((p) => {
              const top = Array.from(p.tabs.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4);
              return (
                <TableRow key={p.id} className="border-gray-100">
                  <TableCell className="py-3 font-medium">{p.name}</TableCell>
                  <TableCell className="py-3 text-right tabular-nums">{fmtInt(p.views)}</TableCell>
                  <TableCell className="py-3 text-sm text-gray-600">{top.map(([label, n]) => `${label} (${n})`).join(', ')}</TableCell>
                  <TableCell className="py-3 text-sm text-gray-500">{formatRelativeShort(p.last)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

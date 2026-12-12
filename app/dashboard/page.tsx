'use client';

/**
 * /dashboard — Team Dashboard.
 *
 * [2026-12-12, Week View spec v19 §8] Two tabs:
 *   • This Week  — one table, one row per client, drawn from station records
 *                  (ThisWeekTab → /api/week-view). Everyone.
 *   • Leadership — what the old Internal Success, Client Success and
 *                  Renewals & Pipeline tabs held, rebuilt to mock v3 in
 *                  LeadershipTab. Jdot, Yano and Andy only
 *                  (app_settings.leadership_user_ids), enforced on the
 *                  /api/dashboard/v2/internal and /renewals-pipeline routes.
 *
 * My Work goes: the Me switch on This Week does its job. Old ?tab= values
 * (my-work, internal, client, renewals-pipeline) still resolve, so bookmarks
 * and the /tasks/my-dashboard redirect keep working.
 *
 * ?problems=1 opens This Week with "Problems only" on (the Needs Attention
 * landing, spec §9).
 */

import { useState, useEffect, useCallback, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Activity } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/ui/page-header';
import ThisWeekTab from './_tabs/ThisWeekTab';
import LeadershipTab, { type ScorecardData } from './_tabs/LeadershipTab';

type Layer = 'this-week' | 'leadership';
const LEGACY: Record<string, Layer> = {
  'my-work': 'this-week',
  internal: 'leadership',
  client: 'leadership',
  'renewals-pipeline': 'leadership',
};
const resolveLayer = (s: string | null): Layer | null =>
  s === 'this-week' || s === 'leadership' ? s : (s && LEGACY[s]) || null;

const STORAGE_KEY = 'dashboard:last-tab';
const TRIGGER = 'data-[state=active]:bg-white data-[state=active]:text-ink-warm-900 data-[state=active]:shadow-card text-sm font-medium px-4 py-2 text-ink-warm-500';

function DashboardInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [layer, setLayer] = useState<Layer>('this-week');
  const [canLead, setCanLead] = useState(false);
  const [scorecards, setScorecards] = useState<ScorecardData>(null);
  const problemsOnly = searchParams.get('problems') === '1';

  useEffect(() => {
    const fromUrl = resolveLayer(searchParams.get('tab'));
    if (fromUrl) { setLayer(fromUrl); return; }
    if (typeof window !== 'undefined') {
      const saved = resolveLayer(window.localStorage.getItem(STORAGE_KEY));
      if (saved) setLayer(saved);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Someone without leadership access who lands on it (old bookmark) goes
  // back to This Week once the week view reports access.
  const onLeadership = useCallback((can: boolean) => {
    setCanLead(can);
    if (!can) setLayer(l => (l === 'leadership' ? 'this-week' : l));
  }, []);

  const handleLayerChange = (next: string) => {
    const l = resolveLayer(next);
    if (!l) return;
    setLayer(l);
    if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, l);
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', l);
    params.delete('problems');
    router.replace(`/dashboard?${params.toString()}`, { scroll: false });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Activity}
        title="Team Dashboard"
        subtitle="This week across every client: what's done, what's due, and what was missed."
        kicker="Pinned · Dashboard"
        kickerDot="amber"
      />

      <Tabs value={layer} onValueChange={handleLayerChange} className="space-y-4">
        <TabsList className="bg-cream-100 p-1 h-auto border border-cream-200 flex-wrap">
          <TabsTrigger value="this-week" className={TRIGGER}>This Week</TabsTrigger>
          {canLead && <TabsTrigger value="leadership" className={TRIGGER}>Leadership</TabsTrigger>}
        </TabsList>

        {/* This Week stays mounted so it can report leadership access even
            while the Leadership tab is showing. */}
        <div className={layer === 'this-week' ? '' : 'hidden'}>
          <ThisWeekTab onLeadership={onLeadership} onScorecards={setScorecards} problemsOnlyDefault={problemsOnly} />
        </div>
        {canLead && (
          <TabsContent value="leadership" className="mt-0">
            <LeadershipTab scorecards={scorecards} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={null}>
      <DashboardInner />
    </Suspense>
  );
}

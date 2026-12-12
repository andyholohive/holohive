'use client';

/**
 * The Brief card (Week View spec v19 §7a). One per lineup week.
 *
 * A person fills in four things: goal (optional), strategy doc link,
 * creator cards link and reposts. Everything else in the handoff (client,
 * week, angles, creators, who confirmed, destination, cc) is read from HHP
 * by the server, so the Korea team's message can no longer disagree with
 * the lineup.
 *
 * Save records the brief as final (the Brief station's proof). The bot
 * posts to APAC Internal once the brief is saved AND the lineup is
 * confirmed, whichever happens second. Re-saving after it posted edits
 * the message and replies with what changed.
 *
 * Separate from the "Approve & generate links" panel below it, which stays
 * optional and is not the proof (Jdot, 2026-12-03).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { RequiredAsterisk } from '@/components/ui/required-asterisk';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/hooks/use-toast';
import { formatDateTime } from '@/lib/dateFormat';
import { FileText, Plus, X, Repeat2 } from 'lucide-react';

type Brief = {
  goal: string | null;
  strategy_doc_url: string | null;
  creator_cards_url: string | null;
  repost_kol_ids: string[];
  saved_at: string | null;
  posted_at: string | null;
  post_error: string | null;
};

type Loaded = {
  brief: Brief | null;
  savedByName: string | null;
  carried: { strategy_doc_url: string | null; creator_cards_url: string | null } | null;
  roster: Array<{ id: string; name: string }>;
  lineupStatus: string;
};

const POSTABLE = ['confirmed', 'completed'];

export default function WeeklyBriefCard({
  lineupId,
  lineupStatus,
  weekNumber,
}: {
  lineupId: string;
  lineupStatus: string;
  weekNumber: number;
}) {
  const { toast } = useToast();
  const [data, setData] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [goal, setGoal] = useState('');
  const [strategy, setStrategy] = useState('');
  const [cards, setCards] = useState('');
  const [reposts, setReposts] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/lineups/${lineupId}/brief`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json);
      const b: Brief | null = json.brief;
      setGoal(b?.goal ?? '');
      setStrategy(b?.strategy_doc_url ?? json.carried?.strategy_doc_url ?? '');
      setCards(b?.creator_cards_url ?? json.carried?.creator_cards_url ?? '');
      setReposts(b?.repost_kol_ids ?? []);
    } catch (err) {
      toast({ title: 'Could not load the brief', description: err instanceof Error ? err.message : String(err), variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [lineupId, toast]);

  // Reload when the lineup's status moves (a confirm can post the brief).
  useEffect(() => { load(); }, [load, lineupStatus]);

  const nameById = useMemo(
    () => new Map((data?.roster ?? []).map(k => [k.id, k.name])),
    [data?.roster],
  );

  const brief = data?.brief ?? null;
  const postable = POSTABLE.includes(lineupStatus);
  const dirty = !brief
    || (brief.goal ?? '') !== goal
    || (brief.strategy_doc_url ?? '') !== strategy
    || (brief.creator_cards_url ?? '') !== cards
    || [...(brief.repost_kol_ids ?? [])].sort().join(',') !== [...reposts].sort().join(',');

  const handleSave = async () => {
    if (!strategy.trim()) {
      toast({ title: 'Add the strategy doc link', description: 'The brief counts as final once the strategy doc is set.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/lineups/${lineupId}/brief`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal, strategyDocUrl: strategy, creatorCardsUrl: cards, repostKolIds: reposts }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      const o = json.outcome as { state: string; reason?: string; error?: string };
      if (o.state === 'posted') toast({ title: 'Brief saved and posted', description: 'Sent to APAC Internal.' });
      else if (o.state === 'updated') toast({ title: 'Brief saved', description: 'The posted handoff was updated.' });
      else if (o.state === 'waiting') toast({ title: 'Brief saved', description: o.reason || 'Posts when the lineup is confirmed.' });
      else if (o.state === 'failed') toast({ title: 'Saved, but the post failed', description: o.error, variant: 'destructive' });
      else toast({ title: 'Brief saved' });
      await load();
    } catch (err) {
      toast({ title: 'Save failed', description: err instanceof Error ? err.message : String(err), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) return <Skeleton className="h-40 rounded-lg mt-6" />;
  if (!data) return null;

  const status = brief?.posted_at
    ? <StatusBadge tone="success" size="sm">Posted</StatusBadge>
    : brief?.saved_at
      ? <StatusBadge tone={postable ? 'warning' : 'info'} size="sm">{postable ? 'Saved, not posted' : 'Saved, posts on confirm'}</StatusBadge>
      : <StatusBadge tone="neutral" size="sm">Not saved</StatusBadge>;

  const pickerOptions = data.roster.filter(
    k => !pickerSearch || k.name.toLowerCase().includes(pickerSearch.toLowerCase()),
  );

  return (
    <div className="mt-6 border border-cream-200 rounded-lg bg-white overflow-hidden">
      <div className="px-4 py-3 border-b border-cream-200 flex items-center gap-2 flex-wrap">
        <FileText className="h-3.5 w-3.5 text-brand" />
        <p className="text-[10px] uppercase tracking-[0.18em] font-semibold text-ink-warm-700">
          Week {weekNumber} Brief
        </p>
        {status}
        <span className="ml-auto text-[11px] text-ink-warm-500">
          {brief?.saved_at
            ? `Saved by ${data.savedByName || 'someone'}, ${formatDateTime(brief.saved_at)}`
            : 'Save when the strategy doc is final'}
        </span>
      </div>

      <div className="p-4 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5 min-w-0">
            <Label htmlFor={`brief-strategy-${lineupId}`}>Strategy doc <RequiredAsterisk /></Label>
            <Input
              id={`brief-strategy-${lineupId}`}
              className="h-9 focus-brand"
              placeholder="https://docs.google.com/…"
              value={strategy}
              onChange={e => setStrategy(e.target.value)}
            />
            <p className="text-[11px] text-ink-warm-500">Internal. Not sent to creators.</p>
          </div>
          <div className="space-y-1.5 min-w-0">
            <Label htmlFor={`brief-cards-${lineupId}`}>Creator cards</Label>
            <Input
              id={`brief-cards-${lineupId}`}
              className="h-9 focus-brand"
              placeholder="https://…"
              value={cards}
              onChange={e => setCards(e.target.value)}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`brief-goal-${lineupId}`}>Goal</Label>
          <Textarea
            id={`brief-goal-${lineupId}`}
            className="focus-brand min-h-[64px]"
            placeholder="Optional. What this week is for."
            value={goal}
            onChange={e => setGoal(e.target.value)}
          />
        </div>

        <div className="space-y-1.5">
          <Label>Reposts</Label>
          <div className="flex items-center gap-1.5 flex-wrap">
            {reposts.map(id => (
              <span key={id} className="inline-flex items-center gap-1 rounded-full bg-brand-light text-brand text-xs pl-2.5 pr-1 py-0.5">
                <Repeat2 className="h-3 w-3" />
                {nameById.get(id) ?? 'Unknown'}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-5 w-5 p-0 hover:bg-transparent"
                  onClick={() => setReposts(r => r.filter(x => x !== id))}
                  aria-label="Remove repost"
                >
                  <X className="h-3 w-3" />
                </Button>
              </span>
            ))}
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-7 focus-brand">
                  <Plus className="h-3 w-3 mr-1" />Add repost
                </Button>
              </PopoverTrigger>
              <PopoverContent className="!bg-white border shadow-md p-2 w-64 z-[80]" align="start">
                <Input
                  className="h-8 focus-brand mb-2"
                  placeholder="Search the roster…"
                  value={pickerSearch}
                  onChange={e => setPickerSearch(e.target.value)}
                />
                <div className="max-h-56 overflow-y-auto space-y-0.5">
                  {pickerOptions.map(k => {
                    const on = reposts.includes(k.id);
                    return (
                      <label key={k.id} className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-cream-50 cursor-pointer text-sm">
                        <Checkbox
                          checked={on}
                          onCheckedChange={() => setReposts(r => (on ? r.filter(x => x !== k.id) : [...r, k.id]))}
                        />
                        <span className="truncate">{k.name}</span>
                      </label>
                    );
                  })}
                  {pickerOptions.length === 0 && (
                    <p className="text-xs text-ink-warm-500 px-1.5 py-2">No roster creator matches.</p>
                  )}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        </div>

        {brief?.post_error && (
          <p className="text-xs text-rose-600">Last post failed: {brief.post_error}</p>
        )}

        <div className="flex items-center gap-3 flex-wrap pt-1">
          <Button variant="brand" size="sm" onClick={handleSave} disabled={saving || (!dirty && !!brief?.posted_at)}>
            {saving ? 'Saving…' : postable && !brief?.posted_at ? 'Save and send' : 'Save'}
          </Button>
          <p className="text-[11px] text-ink-warm-500">
            {postable
              ? brief?.posted_at
                ? `Posted ${formatDateTime(brief.posted_at)}. Saving again edits the post.`
                : 'Posts to APAC Internal, Important when saved.'
              : 'Posts to APAC Internal by itself once the lineup is confirmed. Angles and creators are read from the lineup.'}
          </p>
        </div>
      </div>
    </div>
  );
}

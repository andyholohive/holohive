'use client';

/**
 * Weekly Update · "This Week" list (Week View spec v19 §9, Weekly Update
 * Form Mock v3). Replaces Zone A + Zone B once the phase-4 switch is on.
 *
 * Three kinds of row, and nobody ticks a status:
 *   - Station: drawn from the client's template. Done from its record. What
 *     the client sees is set once on the template (Lineup and Posts locked).
 *   - Task: added here with a date and owner, saved as an HQ task. Done when
 *     that task is completed. Tasks from Call Notes show up too, internal.
 *   - Event: a date and some words, no owner, no HQ task. Done once its date
 *     arrives.
 * Task and event rows carry a "Show to client" switch (off by default) and
 * optional client wording. Rows live in client_week_entries (team only).
 */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StatusBadge, type BadgeTone } from '@/components/ui/status-badge';
import { RequiredAsterisk } from '@/components/ui/required-asterisk';
import { formatDate } from '@/lib/dateFormat';
import type { ThisWeekEntry, ThisWeekRow } from '@/lib/weekViewThisWeek';
import { CalendarIcon, Lock, Plus, X } from 'lucide-react';

type Member = { id: string; name?: string | null; email?: string | null };

const KIND_TONE: Record<ThisWeekRow['kind'], BadgeTone> = { station: 'brand', task: 'info', event: 'purple', posts: 'neutral' };
const KIND_LABEL: Record<ThisWeekRow['kind'], string> = { station: 'Station', task: 'Task', event: 'Event', posts: 'Station' };
const STATE_TONE: Record<ThisWeekRow['state'], BadgeTone> = { done: 'success', upcoming: 'neutral', missed: 'danger' };
const STATE_LABEL: Record<ThisWeekRow['state'], string> = { done: 'Done', upcoming: 'Coming', missed: 'Missed' };
const HOW_DONE: Record<ThisWeekRow['kind'], string> = {
  station: 'Turns done from its record.',
  task: 'Turns done when its HQ task is completed.',
  event: 'Turns done by itself when its date arrives.',
  posts: 'Never shown to the client as a row.',
};

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `e${Date.now()}${Math.random().toString(16).slice(2)}`);

function DateField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const selected = value ? new Date(value + 'T00:00:00') : undefined;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="h-9 w-full justify-start font-normal focus-brand" style={{ color: value ? 'var(--ink)' : 'var(--ink-faint)' }}>
          <CalendarIcon className="mr-2 h-3.5 w-3.5" />
          {value ? formatDate(value + 'T00:00:00') : 'Due date'}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="!bg-white border shadow-md p-0 w-auto z-[80]" align="start">
        <Calendar
          mode="single"
          selected={selected}
          onSelect={(d) => {
            if (!d) { onChange(''); return; }
            onChange(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
          }}
          initialFocus
          classNames={{ day_selected: 'text-white hover:text-white focus:text-white' }}
          modifiersStyles={{ selected: { backgroundColor: 'rgb(var(--c-brand))' } }}
        />
      </PopoverContent>
    </Popover>
  );
}

export default function ThisWeekList({
  clientId, weekOf, members, me,
}: {
  clientId: string;
  /** Monday, 'YYYY-MM-DD'. */
  weekOf: string;
  members: Member[];
  me: { id: string | null; name: string | null };
}) {
  const { toast } = useToast();
  const [rows, setRows] = useState<ThisWeekRow[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [kind, setKind] = useState<'task' | 'event'>('task');
  const [text, setText] = useState('');
  const [date, setDate] = useState('');
  const [owner, setOwner] = useState('');
  const [show, setShow] = useState(false);
  const [wording, setWording] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/week-view/client?client=${clientId}&week=${weekOf}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not load the list');
      setRows(json.rows ?? []);
    } catch (e: any) {
      setRows([]);
      toast({ title: 'Could not load This Week', description: e.message, variant: 'destructive' });
    }
  }, [clientId, weekOf, toast]);

  useEffect(() => { setRows(null); void load(); }, [load]);

  const entriesOf = (list: ThisWeekRow[]) => list.filter(r => r.entry).map(r => r.entry!) as ThisWeekEntry[];

  const saveEntries = async (entries: ThisWeekEntry[]) => {
    setSaving(true);
    try {
      const res = await fetch('/api/week-view/client', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client: clientId, week: weekOf, entries }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Save failed');
      await load();
    } catch (e: any) {
      toast({ title: 'Could not save', description: e.message, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  /** Flip a task/event row's client switch. A task with no entry yet (e.g. from Call Notes) gets one. */
  const setVisible = (r: ThisWeekRow, on: boolean) => {
    if (!rows) return;
    const entries = entriesOf(rows);
    if (r.entry) {
      void saveEntries(entries.map(e => (e.id === r.entry!.id ? { ...e, client_visible: on } : e)));
    } else if (r.kind === 'task') {
      const taskId = r.key.replace(/^task:/, '');
      void saveEntries([...entries, { id: newId(), kind: 'task', text: r.title, date: r.day, task_id: taskId, client_visible: on, client_label: null }]);
    }
  };

  const setLabel = (r: ThisWeekRow, label: string) => {
    if (!rows || !r.entry || (r.entry.client_label ?? '') === label) return;
    void saveEntries(entriesOf(rows).map(e => (e.id === r.entry!.id ? { ...e, client_label: label || null } : e)));
  };

  const remove = (r: ThisWeekRow) => {
    if (!rows || !r.entry) return;
    void saveEntries(entriesOf(rows).filter(e => e.id !== r.entry!.id));
  };

  const add = async () => {
    if (!rows) return;
    const what = text.trim();
    if (!what || !date || (kind === 'task' && !owner)) {
      toast({ title: 'Missing details', description: kind === 'task' ? 'A task needs what, a due date and an owner.' : 'An event needs what and a date.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      let taskId: string | null = null;
      if (kind === 'task') {
        const m = members.find(x => x.id === owner);
        const { data, error } = await (supabase as any).from('tasks').insert({
          task_name: what,
          assigned_to: owner,
          assigned_to_name: m?.name || m?.email || null,
          client_id: clientId,
          due_date: date,
          task_type: 'Client Delivery',
          frequency: 'one-time',
          priority: 'medium',
          status: 'to_do',
          created_by: me.id,
          created_by_name: me.name,
          source: 'weekly_update',
        }).select('id').single();
        if (error) throw error;
        taskId = data.id;
      }
      await saveEntries([...entriesOf(rows), {
        id: newId(), kind, text: what, date, task_id: taskId, client_visible: show, client_label: show && wording.trim() ? wording.trim() : null,
      }]);
      setText(''); setDate(''); setOwner(''); setShow(false); setWording('');
      toast({ title: kind === 'task' ? 'Task added' : 'Event added', description: kind === 'task' ? 'Saved as an HQ task.' : undefined });
    } catch (e: any) {
      toast({ title: 'Could not add', description: e.message, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const TH = 'h-9 py-2 px-3 text-xs font-semibold uppercase tracking-wider text-gray-500';

  return (
    <div className="rounded-lg border border-cream-200 bg-surface p-4 space-y-3">
      <div>
        <p className="text-xs font-semibold text-ink-warm-900 uppercase tracking-wider">This Week</p>
        <p className="text-xs text-ink-warm-500">
          One list, replacing Zone A and Zone B. Stations fill in by themselves. Add a task or an event below. The switch decides what the client sees.
        </p>
      </div>

      {rows === null ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10" />)}
        </div>
      ) : rows.length === 0 ? (
        <p className="text-xs text-ink-warm-500 py-2">Nothing this week yet. This client has no station template set up; add a task or an event below.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-cream-200">
          <Table>
            <TableHeader>
              <TableRow className="bg-cream-50/80 hover:bg-cream-50/80">
                <TableHead className={TH}>Item</TableHead>
                <TableHead className={TH}>Due</TableHead>
                <TableHead className={TH}>Owner</TableHead>
                <TableHead className={TH}>State</TableHead>
                <TableHead className={TH}>Client</TableHead>
                <TableHead className={TH}><span className="sr-only">Remove</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(r => {
                const editable = r.kind === 'task' || r.kind === 'event';
                return (
                  <TableRow key={r.key} className="border-cream-100 align-top">
                    <TableCell className="py-3 px-3">
                      <div className="flex items-center gap-2">
                        <StatusBadge tone={KIND_TONE[r.kind]} size="sm">{KIND_LABEL[r.kind]}</StatusBadge>
                        <span className="font-medium text-ink-warm-900">{r.title}</span>
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-ink-warm-500">
                        {r.clientVisible && !r.locked ? <>Client sees: {r.clientLabel || r.title}. </> : null}
                        {r.neverShown ? 'Never shown to the client. Locked off on the template. ' : r.locked && !r.clientVisible ? 'Internal. ' : ''}
                        {r.kind === 'posts' ? '' : HOW_DONE[r.kind]}
                      </p>
                      {editable && r.clientVisible && r.entry && (
                        <Input
                          defaultValue={r.entry.client_label ?? ''}
                          placeholder="Client wording (optional)"
                          className="mt-1.5 h-8 text-xs focus-brand max-w-sm"
                          onBlur={(e) => setLabel(r, e.target.value.trim())}
                        />
                      )}
                    </TableCell>
                    <TableCell className="py-3 px-3 whitespace-nowrap text-ink-warm-700 tabular-nums">{r.day ? formatDate(r.day + 'T00:00:00') : 'all week'}</TableCell>
                    <TableCell className="py-3 px-3 whitespace-nowrap text-ink-warm-700">{r.ownerName ?? (r.kind === 'event' ? 'none' : '–')}</TableCell>
                    <TableCell className="py-3 px-3"><StatusBadge tone={STATE_TONE[r.state]} size="sm">{STATE_LABEL[r.state]}</StatusBadge></TableCell>
                    <TableCell className="py-3 px-3">
                      {editable ? (
                        <Switch checked={r.clientVisible} disabled={saving} onCheckedChange={(on) => setVisible(r, on)} aria-label="Show to client" />
                      ) : r.locked ? (
                        <span className="inline-flex items-center text-[11.5px] text-ink-warm-500" title="Set on the template"><Lock className="h-3 w-3 mr-1" />{r.kind === 'posts' || !r.clientVisible ? 'Off' : 'On'}</span>
                      ) : (
                        <span className="text-[11.5px] text-ink-warm-700" title="Set on the template">On</span>
                      )}
                    </TableCell>
                    <TableCell className="py-3 px-3">
                      {r.entry && (
                        <Button variant="ghost" size="sm" className="h-7 w-7 p-0" disabled={saving} onClick={() => remove(r)} title={r.kind === 'task' ? 'Remove from this list (the HQ task stays)' : 'Remove'}>
                          <X className="h-4 w-4" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="rounded-md border border-cream-200 bg-cream-50/60 p-3 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center rounded-md border border-cream-200 bg-surface p-0.5">
            {(['task', 'event'] as const).map(k => (
              <button
                key={k} type="button" onClick={() => setKind(k)}
                className={`h-7 px-3 rounded text-xs font-medium ${kind === k ? 'bg-ink-warm-900 text-cream-50' : 'text-ink-warm-600 hover:bg-cream-100'}`}
              >{k === 'task' ? 'Task' : 'Event'}</button>
            ))}
          </div>
          <div className="flex items-center gap-1 flex-1 min-w-[200px]">
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === 'task' ? 'What needs doing' : 'What happens'} className="h-9 focus-brand flex-1" />
            {!text && <RequiredAsterisk />}
          </div>
          <div className="w-40"><DateField value={date} onChange={setDate} /></div>
          {kind === 'task' && (
            <Select value={owner} onValueChange={setOwner}>
              <SelectTrigger className="h-9 w-40 focus-brand"><SelectValue placeholder="Owner" /></SelectTrigger>
              <SelectContent>
                {members.map(m => <SelectItem key={m.id} value={m.id}>{m.name || m.email}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <label className="inline-flex items-center gap-2 text-xs text-ink-warm-700">
            <Switch checked={show} onCheckedChange={setShow} aria-label="Show to client" /> Show to client
          </label>
          {show && (
            <Input value={wording} onChange={(e) => setWording(e.target.value)} placeholder="Client wording (optional, used only if shown)" className="h-9 focus-brand flex-1 min-w-[220px]" />
          )}
          <Button variant="brand" size="sm" className="ml-auto" disabled={saving} onClick={() => void add()}>
            <Plus className="h-3.5 w-3.5 mr-1" />Add
          </Button>
        </div>
        <p className="text-[11.5px] text-ink-warm-500">
          A task is saved as an HQ task and turns done when that task is done. An event has no owner and no HQ task; it turns done when its date arrives.
          Tasks made from Call Notes action items appear here too, internal by default.
        </p>
      </div>
    </div>
  );
}

'use client';

/**
 * Client setup for Stations templates (Week View spec v19 §6).
 *
 * Per client: which Stations template it runs, who owns each station (the
 * template's default unless overridden here), an On switch per station (off
 * needs a reason), moved dates for dated stations, and who must be on the
 * weekly call invite.
 *
 * Stored in client_station_setups, deliberately NOT recurring_deliverables:
 * stations never spawn tasks, so they must stay invisible to the spawn cron.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { RequiredAsterisk } from '@/components/ui/required-asterisk';
import { Calendar as CalendarPicker } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CalendarIcon, ChevronDown, ChevronRight, LayoutGrid, Pencil, Plus, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { useConfirm } from '@/contexts/ConfirmContext';
import { formatDate } from '@/lib/dateFormat';
import { DeliverableService, resolveStepOwner, type DeliverableTemplate, type DeliverableTemplateStep } from '@/lib/deliverableService';
import { stationDueLabel } from '@/components/templates/StationFields';

const FOLLOW = '__follow__';

type Setup = {
  id: string; client_id: string; template_id: string; start_date: string | null;
  station_owners: Record<string, string>; stations_off: Record<string, string>;
  station_dates: Record<string, string>; call_invite_required: string[]; active: boolean;
};
type Person = { id: string; name: string };

function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const showDate = (iso: string | null | undefined) => (iso ? formatDate(iso + 'T00:00:00') : '');

function DateField({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const selected = value ? new Date(value + 'T00:00:00') : undefined;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="h-8 w-full justify-start font-normal text-xs focus-brand">
          <CalendarIcon className="mr-2 h-3.5 w-3.5" />
          {value ? showDate(value) : (placeholder || 'Select date')}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="!bg-white border shadow-md p-0 w-auto z-[80]" align="start">
        <CalendarPicker
          mode="single"
          selected={selected}
          onSelect={(date) => {
            if (!date) { onChange(''); return; }
            onChange(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
          }}
          initialFocus
          classNames={{ day_selected: 'text-white hover:text-white focus:text-white' }}
          modifiersStyles={{ selected: { backgroundColor: 'rgb(var(--c-brand))' } }}
        />
      </PopoverContent>
    </Popover>
  );
}

function SetupDialog({
  open, initial, clients, templates, team, roleOwners, onClose, onSaved,
}: {
  open: boolean;
  initial: Setup | null;
  clients: Person[];
  templates: DeliverableTemplate[];
  team: Person[];
  roleOwners: Record<string, string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { user } = useAuth();
  const [clientId, setClientId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [off, setOff] = useState<Record<string, string>>({});
  const [dates, setDates] = useState<Record<string, string>>({});
  const [invitees, setInvitees] = useState<string[]>([]);
  const [steps, setSteps] = useState<DeliverableTemplateStep[]>([]);
  const [loadingSteps, setLoadingSteps] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setClientId(initial?.client_id ?? '');
    setTemplateId(initial?.template_id ?? (templates.length === 1 ? templates[0].id : ''));
    setStartDate(initial?.start_date ?? '');
    setOwners(initial?.station_owners ?? {});
    setOff(initial?.stations_off ?? {});
    setDates(initial?.station_dates ?? {});
    setInvitees(initial?.call_invite_required ?? []);
  }, [open, initial, templates]);

  useEffect(() => {
    if (!templateId) { setSteps([]); return; }
    let cancelled = false;
    (async () => {
      setLoadingSteps(true);
      const data = await DeliverableService.getTemplateWithSteps(templateId);
      if (!cancelled) { setSteps(data?.steps ?? []); setLoadingSteps(false); }
    })();
    return () => { cancelled = true; };
  }, [templateId]);

  const nameOf = (id: string | null | undefined) => (id ? team.find(m => m.id === id)?.name ?? 'Unknown user' : null);
  const hasDated = steps.some(s => s.due_kind === 'date');
  const ownerless = steps.filter(s => off[s.id] === undefined && !(owners[s.id] || resolveStepOwner(s, roleOwners)));
  const missingReason = Object.values(off).some(r => !r.trim());

  const save = async () => {
    if (!clientId || !templateId) {
      toast({ title: 'Pick a client and a template', variant: 'destructive' });
      return;
    }
    if (hasDated && !startDate) {
      toast({ title: 'Start date required', description: 'This template has dated stations, which count from the start date.', variant: 'destructive' });
      return;
    }
    if (missingReason) {
      toast({ title: 'Reason required', description: 'Every station switched off needs a reason.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    const clean = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).filter(([k, v]) => !!v && steps.some(s => s.id === k)));
    const row = {
      client_id: clientId, template_id: templateId, start_date: startDate || null,
      station_owners: clean(owners),
      stations_off: Object.fromEntries(Object.entries(off).filter(([k]) => steps.some(s => s.id === k))),
      station_dates: clean(dates),
      call_invite_required: invitees,
      active: true, created_by: initial ? undefined : (user?.id ?? null), updated_at: new Date().toISOString(),
    };
    const { error } = await (supabase as any).from('client_station_setups').upsert(row, { onConflict: 'client_id,template_id' });
    setSaving(false);
    if (error) {
      toast({ title: 'Save failed', description: error.message, variant: 'destructive' });
      return;
    }
    toast({ title: 'Client setup saved', description: 'Station changes show from the next Monday.' });
    onSaved();
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl max-h-[88vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{initial ? 'Edit client setup' : 'Set up a client'}</DialogTitle>
          <DialogDescription>Stations are read from records; nothing is generated. Owners default to the template&apos;s.</DialogDescription>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-1 py-2 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Client <RequiredAsterisk /></Label>
              <Select value={clientId} onValueChange={setClientId} disabled={!!initial}>
                <SelectTrigger className="h-9 focus-brand"><SelectValue placeholder="Select client" /></SelectTrigger>
                <SelectContent>{clients.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Template <RequiredAsterisk /></Label>
              <Select value={templateId} onValueChange={setTemplateId} disabled={!!initial}>
                <SelectTrigger className="h-9 focus-brand"><SelectValue placeholder="Select template" /></SelectTrigger>
                <SelectContent>{templates.map(t => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Start date {hasDated && <RequiredAsterisk />}</Label>
              <DateField value={startDate} onChange={setStartDate} placeholder={hasDated ? 'Needed for dated stations' : 'Optional'} />
            </div>
          </div>

          {templateId && (
            <div className="space-y-2">
              <div className="flex items-center justify-between border-b border-cream-100 pb-1.5">
                <span className="text-xs font-semibold text-ink-warm-700">
                  {steps.length - Object.keys(off).length} of {steps.length} stations on
                </span>
                {ownerless.length > 0 && (
                  <StatusBadge tone="warning" size="sm">{ownerless.length} without an owner</StatusBadge>
                )}
              </div>
              {loadingSteps ? (
                Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10 rounded-md" />)
              ) : steps.map(s => {
                const isOff = off[s.id] !== undefined;
                const templateOwner = resolveStepOwner(s, roleOwners);
                const computed = s.due_kind === 'date' && startDate ? addDays(startDate, s.day_offset ?? 0) : '';
                return (
                  <div key={s.id} className={`rounded-md ${isOff ? 'bg-cream-50/70 px-2 py-1.5' : ''}`}>
                    <div className="grid grid-cols-[1fr_auto] md:grid-cols-[1fr_170px_150px_auto] gap-2 items-center">
                      <div className="min-w-0">
                        <div className={`text-sm truncate ${isOff ? 'text-ink-warm-400 line-through' : 'text-ink-warm-800'}`}>{s.step_name}</div>
                        <div className="text-[10px] text-ink-warm-400">{stationDueLabel(s as any)}</div>
                      </div>
                      <Select
                        value={owners[s.id] || FOLLOW}
                        disabled={isOff}
                        onValueChange={(v) => setOwners(p => ({ ...p, [s.id]: v === FOLLOW ? '' : v }))}
                      >
                        <SelectTrigger className={`h-8 text-xs focus-brand ${!isOff && !(owners[s.id] || templateOwner) ? 'border-amber-300' : ''}`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value={FOLLOW}>{nameOf(templateOwner) ? `${nameOf(templateOwner)} (template)` : 'No owner'}</SelectItem>
                          {team.map(m => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      {s.due_kind === 'date' ? (
                        <DateField
                          value={dates[s.id] || computed}
                          onChange={(v) => setDates(p => ({ ...p, [s.id]: v === computed ? '' : v }))}
                          placeholder="Set start date"
                        />
                      ) : <span className="hidden md:block" />}
                      <Switch
                        checked={!isOff}
                        aria-label={`${s.step_name} on`}
                        onCheckedChange={(on) => setOff(p => {
                          if (on) { const { [s.id]: _d, ...rest } = p; return rest; }
                          return { ...p, [s.id]: '' };
                        })}
                      />
                    </div>
                    {isOff && (
                      <Input
                        value={off[s.id]}
                        onChange={(e) => setOff(p => ({ ...p, [s.id]: e.target.value }))}
                        placeholder="Why is this station off for this client?"
                        className={`mt-1.5 h-8 text-xs focus-brand ${!off[s.id].trim() ? 'border-rose-300' : ''}`}
                      />
                    )}
                    {!isOff && dates[s.id] && (
                      <p className="mt-0.5 text-[10px] text-ink-warm-400">Moved from {showDate(computed) || 'template date'}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-1.5 border-t border-cream-100 pt-3">
            <Label className="text-xs">Must be on the weekly call invite</Label>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {team.map(m => (
                <label key={m.id} className="inline-flex items-center gap-1.5 text-sm text-ink-warm-700 cursor-pointer">
                  <Checkbox
                    checked={invitees.includes(m.id)}
                    onCheckedChange={(c) => setInvitees(p => (c ? [...p, m.id] : p.filter(x => x !== m.id)))}
                  />
                  {m.name}
                </label>
              ))}
            </div>
            <p className="text-[10px] text-ink-warm-400">Flagged on the Week view when a weekly call invite is missing one of them.</p>
          </div>
        </div>
        <DialogFooter className="border-t border-cream-100 pt-3 mt-0">
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button variant="brand" size="sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save setup'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function StationSetupsPanel() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [setups, setSetups] = useState<Setup[]>([]);
  const [clients, setClients] = useState<Person[]>([]);
  const [templates, setTemplates] = useState<DeliverableTemplate[]>([]);
  const [team, setTeam] = useState<Person[]>([]);
  const [roleOwners, setRoleOwners] = useState<Record<string, string>>({});
  const [stepCounts, setStepCounts] = useState<Record<string, DeliverableTemplateStep[]>>({});
  const [editing, setEditing] = useState<Setup | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [s, c, t, u, ro] = await Promise.all([
      (supabase as any).from('client_station_setups').select('*').eq('active', true).order('created_at'),
      (supabase as any).from('clients').select('id, name').eq('is_active', true).is('archived_at', null).order('name'),
      DeliverableService.getTemplatesForEditor().then(all => all.filter(x => x.run_mode === 'stations')).catch(() => []),
      (supabase as any).from('users').select('id, name').eq('is_active', true).order('name'),
      DeliverableService.getRoleOwners().catch(() => ({})),
    ]);
    setSetups((s.data ?? []) as Setup[]);
    setClients((c.data ?? []) as Person[]);
    setTemplates(t as DeliverableTemplate[]);
    setTeam(((u.data ?? []) as any[]).map(x => ({ id: x.id, name: x.name })));
    setRoleOwners(ro as Record<string, string>);
    const ids = Array.from(new Set(((s.data ?? []) as Setup[]).map(x => x.template_id)));
    const loaded: Record<string, DeliverableTemplateStep[]> = {};
    for (const id of ids) loaded[id] = (await DeliverableService.getTemplateWithSteps(id))?.steps ?? [];
    setStepCounts(loaded);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const clientName = (id: string) => clients.find(c => c.id === id)?.name ?? 'Inactive client';
  const templateName = (id: string) => templates.find(t => t.id === id)?.name ?? 'Template';

  const flagsFor = useMemo(() => (s: Setup) => {
    const steps = stepCounts[s.template_id] ?? [];
    const on = steps.filter(st => s.stations_off?.[st.id] === undefined);
    const ownerless = on.filter(st => !(s.station_owners?.[st.id] || resolveStepOwner(st, roleOwners))).length;
    const needsStart = !s.start_date && steps.some(st => st.due_kind === 'date');
    return { on: on.length, total: steps.length, ownerless, needsStart, noInvitees: (s.call_invite_required ?? []).length === 0 };
  }, [stepCounts, roleOwners]);

  const remove = async (s: Setup) => {
    const ok = await confirm({
      title: `Remove ${clientName(s.client_id)}'s setup?`,
      description: 'The Week view stops showing this client\'s stations. Marks already entered are kept.',
      confirmLabel: 'Remove setup',
    });
    if (!ok) return;
    const { error } = await (supabase as any).from('client_station_setups').update({ active: false, updated_at: new Date().toISOString() }).eq('id', s.id);
    if (error) { toast({ title: 'Remove failed', description: error.message, variant: 'destructive' }); return; }
    toast({ title: 'Setup removed' });
    void load();
  };

  const takenClientIds = new Set(setups.map(s => s.client_id));

  return (
    <Card className="border-cream-200 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-cream-50/60 transition-colors"
      >
        {open ? <ChevronDown className="h-4 w-4 text-ink-warm-400" /> : <ChevronRight className="h-4 w-4 text-ink-warm-400" />}
        <LayoutGrid className="h-4 w-4 text-brand" />
        <span className="text-sm font-semibold text-ink-warm-900">Client Setup · Stations</span>
        <span className="text-xs text-ink-warm-500">{loading ? '' : `${setups.length} client${setups.length === 1 ? '' : 's'}`}</span>
        <span
          role="button"
          className="ml-auto inline-flex items-center gap-1 text-xs text-ink-warm-600 hover:text-brand"
          onClick={(e) => { e.stopPropagation(); setEditing(null); setDialogOpen(true); }}
        >
          <Plus className="h-3.5 w-3.5" />Set up client
        </span>
      </button>

      {open && (
        <div className="border-t border-cream-100">
          {loading ? (
            <div className="p-4 space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 rounded-md" />)}</div>
          ) : setups.length === 0 ? (
            <EmptyState
              icon={LayoutGrid}
              title="No clients on stations yet"
              description="Pick a Stations template for a client to put it on the Week view."
            >
              <Button variant="brand" size="sm" onClick={() => { setEditing(null); setDialogOpen(true); }}>
                <Plus className="h-4 w-4 mr-2" />Set up client
              </Button>
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="bg-gray-50/80 hover:bg-gray-50/80">
                  <TableHead className="h-9 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">Client</TableHead>
                  <TableHead className="h-9 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">Template</TableHead>
                  <TableHead className="h-9 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">Stations</TableHead>
                  <TableHead className="h-9 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">Start</TableHead>
                  <TableHead className="h-9 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">Needs</TableHead>
                  <TableHead className="h-9 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500 text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {setups.map(s => {
                  const f = flagsFor(s);
                  const needs = [
                    f.ownerless ? `${f.ownerless} owner${f.ownerless === 1 ? '' : 's'}` : null,
                    f.needsStart ? 'start date' : null,
                    f.noInvitees ? 'call invitees' : null,
                  ].filter(Boolean) as string[];
                  return (
                    <TableRow key={s.id} className="border-gray-100">
                      <TableCell className="py-3 font-medium text-ink-warm-900">{clientName(s.client_id)}</TableCell>
                      <TableCell className="py-3 text-ink-warm-700">{templateName(s.template_id)}</TableCell>
                      <TableCell className="py-3 text-ink-warm-600 tabular-nums">{f.on} of {f.total} on</TableCell>
                      <TableCell className="py-3 text-ink-warm-600 tabular-nums">{showDate(s.start_date) || '—'}</TableCell>
                      <TableCell className="py-3">
                        {needs.length === 0
                          ? <StatusBadge tone="success" size="sm">Complete</StatusBadge>
                          : <StatusBadge tone="warning" size="sm">{needs.join(', ')}</StatusBadge>}
                      </TableCell>
                      <TableCell className="py-3">
                        <div className="flex items-center justify-end gap-1">
                          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => { setEditing(s); setDialogOpen(true); }}>
                            <Pencil className="h-3.5 w-3.5 mr-1" />Edit
                          </Button>
                          <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-rose-600 hover:bg-rose-50 hover:text-rose-700" onClick={() => remove(s)} aria-label="Remove setup">
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      <SetupDialog
        open={dialogOpen}
        initial={editing}
        clients={editing ? clients : clients.filter(c => !takenClientIds.has(c.id))}
        templates={templates}
        team={team}
        roleOwners={roleOwners}
        onClose={() => setDialogOpen(false)}
        onSaved={() => { void load(); setOpen(true); }}
      />
    </Card>
  );
}

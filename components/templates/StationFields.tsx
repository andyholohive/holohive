'use client';

/**
 * Station fields for a step on a Stations template (Week View spec v19 §4,
 * §7b). Shown in the Edit Step dialog in place of the task-only fields
 * (task type, run-day offset, blocking, checklist): a station is read from
 * records, so it has a due point and a proof, not a to-do list.
 */
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { ProofType, StationFields } from '@/lib/deliverableService';

export type StationForm = Pick<StationFields,
  'due_kind' | 'due_day' | 'check_from_day' | 'proof_type' | 'reads_week'
  | 'client_visibility' | 'client_label' | 'in_scorecard' | 'skip_last_week'> & { day_offset: number };

export const EMPTY_STATION_FORM: StationForm = {
  due_kind: 'day', due_day: 0, check_from_day: null, proof_type: 'marked_done', reads_week: 'this',
  client_visibility: 'internal', client_label: null, in_scorecard: true, skip_last_week: false, day_offset: 0,
};

export const PROOF_LABEL: Record<ProofType, string> = {
  record_status: 'A record reaches a status',
  field_edited: 'A field is edited this week',
  brief_saved: 'The brief is saved',
  file_shared: 'A document is shared in Links',
  call_note_saved: 'A call note is saved',
  count_entered: 'A count is entered',
  marked_done: 'Marked done on the dashboard',
};

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** 0..13 → "Mon", "Thu", "next Mon". */
export function dayName(n: number | null | undefined): string {
  if (n == null) return '';
  return n >= 7 ? `next ${DAYS[n - 7]}` : DAYS[n];
}

/** One-line due description for the step row. */
export function stationDueLabel(s: Partial<StationForm>): string {
  if (s.due_kind === 'all_week') return `All week${s.check_from_day != null ? `, flagged from ${dayName(s.check_from_day)}` : ''}`;
  if (s.due_kind === 'date') return `Once, day ${s.day_offset ?? 0} from start`;
  return `Due ${dayName(s.due_day ?? 0)}`;
}

const VIS_LABEL = { internal: 'Internal only', client: 'Client sees it, in client wording', locked: 'Client sees it, wording locked' } as const;

export function StationStepFields({ value, onChange }: { value: StationForm; onChange: (next: StationForm) => void }) {
  const set = (p: Partial<StationForm>) => onChange({ ...value, ...p });
  const dayOptions = Array.from({ length: 14 }).map((_, i) => i);

  return (
    <div className="space-y-3 rounded-md border border-cream-200 p-3">
      <div className="text-[10px] uppercase tracking-[0.14em] text-ink-warm-500">Station</div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label className="text-xs">Due</Label>
          <Select value={value.due_kind ?? 'day'} onValueChange={(v) => set({ due_kind: v as StationForm['due_kind'] })}>
            <SelectTrigger className="h-9 focus-brand"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="day">On a day each week</SelectItem>
              <SelectItem value="all_week">All week</SelectItem>
              <SelectItem value="date">Once, on a date</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {value.due_kind === 'all_week' ? (
          <div className="space-y-1">
            <Label className="text-xs">Flag from</Label>
            <Select value={String(value.check_from_day ?? 2)} onValueChange={(v) => set({ check_from_day: Number(v) })}>
              <SelectTrigger className="h-9 focus-brand"><SelectValue /></SelectTrigger>
              <SelectContent>{dayOptions.slice(0, 7).map(d => <SelectItem key={d} value={String(d)}>{dayName(d)} 00:00 KST</SelectItem>)}</SelectContent>
            </Select>
          </div>
        ) : value.due_kind === 'date' ? (
          <div className="space-y-1">
            <Label className="text-xs">Days after client start</Label>
            <Input
              type="number" min={0} className="h-9 focus-brand"
              value={String(value.day_offset ?? 0)}
              onChange={(e) => { const n = parseInt(e.target.value, 10); set({ day_offset: Number.isFinite(n) && n > 0 ? n : 0 }); }}
            />
          </div>
        ) : (
          <div className="space-y-1">
            <Label className="text-xs">Day</Label>
            <Select value={String(value.due_day ?? 0)} onValueChange={(v) => set({ due_day: Number(v) })}>
              <SelectTrigger className="h-9 focus-brand"><SelectValue /></SelectTrigger>
              <SelectContent>{dayOptions.map(d => <SelectItem key={d} value={String(d)}>{dayName(d)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
      </div>
      {value.due_kind === 'date' && (
        <p className="text-[10px] text-ink-warm-400">Each client can move this date in Client setup.</p>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label className="text-xs">Done when</Label>
          <Select value={value.proof_type ?? 'marked_done'} onValueChange={(v) => set({ proof_type: v as ProofType })}>
            <SelectTrigger className="h-9 focus-brand"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(PROOF_LABEL) as ProofType[]).map(k => <SelectItem key={k} value={k}>{PROOF_LABEL[k]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Reads</Label>
          <Select value={value.reads_week} onValueChange={(v) => set({ reads_week: v as 'this' | 'next' })}>
            <SelectTrigger className="h-9 focus-brand"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="this">This week&apos;s record</SelectItem>
              <SelectItem value="next">Next week&apos;s record</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-1">
        <Label className="text-xs">Client visibility</Label>
        <Select value={value.client_visibility} onValueChange={(v) => set({ client_visibility: v as StationForm['client_visibility'] })}>
          <SelectTrigger className="h-9 focus-brand"><SelectValue /></SelectTrigger>
          <SelectContent>
            {(Object.keys(VIS_LABEL) as Array<keyof typeof VIS_LABEL>).map(k => <SelectItem key={k} value={k}>{VIS_LABEL[k]}</SelectItem>)}
          </SelectContent>
        </Select>
        {value.client_visibility !== 'internal' && (
          <Input
            className="h-9 focus-brand mt-1.5"
            placeholder="What the client sees, e.g. Weekly report"
            value={value.client_label ?? ''}
            onChange={(e) => set({ client_label: e.target.value || null })}
          />
        )}
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col">
          <Label htmlFor="in_scorecard" className="text-sm cursor-pointer">Counted in scorecards</Label>
          <span className="text-[11px] text-ink-warm-500">Misses count against the owner&apos;s weekly score.</span>
        </div>
        <Switch id="in_scorecard" checked={value.in_scorecard} onCheckedChange={(c) => set({ in_scorecard: c })} />
      </div>
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col">
          <Label htmlFor="skip_last_week" className="text-sm cursor-pointer">Skip in the last week of a term</Label>
          <span className="text-[11px] text-ink-warm-500">For stations that prepare next week, like Brief and Lineup.</span>
        </div>
        <Switch id="skip_last_week" checked={value.skip_last_week} onCheckedChange={(c) => set({ skip_last_week: c })} />
      </div>
      <p className="text-[10px] text-ink-warm-400">Template changes apply from the next Monday.</p>
    </div>
  );
}

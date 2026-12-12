import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/requireSuperAdmin';
import { adminSupabase } from '@/lib/dashboard/queries';
import { mondayOf } from '@/lib/weekView';
import { isSwitchedOff } from '@/lib/weekViewSwitch';
import { clientThisWeek, loadEntries, type ThisWeekEntry } from '@/lib/weekViewThisWeek';
import { kstIsoDate } from '@/lib/dateFormat';

export const dynamic = 'force-dynamic';

const weekOfParam = (v: string | null) => mondayOf(v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : kstIsoDate());
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * GET /api/week-view/client?client=<uuid>&week=YYYY-MM-DD
 * One client's Weekly Update "This Week" list (spec v19 §9): stations from
 * the Week view, HQ tasks, events. `switchOn` false means the form keeps
 * Zone A + Zone B as today.
 */
export async function GET(request: Request) {
  const guard = await requireRole(request, ['member', 'admin', 'super_admin']);
  if (!guard.ok) return guard.response;
  const url = new URL(request.url);
  const clientId = url.searchParams.get('client') ?? '';
  if (!UUID.test(clientId)) return NextResponse.json({ error: 'client required' }, { status: 400 });
  const sb = adminSupabase();
  const weekOf = weekOfParam(url.searchParams.get('week'));
  try {
    const switchOn = await isSwitchedOff(sb);
    if (!switchOn) return NextResponse.json({ switchOn, weekOf, rows: [] });
    const rows = await clientThisWeek(sb, clientId, weekOf);
    return NextResponse.json({ switchOn, weekOf, rows });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'failed' }, { status: 500 });
  }
}

/**
 * PUT /api/week-view/client — body { client, week, entries }.
 * Replaces the client-week's task/event entries. Tasks themselves are HQ
 * tasks created by the form; an entry only carries the task id, its client
 * switch and optional client wording.
 */
export async function PUT(request: Request) {
  const guard = await requireRole(request, ['member', 'admin', 'super_admin']);
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => ({}));
  const clientId = String(body.client ?? '');
  if (!UUID.test(clientId)) return NextResponse.json({ error: 'client required' }, { status: 400 });
  const weekOf = weekOfParam(body.week ?? null);
  const raw: any[] = Array.isArray(body.entries) ? body.entries : [];
  const entries: ThisWeekEntry[] = raw
    .filter(e => e && (e.kind === 'task' || e.kind === 'event') && typeof e.id === 'string')
    .map(e => ({
      id: String(e.id),
      kind: e.kind,
      text: String(e.text ?? '').slice(0, 500),
      date: typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : null,
      task_id: e.kind === 'task' && typeof e.task_id === 'string' ? e.task_id : null,
      client_visible: e.client_visible === true,
      client_label: e.client_label ? String(e.client_label).slice(0, 300) : null,
    }))
    .filter(e => e.text.trim() || e.task_id);
  const sb = adminSupabase();
  const { error } = await (sb as any).from('client_week_entries').upsert({
    client_id: clientId, week_of: weekOf, entries, updated_at: new Date().toISOString(), updated_by: guard.user?.id ?? null,
  }, { onConflict: 'client_id,week_of' });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, entries: await loadEntries(sb, clientId, weekOf) });
}

import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/requireSuperAdmin';
import { adminSupabase } from '@/lib/dashboard/queries';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * POST /api/week-view/mark — Mark done / enter a count on a station whose
 * proof leaves no record (spec v19 §4). Body:
 *   { clientId, stepId, weekOf: 'YYYY-MM-DD' | null, count?, total?, link?, note? }
 * DELETE with the same keys (query string) undoes it.
 */
export async function POST(request: Request) {
  const guard = await requireRole(request, ['member', 'admin', 'super_admin']);
  if (!guard.ok) return guard.response;
  const b = await request.json().catch(() => ({}));
  if (!UUID.test(b.clientId ?? '') || !UUID.test(b.stepId ?? '')) return NextResponse.json({ error: 'clientId and stepId required' }, { status: 400 });
  if (b.weekOf != null && !ISO.test(b.weekOf)) return NextResponse.json({ error: 'weekOf must be YYYY-MM-DD' }, { status: 400 });
  const link = typeof b.link === 'string' && b.link.trim() ? b.link.trim() : null;
  if (link && !/^https?:\/\//i.test(link)) return NextResponse.json({ error: 'Link must start with http:// or https://' }, { status: 400 });
  const count = b.count == null || b.count === '' ? null : Number(b.count);
  const total = b.total == null || b.total === '' ? null : Number(b.total);
  if ((count != null && !Number.isInteger(count)) || (total != null && !Number.isInteger(total))) {
    return NextResponse.json({ error: 'Counts must be whole numbers' }, { status: 400 });
  }

  const sb = adminSupabase();
  const { data: step } = await (sb as any).from('deliverable_template_steps').select('id, proof_type, proof_config').eq('id', b.stepId).maybeSingle();
  if (!step) return NextResponse.json({ error: 'Station not found' }, { status: 404 });
  if (step.proof_type === 'count_entered' && count == null) return NextResponse.json({ error: 'Enter a count' }, { status: 400 });
  if ((step.proof_config as any)?.needs_link && !link) return NextResponse.json({ error: 'This station needs a link' }, { status: 400 });
  if ((step.proof_config as any)?.needs_note && !(b.note ?? '').trim()) return NextResponse.json({ error: 'Add one line on what was decided' }, { status: 400 });

  // Unique index is on coalesce(week_of, ...), so replace rather than upsert.
  let del = (sb as any).from('station_marks').delete().eq('client_id', b.clientId).eq('step_id', b.stepId);
  del = b.weekOf ? del.eq('week_of', b.weekOf) : del.is('week_of', null);
  await del;
  const { data, error } = await (sb as any).from('station_marks').insert({
    client_id: b.clientId, step_id: b.stepId, week_of: b.weekOf ?? null,
    count_value: count, count_total: total, link, note: (b.note ?? '').trim() || null,
    marked_by: guard.user?.id ?? null,
  }).select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ mark: data });
}

export async function DELETE(request: Request) {
  const guard = await requireRole(request, ['member', 'admin', 'super_admin']);
  if (!guard.ok) return guard.response;
  const u = new URL(request.url);
  const clientId = u.searchParams.get('clientId') ?? '';
  const stepId = u.searchParams.get('stepId') ?? '';
  const weekOf = u.searchParams.get('weekOf');
  if (!UUID.test(clientId) || !UUID.test(stepId)) return NextResponse.json({ error: 'clientId and stepId required' }, { status: 400 });
  const sb = adminSupabase();
  let q = (sb as any).from('station_marks').delete().eq('client_id', clientId).eq('step_id', stepId);
  q = weekOf && ISO.test(weekOf) ? q.eq('week_of', weekOf) : q.is('week_of', null);
  const { error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

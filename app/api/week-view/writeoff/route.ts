import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/requireSuperAdmin';
import { adminSupabase } from '@/lib/dashboard/queries';

export const dynamic = 'force-dynamic';

/**
 * POST /api/week-view/writeoff — write off an item from "Missed in earlier
 * weeks, still open" (spec v19 §8). Body: { itemKey, title, reason }.
 * Recorded with who and when; never applied to missed post slots, which
 * are closed results and never appear in that list.
 */
export async function POST(request: Request) {
  const guard = await requireRole(request, ['member', 'admin', 'super_admin']);
  if (!guard.ok) return guard.response;
  const b = await request.json().catch(() => ({}));
  const itemKey = String(b.itemKey ?? '');
  const reason = String(b.reason ?? '').trim();
  if (!/^(task|st):/.test(itemKey)) return NextResponse.json({ error: 'Unknown item' }, { status: 400 });
  if (!reason) return NextResponse.json({ error: 'A reason is required' }, { status: 400 });
  const { error } = await (adminSupabase() as any).from('week_view_writeoffs').insert({
    item_key: itemKey, title: String(b.title ?? '').slice(0, 300) || null, reason: reason.slice(0, 1000),
    written_off_by: guard.user?.id ?? null,
  });
  if (error) return NextResponse.json({ error: error.code === '23505' ? 'Already written off' : error.message }, { status: error.code === '23505' ? 409 : 500 });
  return NextResponse.json({ ok: true });
}

/**
 * Is a portal visitor someone on our side (team, test login), not the client?
 *
 * Ext. Visits counted every non-@holohive.io email as the client, so test
 * logins on a client's own domain (test@jumper.xyz, test@button.xyz on
 * 11/16) and teammates' personal addresses showed up as client interest
 * [Week View spec v19 §11, 2026-12-04].
 *
 * Internal when any of:
 *   - a Holo Hive domain (isInternalEmail: .io and .agency),
 *   - the email of an HHP team account (users.email),
 *   - a test address: local part "test" / "test+…", or a placeholder domain,
 *   - listed in app_settings.portal_internal_emails (comma-separated), for
 *     anything else, such as a teammate's personal Gmail.
 *
 * Best-effort: a failed lookup falls back to the domain/test rules, never
 * throws, because visit logging must not fail the portal.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isInternalEmail } from '@/lib/actionBoardService';

const PLACEHOLDER_DOMAINS = ['test.com', 'example.com', 'example.org', 'test.test'];
export const PORTAL_INTERNAL_EMAILS_KEY = 'portal_internal_emails';

export function looksLikeTestEmail(email: string): boolean {
  const [local = '', domain = ''] = email.toLowerCase().trim().split('@');
  if (local === 'test' || local.startsWith('test+')) return true;
  return PLACEHOLDER_DOMAINS.includes(domain);
}

export async function isInternalVisitor(supabase: SupabaseClient, rawEmail: string): Promise<boolean> {
  const email = String(rawEmail || '').toLowerCase().trim();
  if (!email) return false;
  if (isInternalEmail(email) || looksLikeTestEmail(email)) return true;
  try {
    const [{ data: user }, { data: setting }] = await Promise.all([
      (supabase as any).from('users').select('id').ilike('email', email).limit(1).maybeSingle(),
      (supabase as any).from('app_settings').select('value').eq('key', PORTAL_INTERNAL_EMAILS_KEY).maybeSingle(),
    ]);
    if (user) return true;
    const listed = String(setting?.value || '')
      .split(',')
      .map((s: string) => s.trim().toLowerCase())
      .filter(Boolean);
    return listed.includes(email);
  } catch {
    return false;
  }
}

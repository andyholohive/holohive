/**
 * Week View spec v19, phase 4 ("switch-off"). One app_settings key,
 * `week_view_switchoff` = 'on' | 'off' (default off), gates every §9 change:
 * generated tasks stop, the Weekly Update form's Zone A + B become one list,
 * the portal This Week card reads stations, the delivery log writes itself,
 * the Needs Attention post reads the Week view, and the three rollup buttons
 * leave Clients and Campaigns. The spec only allows it once phase 3 has
 * matched reality for two weeks, so nothing flips it automatically: a super
 * admin does, from /sops (POST /api/week-view/switchoff).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const SWITCHOFF_KEY = 'week_view_switchoff';

export async function isSwitchedOff(sb: SupabaseClient | any): Promise<boolean> {
  const { data } = await (sb as any).from('app_settings').select('value').eq('key', SWITCHOFF_KEY).maybeSingle();
  return String(data?.value ?? '').trim() === 'on';
}

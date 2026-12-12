'use client';
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { SWITCHOFF_KEY } from '@/lib/weekViewSwitch';

/**
 * Client read of the phase-4 switch. `null` while loading, so callers can
 * keep today's UI until the answer is known (no flash of the new layout).
 */
export function useWeekViewSwitch(): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const { data } = await (supabase as any).from('app_settings').select('value').eq('key', SWITCHOFF_KEY).maybeSingle();
      if (live) setOn(String(data?.value ?? '').trim() === 'on');
    })();
    return () => { live = false; };
  }, []);
  return on;
}

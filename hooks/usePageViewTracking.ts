'use client';

/**
 * Records one row in `page_views` each time a signed-in user opens a page
 * (HQ T-1719, Andy 2026-12-04). Mounted once, in the Sidebar shell that every
 * protected page renders inside, so public pages are never tracked.
 *
 * Reopening the same path within REPEAT_WINDOW_MS is skipped: a refresh or a
 * quick back-and-forth is one visit, not three. The window lives in
 * sessionStorage, so it resets per tab and survives a reload.
 *
 * Tracking must never get in the way of the page: storage that throws and an
 * insert that fails are both ignored.
 */
import { useEffect } from 'react';
import { supabase } from '@/lib/supabase';

const REPEAT_WINDOW_MS = 10 * 60 * 1000;

export function usePageViewTracking(pathname: string | null, userId: string | undefined) {
  useEffect(() => {
    if (!pathname || !userId) return;
    const key = `hhp:pv:${pathname}`;
    try {
      const last = Number(sessionStorage.getItem(key) || 0);
      if (Date.now() - last < REPEAT_WINDOW_MS) return;
      sessionStorage.setItem(key, String(Date.now()));
    } catch {
      /* private mode or blocked storage: track every open instead */
    }
    // page_views is newer than lib/database.types.ts, hence the cast.
    void (supabase as any)
      .from('page_views')
      .insert({ user_id: userId, path: pathname.slice(0, 300) })
      .then(({ error }: { error: { message: string } | null }) => {
        if (error) console.warn('[usage] page view not recorded:', error.message);
      });
  }, [pathname, userId]);
}

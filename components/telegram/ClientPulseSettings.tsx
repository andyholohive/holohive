'use client';

/**
 * Client Pulse settings: mode, destination, per-client sources, and a
 * preview that builds last week's digest without posting it.
 * Rendered inside a CollapsibleSection on /admin/telegram-comm.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { StatusBadge, type BadgeTone } from '@/components/ui/status-badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ChatThreadPicker } from '@/components/telegram/ChatThreadPicker';
import { Eye, Save, ExternalLink } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import type { PulseDigest } from '@/lib/clientPulse';

type Mode = 'off' | 'preview' | 'live';
type SourceRow = { client_id: string; name: string; x_handle: string; announcement_channel: string; rss_url: string; is_active: boolean };

const MODE_COPY: Record<Mode, string> = {
  off: 'Off: nothing runs',
  preview: 'Preview: builds and stores, posts nothing',
  live: 'Live: posts every Monday 09:00 KST',
};
export const PULSE_MODE_TONE: Record<Mode, BadgeTone> = { off: 'neutral', preview: 'info', live: 'success' };
const BUCKET_TONE: Record<string, BadgeTone> = { shipped: 'success', buzz: 'info', watch: 'warning' };

export function ClientPulseSettings({ onModeLoaded }: { onModeLoaded?: (m: Mode) => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<Mode>('off');
  const [chatId, setChatId] = useState('');
  const [threadId, setThreadId] = useState('');
  const [rows, setRows] = useState<SourceRow[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<{ digest: PulseDigest; sourceErrors: string[] } | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true);
      const [settings, clients, sources] = await Promise.all([
        (supabase as any).from('app_settings').select('key, value').in('key', ['client_pulse_mode', 'client_pulse_chat_id', 'client_pulse_thread_id']),
        (supabase as any).from('clients').select('id, name').eq('is_active', true).is('archived_at', null).order('name'),
        (supabase as any).from('client_pulse_sources').select('*'),
      ]);
      const s = Object.fromEntries(((settings.data ?? []) as any[]).map(r => [r.key, r.value ?? '']));
      const m = (['off', 'preview', 'live'].includes(s.client_pulse_mode) ? s.client_pulse_mode : 'off') as Mode;
      setMode(m); onModeLoaded?.(m);
      setChatId(s.client_pulse_chat_id ?? ''); setThreadId(s.client_pulse_thread_id ?? '');
      const byId = new Map(((sources.data ?? []) as any[]).map(r => [r.client_id, r]));
      setRows(((clients.data ?? []) as any[]).filter(c => !/^test/i.test(c.name)).map(c => {
        const r: any = byId.get(c.id) ?? {};
        return {
          client_id: c.id, name: c.name, x_handle: r.x_handle ?? '', announcement_channel: r.announcement_channel ?? '',
          rss_url: r.rss_url ?? '', is_active: r.is_active ?? true,
        };
      }));
      setLoading(false);
    })();
  }, [onModeLoaded]);

  const patch = (id: string, p: Partial<SourceRow>) => setRows(prev => prev.map(r => (r.client_id === id ? { ...r, ...p } : r)));

  async function save() {
    if (mode === 'live' && !chatId) {
      toast({ title: 'Pick a destination first', description: 'Live mode needs a chat to post to.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      const settings = [
        { key: 'client_pulse_mode', value: mode },
        { key: 'client_pulse_chat_id', value: chatId || null },
        { key: 'client_pulse_thread_id', value: threadId || null },
      ];
      const { error: e1 } = await (supabase as any).from('app_settings').upsert(settings, { onConflict: 'key' });
      if (e1) throw e1;
      const clean = (v: string) => v.trim() || null;
      const { error: e2 } = await (supabase as any).from('client_pulse_sources').upsert(rows.map(r => ({
        client_id: r.client_id, x_handle: clean(r.x_handle)?.replace(/^@/, '') ?? null,
        announcement_channel: clean(r.announcement_channel)?.replace(/^@|^https?:\/\/t\.me\//g, '') ?? null,
        rss_url: clean(r.rss_url), is_active: r.is_active, updated_by: user?.id ?? null, updated_at: new Date().toISOString(),
      })), { onConflict: 'client_id' });
      if (e2) throw e2;
      onModeLoaded?.(mode);
      toast({ title: 'Client Pulse saved', description: MODE_COPY[mode] });
    } catch (err: any) {
      toast({ title: 'Save failed', description: err?.message ?? 'Unknown error', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  }

  async function runPreview() {
    setPreviewing(true);
    try {
      const res = await fetch('/api/client-pulse/preview', { method: 'POST' });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error ?? `HTTP ${res.status}`);
      setPreview({ digest: j.digest, sourceErrors: j.sourceErrors ?? [] });
    } catch (err: any) {
      toast({ title: 'Preview failed', description: err?.message ?? 'Unknown error', variant: 'destructive' });
    } finally {
      setPreviewing(false);
    }
  }

  if (loading) {
    return (
      <Card className="border-cream-200"><CardContent className="p-4 space-y-3">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9 rounded-md" />)}
      </CardContent></Card>
    );
  }

  return (
    <div className="space-y-3">
      <Card className="border-cream-200">
        <CardContent className="p-4 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label className="text-xs">Mode</Label>
              <Select value={mode} onValueChange={(v) => setMode(v as Mode)}>
                <SelectTrigger className="h-9 focus-brand"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(MODE_COPY) as Mode[]).map(m => <SelectItem key={m} value={m}>{MODE_COPY[m]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <ChatThreadPicker
              chatId={chatId}
              threadId={threadId}
              onChange={({ chatId: c, threadId: t }) => { setChatId(c); setThreadId(t); }}
              label="Post to (internal chat only)"
              disabled={saving}
            />
          </div>

          <div className="border-t border-cream-100 pt-3">
            <div className="flex items-baseline justify-between mb-2">
              <span className="text-xs font-semibold text-ink-warm-700">Sources per client</span>
              <span className="text-[11px] text-ink-warm-400">Korean community mentions are always included</span>
            </div>
            <div className="space-y-2">
              <div className="hidden md:grid grid-cols-[120px_1fr_1fr_1.4fr_44px] gap-2 text-[10px] uppercase tracking-[0.14em] text-ink-warm-500">
                <span>Client</span><span>X handle</span><span>Announcement channel</span><span>Blog feed (RSS)</span><span>On</span>
              </div>
              {rows.map(r => (
                <div key={r.client_id} className="grid grid-cols-1 md:grid-cols-[120px_1fr_1fr_1.4fr_44px] gap-2 items-center">
                  <span className={`text-sm font-medium ${r.is_active ? 'text-ink-warm-900' : 'text-ink-warm-400 line-through'}`}>{r.name}</span>
                  <Input className="h-8 text-xs focus-brand" placeholder="veniceai" value={r.x_handle} onChange={e => patch(r.client_id, { x_handle: e.target.value })} />
                  <Input className="h-8 text-xs focus-brand" placeholder="venice_announcements" value={r.announcement_channel} onChange={e => patch(r.client_id, { announcement_channel: e.target.value })} />
                  <Input className="h-8 text-xs focus-brand" placeholder="https://blog.example.com/rss" value={r.rss_url} onChange={e => patch(r.client_id, { rss_url: e.target.value })} />
                  <Switch checked={r.is_active} onCheckedChange={v => patch(r.client_id, { is_active: v })} aria-label={`Include ${r.name}`} />
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={runPreview} disabled={previewing}>
              <Eye className="h-3.5 w-3.5 mr-1.5" />{previewing ? 'Building…' : 'Preview last week'}
            </Button>
            <Button variant="brand" size="sm" onClick={save} disabled={saving}>
              <Save className="h-3.5 w-3.5 mr-1.5" />{saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {preview && (
        <Card className="border-cream-200">
          <CardContent className="p-4 space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ink-warm-900">Preview · not posted</span>
              <span className="text-xs text-ink-warm-500 tabular-nums">{preview.digest.kept} kept of {preview.digest.scanned} scanned</span>
            </div>
            {preview.digest.clients.filter(c => !c.quiet).map(c => (
              <div key={c.clientId} className="space-y-1">
                <div className="font-medium text-ink-warm-900">{c.name}</div>
                {c.lines.map((l, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <StatusBadge tone={BUCKET_TONE[l.bucket]} size="sm" className="shrink-0 capitalize">{l.bucket}</StatusBadge>
                    <span className="text-ink-warm-700">{l.text}</span>
                    {l.url && (
                      <a href={l.url} target="_blank" rel="noreferrer" className="text-brand shrink-0" aria-label="Source">
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            ))}
            {preview.digest.clients.some(c => c.quiet) && (
              <p className="text-xs text-ink-warm-500">Quiet week: {preview.digest.clients.filter(c => c.quiet).map(c => c.name).join(', ')}</p>
            )}
            {preview.digest.angles.length > 0 && (
              <div className="space-y-1 border-t border-cream-100 pt-2">
                <div className="text-xs font-semibold text-ink-warm-700">Angles for this week</div>
                {preview.digest.angles.map((a, i) => <p key={i} className="text-ink-warm-700">• {a}</p>)}
              </div>
            )}
            {preview.sourceErrors.length > 0 && (
              <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700 space-y-0.5">
                {preview.sourceErrors.map((e, i) => <p key={i}>{e}</p>)}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

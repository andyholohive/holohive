'use client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import dynamic from 'next/dynamic';
import 'react-quill/dist/quill.snow.css';
import { Task, TaskService } from '@/lib/taskService';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { useUnsavedGuard } from '@/hooks/use-unsaved-guard';
import { TaskComments } from './TaskComments';
import { TaskAttachments } from './TaskAttachments';
import { TaskChecklist } from './TaskChecklist';
import { SubtaskList } from './SubtaskList';
import { PreShipGateModal, logPreShipGate, isPreShipGateExempt, type PreShipGateState } from './PreShipGateModal';
import { supabase } from '@/lib/supabase';
import { RecurringConfigEditor } from './RecurringConfig';
import { DeliverableProgressTracker } from './DeliverableProgressTracker';
import { DeliverableService } from '@/lib/deliverableService';
import { formatDate, formatDateTime } from '@/lib/dateFormat';
import {
  Calendar as CalendarIcon,
  Circle,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  MessageCircle,
  AlertCircle,
  ArrowUp,
  ArrowDown,
  Minus,
  FileText,
} from 'lucide-react';

const ReactQuill = dynamic(() => import('react-quill'), { ssr: false });

type TeamMember = {
  id: string;
  name: string;
  email: string;
  role: string;
};

type ClientOption = {
  id: string;
  name: string;
};

interface TaskDetailModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task?: Task | null;
  teamMembers: TeamMember[];
  clients: ClientOption[];
  onSaved: () => void;
}

// [Frequency consolidation] FREQUENCIES + FREQUENCY_LABELS removed —
// the user-facing dropdown is gone. `tasks.frequency` is now auto-set
// to 'one-time' or 'recurring' based on whether recurring_config is
// present. See handleSubmit below.
const TASK_TYPES = [
  'Admin & Operations', 'Finance & Invoicing', 'General', 'Tech & Tools',
  'Marketing & Sales', 'Client Delivery', 'Performance Review', 'Research & Analytics',
] as const;
const STATUSES = ['to_do', 'in_progress', 'paused', 'ready_for_feedback', 'complete'] as const;
const STATUS_CONFIG: Record<string, { label: string; icon: typeof Circle; color: string }> = {
  to_do: { label: 'To Do', icon: Circle, color: 'text-gray-400' },
  in_progress: { label: 'In Progress', icon: PlayCircle, color: 'text-blue-500' },
  paused: { label: 'Paused', icon: PauseCircle, color: 'text-amber-500' },
  ready_for_feedback: { label: 'Ready for Feedback', icon: MessageCircle, color: 'text-purple-500' },
  complete: { label: 'Complete', icon: CheckCircle2, color: 'text-emerald-500' },
};
const PRIORITY_CONFIG: Record<string, { label: string; icon: typeof Minus; color: string; bg: string }> = {
  low: { label: 'Low', icon: ArrowDown, color: 'text-gray-400', bg: 'bg-gray-50' },
  medium: { label: 'Medium', icon: Minus, color: 'text-blue-600', bg: 'bg-blue-50' },
  high: { label: 'High', icon: ArrowUp, color: 'text-orange-600', bg: 'bg-orange-50' },
  urgent: { label: 'Urgent', icon: AlertCircle, color: 'text-rose-600', bg: 'bg-rose-50' },
  overdue: { label: 'Overdue', icon: AlertCircle, color: 'text-rose-700', bg: 'bg-rose-50' },
  complete: { label: 'Done', icon: CheckCircle2, color: 'text-emerald-600', bg: 'bg-emerald-50' },
};

/** Compute priority automatically based on due date proximity */
function getComputedPriority(dueDate: Date | undefined, status?: string): string {
  if (status === 'complete') return 'complete';
  if (!dueDate) return 'low';
  const now = new Date();
  const due = new Date(dueDate);
  due.setHours(23, 59, 59);
  const hoursLeft = (due.getTime() - now.getTime()) / (1000 * 60 * 60);
  if (hoursLeft < 0) return 'overdue';
  if (hoursLeft <= 24) return 'urgent';
  if (hoursLeft <= 48) return 'high';
  if (hoursLeft <= 72) return 'medium';
  return 'low';
}

const toLocalDateString = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export function TaskDetailModal({ open, onOpenChange, task, teamMembers, clients, onSaved }: TaskDetailModalProps) {
  const { user, userProfile } = useAuth();
  const { toast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  // [2026-06-11] Pre-Ship Gate intercept. When user tries to save with
  // status='complete' AND task has client_id AND task wasn't already
  // complete, open the gate modal instead of saving. On Confirm, the
  // gate writes a log row, then we resume the save. Per Jdot's spec —
  // forcing function on client-linked completion.
  const [gateOpen, setGateOpen] = useState(false);
  const [gateSubmitting, setGateSubmitting] = useState(false);
  const [activeDetailTab, setActiveDetailTab] = useState('details');
  const [hasDeliverable, setHasDeliverable] = useState(false);

  const [form, setForm] = useState({
    task_name: '',
    assigned_to: '' as string,
    due_date: undefined as Date | undefined,
    // [Frequency consolidation] frequency removed from form state —
    // auto-derived from recurring_config at save time.
    task_type: '' as string,
    link: '',
    latest_comment: '',
    description: '',
    status: 'to_do' as string,
    priority: 'medium' as string,
    client_id: '' as string,
    // [HQ Tasks ↔ Action Board link, May 2026] Optional FK to a
    // client_action_items row. Dropdown is gated on client_id being
    // set — picking an action item without a client doesn't make
    // sense (action items are scoped per client).
    client_action_item_id: '' as string,
    recurring_config: null as Record<string, any> | null,
    // Dashboard v2: unplanned/reactive work — surfaced as a separate
    // signal under Layer 1 (Internal Success). Counts up, not filtered.
    is_ad_hoc: false,
    // Dashboard v2: link task to an active initiative. Surfaces under
    // Layer 1 Initiative Tracker as "N tasks linked".
    linked_initiative: '' as string,
  });

  // [Action Board link] Items for the currently-selected client.
  // Re-fetched whenever form.client_id changes. Empty list when no
  // client selected.
  type ActionItemOption = { id: string; text: string; is_done: boolean; milestone_name: string | null };
  const [actionItems, setActionItems] = useState<ActionItemOption[]>([]);

  // Active initiatives for the linked_initiative dropdown.
  type InitiativeOption = { id: string; name: string };
  const [initiatives, setInitiatives] = useState<InitiativeOption[]>([]);
  useEffect(() => {
    if (!open) return;
    fetch('/api/initiatives?status=active')
      .then(r => r.ok ? r.json() : { initiatives: [] })
      .then(j => setInitiatives((j.initiatives || []).map((i: any) => ({ id: i.id, name: i.name }))))
      .catch(() => setInitiatives([]));
  }, [open]);

  useEffect(() => {
    if (task) {
      setForm({
        task_name: task.task_name,
        assigned_to: task.assigned_to || '',
        due_date: task.due_date ? new Date(task.due_date + 'T00:00:00') : undefined,
        task_type: task.task_type,
        link: task.link || '',
        latest_comment: task.latest_comment || '',
        description: task.description || '',
        status: task.status || 'to_do',
        priority: task.priority || 'medium',
        client_id: task.client_id || '',
        client_action_item_id: task.client_action_item_id || '',
        recurring_config: task.recurring_config || null,
        is_ad_hoc: (task as any).is_ad_hoc || false,
        linked_initiative: (task as any).linked_initiative || '',
      });
      // Check if this task has a linked deliverable
      DeliverableService.getDeliverableByTaskId(task.id).then(d => {
        setHasDeliverable(!!d);
      }).catch(() => setHasDeliverable(false));
    } else {
      setForm({
        task_name: '',
        assigned_to: '',
        due_date: undefined,
        task_type: '',
        link: '',
        latest_comment: '',
        description: '',
        status: 'to_do',
        priority: 'medium',
        client_id: '',
        client_action_item_id: '',
        recurring_config: null,
        is_ad_hoc: false,
        linked_initiative: '',
      });
      setActiveDetailTab('details');
      setHasDeliverable(false);
    }
  }, [task, open]);

  // [Action Board link] Load this client's action items (with their
  // parent milestone name for context) whenever the selected client
  // changes. Skipped when no client is set; clears stale options.
  useEffect(() => {
    let cancelled = false;
    if (!form.client_id) {
      setActionItems([]);
      return;
    }
    (async () => {
      const { data, error } = await (supabase as any)
        .from('client_action_items')
        .select('id, text, is_done, milestone:client_milestones(name)')
        .eq('client_id', form.client_id)
        .eq('is_hidden', false)
        // [2026-07-29] Only items that are actually on the board. Unfiled rows
        // (milestone_id null) render nowhere else in the app, so listing them
        // here offered a link target that would never be visible afterwards —
        // for Umia that was 69 ghosts against 22 real items. The two sources of
        // unfiled rows are fixed in app/clients/page.tsx, but keep the filter:
        // it also covers legacy 'discovery'/'tracker' phase rows that predate
        // milestones entirely and have no writer or reader left.
        .not('milestone_id', 'is', null)
        .order('display_order', { ascending: true });
      if (cancelled) return;
      if (error) { setActionItems([]); return; }
      const opts: ActionItemOption[] = ((data || []) as any[]).map(r => ({
        id: r.id,
        text: r.text,
        is_done: !!r.is_done,
        milestone_name: r.milestone?.name || null,
      }));
      setActionItems(opts);
    })();
    return () => { cancelled = true; };
  }, [form.client_id]);

  // Clear the action item selection if the user changes client (the
  // old action item belongs to a different client and would orphan).
  useEffect(() => {
    if (!form.client_action_item_id) return;
    if (!actionItems.find(a => a.id === form.client_action_item_id)) {
      setForm(prev => ({ ...prev, client_action_item_id: '' }));
    }
    // Intentionally only depends on actionItems — when the list
    // refreshes, prune the selection if it's no longer valid.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionItems]);

  /**
   * [2026-06-11] Build the payload the save call will use. Extracted so
   * the Pre-Ship Gate confirm path can call the same shape after writing
   * the gate log row — keeps the gate-pass and the non-gate save aligned.
   */
  const buildSavePayload = () => {
    const assignedMember = teamMembers.find(m => m.id === form.assigned_to);
    const canEditClient = userProfile?.role === 'admin' || userProfile?.role === 'super_admin';
    const derivedFrequency = form.recurring_config ? 'recurring' : 'one-time';
    const payload: Record<string, any> = {
      task_name: form.task_name.trim(),
      assigned_to: form.assigned_to || null,
      assigned_to_name: assignedMember?.name || null,
      due_date: form.due_date ? toLocalDateString(form.due_date) : null,
      frequency: derivedFrequency,
      task_type: form.task_type,
      link: form.link.trim() || null,
      latest_comment: form.latest_comment.trim() || null,
      description: form.description.trim() || null,
      status: form.status,
      priority: getComputedPriority(form.due_date, form.status),
      recurring_config: form.recurring_config || null,
      is_ad_hoc: form.is_ad_hoc,
      linked_initiative: form.linked_initiative || null,
    };
    if (canEditClient) {
      payload.client_id = form.client_id || null;
      payload.client_action_item_id = form.client_id ? (form.client_action_item_id || null) : null;
    }
    return payload;
  };

  /**
   * Persists the form, closes the modal, and refreshes parents. Used by
   * both the normal Save path AND the Pre-Ship Gate confirm path. Caller
   * is responsible for any pre-write side-effects (like writing the
   * gate log row before this runs).
   */
  const performSave = async () => {
    const payload = buildSavePayload();
    if (task) {
      await TaskService.updateTask(task.id, payload);
      toast({ title: 'Task updated' });
    } else {
      await TaskService.createTask({
        ...payload,
        created_by: user!.id,
        created_by_name: userProfile!.name || userProfile!.email || 'Unknown',
      });
      toast({ title: 'Task created' });
    }
    onOpenChange(false);
    onSaved();
  };

  const handleSubmit = async () => {
    // [Frequency consolidation] frequency is no longer required from
    // the user — it's auto-derived from recurring_config below.
    if (!form.task_name.trim() || !form.task_type) return;
    if (!user?.id || !userProfile) return;

    // [2026-06-11] Pre-Ship Gate intercept. Conditions per Jdot's spec:
    //   • task has a client linked (client_id IS NOT NULL)
    //   • status is transitioning TO 'complete' (was something else)
    //   • this is an edit of an existing task (not a brand-new create)
    // Reopen → recomplete also triggers (the modal fires every time the
    // task's status crosses INTO complete). Internal tasks (no client)
    // complete normally — zero new friction per spec.
    // [2026-08-06] super_admins are exempt — see isPreShipGateExempt.
    const clientId = form.client_id || (task as any)?.client_id;
    const enteringComplete = form.status === 'complete' && task?.status !== 'complete';
    if (task && clientId && enteringComplete && !isPreShipGateExempt(userProfile?.role)) {
      setGateOpen(true);
      return;
    }

    setSubmitting(true);
    try {
      // [2026-06-11] payload build + save extracted to buildSavePayload /
      // performSave above so the Pre-Ship Gate confirm path can reuse them.
      await performSave();
    } catch (err) {
      console.error('Error saving task:', err);
      toast({ title: 'Save failed', description: err instanceof Error ? err.message : 'Failed to save task', variant: 'destructive' });
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * [2026-06-11] Pre-Ship Gate confirm — user checked all 5 boxes and
   * clicked Complete Task. Order matters:
   *   1. Write the append-only log row first (via_source='hq')
   *   2. Only on log success: flip status to complete via performSave
   * If the log write fails, surface a toast and DON'T flip status —
   * better to leave the task open than have a status flip with no
   * audit trail.
   */
  const handleGateConfirm = async (state: PreShipGateState) => {
    if (!task || !user?.id) return;
    setGateSubmitting(true);
    try {
      const logged = await logPreShipGate(supabase, {
        taskId: task.id,
        state,
        completedBy: user.id,
        completedByName: userProfile?.name || userProfile?.email || null,
        viaSource: 'hq',
      });
      if (!logged) {
        toast({
          title: 'Gate log failed',
          description: "Task wasn't completed. Try again — if it keeps failing, ping the engineering channel.",
          variant: 'destructive',
        });
        return;
      }
      // Gate passed + logged. Now flip status.
      await performSave();
      setGateOpen(false);
    } catch (err) {
      console.error('[PreShipGate] confirm failed:', err);
      toast({
        title: 'Complete failed',
        description: err instanceof Error ? err.message : 'Failed to complete task',
        variant: 'destructive',
      });
    } finally {
      setGateSubmitting(false);
    }
  };

  const handleSaveAsTemplate = async () => {
    if (!task) return;
    setSavingTemplate(true);
    try {
      const template = await TaskService.saveTaskAsTemplate(
        task.id,
        form.task_name || task.task_name,
        user?.id || null
      );
      if (template) {
        toast({ title: 'Template saved', description: `"${template.name}" template created.` });
      }
    } catch (err) {
      console.error('Error saving as template:', err);
      toast({ title: 'Save failed', description: err instanceof Error ? err.message : 'Failed to save as template', variant: 'destructive' });
    } finally {
      setSavingTemplate(false);
    }
  };

  const isEditing = !!task;

  // [2026-10-27] Unsaved-changes guard (UX audit #5) — asks before an
  // Escape / outside-click / × close throws away a dirty form.
  const guard = useUnsavedGuard({ open, value: form, onOpenChange, resetKey: task?.id ?? 'new' });

  return (
    <Dialog open={open} onOpenChange={guard.onOpenChange}>
      <DialogContent {...guard.contentProps} className="sm:max-w-[750px] max-h-[90vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle>{isEditing ? 'Edit Task' : 'Add Task'}</DialogTitle>
          <DialogDescription>
            {isEditing ? 'Update task details, add comments, or attach files.' : 'Create a new task for the team.'}
          </DialogDescription>
        </DialogHeader>

        {isEditing ? (
          <Tabs value={activeDetailTab} onValueChange={setActiveDetailTab} className="flex-1 min-h-0 flex flex-col">
            <TabsList className="bg-gray-100 w-full justify-start flex-wrap">
              <TabsTrigger value="details" className="text-xs">Details</TabsTrigger>
              {hasDeliverable && <TabsTrigger value="workflow" className="text-xs">Workflow</TabsTrigger>}
              <TabsTrigger value="checklist" className="text-xs">Checklist</TabsTrigger>
              <TabsTrigger value="subtasks" className="text-xs">Subtasks</TabsTrigger>
              <TabsTrigger value="comments" className="text-xs">Comments</TabsTrigger>
              <TabsTrigger value="attachments" className="text-xs">Attachments</TabsTrigger>
            </TabsList>

            <TabsContent value="details" className="flex-1 overflow-y-auto mt-3 px-1 pb-4">
              {renderFormFields()}
              {/* [2026-06-11] Pre-Ship Gate history. Collapsed by default
                  per Jdot spec; expanding lazy-fetches the log rows for
                  this task. Reverse-chrono so the most recent gate pass
                  is at the top. Survives reopen/recomplete cycles. */}
              {task && <PreShipGateHistory taskId={task.id} />}
            </TabsContent>

            {hasDeliverable && (
              <TabsContent value="workflow" className="flex-1 overflow-y-auto mt-3 px-1 pb-4">
                {task && <DeliverableProgressTracker parentTaskId={task.id} />}
              </TabsContent>
            )}

            <TabsContent value="checklist" className="flex-1 overflow-y-auto mt-3 px-1 pb-4">
              {task && <TaskChecklist taskId={task.id} />}
            </TabsContent>

            <TabsContent value="subtasks" className="flex-1 overflow-y-auto mt-3 px-1 pb-4">
              {task && <SubtaskList parentTaskId={task.id} />}
            </TabsContent>

            <TabsContent value="comments" className="flex-1 overflow-y-auto mt-3 px-1 pb-4">
              {task && <TaskComments taskId={task.id} />}
            </TabsContent>

            <TabsContent value="attachments" className="flex-1 overflow-y-auto mt-3 px-1 pb-4">
              {task && <TaskAttachments taskId={task.id} />}
            </TabsContent>
          </Tabs>
        ) : (
          <div className="flex-1 overflow-y-auto px-1 pb-4">
            {renderFormFields()}
          </div>
        )}

        <DialogFooter className="border-t border-cream-100 pt-3 mt-0 flex-wrap gap-2">
          {isEditing && (
            <Button
              variant="outline"
              size="sm"
              className="text-xs mr-auto"
              onClick={handleSaveAsTemplate}
              disabled={savingTemplate}
            >
              <FileText className="h-3 w-3 mr-1" />
              {savingTemplate ? 'Saving...' : 'Save as Template'}
            </Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="brand" onClick={handleSubmit} disabled={!form.task_name.trim() || !form.task_type || submitting}>
            {submitting ? (
              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white" />
            ) : isEditing ? 'Save Changes' : 'Add Task'}
          </Button>
        </DialogFooter>
      </DialogContent>

      {/* [2026-06-11] Pre-Ship Gate — forcing function on client-linked
          task completion. Mounted as a sibling Dialog so it overlays on
          top of the TaskDetailModal. Hidden when not entering 'complete'
          status on a client task. See handleSubmit + handleGateConfirm. */}
      <PreShipGateModal
        open={gateOpen}
        taskName={form.task_name || (task as any)?.task_name || null}
        onConfirm={handleGateConfirm}
        onCancel={() => setGateOpen(false)}
        submitting={gateSubmitting}
      />
    </Dialog>
  );

  function renderFormFields() {
    return (
      <div className="space-y-4">
        {/* Task Name */}
        <div className="grid gap-2">
          <Label>Task Name <span className="text-rose-500">*</span></Label>
          <Input
            value={form.task_name}
            onChange={(e) => setForm({ ...form, task_name: e.target.value })}
            placeholder="Enter task name"
            className="focus-brand"
          />
        </div>

        {/* Description */}
        <div className="grid gap-2">
          <Label>Description</Label>
          <div className="task-editor-wrapper">
            <style jsx global>{`
              .task-editor-wrapper {
                height: 200px;
                min-height: 150px;
                max-height: 50vh;
                overflow-y: auto;
                border: 1px solid rgb(var(--c-gray-200));
                border-radius: 0.375rem;
                resize: vertical;
              }
              .task-editor-wrapper .ql-toolbar {
                position: sticky;
                top: 0;
                z-index: 10;
                background: var(--surface);
                border-top: none;
                border-left: none;
                border-right: none;
              }
              .task-editor-wrapper .ql-container {
                border: none;
                min-height: 120px;
              }
            `}</style>
            <ReactQuill
              theme="snow"
              value={form.description}
              onChange={(value) => setForm({ ...form, description: value })}
              modules={{
                toolbar: [
                  [{ 'header': [1, 2, 3, false] }],
                  ['bold', 'italic', 'underline'],
                  [{ 'list': 'ordered'}, { 'list': 'bullet' }],
                  [{ 'indent': '-1'}, { 'indent': '+1' }],
                  ['link'],
                  ['clean']
                ],
              }}
              placeholder="Add a description..."
              className="bg-white"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          {/* Assigned To */}
          <div className="grid gap-2">
            <Label>Assigned To</Label>
            <Select value={form.assigned_to} onValueChange={(v) => setForm({ ...form, assigned_to: v })}>
              <SelectTrigger className="focus-brand"><SelectValue placeholder="Select team member" /></SelectTrigger>
              <SelectContent>
                {teamMembers.map((m) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {/* Due Date */}
          <div className="grid gap-2">
            <Label>Due Date</Label>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className="focus-brand justify-start text-left font-normal"
                  style={{ borderColor: 'var(--hairline)', backgroundColor: 'var(--surface)', color: form.due_date ? 'var(--ink)' : 'var(--ink-faint)' }}
                >
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {form.due_date ? formatDate(form.due_date) : 'Select date'}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={form.due_date}
                  onSelect={(date) => setForm({ ...form, due_date: date || undefined })}
                  initialFocus
                  classNames={{ day_selected: 'text-white hover:text-white focus:text-white' }}
                  modifiersStyles={{ selected: { backgroundColor: 'rgb(var(--c-brand))' } }}
                />
              </PopoverContent>
            </Popover>
          </div>
        </div>

        {/* [Frequency consolidation, May 2026] Frequency dropdown
            removed — was a redundant second control for the same
            concept as the RecurringConfigEditor below. The tasks.frequency
            DB column is auto-derived on save: 'one-time' when no
            recurring_config, 'recurring' otherwise. Legacy fallback
            paths in lib/taskService still read frequency, so the column
            stays populated for back-compat. */}
        <div className="grid gap-2">
          {/* Task Type */}
          <Label>Task Type <span className="text-rose-500">*</span></Label>
          <Select value={form.task_type} onValueChange={(v) => setForm({ ...form, task_type: v })}>
            <SelectTrigger className="focus-brand"><SelectValue placeholder="Select type" /></SelectTrigger>
            <SelectContent>
              {TASK_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        {/* Linked initiative — Dashboard v2: ties this task to a
            strategic thread for Layer 1 rollups. */}
        <div className="grid gap-2">
          <Label>Linked Initiative <span className="text-xs text-gray-500">(optional)</span></Label>
          <Select
            value={form.linked_initiative || '_none'}
            onValueChange={(v) => setForm({ ...form, linked_initiative: v === '_none' ? '' : v })}
          >
            <SelectTrigger className="focus-brand">
              <SelectValue placeholder="Not linked" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="_none">Not linked</SelectItem>
              {initiatives.map(i => (
                <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Ad-hoc flag — Dashboard v2: surfaces under Layer 1 as a
            separate signal (counts up, not filtered). Use for fires,
            surprise asks, unplanned threads. */}
        <div className="flex items-start gap-3 px-1 py-2">
          <Checkbox
            id="task-is-ad-hoc"
            checked={form.is_ad_hoc}
            onCheckedChange={(checked) => setForm({ ...form, is_ad_hoc: !!checked })}
            className="mt-0.5"
          />
          <Label htmlFor="task-is-ad-hoc" className="text-sm leading-tight cursor-pointer">
            Ad-hoc work
            <span className="block text-xs text-ink-500 mt-0.5">Unplanned / reactive. Surfaces on the priority dashboard.</span>
          </Label>
        </div>

        <div className="grid grid-cols-2 gap-4">
          {/* Status */}
          <div className="grid gap-2">
            <Label>Status</Label>
            <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
              <SelectTrigger className="focus-brand"><SelectValue placeholder="Select status" /></SelectTrigger>
              <SelectContent>
                {STATUSES.map((s) => {
                  const cfg = STATUS_CONFIG[s];
                  const Icon = cfg.icon;
                  return (
                    <SelectItem key={s} value={s}>
                      <div className="flex items-center gap-2">
                        <Icon className={`h-3.5 w-3.5 ${cfg.color}`} />
                        {cfg.label}
                      </div>
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          {/* Priority (auto-computed from due date) */}
          <div className="grid gap-2">
            <Label className="flex items-center gap-1.5">Priority <span className="text-[10px] text-gray-400 font-normal">(auto)</span></Label>
            {(() => {
              const level = getComputedPriority(form.due_date, form.status);
              const cfg = PRIORITY_CONFIG[level] || PRIORITY_CONFIG.low;
              const Icon = cfg.icon;
              return (
                <div className={`flex items-center gap-2 px-3 py-2 rounded-md border border-gray-200 ${cfg.bg}`}>
                  <Icon className={`h-4 w-4 ${cfg.color}`} />
                  <span className={`text-sm font-medium ${cfg.color}`}>{cfg.label}</span>
                  {!form.due_date && <span className="text-[10px] text-gray-400 ml-auto">Set due date to auto-prioritize</span>}
                </div>
              );
            })()}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          {/* Client */}
          <div className="grid gap-2">
            <Label>Client</Label>
            {userProfile?.role === 'admin' || userProfile?.role === 'super_admin' ? (
              <Select value={form.client_id} onValueChange={(v) => setForm({ ...form, client_id: v === '_none' ? '' : v })}>
                <SelectTrigger className="focus-brand"><SelectValue placeholder="Select client" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">No client</SelectItem>
                  {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <div className="focus-brand flex items-center text-sm text-gray-700 bg-gray-50 cursor-not-allowed">
                {form.client_id && clients.find(c => c.id === form.client_id)?.name || 'No client'}
              </div>
            )}
          </div>

          {/* Link */}
          <div className="grid gap-2">
            <Label>Link</Label>
            <Input
              value={form.link}
              onChange={(e) => setForm({ ...form, link: e.target.value })}
              placeholder="https://..."
              className="focus-brand"
            />
          </div>
        </div>

        {/* [HQ Tasks ↔ Action Board link, May 2026] Client action item
            picker. Only renders when a client is selected — action items
            are scoped per client, so no picker is meaningful without one.
            Groups options by milestone for context. Completed items are
            shown but visually muted. */}
        {form.client_id && (userProfile?.role === 'admin' || userProfile?.role === 'super_admin') && (
          <div className="grid gap-2">
            <Label className="flex items-center gap-2">
              Linked client task
              <span className="text-[10px] text-gray-400 font-normal">Optional — ties this internal task to a client Action Board item</span>
            </Label>
            <Select
              value={form.client_action_item_id || '_none'}
              onValueChange={(v) => setForm({ ...form, client_action_item_id: v === '_none' ? '' : v })}
            >
              <SelectTrigger className="focus-brand">
                <SelectValue placeholder={actionItems.length === 0 ? 'No action items for this client yet' : 'Select an action item…'} />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value="_none">No link</SelectItem>
                {actionItems.length > 0 && (
                  (() => {
                    // Group by milestone for readability — admins know the
                    // milestone structure better than the raw text.
                    const groups = new Map<string, ActionItemOption[]>();
                    for (const a of actionItems) {
                      const k = a.milestone_name || '(No milestone)';
                      const arr = groups.get(k) || [];
                      arr.push(a);
                      groups.set(k, arr);
                    }
                    return Array.from(groups.entries()).flatMap(([msName, items]) => [
                      <div key={`hdr-${msName}`} className="px-2 py-1 text-[10px] uppercase tracking-wide text-gray-400 font-semibold">
                        {msName}
                      </div>,
                      ...items.map(a => (
                        <SelectItem key={a.id} value={a.id}>
                          <span className={a.is_done ? 'text-gray-400 line-through' : ''}>
                            {a.text}
                          </span>
                          {a.is_done && <span className="ml-2 text-[10px] text-gray-400">done</span>}
                        </SelectItem>
                      )),
                    ]);
                  })()
                )}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* Recurring Config */}
        <RecurringConfigEditor
          value={form.recurring_config as any}
          onChange={(config) => setForm({ ...form, recurring_config: config })}
        />

        {/* Latest Comment (kept for backward compat, only for non-edit mode) */}
        {!isEditing && (
          <div className="grid gap-2">
            <Label>Comment</Label>
            <Textarea
              value={form.latest_comment}
              onChange={(e) => setForm({ ...form, latest_comment: e.target.value })}
              placeholder="Add an initial comment..."
              className="focus-brand"
              rows={2}
            />
          </div>
        )}
      </div>
    );
  }
}

// ─── Pre-Ship Gate history block ───────────────────────────────────

type PreShipGateRow = {
  id: string;
  completed_at: string;
  completed_by_name: string | null;
  via_source: 'hq' | 'tg';
  check_1_read_not_skimmed: boolean;
  check_2_makes_sense_to_client: boolean;
  check_3_campaign_specific_insight: boolean;
  check_4_clean_execution: boolean;
  check_5_not_ai_replaceable: boolean;
};

/**
 * Collapsed-by-default block at the bottom of the Details tab. Lazy-fetches
 * gate-pass log rows when expanded. Each row renders the actor + timestamp
 * + HQ/TG pill + a row of 5 tiny boxes showing the checkbox state (all
 * green because the gate only passes when all 5 are true — but rendered
 * explicitly so the audit story is unambiguous).
 */
function PreShipGateHistory({ taskId }: { taskId: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<PreShipGateRow[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || rows !== null) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const { data } = await (supabase as any)
          .from('pre_ship_gate_log')
          .select('id, completed_at, completed_by_name, via_source, check_1_read_not_skimmed, check_2_makes_sense_to_client, check_3_campaign_specific_insight, check_4_clean_execution, check_5_not_ai_replaceable')
          .eq('task_id', taskId)
          .order('completed_at', { ascending: false })
          .limit(50);
        if (!cancelled) setRows((data || []) as PreShipGateRow[]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, rows, taskId]);

  // Hide entirely until the user expands. Once they expand, show the
  // header in the same row + the list. Pattern matches the "strategic
  // notes history" disclosure on /clients.
  return (
    <div className="mt-6 border-t border-cream-200 pt-3">
      <button
        type="button"
        onClick={() => setOpen(prev => !prev)}
        className="inline-flex items-center gap-1.5 text-xs text-ink-warm-500 hover:text-brand transition-colors"
      >
        <span className={`transition-transform ${open ? 'rotate-90' : ''}`}>▸</span>
        <span>Pre-Ship Gate history{rows && rows.length > 0 ? ` · ${rows.length} pass${rows.length === 1 ? '' : 'es'}` : ''}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          {loading ? (
            <p className="text-xs text-ink-warm-500 italic">Loading…</p>
          ) : !rows || rows.length === 0 ? (
            <p className="text-xs text-ink-warm-500 italic">No Pre-Ship Gate passes recorded for this task.</p>
          ) : (
            rows.map(r => {
              const states = [
                r.check_1_read_not_skimmed,
                r.check_2_makes_sense_to_client,
                r.check_3_campaign_specific_insight,
                r.check_4_clean_execution,
                r.check_5_not_ai_replaceable,
              ];
              return (
                <div key={r.id} className="text-xs flex items-center gap-2 flex-wrap py-1.5 px-2 border border-cream-200 rounded bg-cream-50/40">
                  <span className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                    r.via_source === 'hq'
                      ? 'bg-sky-100 text-sky-700'
                      : 'bg-purple-100 text-purple-700'
                  }`}>
                    {r.via_source}
                  </span>
                  <span className="font-medium text-ink-warm-900">
                    {r.completed_by_name || 'Unknown'}
                  </span>
                  <span className="text-ink-warm-500 tabular-nums">
                    {formatDateTime(r.completed_at)}
                  </span>
                  <div className="flex items-center gap-0.5 ml-auto">
                    {states.map((s, i) => (
                      <span
                        key={i}
                        className={`w-3 h-3 rounded-sm border ${s ? 'bg-emerald-500 border-emerald-500' : 'bg-rose-100 border-rose-300'}`}
                        title={`Checkbox ${i + 1}: ${s ? 'passed' : 'failed'}`}
                      />
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

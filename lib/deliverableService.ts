import { supabase } from './supabase';
import { TaskService, Task } from './taskService';
import { resolveStintId } from './stintAnchor';
import { fetchAllRows } from './paginateSelect';
import { resolveActionItemsForSteps } from './actionBoardService';

// ==================== TYPES ====================

export type DeliverableTemplate = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  category: 'client' | 'internal' | 'bd';
  icon: string;
  color: string;
  is_active: boolean;
  version: number;
  /** [Week View §7b] 'stations': read from records, nothing generated.
   *  'tasks': generates HQ tasks when run, as before. Never both. */
  run_mode?: 'tasks' | 'stations';
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type DeliverableTemplateStep = {
  id: string;
  template_id: string;
  step_name: string;
  step_order: number;
  description: string | null;
  default_role: string;
  role_label: string;
  estimated_duration_days: number;
  /** Days after the cycle start this step is due (0 = same day). Replaces
   *  cumulative estimated_duration_days for scheduling [Bolt 2026-07-15]. */
  day_offset: number;
  task_type: string;
  checklist_items: string[];
  is_blocking: boolean;
  /** Per-step override of the global role owner. NULL = follow
   *  the role. [2026-08-06] */
  default_assignee_id: string | null;
} & Partial<StationFields>;

/** Station fields on a step row (Week View spec v19 §4, §7b). Null on Tasks templates. */
export type StationFields = {
  due_kind: 'day' | 'all_week' | 'date' | null;
  /** 'day': days after the week's Monday (0 = Mon, 7 = the following Mon). */
  due_day: number | null;
  /** 'all_week': needs-attention flag from this day. */
  check_from_day: number | null;
  proof_type: ProofType | null;
  proof_config: Record<string, unknown>;
  reads_week: 'this' | 'next';
  client_visibility: 'internal' | 'client' | 'locked';
  client_label: string | null;
  in_scorecard: boolean;
  skip_last_week: boolean;
};

export type ProofType =
  | 'record_status' | 'field_edited' | 'brief_saved' | 'file_shared'
  | 'call_note_saved' | 'count_entered' | 'marked_done';

/** Who a step lands on before the wizard's run-time picker touches it. */
export function resolveStepOwner(
  step: Pick<DeliverableTemplateStep, 'default_role' | 'default_assignee_id'>,
  roleOwners: Record<string, string> | null | undefined,
): string | null {
  return step.default_assignee_id
    || (step.default_role ? (roleOwners?.[step.default_role] ?? null) : null);
}

export type Deliverable = {
  id: string;
  template_id: string;
  parent_task_id: string;
  client_id: string | null;
  title: string;
  status: 'active' | 'complete' | 'cancelled';
  role_assignments: Record<string, string>;
  start_date: string | null;
  target_completion: string | null;
  metadata: Record<string, any>;
  actual_duration_days: number | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type DeliverableWithProgress = Deliverable & {
  template: DeliverableTemplate;
  completedSteps: number;
  totalSteps: number;
  parentTask: Task | null;
  subtasks: Task[];
};

export type CreateDeliverableConfig = {
  templateId: string;
  title: string;
  clientId: string | null;
  startDate: string;
  priority: string;
  /** Default assignment by role — used when stepAssignments doesn't
   *  override for a given step. Multiple steps can share a role; this
   *  used to mean "all those steps go to the same person", which the
   *  team flagged as a bug 2026-05-07 (Client Onboarding has 8 steps
   *  with the same role → all dumped on one person). The wizard now
   *  populates stepAssignments instead, so roleAssignments stays for
   *  back-compat callers but is the FALLBACK, not the primary source. */
  roleAssignments: Record<string, { userId: string; userName: string }>;
  /** Per-step assignment override, keyed by step.id. Populated by the
   *  DeliverableWizard so users can pick a different assignee per
   *  step even when multiple steps share a default_role. */
  stepAssignments?: Record<string, { userId: string; userName: string }>;
  dueDateOverrides?: Record<number, string>; // stepOrder -> date override
  /** step.id[] to SKIP when spawning — lets the run wizard drop steps the
   *  user doesn't want for this run [Andy 2026-07-16]. */
  excludeStepIds?: string[];
  createdBy: string;
  createdByName: string;
};

// ==================== SERVICE ====================

export class DeliverableService {

  // ---- Templates ----

  /** Templates that can be RUN (wizard, SOPs). Stations templates are
   *  excluded: they are read from records, never run. [Week View §7b] */
  static async getTemplates(): Promise<DeliverableTemplate[]> {
    try {
      const { data, error } = await supabase
        .from('deliverable_templates')
        .select('*')
        .eq('is_active', true)
        .neq('run_mode', 'stations')
        .order('name');

      if (error) throw error;
      return (data as DeliverableTemplate[]) || [];
    } catch (error) {
      console.error('Error fetching deliverable templates:', error);
      throw error;
    }
  }

  /** Templates page: every active template plus every Stations template
   *  (Stations templates stay inactive until Week View ships, so the old
   *  app can't run them). */
  static async getTemplatesForEditor(): Promise<DeliverableTemplate[]> {
    const { data, error } = await (supabase as any)
      .from('deliverable_templates')
      .select('*')
      .or('is_active.eq.true,run_mode.eq.stations')
      .order('name');
    if (error) throw error;
    return (data as DeliverableTemplate[]) || [];
  }

  /** template_id -> client names using it ("Used by" chips). Counts live
   *  recurring task cycles and client station setups. */
  static async getTemplateUsage(): Promise<Record<string, string[]>> {
    const [rec, st] = await Promise.all([
      (supabase as any).from('recurring_deliverables')
        .select('template_id, active, client:clients!inner(name, is_active, archived_at)')
        .eq('active', true).eq('client.is_active', true).is('client.archived_at', null),
      (supabase as any).from('client_station_setups')
        .select('template_id, active, client:clients!inner(name, is_active, archived_at)')
        .eq('active', true).eq('client.is_active', true).is('client.archived_at', null),
    ]);
    const out: Record<string, string[]> = {};
    for (const r of [...((rec.data ?? []) as any[]), ...((st.data ?? []) as any[])]) {
      const name = r.client?.name;
      if (!name) continue;
      (out[r.template_id] ??= []);
      if (!out[r.template_id].includes(name)) out[r.template_id].push(name);
    }
    for (const k of Object.keys(out)) out[k].sort();
    return out;
  }

  /**
   * The role vocabulary actually in use across every template's steps.
   *
   * [2026-08-06 per Andy] Role Key / Role Label were free-text inputs with
   * nothing but a placeholder to go on, so each new step invented its own
   * key. That produced 28 blank keys, two capitalized ones that can never
   * match (`Handoff`, `Message`), and near-duplicate pairs (writer vs
   * comms_writer, analyst vs data_analyst). Since assignment resolves by
   * exact key, a near-duplicate silently loses its role default.
   *
   * There's no roles table to read from — `users.role` is permissions
   * (member/admin/super_admin), not job function — so the vocabulary IS the
   * existing data. Returned usage-first so the four keys that carry the
   * roster (client_lead, campaign_ops, partner_lead, comms_writer) sit at
   * the top of the picker.
   *
   * `label` is the most-used label for that key, which is what makes the
   * picker self-correcting: pick `client_lead` and you get "Client Lead",
   * not the one-off "Client Lead + Dev" that drifted in.
   */
  static async getRoleVocabulary(): Promise<Array<{ key: string; label: string; uses: number }>> {
    const { data, error } = await supabase
      .from('deliverable_template_steps')
      .select('default_role, role_label');
    if (error) throw error;

    // key -> { total uses, label -> count } so the winning label is the
    // popular one rather than whichever row happened to come back first.
    const byKey = new Map<string, { uses: number; labels: Map<string, number> }>();
    for (const row of (data ?? []) as Array<{ default_role: string | null; role_label: string | null }>) {
      const key = (row.default_role || '').trim();
      if (!key) continue; // blanks aren't a vocabulary entry — they're the gap
      const entry = byKey.get(key) ?? { uses: 0, labels: new Map<string, number>() };
      entry.uses += 1;
      const label = (row.role_label || '').trim();
      if (label) entry.labels.set(label, (entry.labels.get(label) ?? 0) + 1);
      byKey.set(key, entry);
    }

    return Array.from(byKey.entries())
      .map(([key, { uses, labels }]) => {
        const best = Array.from(labels.entries()).sort((a, b) => b[1] - a[1])[0];
        return { key, label: best?.[0] ?? key, uses };
      })
      .sort((a, b) => b.uses - a.uses || a.key.localeCompare(b.key));
  }

  // ---- Role owners (global) ----

  /** role_key -> user_id, one map for every template. [2026-08-06 per Andy] */
  static async getRoleOwners(): Promise<Record<string, string>> {
    // `as any` on the table name: lib/database.types.ts is generated and
    // predates this table. Same escape hatch the rest of the file uses for
    // columns newer than the last type regen.
    const { data, error } = await (supabase as any)
      .from('deliverable_role_owners')
      .select('role_key, user_id');
    if (error) throw error;
    return Object.fromEntries(
      ((data ?? []) as Array<{ role_key: string; user_id: string }>)
        .map((r) => [r.role_key, r.user_id]),
    ) as Record<string, string>;
  }

  /**
   * Replace the whole map.
   *
   * Delete-then-insert rather than upsert: the dialog always sends every role
   * in the vocabulary, so a role the user just cleared has to actually
   * disappear. An upsert would leave it behind.
   */
  static async setRoleOwners(
    owners: Record<string, string>,
    updatedBy?: string | null,
  ): Promise<void> {
    const rows = Object.entries(owners)
      .filter(([k, v]) => !!k && !!v)
      .map(([role_key, user_id]) => ({
        role_key, user_id, updated_by: updatedBy ?? null, updated_at: new Date().toISOString(),
      }));

    const { error: delErr } = await (supabase as any)
      .from('deliverable_role_owners')
      .delete()
      .not('role_key', 'is', null);   // unconditional delete needs a filter
    if (delErr) throw delErr;

    if (rows.length === 0) return;
    const { error } = await (supabase as any).from('deliverable_role_owners').insert(rows);
    if (error) throw error;
  }

  /**
   * Who has actually been doing each role, from the tasks past runs spawned.
   *
   * Powers the "Use history" button — the alternative is asking someone to
   * recall who normally does `comms_writer` across 77 past tasks. Subtasks are
   * matched back to their step by (template, sort_order), which is how the
   * spawner writes them.
   *
   * Returns every candidate with counts, not just the winner: `client_lead`
   * splits 45/27 between two people, and a UI that hid the runner-up would
   * present a coin-flip as a fact.
   */
  static async getRoleAssignmentHistory(): Promise<
    Record<string, Array<{ userId: string; times: number }>>
  > {
    const { data, error } = await supabase.rpc('deliverable_role_history' as any);
    if (error) throw error;

    const out: Record<string, Array<{ userId: string; times: number }>> = {};
    for (const row of (data ?? []) as Array<{ role_key: string; user_id: string; times: number }>) {
      (out[row.role_key] ??= []).push({ userId: row.user_id, times: Number(row.times) });
    }
    for (const k of Object.keys(out)) out[k].sort((a, b) => b.times - a.times);
    return out;
  }

  static async getTemplateWithSteps(id: string): Promise<{ template: DeliverableTemplate; steps: DeliverableTemplateStep[] } | null> {
    try {
      const { data: template, error: tErr } = await supabase
        .from('deliverable_templates')
        .select('*')
        .eq('id', id)
        .single();

      if (tErr) {
        if (tErr.code === 'PGRST116') return null;
        throw tErr;
      }

      const { data: steps, error: sErr } = await supabase
        .from('deliverable_template_steps')
        .select('*')
        .eq('template_id', id)
        .order('step_order');

      if (sErr) throw sErr;

      return {
        template: template as DeliverableTemplate,
        steps: (steps as DeliverableTemplateStep[]) || [],
      };
    } catch (error) {
      console.error('Error fetching template with steps:', error);
      throw error;
    }
  }

  // ---- Create Deliverable (wizard submit) ----

  static async createDeliverable(config: CreateDeliverableConfig): Promise<{
    deliverable: Deliverable;
    parentTask: Task;
    subtasks: Task[];
  }> {
    const templateData = await this.getTemplateWithSteps(config.templateId);
    if (!templateData) throw new Error('Template not found');

    const { template, steps: allSteps } = templateData;
    // Drop any steps the caller chose to skip for this run [Andy 2026-07-16].
    const excludeSet = new Set(config.excludeStepIds || []);
    const steps = allSteps.filter(s => !excludeSet.has(s.id));
    if (steps.length === 0) throw new Error('At least one step must be kept.');

    // 1. Create parent task
    const parentTask = await TaskService.createTask({
      task_name: config.title,
      task_type: template.category === 'bd' ? 'Marketing & Sales' : 'Client Delivery',
      frequency: 'one-time',
      status: 'in_progress',
      priority: config.priority,
      client_id: config.clientId || null,
      assigned_to: config.createdBy,
      assigned_to_name: config.createdByName,
      created_by: config.createdBy,
      created_by_name: config.createdByName,
      due_date: config.startDate,
      description: `<p>Deliverable: ${template.name}</p><p>${template.description || ''}</p>`,
    });

    // 2. Build role_assignments as { role_key: user_id }
    const roleAssignmentsFlat: Record<string, string> = {};
    for (const [role, info] of Object.entries(config.roleAssignments)) {
      roleAssignmentsFlat[role] = info.userId;
    }

    // Target completion = the latest step's day_offset (no longer the SUM of
    // durations, which over-inflated the timeline) [Bolt 2026-07-15].
    const maxOffset = steps.reduce((max, s) => Math.max(max, s.day_offset || 0), 0);
    const targetDate = new Date(config.startDate);
    targetDate.setDate(targetDate.getDate() + maxOffset);
    const targetCompletion = targetDate.toISOString().split('T')[0];

    // 3. Insert deliverables record
    // [2026-07-27] Anchor to the client's stint — this path never set it, so
    // 20 of 32 deliverables carried no stint_id and dropped out of any
    // per-stint query. Dated by the deliverable's own start_date so a row
    // created for a future term anchors to that term, not today's.
    const deliverableStintId = await resolveStintId(supabase, config.clientId, config.startDate);

    const { data: deliverable, error: dErr } = await supabase
      .from('deliverables')
      .insert({
        template_id: config.templateId,
        parent_task_id: parentTask.id,
        client_id: config.clientId || null,
        stint_id: deliverableStintId,
        title: config.title,
        status: 'active',
        role_assignments: roleAssignmentsFlat,
        start_date: config.startDate,
        target_completion: targetCompletion,
        metadata: { template_name: template.name, template_slug: template.slug },
        created_by: config.createdBy,
      })
      .select()
      .single();

    if (dErr) throw dErr;

    // Update parent task due_date to target completion
    await TaskService.updateTask(parentTask.id, { due_date: targetCompletion });

    // [2026-07-28] Action Board link. Resolve which client-facing board item
    // (if any) each SOP step drives, so the subtask can carry
    // client_action_item_id. The live trg_tasks_propagate_milestone then
    // flips the board item whenever the task completes — from ANY of the nine
    // paths that mark a task done, including the Telegram handlers that write
    // with the service role and never touch TaskService.
    //
    // Empty map for clients with no mapped board (older board vintages, or no
    // board at all). A subtask with no link behaves exactly as before.
    const actionItemByStep = config.clientId
      ? await resolveActionItemsForSteps(supabase, config.clientId, steps.map(s => s.id))
      : new Map<string, string>();

    // 4. Create subtasks for each step. Due = startDate + step.day_offset, so
    //    offset-0 steps land on the start day and steps can share a day.
    const subtasks: Task[] = [];

    for (const step of steps) {
      const dueDate = config.dueDateOverrides?.[step.step_order]
        || (() => {
          const d = new Date(config.startDate);
          d.setDate(d.getDate() + (step.day_offset || 0));
          return d.toISOString().split('T')[0];
        })();

      // Per-step assignment wins over role-based default (2026-05-07
      // fix: was assigning all steps with the same role to one person,
      // which broke for templates like "Client Onboarding - Internal
      // Setup" where 8 steps share a single role).
      const assignee =
        config.stepAssignments?.[step.id] ??
        config.roleAssignments[step.default_role];

      const subtask = await TaskService.createTask({
        task_name: `${step.step_order}. ${step.step_name}`,
        parent_task_id: parentTask.id,
        task_type: step.task_type,
        frequency: 'one-time',
        status: 'to_do',
        priority: config.priority,
        client_id: config.clientId || null,
        assigned_to: assignee?.userId || config.createdBy,
        assigned_to_name: assignee?.userName || config.createdByName,
        created_by: config.createdBy,
        created_by_name: config.createdByName,
        due_date: dueDate,
        description: step.description || '',
        sort_order: step.step_order,
        client_action_item_id: actionItemByStep.get(step.id) || null,
      });

      // 5. Add checklist items
      const checklistItems = Array.isArray(step.checklist_items) ? step.checklist_items : [];
      for (let i = 0; i < checklistItems.length; i++) {
        const text = typeof checklistItems[i] === 'string' ? checklistItems[i] : String(checklistItems[i]);
        await TaskService.addChecklistItem(subtask.id, text, i);
      }

      subtasks.push(subtask);
    }

    return {
      deliverable: deliverable as Deliverable,
      parentTask,
      subtasks,
    };
  }

  // ---- Spawn from Template (cron-friendly, unassigned) ----

  /**
   * [2026-06-11] Spawn a deliverable from a template with all tasks
   * UNASSIGNED. Used by /api/cron/spawn-recurring-deliverables to
   * auto-generate weekly deliverables per active client per
   * HQ Deliverable Templates spec § Template 2 Notes:
   *   "should auto-generate as a recurring deliverable per active
   *    client, every week."
   *
   * Differs from `createDeliverable` in two deliberate ways:
   *   1. assigned_to is NULL (not falling back to createdBy). CMs claim
   *      tasks from the unassigned bucket Monday morning during normal
   *      triage. Better than the manual wizard because there's no
   *      "remember to run this" risk.
   *   2. role_assignments is empty {} — the cron has no UX surface to
   *      pick assignees, and per-step assignment is a CM judgment call
   *      that should happen at claim time, not spawn time.
   *
   * Idempotency: the caller (cron) checks last_fired_at on the
   * recurring_deliverables row before calling. This method does NOT
   * defend against duplicates — calling twice in a day creates two
   * task trees.
   */
  static async spawnFromTemplateUnassigned(opts: {
    templateId: string;
    clientId: string;
    title: string;
    startDate: string;        // YYYY-MM-DD
    createdBy: string | null; // System user (Andy/Bolt) for audit trail
    createdByName: string | null;
    priority?: string;
  }): Promise<{ deliverable: Deliverable; parentTask: Task; subtasks: Task[] }> {
    const templateData = await this.getTemplateWithSteps(opts.templateId);
    if (!templateData) throw new Error('Template not found');
    const { template, steps } = templateData;

    const priority = opts.priority || 'medium';

    // 1. Parent task — unassigned, in_progress.
    const parentTask = await TaskService.createTask({
      task_name: opts.title,
      task_type: template.category === 'bd' ? 'Marketing & Sales' : 'Client Delivery',
      frequency: 'one-time',
      status: 'in_progress',
      priority,
      client_id: opts.clientId,
      assigned_to: null,
      assigned_to_name: null,
      created_by: opts.createdBy,
      created_by_name: opts.createdByName,
      due_date: opts.startDate,
      description: `<p>Deliverable: ${template.name}</p><p>${template.description || ''}</p><p><em>Auto-spawned by recurring cron.</em></p>`,
    });

    // 2. Target completion = latest step's day_offset (was sum of durations).
    const maxOffset = steps.reduce((max, s) => Math.max(max, s.day_offset || 0), 0);
    const target = new Date(opts.startDate);
    target.setDate(target.getDate() + maxOffset);
    const targetCompletion = target.toISOString().slice(0, 10);

    // 3. Deliverable row
    // [2026-07-27] Same stint anchoring as the manual path above. This is the
    // recurring-cron path, so it fires unattended every Monday — leaving it
    // unanchored is how the gap kept growing without anyone touching the UI.
    const recurringStintId = await resolveStintId(supabase, opts.clientId, opts.startDate);

    const { data: deliverable, error: dErr } = await supabase
      .from('deliverables')
      .insert({
        template_id: opts.templateId,
        parent_task_id: parentTask.id,
        client_id: opts.clientId,
        stint_id: recurringStintId,
        title: opts.title,
        status: 'active',
        role_assignments: {},
        start_date: opts.startDate,
        target_completion: targetCompletion,
        metadata: {
          template_name: template.name,
          template_slug: template.slug,
          source: 'recurring_cron',
          auto_spawned_at: new Date().toISOString(),
        },
        created_by: opts.createdBy,
      })
      .select()
      .single();
    if (dErr) throw dErr;

    // Sync parent task due_date to target completion
    await TaskService.updateTask(parentTask.id, { due_date: targetCompletion });

    // 4. Subtask per step — all unassigned. Due = startDate + step.day_offset.
    const subtasks: Task[] = [];
    for (const step of steps) {
      const due = new Date(opts.startDate);
      due.setDate(due.getDate() + (step.day_offset || 0));
      const dueDate = due.toISOString().slice(0, 10);

      const subtask = await TaskService.createTask({
        task_name: `${step.step_order}. ${step.step_name}`,
        parent_task_id: parentTask.id,
        task_type: step.task_type,
        frequency: 'one-time',
        status: 'to_do',
        priority,
        client_id: opts.clientId,
        assigned_to: null,
        assigned_to_name: null,
        created_by: opts.createdBy,
        created_by_name: opts.createdByName,
        due_date: dueDate,
        description: step.description || '',
        sort_order: step.step_order,
      });

      // Carry checklist items forward exactly like createDeliverable does
      const checklistItems = Array.isArray(step.checklist_items) ? step.checklist_items : [];
      for (let i = 0; i < checklistItems.length; i++) {
        const text = typeof checklistItems[i] === 'string' ? checklistItems[i] : String(checklistItems[i]);
        await TaskService.addChecklistItem(subtask.id, text, i);
      }

      subtasks.push(subtask);
    }

    return { deliverable: deliverable as Deliverable, parentTask, subtasks };
  }

  // ---- Multi-Template SOP (v2) — Run All / Run Next helpers ----

  /**
   * [2026-06-11] Apply an SOP's recurring-trigger entries to the given client
   * by inserting rows into `recurring_deliverables`. Used by the SOP Run All
   * flow: when the user runs an SOP for a client, the on_sop_start entry
   * spawns immediately via the wizard, and this helper queues every
   * `recurring` entry so the cron picks them up Mondays.
   *
   * Idempotency: the partial unique index `uniq_recurring_deliverable_active`
   * on `(client_id, template_id) WHERE active = true` makes re-runs a no-op
   * for already-bound rows. Returns the count of newly-created bindings.
   *
   * Why service-role: this is called from a client component (/sops page)
   * via the regular supabase client; the helper relies on that auth path
   * being authenticated. The recurring_deliverables RLS policy allows
   * authenticated insert.
   */
  static async applyRecurringEntriesForSop(opts: {
    sequence: Array<{
      template_id: string;
      trigger_type: 'on_sop_start' | 'after_previous' | 'recurring' | 'manual';
      recurrence_cadence: 'weekly' | 'biweekly' | 'monthly' | null;
    }>;
    clientId: string;
    createdBy: string | null;
  }): Promise<{ created: number; skipped: number }> {
    const recurringEntries = opts.sequence.filter(e => e.trigger_type === 'recurring');
    if (recurringEntries.length === 0) return { created: 0, skipped: 0 };

    let created = 0;
    let skipped = 0;
    for (const entry of recurringEntries) {
      const { error } = await (supabase as any)
        .from('recurring_deliverables')
        .insert({
          client_id: opts.clientId,
          template_id: entry.template_id,
          cadence: entry.recurrence_cadence || 'weekly',
          day_of_week: 1, // Monday default. Spec § Template 2 Notes is weekly Mondays
          active: true,
          created_by: opts.createdBy,
        });
      if (error) {
        // 23505 = unique_violation — already a row for this (client, template).
        // Treat as a benign skip; user re-ran the SOP for the same client.
        if ((error as any).code === '23505') {
          skipped++;
          continue;
        }
        // Anything else is unexpected — log + continue so one failure doesn't
        // blow up the whole batch.
        console.error('[applyRecurringEntriesForSop] insert failed:', error);
      } else {
        created++;
      }
    }
    return { created, skipped };
  }

  /**
   * [2026-07-15, per Bolt] List every recurring binding for the management
   * panel on /sops, joined to client + template names so the row is
   * self-describing. Ordered active-first, then by client name.
   */
  static async listRecurringDeliverables(): Promise<Array<{
    id: string;
    client_id: string;
    template_id: string;
    cadence: 'weekly' | 'biweekly' | 'monthly';
    day_of_week: number;
    active: boolean;
    last_fired_at: string | null;
    client_name: string | null;
    template_name: string | null;
    /** true when the cron will auto-skip this row because the client's
     *  engagement has lapsed (coverage_tone = 'inactive') even though the
     *  recurring row itself is still `active`. Lets the UI explain why a
     *  seemingly-active cycle stops generating. */
    client_lapsed: boolean;
    /** Number of steps with a pre-assigned person (keys in step_assignees). */
    assigned_count: number;
  }>> {
    // [2026-08-14 per Andy] Inactive + archived clients are hidden.
    //
    // A cycle on a client we no longer work with can't fire anyway, so it was
    // only ever dead rows padding the panel and the count. `!inner` makes the
    // client join filtering rather than optional — the cycle disappears with
    // the client. Deliberately NOT the same thing as `client_lapsed`, which is
    // an ACTIVE client whose coverage ran out: those still show, carrying the
    // "Auto-skipped" chip, because that one is worth someone noticing.
    const { data, error } = await (supabase as any)
      .from('recurring_deliverables')
      .select(`
        id, client_id, template_id, cadence, day_of_week, active, last_fired_at, step_assignees,
        client:clients!inner(name, is_active, archived_at),
        template:deliverable_templates(name)
      `)
      .eq('client.is_active', true)
      .is('client.archived_at', null)
      .order('active', { ascending: false })
      .order('created_at', { ascending: true });
    if (error) {
      console.error('[listRecurringDeliverables] load failed:', error);
      return [];
    }
    const rows = (data ?? []) as any[];

    // Merge in coverage status so the panel can flag auto-skipped (lapsed)
    // clients. One extra query keyed by the distinct client_ids.
    const clientIds = Array.from(new Set(rows.map((r) => r.client_id).filter(Boolean)));
    const lapsedSet = new Set<string>();
    if (clientIds.length > 0) {
      const { data: coverage } = await (supabase as any)
        .from('client_coverage_status')
        .select('client_id, coverage_tone')
        .in('client_id', clientIds);
      for (const c of (coverage ?? []) as any[]) {
        if (c.coverage_tone === 'inactive') lapsedSet.add(c.client_id);
      }
    }

    return rows.map((r) => ({
      id: r.id,
      client_id: r.client_id,
      template_id: r.template_id,
      cadence: r.cadence,
      day_of_week: r.day_of_week,
      active: r.active,
      last_fired_at: r.last_fired_at,
      client_name: r.client?.name ?? null,
      template_name: r.template?.name ?? null,
      client_lapsed: lapsedSet.has(r.client_id),
      assigned_count: Object.values((r.step_assignees ?? {}) as Record<string, string>)
        .filter(Boolean).length,
    }));
  }

  /**
   * Pause / resume a recurring cycle. `active=false` makes the Monday cron
   * skip it entirely — a manual stop that complements the automatic
   * client-paused guard in the cron.
   */
  static async setRecurringActive(id: string, active: boolean): Promise<boolean> {
    const { error } = await (supabase as any)
      .from('recurring_deliverables')
      .update({ active })
      .eq('id', id);
    if (error) {
      console.error('[setRecurringActive] update failed:', error);
      return false;
    }
    return true;
  }

  /**
   * [2026-07-15, per Bolt] Load the per-step assignee config for a recurring
   * cycle: the template's steps (for labels) + the current step->user map.
   * Powers the "Assignees" dialog on the Recurring Cycles panel.
   */
  static async getRecurringAssigneeConfig(recurringId: string): Promise<{
    steps: Array<{ id: string; step_name: string; step_order: number; is_blocking: boolean }>;
    assignees: Record<string, string>;
    /** step_id -> skip reason. Present = this step never spawns for this client. */
    skipped: Record<string, string>;
  }> {
    const { data: row, error: rowErr } = await (supabase as any)
      .from('recurring_deliverables')
      .select('template_id, step_assignees, skipped_steps')
      .eq('id', recurringId)
      .maybeSingle();
    if (rowErr || !row) {
      console.error('[getRecurringAssigneeConfig] row load failed:', rowErr);
      return { steps: [], assignees: {}, skipped: {} };
    }
    const { data: steps } = await (supabase as any)
      .from('deliverable_template_steps')
      .select('id, step_name, step_order, is_blocking')
      .eq('template_id', (row as any).template_id)
      .order('step_order');
    return {
      steps: ((steps ?? []) as any[]).map((s) => ({
        id: s.id, step_name: s.step_name, step_order: s.step_order,
        is_blocking: !!s.is_blocking,
      })),
      assignees: ((row as any).step_assignees ?? {}) as Record<string, string>,
      skipped: ((row as any).skipped_steps ?? {}) as Record<string, string>,
    };
  }

  /**
   * Persist which steps this client skips, and why.
   *
   * Written together with the assignees rather than separately: they are edited
   * in one dialog and a half-applied save (skips without their assignee changes,
   * or the reverse) would be invisible until the next Monday spawn.
   *
   * Entries with a blank reason are dropped instead of stored. The contract
   * requires a reason, and a skip whose reason is an empty string is the same
   * unexplained trim this feature exists to remove.
   */
  static async setRecurringStepConfig(
    recurringId: string,
    assignees: Record<string, string>,
    skipped: Record<string, string>,
  ): Promise<boolean> {
    const cleaned: Record<string, string> = {};
    for (const [stepId, reason] of Object.entries(skipped)) {
      const r = (reason ?? '').trim();
      if (r) cleaned[stepId] = r;
    }
    // A skipped step keeps no assignee — nothing spawns to assign.
    const assigneesForActive: Record<string, string> = {};
    for (const [stepId, userId] of Object.entries(assignees)) {
      if (!cleaned[stepId] && userId) assigneesForActive[stepId] = userId;
    }
    const { error } = await (supabase as any)
      .from('recurring_deliverables')
      .update({ step_assignees: assigneesForActive, skipped_steps: cleaned })
      .eq('id', recurringId);
    if (error) {
      console.error('[setRecurringStepConfig] update failed:', error);
      return false;
    }
    return true;
  }

  /**
   * Persist the step->user assignee map on a recurring cycle. The Monday cron
   * stamps spawned subtasks from this — set once, applies every cycle.
   */
  static async setRecurringStepAssignees(
    recurringId: string,
    assignees: Record<string, string>,
  ): Promise<boolean> {
    const { error } = await (supabase as any)
      .from('recurring_deliverables')
      .update({ step_assignees: assignees })
      .eq('id', recurringId);
    if (error) {
      console.error('[setRecurringStepAssignees] update failed:', error);
      return false;
    }
    return true;
  }

  /** Permanently remove a recurring binding. Already-spawned tasks are untouched. */
  static async deleteRecurringDeliverable(id: string): Promise<boolean> {
    const { error } = await (supabase as any)
      .from('recurring_deliverables')
      .delete()
      .eq('id', id);
    if (error) {
      console.error('[deleteRecurringDeliverable] delete failed:', error);
      return false;
    }
    return true;
  }

  /**
   * Build the list of templates that a Run Next flow should offer for a
   * given SOP. Excludes `recurring` entries (those auto-fire via cron) and
   * `on_sop_start` (that's what Run All handled). Returns entries in
   * sequence order with their template names hydrated.
   */
  static async listRunNextOptionsForSop(
    sequence: Array<{
      template_id: string;
      sort_order: number;
      trigger_type: 'on_sop_start' | 'after_previous' | 'recurring' | 'manual';
      timing_offset_label: string | null;
    }>,
  ): Promise<Array<{
    template_id: string;
    sort_order: number;
    trigger_type: 'after_previous' | 'manual';
    timing_offset_label: string | null;
    template_name: string | null;
  }>> {
    const eligible = sequence
      .filter(e => e.trigger_type === 'after_previous' || e.trigger_type === 'manual')
      .sort((a, b) => a.sort_order - b.sort_order);
    if (eligible.length === 0) return [];

    const templateIds = Array.from(new Set(eligible.map(e => e.template_id)));
    const { data: templates } = await supabase
      .from('deliverable_templates')
      .select('id, name')
      .in('id', templateIds);
    const nameById = new Map((templates ?? []).map(t => [(t as any).id as string, (t as any).name as string]));

    return eligible.map(e => ({
      template_id: e.template_id,
      sort_order: e.sort_order,
      trigger_type: e.trigger_type as 'after_previous' | 'manual',
      timing_offset_label: e.timing_offset_label,
      template_name: nameById.get(e.template_id) ?? null,
    }));
  }

  // ---- Query Deliverables ----

  static async getDeliverableByTaskId(parentTaskId: string): Promise<(Deliverable & { template: DeliverableTemplate; steps: DeliverableTemplateStep[] }) | null> {
    try {
      const { data, error } = await supabase
        .from('deliverables')
        .select('*')
        .eq('parent_task_id', parentTaskId)
        .maybeSingle();

      if (error) throw error;
      if (!data) return null;

      const templateData = await this.getTemplateWithSteps(data.template_id);
      if (!templateData) return null;

      return {
        ...(data as Deliverable),
        template: templateData.template,
        steps: templateData.steps,
      };
    } catch (error) {
      console.error('Error fetching deliverable by task ID:', error);
      return null;
    }
  }

  static async getDeliverables(filters?: {
    clientId?: string;
    status?: string;
    templateId?: string;
  }): Promise<DeliverableWithProgress[]> {
    try {
      let query = supabase
        .from('deliverables')
        .select('*')
        .order('created_at', { ascending: false });

      if (filters?.clientId) query = query.eq('client_id', filters.clientId);
      if (filters?.status) query = query.eq('status', filters.status);
      if (filters?.templateId) query = query.eq('template_id', filters.templateId);

      const { data, error } = await query;
      if (error) throw error;
      if (!data || data.length === 0) return [];

      // Fetch all templates in one go
      const templateIds = [...new Set(data.map((d: any) => d.template_id))];
      const { data: templates } = await supabase
        .from('deliverable_templates')
        .select('*')
        .in('id', templateIds);

      const templateMap = new Map((templates || []).map((t: any) => [t.id, t as DeliverableTemplate]));

      // [2026-12-04, spec v19 §11] Parents and subtasks are fetched in
      // batches. This used to await two queries per deliverable in sequence
      // (~330 round trips for 164 deliverables), so /tasks/deliverables sat
      // on its skeleton. Subtasks are paged: ~6 per deliverable passes the
      // 1000-row cap. Same shapes as getSubtasks (sort_order) / getTaskById.
      const parentIds = Array.from(new Set(data.map((d: any) => d.parent_task_id).filter(Boolean))) as string[];
      const parentById = new Map<string, Task>();
      const subtasksByParent = new Map<string, Task[]>();
      for (let i = 0; i < parentIds.length; i += 150) {
        const ids = parentIds.slice(i, i + 150);
        const [parentsRes, subsRes] = await Promise.all([
          supabase.from('tasks').select('*').in('id', ids),
          fetchAllRows<Task>(() => supabase.from('tasks').select('*').in('parent_task_id', ids), { orderCol: 'sort_order' }),
        ]);
        if (parentsRes.error) throw parentsRes.error;
        if (subsRes.error) throw subsRes.error;
        for (const t of (parentsRes.data || []) as Task[]) parentById.set(t.id, t);
        for (const t of subsRes.data) {
          const key = (t as any).parent_task_id as string;
          const list = subtasksByParent.get(key) || [];
          list.push(t);
          subtasksByParent.set(key, list);
        }
      }

      const results: DeliverableWithProgress[] = [];
      for (const d of data) {
        const del = d as Deliverable;
        const template = templateMap.get(del.template_id);
        if (!template) continue;

        const subtasks = subtasksByParent.get(del.parent_task_id) || [];
        const completedSteps = subtasks.filter(s => s.status === 'complete').length;
        const parentTask = parentById.get(del.parent_task_id) ?? null;

        results.push({
          ...del,
          template,
          completedSteps,
          totalSteps: subtasks.length,
          parentTask,
          subtasks,
        });
      }

      return results;
    } catch (error) {
      console.error('Error fetching deliverables:', error);
      throw error;
    }
  }

  /**
   * Delete a deliverable and the entire workflow it owns (parent task
   * + all subtasks). The `deliverables` row is removed first, then the
   * parent task; subtasks cascade via the parent_task_id FK on
   * `tasks`. Idempotent — missing rows just return without error.
   *
   * Added 2026-06-03 so users can purge mis-created deliverables from
   * the /tasks/deliverables list without going to the DB. */
  static async deleteDeliverable(deliverableId: string): Promise<void> {
    try {
      // Need parent_task_id BEFORE deleting the deliverable row, so
      // fetch once up front.
      const { data: del, error: fetchErr } = await supabase
        .from('deliverables')
        .select('parent_task_id')
        .eq('id', deliverableId)
        .single();
      if (fetchErr && fetchErr.code !== 'PGRST116') throw fetchErr; // PGRST116 = not found
      const parentTaskId = del?.parent_task_id as string | undefined;

      // Delete the deliverable row first so the parent-task delete
      // doesn't trip any "deliverable still references this task" FK
      // constraint (depends on the schema's ON DELETE setup; safest
      // to delete in dependency order).
      const { error: delErr } = await supabase
        .from('deliverables')
        .delete()
        .eq('id', deliverableId);
      if (delErr) throw delErr;

      // Delete the parent task — subtasks cascade via parent_task_id.
      if (parentTaskId) {
        await TaskService.deleteTask(parentTaskId);
      }
    } catch (error) {
      console.error('Error deleting deliverable:', error);
      throw error;
    }
  }

  // ---- Auto-complete ----

  static async checkAndUpdateStatus(parentTaskId: string): Promise<boolean> {
    try {
      const subtasks = await TaskService.getSubtasks(parentTaskId);
      if (subtasks.length === 0) return false;

      const allComplete = subtasks.every(s => s.status === 'complete');
      if (!allComplete) return false;

      // Fetch deliverable to compute cycle time
      const { data: del } = await supabase
        .from('deliverables')
        .select('*')
        .eq('parent_task_id', parentTaskId)
        .maybeSingle();

      const updatePayload: Record<string, any> = {
        status: 'complete',
        updated_at: new Date().toISOString(),
      };

      // Compute actual_duration_days if start_date exists
      if (del?.start_date) {
        const start = new Date(del.start_date + 'T00:00:00');
        const now = new Date();
        updatePayload.actual_duration_days = Math.ceil((now.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      }

      // Mark deliverable as complete
      const { error: dErr } = await supabase
        .from('deliverables')
        .update(updatePayload)
        .eq('parent_task_id', parentTaskId);

      if (dErr) throw dErr;

      // Mark parent task as complete
      await TaskService.updateTask(parentTaskId, { status: 'complete' });

      return true;
    } catch (error) {
      console.error('Error checking deliverable status:', error);
      return false;
    }
  }

  // ---- Template CRUD (admin) ----

  static async createTemplate(template: Partial<DeliverableTemplate>): Promise<DeliverableTemplate> {
    const { data, error } = await supabase
      .from('deliverable_templates')
      .insert(template as any)
      .select()
      .single();
    if (error) throw error;
    return data as DeliverableTemplate;
  }

  static async updateTemplate(id: string, updates: Partial<DeliverableTemplate>): Promise<DeliverableTemplate> {
    // Fetch current version to bump it
    const { data: current } = await supabase
      .from('deliverable_templates')
      .select('version')
      .eq('id', id)
      .single();

    const newVersion = ((current as any)?.version || 1) + 1;

    const { data, error } = await supabase
      .from('deliverable_templates')
      .update({ ...updates, version: newVersion, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data as DeliverableTemplate;
  }

  /**
   * Delete a template. Templates that have never spawned a deliverable are
   * hard-deleted (steps + recurring schedules cascade). Once a template has
   * spawned real deliverables, those history rows reference it via
   * `deliverables.template_id` (ON DELETE NO ACTION), so a hard delete is
   * blocked by Postgres — we ARCHIVE instead (`is_active = false`), which the
   * template list already filters out, so it disappears from the UI while the
   * historical link is preserved. Archiving also clears the template's
   * recurring schedules (a hard delete would have cascaded them) so an
   * archived template can't keep spawning weekly deliverables.
   *
   * Returns `{ archived }` — true when it was archived rather than hard-deleted,
   * so callers can word the toast honestly.
   */
  static async deleteTemplate(id: string): Promise<{ archived: boolean }> {
    const { error } = await supabase
      .from('deliverable_templates')
      .delete()
      .eq('id', id);
    if (!error) return { archived: false };

    // 23503 = foreign_key_violation — historical deliverables still point here.
    if ((error as any).code === '23503') {
      // Stop it spawning (parity with the CASCADE a hard delete would do).
      await supabase.from('recurring_deliverables').delete().eq('template_id', id);
      const { error: archiveErr } = await supabase
        .from('deliverable_templates')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('id', id);
      if (archiveErr) throw archiveErr;
      return { archived: true };
    }
    throw error;
  }

  static async createStep(step: Partial<DeliverableTemplateStep>): Promise<DeliverableTemplateStep> {
    const { data, error } = await supabase
      .from('deliverable_template_steps')
      .insert(step as any)
      .select()
      .single();
    if (error) throw error;
    return data as DeliverableTemplateStep;
  }

  static async updateStep(id: string, updates: Partial<DeliverableTemplateStep>): Promise<DeliverableTemplateStep> {
    const { data, error } = await supabase
      .from('deliverable_template_steps')
      .update(updates)
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data as DeliverableTemplateStep;
  }

  static async deleteStep(id: string): Promise<void> {
    const { error } = await supabase
      .from('deliverable_template_steps')
      .delete()
      .eq('id', id);
    if (error) throw error;
  }
}

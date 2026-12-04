/**
 * Qualifying questions ("gates") on forms [Jdot/Bolt 2026-12-04].
 *
 * A field whose gate_answers is a non-empty array is a qualifying question.
 * The respondent only continues if the answer passes:
 *   - checkbox:                  every listed option must be ticked
 *   - radio / select / yes-no:   the answer must be one of the listed options
 * Free text typed into an "Other" option never passes.
 *
 * One rule, used by the public form (to stop at the gate) and by
 * /api/forms/submit (so skipping the page in the browser doesn't get round it).
 */

export interface GateField {
  id: string;
  field_type: string;
  gate_answers?: unknown;
  page_number?: number;
}

export const DEFAULT_GATE_FAIL_MESSAGE =
  "Thanks for your interest. Based on your answers you don't meet the requirements for this form yet. If something has changed, go back and update your answers.";

export function gateAnswersOf(field: GateField): string[] {
  const a = field.gate_answers;
  return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
}

export function isGateField(field: GateField): boolean {
  return ['radio', 'select', 'checkbox'].includes(field.field_type) && gateAnswersOf(field).length > 0;
}

export function passesGate(field: GateField, value: unknown): boolean {
  const accepted = gateAnswersOf(field);
  if (accepted.length === 0) return true;
  if (field.field_type === 'checkbox') {
    const ticked = Array.isArray(value) ? value.map(String) : [];
    return accepted.every(a => ticked.includes(a));
  }
  return typeof value === 'string' && accepted.includes(value);
}

/** Ids of the gate fields (optionally only on one page) whose answers do not pass. */
export function failedGates(
  fields: GateField[],
  responseData: Record<string, unknown>,
  page?: number,
): string[] {
  return fields
    .filter(f => isGateField(f) && (page === undefined || f.page_number === page))
    .filter(f => !passesGate(f, responseData[f.id]))
    .map(f => f.id);
}

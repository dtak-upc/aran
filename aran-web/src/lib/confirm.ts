import type React from 'react';

/**
 * What a confirmation says — see ConfirmDialog for the tiers.
 *
 * The tiers (UI audit J8-F14), chosen by what the action reaches, not by how it feels:
 * - **consequences**: every confirmation lists what happens, in words the user can check;
 * - **impact list**: when the action reaches other objects (alignments, classes, readers), the
 *   dialog names them, checked while it is open (`impact`) — the Catalog Explorer / dbt Cloud
 *   "what uses this" panel, at the moment it matters;
 * - **typed name**: for the irreversible and far-reaching — always (`typeToConfirm`), or only when
 *   the impact check finds something that depends on it, or cannot finish (`escalateTo`).
 */
export interface ConfirmRequest {
  title: string;
  /** One sentence above the list. */
  body?: React.ReactNode;
  /** What happens if the user confirms, one item per consequence. */
  consequences?: React.ReactNode[];
  confirmLabel: string;
  /** `danger` for destroy/replace; `default` for a consequential but constructive action. */
  tone?: 'danger' | 'default';
  /** When set, the confirm button stays disabled until this exact text is typed. */
  typeToConfirm?: string;
  /**
   * Checks, while the dialog is open, which other objects the action reaches. The confirm button
   * waits for it; a check that fails or cannot read everything says so rather than reading as
   * "nothing uses it".
   */
  impact?: () => Promise<ImpactReport>;
  /**
   * What the impact section says it is doing, when the check is not "what uses it" — enforcing a
   * constraint counts rows (review 2 of C2). Absent: the objects-reached wording.
   */
  impactWording?: ImpactWording;
  /**
   * The name to type back when the impact check finds dependents or cannot finish. Ignored when
   * `typeToConfirm` is set (that one always applies).
   */
  escalateTo?: string;
  /** Stable hook for tests; the confirm button gets `${testId}-confirm`, cancel `${testId}-cancel`. */
  testId?: string;
}

/** One kind of thing an action reaches, e.g. "Alignments rejected" with their names. */
export interface ImpactGroup {
  heading: string;
  items: string[];
  /**
   * The items are sentences about one measure (e.g. row counts, J4-F4), not a list of names, so
   * the heading carries no "(n)" item count — "Rows of Paper served now: 1,204 (3)" would read
   * as three rows.
   */
  countless?: boolean;
}

/** The impact section's own sentences: its heading, while it checks, and what a failure leaves unknown. */
export interface ImpactWording {
  heading: string;
  checking: string;
  /** Leads a failed check; the reason follows after a dash. */
  failed: string;
  /** Follows a failed check's reason. */
  failedUnknown: string;
  /** Leads the list of what a partial check could not read. */
  notChecked: string;
  /** Follows that list. */
  notCheckedUnknown: string;
}

/** The default: an action that reaches other objects (a delete's alignments, readers, models). */
export const REACH_WORDING: ImpactWording = {
  heading: 'What this reaches',
  checking: 'Checking what uses it…',
  failed: 'Couldn’t check what uses it',
  failedUnknown: 'It may reach more than the list above says.',
  notChecked: 'Not checked',
  notCheckedUnknown: 'It may reach more than listed.',
};

/** What an impact check found. `unchecked` names what it could not read, in words. */
export interface ImpactReport {
  groups: ImpactGroup[];
  unchecked: string[];
  /**
   * The check found the action destructive though the request did not know it would be — e.g.
   * enforcing a rule every served row fails (C2 review, J4-F4): the dialog then takes the danger
   * tone and says so above its buttons.
   */
  danger?: string;
}

/** The tone the dialog shows: the request's, raised to danger when its check found it destructive. */
export function shownTone(tone: 'danger' | 'default', state: ImpactState): 'danger' | 'default' {
  return state.status === 'ready' && state.report.danger ? 'danger' : tone;
}

export type ImpactState =
  | { status: 'none' }
  | { status: 'loading' }
  | { status: 'ready'; report: ImpactReport }
  | { status: 'failed'; reason: string };

/** Whether the check found something that depends on the target, or could not look everywhere. */
export function impactIsFarReaching(state: ImpactState): boolean {
  if (state.status === 'failed') return true;
  if (state.status !== 'ready') return false;
  return state.report.unchecked.length > 0 || state.report.groups.some((g) => g.items.length > 0);
}

/** The text that must be typed to confirm, or undefined when none is asked for. */
export function requiredTyping(
  request: Pick<ConfirmRequest, 'typeToConfirm' | 'escalateTo'>,
  state: ImpactState,
): string | undefined {
  if (request.typeToConfirm !== undefined) return request.typeToConfirm;
  if (request.escalateTo !== undefined && impactIsFarReaching(state)) return request.escalateTo;
  return undefined;
}

/** Whether the confirm button may be pressed: never while busy, and only on the exact typed name. */
export function canConfirm(typed: string, typeToConfirm: string | undefined, busy: boolean): boolean {
  if (busy) return false;
  return typeToConfirm === undefined || typed.trim() === typeToConfirm;
}

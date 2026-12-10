import { ApiError } from '@/services/http';
import type { Dataset, ModelSource } from '@/services/types';
import type { BatchOutcomeRow } from '@/components/ui/BatchOutcomes';
import { errorMessage } from '@/lib/errors';

/**
 * Enrolling several datasets in a project's integration model at once. Not `lib/enrolment.ts`,
 * which is about adding datasets to a repository.
 */

/** One step of one dataset's enrolment. */
export type ModelEnrolStep =
  | { status: 'enrolling' }
  | { status: 'enrolled'; classes: number }
  | { status: 'failed'; message: string };

export type ModelEnrolOutcome = { datasetId: string; name: string } & ({ status: 'waiting' } | ModelEnrolStep);

/** The server's 404 for a dataset with no source graph to copy classes from. */
export const NO_SCHEMA_YET = 'has no schema yet: its bootstrap has not finished or failed.';

/**
 * Whether a dataset's bootstrap left a source graph to enrol: READY, or DRIFTED, which keeps the
 * previous graph. Any other status would be refused with a 404, so it is not offered.
 */
export function hasSchema(d: Pick<Dataset, 'bootstrapStatus'>): boolean {
  return d.bootstrapStatus === 'READY' || d.bootstrapStatus === 'DRIFTED';
}

/**
 * Enrol each dataset with the single enrol request, one after another in the order given.
 *
 * Each request is a fact of its own: the server copies one dataset's classes into the model and
 * does nothing else (no profiling, no rebuild mark), so a refusal for one must not undo the
 * others, and a batch route would only have to invent a per-item answer. Sequential keeps the
 * list's order on screen and spares the graph store N reads at once. If enrolling ever gains
 * server-side work, a batch route becomes worth its cost.
 *
 * `stillCurrent` is asked before each request: once it says no (the person left the project),
 * nothing more is sent. Resolves true when every dataset was tried.
 */
export async function enrolEach(
  datasetIds: readonly string[],
  enrolOne: (datasetId: string) => Promise<ModelSource[]>,
  onEach: (datasetId: string, step: ModelEnrolStep) => void,
  stillCurrent: () => boolean,
): Promise<boolean> {
  for (const id of datasetIds) {
    if (!stillCurrent()) return false;
    onEach(id, { status: 'enrolling' });
    try {
      const rows = await enrolOne(id);
      onEach(id, { status: 'enrolled', classes: rows.length });
    } catch (err: unknown) {
      onEach(id, {
        status: 'failed',
        message: err instanceof ApiError && err.status === 404 ? NO_SCHEMA_YET : errorMessage(err, 'the request failed'),
      });
    }
  }
  return stillCurrent();
}

/** "2 enrolled, 1 failed, 1 still to go" — never a success over a failure. */
export function modelEnrolSummary(outcomes: readonly ModelEnrolOutcome[]): string {
  const enrolled = outcomes.filter((o) => o.status === 'enrolled').length;
  const failed = outcomes.filter((o) => o.status === 'failed').length;
  const pending = outcomes.length - enrolled - failed;
  const parts = [`${enrolled} enrolled`];
  if (failed > 0) parts.push(`${failed} failed`);
  if (pending > 0) parts.push(`${pending} still to go`);
  return parts.join(', ');
}

export function modelEnrolRows(outcomes: readonly ModelEnrolOutcome[]): BatchOutcomeRow[] {
  return outcomes.map((o) => {
    switch (o.status) {
      case 'enrolled':
        return { name: o.name, status: o.status, tone: 'done', text: `— enrolled, ${o.classes} source class${o.classes === 1 ? '' : 'es'}` };
      case 'failed':
        return { name: o.name, status: o.status, tone: 'failed', text: `— ${o.message}` };
      case 'enrolling':
        return { name: o.name, status: o.status, tone: 'busy', text: '— enrolling…' };
      default:
        return { name: o.name, status: o.status, tone: 'waiting', text: '— waiting' };
    }
  });
}

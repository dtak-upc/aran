import { errorMessage } from '@/lib/errors';
import type { SchemaDiff, SchemaVersion, VersionRef } from '@/services/types';

/** What the promote confirmation shows (audit J4-F1): the diff against ACTIVE, or why there is none. */
export type PromoteComparison =
  | { kind: 'first' }
  /** The draft has been promoted since the page read it (another tab, another member). */
  | { kind: 'already-active' }
  | { kind: 'ready'; active: VersionRef; diff: SchemaDiff }
  | { kind: 'failed'; message: string };

export interface ComparisonSource {
  listSchemaVersions(projectId: string): Promise<Array<Pick<SchemaVersion, 'id' | 'versionNumber' | 'status'>>>;
  diffSchemaVersions(a: string, b: string): Promise<SchemaDiff>;
}

/**
 * Compare a draft with its project's ACTIVE version as it is when this is called — never a version
 * the page read when it loaded (review UA5). Someone else in the project can promote while a page
 * sits open, and the diff a user approves must be against what the promote will actually replace.
 */
export async function loadPromoteComparison(
  draftId: string, projectId: string, source: ComparisonSource,
): Promise<PromoteComparison> {
  try {
    const versions = await source.listSchemaVersions(projectId);
    const active = versions.find((v) => v.status === 'ACTIVE');
    if (!active) return { kind: 'first' };
    if (active.id === draftId) return { kind: 'already-active' };
    const diff = await source.diffSchemaVersions(active.id, draftId);
    return { kind: 'ready', active: { id: active.id, versionNumber: active.versionNumber }, diff };
  } catch (err: unknown) {
    return { kind: 'failed', message: errorMessage(err, 'unknown error') };
  }
}

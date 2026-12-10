import type { DataRepository, Dataset, DatasetAccessMode } from '@/services/types';
import { engineScansLive } from '@/lib/enrolment';

/**
 * How a dataset is read, in words (J2-F3). The mode is the server's (`DatasetAccessMode`,
 * computed from `SourceAccess.resolve` and the dataset's own copy); this only names it.
 */
export function accessLabel(mode: DatasetAccessMode | undefined): string {
  switch (mode) {
    case 'SNAPSHOT': return 'Snapshot';
    case 'LIVE': return 'Live';
    case 'LIVE_WITH_COPY': return 'Live + copy';
    default: return '—';
  }
}

export function accessNote(mode: DatasetAccessMode | undefined): string {
  switch (mode) {
    case 'SNAPSHOT':
      return 'Queries read the lake copy the active schema version recorded. A refresh or a new upload is read after the next rebuild and promote.';
    case 'LIVE':
      return 'Every query reads the source directly; nothing is copied into the lake.';
    case 'LIVE_WITH_COPY':
      return 'Queries read the source live. The lake copy is used instead only while an interval refresh keeps it fresh and the planner finds it cheaper.';
    default:
      return 'The server has not reported how this dataset is read.';
  }
}

/**
 * Whether queries read this dataset live from its source rather than from a lake copy — the
 * client's mirror of the server's `SourceAccess.resolve` (FEDERATED), until the dataset DTO carries
 * its access mode itself (audit J2-F3). The server stays authoritative: it refuses a live rename
 * with a 409 whatever this says.
 *
 * - relational: the repository asked to federate AND its engine has a live scanner
 *   (`FederatedScanExpression`: Postgres, MySQL, MariaDB); a flag on any other engine is a
 *   request the server does not grant;
 * - object storage and Iceberg: live until this dataset has been copied into the lake;
 * - uploads and Singer taps: never.
 */
export function readsLive(
  repository: DataRepository | undefined,
  dataset: Pick<Dataset, 'snapshotId'>,
): boolean {
  if (!repository) return false;
  switch (repository.type) {
    case 'RELATIONAL_DB':
      return !!repository.federated && engineScansLive(repository.engine, null);
    case 'OBJECT_STORAGE':
    case 'ICEBERG_REST':
      return !dataset.snapshotId;
    default:
      return false;
  }
}

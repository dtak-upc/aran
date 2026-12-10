import type { KindCapability, KindCapabilityCondition, KindMaturity, RepositoryKindSpec, RepositoryType } from '@/services/types';

/**
 * How the connector gallery words the published kind schema (`GET /api/repository-types`,
 * `RepositoryKinds`, audit J2-F18). The facts — capabilities, maturity, availability — are the
 * server's; only their words live here, beside the kinds' display names
 * (`REPOSITORY_TYPE_LABELS`).
 */

/** One line under a kind's name: what it is, in the gallery. */
export const KIND_SUMMARY: Record<RepositoryType, string> = {
  RELATIONAL_DB: 'A database you reach over JDBC — import its tables, or read them live.',
  FILE_SYSTEM: 'For files on your computer: CSV, JSON or Parquet. Nothing to configure.',
  OBJECT_STORAGE: 'An S3-compatible bucket. Aran checks it answers; datasets come from uploaded files.',
  ICEBERG_REST: 'An Iceberg REST catalog — import its tables, or read them live.',
  SINGER_TAP: 'A SaaS API through a Singer tap your operator installed.',
};

const CAPABILITY_LABEL: Record<KindCapability, string> = {
  TEST_CONNECTION: 'test connection',
  BROWSE: 'browse tables',
  IMPORT: 'import',
  READ_LIVE: 'read live',
  UPLOAD_FILES: 'upload files',
  REFRESH: 'refresh',
};

const CONDITION_NOTE: Record<KindCapabilityCondition, string | null> = {
  ALWAYS: null,
  ENGINE: 'depends on the engine',
  FEDERATION_ENABLED: 'with federation on',
  FEDERATION_DISABLED: 'with federation off',
};

/** A capability chip: its words, and the condition it holds under, when it is not always. */
export function capabilityChip(c: RepositoryKindSpec['capabilities'][number]): { label: string; note: string | null } {
  return { label: CAPABILITY_LABEL[c.capability], note: CONDITION_NOTE[c.condition] };
}

/** The badge a kind's maturity earns; null for one that needs no warning. */
export function maturityBadge(maturity: KindMaturity): { label: string; title: string } | null {
  switch (maturity) {
    case 'SUPPORTED':
      return null;
    case 'PREVIEW':
      return { label: 'preview', title: 'Works where it was tested, which is narrower than where it will be used.' };
    case 'CONNECT_ONLY':
      return { label: 'connect only', title: 'Registers and answers a connection test; its datasets come from files you upload.' };
    case 'UNTESTED':
      return { label: 'untested', title: 'Offered because the protocol is the same, but no test has reached it.' };
  }
}

/** Why a kind cannot be picked on this instance, in words. */
export function unavailableReason(code: string | null): string {
  switch (code) {
    case 'NO_TAPS_CONFIGURED':
      return 'No Singer taps are configured on this instance — ask whoever runs it to add one.';
    case null:
      return '';
    default:
      return 'Not available on this instance.';
  }
}

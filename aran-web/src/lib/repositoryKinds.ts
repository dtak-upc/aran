import type { DataRepository, RepositoryType } from '@/services/types';

/**
 * How each repository kind is offered, and what the forms say about it.
 *
 * Out of the dialog component so the wording is asserted without a DOM
 * (`repositoryKinds.test.ts`) and so the dialog file stays component-only
 * (react-refresh/only-export-components). Every sentence here is checked against what the build
 * does (UI audit J2-F4, J2-F18, J2-F30):
 * - object storage: connection test and file upload only — no production path enrols a bucket's
 *   objects as datasets (V35); the test is an HTTP probe that passes on any answer
 *   (`DataRepositoryService`), so it proves reachability, not credentials; S3 and MinIO-compatible
 *   endpoints are what the Testcontainers suite exercises (Garage), GCS and Azure never were.
 * - importing from a federated relational repository gives a dataset BOTH a live read and a lake
 *   copy; `SourceAccess`/`PlacementDecider` serve the copy only under an `Every` refresh that is
 *   fresh enough, so a one-off import keeps queries live (λ placement).
 */

/** Display names for the repository kinds. Presentation only. */
export const REPOSITORY_TYPE_LABELS: Record<RepositoryType, string> = {
  RELATIONAL_DB: 'Relational Database',
  // UI-OD13: until a bucket enrolment path exists (V35).
  OBJECT_STORAGE: 'Object Storage — connect only (upload files)',
  // Beside object storage, which also takes uploads, this is the kind that needs nothing set up.
  FILE_SYSTEM: 'Upload files (no connection needed)',
  SINGER_TAP: 'SaaS API via Singer tap',
  ICEBERG_REST: 'Apache Iceberg REST Catalog',
};

/**
 * The short name a list shows for a kind — on a row's chip and on the kind filter above it, one
 * map, so the filter never says "Relational" beside a chip saying "RELATIONAL DB" (J2-F28). Written
 * in capitals rather than left to CSS: the e2e page objects read the chip's text ("FILE SYSTEM").
 */
export const REPOSITORY_KIND_SHORT: Record<RepositoryType, string> = {
  RELATIONAL_DB: 'RELATIONAL DB',
  FILE_SYSTEM: 'FILE SYSTEM',
  OBJECT_STORAGE: 'OBJECT STORAGE',
  ICEBERG_REST: 'ICEBERG REST',
  SINGER_TAP: 'SINGER TAP',
};

/**
 * Order the kinds are offered in: a database and plain file uploads first, the two a first-time
 * evaluator most likely has at hand.
 */
export const REPOSITORY_TYPE_ORDER: RepositoryType[] = [
  'RELATIONAL_DB',
  'FILE_SYSTEM',
  'OBJECT_STORAGE',
  'ICEBERG_REST',
  'SINGER_TAP',
];

/** The kind filter's choices, in the order the kinds are offered: every kind, after "all". */
export const KIND_FILTER_VALUES: ReadonlyArray<'all' | RepositoryType> = ['all', ...REPOSITORY_TYPE_ORDER];

/** Object-storage providers, with the ones no test has reached marked as such (J2-F18). */
export const OBJECT_STORAGE_PROVIDERS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'S3', label: 'S3' },
  { value: 'MINIO', label: 'MINIO' },
  { value: 'GCS', label: 'GCS — untested' },
  { value: 'AZURE', label: 'AZURE — untested' },
];

/**
 * The storage providers the Iceberg form offers for a catalog's data plane. Not
 * OBJECT_STORAGE_PROVIDERS, and not the server's published choices for the kind either — those add
 * AZURE and mark GCS untested. The form has never offered them; which list is right is a decision
 * of its own, so this one is kept as it was rather than changed in passing.
 */
export const ICEBERG_STORAGE_PROVIDERS_OFFERED: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'S3', label: 'S3' },
  { value: 'MINIO', label: 'MINIO' },
  { value: 'GCS', label: 'GCS' },
];

/** Shown under the object-storage form. */
export const OBJECT_STORAGE_NOTE =
  'Connect only: Aran can check that the bucket endpoint answers, but cannot yet list or import ' +
  'its objects — datasets in this repository come from files you upload. A passing test proves ' +
  'the endpoint is reachable; it does not prove the keys are right.';

/** The Repositories page when a project has none (J2-F18, J1-F13). */
export const REPOSITORIES_EMPTY_STATE =
  'Register a relational database, an Iceberg REST catalog, or a place to upload files so Aran ' +
  'can bootstrap its datasets — or a SaaS API through a Singer tap, when your operator has ' +
  'enabled taps.';

/** Under the "Federated Execution" checkbox of a relational repository (J2-F4). */
export const FEDERATED_REPOSITORY_NOTE =
  'Queries read this database live, in place. A table you register without importing is only ' +
  'ever read live; importing a table also keeps a lake copy, which queries use only once that ' +
  'copy has an interval refresh and is fresh enough for the planner to serve it.';

/** The repository form's fields, every kind's, as the dialog holds them. */
export interface RepositoryForm {
  name: string;
  description: string;
  type: RepositoryType;
  engine: string;
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  schema: string;
  federated: boolean;
  provider: string;
  endpoint: string;
  bucketName: string;
  accessKey: string;
  secretKey: string;
  region: string;
  tapId: string;
  tapConfig: Record<string, string>;
  catalogUri: string;
  warehouse: string;
  catalogToken: string;
}

/**
 * The form a repository dialog opens on: every field blank for a new repository — nothing typed
 * into an earlier form, or loaded from a repository edited before, carries over — or a stored
 * repository's own values. Its credentials arrive masked and are kept as they are, so an unchanged
 * submit sends the sentinel back and the server keeps each stored one.
 */
export function initialRepositoryForm(existing?: DataRepository): RepositoryForm {
  const blank: RepositoryForm = {
    name: '',
    description: '',
    type: 'RELATIONAL_DB',
    engine: 'POSTGRESQL',
    // J2-F27: a placeholder, not a value — a pre-filled "localhost" was submitted by anyone who
    // did not notice it.
    host: '',
    port: 5432,
    database: '',
    username: '',
    password: '',
    schema: 'public',
    federated: false,
    provider: 'S3',
    endpoint: '',
    bucketName: '',
    accessKey: '',
    secretKey: '',
    region: 'us-east-1',
    tapId: '',
    tapConfig: {},
    catalogUri: '',
    warehouse: '',
    catalogToken: '',
  };
  if (!existing) return blank;
  const form: RepositoryForm = { ...blank, name: existing.name || '', description: existing.description || '', type: existing.type };
  switch (existing.type) {
    case 'RELATIONAL_DB':
      return {
        ...form,
        engine: existing.engine || 'POSTGRESQL',
        host: existing.host || '',
        port: existing.port || 5432,
        database: existing.database || '',
        username: existing.username || '',
        password: existing.password || '',
        schema: existing.schema || 'public',
        federated: existing.federated || false,
      };
    case 'OBJECT_STORAGE':
      return {
        ...form,
        provider: existing.provider || 'S3',
        endpoint: existing.endpoint || '',
        bucketName: existing.bucketName || '',
        accessKey: existing.accessKey || '',
        secretKey: existing.secretKey || '',
        region: existing.region || 'us-east-1',
      };
    case 'ICEBERG_REST':
      return {
        ...form,
        catalogUri: existing.catalogUri || '',
        warehouse: existing.warehouse || '',
        catalogToken: existing.token || '',
        provider: existing.provider || 'S3',
        endpoint: existing.endpoint || '',
        accessKey: existing.accessKey || '',
        secretKey: existing.secretKey || '',
        region: existing.region || 'us-east-1',
      };
    case 'SINGER_TAP':
      return { ...form, tapId: existing.tapId || '', tapConfig: { ...(existing.config || {}) } };
    case 'FILE_SYSTEM':
      return form;
  }
}

/**
 * The body of a connection test (J2-F27). The request DTO requires a name (`@NotBlank`), which a
 * connectivity probe does not use, so the form used to disable Test until one was typed. The
 * test sends a placeholder instead; the saved repository still needs a real name.
 */
export function connectionTestPayload<T extends { name: string }>(payload: T): T {
  return payload.name.trim() ? payload : { ...payload, name: 'connection test' };
}

/** What the dataset dialog's import mode does, per kind of source (J2-F4). */
export function importModeNote(
  importKind: 'table' | 'stream' | 'iceberg table',
  federated: boolean,
): string {
  if (importKind === 'stream') {
    return 'Running the tap pulls the stream’s records into the lake as a snapshot. A tap is a ' +
      'snapshot mechanism by nature — there is no live passthrough to compare it with.';
  }
  if (importKind === 'table' && federated) {
    return 'Adds a lake copy of the table, but this repository is federated, so queries stay live. ' +
      'Set an interval refresh on the dataset and the planner may serve the copy while it is fresh.';
  }
  return 'Import copies the table into the lake as a snapshot, and queries read the copy — it is ' +
    'as fresh as its last import or refresh.';
}

/**
 * Where a repository connects, as labelled values — the sheet and the repository page show the
 * same rows. Secret values arrive already masked from the server; nothing here decides what to hide.
 */
export function connectionSummary(repo: DataRepository): { label: string; value: string }[] {
  switch (repo.type) {
    case 'RELATIONAL_DB':
      return [
        { label: 'Engine',   value: repo.engine },
        { label: 'Host',     value: `${repo.host}:${repo.port}` },
        { label: 'Database', value: repo.database },
        ...(repo.schema   ? [{ label: 'Schema',   value: repo.schema }]   : []),
        ...(repo.username ? [{ label: 'Username', value: repo.username }] : []),
      ];
    case 'OBJECT_STORAGE':
      return [
        { label: 'Provider', value: repo.provider },
        { label: 'Bucket',   value: repo.bucketName },
        ...(repo.endpoint ? [{ label: 'Endpoint', value: repo.endpoint }] : []),
        ...(repo.region   ? [{ label: 'Region',   value: repo.region }]   : []),
      ];
    case 'FILE_SYSTEM':
      return [{ label: 'Holds', value: 'uploaded files' }];
    case 'ICEBERG_REST':
      return [
        { label: 'Catalog',  value: repo.catalogUri },
        ...(repo.warehouse ? [{ label: 'Warehouse', value: repo.warehouse }] : []),
        { label: 'Provider', value: repo.provider },
        ...(repo.endpoint  ? [{ label: 'Endpoint',  value: repo.endpoint }]  : []),
        ...(repo.region    ? [{ label: 'Region',    value: repo.region }]    : []),
      ];
    case 'SINGER_TAP':
      // Settings, not a connection string: a tap has no address Aran dials.
      return [
        { label: 'Tap', value: repo.tapId },
        ...Object.entries(repo.config ?? {}).map(([key, value]) => ({ label: key, value })),
      ];
    default:
      return [];
  }
}

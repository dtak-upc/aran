import type { DataRepository, RelationalEngineInfo } from '@/services/types';
import { importKindOf } from '@/lib/singerTap';

/**
 * How datasets get into a repository (UI Tier C3, audit J2-F8/J2-F9): the three ways the "Add
 * datasets" sheet offers, decided from what the repository and its engine can do — never a
 * sentence that the code does not check.
 */
export type EnrolmentMode = 'upload' | 'import' | 'live';

/** The engines that have a live scanner (`FederatedScanExpression`), until capabilities load. */
const LIVE_SCAN_ENGINES = new Set(['POSTGRESQL', 'MYSQL', 'MARIADB']);

/**
 * Whether an engine can be read live: its published capability once the engine list has loaded,
 * else {@link LIVE_SCAN_ENGINES}. Ids compare without case.
 */
export function engineScansLive(engineId: string | undefined, engines: RelationalEngineInfo[] | null): boolean {
  const id = engineId?.toUpperCase() ?? '';
  const engine = engines?.find((e) => e.id.toUpperCase() === id);
  return engine ? engine.supportsFederation : LIVE_SCAN_ENGINES.has(id);
}

/**
 * Whether a table of this repository can be registered to read live — the client's mirror of the
 * server's `DatasetService.isLiveReadable`: a relational repository registered with federation on,
 * over an engine with a live scanner, or an Iceberg REST catalog. Object storage resolves live too,
 * but nothing can bootstrap it there (V35), so it is not offered. The server decides; this only
 * avoids offering what it would refuse.
 */
export function canReadLive(repository: DataRepository | undefined, engines: RelationalEngineInfo[] | null): boolean {
  if (!repository) return false;
  if (repository.type === 'ICEBERG_REST') return true;
  if (repository.type !== 'RELATIONAL_DB' || !repository.federated) return false;
  return engineScansLive(repository.engine, engines);
}

/** Whether a dataset under this engine can be filled at all today. */
export function engineCanIngest(engine: RelationalEngineInfo): boolean {
  return engine.supportsFederation || engine.bulkExtractReady;
}

/**
 * How a user can get data in under this engine, in the order they should consider it.
 *
 * Derived from the published capability rather than written out per engine: the sentence this
 * replaces said "table import (PostgreSQL)" and was quietly wrong from the day a second engine
 * gained an extract. File upload is last and unconditional — it needs nothing from the engine,
 * which is exactly why it is the fallback when the list would otherwise be empty.
 */
export function relationalIngestionModes(engine: RelationalEngineInfo | null): string[] {
  const modes: string[] = [];
  if (engine === null || engine.bulkExtractReady) modes.push('table import');
  if (engine === null || engine.supportsFederation) modes.push('live federation (federated repositories)');
  modes.push('file upload');
  return modes;
}

/**
 * Whether a file can be uploaded into this repository: every kind but a database registered with
 * federation on (the kind schema's `FEDERATION_DISABLED`, C3 review 3) — there every dataset is
 * read live, so an uploaded file would be read from a table named after its identifier, which
 * usually does not exist.
 */
export function canUpload(repository: DataRepository | undefined): boolean {
  return !(repository?.type === 'RELATIONAL_DB' && repository.federated === true);
}

/** The ways this repository takes datasets, in the order the sheet offers them. */
export function enrolmentModes(
  repository: DataRepository | undefined,
  engines: RelationalEngineInfo[] | null,
): EnrolmentMode[] {
  const modes: EnrolmentMode[] = [];
  if (importKindOf(repository, engines) !== null) modes.push('import');
  if (canReadLive(repository, engines)) modes.push('live');
  if (canUpload(repository)) modes.push('upload');
  return modes;
}

/**
 * What reading live costs, said before anyone picks it (J2-F8). Nothing is copied, so every query
 * is a query against the source — its load, its latency, its availability — and a change there is
 * a change in every answer at once.
 */
export function liveCostNote(repositoryName: string): string {
  return `Nothing is copied. Every query over these tables runs against ${repositoryName} as it ` +
    'happens: it adds load to that source, waits on its latency, and fails while the source is ' +
    'unreachable. A column changed there changes answers at once — Review changes on the dataset ' +
    'checks the source on demand. Import instead to query a copy refreshed when you choose.';
}

/** A dataset identifier suggested by an uploaded file's name: the name without its extension. */
export function identifierFromFile(fileName: string): string {
  const base = fileName.replace(/\\/g, '/').split('/').pop() ?? fileName;
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).trim();
}

/** One table of the schema browser: its name, and whether it is already a dataset of the repository. */
export interface BrowsableTable {
  name: string;
  registered: boolean;
}

/** The scanned tables, each marked registered or not, in the order the source listed them. */
export function browsableTables(scanned: readonly string[], registeredNames: readonly string[]): BrowsableTable[] {
  const registered = new Set(registeredNames);
  return scanned.map((name) => ({ name, registered: registered.has(name) }));
}

/** The tables a filter shows — a case-insensitive substring, as the lists' search boxes are. */
export function filterTables(tables: readonly BrowsableTable[], filter: string): BrowsableTable[] {
  const needle = filter.trim().toLowerCase();
  return needle === '' ? [...tables] : tables.filter((t) => t.name.toLowerCase().includes(needle));
}

/**
 * The "select all shown" box's state over what the filter shows and what can be picked (registered
 * tables cannot): all, none, or some — the tri-state a checkbox header renders as `mixed`.
 */
export function selectionState(shown: readonly BrowsableTable[], selected: ReadonlySet<string>): 'all' | 'none' | 'some' {
  const pickable = shown.filter((t) => !t.registered);
  if (pickable.length === 0) return 'none';
  const picked = pickable.filter((t) => selected.has(t.name)).length;
  if (picked === 0) return 'none';
  return picked === pickable.length ? 'all' : 'some';
}

/** One table's registration, as the sheet reports it after submitting. */
export type EnrolmentOutcome =
  | { name: string; status: 'waiting' }
  | { name: string; status: 'sending' }
  | { name: string; status: 'started'; datasetId: string }
  | { name: string; status: 'failed'; message: string };

/** "3 registered, 1 failed" — the summary line a batch ends on, never a success over a failure. */
export function outcomeSummary(outcomes: readonly EnrolmentOutcome[]): string {
  const started = outcomes.filter((o) => o.status === 'started').length;
  const failed = outcomes.filter((o) => o.status === 'failed').length;
  const pending = outcomes.length - started - failed;
  const parts = [`${started} registered`];
  if (failed > 0) parts.push(`${failed} failed`);
  if (pending > 0) parts.push(`${pending} still sending`);
  return parts.join(', ');
}

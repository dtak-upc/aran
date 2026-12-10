import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X, Pencil, Trash2, Database, HardDrive, Folder, Copy, Check, Plug, Plus } from 'lucide-react';
import type { DataRepository, Project, RepositoryType } from '@/services/types';
import { copyText } from '@/lib/clipboard';
import { DatasetName } from '@/components/datasets/DatasetName';
import type { ConnectionStatusView } from '@/lib/connectionStatus';
import { connectionSummary } from '@/lib/repositoryKinds';
import { StatusDot } from '@/components/StatusDot';
import { formatAsOf } from '@/lib/format';
import { datasetPath } from '@/lib/objectPaths';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { ReadOnlyNote } from '@/components/ReadOnlyNote';
import { readOnlyProps } from '@/lib/projectAccess';

interface RepositoryDetailPanelProps {
  repository: DataRepository;
  project?: Project;
  onClose: () => void;
  onEdit?: (repo: DataRepository) => void;
  onDelete?: (repo: DataRepository) => void;
  datasetCount?: number;
  /**
   * Where the count's read stands (review 2 of C7): `updating` keeps the count with "updating…"
   * beside it, `failed` keeps it with when it was read — or says it could not be read — so a
   * background re-read never flickers it away and a failed one is never a silent absence.
   */
  datasetCountState?: 'settled' | 'updating' | 'failed';
  /** When the count shown was read (ms), for the failure's "as of". */
  datasetCountReadAt?: number;
  /**
   * Its datasets, each a link to its page (UI Tier C1, J2-F14: the panel said "Registered
   * datasets 1" and listed none). Omitted, only the count is shown.
   */
  datasets?: ReadonlyArray<{ id: string; name: string; displayLabel?: string | null }>;
  /** The repository's own page, offered as "Open page" when given. */
  pagePath?: string;
  /** What the last connection test found (J2-F19); omitted, the section is not shown. */
  connection?: ConnectionStatusView;
}

const typeIcon: Record<RepositoryType, React.ReactNode> = {
  RELATIONAL_DB:   <Database className="w-4 h-4" />,
  OBJECT_STORAGE:  <HardDrive className="w-4 h-4" />,
  FILE_SYSTEM:     <Folder className="w-4 h-4" />,
  SINGER_TAP:      <Plug className="w-4 h-4" />,
  ICEBERG_REST:    <HardDrive className="w-4 h-4" />,
};

/**
 * The sheet's own words for a kind, not the lists' REPOSITORY_KIND_SHORT: this line says ICEBERG
 * CATALOG where a list chip says ICEBERG REST, and aligning the two is a copy decision of its own.
 */
const typeLabel: Record<string, string> = {
  RELATIONAL_DB:   'Relational DB',
  OBJECT_STORAGE:  'Object Storage',
  FILE_SYSTEM:     'File System',
  SINGER_TAP:      'Singer Tap',
  ICEBERG_REST:    'Iceberg Catalog',
};

/**
 * One connection value with its copy button. J5-F17's rule: "copied" only when the write
 * resolved; when it did not (an `http://` install has no clipboard API, or permission was
 * denied) the row says so and the value — `select-text`, since the list view around this sheet
 * is `select-none` — is there to select by hand.
 */
export const ConnectionDetailRow: React.FC<{
  label: string;
  value: string;
  /** true = copied, false = the copy failed, null = no copy attempted. */
  copied: boolean | null;
  onCopy: () => void;
}> = ({ label, value, copied, onCopy }) => (
  <div className="flex items-start gap-2 group">
    <span className="text-[9px] font-mono uppercase tracking-wider text-muted-foreground w-20 shrink-0 pt-[1px]">
      {label}
    </span>
    <span className="flex-1 min-w-0 flex flex-col gap-0.5">
      <span className="text-[10.5px] font-mono text-foreground/80 break-all select-text">{value}</span>
      {copied === false && (
        <span role="status" className="text-[10px] text-muted-foreground">
          couldn’t copy — select it
        </span>
      )}
    </span>
    <button
      type="button"
      title={copied === false ? `Couldn’t copy — select the ${label} instead` : `Copy ${label}`}
      onClick={onCopy}
      aria-label={`Copy ${label}`}
      className="shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-muted-foreground hover:text-foreground transition-all p-0.5"
    >
      {copied === true
        ? <Check className="w-3 h-3 text-success" />
        : <Copy className="w-3 h-3" />}
    </button>
  </div>
);

/**
 * A repository's connection values, each with its copy button. One outcome shows at a time,
 * keyed by the row's label, so copying a second value replaces the first one's indicator.
 */
export const ConnectionDetails: React.FC<{ repository: DataRepository }> = ({ repository }) => {
  const [copy, setCopy] = useState<{ label: string; ok: boolean } | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  const copyValue = async (label: string, value: string) => {
    const ok = await copyText(value);
    setCopy({ label, ok });
    // A failure stays up longer: it asks the reader to do something.
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setCopy((c) => (c?.label === label ? null : c));
    }, ok ? 2000 : 6000);
    timers.current.add(timer);
  };

  return (
    <>
      {connectionSummary(repository).map(({ label, value }) => (
        <ConnectionDetailRow
          key={label}
          label={label}
          value={value}
          copied={copy?.label === label ? copy.ok : null}
          onCopy={() => void copyValue(label, value)}
        />
      ))}
    </>
  );
};

export const RepositoryDetailPanel: React.FC<RepositoryDetailPanelProps> = ({
  repository,
  project,
  onClose,
  onEdit,
  onDelete,
  datasetCount,
  datasetCountState = 'settled',
  datasetCountReadAt,
  datasets,
  pagePath,
  connection,
}) => {
  const { readOnlyReason } = useProjectPermissions(repository.projectId);
  const readOnly = readOnlyProps(readOnlyReason, 'repo-detail-read-only');
  return (
    <div className="h-full min-h-0 flex flex-col">
      <div className="h-11 flex items-center justify-between px-4 border-b border-border bg-card/60 shrink-0">
        <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-primary select-none">
          repository · detail
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close repository details"
          className="text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {(datasetCount !== undefined || datasetCountState === 'failed') && (
          <div className="rounded-md border border-border/60 bg-muted/10 px-4 py-2.5 font-mono">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[9px] uppercase tracking-wider text-muted-foreground">Registered datasets</span>
              <span className="ml-auto text-[10px] text-muted-foreground" role="status" data-testid="repo-detail-dataset-count-note">
                {datasetCountState === 'updating' && datasetCount !== undefined
                  ? 'updating…'
                  : datasetCountState === 'failed'
                    ? datasetCount !== undefined && datasetCountReadAt
                      ? `couldn’t re-read — as of ${formatAsOf(datasetCountReadAt)}`
                      : 'couldn’t be read'
                    : null}
              </span>
              <span className="text-sm font-bold text-foreground tabular-nums" data-testid="repo-detail-dataset-count">
                {datasetCount ?? '—'}
              </span>
            </div>
            {datasets && datasets.length > 0 && (
              <ul className="mt-2 space-y-1 text-[11px]" data-testid="repo-detail-datasets">
                {datasets.map((d) => (
                  <li key={d.id} className="truncate">
                    <Link to={datasetPath(d.id)} className="text-primary hover:underline"><DatasetName dataset={d} /></Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <ReadOnlyNote id="repo-detail-read-only" reason={readOnlyReason} />
        {/* Add datasets with this repository already chosen (C3, J2-F9). */}
        {readOnlyReason ? (
          <button
            type="button"
            data-testid="repo-detail-add-datasets"
            {...readOnly}
            className="flex w-full h-8 items-center justify-center gap-1.5 rounded-md border border-primary/40 text-[10px] font-mono font-semibold uppercase tracking-wider text-primary disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Plus className="w-3 h-3" aria-hidden="true" />
            Add datasets
          </button>
        ) : <Link
          to={`/datasets?add=${repository.id}`}
          data-testid="repo-detail-add-datasets"
          className="flex h-8 items-center justify-center gap-1.5 rounded-md border border-primary/40 text-[10px] font-mono font-semibold uppercase tracking-wider text-primary hover:bg-primary/10 transition-colors"
        >
          <Plus className="w-3 h-3" aria-hidden="true" />
          Add datasets
        </Link>}
        {pagePath && (
          <Link to={pagePath} data-testid="repo-detail-open-page" className="block text-[11px] text-primary hover:underline">
            Open its page — what its datasets feed, and their history →
          </Link>
        )}

        <div className="flex items-start gap-3">
          <span className="text-primary shrink-0 mt-0.5">
            {typeIcon[repository.type]}
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground leading-snug truncate">
              {repository.name}
            </h3>
            <span className="text-[9px] font-mono uppercase tracking-wider text-muted-foreground">
              {typeLabel[repository.type] ?? repository.type}
            </span>
          </div>
        </div>

        {repository.description && (
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            {repository.description}
          </p>
        )}

        {project && (
          <div className="flex items-center gap-2">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: project.color || '#7c3aed' }}
            />
            <span className="text-[10px] font-mono text-foreground/70 truncate">
              {project.name}
            </span>
          </div>
        )}

        <span className="block h-[1px] bg-border" />

        {/* The last test's own words, in full — the list row only has room for its label. */}
        {connection && (
          <div className="space-y-1.5" data-testid="repo-detail-last-test">
            <span className="text-[9px] font-mono uppercase tracking-wider text-muted-foreground">
              Last connection test
            </span>
            <div className="flex items-center gap-2">
              <StatusDot variant={connection.variant} label={connection.label} />
              {connection.when && (
                <span className="text-[10px] font-mono text-muted-foreground">{connection.when}</span>
              )}
            </div>
            <p className="text-[10.5px] text-foreground/80 leading-relaxed break-words">{connection.title}</p>
          </div>
        )}

        {/* Connection details with copy-on-click */}
        <div className="space-y-2.5">
          <span className="text-[9px] font-mono uppercase tracking-wider text-muted-foreground">
            Connection
          </span>
          <ConnectionDetails repository={repository} />
        </div>
      </div>

      <div className="shrink-0 border-t border-border p-3 flex items-center gap-2">
        {onEdit && (
          <button
            type="button"
            onClick={() => onEdit(repository)}
            {...readOnly}
            className="disabled:opacity-50 disabled:cursor-not-allowed flex-1 h-8 flex items-center justify-center gap-1.5 text-[10px] font-mono font-semibold uppercase tracking-wider text-foreground/80 hover:text-primary border border-border hover:border-primary/30 rounded-md transition-all cursor-pointer"
          >
            <Pencil className="w-3 h-3" />
            Edit
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            onClick={() => onDelete(repository)}
            {...readOnly}
            className="disabled:opacity-50 disabled:cursor-not-allowed flex-1 h-8 flex items-center justify-center gap-1.5 text-[10px] font-mono font-semibold uppercase tracking-wider text-foreground/80 hover:text-error border border-border hover:border-error/30 rounded-md transition-all cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            Delete
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="flex-1 h-8 flex items-center justify-center gap-1.5 text-[10px] font-mono font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground border border-border rounded-md transition-all cursor-pointer"
        >
          Close
        </button>
      </div>
    </div>
  );
};

import React from 'react';
import { Link } from 'react-router-dom';
import type { DashboardSummary } from '@/services/types';
import { projectSchemaOf } from '@/lib/orientation';

/**
 * What the workbench's result area says before any schema is promoted (audit §4.3 S2, J1-F15 =
 * J5-F16): the three steps to a queryable schema, each linked, with what the tenant already has —
 * how many datasets are registered, and "Promote v4" when a compiled DRAFT is waiting.
 *
 * In the result area, not instead of the editor: `oql-editor` stays mounted and Run stays enabled
 * — the server decides (R1), and `workbench-contract.spec.ts` runs a query on a never-promoted
 * tenant (a4) and expects the NO_SCHEMA error text unchanged, as `oql-error` in this card's place.
 * The copy keys off the catalog's `empty`, so pay-as-you-go Move 1 (singletons in the catalog)
 * retires the card with no change here.
 *
 * `summary` is the dashboard's counts (`GET /api/dashboard/summary`); undefined while it loads and
 * null when it could not be read — then the steps stay and no number is invented.
 *
 * `projectId` is the project the workbench reads: its compiled draft is the one offered.
 *
 * `noProject` is a person who can read no project: each project has a schema of its own, so the
 * first step is creating one, and nothing is counted, because there is nothing to count yet.
 */
export const NoSchemaNotice: React.FC<{ summary?: DashboardSummary | null; projectId?: string | null; noProject?: boolean }> = ({ summary, projectId = null, noProject = false }) => {
  const datasets = noProject ? 'none yet'
    : summary
      ? `${summary.datasets} registered${summary.datasets > 0 ? `, ${summary.readyDatasets} ready` : ''}`
      : summary === null ? 'the count could not be read' : 'counting…';
  const draft = noProject || !summary ? null : projectSchemaOf(summary, projectId)?.draftSchemaVersion ?? null;
  return (
    <div role="status" data-testid="wb-no-schema" data-state={noProject ? 'no-project' : 'no-schema'} className="wb-guide">
      <h2 className="wb-guide-h">No schema is promoted yet</h2>
      {noProject ? (
        <p className="wb-guide-p">
          The workbench queries a project&apos;s promoted integrated schema, and you have no project yet.
          Four steps get you one:
        </p>
      ) : (
        <p className="wb-guide-p">
          The workbench queries the promoted integrated schema; until there is one, every query answers
          &ldquo;No active global schema&rdquo;. Three steps get you one:
        </p>
      )}
      <ol className="wb-guide-steps">
        {noProject && (
          <li data-testid="wb-no-schema-project">
            <Link to="/projects" state={{ create: true }}>Create a project</Link>
            <span className="wb-guide-dim"> — first: each project has a schema of its own</span>
          </li>
        )}
        <li>
          <Link to="/datasets">Add datasets</Link>
          <span className="wb-guide-dim" data-testid="wb-no-schema-datasets"> — {datasets}</span>
        </li>
        <li><Link to="/alignments">Align and compile</Link><span className="wb-guide-dim"> — enroll sources in a project&apos;s model, align them, compile a version</span></li>
        <li>
          {draft !== null
            ? <><Link to="/versions" data-testid="wb-no-schema-promote" className="wb-guide-cta">Promote v{draft}</Link><span className="wb-guide-dim"> — compiled and waiting</span></>
            : <><Link to="/versions">Promote a version</Link><span className="wb-guide-dim"> — make it the one queries run on</span></>}
        </li>
      </ol>
      <p className="wb-guide-dim">The editor and Run stay here: you can write a query now, and it will say what is missing.</p>
    </div>
  );
};

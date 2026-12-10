import React from 'react';
import { Link } from 'react-router-dom';
import useProjectsStore from '@/stores/projectsStore';
import { reachLine, reachNotes, type ReachLine, type ReachLink } from '@/lib/datasetReach';

type Subject = Parameters<typeof reachLine>[0];

const linkClass = 'text-primary underline underline-offset-2 hover:no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm';

/** A link that makes the dataset's project the working one first, as the setup checklist's do. */
export const StepLink: React.FC<{ link: ReachLink; testId?: string }> = ({ link, testId }) => (
  <Link
    to={link.to}
    data-testid={testId}
    onClick={(e) => {
      e.stopPropagation();
      useProjectsStore.getState().setActiveProject(link.projectId);
    }}
    className={linkClass}
  >
    {link.label}
  </Link>
);

const Sentence: React.FC<{ line: ReachLine; testId: string }> = ({ line, testId }) => (
  <>
    {line.classes && line.lead !== undefined ? (
      <>
        {line.lead}
        {line.classes.map((c, i) => (
          <React.Fragment key={c.label}>
            {i > 0 && ', '}
            <StepLink link={c} />
          </React.Fragment>
        ))}
        .
      </>
    ) : line.text}
    {line.link && <> <StepLink link={line.link} testId={`${testId}-link`} /></>}
  </>
);

/**
 * Whether queries read this dataset yet, as one line with a link to the step that changes it
 * (`lib/datasetReach`). `short` is the lists' form, one glance per row; the dataset's page shows
 * the whole sentence and, beside it, a version held for review. Renders nothing without a reach.
 */
export const DatasetReachLine: React.FC<{ dataset: Subject; testId: string; short?: boolean; className?: string }> = ({
  dataset, testId, short = false, className = '',
}) => {
  const line = reachLine(dataset, { short });
  const notes = short ? [] : reachNotes(dataset);
  if (!line && notes.length === 0) return null;
  if (short) {
    return (
      <span data-testid={testId} data-state={dataset.reach?.state} className={`font-sans text-[11px] text-muted-foreground ${className}`}>
        {line && <Sentence line={line} testId={testId} />}
      </span>
    );
  }
  // The page's one line about it, announced when a promote or a new copy changes it under the reader.
  return (
    <div role="status" data-testid={testId} data-state={dataset.reach?.state} className={`text-xs text-foreground space-y-1 ${className}`}>
      {line && <p><Sentence line={line} testId={testId} /></p>}
      {notes.map((note) => (
        <p key={note.text} data-testid={`${testId}-pending`}><Sentence line={note} testId={`${testId}-pending`} /></p>
      ))}
    </div>
  );
};

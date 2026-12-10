import React from 'react';
import { Link } from 'react-router-dom';
import { SectionTitle } from '@/components/objectPage/ObjectPage';
import { StatusBadge } from '@/components/products/ProductBadges';
import { classPath, productPath, projectPath } from '@/lib/objectPaths';
import type { DatasetUsage } from '@/lib/impact';

/**
 * What uses this dataset (UI Tier C1, audit J2-F14: "before deleting a dataset a user cannot see
 * the two classes and one product that depend on it"): the active classes it feeds, the products
 * that read them, the integration models it is enrolled in and the alignments over it — each a
 * link to its own page. The same reading the delete's confirmation names (`lib/impact.ts`), so the
 * page and the dialog cannot disagree. What could not be read is said, so an empty list is never
 * a failure in disguise.
 */
export type DatasetUsageLoad =
  | { status: 'loading' }
  | { status: 'ready'; usage: DatasetUsage };

const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="text-[12px] text-muted-foreground">{children}</p>
);

/**
 * A repository's page shows the same reading for all its datasets at once (C1, J2-F14's
 * "repository page"); `subject` words it and prefixes its testids.
 */
type Subject = 'dataset' | 'repository';

function feedsNote(c: DatasetUsage['classes'][number], subject: Subject): string {
  if (subject === 'dataset') return c.sole ? '— its only source' : `— one of its ${c.sources} sources`;
  if (c.sole) return c.sources === 1 ? '— its only source is here' : `— all ${c.sources} of its sources are here`;
  return `— ${c.hits} of its ${c.sources} sources ${c.hits === 1 ? 'is' : 'are'} here`;
}

export const DatasetUsedByTab: React.FC<{ load: DatasetUsageLoad; onRetry: () => void; subject?: Subject }> = ({
  load, onRetry, subject = 'dataset',
}) => {
  if (load.status === 'loading') {
    return <p role="status" className="text-[12px] text-muted-foreground">Reading what uses this {subject}…</p>;
  }
  const { usage } = load;
  // A section over a read that failed says "not known", never the emptiness claim a read that
  // answered would earn (review 2 of C1). The labels are lib/impact.ts's own.
  const schemaUnread = usage.unchecked.includes('the active schema');
  const modelsUnread = usage.unchecked.filter((u) => u.startsWith('the model of '));
  return (
    <div className="space-y-6 text-[12px]" data-testid={`${subject}-used-by`}>
      {usage.unchecked.length > 0 && (
        <div role="status" className="border border-warning/40 bg-warning/5 rounded p-3 text-foreground flex flex-wrap items-center gap-3" data-testid={`${subject}-used-by-unchecked`}>
          <span>Not checked: {usage.unchecked.join(', ')} — what is listed below may not be everything.</span>
          <button type="button" onClick={onRetry} className="text-primary hover:underline">Check again</button>
        </div>
      )}

      <section>
        <SectionTitle right="in the active schema">Integrated classes it feeds</SectionTitle>
        {usage.classes.length === 0 ? (
          <Empty>{schemaUnread ? 'Not known — the active schema could not be read.' : 'No class of the active schema reads it.'}</Empty>
        ) : (
          <ul className="space-y-1" data-testid={`${subject}-used-by-classes`}>
            {usage.classes.map((c) => (
              <li key={c.iri}>
                <Link to={classPath(c.name)} className="text-primary hover:underline font-mono">{c.name}</Link>{' '}
                <span className="text-muted-foreground">{feedsNote(c, subject)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <SectionTitle right="through the classes it feeds">Data products that read it</SectionTitle>
        {usage.products.length === 0 ? (
          <Empty>{usage.unchecked.includes('the data products') ? 'Not known — the products could not be read.' : 'No data product reads it.'}</Empty>
        ) : (
          <ul className="space-y-1" data-testid={`${subject}-used-by-products`}>
            {usage.products.map((p) => (
              <li key={p.productId} className="flex flex-wrap items-center gap-2">
                <Link to={productPath(p.productId)} className="text-primary hover:underline">{p.name}</Link>
                <StatusBadge status={p.status} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <SectionTitle right="in the projects you can see">Integration models</SectionTitle>
        {usage.enrolledIn.length === 0 && usage.alignments.length === 0 ? (
          <Empty>
            {modelsUnread.length > 0
              ? `No model that was read enrolls it; not known for ${modelsUnread.join(', ')}.`
              : 'No integration model enrolls it.'}
          </Empty>
        ) : (
          <>
            {usage.enrolledIn.length > 0 && (
              <p className="mb-2">
                Enrolled in the model of{' '}
                {usage.enrolledIn.map((m, i) => (
                  <React.Fragment key={m.projectId}>
                    {i > 0 && ', '}
                    <Link to={projectPath(m.projectId)} className="text-primary hover:underline">{m.projectName}</Link>
                  </React.Fragment>
                ))}.
              </p>
            )}
            {usage.alignments.length > 0 && (
              <ul className="space-y-1 font-mono text-[11px]" data-testid={`${subject}-used-by-alignments`}>
                {usage.alignments.map((a) => <li key={a}>{a}</li>)}
              </ul>
            )}
          </>
        )}
      </section>
    </div>
  );
};

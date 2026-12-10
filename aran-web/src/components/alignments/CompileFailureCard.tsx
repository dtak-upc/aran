import React from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle } from 'lucide-react';
import { compileFailureView, type CompileFailure, type CompileFailureNames } from '@/lib/compileFailure';

const NO_NAMES: CompileFailureNames = { datasets: [], mappings: [] };

/**
 * A refused rebuild in the compile panel (after a failed job) and in the Check (before one): the
 * failure in names, and links to the dataset, the wrapper or the alignment that fixes it. The links
 * only open pages, so a person who may not change the project sees them too.
 */
export const CompileFailureCard: React.FC<{
  failure: CompileFailure;
  names?: CompileFailureNames;
  testId: string;
  /** A heading on its own line ("Integration Failed"). */
  title?: string;
  /** Words before the sentence on its line ("A rebuild would fail (CODE): "). */
  lead?: string;
  className?: string;
}> = ({ failure, names = NO_NAMES, testId, title, lead, className = '' }) => {
  const view = compileFailureView(failure, names);
  return (
    <div role="alert" data-testid={testId} className={`text-error flex items-start ${className}`}>
      <AlertCircle size={title ? 15 : 12} className="shrink-0 mt-0.5" aria-hidden="true" />
      <div>
        {title && <div className="font-semibold">{title}</div>}
        <div className={title ? 'text-[10.5px] mt-1' : ''}>{lead}{view.sentence}</div>
        {/* The named sentence says what to fix, not everything the server said: a stale wrapper's
            source columns now, every dataset without a schema. Those stay one click away. */}
        {view.sentence !== failure.message && (
          <details className="mt-1.5 text-[10.5px]">
            <summary className="cursor-pointer w-fit rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">Details</summary>
            <p className="mt-1 break-words">{failure.message}</p>
          </details>
        )}
        {view.links.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
            {view.links.map((link) => (
              <Link key={link.to} to={link.to}
                className="text-[11px] font-semibold text-primary underline underline-offset-2 hover:decoration-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded">
                {link.label}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

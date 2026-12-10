import React from 'react';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';

/**
 * A connection test's progress and outcome. J2-F27: it sits above the dialog's footer, outside the
 * scrolling form — it rendered below the fold, so a click on Test seemed to do nothing.
 */
export const ConnectionTestStatus: React.FC<{
  testing: boolean;
  result: string | null;
  error: string | null;
  /**
   * A failure whose sentence the form shows under the field it names: here only a pointer to it,
   * the sentence for a screen reader, and the source's own words.
   */
  fieldFailure?: { sentence: string; details: string | null } | null;
}> = ({ testing, result, error, fieldFailure }) => {
  if (!testing && !result && !error && !fieldFailure) return null;
  return (
    <div
      className="border-t border-border px-5 py-3 text-xs font-mono"
      role={error || fieldFailure ? 'alert' : 'status'}
      data-testid="repo-test-status"
    >
      {testing && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 size={14} className="animate-spin text-primary" />
          Testing the connection… a first test of an engine may download its driver.
        </div>
      )}
      {result && (
        <div className="flex items-start gap-2 text-success">
          <CheckCircle2 size={16} className="shrink-0 pt-0.5" />
          <span>{result}</span>
        </div>
      )}
      {fieldFailure && (
        <div className="text-error space-y-1">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle size={16} className="shrink-0" />
            Connection Failed
          </div>
          <p>
            The field marked above says what to check.
            <span className="sr-only"> {fieldFailure.sentence}</span>
          </p>
          {fieldFailure.details && (
            <div className="bg-destructive text-destructive-foreground p-2 rounded max-h-28 overflow-y-auto text-[10.5px] leading-relaxed break-all select-text whitespace-pre-line">
              {fieldFailure.details}
            </div>
          )}
        </div>
      )}
      {error && (
        <div className="text-error space-y-1">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle size={16} className="shrink-0" />
            Connection Failed
          </div>
          <div className="bg-destructive text-destructive-foreground p-2 rounded max-h-28 overflow-y-auto text-[10.5px] leading-relaxed break-all select-text whitespace-pre-line">
            {error}
          </div>
        </div>
      )}
    </div>
  );
};

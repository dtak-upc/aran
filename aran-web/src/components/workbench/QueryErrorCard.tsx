import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { failureMessageAndHint, sqlTableNote, type QueryFailure } from '@/lib/queryFailure';
import { copyText } from '@/lib/clipboard';

/**
 * A failed Run or Explain (audit §4.3 S5, J5-F15): one card that REPLACES the result (R4), headed
 * by the kind of failure read from `errorCode`, with where it is ("line 3, column 14" — a button
 * that moves the caret there), the engine's message verbatim but for a parser offset that the
 * location already states, with a refused SQL habit's hint on a
 * line of its own (v34 asserts `Expected literal`, and the docs' error table quotes the messages),
 * did-you-mean chips, and the reference a support request quotes (`X-Correlation-ID`) for the
 * failures a user cannot explain themselves.
 *
 * Carries `oql-error`, which `WorkbenchPage.run` settles on and `errorText()` reads. A check-oql
 * finding never renders here — that is advice, in the status bar's `oql-diagnostic` list (R1).
 */
export function QueryErrorCard(props: {
  failure: QueryFailure;
  /**
   * Whether the editor still holds the text that failed, so its location still points somewhere.
   * When it does not, the location is shown but not offered as a place to jump to.
   */
  locatable: boolean;
  /** Move the caret to the failure's span (offsets into the text that was sent). */
  onLocate?: (from: number, to: number) => void;
  /** Replace the failure's span with a suggestion — one undoable edit. */
  onFix?: (from: number, to: number, insert: string) => void;
  /** How a suggestion is written into the text (quoted when it must be). */
  quote?: (name: string) => string;
  /** Open a new, empty SQL tab — offered when the hint says only SQL mode has a form for it. */
  onOpenSqlTab?: () => void;
  /** Why a SQL tab cannot open now (a full worksheet): the button stays, disabled, and says so. */
  sqlTabRefusal?: string | null;
}) {
  const { failure, locatable } = props;
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const span = failure.span;
  const where = failure.line !== null && failure.column !== null ? `line ${failure.line}, column ${failure.column}` : null;
  const canFix = locatable && !!span && span.to > span.from && !!props.onFix;
  const said = failureMessageAndHint(failure);
  // The parser counts from 0 and the location from 1, so "at position 61" beside "line 1, column 62"
  // read as two places. The message keeps its offset everywhere else (JDBC, the SDK).
  const message = where ? said.message.replace(/ at position \d+(?=[,.;:]|$)/, '') : said.message;
  const refusalId = useId();

  async function copyReference() {
    if (!failure.reference) return;
    setCopied((await copyText(failure.reference)) ? 'ok' : 'failed');
  }

  return (
    <div className="wb-error" role="alert" data-testid="oql-error" data-kind={failure.kind} data-error-code={failure.errorCode ?? undefined}>
      <div className="wb-error-head">
        <span className="wb-error-icon" aria-hidden="true">⚠</span>
        <span className="wb-error-title">{failure.heading}</span>
        {failure.errorCode && <code className="wb-error-code">{failure.errorCode}</code>}
        {where && (locatable && span && props.onLocate ? (
          <button type="button" className="wb-error-where" data-testid="oql-error-location"
            title="Move the caret to where the query failed"
            onClick={() => props.onLocate?.(span.from, span.to)}>{where}</button>
        ) : (
          <span className="wb-error-where is-static" data-testid="oql-error-location"
            title="The editor no longer holds the text that failed">{where}</span>
        ))}
      </div>
      <p className="wb-error-msg" data-testid="oql-error-message">{message}</p>
      {said.hint && <p className="wb-error-note" data-testid="oql-error-hint">{said.hint}</p>}
      {said.hint && failure.suggestsSql && props.onOpenSqlTab && (
        <div className="wb-error-fixes">
          {/* An empty tab, not this query copied: the SQL tier names its tables differently. */}
          <button type="button" className="btn btn-ghost sm" data-testid="oql-error-sql-tab"
            disabled={!!props.sqlTabRefusal} aria-describedby={props.sqlTabRefusal ? refusalId : undefined}
            onClick={props.onOpenSqlTab}>Open a SQL tab</button>
          {props.sqlTabRefusal && <span id={refusalId} className="wb-error-label">{props.sqlTabRefusal}</span>}
        </div>
      )}
      {failure.alternatives.length > 0 && (
        <div className="wb-error-fixes">
          <span className="wb-error-label">{canFix ? 'Did you mean' : 'Names that resolve'}</span>
          {failure.alternatives.map((alt) => canFix ? (
            <button key={alt} type="button" className="wb-chip" data-testid="oql-error-fix"
              title={`Replace ${failure.token ?? 'it'} with ${alt}`}
              onClick={() => props.onFix?.(span!.from, span!.to, props.quote ? props.quote(alt) : alt)}>{alt}</button>
          ) : (
            <code key={alt} className="wb-chip is-static">{alt}</code>
          ))}
        </div>
      )}
      {sqlTableNote(failure) && <p className="wb-error-note" data-testid="oql-error-table-note">{sqlTableNote(failure)}</p>}
      {failure.kind === 'no-schema' && (
        <p className="wb-error-note">
          Queries run against the promoted schema. <Link to="/versions">Promote a version</Link> or
          {' '}<Link to="/alignments">compile one from Alignments</Link> first.
        </p>
      )}
      {failure.kind === 'no-project' && (
        <p className="wb-error-note">
          Choose one in the Worksheets panel under &ldquo;Saved in&rdquo;, or open it from <Link to="/projects">Projects</Link>.
        </p>
      )}
      {failure.kind === 'timeout' && (
        <p className="wb-error-note">
          The page stopped waiting. Aran may still be finishing this query on the server; nothing
          was cancelled there.
        </p>
      )}
      {failure.reference && (
        <div className="wb-error-ref">
          <span className="wb-error-label">Reference</span>
          <code data-testid="oql-error-reference">{failure.reference}</code>
          <button type="button" className="wb-link" onClick={() => void copyReference()}>
            {copied === 'ok' ? 'copied' : 'copy'}
          </button>
          {copied === 'failed' && <span className="wb-error-label">select it to copy — the clipboard is not available here</span>}
        </div>
      )}
    </div>
  );
}

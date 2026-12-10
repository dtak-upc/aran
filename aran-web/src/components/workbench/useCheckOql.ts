import { useEffect, useState } from 'react';
import { api, DEADLINES } from '@/services/api';
import type { OqlCheck } from '@/services/types';
import { queryFailureOf, type QueryFailure } from '@/lib/queryFailure';
import { TEXT_FAILURES, checkFindings, type CheckFinding } from '@/lib/oqlFindings';

/**
 * check-oql (W-B1) as the user types (audit §4.3 S3): 500 ms after the text stops changing,
 * latest wins — a newer text aborts the request for an older one, and an answer for text the
 * editor no longer holds is never shown. Parse and lower only, never optimize (P1 on the typing
 * path), so a green check means "names and shape checked", never "will run".
 *
 * Advice, never a gate (R1): nothing here can disable Run or render `oql-error`.
 */

const CHECK_DELAY_MS = 500;

type CheckResult =
  | { status: 'ok'; text: string; check: OqlCheck }
  | { status: 'refused'; text: string; failure: QueryFailure; findings: CheckFinding[] }
  /** The check itself could not run — no connection, a timeout, a fault. Says nothing about the text. */
  | { status: 'unavailable'; text: string; failure: QueryFailure };

export type CheckState =
  /** Not checked in this tier or state (SQL, no promoted schema). */
  | { status: 'off' }
  | { status: 'idle' }
  /** Typing, or the check for this text is in flight. */
  | { status: 'pending' }
  | CheckResult;

/**
 * @param projectId the project whose live schema the text is checked against
 * @param text   what the editor holds now
 * @param enabled whether this text is OQL checked against a promoted schema
 */
export function useCheckOql(projectId: string | null, text: string, enabled: boolean): CheckState {
  const [result, setResult] = useState<CheckResult | null>(null);
  const on = enabled && !!projectId;

  useEffect(() => {
    if (!on || !projectId || !text.trim()) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      api.checkOql(projectId, text, { signal: ctrl.signal })
        .then((check) => setResult({ status: 'ok', text, check }))
        .catch((e: unknown) => {
          if (ctrl.signal.aborted) return;
          const failure = queryFailureOf(e, { text, lang: 'oql' }, Math.round(DEADLINES.catalog / 1000));
          setResult(TEXT_FAILURES.includes(failure.kind)
            ? { status: 'refused', text, failure, findings: checkFindings(failure) }
            : { status: 'unavailable', text, failure });
        });
    }, CHECK_DELAY_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [projectId, text, on]);

  if (!on) return { status: 'off' };
  if (!text.trim()) return { status: 'idle' };
  // A result is shown only for the text it was computed for: anything else is still being checked.
  return result && result.text === text ? result : { status: 'pending' };
}

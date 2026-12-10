import React from 'react';
import { Loader2 } from 'lucide-react';
import { ErrorNotice } from './ErrorNotice';
import type { EmptyListClaim } from '@/lib/listLoads';

/**
 * What a list shows where its rows would be, when there are none (UI audit J8-F2, J2-F22) — one
 * component for every aggregated list, so no view can skip an arm. `children` is the onboarding
 * empty state ("No … yet" and its Register), and it is rendered ONLY for a load that answered
 * empty: a failed load is the error notice with its Retry, never an invitation to register again.
 */
export const ListEmptyBody: React.FC<{
  claim: EmptyListClaim;
  /** Plural noun, lower case: "datasets", "repositories". */
  noun: string;
  loadingLabel: string;
  errorTitle: string;
  error: unknown;
  onRetry: () => void;
  errorTestId: string;
  children: React.ReactNode;
}> = ({ claim, noun, loadingLabel, errorTitle, error, onRetry, errorTestId, children }) => {
  switch (claim) {
    case 'loading':
      return (
        <div role="status" className="flex flex-col items-center gap-3 text-muted-foreground">
          <Loader2 className="animate-spin w-8 h-8 text-primary opacity-50" aria-hidden="true" />
          <span className="font-mono text-xs uppercase tracking-widest">{loadingLabel}</span>
        </div>
      );
    case 'error':
      return <ErrorNotice testId={errorTestId} title={errorTitle} error={error} onRetry={onRetry} />;
    case 'filtered':
      return (
        <div role="status" className="py-8 text-center text-xs text-muted-foreground">
          No {noun} match the current search or filter.
        </div>
      );
    case 'empty':
      return <>{children}</>;
  }
};

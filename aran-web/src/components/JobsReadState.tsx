import React from 'react';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import type { JobsRead } from '@/hooks/useJobsRead';

/**
 * A History tab's word while the workspace's jobs have not been read: still reading, or why the
 * read failed, with Retry — never a "Reading…" that cannot end (review 2 of C1). One component
 * for the dataset, repository and product pages' History tabs.
 */
export const JobsReadState: React.FC<{ read: JobsRead; testId: string }> = ({ read, testId }) =>
  read.error != null ? (
    <ErrorBanner
      title="Couldn’t read the workspace’s jobs"
      testId={testId}
      onRetry={read.retry}
    >
      {read.error}
    </ErrorBanner>
  ) : (
    <p role="status" className="text-muted-foreground">Reading the workspace’s jobs…</p>
  );

import React from 'react';
import { Link } from 'react-router-dom';
import { TriangleAlert } from 'lucide-react';
import type { SignInFailure } from '@/lib/signInFailure';

/**
 * A sign-in that could not start, in words (UI audit J1-P2: a front-door failure gives an action
 * and keeps the infrastructure behind "details"). One notice for the sign-in page and for the two
 * session-ended surfaces, so the same failure reads the same wherever it happens.
 *
 * The insecure-context cause carries its own fix in the title and body; any other cause links to
 * the services check — unless `servicesLink` is false, for a surface the user must not navigate
 * away from (the session-ended dialog and banner sit over unsaved work).
 */
export const SignInFailureNotice: React.FC<{
  failure: SignInFailure;
  servicesLink?: boolean;
  testId?: string;
  className?: string;
}> = ({ failure, servicesLink = true, testId = 'login-failure', className = '' }) => (
  <div
    role="alert"
    data-testid={testId}
    className={`rounded-md border border-error/40 bg-error/5 p-3.5 text-[12px] text-muted-foreground leading-relaxed space-y-1.5 ${className}`}
  >
    <div className="flex items-center gap-2 text-foreground font-semibold">
      <TriangleAlert size={14} aria-hidden="true" className="text-error shrink-0" />
      {failure.title}
    </div>
    <p>{failure.body}</p>
    {!failure.insecureContext && servicesLink && (
      <p>
        <Link
          to="/offline"
          data-testid="login-failure-services"
          className="text-primary underline underline-offset-2 hover:no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          Check which services are reachable
        </Link>
      </p>
    )}
    {failure.detail && (
      <details className="text-[11px]">
        <summary className="cursor-pointer select-none">Details for operators</summary>
        <p className="mt-1 font-mono break-all select-text">{failure.detail}</p>
      </details>
    )}
  </div>
);

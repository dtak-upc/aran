import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '@/services/api';
import { logout } from '@/services/keycloak';
import { useAuthStore } from '@/stores/authStore';
import { errorMessage } from '@/lib/errors';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { CopyLine } from '@/components/ui/CopyLine';
import { docsUrl } from '@/lib/docsLinks';
import { FrontDoorFrame } from './FrontDoor';

import { formatAsOf } from '@/lib/format';
/** How the last "Check again" ended — said in words, never left to a spinner that stops. */
type Checked =
  | { kind: 'still-none'; at: Date }
  | { kind: 'failed'; at: Date; message: string };

const clock = (d: Date) => formatAsOf(d, { seconds: true });

/**
 * Signed in, but a member of no organization (UI audit J1-F8 = J7-F13's other half): every call
 * the workspace makes would be a 403, so none is made and the workspace is not drawn. This is
 * a page, not an error — the person has done nothing wrong and needs three things: who Aran
 * thinks they are, what to hand the owner who can fix it, and a way to find out it is fixed.
 *
 * "Check again" re-reads `/api/me` and never needs a sign-out: a user's organization is the
 * `membership` row (`IdentityService.soleMembership`), not a claim in the token, so a membership
 * written any way at all takes effect on the next read. It reports what it found, including
 * "still none" and a failed read, instead of reloading the page into the same screen.
 *
 * **What an owner can do for this account is narrower than "Add member".** The account has
 * signed in (that is how it got here) and was never added, and `TenantMemberService.createMember`
 * refuses exactly that account — "not removed from this organization, so it cannot be added from
 * here" (pinned by `TenantMemberServiceTest.signedInButNeverAddedIsAConflict`): another
 * organization's owner could otherwise re-enable an account it has no claim on. The one route
 * that adds it is `POST /api/tenants/{id}/members` with the account's subject, which no screen
 * calls. So the page hands over what that route needs — the account ID, as a copyable request
 * body — and says plainly that Administration › Members will not do it. An owner adding a
 * signed-in, never-added account from the UI is a product ruling (register), not a copy fix.
 *
 * The identity is shown as plain selectable text and the identifiers as copyable lines: a
 * misspelt one is the wrong account.
 */
export const NoOrganization: React.FC<{ email: string; displayName: string; subject: string }> = ({
  email, displayName, subject,
}) => {
  const loadMe = useAuthStore((s) => s.loadMe);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const mounted = useRef(true);
  useDocumentTitle('No organization · Aran');

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const checkAgain = async () => {
    // Not `disabled`: a button that disables itself drops keyboard focus to the page.
    if (checking) return;
    setChecking(true);
    try {
      const me = await api.me();
      if ((me.tenants ?? []).length > 0) {
        // Added since: hand over to the session store, whose gate now opens the workspace.
        await loadMe();
        return;
      }
      if (mounted.current) setChecked({ kind: 'still-none', at: new Date() });
    } catch (error: unknown) {
      if (mounted.current) setChecked({ kind: 'failed', at: new Date(), message: errorMessage(error, 'Aran could not be reached.') });
    } finally {
      if (mounted.current) setChecking(false);
    }
  };

  return (
    <FrontDoorFrame testId="no-organization">
      <div className="space-y-6">
        <div className="space-y-2">
          <div className="flex items-center gap-3" aria-hidden="true">
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground font-bold">Signed in</span>
            <span className="flex-1 h-px bg-border" />
          </div>
          <h1 className="text-[28px] font-semibold tracking-tight leading-[1.1]">No organization yet</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            You are signed in as <span className="font-semibold text-foreground select-text">{displayName}</span>{' '}
            (<span className="font-mono select-text" data-testid="no-organization-email">{email}</span>), but this
            account does not belong to an organization in Aran yet, so there is no workspace to open.
          </p>
        </div>

        <section aria-labelledby="no-org-steps" className="rounded-md border border-border bg-card p-4 space-y-3">
          <h2 id="no-org-steps" className="text-[13px] font-semibold">To get in</h2>
          <ol className="list-decimal pl-5 space-y-3 text-[13px] text-muted-foreground leading-relaxed marker:text-muted-foreground">
            <li>
              Give an owner of your organization your account ID, and your email address so they know
              whose it is:
              <div className="mt-1.5 space-y-1.5">
                <CopyLine text={subject} label="your account ID" testId="no-organization-subject" />
                <CopyLine text={email} label="your email address" testId="no-organization-copy" />
              </div>
            </li>
            <li>
              The owner adds the account by that ID. <span className="text-foreground">Administration › Members</span>{' '}
              cannot do it for an account that has already signed in — it will say the account already
              exists. The owner sends{' '}
              <code className="font-mono text-[11px] text-foreground" data-testid="no-organization-route">
                POST /api/tenants/&#123;organization id&#125;/members
              </code>{' '}
              from a signed-in session (not an API token) with this body:
              <div className="mt-1.5">
                <CopyLine
                  text={JSON.stringify({ subject, role: 'MEMBER' })}
                  label="the request body"
                  testId="no-organization-request"
                />
              </div>
              <span className="block mt-1.5" data-testid="no-organization-owner-help">
                The organization ID is on the owner&apos;s{' '}
                <span className="text-foreground">Account › Organization</span> page. A token for a
                signed-in session is what{' '}
                <a
                  href={`${docsUrl('run/standalone')}#the-auth-same-origin-proxy`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary underline underline-offset-2 hover:no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                >
                  the install guide&apos;s aran-cli recipe<span className="sr-only"> (opens in a new tab)</span>
                </a>{' '}
                prints.
              </span>
              <span className="block mt-1.5">
                If you left this organization yourself, Administration › Members can add you back by email.
              </span>
            </li>
            <li>
              Then check again here — you do not need to sign out.
            </li>
          </ol>
        </section>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="no-organization-check"
            onClick={() => void checkAgain()}
            aria-busy={checking}
            className="inline-flex items-center gap-2 h-9 px-4 rounded-md bg-primary text-primary-foreground text-[12px] font-semibold hover:bg-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <RefreshCw size={12} aria-hidden="true" className={checking ? 'animate-spin' : ''} />
            {checking ? 'Checking…' : 'Check again'}
          </button>
          <button
            type="button"
            data-testid="no-organization-signout"
            onClick={() => logout()}
            className="h-9 px-4 rounded-md border border-border text-[12px] font-semibold hover:border-primary hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            Sign out
          </button>
        </div>

        {/* Always mounted, so a change is announced; the words are the whole answer. */}
        <p
          role="status"
          data-testid="no-organization-status"
          className={checked?.kind === 'failed' ? 'text-[12px] text-foreground' : 'text-[12px] text-muted-foreground'}
        >
          {checked?.kind === 'still-none' && `Checked at ${clock(checked.at)} — still not a member of any organization.`}
          {checked?.kind === 'failed' && `Could not check at ${clock(checked.at)}: ${checked.message}`}
        </p>

        <details className="text-[12px] text-muted-foreground">
          <summary className="cursor-pointer select-none text-foreground font-medium rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
            Running Aran yourself?
          </summary>
          <p className="pt-2 leading-relaxed">
            The owner account the first start created belongs to an organization; the identity
            provider&apos;s own administrator does not. If you signed in as the administrator, sign out and
            sign in as the owner.
          </p>
        </details>
      </div>
    </FrontDoorFrame>
  );
};

import React from 'react';
import { KeyRound } from 'lucide-react';
import { CopyLine } from '@/components/ui/CopyLine';
import { docsUrl } from '@/lib/docsLinks';

/**
 * Where a standalone install says who the owner is (`AdminBootstrap.announce`). Two lines can: the
 * banner "first-run administrator" with a generated password, and — when the operator set
 * `ARAN_ADMIN_PASSWORD`, which prints no banner — "Bootstrapped tenant '…' with owner '…'". A grep
 * for the banner alone returned nothing on such an install and the reader never learned the
 * username (C6 review), so the one command matches both.
 */
export const FIRST_RUN_LOG_COMMAND =
  "docker compose -f compose.standalone.yml logs aran-app | grep -A3 -E 'first-run administrator|Bootstrapped tenant'";

export const FIRST_RUN_RESET_COMMAND = './aran admin reset-password <username>';

/**
 * Shown on the sign-in page only while the server says no account holding a membership has signed
 * in yet (`firstRunPending`, UI audit J1-F20 = J7-F13): a stranger who has just installed Aran reaches
 * "Use your workspace account" with no account to use. The first boot made one owner and printed
 * its password once to a log nobody told them to read.
 *
 * It names no account. The flag it hangs off is a bare boolean on an anonymous endpoint, and the
 * owner's username is configurable (`aran.bootstrap.admin-username`) and printed beside the
 * password in that same log banner, so the card sends the reader there instead of guessing it.
 * It goes away by itself at the first sign-in of a member of an organization: after that it would
 * be a lie. A stranger's sign-in that lands on "No organization yet" does not count (C6 round 2).
 */
export const FirstRunCard: React.FC = () => (
  <section
    data-testid="login-first-run"
    aria-labelledby="first-run-title"
    className="rounded-md border border-primary/40 bg-primary/5 p-4 space-y-3 text-[12px] text-muted-foreground leading-relaxed"
  >
    <div className="flex items-center gap-2">
      <KeyRound size={14} aria-hidden="true" className="text-primary shrink-0" />
      <h2 id="first-run-title" className="text-[13px] font-semibold text-foreground">
        First time on this server?
      </h2>
    </div>
    <p>
      No member of an organization has signed in yet. The first start created one owner account and
      printed its username to the server log, with a one-time password unless your operator chose
      one. Read it there:
    </p>
    <CopyLine text={FIRST_RUN_LOG_COMMAND} label="the log command" testId="login-first-run-command" />
    <p>
      Then sign in with them using &ldquo;continue with single sign-on&rdquo; above; Aran asks you to
      choose a new password straight away. If
      your operator set <span className="font-mono text-foreground">ARAN_ADMIN_PASSWORD</span>, that
      is the password and the log holds only the username, on the &ldquo;Bootstrapped tenant … with
      owner&rdquo; line.
    </p>
    <p>
      Lost it? On the server, run{' '}
      <span className="font-mono text-foreground select-all">{FIRST_RUN_RESET_COMMAND}</span>.
    </p>
    <p>
      This card goes away by itself once a member has signed in.{' '}
      <a
        href={`${docsUrl('run/standalone')}#the-first-run-administrator-password`}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline underline-offset-2 hover:no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
      >
        More in the install guide<span className="sr-only"> (opens in a new tab)</span>
      </a>
    </p>
  </section>
);

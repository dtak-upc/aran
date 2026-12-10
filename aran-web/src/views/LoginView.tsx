import React, { useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { isAuthenticated, pendingReturnTo } from '@/services/keycloak';
import { pathOf, signInReturnPath } from '@/components/sessionGate';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useFirstRunPending } from '@/hooks/useFirstRunPending';
import { BrandMark, ThemeToggle } from '@/components/frontdoor/FrontDoor';
import { FirstRunCard, FIRST_RUN_RESET_COMMAND } from '@/components/frontdoor/FirstRunCard';
import { DemoNotice } from '@/components/frontdoor/DemoNotice';
import { DOCS_BASE_URL } from '@/lib/docsLinks';
import { useSignIn } from '@/hooks/useSignIn';
import { IDENTITY_REALM } from '@/services/identityConfig';
import { SignInFailureNotice } from '@/components/frontdoor/SignInFailureNotice';
import { Database, FolderGit2, GitMerge, Terminal, ArrowRight } from 'lucide-react';

/**
 * The sign-in page — the "SoftLogin" composition (UI audit C6): in the left pane
 * the brand and theme switch, the heading, the one way in, the first-run card while the install is
 * still waiting for its first member to sign in (below the button, so the button never moves), the
 * help for the people who cannot get in, and the build line; in the right pane what Aran is.
 *
 * It claims only what this build does (J1-F13) and never reports an unprobed fact (J1-P2): the
 * first-run card is shown on the server's say-so alone, and a server that could not answer shows
 * no card rather than a guess either way.
 */
export const LoginView: React.FC = () => {
  const navigate = useNavigate();
  // Where RequireAuth was sent from — a shared `/oql?q=…` link, say. Carried through Keycloak so
  // the user lands there after signing in, not on the dashboard (UI audit J1-F17).
  const location = useLocation();
  // A page kept across "sign out and sign in again" (J8-F1) wins over the default landing that a
  // sign-out's redirect leads here from — but not over a deep link opened since (signInReturnPath).
  const from = signInReturnPath(
    pendingReturnTo(),
    pathOf((location.state as { from?: { pathname: string; search?: string; hash?: string } } | null)?.from),
  );
  // `busy` goes on the button as aria-disabled, not disabled: a button that disables itself while
  // the redirect starts drops a keyboard user's focus (see useSignIn).
  const { busy, failure, signIn: handleLogin } = useSignIn(from);
  const firstRun = useFirstRunPending();
  const demo = import.meta.env.VITE_DEMO === 'true';
  // A sign-out lands here in-app; the tab must not still name the page that was left (C4 review).
  useDocumentTitle('Sign in · Aran');

  useEffect(() => {
    if (isAuthenticated()) {
      navigate(from ?? '/dashboard', { replace: true });
    }
  }, [navigate, from]);

  return (
    <div className="grid grid-cols-1 md:grid-cols-[420px_1fr] min-h-screen bg-background text-foreground font-sans selection:bg-primary selection:text-primary-foreground">

      {/* ── Left: auth form ──────────────────────────────────────────── */}
      <main data-testid="login-pane" className="flex flex-col px-10 py-12 gap-10 justify-between border-r border-border">
        <header className="flex items-center justify-between">
          <BrandMark />
          <ThemeToggle />
        </header>

        <div className="space-y-6">
          <div className="space-y-1">
            <div className="flex items-center gap-3 mb-4" aria-hidden="true">
              <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground font-bold">
                Sign in
              </span>
              <span className="flex-1 h-px bg-border" />
            </div>
            <h1 className="text-[32px] font-semibold tracking-tight leading-[1.1] text-foreground">
              Sign in to Aran.
            </h1>
            <p className="text-sm text-muted-foreground leading-relaxed pt-1">
              Use your workspace account. Your organization is resolved
              automatically when you sign in.
            </p>
          </div>

          {/* Primary SSO button */}
          <button
            type="button"
            data-testid="login-submit"
            onClick={handleLogin}
            aria-disabled={busy}
            className="w-full flex items-center justify-between gap-3 rounded-md bg-primary py-3.5 px-5 font-mono text-xs uppercase tracking-wider text-primary-foreground font-semibold hover:bg-primary/90 transition-colors duration-150 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed select-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <span className="inline-flex items-center gap-2">
              <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-primary-foreground" />
              {busy ? 'redirecting to sign-in…' : 'continue with single sign-on'}
            </span>
            <ArrowRight size={14} aria-hidden="true" className="opacity-60" />
          </button>

          {failure && <SignInFailureNotice failure={failure} />}

          {/* J1-F20 = J7-F13: a stranger who has just installed Aran has no account to use. Shown
              while the server says no member has signed in; never on a dev or demo build. It sits
              BELOW the button on purpose: the answer arrives after first paint (a cold JVM takes
              seconds), and a card inserted above the one action pushed it down under a pointer
              already on its way (C6 round 2). Reserving the slot instead would leave a gap on
              every ordinary sign-in. The button's place is the same in every state. */}
          {firstRun === 'pending' && <FirstRunCard />}

          {/* Dev credentials hint — dev builds only; a production login page advertising
              seeded credentials is a trust cost with no upside (redesign brief, entry MED). Only
              the default realm seeds that account: on another one the hint sent people to fail. */}
          {import.meta.env.DEV && !demo && IDENTITY_REALM === 'aran' && (
            <div className="rounded-md border border-border/80 bg-muted/25 p-3.5 font-mono text-[11px] space-y-2">
              <div className="font-bold text-primary text-[10px] tracking-wider uppercase select-none">
                developer instance
              </div>
              <div className="flex justify-between border-b border-border/40 pb-1.5">
                <span className="text-muted-foreground">identity</span>
                <span className="text-foreground/90 font-medium">alice</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">secret</span>
                <span className="text-foreground/90 font-medium">aran</span>
              </div>
            </div>
          )}

          {/* Guided-tour demo — only in a build that opted into demo mode (VITE_DEMO), the same
              flag isDemoUser() reads. Without it the `demo` account signs in to its own empty
              tenant, so advertising it here would promise a populated scenario the build cannot
              produce. What it is and what it cannot do is said before the click (J1-P7). */}
          {demo && <DemoNotice />}

          {/* The people the one button does not help. Not on a demo build, whose account is
              published on this very page. Every line is a fact about this product, none a
              promise about this deployment: which of them applies is for the reader to say. */}
          {!demo && (
            <details data-testid="login-help" className="group rounded-md border border-border/80 bg-muted/15 px-3.5 py-2.5 text-[12px] text-muted-foreground">
              <summary className="cursor-pointer select-none text-foreground font-medium rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                Can&apos;t sign in?
              </summary>
              <dl className="pt-2.5 space-y-2.5 leading-relaxed">
                <div>
                  <dt className="text-foreground font-medium">Forgot your password</dt>
                  <dd>
                    Ask an owner of your organization to issue a new one from Administration › Members.
                    If you run this server and are locked out, run{' '}
                    <span className="font-mono text-[11px] text-foreground select-all">{FIRST_RUN_RESET_COMMAND}</span> on it.
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground font-medium">You signed in but see &ldquo;No organization yet&rdquo;</dt>
                  <dd>
                    Your account exists but no owner has added it to an organization. That page shows your
                    account ID: give it to an owner of your organization. Administration › Members cannot
                    add an account that has already signed in; an owner adds it by that ID through the API
                    (see Troubleshooting in the documentation).
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground font-medium">This page loads, but signing in does nothing or loops</dt>
                  <dd>
                    <Link
                      to="/offline"
                      className="text-primary underline underline-offset-2 hover:no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      Check which services are reachable
                    </Link>
                    .
                  </dd>
                </div>
              </dl>
            </details>
          )}
        </div>

        <footer className="flex items-center justify-between font-mono text-[10px] text-muted-foreground tracking-wide">
          <span>aran · v0.1</span>
          <a
            href={DOCS_BASE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 hover:no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            Documentation<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </footer>
      </main>

      {/* ── Right: platform overview ──────────────────────────────────── */}
      <aside aria-label="About Aran" className="hidden md:flex flex-col bg-card/40 p-10 gap-8 overflow-y-auto">

        {/* Platform heading */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground font-bold">
              Why Aran
            </span>
            <span className="flex-1 h-px bg-border" />
          </div>
          <h2 className="text-xl font-semibold tracking-tight text-foreground">
            One schema over all your sources
          </h2>
          <p className="text-sm text-muted-foreground leading-relaxed max-w-xl">
            Aran integrates the schemas of your relational databases, Iceberg tables and
            files. It suggests alignments from the data, you review them and promote a
            unified model, and then query everything as one graph — in the workbench, over
            JDBC, or through agents.
          </p>
        </div>

        {/* Integration pipeline */}
        <div className="space-y-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Integration pipeline
          </span>
          <div className="flex items-stretch gap-0 rounded-md border border-border overflow-hidden">
            {[
              { step: '01', label: 'Connect',   sub: 'databases & files' },
              { step: '02', label: 'Align',     sub: 'suggested matches' },
              { step: '03', label: 'Integrate', sub: 'one unified schema' },
              { step: '04', label: 'Query',     sub: 'everything as one graph' },
              { step: '05', label: 'Serve',     sub: 'products · JDBC · agents' },
            ].map((item, i, arr) => (
              <React.Fragment key={item.step}>
                <div className="flex-1 flex flex-col items-center justify-center py-3.5 px-2 text-center bg-muted/10">
                  <span className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
                    {item.step}
                  </span>
                  <span className="font-mono text-xs font-semibold mt-0.5 text-foreground">
                    {item.label}
                  </span>
                  <span className="font-mono text-[9px] text-muted-foreground mt-0.5">
                    {item.sub}
                  </span>
                </div>
                {i < arr.length - 1 && (
                  <div aria-hidden="true" className="flex items-center px-0 bg-muted/5 border-x border-border/30">
                    <ArrowRight size={10} className="text-muted-foreground opacity-40" />
                  </div>
                )}
              </React.Fragment>
            ))}
          </div>
        </div>

        {/* Feature cards */}
        <div className="space-y-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Key capabilities
          </span>
          <div className="grid grid-cols-2 gap-3">
            {[
              {
                icon: <GitMerge size={15} aria-hidden="true" className="text-primary" />,
                title: 'Automated alignment',
                desc: 'Aran suggests how your sources’ schemas line up, with evidence from the data itself. You accept or dismiss — nothing merges without you.',
              },
              {
                icon: <FolderGit2 size={15} aria-hidden="true" className="text-primary" />,
                title: 'Any source',
                desc: 'Relational databases, Iceberg catalogs and uploaded files — read live or snapshotted into the lake, per dataset — plus SaaS APIs through Singer taps when your operator enables them.',
              },
              {
                icon: <Terminal size={15} aria-hidden="true" className="text-success" />,
                title: 'Query workbench',
                desc: 'Ask one question across every source. Queries plan over the unified schema and show exactly what they read.',
              },
              {
                icon: <Database size={15} aria-hidden="true" className="text-warning" />,
                title: 'Data quality built in',
                desc: 'Column profiles feed join suggestions and the planner, and the constraints you enforce filter every graph-tier query from the next one on, with the rejected rows set aside for review.',
              },
            ].map((f) => (
              <div
                key={f.title}
                className="flex flex-col gap-2 rounded-md border border-border bg-card p-4"
              >
                <div className="flex items-center gap-2">
                  {f.icon}
                  <h3 className="font-mono text-xs font-semibold text-foreground">{f.title}</h3>
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>

        {/* The hardcoded all-green "Platform status" panel is gone: a status surface that
            can show healthy while the platform is down costs more trust than it buys
            (redesign brief, entry MED). Real probes live in the app's top bar. */}

      </aside>
    </div>
  );
};

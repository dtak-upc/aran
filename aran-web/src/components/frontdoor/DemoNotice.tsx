import React from 'react';
import { FlaskConical } from 'lucide-react';

/**
 * What the guided tour is, said on the sign-in page before the click (UI audit J1-P7, owner ruling
 * UI-OD6: demo mode is labelled a simulation; a real read-only demo tenant is out of scope).
 *
 * Three questions an evaluator should not have to find out by being fooled: what is faked, what
 * cannot be changed, and what the tour is no evidence of. The same words are the tooltip on the
 * in-app badge (`SimulationBadge`); the warning colour is on the icon and the border only — text
 * on a tint of the warning token is under WCAG AA in the light skin (`ui/contrast.test.tsx`).
 */
export const DemoNotice: React.FC = () => (
  <section
    data-testid="login-demo"
    aria-labelledby="demo-notice-title"
    className="rounded-md border border-warning/50 bg-warning/5 p-3.5 text-[12px] text-muted-foreground leading-relaxed space-y-2.5"
  >
    <div className="flex items-center gap-2">
      <FlaskConical size={14} aria-hidden="true" className="text-warning shrink-0" />
      <h2 id="demo-notice-title" className="text-[13px] font-semibold text-foreground">
        Guided tour — a simulation, no setup required
      </h2>
    </div>
    <p>
      Sign in as <span className="font-mono text-foreground font-medium">demo</span> /{' '}
      <span className="font-mono text-foreground font-medium">demo</span> to walk a populated scenario
      — three sources integrated into a global schema — with a tour on every page.
    </p>
    <dl className="space-y-2">
      <div>
        <dt className="text-foreground font-medium">What is simulated</dt>
        <dd>
          Everything. It runs in your browser: no engine runs and no source is read. Query results are
          canned demo rows chosen by the words in your query, not computed, and a query that names a class the scenario
          does not have is refused. A badge says so on every screen.
        </dd>
      </div>
      <div>
        <dt className="text-foreground font-medium">What is read-only</dt>
        <dd>
          The account cannot change anything: creating, editing and heavy operations (bootstrap,
          compile, materialize) show a message instead of running.
        </dd>
      </div>
      <div>
        <dt className="text-foreground font-medium">What it is not</dt>
        <dd>
          Evidence about speed, scale or whether a result is right — only about how the screens work.
          For the real thing, sign in to your own Aran.
        </dd>
      </div>
    </dl>
  </section>
);

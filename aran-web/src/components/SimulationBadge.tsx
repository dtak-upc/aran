import React from 'react';
import { FlaskConical } from 'lucide-react';
import { isDemoUser } from '@/services/demo/demoInterceptor';

/**
 * "Simulated results — demo data", shown in demo mode wherever results appear (J1-F5, UI-OD6:
 * demo mode is labelled a simulation; a real read-only demo tenant is out of scope). The demo's query answers are canned rows chosen by keywords in the query text
 * (`demoInterceptor.demoQueryResult`), so without this a typo returns plausible rows that read as
 * an engine's answer. Reads the one demo gate api.ts uses; renders nothing for anyone else.
 *
 * The words are the foreground colour and the amber is on the tint, border and icon: the warning
 * token on its own tint is under WCAG AA at 11 px in the light skin (`ui/contrast.test.tsx`).
 *
 * Two wordings, because the badge must never contradict the page under it. `results` is the
 * workbench's: the rows are simulated. `admin` is Administration's chrome: that screen is not part
 * of the simulation and shows nothing invented, so "Simulated results" there said the opposite of
 * the page's own heading (C6 review) — it says the demo is on and that this part is not simulated.
 */
const WORDING = {
  results: {
    label: 'Simulated results — demo data',
    short: 'Simulated',
    title: 'Demo mode: no engine runs. Results are canned demo rows chosen by the words in your query, not computed.',
  },
  admin: {
    label: 'Demo mode — not simulated here',
    short: 'Demo',
    title: 'Demo mode: Administration is not part of the simulation, so no organization data is shown on this screen.',
  },
} as const;

export const SimulationBadge: React.FC<{ className?: string; variant?: keyof typeof WORDING }> = ({
  className = '', variant = 'results',
}) => {
  if (!isDemoUser()) return null;
  const { label, short, title } = WORDING[variant];
  return (
    <span
      role="note"
      data-testid="demo-simulation-badge"
      title={title}
      className={`inline-flex items-center gap-1 rounded-full border border-warning/50 bg-warning/10 px-2 py-0.5 text-[11px] font-semibold text-foreground whitespace-nowrap ${className}`}
    >
      <FlaskConical size={11} aria-hidden="true" className="shrink-0 text-warning" />
      {/* Below 640 px the top bar has no room for the sentence: one word stays on screen (never
          "Simulated" over a page that says nothing is — the admin wording's is "Demo"), the whole
          label stays for a screen reader and on hover (D1). The word is a pseudo-element, so the
          element's text is the label alone — what a spec or a copy of the page reads. */}
      <span className="max-sm:sr-only">{label}</span>
      <span aria-hidden="true" data-short={short} className="hidden max-sm:inline after:content-[attr(data-short)]" />
    </span>
  );
};

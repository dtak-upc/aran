import React from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from '@/lib/theme';
import { BrandMark as Mark } from '@/components/BrandMark';

/**
 * The pieces every screen before the workspace shares — the sign-in page, the "No organization"
 * page — so they read as one front door rather than three pages each drawing its own brand
 * (UI audit §5.4 C6; owner artboard "SoftLogin").
 */

/** The mark and the name, as the workspace's rail shows them. */
export const BrandMark: React.FC = () => (
  <div className="flex items-center gap-2.5">
    <Mark className="w-8 h-8 select-none" />
    <span className="font-mono text-[13px] tracking-[0.18em] uppercase font-semibold">Aran</span>
  </div>
);

/** The one theme store's switch (J8-F20): light or dark; "follow the system" lives in the account menu. */
export const ThemeToggle: React.FC = () => {
  const isDark = useTheme((s) => s.mode === 'dark');
  const setTheme = useTheme((s) => s.setTheme);
  const label = isDark ? 'Switch to light mode' : 'Switch to dark mode';
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      className="w-8 h-8 rounded-md border border-border bg-muted/20 flex items-center justify-center text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
    >
      {isDark ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
    </button>
  );
};

/**
 * A single-column front-door page: brand and theme switch on top, the page in `<main>`, the build
 * line at the foot. The sign-in page has its own two-pane grid and uses the same parts.
 */
export const FrontDoorFrame: React.FC<{ children: React.ReactNode; testId: string }> = ({ children, testId }) => (
  <div
    data-testid={testId}
    className="flex flex-col min-h-screen bg-background text-foreground font-sans px-6 py-8 selection:bg-primary selection:text-primary-foreground"
  >
    <header className="flex items-center justify-between w-full max-w-xl mx-auto">
      <BrandMark />
      <ThemeToggle />
    </header>
    <main className="flex-1 flex flex-col justify-center w-full max-w-xl mx-auto py-10">{children}</main>
    <footer className="w-full max-w-xl mx-auto font-mono text-[10px] text-muted-foreground tracking-wide">aran · v0.1</footer>
  </div>
);

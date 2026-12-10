import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { IconRail } from '../components/IconRail';
import { TerminalTopBar } from '../components/TerminalTopBar';
import { TutorialManager } from '../components/TutorialManager';
import { LicenseBanner } from '../components/LicenseBanner';
import { LAYER } from '../components/ui/layers';
import { documentTitle, pageHeading, routeMeta } from '../lib/routes';
import { useNavigationStore } from '../stores/navigationStore';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

interface AppLayoutProps {
  children: React.ReactNode;
}

/**
 * Where focus goes when the page changes (UI audit J8-F10: focus stayed on the rail link, 22 Tabs
 * from the first row action, and a screen reader heard nothing). On an in-app navigation — a new
 * pathname, not a filter or tab written to the query string — focus moves to the page's heading,
 * the pattern the Gatsby/Reach Router studies settled on, unless the page already put focus
 * somewhere inside itself (a view that focuses its own field knows better). Never when the shell
 * first mounts: a page load or a reload leaves focus where the browser puts it. The shell stays
 * mounted across workspace routes (the router reuses it), so the ref spans navigations.
 */
function useRouteFocus(mainRef: React.RefObject<HTMLElement | null>, pathname: string) {
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const previous = seen.current;
    seen.current = pathname;
    if (previous === null || previous === pathname) return;
    const main = mainRef.current;
    if (!main) return;
    if (main.contains(document.activeElement) && document.activeElement !== main) return;
    // A page whose code arrives after a dialog opened over the old one (the ⌘K palette) leaves
    // focus in the dialog; moved out, its Escape and typing would no longer reach it.
    if (document.activeElement?.closest('[aria-modal="true"]')) return;
    const heading = main.querySelector<HTMLElement>('h1');
    const target = heading ?? main;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus();
  }, [pathname, mainRef]);
}

/**
 * A thin bar under the top bar while a page's code is downloading (J8-F16). Shown only after
 * 150 ms, so a cached chunk never flashes it.
 */
const PageLoadingBar: React.FC = () => {
  const pending = useNavigationStore((s) => s.pendingLoads > 0);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!pending) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShown(false);
      return;
    }
    const t = setTimeout(() => setShown(true), 150);
    return () => clearTimeout(t);
  }, [pending]);
  if (!shown) return null;
  return (
    <div
      role="progressbar"
      aria-label="Loading the page"
      data-testid="page-loading"
      className={`fixed top-0 left-0 right-0 h-0.5 ${LAYER.progress} overflow-hidden bg-primary/20`}
    >
      <div className="h-full w-1/3 bg-primary animate-[page-loading_1.1s_ease-in-out_infinite]" />
    </div>
  );
};

export const AppLayout: React.FC<AppLayoutProps> = ({ children }) => {
  const { pathname } = useLocation();
  const objectName = useNavigationStore((s) => s.objectName);
  const mainRef = useRef<HTMLElement>(null);
  const meta = routeMeta(pathname);

  // Every route had the tab title "Aran" (J8-F10).
  useDocumentTitle(documentTitle(pathname, objectName));

  useRouteFocus(mainRef, pathname);

  return (
    <div data-testid="app-shell" className="flex w-screen min-w-[var(--app-min-width)] h-screen bg-background text-foreground font-sans overflow-hidden">
      {/* The first Tab stop: past the rail's ten links to the page itself (J8-F10). */}
      <a
        href="#main"
        data-testid="skip-to-main"
        onClick={(e) => {
          e.preventDefault();
          const main = mainRef.current;
          (main?.querySelector<HTMLElement>('h1') ?? main)?.focus();
        }}
        className={`sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 ${LAYER.skipLink} focus:rounded-md focus:bg-primary focus:text-primary-foreground focus:px-3 focus:py-2 focus:text-[13px] focus:font-semibold focus:shadow-lg`}
      >
        Skip to main content
      </a>
      <PageLoadingBar />
      <TutorialManager />
      <IconRail />
      <div className="flex-grow flex flex-col min-w-0 relative overflow-hidden">
        <TerminalTopBar />
        <LicenseBanner />
        <main id="main" ref={mainRef} tabIndex={-1} className="flex-grow overflow-auto flex flex-col min-h-0 outline-none">
          {/* One h1 per page (9 of 10 had none): visually hidden here, the page's own where it
              shows one (`ownHeading`, the workbench). */}
          {meta && !meta.ownHeading && (
            <h1 className="sr-only" tabIndex={-1} data-testid="page-heading">{pageHeading(pathname, objectName)}</h1>
          )}
          {children}
        </main>
      </div>
    </div>
  );
};

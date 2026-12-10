import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { PlayCircle, X } from 'lucide-react';
import { useAuthStore } from '../stores/authStore';
import { useTutorialStore } from '../stores/useTutorialStore';
import { EditProfileDialog } from './EditProfileDialog';
import { ApiTokensDialog } from './ApiTokensDialog';
import { AccountPanel } from './AccountPanel';
import { tourForPath } from './tours/tourRegistry';
import { clearPasswordChangeOutcome, passwordChangeOutcome } from '../services/keycloak';
import { PasswordChangeNotice } from './PasswordChangeNotice';
import { Popover } from './ui/Popover';
import { Dialog } from './ui/Dialog';
import { useFixedTip } from './ui/FixedTip';
import { useShellMode } from '../lib/layout';
import { useNavigationStore } from '../stores/navigationStore';
import { LAYER } from './ui/layers';
import { prefetchRoute } from '../routeChunks';
import { BrandMark } from './BrandMark';
import { NAV_ICONS } from './navIcons';
import { WORKSPACE_NAV, type WorkspaceDestination } from '../lib/navigation';

// Grouped by the connect → integrate → consume pipeline the product's own tours teach, instead of
// a flat jargon list (redesign brief, chrome MED). Organizations is in the account menu: with one
// tenant per user by design there is nothing to switch, so it is an account fact, not a workspace
// destination.
const NAV_GROUPS = WORKSPACE_NAV.reduce<Array<{ label: WorkspaceDestination['group']; items: WorkspaceDestination[] }>>(
  (groups, page) => {
    const last = groups[groups.length - 1];
    if (last && last.label === page.group) last.items.push(page);
    else groups.push({ label: page.group, items: [page] });
    return groups;
  },
  [],
);

/**
 * Sidebar navigation. Replaces cryptic glyphs with Lucide React icons
 * and explicit textual labels for better UX.
 *
 * It fits the window (D1, `lib/layout.ts`): the labelled 224 px rail from 1280 px; a 56 px icon
 * rail from 768 px, where every link keeps its accessible name (`sr-only`) and a tooltip; and
 * below 768 px no rail at all — the top bar's menu button opens the same navigation as a modal
 * sheet. One component renders all three, so a link, a testid or the account panel cannot differ
 * between them.
 */
export const IconRail: React.FC = () => {
  // Selected field by field: the rail renders on every authenticated page, so a
  // whole-store subscription re-renders it on every unrelated store action.
  const me = useAuthStore((s) => s.me);
  const triggerTour = useTutorialStore((s) => s.triggerTour);
  const location = useLocation();
  const mode = useShellMode();
  const compact = mode === 'icons';
  const drawerOpen = useNavigationStore((s) => s.navDrawerOpen);
  const setDrawerOpen = useNavigationStore((s) => s.setNavDrawerOpen);
  // A window dragged wider, or a tablet turned, must not leave a modal sheet open over a rail.
  useEffect(() => {
    if (mode !== 'drawer' && drawerOpen) setDrawerOpen(false);
  }, [mode, drawerOpen, setDrawerOpen]);
  // A sheet left open over the page a route change opened is wrong however the route changed: the
  // browser's Back (the Android back gesture), the command palette's Ctrl+K, a link in the page
  // behind it. Each control of the drawer that navigates closes it itself, in the same commit as
  // the navigation (so the new page's heading keeps focus); this is for every other way, and for
  // a link to the page the person is already on, which changes no path and is the controls' own.
  const lastPath = useRef(location.pathname);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (lastPath.current === location.pathname) return;
    lastPath.current = location.pathname;
    // The sheet closes with this route change, so it lets go of focus first: the shell's route
    // focus (AppLayout's, a parent's effect, so it runs after this one) then gives it to the new
    // page's heading. That focus leaves a dialog that stays open alone, and the sheet does not stay.
    const sheet = content.current?.closest('[aria-modal="true"]');
    const active = document.activeElement;
    if (sheet && active instanceof HTMLElement && sheet.contains(active)) active.blur();
    setDrawerOpen(false);
  }, [location.pathname, setDrawerOpen]);
  const closeDrawer = () => setDrawerOpen(false);
  // The icon rail's names, shown on hover and on keyboard focus (a `title` shows on neither focus
  // nor touch). Only the icon rail: the labelled rail and the drawer print the words.
  const tip = useFixedTip();
  const [showMenu, setShowMenu] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showTokensDialog, setShowTokensDialog] = useState(false);
  // How a "Change password" round trip ended, read once on mount (it is set during Keycloak's init,
  // before anything renders) and cleared when dismissed.
  const [passwordOutcome, setPasswordOutcome] = useState(passwordChangeOutcome);
  const dismissPasswordOutcome = () => {
    clearPasswordChangeOutcome();
    setPasswordOutcome(null);
  };

  const initials = me?.displayName
    ? me.displayName
        .split(' ')
        .filter(Boolean)
        .map((s) => s[0])
        .join('')
        .slice(0, 2)
        .toUpperCase()
    : 'JD';
  const inner = (
    <>
      <div ref={content} className={`flex items-center mb-4 gap-3 ${compact ? 'justify-center' : 'px-4'}`}>
        <Link
          to="/dashboard"
          aria-label="Aran — home"
          {...tip.bind(compact ? 'Aran — home' : null)}
          className="w-7 h-7 flex items-center justify-center select-none shrink-0"
        >
          <BrandMark className="w-7 h-7" />
        </Link>
        {!compact && <span className="font-bold text-foreground text-[16px]" style={{ fontFamily: 'var(--font-display)' }}>Aran</span>}
        {/* The sheet's own way out (APG modal dialog; Material's modal navigation drawer): the
            backdrop is not focusable and Escape needs a keyboard, so a VoiceOver or TalkBack
            user who opened the menu and does not want it had to follow a link to leave it.
            Focus goes back to the menu button, as for Escape. */}
        {mode === 'drawer' && (
          <button
            type="button"
            data-testid="nav-drawer-close"
            aria-label="Close navigation"
            title="Close navigation"
            onClick={closeDrawer}
            className="ml-auto w-9 h-9 -mr-1 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        )}
      </div>
      
      <nav aria-label="Workspace" className={`flex-1 space-y-1 overflow-y-auto ${compact ? 'px-1.5' : 'px-3'}`}>
        {NAV_GROUPS.map((group, gi) => (
          <React.Fragment key={group.label ?? `group-${gi}`}>
            {group.label && !compact && (
              <div className="text-[12.5px] font-semibold text-muted-foreground px-3 pt-4 pb-1 select-none">
                {group.label}
              </div>
            )}
            {/* The icon rail has no room for a group's name: a hairline says where one group ends. */}
            {group.label && compact && <div role="presentation" className="mx-2 my-2 h-px bg-border" />}
            {group.items.map((n) => {
              const isActive =
                location.pathname === n.to || location.pathname.startsWith(n.to + '/');
              const IconComp = NAV_ICONS[n.icon];
              // The icon rail has no visible label, so a tip says it on hover and on focus (the
              // accessible name is the `sr-only` text below, which a screen reader and a spec read).
              const linkTip = tip.bind(compact ? n.label : null);
              return (
                <Link
                  key={n.to}
                  to={n.to}
                  // Says which page is current to a screen reader, not only by colour; and fetches
                  // the page's code while the pointer or focus is still here (J8-F16).
                  aria-current={isActive ? 'page' : undefined}
                  onMouseEnter={(e) => { prefetchRoute(n.to); linkTip.onMouseEnter?.(e); }}
                  onMouseLeave={linkTip.onMouseLeave}
                  onMouseDown={linkTip.onMouseDown}
                  onFocus={(e) => { prefetchRoute(n.to); linkTip.onFocus?.(e); }}
                  onBlur={linkTip.onBlur}
                  // In the drawer a followed link closes the sheet; the page it opens takes focus.
                  onClick={mode === 'drawer' ? closeDrawer : undefined}
                  className={`w-full h-9 rounded-md flex items-center ${compact ? 'justify-center px-0' : 'px-3 gap-3'} text-[13.5px] font-medium transition-colors duration-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isActive
                      ? 'bg-primary/10 text-primary border border-primary/40'
                      : 'bg-transparent text-muted-foreground border border-transparent hover:text-foreground hover:bg-muted/40'
                  }`}
                >
                  <IconComp className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className={compact ? 'sr-only' : 'truncate'}>{n.label}</span>
                </Link>
              );
            })}
          </React.Fragment>
        ))}
      </nav>

      <div className={`pt-3 mt-2 border-t border-border ${compact ? 'px-1.5' : 'px-3'}`}>
        {tourForPath(location.pathname) && (
          <div className="pb-3">
            <button
              type="button"
              data-testid="nav-guided-tour"
              onClick={() => {
                const tour = tourForPath(location.pathname);
                if (mode === 'drawer') closeDrawer();
                if (tour) triggerTour(tour.id);
              }}
              {...tip.bind(compact ? 'Guided tour' : null)}
              className="w-full h-9 rounded-md bg-primary/10 border border-primary/40 text-primary hover:bg-primary/20 hover:border-primary/60 flex items-center justify-center gap-2 text-[13px] font-semibold transition-all cursor-pointer"
            >
              <PlayCircle className="w-3.5 h-3.5" aria-hidden="true" />
              <span className={compact ? 'sr-only' : undefined}>Guided tour</span>
            </button>
          </div>
        )}

      {/* The account panel: the shared Popover (J8-F10) — Escape closes it with focus back on the
          trigger, Tab out or a press outside closes it, and dark mode is a real switch. */}
      <Popover
        open={showMenu}
        onOpenChange={setShowMenu}
        label="Account"
        testId="nav-user-panel"
        side="top"
        wrapperClassName={`relative pb-2 ${compact ? 'px-0' : 'px-3'}`}
        className="min-w-[220px] glass rounded-lg border border-border shadow-2xl p-4 font-mono"
        trigger={(p) => (
          <button
            type="button"
            {...p}
            data-testid="nav-user-menu"
            aria-label={`Account — ${me?.displayName || 'User'}`}
            {...tip.bind(compact ? me?.displayName || 'User' : null)}
            className={`w-full h-10 rounded-md bg-muted border border-border text-foreground hover:border-primary flex items-center transition-colors cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? 'justify-center px-0' : 'gap-3 px-2'}`}
          >
            <div className="w-6 h-6 rounded-full bg-card border border-border flex items-center justify-center font-mono text-[10px] font-bold text-primary shrink-0" aria-hidden="true">
              {initials}
            </div>
            {!compact && (
              <div className="flex-1 text-left truncate text-[13px] font-medium">
                {me?.displayName || 'User'}
              </div>
            )}
          </button>
        )}
      >
        {({ close }) => (
          <AccountPanel
            initials={initials}
            close={close}
            hide={() => setShowMenu(false)}
            onLeave={() => { setShowMenu(false); if (mode === 'drawer') closeDrawer(); }}
            onEditProfile={() => setShowEditDialog(true)}
            onApiTokens={() => setShowTokensDialog(true)}
          />
        )}
      </Popover>
      </div>
    </>
  );

  return (
    <>
      {compact && tip.node}
      {mode === 'drawer' ? (
        <Dialog
          open={drawerOpen}
          onClose={closeDrawer}
          label="Navigation"
          variant="sheet"
          side="left"
          maxWidth="max-w-[17rem]"
          testId="nav-drawer"
          className="py-3.5 select-none"
        >
          {inner}
        </Dialog>
      ) : (
        <aside
          data-testid="nav-rail"
          data-rail={mode}
          className={`${compact ? 'w-14' : 'w-56'} bg-card border-r border-border flex flex-col py-3.5 shrink-0 ${LAYER.rail} relative select-none`}
        >
          {inner}
        </aside>
      )}

      <EditProfileDialog
        isOpen={showEditDialog}
        onClose={() => setShowEditDialog(false)}
      />

      <ApiTokensDialog
        isOpen={showTokensDialog}
        onClose={() => setShowTokensDialog(false)}
      />

      {passwordOutcome && (
        <PasswordChangeNotice outcome={passwordOutcome} onDismiss={dismissPasswordOutcome} />
      )}
    </>
  );
};

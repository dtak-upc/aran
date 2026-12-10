import React, { useEffect, useRef } from 'react';
import { tabStops, trapTab } from './focusTrap';
import { LAYER } from './layers';

/**
 * The one modal wrapper. The hand-rolled pattern it replaces — a backdrop div with
 * role="button", no role="dialog", no focus management, no Escape — was copy-pasted
 * across Datasets, Repositories, Projects, Versions, Products and the account dialogs
 * (redesign brief, cross-cutting "One Dialog primitive"). This owns exactly the
 * accessibility contract; the content inside stays whatever the caller renders, so
 * adopting it never changes a testid.
 *
 * Contract: role="dialog" + aria-modal, Escape closes, backdrop click closes (panel
 * clicks don't), focus moves into the panel on open and back to the opener on close,
 * and Tab cycles inside the panel instead of escaping into the page behind it.
 *
 * The backdrop is always `fixed inset-0 z-50` (`LAYER.overlay`): one stacking level for every
 * dialog, and the class pair older `div.fixed.z-50` locators were written against (UI audit C4).
 */

interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** Accessible name for the dialog — used as `aria-label` unless `labelledBy` is given. */
  label: string;
  /**
   * Id of the visible heading that names the dialog. Preferred over `label` when the dialog shows
   * its title, so the name and the heading cannot drift (WAI-ARIA APG dialog pattern).
   */
  labelledBy?: string;
  /**
   * Id of the element holding the message — for an `alertdialog`, what the decision means — so a
   * screen reader announces it on open instead of only the title and the focused button.
   */
  describedBy?: string;
  /** Tailwind width class for the panel, e.g. "max-w-md". Default max-w-md. */
  maxWidth?: string;
  /** Extra classes for the panel element (background, border, radius come standard). */
  className?: string;
  /** data-testid for the panel element, so adopters keep their e2e contract. */
  testId?: string;
  /**
   * `modal` (default) centres the panel; `sheet` anchors it to the right edge, full height below
   * the 48 px top bar — the side-panel shape (project and repository details) with the same
   * accessibility contract, instead of a hand-rolled overlay (UI audit J1-F18, J2-F25).
   */
  variant?: 'modal' | 'sheet';
  /**
   * Which edge a `sheet` is anchored to. `right` (default) is the side panel, full height below the
   * top bar. `left` is the navigation drawer below 768 px (D1): full height, over the top bar, on a
   * solid ground, because it carries the whole navigation rather than a detail of one object.
   */
  side?: 'right' | 'left';
  /** `alertdialog` for a confirmation that interrupts to ask for a decision (WAI-ARIA APG). */
  role?: 'dialog' | 'alertdialog';
  /**
   * Where a modal sits: `center` (default), or `top` — a search box that grows downwards as its
   * results arrive (the command palette), which would otherwise jump as it re-centres.
   */
  align?: 'center' | 'top';
  /** What takes focus on open, when the first control is not it (a search field below a toolbar). */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}

export const Dialog: React.FC<DialogProps> = ({
  open,
  onClose,
  label,
  maxWidth,
  className = '',
  testId,
  variant = 'modal',
  side = 'right',
  labelledBy,
  describedBy,
  role = 'dialog',
  align = 'center',
  initialFocusRef,
  children,
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement;
    // Focus the first focusable control, falling back to the panel itself.
    const panel = panelRef.current;
    if (panel) {
      (initialFocusRef?.current ?? tabStops(panel)[0] ?? panel).focus();
    }
    return () => {
      // Restore focus to whatever opened the dialog — screen-reader and keyboard
      // users otherwise land back at the top of the document. Only when focus went with the
      // panel (it is on <body> once the panel is gone): a page that has taken focus since keeps
      // it. A navigation drawer closed by the browser's Back button is the case — the new
      // page's heading has focus by then (AppLayout's route focus), and the menu button must not
      // pull it away (D1).
      const active = document.activeElement;
      const focusWentWithPanel = !active || active === document.body || !!panel?.contains(active);
      if (focusWentWithPanel && openerRef.current instanceof HTMLElement) openerRef.current.focus();
    };
    // The initial-focus ref is read once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    trapTab(e, panelRef.current);
  };

  const sheet = variant === 'sheet';
  // A sheet is 20 rem unless the caller asks for more (the jobs drawer); a modal keeps its old default.
  const width = maxWidth ?? (sheet ? 'max-w-xs' : 'max-w-md');
  return (
    <div
      className={
        sheet
          ? `fixed inset-0 ${LAYER.overlay} bg-black/35 backdrop-blur-[2px]`
          : `fixed inset-0 ${LAYER.overlay} flex ${align === 'top' ? 'items-start pt-[15vh]' : 'items-center'} justify-center bg-black/60 backdrop-blur-sm p-4 animate-in`
      }
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="presentation"
    >
      {/* The keydown here implements the dialog pattern's Escape + focus trap, which is exactly
          what role="dialog"/"alertdialog" is for; there is no more-interactive element to move it
          to. (With the role passed as a prop, jsx-a11y no longer flags it, so no disable.) */}
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        data-testid={testId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={
          sheet
            ? side === 'left'
              ? `absolute left-0 top-0 bottom-0 w-full ${width} bg-card border-r border-border shadow-2xl flex flex-col outline-none animate-in ${className}`
              : `absolute right-0 top-12 bottom-0 w-full ${width} glass border-l border-border shadow-2xl flex flex-col outline-none animate-in ${className}`
            : `w-full ${width} bg-card border border-border rounded-lg shadow-2xl overflow-hidden outline-none ${className}`
        }
      >
        {children}
      </div>
    </div>
  );
};

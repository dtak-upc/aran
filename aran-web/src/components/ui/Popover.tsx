import React, { useCallback, useEffect, useId, useRef } from 'react';
import { initialStop } from './focusTrap';

/**
 * The one anchored, non-modal panel (UI audit J8-F10, J8-F20): the account panel in the rail and the
 * system diagnostics in the top bar each hand-rolled one — a full-screen click-catcher, no Escape,
 * no focus moved in or back — so a keyboard user who opened one could not close it, and a screen
 * reader was told nothing had opened.
 *
 * Contract (WAI-ARIA APG disclosure + non-modal dialog, the shape GitHub's and Databricks' account
 * panels take): the trigger carries `aria-expanded`/`aria-controls`/`aria-haspopup="dialog"`; the
 * panel is a named `role="dialog"` (not modal — the page stays readable); opening moves focus to the
 * panel's first control (a leading radio group's checked radio, `initialStop`); Escape closes and
 * puts focus back on the trigger; a pointer press outside,
 * or Tab moving focus out of the panel, closes it without taking focus from where it went.
 *
 * An action inside that opens a dialog should call `close()` from the render prop first: it puts
 * focus back on the trigger before the panel unmounts, so the dialog records the trigger as its
 * opener and returns focus there when it closes (a dialog opened from an unmounted button returns
 * focus to nothing).
 */

export interface PopoverTriggerProps {
  id: string;
  'aria-expanded': boolean;
  'aria-controls': string | undefined;
  'aria-haspopup': 'dialog';
  onClick: () => void;
}

interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Renders the trigger; spread the props onto a `<button>`. */
  trigger: (props: PopoverTriggerProps) => React.ReactNode;
  /** The panel's accessible name. */
  label: string;
  testId?: string;
  /** Which edge of the trigger the panel lines up with. */
  align?: 'start' | 'end';
  /** Whether the panel opens below the trigger (default) or above it (the rail's account panel). */
  side?: 'bottom' | 'top';
  /** Classes for the panel (size, padding, skin). */
  className?: string;
  /** Classes for the positioned wrapper around trigger and panel. */
  wrapperClassName?: string;
  children: React.ReactNode | ((api: { close: () => void }) => React.ReactNode);
}

export const Popover: React.FC<PopoverProps> = ({
  open,
  onOpenChange,
  trigger,
  label,
  testId,
  align = 'start',
  side = 'bottom',
  className = '',
  wrapperClassName = 'relative inline-flex',
  children,
}) => {
  const panelId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // The trigger is found by id rather than held in a ref: `close` is handed to the panel's content
  // during render, and a callback that reads a ref there is what React's rules flag.
  const triggerId = useId();
  // The latest callback, read by the open effect without re-running it: a caller's inline handler
  // is a new function every render, and re-running the effect would pull focus back to the first
  // control each time something inside the panel re-renders it (the theme switch).
  const changeRef = useRef(onOpenChange);
  useEffect(() => {
    changeRef.current = onOpenChange;
  });

  /** Close and hand focus back to the trigger — Escape, and any action inside the panel. */
  const close = useCallback(() => {
    document.getElementById(triggerId)?.focus();
    onOpenChange(false);
  }, [triggerId, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (panel) (initialStop(panel) ?? panel).focus();
    function onPointer(e: PointerEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) changeRef.current(false);
    }
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (open && e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };

  const onBlur = (e: React.FocusEvent) => {
    // Focus left for something outside the panel and its trigger (Tab past the last control, or a
    // click elsewhere that took focus). A null target is focus going nowhere — a press on a
    // non-focusable part of the panel — which is not leaving it.
    const next = e.relatedTarget as Node | null;
    if (open && next && !wrapRef.current?.contains(next)) onOpenChange(false);
  };

  return (
    // The wrapper only listens: Escape and focus-out bubble to it from the trigger and the panel,
    // which are the interactive elements.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div ref={wrapRef} className={wrapperClassName} onKeyDown={onKeyDown} onBlur={onBlur}>
      {trigger({
        id: triggerId,
        'aria-expanded': open,
        'aria-controls': open ? panelId : undefined,
        'aria-haspopup': 'dialog',
        onClick: () => onOpenChange(!open),
      })}
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={label}
          data-testid={testId}
          tabIndex={-1}
          className={`absolute z-50 outline-none animate-in ${side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2'} ${
            align === 'end' ? 'right-0' : 'left-0'
          } ${className}`}
        >
          {typeof children === 'function' ? children({ close }) : children}
        </div>
      )}
    </div>
  );
};

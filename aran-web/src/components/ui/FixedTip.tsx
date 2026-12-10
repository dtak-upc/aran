import React, { useEffect, useRef, useState } from 'react';
import { LAYER } from './layers';

/**
 * A name shown beside an icon-only control on hover **and keyboard focus** (D1, UI audit J8-F15
 * follow-up): the 56 px icon rail drew only glyphs, and its names lived in a `title` attribute —
 * which a browser shows neither when a control takes keyboard focus nor on touch, so a sighted
 * keyboard user tabbed through ten unlabelled icons. WCAG 1.4.13 (content on hover or focus) is the
 * contract, all three parts of it:
 *
 * - **Dismissible** without moving the pointer or focus: Escape.
 * - **Hoverable**: the pointer can move from the trigger onto the tip without it closing — someone
 *   reading it under magnification has to. The tip starts at the trigger's edge (its 8 px gap is a
 *   transparent part of the tip, a bridge), and it stays while the pointer is over the trigger or
 *   the tip. The first version was `pointer-events-none` beside an 8 px gap, so moving onto it
 *   closed it (Tier D review).
 * - **Persistent** for as long as hover or focus keeps it.
 *
 * It catches the pointer only while the pointer is what opened it: a tip kept open by keyboard
 * focus sits over the page's left edge and must not swallow a click on what lies under it.
 *
 * The accessible name stays where it was (the control's own text or `aria-label`), so the tip is
 * `aria-hidden` — a screen reader hears the name once. It is `position: fixed`, placed from the
 * trigger's rectangle, because the rail's nav is its own scroll box and would clip an absolutely
 * positioned label that sits outside it.
 *
 * `bind(label)` returns the handlers to spread on the trigger; `node` is rendered once, anywhere.
 */

interface Tip {
  label: string;
  top: number;
  left: number;
  /** What is keeping it open: the pointer, keyboard focus, or both. */
  sources: ReadonlySet<Source>;
}

type Source = 'hover' | 'focus';

export function useFixedTip(): {
  bind: (label: string | null | undefined) => {
    onMouseEnter?: React.MouseEventHandler<HTMLElement>;
    onMouseLeave?: React.MouseEventHandler<HTMLElement>;
    onMouseDown?: React.MouseEventHandler<HTMLElement>;
    onFocus?: React.FocusEventHandler<HTMLElement>;
    onBlur?: React.FocusEventHandler<HTMLElement>;
  };
  node: React.ReactNode;
} {
  const [tip, setTip] = useState<Tip | null>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  /** The control the tip belongs to: the pointer moving between it and the tip keeps the tip open. */
  const triggerRef = useRef<HTMLElement | null>(null);
  // The focus a click leaves behind is not the keyboard's: hover already shows the tip, and a tip
  // kept open by that focus would outlive the pointer. `:focus-visible` says as much in a browser
  // but nothing in jsdom, so the press is what is recorded; the focus event follows it synchronously.
  const pointerFocus = useRef(false);

  const show = (label: string, source: Source, el: HTMLElement) => {
    triggerRef.current = el;
    const r = el.getBoundingClientRect();
    const top = r.top + r.height / 2;
    // At the trigger's edge: the 8 px between them is the tip's own transparent padding.
    const left = r.right;
    setTip((prev) => ({ label, top, left, sources: new Set(prev?.label === label ? prev.sources : []).add(source) }));
  };
  const hide = (source: Source) => {
    setTip((prev) => {
      if (!prev) return null;
      const sources = new Set(prev.sources);
      sources.delete(source);
      return sources.size === 0 ? null : { ...prev, sources };
    });
  };

  // Escape dismisses a tip that hover or focus is keeping open (WCAG 1.4.13), wherever focus is. A
  // resize does too: the position was read off the trigger, and a window that grows past 1280 px
  // turns the icon rail into the labelled one, which has no tip to show.
  useEffect(() => {
    if (!tip) return;
    const dismiss = () => setTip(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [tip]);

  const within = (el: Element | null, target: EventTarget | null) =>
    !!el && target instanceof Node && el.contains(target);

  const bind = (label: string | null | undefined) =>
    label
      ? {
          onMouseEnter: (e: React.MouseEvent<HTMLElement>) => show(label, 'hover', e.currentTarget),
          // Onto the tip is still hovering it (1.4.13 "hoverable").
          onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
            if (!within(tipRef.current, e.relatedTarget)) hide('hover');
          },
          onMouseDown: () => {
            pointerFocus.current = true;
            setTimeout(() => { pointerFocus.current = false; }, 0);
          },
          onFocus: (e: React.FocusEvent<HTMLElement>) => {
            if (!pointerFocus.current) show(label, 'focus', e.currentTarget);
          },
          onBlur: () => hide('focus'),
        }
      : {};

  const hovered = !!tip?.sources.has('hover');
  const node = tip && (
    <span
      ref={tipRef}
      aria-hidden="true"
      data-testid="fixed-tip"
      style={{ position: 'fixed', top: tip.top, left: tip.left, transform: 'translateY(-50%)' }}
      className={`${LAYER.overlay} block pl-2 ${hovered ? '' : 'pointer-events-none'}`}
      onMouseLeave={(e) => {
        if (!within(triggerRef.current, e.relatedTarget)) hide('hover');
      }}
    >
      <span className="block whitespace-nowrap rounded border border-border bg-card px-2 py-1 text-[12px] font-medium text-foreground shadow-lg">
        {tip.label}
      </span>
    </span>
  );

  return { bind, node };
}

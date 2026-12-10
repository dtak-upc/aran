import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/**
 * The one menu button (WAI-ARIA APG "menu button"): a trigger that says it opens a menu and whether
 * it is open, and a `role="menu"` of actions. Promoted from the workbench's own `WbMenu` (UI audit
 * J8-F20: one component per pattern), which is now this with the workbench's classes.
 *
 * Keyboard, as the APG lays it out and as Snowsight's and Databricks' row menus behave:
 * - on the trigger, Enter, Space or ArrowDown open the menu on its first item, ArrowUp on its last;
 * - in the menu, ArrowDown/ArrowUp move (wrapping), Home/End jump, a printable key moves to the next
 *   item starting with it, Enter or Space picks, Escape closes and puts focus back on the trigger,
 *   Tab closes and lets focus move on;
 * - a pointer press outside closes it without taking focus from where the press landed.
 *
 * A disabled item is skipped by the arrows and says why inside the item, not in a hover title only.
 */

export interface MenuItem {
  id: string;
  label: ReactNode;
  /** A shortcut, or a short fact about the item, shown beside the label. */
  hint?: string;
  /** The hint's own test id, when a contract reads it (`oql-export-limit`). */
  hintTestId?: string;
  disabled?: boolean;
  /** Why a disabled item is disabled — said in the item, not left to a guess. */
  reason?: string;
  /** `danger` for an item that deletes or replaces something. */
  tone?: 'danger';
  onSelect: () => void;
  testId?: string;
}

/** The classes each part of the menu takes; the workbench passes its own (`WbMenu`). */
export interface MenuClasses {
  wrap: string;
  menu: string;
  /** Added to `menu` when the menu grows from the trigger's left edge. */
  menuLeft: string;
  item: string;
  itemDanger: string;
  label: string;
  hint: string;
  reason: string;
  trigger: string;
}

const APP_MENU_CLASSES: MenuClasses = {
  wrap: 'relative inline-flex',
  menu:
    'absolute top-full mt-1 right-0 z-50 min-w-[220px] flex flex-col p-1 rounded-md border border-border bg-card shadow-xl animate-in',
  menuLeft: 'left-0 right-auto',
  item:
    'grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 items-center px-2.5 py-1.5 rounded text-left text-[12px] text-foreground hover:bg-primary/10 focus-visible:bg-primary/10 focus:outline-none disabled:text-muted-foreground disabled:cursor-default',
  itemDanger: 'text-error',
  label: '',
  hint: 'font-mono text-[10px] text-muted-foreground',
  reason: 'col-span-2 text-[10px] text-muted-foreground',
  trigger:
    'inline-flex items-center justify-center h-[26px] min-w-[26px] px-1.5 rounded-md border border-border/80 bg-muted/10 text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
};

export interface MenuProps {
  /** The trigger's visible content. */
  label: ReactNode;
  /** The trigger's and the menu's accessible name ("Actions for papers"). */
  ariaLabel: string;
  items: MenuItem[];
  triggerClassName?: string;
  triggerTestId?: string;
  /** `left`: the menu grows from the trigger's left edge; default from its right edge. */
  align?: 'left' | 'right';
  disabled?: boolean;
  classes?: MenuClasses;
}

export function Menu(props: MenuProps) {
  const classes = props.classes ?? APP_MENU_CLASSES;
  const [open, setOpen] = useState(false);
  // Which item takes focus when the menu opens: the first (click, Enter, Space, ArrowDown) or the last (ArrowUp).
  const [openAt, setOpenAt] = useState<'first' | 'last'>('first');
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  function items(): HTMLButtonElement[] {
    return Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? []);
  }

  function close(refocus: boolean) {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }

  function openMenu(at: 'first' | 'last') {
    setOpenAt(at);
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    const list = items();
    (openAt === 'last' ? list[list.length - 1] : list[0])?.focus();
    function onPointer(e: PointerEvent) {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !trigger.current?.contains(t)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
    // `openAt` is read once, when the menu opens; a later change does not move focus again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function onMenuKey(e: React.KeyboardEvent) {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (i: number) => { e.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
    switch (e.key) {
      case 'ArrowDown': move(at + 1); return;
      case 'ArrowUp': move(at - 1); return;
      case 'Home': move(0); return;
      case 'End': move(list.length - 1); return;
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(true); return;
      case 'Tab': setOpen(false); return;
    }
    // Typeahead: the next enabled item whose text starts with the key, after the focused one.
    if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const key = e.key.toLowerCase();
      for (let step = 1; step <= list.length; step++) {
        const candidate = list[(at + step) % list.length];
        if ((candidate.textContent ?? '').trim().toLowerCase().startsWith(key)) {
          e.preventDefault();
          candidate.focus();
          return;
        }
      }
    }
  }

  function onTriggerKey(e: React.KeyboardEvent) {
    if (open) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); openMenu('first'); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); openMenu('last'); }
  }

  return (
    <div className={classes.wrap}>
      <button
        ref={trigger}
        type="button"
        className={props.triggerClassName ?? classes.trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={props.ariaLabel}
        data-testid={props.triggerTestId}
        disabled={props.disabled}
        onClick={() => (open ? setOpen(false) : openMenu('first'))}
        onKeyDown={onTriggerKey}
      >{props.label}</button>
      {open && (
        <div ref={menu} id={menuId} role="menu" aria-label={props.ariaLabel} tabIndex={-1}
          className={`${classes.menu}${props.align === 'left' ? ` ${classes.menuLeft}` : ''}`} onKeyDown={onMenuKey}>
          {props.items.map((it) => (
            <button key={it.id} type="button" role="menuitem" tabIndex={-1}
              className={`${classes.item}${it.tone === 'danger' && !it.disabled ? ` ${classes.itemDanger}` : ''}`}
              data-testid={it.testId} disabled={it.disabled} title={it.disabled ? it.reason : undefined}
              onClick={() => { close(true); it.onSelect(); }}>
              <span className={classes.label}>{it.label}</span>
              {it.hint && <span className={classes.hint} data-testid={it.hintTestId}>{it.hint}</span>}
              {it.disabled && it.reason && <span className={classes.reason}>{it.reason}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

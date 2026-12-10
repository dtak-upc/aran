/* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex --
   A focusable separator that carries a value is the WAI-ARIA APG "window splitter", interactive by
   definition; jsx-a11y's role table lists `separator` as static only. */
import { useRef } from 'react';

/**
 * The worksheet's splitters (audit §4.3 S1): the side panel's width and the editor's height,
 * dragged with the pointer or moved with the arrow keys (Shift for bigger steps; Home and End for
 * the limits) — the APG window-splitter pattern, so a keyboard user can resize too.
 */
export function WbSplitter(props: {
  /** `vertical` sits between side-by-side panes (drag left and right); `horizontal` between stacked ones. */
  orientation: 'vertical' | 'horizontal';
  label: string;
  value: number;
  min: number;
  max?: number;
  onChange: (value: number) => void;
  className: string;
  testId?: string;
}) {
  const drag = useRef<{ at: number; value: number } | null>(null);
  const vertical = props.orientation === 'vertical';
  const [less, more] = vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];

  function onKeyDown(e: React.KeyboardEvent) {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === less) props.onChange(props.value - step);
    else if (e.key === more) props.onChange(props.value + step);
    else if (e.key === 'Home') props.onChange(props.min);
    else if (e.key === 'End' && props.max !== undefined) props.onChange(props.max);
    else return;
    e.preventDefault();
  }

  return (
    <div
      role="separator"
      aria-orientation={props.orientation}
      aria-label={props.label}
      aria-valuenow={Math.round(props.value)}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      tabIndex={0}
      className={props.className}
      data-testid={props.testId}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        drag.current = { at: vertical ? e.clientX : e.clientY, value: props.value };
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        props.onChange(drag.current.value + (vertical ? e.clientX : e.clientY) - drag.current.at);
      }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
    />
  );
}

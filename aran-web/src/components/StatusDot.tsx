import React from 'react';

interface StatusDotProps {
  variant?: 'ok' | 'warn' | 'err' | 'idle' | 'accent';
  label?: string;
  /** Opt-in blinking — reserve for genuinely live indicators. */
  blink?: boolean;
  /** Extra classes for the label — `max-sm:hidden` where a narrow bar has no room for the word. */
  labelClassName?: string;
}

/**
 * Status indicator. Pulsing is an explicit `blink` prop rather than always-on, so non-live
 * states (a project's `draft` row, a closed alert) sit still and the actually-live
 * tail/heartbeat reads as live.
 *
 * The label is on the skin's status tokens at 11 px (UI audit J8-F11, D2): at 10.5 px in
 * `emerald-400` it read 2.7:1 on the default light skin. The dot is the same token — a state is
 * never carried by colour alone, so the label stays beside it.
 */
export const StatusDot: React.FC<StatusDotProps> = ({
  variant = 'ok',
  label = '',
  blink = false,
  labelClassName = '',
}) => {
  const dotColorClass = {
    ok:     'bg-success shadow-[0_0_8px_color-mix(in_srgb,var(--success)_35%,transparent)]',
    warn:   'bg-warning shadow-[0_0_8px_color-mix(in_srgb,var(--warning)_35%,transparent)]',
    err:    'bg-error shadow-[0_0_8px_color-mix(in_srgb,var(--error)_35%,transparent)]',
    idle:   'bg-muted-foreground',
    accent: 'bg-primary shadow-[0_0_8px_color-mix(in_srgb,var(--primary)_35%,transparent)]',
  }[variant];

  const labelColorClass = {
    ok:     'text-success',
    warn:   'text-warning',
    err:    'text-error',
    idle:   'text-muted-foreground',
    accent: 'text-primary',
  }[variant];

  return (
    <span className="inline-flex items-center gap-2 font-mono text-[11px] select-none">
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColorClass}`}
        style={blink ? { animation: 'pulse-dot 1.6s ease-in-out infinite' } : undefined}
      />
      {label && (
        <span className={`uppercase tracking-wider font-semibold ${labelColorClass} ${labelClassName}`}>
          {label}
        </span>
      )}
    </span>
  );
};

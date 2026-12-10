import React from 'react';
import { InfoTip } from './InfoTip';

interface CmdHeaderProps {
  /** The panel title, e.g. "Projects". (Historically a $-prefixed command string.) */
  command: string;
  /** Concept explanation rendered as an `InfoTip` after the title — pass a
   *  `CONCEPTS` entry when the panel's name is jargon (see `lib/concepts.ts`). */
  info?: string;
  /** Right-side slot — counts, live dot, refresh button, etc. */
  right?: React.ReactNode;
  /** Visual variant. `flat` removes the muted background tint. */
  variant?: 'panel' | 'flat';
  className?: string;
}

/**
 * The title bar of a list or stage panel: its name, an optional concept tip and a right-hand
 * slot, in one place so spacing and typography stay locked. (The terminal-style `$ command` bar
 * is `PromptHeader`.)
 *
 *   <CmdHeader command="Projects" right={<span>6 workspaces</span>} />
 */
export const CmdHeader: React.FC<CmdHeaderProps> = ({
  command,
  info,
  right,
  variant = 'panel',
  className = '',
}) => {
  return (
    <div
      className={`min-h-9 py-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 border-b border-border ${
        variant === 'panel' ? 'bg-muted/30' : ''
      } ${className}`}
    >
      {/* Panel title, not a terminal prompt: call sites pass human titles now. */}
      <span className="text-[13px] font-semibold text-foreground select-none truncate inline-flex items-center gap-1.5">
        {command}
        {info && <InfoTip text={info} label={command} />}
      </span>
      {/* The right slot wraps below the title rather than squeezing it (D1): at 390 px a project
          picker and a count left the title "Data pro…". One line, as before, wherever there is room. */}
      {right && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono text-muted-foreground min-w-0">
          {right}
        </div>
      )}
    </div>
  );
};

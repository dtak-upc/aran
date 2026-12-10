import React from 'react';

/**
 * The terminal-style `$ command` bar across the top of a card, a list or a dialog. `info` sits
 * inline after the command (an InfoTip), `right` at the bar's far end (a status). `nbsp` joins
 * the `$` to the command with a no-break space, as the save-as-product and cube.yaml dialog
 * headers always have, so a long command never wraps away from its prompt. `selectable` leaves
 * the command's text selectable, as those two headers' always was: the cube's name in
 * `cat <name>/cube.yaml` is one a user copies.
 */
export const PromptHeader: React.FC<{
  command: React.ReactNode;
  info?: React.ReactNode;
  right?: React.ReactNode;
  nbsp?: boolean;
  selectable?: boolean;
}> = ({ command, info, right, nbsp, selectable }) => (
  <div className="h-9 flex items-center justify-between px-4 bg-muted/30 border-b border-border">
    <span className={`text-[11px] font-mono text-muted-foreground${selectable ? '' : ' select-none'} inline-flex items-center gap-1.5`}>
      <span><span className="text-primary">$</span>{nbsp ? '\u00a0' : ' '}{command}</span>
      {info}
    </span>
    {right}
  </div>
);

interface TerminalCardProps {
  command: string;
  children: React.ReactNode;
}

export const TerminalCard: React.FC<TerminalCardProps> = ({
  command,
  children,
}) => {
  return (
    <div className="bg-card border border-border rounded overflow-hidden">
      <PromptHeader command={command} />

      {/* Card body */}
      <div className="p-4">{children}</div>
    </div>
  );
};

import React from 'react';
import { Check, Copy } from 'lucide-react';
import { useCopyOutcome } from '@/hooks/useCopyOutcome';

/**
 * A line to copy — a command, an address, an identifier. The text is selectable by itself (the
 * clipboard needs a secure context, so on a plain-http LAN install the button cannot work) and the
 * button says what really happened: "Copied" only when the write succeeded, otherwise to select it
 * by hand (UI audit J5-F17).
 *
 * It is the one copy-to-clipboard pattern: it started in the front door (C6) and moved here so the
 * other screens' copy buttons can fold onto it (UI Tier D) instead of each reporting the outcome
 * its own way.
 */
export const CopyLine: React.FC<{ text: string; label: string; testId?: string }> = ({ text, label, testId }) => {
  const { outcome, copy } = useCopyOutcome(text);

  return (
    <div>
      <div className="flex items-start gap-2 rounded-md border border-border bg-background px-2.5 py-2">
        {/* Wraps at spaces and only breaks a word when it must: a command cut mid-word is not
            one a person can read back. `select-all`: one click selects the whole line. */}
        <code data-testid={testId} className="flex-1 min-w-0 font-mono text-[11px] leading-relaxed text-foreground whitespace-pre-wrap [overflow-wrap:anywhere] select-all">
          {text}
        </code>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={`Copy ${label}`}
          className="shrink-0 w-6 h-6 inline-flex items-center justify-center rounded border border-border text-muted-foreground hover:text-foreground hover:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          {outcome === 'copied' ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
        </button>
      </div>
      {/* Under the line, not beside it, so a message never squeezes the text it is about. Always
          mounted, so a change is announced. */}
      <p role="status" className={outcome ? 'mt-1 text-[11px] text-muted-foreground' : 'sr-only'}>
        {outcome === 'copied' ? 'Copied' : outcome === 'failed' ? 'Could not copy — select the text' : ''}
      </p>
    </div>
  );
};

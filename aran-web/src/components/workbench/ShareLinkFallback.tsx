import React, { useEffect, useRef } from 'react';

/**
 * Shown when Share could not copy (UI audit J5-F17) — no clipboard API outside a secure context,
 * or the permission refused. The link is put in a read-only field and selected, so the person
 * who just pressed Share copies it with one shortcut instead of being told it was copied when it
 * was not. Focus moves here because the user's own click asked for the link (the field appears
 * in answer to it), not on page load — the case `jsx-a11y/no-autofocus` exists to prevent.
 */
export const ShareLinkFallback: React.FC<{
  url: string;
  onDismiss: () => void;
  /** What the field holds — "link" for Share, "snippet" for the ⋯ menu's copies. */
  noun?: string;
  testId?: string;
}> = ({ url, onDismiss, noun = 'link', testId = 'oql-share-fallback' }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [url]);

  return (
    <span className="inline-flex items-center gap-1" role="status" data-testid={testId}>
      <span className="text-[11px] text-muted-foreground">Couldn’t copy — copy this {noun}:</span>
      <input
        ref={inputRef}
        readOnly
        value={url}
        aria-label={noun === 'link' ? 'Share link' : `The ${noun} to copy`}
        onFocus={(e) => e.currentTarget.select()}
        className="w-56 text-[11px] font-mono bg-muted border border-border rounded px-1.5 py-0.5 text-foreground"
      />
      <button type="button" className="btn btn-ghost sm" onClick={onDismiss} aria-label={noun === 'link' ? 'Dismiss share link' : `Dismiss the ${noun}`}>
        ×
      </button>
    </span>
  );
};

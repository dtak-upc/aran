import React from 'react'
import { CHIP_TONES, type ChipTone } from './chipTones'

/**
 * The one status chip (UI audit J8-F11 / D2): READY, FAILED, DRIFT, a tier, a kind.
 *
 * Eleven hand-rolled chips each picked a raw palette shade (`bg-emerald-500/10 text-emerald-400`)
 * at 8–10.5 px, which on the default light skin read at 1.5–2.7:1. A chip now says its tone and
 * the tone is the skin's token — `--success`, `--warning`, `--error`, `--info`, `--primary` —
 * whose light and dark values are the ones `tokenContrast.test.ts` holds at 4.5:1 on the chip's
 * own tint. The text is 11 px, never smaller: a status that is read at a glance must be readable.
 *
 * Colour is never the only carrier of meaning (WCAG 1.4.1): every chip has a word in it.
 */
export type { ChipTone } from './chipTones'

interface ChipProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: ChipTone
  /** `pill` rounds fully (a mode, not a state); the default is the squared state chip. */
  shape?: 'square' | 'pill'
  /** Keep the label's own case (a file extension, a name) instead of upper-casing it. */
  asWritten?: boolean
}

export const Chip: React.FC<ChipProps> = ({
  tone = 'neutral',
  shape = 'square',
  asWritten = false,
  className = '',
  children,
  ...rest
}) => (
  <span
    {...rest}
    className={`inline-flex items-center gap-1 whitespace-nowrap border font-semibold leading-tight text-[11px] px-1.5 py-[1px] ${
      shape === 'pill' ? 'rounded-full px-2' : 'rounded-sm'
    } ${asWritten ? '' : 'font-mono uppercase tracking-wider'} ${CHIP_TONES[tone]} ${className}`}
  >
    {children}
  </span>
)

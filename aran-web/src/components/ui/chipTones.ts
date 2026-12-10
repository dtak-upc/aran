/**
 * The tones a `Chip` can take, as literal class strings so Tailwind sees them. Its own file (not
 * `Chip.tsx`) so the component file exports only the component, which fast refresh needs, and so
 * the contrast test can read the strings without rendering anything.
 */
export type ChipTone = 'success' | 'warning' | 'error' | 'info' | 'primary' | 'neutral'

export const CHIP_TONES: Record<ChipTone, string> = {
  success: 'bg-success/10 text-success border-success/30',
  warning: 'bg-warning/10 text-warning border-warning/30',
  error: 'bg-error/10 text-error border-error/30',
  info: 'bg-info/10 text-info border-info/30',
  primary: 'bg-primary/10 text-primary border-primary/30',
  neutral: 'bg-muted text-muted-foreground border-border',
}

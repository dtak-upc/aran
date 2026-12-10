import { Link, useLocation } from 'react-router-dom'

/**
 * What an address that names no page shows. It used to redirect to Home (or Administration's
 * first section) without a word, so a person following an old or mistyped link looked for the
 * content on the page they landed on.
 */
export function NotFoundView({
  home = { to: '/dashboard', label: 'Home' }, paletteHint = true,
}: { home?: { to: string; label: string }; paletteHint?: boolean }) {
  const { pathname } = useLocation()
  return (
    <div className="flex flex-col gap-3 max-w-xl p-8" data-testid="not-found">
      <h1 className="text-lg font-semibold text-foreground">Page not found</h1>
      <p className="text-sm text-muted-foreground">
        There is no page at <code className="font-mono text-foreground break-all">{pathname}</code>. It may have moved.
      </p>
      <p className="text-sm text-muted-foreground">
        <Link to={home.to} className="text-primary underline underline-offset-2">Go to {home.label}</Link>
        {paletteHint ? ', or press Ctrl+K (⌘K on a Mac) to search for a page.' : '.'}
      </p>
    </div>
  )
}

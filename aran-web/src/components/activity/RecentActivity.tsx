import React from 'react'
import { Link } from 'react-router-dom'
import { useRecentActivity } from '@/hooks/queries'
import { formatInstantTitle, formatRelative } from '@/lib/format'
import { ErrorNotice } from '@/components/ErrorNotice'
import { Sentence } from '@/components/activity/Sentence'
import { TerminalCard } from '@/components/TerminalCard'

/**
 * The home page's "Recent activity" (UI audit J1-F11, J7-F10): the newest audit lines as
 * sentences with who did them and when — "Alice Owner promoted schema version v3 in the project
 * papers, 3 h ago" — where it used to print `project.created project:9a8b… by 5f0c1d2e` with no
 * date. It is the Activity page's own read (`GET /api/activity`), so a member sees only the lines of
 * their projects (UI-OD11) and the card says so; "View all activity" opens the full, filterable page.
 *
 * Its states are its own: a read that has not answered says it is loading, one that failed is a
 * notice with Retry, and "nothing recorded" is only said of a log that was read (FRONTEND-6).
 */
export const RecentActivity: React.FC = () => {
  const activity = useRecentActivity()
  const page = activity.data
  const failure = activity.isFetching ? null : activity.error
  const canAdminister = page?.scope === 'TENANT'

  return (
    <TerminalCard command="Recent activity">
      {page && page.events.length > 0 && (
        <ul className="flex flex-col divide-y divide-border/60 -my-2" data-testid="dashboard-activity-list">
          {page.events.map((line) => (
            <li key={line.id} className="py-2 text-xs leading-relaxed" data-testid="dashboard-activity-line">
              <span className="text-foreground">
                <Sentence line={line} canAdminister={canAdminister} />
              </span>
              <time
                dateTime={line.ts}
                title={formatInstantTitle(line.ts)}
                className="block text-[11px] text-muted-foreground"
              >
                {formatRelative(line.ts)}
              </time>
            </li>
          ))}
        </ul>
      )}

      {page && page.events.length === 0 && (
        <p className="py-6 text-center text-[11px] text-muted-foreground" data-testid="dashboard-activity-empty">
          {page.scope === 'PROJECTS' ? 'Nothing has been recorded in your projects yet.' : 'Nothing has been recorded yet.'}
        </p>
      )}

      {!page && failure == null && (
        <p role="status" className="py-6 text-center text-[11px] text-muted-foreground">loading activity…</p>
      )}

      {!page && failure != null && (
        <ErrorNotice
          compact
          testId="dashboard-activity-error"
          title="Couldn't load recent activity"
          error={failure}
          onRetry={() => void activity.refetch()}
        />
      )}

      {page && failure != null && (
        <p role="status" className="mt-2 text-[11px] text-muted-foreground" data-testid="dashboard-activity-stale">
          Couldn't refresh — showing what was last read.
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-[11px]">
        <Link
          to="/activity"
          data-testid="dashboard-activity-all"
          className="text-primary underline underline-offset-2 rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          View all activity
        </Link>
        {page?.scope === 'PROJECTS' && (
          <span className="text-muted-foreground">Only the projects you belong to.</span>
        )}
        {page?.hasMore && page.events.length > 0 && (
          <span className="text-muted-foreground">Older activity is on the Activity page.</span>
        )}
      </div>
    </TerminalCard>
  )
}

import React, { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { actorOf, describeActivity } from '@/lib/activity'
import type { ActivityLine } from '@/services/types'
import useProjectsStore from '@/stores/projectsStore'

/**
 * What an audit line says, whole — "Alice Owner promoted schema version v3 in the project papers" —
 * with the names emphasised and linked where a page exists for them (`lib/activity.ts` decides the
 * words). One component for the Activity page and the home page's recent-activity card, so a line
 * reads the same wherever it is shown. `actorTo` makes the actor a link (the Activity page's filter
 * to what they did); it is the row's primary control for the keyboard.
 */
export const Sentence: React.FC<{ line: ActivityLine; canAdminister: boolean; actorTo?: string }> = ({ line, canAdminister, actorTo }) => {
  // A project is linked only when the reader's list holds it: a deleted one is still named by the
  // server, and its link would open nothing (review of C5).
  const projects = useProjectsStore((s) => s.projects)
  const projectsRead = useProjectsStore((s) => s.status) === 'ready'
  const openableProjectIds = useMemo(
    () => (projectsRead ? new Set(projects.map((p) => p.id)) : undefined), [projects, projectsRead])
  const { segments } = describeActivity(line, { canAdminister, openableProjectIds })
  const actor = actorOf(line)
  return (
    <>
      {actorTo && line.actorId
        ? (
          <Link
            to={actorTo}
            data-row-primary
            title={`Show only what ${actor} did`}
            className="font-semibold hover:underline underline-offset-2 rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {actor}
          </Link>
        )
        : <strong className="font-semibold">{actor}</strong>}
      {' '}
      {segments.map((s, i) => {
        const body = s.strong ? <strong className="font-semibold">{s.text}</strong> : s.text
        return s.to
          ? (
            <Link
              key={i}
              to={s.to}
              className="underline underline-offset-2 hover:text-primary rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {body}
            </Link>
          )
          : <React.Fragment key={i}>{body}</React.Fragment>
      })}
    </>
  )
}

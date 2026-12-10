import React from 'react'
import { ActivityFeed } from '@/components/activity/ActivityFeed'
import { RecordedActionsText } from '@/components/activity/RecordedActions'

/**
 * Activity — what happened, who did it, and when (UI audit J7-F9, J7-F10, J1-F11). The home page's
 * "Recent activity" card used to be the only place the audit log was visible, as raw identifiers
 * with no date: `project.created project:9a8b… by 5f0c1d2e`. This is the page that card links to:
 * every member reads the lines of their projects (UI-OD11), an owner the whole organization's, each
 * as a sentence, filterable by kind, person, project and date, and paged back as far as it goes.
 *
 * The administration area's Activity section is the same feed (`ActivityFeed`), so there is one
 * implementation of what a line says and who may see it.
 */
export const ActivityView: React.FC = () => (
  <div className="flex flex-col gap-4 p-6 max-w-6xl mx-auto w-full" data-testid="activity-page">
    <ActivityFeed />
    <details className="text-xs text-muted-foreground max-w-3xl" data-testid="activity-recorded">
      <summary className="cursor-pointer text-foreground font-medium rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        What is recorded here
      </summary>
      <p className="mt-2 leading-relaxed"><RecordedActionsText /></p>
    </details>
  </div>
)

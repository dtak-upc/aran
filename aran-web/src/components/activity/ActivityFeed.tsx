import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Download, RefreshCw } from 'lucide-react'
import { useActivityPages, useLicense, useTenantMembers } from '@/hooks/queries'
import { searchWith, useUrlChoice, useUrlParams, useUrlState, useUrlText } from '@/hooks/useUrlState'
import { useStopReturnsFocus } from '@/hooks/useStopReturnsFocus'
import {
  isFiltered, matchingText, queryOf,
  type ActivityFilter,
} from '@/lib/activity'
import { ACTION_CATEGORIES, CATEGORY_IDS } from '@/lib/auditActions'
import { formatAsOf, formatRelative, zoneName } from '@/lib/format'
import { errorDetail, isCancelled } from '@/lib/errors'
import { Time } from '@/components/ui/Time'
import { api, ApiError } from '@/services/api'
import { licenceRefusal } from '@/lib/licence'
import { isDemoUser } from '@/services/demo/demoInterceptor'
import type { ActivityLine } from '@/services/types'
import { useAuthStore } from '@/stores/authStore'
import useProjectsStore from '@/stores/projectsStore'
import { BlockedReason } from '@/components/BlockedReason'
import { ErrorNotice } from '@/components/ErrorNotice'
import { TransferBar } from '@/components/ui/TransferBar'
import { errorMessage } from '@/lib/errors'
import { projectShownName } from '@/lib/projectAccess'
import type { TransferProgress } from '@/lib/transfer'
import { Sentence } from '@/components/activity/Sentence'
import { Table, type TableColumn } from '@/components/ui/Table'

/**
 * The audit log as a page a person can read, filter and page back through (UI audit J7-F9, J7-F10,
 * J1-F11) — one component for both places it lives: the workspace's Activity page, where every
 * member reads the lines of their projects, and the administration area's Activity section, where
 * an owner reads the whole organization's (UI-OD11; `ActivityService` decides which, the page only
 * says which).
 *
 * - **Readable**: each line is a sentence naming who did what to whom (`lib/activity.ts`), with the
 *   action identifier kept beside it for matching the CSV and the docs. Names the server could not
 *   resolve are said in words, never printed as ids.
 * - **Filterable**: kind, person, project and a date range are asked of the server and live in the
 *   address, so "what did Marta do last week?" is a link; the search box filters what is loaded and
 *   says so, since a search that quietly stopped at the loaded page would read as "nothing else".
 * - **Paged**: 50 lines at a time, "Load older" for the next, and the page says whether older lines
 *   exist — a short list is never mistaken for a quiet organization.
 * - **Zoned**: times show in the reader's own zone, the zone is named, and each time's hover quotes
 *   UTC. The CSV carries UTC.
 * - **Exportable**: an owner's Export downloads every line under the current filters (the newest
 *   10 000), gated by the licence's audit-export feature, and says when the file is capped.
 *
 * A failed read is a notice with Retry, never an empty list (UI audit §1).
 */

const KIND_VALUES = ['', ...CATEGORY_IDS] as const

/**
 * The plan lacks the export: licenceRefusal's own sentence, the one a 402 for it reads as anywhere
 * else (Tier D review — the page said "Your plan does not include…" beside it). The server names
 * the feature in lower case (`feature.audit_log_export`).
 */
const AUDIT_EXPORT_REFUSAL = licenceRefusal({ title: 'License limit exceeded', errorCode: 'LICENSE_LIMIT_EXCEEDED', limit: 'feature.audit_log_export' })
  ?? 'Your organization’s license does not include audit log export.'

const dayOrEmpty = (value: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '')

type ExportState =
  | { state: 'idle' }
  /** How far the file has got (UI Tier D5): the one transfer bar, as every other download. */
  | { state: 'running'; progress: TransferProgress }
  /** The person stopped waiting: their own act, said as a note rather than a failure. */
  | { state: 'stopped'; message: string }
  /** `searched`: the search box held text, which the file does not apply (review of C5). */
  | { state: 'done'; rows: number | null; truncated: boolean; searched: boolean }
  | { state: 'failed'; error: unknown }

const fieldClass =
  'h-8 rounded-md border border-border bg-card px-2 text-xs text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const buttonClass =
  'inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-border text-xs font-semibold text-foreground hover:border-foreground/50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-disabled:opacity-50'

export const ActivityFeed: React.FC = () => {
  const { pathname, search: address } = useLocation()
  const tenant = useAuthStore((s) => s.activeTenant)
  const isOwner = tenant?.role === 'OWNER'
  const projects = useProjectsStore((s) => s.projects)
  const projectsStatus = useProjectsStore((s) => s.status)
  const loadProjects = useProjectsStore((s) => s.load)

  const [category, setCategory] = useUrlChoice<string>('kind', KIND_VALUES, '')
  const [actorId, setActorId] = useUrlState('actor')
  const [projectId, setProjectId] = useUrlState('project')
  const [fromParam, setFrom] = useUrlState('from')
  const [toParam, setTo] = useUrlState('to')
  const [text, setText] = useUrlText('q')
  const filter: ActivityFilter = {
    category, actorId, projectId, from: dayOrEmpty(fromParam), to: dayOrEmpty(toParam),
  }
  const filtered = isFiltered(filter)

  useEffect(() => {
    if (projectsStatus === 'idle') void loadProjects()
  }, [projectsStatus, loadProjects])

  const feed = useActivityPages(filter)
  const members = useTenantMembers()
  const license = useLicense(isOwner ? tenant?.tenantId : null)

  const lines = useMemo<ActivityLine[]>(() => feed.data?.pages.flatMap((p) => p.events) ?? [], [feed.data])
  const scope = feed.data?.pages[0]?.scope ?? null
  const canAdminister = scope ? scope === 'TENANT' : isOwner
  const ctx = useMemo(() => ({ canAdminister }), [canAdminister])
  const shown = useMemo(() => matchingText(lines, text, ctx), [lines, text, ctx])
  const hasMore = feed.data?.pages[feed.data.pages.length - 1]?.hasMore ?? false

  // A failure steps aside while a retry is in flight, so the retry is seen to happen (as C7's lists do).
  const failure = feed.isFetching ? null : feed.error
  const failedToLoad = failure != null && !feed.data
  const olderFailed = feed.isFetchNextPageError && !feed.isFetching

  // The person filter offers the organization's members, and the person already chosen even when
  // they have left (a link from a line names someone no list holds).
  const people = useMemo(() => {
    const options = (members.data ?? []).map((m) => ({ id: m.userId, name: m.displayName }))
    if (actorId && !options.some((o) => o.id === actorId)) {
      const named = lines.find((l) => l.actorId === actorId)?.actorName
      options.push({ id: actorId, name: named ?? 'A former member' })
    }
    return options.sort((a, b) => a.name.localeCompare(b.name))
  }, [members.data, actorId, lines])

  const [exportState, setExportState] = useState<ExportState>({ state: 'idle' })
  const demo = isDemoUser()
  // A 402 is the licence refusing: retrying cannot succeed, so the refusal blocks the button as a
  // licence read that says so would have (review of C5). It is said in licenceRefusal's words — the
  // feature's sentence, or another 402's own (no licence on file) — and a 402 too old to carry its
  // fields is the feature's, the only one this route was refused with before they existed.
  const refusal = exportState.state === 'failed' && (exportState.error as { status?: number } | null)?.status === 402
    ? licenceRefusal((exportState.error as { problem?: Parameters<typeof licenceRefusal>[0] }).problem) ?? AUDIT_EXPORT_REFUSAL
    : null
  const exportBlocked = demo
    ? 'The demo is a read-only simulation: nothing is downloaded.'
    : refusal ?? (license.data && !license.data.features.includes('AUDIT_LOG_EXPORT') ? AUDIT_EXPORT_REFUSAL : null)
  const exportAbort = useRef<AbortController | null>(null)
  const exportButtonRef = useRef<HTMLButtonElement>(null)
  // Stop sits in the transfer bar, which goes when the export ends: focus would fall to <body>.
  const markStopped = useStopReturnsFocus(exportState.state === 'running', exportButtonRef)
  const runExport = async () => {
    const abort = new AbortController()
    exportAbort.current = abort
    setExportState({ state: 'running', progress: { phase: 'preparing', loaded: 0, total: null } })
    // The server filters by kind, person, project and dates; the search box only narrows what is
    // loaded here, so the file is said to be the filtered events, not the matches on screen.
    const searched = text.trim() !== ''
    try {
      const done = await api.exportActivity(queryOf(filter), {
        signal: abort.signal,
        onProgress: (progress) => setExportState((s) => (s.state === 'running' ? { state: 'running', progress } : s)),
      })
      setExportState({ state: 'done', ...done, searched })
    } catch (error: unknown) {
      if (isCancelled(error)) {
        setExportState({ state: 'stopped', message: errorMessage(error, 'Stopped waiting for the export.') })
      } else {
        setExportState({ state: 'failed', error })
      }
    } finally {
      exportAbort.current = null
    }
  }
  // "Clear filters" and "Load older events" unmount once they have done their job; focus then goes
  // to a neighbour that is still there, never to <body> (WCAG 2.4.3; review of C5).
  const kindRef = useRef<HTMLSelectElement>(null)
  const statusRef = useRef<HTMLParagraphElement>(null)
  const olderAsked = useRef(false)

  const setMany = useUrlParams()
  const clear = () => {
    // One write: the individual setters would each start from the same address and only the last would stick.
    setMany({ kind: '', actor: '', project: '', from: '', to: '' })
    setText('')
    kindRef.current?.focus()
  }

  // Once the page asked for lands: with no older page left (or the read failed) the button is gone,
  // so focus goes to the status line, which says that was every event or what was read.
  const olderButtonShown = hasMore && !olderFailed
  useEffect(() => {
    if (!olderAsked.current || feed.isFetchingNextPage) return
    olderAsked.current = false
    if (!olderButtonShown) statusRef.current?.focus()
  }, [feed.isFetchingNextPage, olderButtonShown])

  const statusText = feed.data
    ? [
      text.trim() !== ''
        ? `${shown.length} of the ${lines.length} loaded event${lines.length === 1 ? '' : 's'} match${shown.length === 1 ? 'es' : ''} the search`
        : `${lines.length} event${lines.length === 1 ? '' : 's'}, newest first`,
      hasMore ? ' — older ones are not loaded yet.' : lines.length > 0 ? ' — that is every event under these filters.' : '.',
      feed.dataUpdatedAt > 0 ? ` Read at ${formatAsOf(feed.dataUpdatedAt)}.` : '',
    ].join('')
    : failedToLoad ? '' : 'Loading activity…'

  const columns: TableColumn<ActivityLine>[] = [
    { key: 'when', label: 'When' },
    { key: 'what', label: 'What happened', wrap: true },
  ]
  const zone = zoneName()

  return (
    <div className="flex flex-col gap-4 min-w-0" data-testid="activity-feed">
      <p className="text-xs text-muted-foreground max-w-3xl" data-testid="activity-scope">
        {scope === 'PROJECTS'
          ? 'You see what happened in the projects you belong to. Events about people, roles and API tokens are visible to organization owners.'
          : scope === 'TENANT'
            ? 'Everything recorded in this organization, newest first. Append-only: nothing here can be edited or removed.'
            : 'The audit log, newest first.'}
        {zone === 'UTC' || zone === 'Etc/UTC' ? ' Times are in UTC.' : ` Times are in your time zone (${zone}); hover a time for UTC.`}
      </p>

      <div id="tour-activity-filters" role="search" aria-label="Filter activity" className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          Kind
          <select
            ref={kindRef}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            data-testid="activity-filter-kind"
            className={fieldClass}
          >
            <option value="">All kinds</option>
            {ACTION_CATEGORIES
              // A kind already in the address stays, so the select never shows a value it does not offer.
              .filter((c) => canAdminister || !c.ownersOnly || c.id === category)
              .map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          Person
          <select
            value={actorId}
            onChange={(e) => setActorId(e.target.value)}
            data-testid="activity-filter-person"
            className={fieldClass}
          >
            <option value="">Everyone</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          Project
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            data-testid="activity-filter-project"
            className={fieldClass}
          >
            <option value="">All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{projectShownName(p, projects)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          From
          <input type="date" value={filter.from} max={filter.to || undefined} onChange={(e) => setFrom(e.target.value)}
            data-testid="activity-filter-from" className={fieldClass} />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          To
          <input type="date" value={filter.to} min={filter.from || undefined} onChange={(e) => setTo(e.target.value)}
            data-testid="activity-filter-to" className={fieldClass} />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground flex-1 min-w-[12rem] max-w-xs">
          Search the loaded events
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="a name, a project, an action…"
            data-testid="activity-search"
            className={`${fieldClass} w-full`}
          />
        </label>
        <div className="flex items-center gap-2 ml-auto">
          {(filtered || text !== '') && (
            <button type="button" onClick={clear} data-testid="activity-clear" className={buttonClass}>
              Clear filters
            </button>
          )}
          <button
            type="button"
            onClick={() => void feed.refetch()}
            aria-disabled={feed.isFetching}
            data-testid="activity-refresh"
            className={buttonClass}
          >
            <RefreshCw size={12} aria-hidden="true" className={feed.isFetching ? 'animate-spin' : ''} />
            Refresh
          </button>
          {isOwner && (
            <button
              ref={exportButtonRef}
              type="button"
              onClick={() => { if (exportState.state !== 'running') void runExport() }}
              disabled={exportBlocked !== null}
              aria-disabled={exportState.state === 'running'}
              aria-describedby="activity-export-reason"
              data-testid="activity-export"
              className={buttonClass}
            >
              <Download size={12} aria-hidden="true" />
              {exportState.state === 'running' ? 'Exporting…' : 'Export CSV'}
            </button>
          )}
        </div>
      </div>
      {isOwner && (
        <BlockedReason
          id="activity-export-reason"
          reason={exportBlocked}
          className="text-[11px] text-muted-foreground -mt-2"
        />
      )}

      {exportState.state === 'running' && (
        <TransferBar
          testId="activity-export-progress"
          className="max-w-xl"
          progress={exportState.progress}
          label="Exporting the activity as CSV"
          preparingNote="Aran writes the file first, then sends it."
          onStop={() => {
            markStopped()
            exportAbort.current?.abort()
          }}
          stopLabel={exportState.progress.phase === 'preparing' ? 'Stop waiting' : 'Stop download'}
          stopTitle="Ends your wait; nothing is downloaded."
        />
      )}
      {exportState.state === 'stopped' && (
        <p role="status" data-testid="activity-export-stopped" className="text-xs text-foreground">{exportState.message}</p>
      )}
      {exportState.state === 'done' && (
        <p role="status" data-testid="activity-export-done" className="text-xs text-foreground">
          {exportState.searched
            ? `Downloaded ${exportState.truncated ? 'the newest ' : ''}${exportState.rows ?? 'the'} event${exportState.rows === 1 ? '' : 's'} under the filters above; the search box does not apply to the file.${
              exportState.truncated ? ' Older ones were left out — narrow the dates to export them.' : ''}`
            : exportState.truncated
              ? `Downloaded the newest ${exportState.rows ?? ''} events under these filters. Older ones were left out — narrow the dates to export them.`
              : `Downloaded ${exportState.rows ?? 'the'} event${exportState.rows === 1 ? '' : 's'} under these filters.`}
        </p>
      )}
      {exportState.state === 'failed' && (
        <ErrorNotice
          compact
          testId="activity-export-error"
          title="Couldn't export the activity"
          // The refusal keeps its correlation id: the same ApiError, with the one sentence.
          error={refusal ? (exportState.error instanceof ApiError ? exportState.error.withMessage(refusal) : new Error(refusal)) : exportState.error}
          onRetry={refusal ? undefined : () => void runExport()}
        />
      )}

      {failedToLoad && (
        <ErrorNotice
          testId="activity-error"
          title="Couldn't load the activity"
          error={failure}
          onRetry={() => void feed.refetch()}
        />
      )}

      {failure != null && feed.data && !olderFailed && (
        <ErrorNotice
          compact
          testId="activity-refresh-error"
          title="Couldn't refresh the activity"
          error={failure}
          onRetry={() => void feed.refetch()}
        >
          <span className="text-[11px] text-muted-foreground">Showing what was last read.</span>
        </ErrorNotice>
      )}

      {/* One status region, mounted before it speaks (WCAG 4.1.3): a filter change replaces the
          list, and what the page now holds is announced rather than appearing in silence. */}
      <p
        ref={statusRef}
        tabIndex={-1}
        role="status"
        className={`${statusText ? 'text-[11px] text-muted-foreground' : 'sr-only'} focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm`}
        data-testid={feed.data ? 'activity-status' : 'activity-loading'}
      >
        {statusText}
      </p>

      {feed.data && (
        <div id="tour-activity-list" className="flex flex-col gap-4">
          {shown.length > 0 ? (
            <div className="overflow-x-auto rounded-lg border border-border bg-card">
              <Table<ActivityLine>
                caption="Activity, newest first"
                columns={columns}
                rows={shown}
                rowKey={(l) => l.id}
                getRowTestId={() => 'activity-row'}
                renderCell={{
                  when: (l) => (
                    <>
                      <Time at={l.ts} className="block text-foreground tabular-nums" />
                      <span className="block text-[11px] text-muted-foreground">{formatRelative(l.ts)}</span>
                    </>
                  ),
                  what: (l) => (
                    <>
                      <span className="text-foreground" title={l.action}>
                        <Sentence
                          line={l}
                          canAdminister={canAdminister}
                          actorTo={l.actorId ? `${pathname}${searchWith(address, 'actor', l.actorId)}` : undefined}
                        />
                      </span>
                    </>
                  ),
                }}
              />
            </div>
          ) : (
            <div className="rounded-lg border border-border bg-card px-4 py-8 text-center text-xs text-muted-foreground" data-testid="activity-empty">
              {text.trim() !== '' && lines.length > 0
                ? `None of the ${lines.length} loaded events match the search.${hasMore ? ' Load older events to search further.' : ''}`
                : filtered
                  ? 'No events match these filters.'
                  : scope === 'PROJECTS' ? 'Nothing has been recorded in your projects yet.' : 'Nothing has been recorded yet.'}
              {(filtered || text !== '') && (
                <div className="mt-3">
                  <button type="button" onClick={clear} className={buttonClass}>Clear filters</button>
                </div>
              )}
            </div>
          )}

          {olderFailed && (
            <ErrorNotice
              compact
              testId="activity-older-error"
              title="Couldn't load older events"
              error={feed.error}
              onRetry={() => void feed.fetchNextPage()}
            >
              <span className="text-[11px] text-muted-foreground">The events above are what was read.</span>
            </ErrorNotice>
          )}

          {olderButtonShown && (
            <div>
              <button
                type="button"
                onClick={() => { if (!feed.isFetchingNextPage) { olderAsked.current = true; void feed.fetchNextPage() } }}
                aria-disabled={feed.isFetchingNextPage}
                data-testid="activity-load-older"
                className={buttonClass}
              >
                {feed.isFetchingNextPage ? 'Loading older events…' : 'Load older events'}
              </button>
            </div>
          )}
        </div>
      )}
      {/* One reason to say how a failed read of the people list degrades: the filter still works by id. */}
      {members.isError && (
        <p className="text-[11px] text-muted-foreground" role="status" data-testid="activity-people-error">
          The list of people could not be read ({errorDetail(members.error)}); the Person filter lists only
          those named in the events loaded.
        </p>
      )}
    </div>
  )
}

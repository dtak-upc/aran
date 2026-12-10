import { useEffect } from 'react'
import { create } from 'zustand'
import { api } from '@/services/api'
import { queries } from '@/services/queries'
import { queryClient } from '@/services/queryClient'
import { queryKeys } from '@/services/queryKeys'
import { errorDetail, errorKind, mayStillBeRunning } from '@/lib/errors'
import type { Project } from '@/services/types'
import { readStored, removeStored, writeStored } from '@/lib/browserStorage'
import { onServerChange } from '@/services/serverChanges'
import { isDemoUser } from '@/services/demo/demoInterceptor'

interface ProjectsState {
  projects: Project[]
  loading: boolean
  /**
   * Where the project list stands. `projects.length === 0` used to double as "not loaded yet",
   * so a Register button pressed during the first load answered "Create a project first" (F9,
   * J1-F16) and a failed load read as "No projects yet" (FRONTEND-6, J1-F7). Views gate on this.
   */
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** The last load's failure, as thrown — an `ApiError` carries the reference `ErrorNotice` shows. */
  loadError: unknown
  /** The last failure's sentence (load or create), for views that only print text. */
  error: string | null
  /**
   * The project the user is working in, shared across pages. Selection used to be
   * page-local state everywhere, so context evaporated on every navigation — the same
   * defect on Products, Alignments and the breadcrumbs (redesign brief, cross-cutting
   * "Global project context"). Persisted per browser; views still render their own
   * selector, they just read and write this instead of a local useState.
   */
  activeProjectId: string | null
  setActiveProject: (id: string | null) => void
  /** Never throws: the outcome says whether the list can be trusted. */
  load: () => Promise<{ ok: boolean; error?: unknown }>
  /**
   * Create a project and make it the active one (J1-F9 — choosers default to it). Throws the
   * server's error so the caller can show ITS sentence (a 402's limit, a 409's name clash)
   * rather than a fixed "Failed to create project" (J1-F6).
   */
  create: (name: string, description: string, color?: string, privacy?: string) => Promise<Project>
}

const ACTIVE_PROJECT_KEY = 'aran.ui.activeProjectId'

export const useProjectsStore = create<ProjectsState>((set, get) => ({
  projects: [],
  loading: false,
  status: 'idle',
  loadError: null,
  error: null,
  activeProjectId: readStored(ACTIVE_PROJECT_KEY),

  setActiveProject: (id) => {
    // Storage can be unavailable (private mode); the in-memory value still works.
    if (id) writeStored(ACTIVE_PROJECT_KEY, id)
    else removeStored(ACTIVE_PROJECT_KEY)
    set({ activeProjectId: id })
  },

  load: async () => {
    // A re-read of a list already on screen keeps it there — only the first read is 'loading'
    // (stale-while-revalidate, UI Tier C7, J8-F18): every page asks on mount, and each used to
    // blank its project list or gate its Register button for a round trip it had already paid.
    // Concurrent asks (the top bar and the page at once) share one request through the cache.
    set((s) => ({ loading: true, status: s.status === 'ready' ? 'ready' : 'loading', error: null, loadError: null }))
    try {
      const projects = await queryClient.fetchQuery({ ...queries.projects(), staleTime: 0 })
      set({ projects, loading: false, status: 'ready' })
      // A persisted selection pointing at a deleted (or other-tenant) project would
      // silently gate every project-scoped page on nothing — drop it instead.
      const active = get().activeProjectId
      if (active && !projects.some((p) => p.id === active)) {
        get().setActiveProject(null)
      }
      // Each project has a schema of its own, so the schema pages and the workbench read the
      // active project's. Someone in exactly one project has nothing to choose: it is theirs.
      // The demo tour narrates its first project; the second is there to show a project the
      // visitor only reads, and should not make them choose before the tour can start.
      if (!get().activeProjectId && projects.length > 0 && (projects.length === 1 || isDemoUser())) {
        get().setActiveProject(projects[0].id)
      }
      return { ok: true }
    } catch (e: unknown) {
      set({ error: errorDetail(e, 'Failed to load projects'), loadError: e, loading: false, status: 'error' })
      return { ok: false, error: e }
    }
  },

  create: async (name, description, color, privacy) => {
    set({ error: null })
    try {
      const project = await api.createProject(name, description, color, privacy)
      set({ projects: [...get().projects, project] })
      queryClient.setQueryData(queryKeys.projects, get().projects)
      get().setActiveProject(project.id)
      return project
    } catch (e: unknown) {
      set({ error: errorDetail(e, 'Failed to create project') })
      // No definite answer (the connection dropped, the page stopped waiting, a server fault):
      // the project may exist all the same. The server refuses no name, so a second try would
      // make a second project that cannot be deleted. Read the list again, quietly, so the form
      // can say the name is already there; a failed re-read leaves the list as it was.
      if (mayStillBeRunning(e) || ['network', 'timeout', 'server'].includes(errorKind(e) ?? '')) {
        void queryClient.fetchQuery({ ...queries.projects(), staleTime: 0 })
          .then((projects) => set({ projects }))
          .catch(() => undefined)
      }
      throw e
    }
  },
}))

// A change refused for want of a role means the role this list carries is stale (another tab, an
// admin changed it): read the list again so every page disables what the server now refuses.
// A list never read has nothing stale to replace.
onServerChange((change) => {
  if (change === 'role' && useProjectsStore.getState().status !== 'idle') void useProjectsStore.getState().load()
})

/**
 * The project a chooser should preselect: the active one when it is still in the list, else the
 * first. Every chooser used `projects[0]`, so a user who had just created `health-records` found
 * `papers` preselected and misfiled a source with one click (J1-F9).
 */
export function preferredProjectId(projects: Project[], activeProjectId: string | null): string {
  if (activeProjectId && projects.some((p) => p.id === activeProjectId)) return activeProjectId
  return projects[0]?.id ?? ''
}

/**
 * The active project, for a page that reads one project's schema (versions, classes). With none
 * chosen yet, the list is read once: loading it chooses the only project of someone in one.
 */
export function useActiveProjectId(): string | null {
  const activeProjectId = useProjectsStore((s) => s.activeProjectId)
  const status = useProjectsStore((s) => s.status)
  const load = useProjectsStore((s) => s.load)
  useEffect(() => {
    if (!activeProjectId && status === 'idle') void load()
  }, [activeProjectId, status, load])
  return activeProjectId
}

/**
 * Where a page that reads one project's schema stands. `none` and `unchosen` are answers, not
 * waits: a page that showed "loading" for them never stopped loading, because no catalog is read
 * until a project is chosen and a person with no project, or with several, has none chosen.
 */
export type SchemaProject =
  | { state: 'chosen'; projectId: string }
  | { state: 'loading' }
  | { state: 'error' }
  /** The person can read no project: there is no schema to read until one is created. */
  | { state: 'none' }
  /** The person reads several projects and has chosen none. */
  | { state: 'unchosen' }

export function useSchemaProject(): SchemaProject {
  const projectId = useActiveProjectId()
  const status = useProjectsStore((s) => s.status)
  const count = useProjectsStore((s) => s.projects.length)
  if (projectId) return { state: 'chosen', projectId }
  if (status === 'error') return { state: 'error' }
  if (status !== 'ready') return { state: 'loading' }
  return count === 0 ? { state: 'none' } : { state: 'unchosen' }
}

/** What a page that reads one project's schema says, and a Run is refused with, when none is chosen. */
export const CHOOSE_PROJECT_SENTENCE = 'Choose a project: each project has a schema of its own.'

/** What a Run answers for a person who can read no project: no server can be asked which schema. */
export const NO_PROJECT_SENTENCE =
  'You have no project yet. Create one on Projects first: each project has a schema of its own, and a query runs over one project’s schema.'

export default useProjectsStore

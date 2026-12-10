import type { DashboardSummary, ProjectSchema } from '@/services/types'

/** Where a step's link goes; `state` rides along as router state (e.g. open the create dialog). */
export interface StepLink {
  label: string
  to: string
  state?: Record<string, unknown>
}

export interface OrientationStep {
  key: 'project' | 'repository' | 'dataset' | 'enrol' | 'align' | 'compile' | 'promote' | 'query'
  title: string
  detail: string
  done: boolean
  link: StepLink
  /**
   * Whether the step is done inside a project — so following it makes the person's project the
   * working one first, and the page it opens has it preselected (J1-F2: "each step deep-linked
   * with the project preselected"). Only creating the first project is not.
   */
  inProject: boolean
}

export interface Orientation {
  /** Render the panel at all. */
  show: boolean
  steps: OrientationStep[]
  /** The step the one primary action belongs to; -1 when there is no step list. */
  current: number
  /** The one primary action. */
  primary: StepLink | null
  /** A sentence for what the steps cannot say (no project chosen, so no schema to describe). */
  note: string | null
}

/** The schema versions of one project from the summary; null with no project or none reported for it. */
export function projectSchemaOf(s: DashboardSummary, projectId: string | null): ProjectSchema | null {
  return projectId ? s.projectSchemas.find((p) => p.projectId === projectId) ?? null : null
}

/** What the checklist says when the person reads several projects and has chosen none. */
export const NO_PROJECT_CHOSEN_NOTE =
  'No project is chosen: each project has a schema of its own. Choose one to see whether its schema is promoted.'

/**
 * The dashboard's first-run orientation, from the server's own counts (UI audit J1-F2, J1-F3).
 *
 * The old panel was keyed on `repositories === 0 && datasets === 0`, said "step 1 of 3" whatever
 * was true, and offered "Register a repository" first — which on a fresh install ends in "Create
 * a project first". It then vanished after one empty repository with no next step, and told a
 * member on a tenant with v3 promoted that querying "unlocks after a schema is promoted".
 *
 * Now: the steps start at what an empty tenant can do (create a project), each is ticked from a
 * real count, the list stays until a schema is promoted, and a promoted schema is never
 * described as locked. C5 finished it (J1-F2 in full): the old "Align and compile" step is the
 * three the audit named — enrol, align, compile — each ticked from what the server counts
 * (`enrolledDatasets`, `acceptedAlignments`, `draftSchemaVersion`), and every step inside a
 * project says so, so the page that follows it opens on that project.
 *
 * A later step being done implies the earlier optional ones: a compiled schema needs no accepted
 * alignment (a single source folds into classes by itself), so it never leaves "Review alignments"
 * as the next thing to do.
 *
 * Each project has a schema of its own, so the compile and promote steps read `projectId`'s entry,
 * the project the person works in. With projects and none chosen, the list stays with a note that
 * says why it cannot tell whether a schema is promoted.
 */
export function orientation(s: DashboardSummary, projectId: string | null): Orientation {
  const schema = projectSchemaOf(s, projectId)
  const draft = schema?.draftSchemaVersion ?? null

  if (schema?.activeSchemaVersion != null) {
    return { show: false, steps: [], current: -1, primary: null, note: null }
  }

  const compiled = draft !== null
  const steps: OrientationStep[] = [
    {
      key: 'project',
      title: 'Create a project',
      detail: 'A project holds the sources, alignments and products you work on together.',
      done: s.projects > 0,
      link: { label: 'Create project', to: '/projects', state: { create: true } },
      inProject: false,
    },
    {
      key: 'repository',
      title: 'Connect a source',
      detail: 'Register a repository: a database, an Iceberg catalog, or a place to upload files.',
      done: s.repositories > 0 || s.datasets > 0,
      link: { label: 'Register a repository', to: '/repositories' },
      inProject: true,
    },
    {
      key: 'dataset',
      title: 'Add a dataset',
      detail: s.datasets > 0
        ? `${s.readyDatasets} of ${s.datasets} ready: Aran reads its schema when it lands.`
        : 'Upload a file or pick a table; Aran reads its schema when it lands.',
      done: s.datasets > 0,
      link: { label: 'Add datasets', to: '/datasets' },
      inProject: true,
    },
    {
      key: 'enrol',
      title: 'Enroll your datasets',
      detail: s.enrolledDatasets > 0
        ? `${s.enrolledDatasets} of ${s.datasets} enrolled in the integration model.`
        : 'Choose which datasets feed the integrated schema: in Alignments › Enroll, press “Enroll” on a dataset’s row.',
      done: s.enrolledDatasets > 0 || compiled,
      link: { label: 'Open Alignments', to: '/alignments?stage=sources' },
      inProject: true,
    },
    {
      key: 'align',
      title: 'Review alignments',
      detail: s.acceptedAlignments > 0
        ? `${s.acceptedAlignments} accepted so far.`
        : 'Aran suggests which classes and properties mean the same thing; accept the ones that do.',
      done: s.acceptedAlignments > 0 || compiled,
      link: { label: 'Review alignments', to: '/alignments?stage=review' },
      inProject: true,
    },
    {
      key: 'compile',
      title: 'Compile the schema',
      detail: 'Build one integrated schema from the accepted alignments. Queries do not change until you promote it.',
      done: compiled,
      link: { label: 'Compile in Alignments', to: '/alignments?stage=compile' },
      inProject: true,
    },
    {
      key: 'promote',
      title: draft !== null ? `Promote v${draft}` : 'Promote the schema',
      detail: 'Promoting makes the compiled schema the one every query and product reads.',
      done: false,
      // The link opens the page the promote happens on; it does not promote. A label naming the
      // act ("Promote v3") promised a tenant-wide change a click would not make (J4-F1).
      link: { label: draft !== null ? `Open Alignments to promote v${draft}` : 'Open Alignments', to: '/alignments?stage=compile' },
      inProject: true,
    },
    {
      key: 'query',
      title: 'Query and publish',
      detail: 'Query the schema in the workbench, save products, serve them over JDBC or to agents.',
      done: false,
      link: { label: 'Open the workbench', to: '/oql' },
      inProject: true,
    },
  ]
  const current = steps.findIndex((step) => !step.done)
  const unchosen = s.projects > 0 && projectId === null
  return { show: true, steps, current, primary: steps[current].link, note: unchosen ? NO_PROJECT_CHOSEN_NOTE : null }
}

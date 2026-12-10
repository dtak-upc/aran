import type { Dataset } from '@/services/types'
import { classPath, datasetPath } from '@/lib/objectPaths'

/**
 * What a dataset says about whether queries read it — the one place that words the server's
 * `reach`. Queries read only what the project's ACTIVE version holds, and a dataset held as a copy
 * from the copy that version pins: a refresh or a new upload is read once a rebuild that includes
 * it is promoted. The links go to the step that makes it live; nothing here compiles or promotes.
 *
 * Every link names its project: the Alignments page and the workbench have no project in their
 * address and read the working one, so the link makes this dataset's project the working one
 * before it navigates (as the setup checklist's links do).
 */
export interface ReachLink {
  label: string
  to: string
  projectId: string
}

export interface ReachLine {
  /** The whole sentence, as plain text. */
  text: string
  /** With `classes`: the sentence up to the class names, which are rendered as links. */
  lead?: string
  /** Links too, so each makes the dataset's project the working one: a class page reads that project. */
  classes?: ReachLink[]
  link?: ReachLink
}

type ReachSubject = Pick<Dataset, 'id' | 'bootstrapStatus' | 'accessMode' | 'pendingVersion' | 'reach'> & {
  projectId: string
}

const ALIGN_SOURCES = '/alignments?stage=sources'
export const ALIGN_COMPILE = '/alignments?stage=compile'

/** The jobs drawer's line under a finished new copy of a dataset held as a copy. */
export const NEW_COPY_NOTE = 'Queries read the new copy once the schema is rebuilt and promoted.'

/**
 * The dataset's reach line, or null when there is nothing to say: no `reach` on the payload, or,
 * in the `short` form the lists use, a state the row's status badge already speaks for.
 */
export function reachLine(dataset: ReachSubject, { short = false }: { short?: boolean } = {}): ReachLine | null {
  const reach = dataset.reach
  if (!reach) return null
  const link = (label: string, to: string): ReachLink => ({ label, to, projectId: dataset.projectId })
  const promoteOrRebuild = reach.draftVersionNumber != null
    ? link(`Promote v${reach.draftVersionNumber}`, ALIGN_COMPILE)
    : link('Rebuild the schema', ALIGN_COMPILE)
  const notYet = (full: string, l: ReachLink): ReachLine =>
    short ? { text: 'Queries do not read this yet', link: l } : { text: full, link: l }

  switch (reach.state) {
    case 'NOT_BOOTSTRAPPED': {
      if (short) return null
      const failed = dataset.bootstrapStatus === 'FAILED' || dataset.bootstrapStatus === 'CANCELLED'
      return failed
        ? { text: 'Queries do not read this: its schema could not be read.', link: link('See why', datasetPath(dataset.id, 'history')) }
        : { text: 'Queries do not read this yet: its schema is still being read.' }
    }
    case 'NOT_ENROLLED':
      return notYet('Queries do not read this yet.', link('Enroll it in the model', ALIGN_SOURCES))
    case 'NOT_COMPILED':
      return notYet('Queries do not read this yet: it is enrolled but not compiled.', link('Rebuild the schema', ALIGN_COMPILE))
    case 'IN_DRAFT':
      return notYet(`Queries do not read this yet: it is in draft v${reach.draftVersionNumber}, which is not promoted.`,
        link(`Promote v${reach.draftVersionNumber}`, ALIGN_COMPILE))
    case 'LIVE': {
      if (short) return { text: `Queries read this · v${reach.versionNumber}` }
      const live = dataset.accessMode === 'LIVE' || dataset.accessMode === 'LIVE_WITH_COPY'
      const where = live ? `Queries read this live from its source, in v${reach.versionNumber}` : `Queries read this in v${reach.versionNumber}`
      const query = link('Query it', '/oql')
      if (reach.classes.length === 0) return { text: `${where}.`, link: query }
      return {
        text: `${where} as ${reach.classes.join(', ')}.`,
        lead: `${where} as `,
        classes: reach.classes.map((name) => link(name, classPath(name))),
        link: query,
      }
    }
    case 'LIVE_OLDER_COPY':
      return short
        ? { text: 'Queries read an earlier copy', link: promoteOrRebuild }
        : {
            text: 'Queries read an earlier copy of this. They read the newest copy once the schema is rebuilt and promoted.',
            link: promoteOrRebuild,
          }
    case 'LIVE_LEAVING':
      return short
        ? { text: `Queries still read this · v${reach.versionNumber}` }
        : {
            text: `Queries still read this in v${reach.versionNumber}, but the model no longer enrolls it: the next promoted rebuild drops it.`,
            link: link('Open the model', ALIGN_SOURCES),
          }
    case 'UNKNOWN':
      return short ? null : { text: 'Whether queries read this could not be checked.' }
  }
}

/** The facts said beside the reach line on the dataset's page: a new version held for review. */
export function reachNotes(dataset: ReachSubject): ReachLine[] {
  if (!dataset.pendingVersion) return []
  return [{
    text: 'A new version waits for your review; queries read the current copy.',
    link: { label: 'Review it', to: datasetPath(dataset.id), projectId: dataset.projectId },
  }]
}

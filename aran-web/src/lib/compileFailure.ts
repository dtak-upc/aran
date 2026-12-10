import type { Dataset, Job, ModelMapping, ModelValidation } from '@/services/types'
import { datasetPath } from './objectPaths'
import { datasetShownName } from './datasetName'
import { localName } from './iri'
import { datasetIdOf } from './reviewQueue'
import { joinRelationshipOf } from './joinDiscovery'

/** A refused rebuild — a failed compile job, or a Check that says a rebuild would fail. */
export interface CompileFailure {
  errorCode?: string | null
  message: string
  /** The ids the server named (`datasetId`, `classIri`, `mappingId`, …); absent when it named none. */
  detail?: Record<string, string> | null
}

/** What the screen already holds to name those ids: the project's datasets and the model's alignments. */
export interface CompileFailureNames {
  datasets: readonly Pick<Dataset, 'id' | 'name' | 'displayLabel'>[]
  mappings: readonly Pick<ModelMapping, 'id' | 'kind' | 'label' | 'sourceIri' | 'targetIri'>[]
}

export interface CompileFailureLink {
  label: string
  to: string
}

export interface CompileFailureView {
  sentence: string
  links: CompileFailureLink[]
}

export function compileFailureFromJob(job: Pick<Job, 'errorCode' | 'errorMessage' | 'errorDetail'>): CompileFailure {
  return { errorCode: job.errorCode, message: job.errorMessage ?? 'Integration job failed.', detail: job.errorDetail ?? null }
}

export function compileFailureFromCheck(v: Pick<ModelValidation, 'errorCode' | 'message' | 'detail'>): CompileFailure {
  return { errorCode: v.errorCode, message: v.message ?? 'The check did not say why.', detail: v.detail ?? null }
}

/** The Align stage with one accepted alignment selected and scrolled to. */
export function alignmentPath(mappingId: string): string {
  return `/alignments?stage=align&mapping=${encodeURIComponent(mappingId)}`
}

/** A dataset's Wrapper tab with one of its classes chosen. */
export function wrapperPath(datasetId: string, classIri: string): string {
  return `${datasetPath(datasetId, 'wrapper')}&class=${encodeURIComponent(classIri)}`
}

const ENROLL_PATH = '/alignments?stage=sources'

const withPeriod = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`)

/**
 * The failure in names, and the links to what fixes it. Every name comes from `names`, which the
 * screen has already read: no id is looked up again, and an id that names nothing there is shown as
 * it is. A failure whose detail lacks a key its sentence needs is said in the server's own words —
 * those always stand, so nothing is lost when a detail is missing.
 */
export function compileFailureView(failure: CompileFailure, names: CompileFailureNames): CompileFailureView {
  const d = failure.detail ?? {}
  const asIs: CompileFailureView = { sentence: failure.message, links: [] }

  const dataset = (id: string) => {
    const found = names.datasets.find((x) => x.id === id)
    if (!found) return id
    const shown = datasetShownName(found)
    return shown === found.name ? shown : `${shown} (${found.name})`
  }
  const datasetOfClass = (classIri: string) => d.datasetId ?? datasetIdOf(classIri)
  const inDataset = (classIri: string) => {
    const id = datasetOfClass(classIri)
    return id ? ` in ${dataset(id)}` : ''
  }

  switch (failure.errorCode) {
    case 'WRAPPER_STALE': {
      if (!d.datasetId || !d.classIri || !d.columns) return asIs
      return {
        sentence: `The edited wrapper of ${localName(d.classIri)} in ${dataset(d.datasetId)} reads columns its source no`
          + ` longer has: ${d.columns.split(',').join(', ')}. Edit the wrapper, then rebuild.`,
        links: [{ label: 'Edit the wrapper', to: wrapperPath(d.datasetId, d.classIri) }],
      }
    }
    case 'SOURCE_CLASS_WITHOUT_WRAPPER': {
      const datasetId = d.classIri ? datasetOfClass(d.classIri) : null
      if (!d.classIri || !d.integratedClassIri || !datasetId) return asIs
      return {
        sentence: `${localName(d.classIri)} of ${dataset(datasetId)} has columns and no wrapper, so it would add no rows to`
          + ` ${localName(d.integratedClassIri)}. Bootstrap the dataset again or give the class a wrapper, then rebuild.`,
        links: [
          { label: 'Open the dataset', to: datasetPath(datasetId) },
          { label: 'Open the wrapper', to: wrapperPath(datasetId, d.classIri) },
        ],
      }
    }
    case 'SOURCE_GRAPH_MISSING': {
      if (!d.datasetId) return asIs
      // The detail names the first dataset, the one a link can open; the sentence lists them all.
      // Unsaid, a rebuild after fixing that one is refused again for one the person never saw.
      const listed = /datasets: (\S+?)\. /.exec(failure.message)?.[1].split(',').length ?? 1
      const others = listed - 1
      return {
        sentence: others > 0
          ? `${dataset(d.datasetId)} and ${others} other ${others === 1 ? 'dataset' : 'datasets'} have no schema yet: a`
            + ' bootstrap has not finished, or it failed. Open the dataset to see which, then rebuild.'
          : `${dataset(d.datasetId)} has no schema yet: its bootstrap has not finished, or it failed. Open the dataset`
            + ' to see which, then rebuild.',
        links: [{ label: 'Open the dataset', to: datasetPath(d.datasetId) }],
      }
    }
    case 'DATASET_OF_ANOTHER_PROJECT':
      // Never a name, whatever the id resolves to: the dataset is another project's.
      return {
        sentence: 'The model enrolls a dataset that is not in this project. Remove it from the model in the Enroll stage,'
          + ' then rebuild.',
        links: [{ label: 'Open Enroll', to: ENROLL_PATH }],
      }
    case 'INVALID_ALIGNMENT': {
      if (!d.mappingId) return asIs
      const mapping = names.mappings.find((m) => m.id === d.mappingId)
      const label = mapping ? (mapping.kind === 'join' ? joinRelationshipOf(mapping.label ?? '').name : mapping.label ?? '') : ''
      const named = mapping ? `the alignment “${label}”` : `the alignment ${d.mappingId}`
      const links = mapping ? [{ label: 'Open the alignment', to: alignmentPath(mapping.id) }] : []
      if (d.classIri && d.otherClassIri && d.datasetId) {
        return {
          sentence: `${localName(d.classIri)} and ${localName(d.otherClassIri)} are both classes of ${dataset(d.datasetId)}, and`
            + ` one integrated class cannot take two classes of one dataset. Change ${named}, then rebuild.`,
          links,
        }
      }
      if (d.classIri && d.propertyIri && d.otherPropertyIri) {
        return {
          sentence: `${localName(d.propertyIri)} and ${localName(d.otherPropertyIri)} are both columns of`
            + ` ${localName(d.classIri)}${inDataset(d.classIri)}, and one integrated property cannot take two columns of one`
            + ` source class. Change ${named}, then rebuild.`,
          links,
        }
      }
      const capital = named.charAt(0).toUpperCase() + named.slice(1)
      if (d.integratedClassIri) {
        return {
          sentence: `${capital} would create the integrated class ${localName(d.integratedClassIri)}, which another`
            + ' alignment already created. Give it a different label, or align the two concepts with each other, then rebuild.',
          links,
        }
      }
      // "Invalid CLASS alignment (label): reason" — the reason, under the alignment's own name.
      const at = failure.message.indexOf('): ')
      const reason = at >= 0 ? failure.message.slice(at + 3) : failure.message
      return { sentence: `${capital} cannot be compiled: ${withPeriod(reason)}`, links }
    }
    default:
      return asIs
  }
}

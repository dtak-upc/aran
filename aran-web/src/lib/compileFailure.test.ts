import { describe, expect, it } from 'vitest'
import { compileFailureFromCheck, compileFailureFromJob, compileFailureView, type CompileFailureNames } from './compileFailure'
import { SOURCE_NS, INTEGRATION_NS } from './iri'

const DS = '11111111-1111-1111-1111-111111111111'
const VENUE = `${SOURCE_NS}${DS}/venue`
const names: CompileFailureNames = {
  datasets: [{ id: DS, name: 'venues_2024', displayLabel: 'Venues' }],
  mappings: [
    { id: 'm1', kind: 'class', label: 'Person', sourceIri: `${SOURCE_NS}${DS}/authors`, targetIri: `${SOURCE_NS}${DS}/reviewers` },
    { id: 'm2', kind: 'join', label: 'venueKey|held_at|forward', sourceIri: `${VENUE}/id`, targetIri: `${VENUE}/id` },
  ],
}

describe('compileFailureView — a refused rebuild in names, with the way to the fix', () => {
  it('says a failure with no detail exactly as the server did, with nothing to open', () => {
    const view = compileFailureView({ errorCode: 'REBUILD_REQUIRED', message: 'Integrated material changed.' }, names)
    expect(view).toEqual({ sentence: 'Integrated material changed.', links: [] })
  })

  it('names a stale wrapper’s class and dataset, and opens that class’s wrapper', () => {
    const view = compileFailureView({
      errorCode: 'WRAPPER_STALE', message: 'Dataset … venue …',
      detail: { datasetId: DS, classIri: VENUE, columns: 'city,zip' },
    }, names)
    expect(view.sentence).toBe('The edited wrapper of venue in Venues (venues_2024) reads columns its source no longer has: city, zip. Edit the wrapper, then rebuild.')
    expect(view.links).toEqual([{ label: 'Edit the wrapper', to: `/datasets/${DS}?tab=wrapper&class=${encodeURIComponent(VENUE)}` }])
  })

  it('names two classes of one dataset and opens the alignment that joined them', () => {
    const view = compileFailureView({
      errorCode: 'INVALID_ALIGNMENT', message: 'Invalid CLASS alignment (Person): …',
      detail: { mappingId: 'm1', datasetId: DS, classIri: `${SOURCE_NS}${DS}/authors`, otherClassIri: `${SOURCE_NS}${DS}/reviewers` },
    }, names)
    expect(view.sentence).toBe('authors and reviewers are both classes of Venues (venues_2024), and one integrated class cannot'
      + ' take two classes of one dataset. Change the alignment “Person”, then rebuild.')
    expect(view.links).toEqual([{ label: 'Open the alignment', to: '/alignments?stage=align&mapping=m1' }])
  })

  it('names two columns of one class, under a join’s own name', () => {
    const view = compileFailureView({
      errorCode: 'INVALID_ALIGNMENT', message: '…',
      detail: { mappingId: 'm2', classIri: VENUE, propertyIri: `${VENUE}/first_name`, otherPropertyIri: `${VENUE}/last_name` },
    }, names)
    expect(view.sentence).toBe('first_name and last_name are both columns of venue in Venues (venues_2024), and one integrated'
      + ' property cannot take two columns of one source class. Change the alignment “venueKey”, then rebuild.')
    expect(view.links.map((l) => l.to)).toEqual(['/alignments?stage=align&mapping=m2'])
  })

  it('names the integrated class a colliding label would create', () => {
    const view = compileFailureView({
      errorCode: 'INVALID_ALIGNMENT', message: '…',
      detail: { mappingId: 'm1', integratedClassIri: `${INTEGRATION_NS}Person` },
    }, names)
    expect(view.sentence).toBe('The alignment “Person” would create the integrated class Person, which another alignment already'
      + ' created. Give it a different label, or align the two concepts with each other, then rebuild.')
  })

  it('keeps any other refused alignment’s reason, under the alignment’s name', () => {
    const view = compileFailureView({
      errorCode: 'INVALID_ALIGNMENT', message: `Invalid CLASS alignment (Person): ${VENUE}/id is not an rdfs:Class`,
      detail: { mappingId: 'm1' },
    }, names)
    expect(view.sentence).toBe(`The alignment “Person” cannot be compiled: ${VENUE}/id is not an rdfs:Class.`)
    expect(view.links).toHaveLength(1)
  })

  it('shows an alignment that is no longer in the model by its id, with nothing to open', () => {
    const view = compileFailureView({
      errorCode: 'INVALID_ALIGNMENT', message: 'Invalid CLASS alignment (Gone): reason',
      detail: { mappingId: 'm-gone' },
    }, names)
    expect(view.sentence).toBe('The alignment m-gone cannot be compiled: reason.')
    expect(view.links).toEqual([])
  })

  it('names a class with columns and no wrapper, and opens the dataset and the wrapper', () => {
    const view = compileFailureView({
      errorCode: 'SOURCE_CLASS_WITHOUT_WRAPPER', message: '…',
      detail: { datasetId: DS, classIri: VENUE, integratedClassIri: `${INTEGRATION_NS}Place` },
    }, names)
    expect(view.sentence).toBe('venue of Venues (venues_2024) has columns and no wrapper, so it would add no rows to Place.'
      + ' Bootstrap the dataset again or give the class a wrapper, then rebuild.')
    expect(view.links.map((l) => l.label)).toEqual(['Open the dataset', 'Open the wrapper'])
  })

  it('names a dataset without a schema and opens it', () => {
    const view = compileFailureView({ errorCode: 'SOURCE_GRAPH_MISSING', message: '…', detail: { datasetId: DS } }, names)
    expect(view.sentence).toBe('Venues (venues_2024) has no schema yet: its bootstrap has not finished, or it failed.'
      + ' Open the dataset to see which, then rebuild.')
    expect(view.links).toEqual([{ label: 'Open the dataset', to: `/datasets/${DS}` }])
  })

  it('counts the other datasets the server listed without a schema, so a rebuild after fixing one is not a surprise', () => {
    const view = compileFailureView({ errorCode: 'SOURCE_GRAPH_MISSING',
      message: `No bootstrapped schema for datasets: ${DS},d2,d3. Run the bootstrapping operator first.`, detail: { datasetId: DS } }, names)
    expect(view.sentence).toBe('Venues (venues_2024) and 2 other datasets have no schema yet: a bootstrap has not finished,'
      + ' or it failed. Open the dataset to see which, then rebuild.')
    expect(view.links).toEqual([{ label: 'Open the dataset', to: `/datasets/${DS}` }])
  })

  it('shows a dataset it cannot name by its id', () => {
    const view = compileFailureView({ errorCode: 'SOURCE_GRAPH_MISSING', message: '…', detail: { datasetId: 'd-unknown' } }, names)
    expect(view.sentence).toMatch(/^d-unknown has no schema yet/)
  })

  it('never names a dataset of another project, and sends the person to Enroll', () => {
    const view = compileFailureView({
      errorCode: 'DATASET_OF_ANOTHER_PROJECT', message: `Dataset ${DS} is not a dataset of this project…`,
      detail: { datasetId: DS },
    }, names)
    expect(view.sentence).toBe('The model enrolls a dataset that is not in this project. Remove it from the model in the'
      + ' Enroll stage, then rebuild.')
    expect(view.sentence).not.toContain('Venues')
    expect(view.links).toEqual([{ label: 'Open Enroll', to: '/alignments?stage=sources' }])
  })

  it('says the server’s own sentence when the detail lacks a key the sentence needs', () => {
    expect(compileFailureView({ errorCode: 'WRAPPER_STALE', message: 'As the server said.', detail: { datasetId: DS } }, names))
      .toEqual({ sentence: 'As the server said.', links: [] })
  })
})

describe('reading a failure from a job and from a check', () => {
  it('takes a failed job’s code, sentence and detail', () => {
    const job = { errorCode: 'SOURCE_GRAPH_MISSING', errorMessage: 'No schema.', errorDetail: { datasetId: DS } }
    expect(compileFailureFromJob(job)).toEqual({ errorCode: 'SOURCE_GRAPH_MISSING', message: 'No schema.', detail: { datasetId: DS } })
  })

  it('says a failed job with no sentence failed', () => {
    expect(compileFailureFromJob({ errorCode: null, errorMessage: null }))
      .toEqual({ errorCode: null, message: 'Integration job failed.', detail: null })
  })

  it('takes a refused check’s code, sentence and detail', () => {
    const v = { errorCode: 'INVALID_ALIGNMENT', message: 'Refused.', detail: { mappingId: 'm1' } }
    expect(compileFailureFromCheck(v)).toEqual({ errorCode: 'INVALID_ALIGNMENT', message: 'Refused.', detail: { mappingId: 'm1' } })
  })
})

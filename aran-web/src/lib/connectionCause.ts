import type { ConnectionTestResult, RepositoryType } from '@/services/types'

/**
 * Where a failed connection test's sentence goes in the repository form.
 *
 * The server names the request fields a failure concerns (`fields`, first one first); this maps
 * them onto the form's own inputs, so the sentence sits under the field to fix instead of at the
 * foot of the dialog, where "the password was not accepted" and "nothing is listening on that port"
 * used to read the same.
 */
export interface FieldTestErrors {
  /** The inputs the failure concerns, first one first; the sentence is written under the first. */
  inputIds: string[]
  sentence: string
}

/** Each kind's request fields and the ids of the inputs that edit them. */
const INPUT_IDS: Record<RepositoryType, Record<string, string>> = {
  RELATIONAL_DB: {
    engine: 'repoEngine', host: 'repoHost', port: 'repoPort', database: 'repoDatabase',
    schema: 'repoSchema', username: 'repoUsername', password: 'repoPassword',
  },
  OBJECT_STORAGE: {
    provider: 'repoProvider', endpoint: 'repoEndpoint', bucketName: 'repoBucket',
    accessKey: 'repoAccess', secretKey: 'repoSecret', region: 'repoRegion',
  },
  ICEBERG_REST: {
    catalogUri: 'repoCatalogUri', warehouse: 'repoWarehouse', token: 'repoCatalogToken',
    provider: 'repoIceProvider', endpoint: 'repoIceEndpoint', accessKey: 'repoIceAccess',
    secretKey: 'repoIceSecret', region: 'repoIceRegion',
  },
  SINGER_TAP: { tapId: 'repoTap' },
  FILE_SYSTEM: {},
}

function inputIdOf(type: RepositoryType, field: string): string | null {
  if (type === 'SINGER_TAP' && field.startsWith('config.')) {
    return `repoTapConfig-${field.slice('config.'.length)}`
  }
  return INPUT_IDS[type][field] ?? null
}

/**
 * The inputs a failed test names, or null when it names none this form has — then the sentence
 * stays where it always was, at the foot of the dialog.
 */
export function fieldTestErrors(type: RepositoryType, result: ConnectionTestResult): FieldTestErrors | null {
  if (result.success) return null
  const inputIds = (result.fields ?? [])
    .map((field) => inputIdOf(type, field))
    .filter((id): id is string => id !== null)
  return inputIds.length ? { inputIds, sentence: result.message } : null
}

/** The id of the sentence written under an input. */
export function testErrorId(inputId: string): string {
  return `${inputId}-test-error`
}

/** What an input carries when a failed test names it: invalid, described by the sentence. */
export function testErrorProps(
  inputId: string,
  errors: FieldTestErrors | null | undefined,
): { 'aria-invalid'?: true; 'aria-describedby'?: string } {
  return errors?.inputIds.includes(inputId)
    ? { 'aria-invalid': true, 'aria-describedby': testErrorId(errors.inputIds[0]) }
    : {}
}

import { describe, expect, it } from 'vitest'
import { fieldTestErrors, testErrorProps } from './connectionCause'
import type { ConnectionTestResult } from '@/services/types'

const failed = (fields: string[] | undefined, message = 'The sentence.'): ConnectionTestResult => ({
  success: false, message, details: null, testedAt: '2026-12-09T20:00:00Z', cause: 'AUTHENTICATION', fields,
})

describe('fieldTestErrors', () => {
  it('places a failure on the inputs of the fields it names, first one first', () => {
    expect(fieldTestErrors('RELATIONAL_DB', failed(['username', 'password']))).toEqual({
      inputIds: ['repoUsername', 'repoPassword'], sentence: 'The sentence.',
    })
  })

  it('maps one field name to each kind\'s own input', () => {
    expect(fieldTestErrors('OBJECT_STORAGE', failed(['endpoint']))?.inputIds).toEqual(['repoEndpoint'])
    expect(fieldTestErrors('ICEBERG_REST', failed(['endpoint']))?.inputIds).toEqual(['repoIceEndpoint'])
    expect(fieldTestErrors('ICEBERG_REST', failed(['token', 'warehouse']))?.inputIds)
      .toEqual(['repoCatalogToken', 'repoWarehouse'])
    expect(fieldTestErrors('SINGER_TAP', failed(['config.api_key']))?.inputIds).toEqual(['repoTapConfig-api_key'])
  })

  it('names no input for a pass, a failure with no field, an older server\'s answer, or a field the form lacks', () => {
    expect(fieldTestErrors('RELATIONAL_DB', { ...failed(['host']), success: true })).toBeNull()
    expect(fieldTestErrors('RELATIONAL_DB', failed([]))).toBeNull()
    expect(fieldTestErrors('RELATIONAL_DB', failed(undefined))).toBeNull()
    expect(fieldTestErrors('RELATIONAL_DB', failed(['catalogUri']))).toBeNull()
  })
})

describe('testErrorProps', () => {
  it('marks every named input invalid, each described by the one sentence under the first', () => {
    const errors = fieldTestErrors('RELATIONAL_DB', failed(['port', 'host']))
    expect(testErrorProps('repoHost', errors)).toEqual({
      'aria-invalid': true, 'aria-describedby': 'repoPort-test-error',
    })
    expect(testErrorProps('repoDatabase', errors)).toEqual({})
    expect(testErrorProps('repoHost', null)).toEqual({})
  })
})

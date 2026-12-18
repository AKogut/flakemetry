import { describe, expect, it } from 'vitest'

import { refuse } from '../form-state'

const form = (entries: [string, string | Blob][]): FormData => {
  const data = new FormData()
  for (const [name, value] of entries) data.append(name, value)
  return data
}

describe('refuse', () => {
  it('hands back every value of the form, also the ones that share a name', () => {
    expect(
      refuse(
        form([
          ['target', 'http://example.com'],
          ['scopes', 'ingest'],
          ['scopes', 'read'],
          ['note', ''],
        ]),
        'No.',
      ),
    ).toEqual({
      error: 'No.',
      values: { target: ['http://example.com'], scopes: ['ingest', 'read'], note: [''] },
    })
  })

  it('leaves out the fields of the framework and files', () => {
    const { values } = refuse(
      form([
        ['$ACTION_REF_1', ''],
        ['$ACTION_1:0', '{"id":"60"}'],
        ['$ACTION_KEY', 'k1'],
        ['upload', new Blob(['x'])],
        ['name', 'QA'],
      ]),
      'No.',
    )

    expect(values).toEqual({ name: ['QA'] })
  })
})

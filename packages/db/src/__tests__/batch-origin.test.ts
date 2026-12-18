import { describe, expect, it } from 'vitest'

import { batchOrigin } from '../batch-origin'

const NOTHING = {
  commitSha: null,
  ciRunId: null,
  shardIndex: null,
  shardTotal: null,
  variant: null,
}

describe('batchOrigin', () => {
  it('reads the commit, the CI run, the shard and the variant of a batch', () => {
    const resource = {
      serviceName: 'web',
      commitSha: 'abc1234',
      branch: 'main',
      ciRunId: '9001',
      shardIndex: 2,
      shardTotal: 4,
      variant: 'webkit',
    }

    expect(batchOrigin({ resource })).toEqual({
      commitSha: 'abc1234',
      ciRunId: '9001',
      shardIndex: 2,
      shardTotal: 4,
      variant: 'webkit',
    })
  })

  it.each([undefined, null, 'text', {}, { resource: null }, { resource: { commitSha: 7 } }])(
    'stores nothing for %j',
    (payload) => {
      expect(batchOrigin(payload)).toEqual(NOTHING)
    },
  )

  it.each([0, -1, 1.5, 2 ** 31, '2'])('does not store %j as a shard', (shardIndex) => {
    expect(batchOrigin({ resource: { shardIndex } }).shardIndex).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'

import { renderPrComment, type RunSummary } from '../summary'

const summary = (title: string, filePath: string): RunSummary => ({
  commitSha: 'deadbeefcafe',
  branch: 'feature',
  prNumber: 7,
  runStatus: 'failed',
  failed: 1,
  flaky: 0,
  progress: {
    complete: true,
    waiting: false,
    queuedBatches: 0,
    failedBatches: 0,
    missingShards: [],
    reason: null,
  },
  tests: [
    {
      testIdentityId: 't1',
      filePath,
      suite: 's',
      title,
      variant: null,
      status: 'fail',
      errorMessage: null,
      score: 0.4,
      quarantined: false,
      topReason: 'retried \\| passed',
      knownIssueRef: null,
    },
  ],
})

describe('renderPrComment', () => {
  it('keeps a backslash in a test title from opening a cell', () => {
    const md = renderPrComment(summary('splits on a\\|b', 'tests\\login.spec.ts'))
    const row = md.split('\n').find((line) => line.includes('splits on'))
    expect(row).toContain('splits on a\\\\\\|b')
    expect(row).toContain('`tests/login.spec.ts`')
    expect(md).toContain('<sub>Why: retried \\\\\\| passed</sub>')
  })
})

describe('renderPrComment of an incomplete commit', () => {
  it('says what is missing and does not call the commit clean', () => {
    const comment = renderPrComment({
      ...summary('boom', 'a.spec.ts'),
      failed: 0,
      tests: [],
      progress: {
        complete: false,
        waiting: true,
        queuedBatches: 0,
        failedBatches: 0,
        missingShards: [{ variant: null, total: 2, missing: [2], missingCount: 1 }],
        reason: 'shard 2 of 2 has not arrived',
      },
    })

    expect(comment).toContain('⏳ **Incomplete:** shard 2 of 2 has not arrived.')
    expect(comment).toContain('No flaky or failing tests so far in')
  })
})

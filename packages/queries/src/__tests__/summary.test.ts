import { describe, expect, it } from 'vitest'

import { renderPrComment, type RunSummary } from '../summary'

const summary = (title: string, filePath: string): RunSummary => ({
  commitSha: 'deadbeefcafe',
  branch: 'feature',
  prNumber: 7,
  runStatus: 'failed',
  failed: 1,
  flaky: 0,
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

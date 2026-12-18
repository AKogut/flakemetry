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

  it.each([
    ['@smoke logs in', '`@smoke logs in`'],
    ['[Open](https://example.com)', '`[Open](https://example.com)`'],
    ['shows <b>bold</b>\n#12', '`shows <b>bold</b> #12`'],
    ['matches \\d+ | \\w+', '`matches \\d+ \\| \\w+`'],
    ['opens `cart`', '`opens cart`'],
  ])('shows the name %s as it is written', (title, code) => {
    const md = renderPrComment(summary(title, 'a`b.spec.ts'))

    expect(md.split('\n').find((line) => line.startsWith('| `'))).toBe(
      `| \`ab.spec.ts\` › ${code} | failed | 0.40 |`,
    )
  })

  it('keeps a branch in one piece', () => {
    const named = { ...summary('logs in', 'a.spec.ts'), branch: 'a`@smoke`' }

    expect(renderPrComment(named)).toContain('on `a@smoke` —')
    expect(renderPrComment({ ...named, tests: [] })).toContain('on `a@smoke`.')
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

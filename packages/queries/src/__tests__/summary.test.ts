import type { RunSummary } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import { renderPrComment } from '../summary'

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
      params: null,
      status: 'fail',
      errorMessage: null,
      firstErrorMessage: null,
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

  it('tells the cases of a parametrised test apart', () => {
    const run = summary('test_login', 'test_login.py')
    const [test] = run.tests
    run.tests = ['firefox', 'webkit'].map((browser) => ({ ...test!, params: { browser } }))

    expect(
      renderPrComment(run)
        .split('\n')
        .filter((line) => line.startsWith('| `')),
    ).toEqual([
      '| `test_login.py` › `test_login · browser="firefox"` | failed | 0.40 |',
      '| `test_login.py` › `test_login · browser="webkit"` | failed | 0.40 |',
    ])
  })

  it('keeps a branch in one piece', () => {
    const named = { ...summary('logs in', 'a.spec.ts'), branch: 'a`@smoke`' }

    expect(renderPrComment(named)).toContain('on `a@smoke` —')
    expect(renderPrComment({ ...named, tests: [] })).toContain('on `a@smoke`.')
  })
})

describe('renderPrComment with errors', () => {
  const rowOf = (test: Partial<RunSummary['tests'][number]>): string | undefined => {
    const run = summary('pays', 'cart.spec.ts')
    run.tests = [{ ...run.tests[0]!, ...test }]
    return renderPrComment(run)
      .split('\n')
      .find((line) => line.startsWith('| `'))
  }

  it('says why the first try of a flaky test failed', () => {
    expect(
      rowOf({
        status: 'flaky',
        errorMessage: 'order 17 already exists',
        firstErrorMessage: 'answer was 503',
      }),
    ).toBe('| `cart.spec.ts` › `pays`<br>`answer was 503` | flaked | 0.40 |')
  })

  it('shows the last error of a failed test, and the first when it is another one', () => {
    expect(
      rowOf({ errorMessage: 'order 17 already exists', firstErrorMessage: 'answer was 503' }),
    ).toBe(
      '| `cart.spec.ts` › `pays`<br>`order 17 already exists`<br>first try: `answer was 503` | failed | 0.40 |',
    )
    expect(
      rowOf({
        errorMessage: 'no answer after 5004 ms',
        firstErrorMessage: 'no answer after 5001 ms',
      }),
    ).toBe('| `cart.spec.ts` › `pays`<br>`no answer after 5004 ms` | failed | 0.40 |')
  })

  it('shows the error there is when the last try has none', () => {
    expect(rowOf({ errorMessage: null, firstErrorMessage: 'answer was 503' })).toBe(
      '| `cart.spec.ts` › `pays`<br>`answer was 503` | failed | 0.40 |',
    )
    expect(rowOf({ errorMessage: ' \n ', firstErrorMessage: null })).toBe(
      '| `cart.spec.ts` › `pays` | failed | 0.40 |',
    )
  })

  it('keeps an error on one line, without colours and secrets', () => {
    const token = `ghp_${'a1B2'.repeat(9)}`
    const row = rowOf({
      errorMessage: `\n\u001b[31mexpected\u001b[39m   200, sent ${token}\n    at cart.spec.ts:3`,
      firstErrorMessage: null,
    })

    expect(row).toContain('<br>`expected 200, sent ')
    expect(row).not.toContain(token)
    expect(row).not.toContain('at cart.spec.ts')
  })

  it('lets nothing in an error work as Markdown', () => {
    expect(
      rowOf({
        errorMessage: '`</td> | @everyone [x](https://example.com) <!-- a --> ` \\| #1',
        firstErrorMessage: null,
      }),
    ).toBe(
      '| `cart.spec.ts` › `pays`<br>`</td> \\| @everyone [x](https://example.com) <!-- a --> \\\\\\| #1` | failed | 0.40 |',
    )
  })

  it('cuts a long error between characters', () => {
    const row = rowOf({ errorMessage: '😀'.repeat(300), firstErrorMessage: null })

    expect(row).toContain(`\`${'😀'.repeat(199)}…\``)
  })
})

describe('renderPrComment of an outage', () => {
  const LIMIT_OF_GITHUB = 65_536

  const outage = (count: number, lengthOfTitle = 80): RunSummary => {
    const one = summary('', 'a.spec.ts')
    return {
      ...one,
      failed: count,
      tests: Array.from({ length: count }, (_, index) => ({
        ...one.tests[0]!,
        testIdentityId: `t${index}`,
        title: `${index}`.padEnd(lengthOfTitle, '-'),
      })),
    }
  }

  const rowsOf = (comment: string): string[] =>
    comment.split('\n').filter((line) => line.startsWith('| `'))

  it('lists every test while they fit', () => {
    const comment = renderPrComment(outage(400))

    expect(rowsOf(comment)).toHaveLength(400)
    expect(comment).not.toContain('not listed')
  })

  it('fits in one comment and counts the tests it does not list', () => {
    const comment = renderPrComment(outage(2000))
    const listed = rowsOf(comment).length

    expect(comment.length).toBeLessThanOrEqual(LIMIT_OF_GITHUB)
    expect(comment.length).toBeGreaterThan(LIMIT_OF_GITHUB - 200)
    expect(comment).toContain('**2000 failed**')
    expect(comment).toContain(`\n\n**${2000 - listed} more tests are not listed**`)
    expect(comment).toContain('<sub>Why: ')
    expect(comment.startsWith('<!-- flakemetry:pr-comment -->')).toBe(true)
    expect(rowsOf(comment)[0]).toContain('`0---')
  })

  it('leaves out errors before it leaves out a test', () => {
    const run = outage(400)
    for (const test of run.tests) test.errorMessage = 'x'.repeat(150)
    const comment = renderPrComment(run)
    const withError = rowsOf(comment).filter((row) => row.includes('<br>')).length

    expect(comment.length).toBeLessThanOrEqual(LIMIT_OF_GITHUB)
    expect(comment.length).toBeGreaterThan(LIMIT_OF_GITHUB - 200)
    expect(rowsOf(comment)).toHaveLength(400)
    expect(comment).not.toContain('not listed')
    expect(withError).toBeGreaterThan(0)
    expect(withError).toBeLessThan(400)
    expect(rowsOf(comment)[0]).toContain('<br>`xxx')
  })

  it('uses the whole room of a comment, and not one character more', () => {
    const [short, long] = [1, 2].map((length) => renderPrComment(outage(1, length)).length)
    const perCharacter = long! - short!
    const longest = (LIMIT_OF_GITHUB - short!) / perCharacter + 1

    expect(renderPrComment(outage(1, longest))).toHaveLength(LIMIT_OF_GITHUB)
    expect(renderPrComment(outage(1, longest + 1))).toContain('**1 more test is not listed**')
  })

  it('leaves out only the test whose name is too long', () => {
    const three = outage(3)
    three.tests[1]!.title = 'x'.repeat(100_000)
    const comment = renderPrComment(three)

    expect(rowsOf(comment)).toHaveLength(2)
    expect(comment).toContain('**1 more test is not listed**')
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

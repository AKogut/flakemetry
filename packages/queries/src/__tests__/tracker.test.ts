import { describe, expect, it } from 'vitest'

import {
  planTrackerSync,
  renderTrackerIssue,
  TRACKER_MARKER,
  type TrackerCandidate,
  type TrackerCause,
  trackerTestMarker,
} from '../tracker'

const NOW = new Date('2026-08-05T12:00:00Z')
const POLICY = { afterDays: 3, recoveryDays: 7 }

const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)

const candidate = (over: Partial<TrackerCandidate> = {}): TrackerCandidate => ({
  testIdentityId: 'test-1',
  title: 'logs in',
  params: null,
  suite: 'auth',
  filePath: 'e2e/login.spec.ts',
  score: 0.86,
  flaky: true,
  flakySince: daysAgo(5),
  stableSince: null,
  latestFailureId: null,
  rcaReportId: null,
  issue: null,
  ...over,
})

describe('planTrackerSync', () => {
  it('opens one issue for a flake that has persisted past the policy', () => {
    const actions = planTrackerSync([candidate()], POLICY, NOW)

    expect(actions).toHaveLength(1)
    expect(actions[0]?.kind).toBe('open')
  })

  it('waits out the policy before filing', () => {
    // A test that flakes once on a bad afternoon should not earn a ticket.
    const actions = planTrackerSync([candidate({ flakySince: daysAgo(1) })], POLICY, NOW)

    expect(actions).toEqual([])
  })

  it('never files a second issue for a test that already has one', () => {
    const actions = planTrackerSync(
      [
        candidate({
          issue: {
            externalId: '7',
            url: 'u',
            state: 'open',
            lastScore: 0.86,
            lastRcaReportId: null,
          },
        }),
      ],
      POLICY,
      NOW,
    )

    // Duplicate tickets for one flake are the failure mode people actually notice.
    expect(actions).toEqual([])
  })

  it('reopens the same issue instead of filing a new one when a flake returns', () => {
    const actions = planTrackerSync(
      [
        candidate({
          issue: {
            externalId: '7',
            url: 'u',
            state: 'closed',
            lastScore: 0.4,
            lastRcaReportId: null,
          },
        }),
      ],
      POLICY,
      NOW,
    )

    expect(actions[0]?.kind).toBe('reopen')
    expect(actions[0]).toMatchObject({ externalId: '7' })
  })

  it('closes the issue once the test has stayed stable long enough', () => {
    const actions = planTrackerSync(
      [
        candidate({
          flaky: false,
          flakySince: null,
          stableSince: daysAgo(8),
          issue: {
            externalId: '7',
            url: 'u',
            state: 'open',
            lastScore: 0.86,
            lastRcaReportId: null,
          },
        }),
      ],
      POLICY,
      NOW,
    )

    expect(actions[0]?.kind).toBe('close')
  })

  it('does not close on the first good day', () => {
    const actions = planTrackerSync(
      [
        candidate({
          flaky: false,
          flakySince: null,
          stableSince: daysAgo(2),
          issue: {
            externalId: '7',
            url: 'u',
            state: 'open',
            lastScore: 0.86,
            lastRcaReportId: null,
          },
        }),
      ],
      POLICY,
      NOW,
    )

    expect(actions).toEqual([])
  })

  it('leaves an already closed issue alone', () => {
    const actions = planTrackerSync(
      [
        candidate({
          flaky: false,
          flakySince: null,
          stableSince: daysAgo(30),
          issue: {
            externalId: '7',
            url: 'u',
            state: 'closed',
            lastScore: 0.2,
            lastRcaReportId: null,
          },
        }),
      ],
      POLICY,
      NOW,
    )

    expect(actions).toEqual([])
  })

  it('comments only when the score has actually moved', () => {
    const still = planTrackerSync(
      [
        candidate({
          score: 0.87,
          issue: {
            externalId: '7',
            url: 'u',
            state: 'open',
            lastScore: 0.86,
            lastRcaReportId: null,
          },
        }),
      ],
      POLICY,
      NOW,
    )
    const moved = planTrackerSync(
      [
        candidate({
          score: 0.6,
          issue: {
            externalId: '7',
            url: 'u',
            state: 'open',
            lastScore: 0.86,
            lastRcaReportId: null,
          },
        }),
      ],
      POLICY,
      NOW,
    )

    // An hourly sweep that comments every pass turns the issue into a firehose nobody reads.
    expect(still).toEqual([])
    expect(moved[0]?.kind).toBe('update')
  })

  it('updates an open issue that shows no analysis once one is found', () => {
    const issue = (lastRcaReportId: string | null) => ({
      externalId: '7',
      url: 'u',
      state: 'open',
      lastScore: 0.86,
      lastRcaReportId,
    })

    const found = planTrackerSync(
      [candidate({ rcaReportId: 'report-1', issue: issue(null) })],
      POLICY,
      NOW,
    )
    const none = planTrackerSync(
      [candidate({ rcaReportId: null, issue: issue(null) })],
      POLICY,
      NOW,
    )
    const shown = planTrackerSync(
      [candidate({ rcaReportId: 'report-1', issue: issue('report-1') })],
      POLICY,
      NOW,
    )
    const gone = planTrackerSync(
      [candidate({ rcaReportId: null, issue: issue('report-1') })],
      POLICY,
      NOW,
    )

    expect(found[0]?.kind).toBe('update')
    expect(none).toEqual([])
    expect(shown).toEqual([])
    expect(gone).toEqual([])
  })

  it('waits for the score to move before replacing an analysis the issue already shows', () => {
    const showing = (lastRcaReportId: string, lastScore: number) => ({
      externalId: '7',
      url: 'u',
      state: 'open',
      lastScore,
      lastRcaReportId,
    })

    const replaced = planTrackerSync(
      [candidate({ rcaReportId: 'report-2', issue: showing('report-1', 0.86) })],
      POLICY,
      NOW,
    )
    const replacedAndMoved = planTrackerSync(
      [candidate({ rcaReportId: 'report-2', issue: showing('report-1', 0.6) })],
      POLICY,
      NOW,
    )

    expect(replaced).toEqual([])
    expect(replacedAndMoved[0]?.kind).toBe('update')
  })

  it('puts the updates last, so a busy project still closes and files its issues', () => {
    const issue = (state: string, lastScore: number) => ({
      externalId: '7',
      url: 'u',
      state,
      lastScore,
      lastRcaReportId: null,
    })
    const actions = planTrackerSync(
      [
        candidate({ testIdentityId: 'moved', issue: issue('open', 0.1) }),
        candidate({ testIdentityId: 'new' }),
        candidate({ testIdentityId: 'back', issue: issue('closed', 0.1) }),
        candidate({
          testIdentityId: 'recovered',
          flaky: false,
          flakySince: null,
          stableSince: daysAgo(9),
          issue: issue('open', 0.9),
        }),
      ],
      POLICY,
      NOW,
    )

    expect(
      actions.map(({ kind, candidate: { testIdentityId } }) => [kind, testIdentityId]),
    ).toEqual([
      ['close', 'recovered'],
      ['reopen', 'back'],
      ['open', 'new'],
      ['update', 'moved'],
    ])
  })

  it('ignores a test that is flaky but has no recorded spell', () => {
    const actions = planTrackerSync([candidate({ flakySince: null })], POLICY, NOW)

    expect(actions).toEqual([])
  })
})

describe('renderTrackerIssue', () => {
  const evidence = {
    reasonCodes: [{ code: 'PASS_ON_RERUN', message: 'passed on rerun in 85% of retried runs' }],
    owners: ['@acme/web'],
    topError: 'Timeout 30000ms exceeded',
    cause: {
      reportId: 'report-1',
      summary: 'The login button is clicked before hydration finishes.',
      failureStartedAt: daysAgo(1),
      writtenFor: null,
      knownIssue: null,
    },
    history: [
      { day: new Date('2026-08-04'), flaky: 1, total: 4 },
      { day: new Date('2026-08-05'), flaky: 3, total: 4 },
    ],
    dashboardUrl: 'https://flakemetry.example/projects/p/tests/t',
  }

  it('carries the evidence rather than only a link to it', () => {
    const body = renderTrackerIssue(candidate(), evidence)

    // Whoever picks the ticket up should not need a dashboard account to know what it is.
    expect(body).toContain('PASS_ON_RERUN')
    expect(body).toContain('Timeout 30000ms exceeded')
    expect(body).toContain('hydration')
    expect(body).toContain('@acme/web')
    expect(body).toContain('0.86')
    expect(body).toContain(evidence.dashboardUrl)
  })

  it('says which parameters are flaky', () => {
    const body = renderTrackerIssue(candidate({ params: { browser: 'firefox' } }), evidence)

    expect(body).toContain('**`logs in · browser="firefox"`** in `e2e/login.spec.ts`')
  })

  it('shows the names and the error of a test as they are written', () => {
    const body = renderTrackerIssue(
      {
        ...candidate(),
        title: '@smoke [Open](https://example.com)',
        suite: '@nightly a|b',
        filePath: 'e2e/`login`.spec.ts',
      },
      { ...evidence, topError: 'expected\n```\n@smoke\n````\nto be shown' },
    )

    expect(body).toContain(
      '**`@smoke [Open](https://example.com)`** in ``e2e/`login`.spec.ts`` has been flaky',
    )
    expect(body).toContain('| Suite | `@nightly a\\|b` |')
    expect(body).toContain('\n`````\nexpected\n```\n@smoke\n````\nto be shown\n`````\n')
  })

  it('names the owners so that the tracker tells them, and shows any other text as written', () => {
    const owners = [
      ...['@acme/web', '@jo-doe', '@@maintainer', '@group/sub.group/team_a', 'qa+web@acme.com'],
      ...['[docs](https://example.com)', '<b>x</b>', 'a|b', '@acme/web[x](https://example.com)'],
    ]

    expect(renderTrackerIssue(candidate(), { ...evidence, owners })).toContain(
      '| Owner | @acme/web, @jo-doe, @@maintainer, @group/sub.group/team_a, qa+web@acme.com, ' +
        '`[docs](https://example.com)`, `<b>x</b>`, `a\\|b`, `@acme/web[x](https://example.com)` |',
    )
  })

  it('carries a marker so the issue can be recognised later', () => {
    expect(renderTrackerIssue(candidate(), evidence)).toContain(TRACKER_MARKER)
  })

  it('names the test in a marker of its own', () => {
    const body = renderTrackerIssue(candidate({ testIdentityId: 'test-7' }), evidence)
    expect(body).toContain(trackerTestMarker('test-7'))
    expect(body).not.toContain(trackerTestMarker('test-70'))
  })

  it('renders without optional evidence', () => {
    const body = renderTrackerIssue(candidate(), {
      reasonCodes: [],
      owners: [],
      topError: null,
      cause: null,
      history: [],
      dashboardUrl: null,
    })

    expect(body).toContain('logs in')
    expect(body).not.toContain('Suggested cause')
    expect(body).not.toContain('undefined')
    expect(body).not.toContain('null')
  })

  const causeOf = (over: Partial<TrackerCause>) => ({
    ...evidence,
    cause: { ...evidence.cause, ...over },
  })

  it('says a cause came from a language model when it did', () => {
    const body = renderTrackerIssue(candidate(), evidence)

    expect(body).toContain(
      '### Suggested cause\n\n```\nThe login button is clicked before hydration finishes.\n```\n\nGenerated by a language model. Treat it as a lead, not a verdict.',
    )
    expect(body).not.toContain('Written for')
  })

  it('shows the words of a model as text, and not as Markdown', () => {
    const summary = [
      'Ask @octocat, see #12 and [the log](https://example.com) ![](https://example.com/x.png).',
      '/close',
      '```',
      `<b>The page</b> ${'is slow and '.repeat(20)}times out.`,
    ].join('\n')

    const body = renderTrackerIssue(candidate(), causeOf({ summary }))

    const block = /### Suggested cause\n\n(`{4,})\n([\s\S]*?)\n\1\n/.exec(body)
    expect(block?.[2]?.replace(/\s+/g, ' ')).toBe(summary.replace(/\s+/g, ' '))
    const rows = block?.[2]?.split('\n') ?? []
    expect(rows.slice(0, 3)).toEqual(summary.split('\n').slice(0, 3))
    expect(Math.max(...rows.map((row) => row.length))).toBeLessThanOrEqual(100)
    expect(body.replace(block![0], '')).not.toContain('octocat')
  })

  it('says which failure a cause was written for when it was another one', () => {
    const occurrence = (testIdentityId: string, startedAt: Date) => ({
      retained: true as const,
      executionId: 'execution-1',
      testIdentityId,
      testTitle: 'logs in with `sso`',
      startedAt,
      reachable: true,
    })

    const earlier = renderTrackerIssue(
      candidate(),
      causeOf({ writtenFor: occurrence('test-1', new Date('2026-07-31T08:17:00Z')) }),
    )
    const elsewhere = renderTrackerIssue(
      candidate(),
      causeOf({ writtenFor: occurrence('test-2', new Date('2026-07-31T08:17:00Z')) }),
    )
    const later = renderTrackerIssue(
      candidate(),
      causeOf({ writtenFor: occurrence('test-1', new Date('2026-08-05T09:30:00Z')) }),
    )

    expect(earlier).toContain(
      '### Suggested cause\n\nWritten for an earlier failure with the same error, on 2026-07-31 08:17 UTC.\n\n```\nThe login button',
    )
    expect(elsewhere).toContain(
      'Written for an earlier failure with the same error, on 2026-07-31 08:17 UTC, in another test: `` logs in with `sso` ``.',
    )
    expect(later).toContain(
      'Written for a later failure with the same error, on 2026-08-05 09:30 UTC.',
    )
  })

  it('says when the failure a cause was written for is no longer retained', () => {
    const dated = renderTrackerIssue(
      candidate(),
      causeOf({ writtenFor: { retained: false, startedAt: new Date('2026-07-20T14:30:00Z') } }),
    )
    const undated = renderTrackerIssue(
      candidate(),
      causeOf({ writtenFor: { retained: false, startedAt: null } }),
    )

    expect(dated).toContain(
      'Written for an earlier failure with the same error, on 2026-07-20 14:30 UTC. That failure is no longer retained.',
    )
    expect(undated).toContain(
      'Written for a failure with the same error that is no longer retained.',
    )
  })

  it('says an explanation taken from a known issue came from it and not from a model', () => {
    const keyed = renderTrackerIssue(candidate(), causeOf({ knownIssue: { ref: 'JIRA-42' } }))
    const linked = renderTrackerIssue(
      candidate(),
      causeOf({ knownIssue: { ref: 'https://jira.example/browse/JIRA-42' } }),
    )
    const scripted = renderTrackerIssue(
      candidate(),
      causeOf({ knownIssue: { ref: 'javascript:alert(1)' } }),
    )
    const cleared = renderTrackerIssue(candidate(), causeOf({ knownIssue: { ref: null } }))

    expect(keyed).toContain(
      "Taken from known issue `JIRA-42`, which this error's cluster is tracked as. No language model was asked about this failure.",
    )
    expect(linked).toContain('Taken from known issue <https://jira.example/browse/JIRA-42>,')
    expect(scripted).toContain('Taken from known issue `javascript:alert(1)`,')
    expect(cleared).toContain(
      "Taken from a known issue this error's cluster was tracked as. The reference has since been cleared. No language model was asked about this failure.",
    )
    for (const body of [keyed, linked, scripted, cleared]) {
      expect(body).not.toContain('Generated by a language model')
    }
  })

  it('truncates a huge error instead of posting the whole log', () => {
    const body = renderTrackerIssue(candidate(), { ...evidence, topError: 'x'.repeat(5000) })

    expect(body.length).toBeLessThan(2500)
  })
})

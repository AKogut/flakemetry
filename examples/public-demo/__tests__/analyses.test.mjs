import { describe, expect, it } from 'vitest'

import { analysedFailuresOf, oneRowPerEvent, shortCause } from '../lib/analyses.mjs'

describe('shortCause', () => {
  it('keeps the first sentence and leaves the rest to the test page', () => {
    expect(
      shortCause(
        "Another window held input focus when the app launched, so the activity window never received focus. Likely candidates are a system dialog (ANR, 'System UI isn't responding', permission prompt), the keyguard or notification shade, or a slow or overloaded emulator.",
      ),
    ).toBe(
      'Another window held input focus when the app launched, so the activity window never received focus.',
    )
  })

  it('adds the next sentences while they fit', () => {
    const cause = 'The service was down. The client gave up after a second. '
    expect(shortCause(`${cause}${'It took a long time to find out. '.repeat(6)}`)).toBe(
      'The service was down. The client gave up after a second. It took a long time to find out. ' +
        'It took a long time to find out. It took a long time to find out.',
    )
  })

  it('does not end a sentence at a file name, a number or an abbreviation', () => {
    const cause =
      'Line 1.19 of UITestCase.swift waits for an element, e.g. Save, and gives up after 2.5 s.'
    expect(shortCause(`${cause} ${'The rest is long. '.repeat(12)}`)).toMatch(
      /^Line 1\.19 of UITestCase\.swift waits for an element, e\.g\. Save, and gives up after 2\.5 s\./,
    )
  })

  it('cuts one endless sentence at a word', () => {
    const short = shortCause(`It failed because ${'the server, '.repeat(60)}`)
    expect(short.length).toBeLessThanOrEqual(241)
    expect(short).toMatch(/the server…$|, the…$/)
  })

  it('returns a short cause as it is, on one line', () => {
    expect(shortCause('The server\nwas down.')).toBe('The server was down.')
  })
})

const entryOf = (title, runId, error, tests = 1) => ({ test: { title }, runId, error, tests })

describe('oneRowPerEvent', () => {
  it('keeps the first analysis of the tests one error failed in one run', () => {
    const rows = oneRowPerEvent([
      entryOf('logs in', 'night-1', 'No window focus.', 30),
      entryOf('logs out', 'night-1', 'No window focus.', 30),
      entryOf('sorts', 'night-2', 'No window focus.', 2),
    ])
    expect(rows.map((row) => row.test.title)).toEqual(['logs in', 'sorts'])
  })

  it('puts another error of a run it has already shown after the other runs', () => {
    const rows = oneRowPerEvent([
      entryOf('logs in', 'night-1', 'No window focus.', 30),
      entryOf('sorts', 'night-1', 'No such element.', 4),
      entryOf('filters', 'night-2', 'Timed out.'),
    ])
    expect(rows.map((row) => row.test.title)).toEqual(['logs in', 'filters', 'sorts'])
  })
})

describe('analysedFailuresOf', () => {
  const failures = [
    { id: 'e1', run: 'night-1', signature: 's1', message: 'No window focus. Root: 7c9d' },
    { id: 'e2', run: 'night-1', signature: 's2', message: 'No window focus. Root: 11aa' },
    { id: 'e3', run: 'night-1', signature: 's2', message: 'No window focus. Root: 42bb' },
    { id: 'e4', run: 'night-1', signature: 's2', message: 'expected 201 to be 200' },
    { id: 'e5', run: 'night-2', signature: 's2', message: 'No window focus. Root: 7c9d' },
    { id: 'e6', run: 'night-2', signature: null, message: null },
  ]
  const reportOf = (signatureId, executionId) => ({
    signatureId,
    executionId,
    likelyCause: `The cause of ${signatureId}.`,
    confidence: 0.6,
    llmModel: 'stand-in-1',
  })
  const prismaWith = (reports) => ({
    $queryRaw: async () =>
      failures.map(({ id, signature }) => ({
        executionId: id,
        testIdentityId: `test-${id}`,
        errorSignatureId: signature,
        startedAt: new Date(0),
      })),
    testExecution: {
      findMany: async ({ where }) =>
        failures
          .filter(({ id }) => where.id.in.includes(id))
          .map(({ id, run, message }) => ({ id, runId: run, errorMessage: message })),
    },
    rcaReport: { findMany: async () => reports },
    testIdentity: {
      findUniqueOrThrow: async ({ where }) => ({ id: where.id, title: where.id, fingerprint: '' }),
    },
  })
  const projects = [{ slug: 'mobile', projectId: 'p1' }]

  it('counts the tests that failed with the error it explains, in the run it explains', async () => {
    const analysed = await analysedFailuresOf(
      prismaWith([reportOf('s1', 'e1'), reportOf('s2', 'e2')]),
      projects,
    )
    expect(analysed.map(({ test, tests, alike }) => [test.id, tests, alike])).toEqual([
      ['test-e2', 3, 2],
      ['test-e1', 3, 1],
    ])
    expect(oneRowPerEvent(analysed).map((row) => row.likelyCause)).toEqual(['The cause of s2.'])
  })

  it('does not count a test whose error only shares the signature', async () => {
    const [entry] = await analysedFailuresOf(prismaWith([reportOf('s2', 'e4')]), projects)
    expect(entry.test.id).toBe('test-e4')
    expect(entry.tests).toBe(1)
  })
})

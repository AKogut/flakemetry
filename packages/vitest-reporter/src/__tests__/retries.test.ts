import { describe, expect, it } from 'vitest'

import { mapVitestFiles, type VitestTask, type VitestTaskResult } from '../mapping'

const START = new Date('2026-07-16T10:00:00Z')
const at = (milliseconds: number): number => START.getTime() + milliseconds
const errors = (...messages: string[]) => messages.map((message) => ({ name: 'Error', message }))

const record = (...tasks: VitestTask[]) =>
  mapVitestFiles(
    [{ type: 'suite', name: 'cart.test.ts', filepath: '/repo/cart.test.ts', tasks }],
    '/repo',
    START,
  ).map(({ title, status, attempt, retryOfIndex, startedAt, durationMs, error }) =>
    [
      title,
      status,
      `${attempt} of ${retryOfIndex ?? 'none'}`,
      `+${startedAt.getTime() - START.getTime()}`,
      durationMs,
      error?.message ?? null,
    ].join(' | '),
  )

const test = (name: string, result: VitestTaskResult, rest: Partial<VitestTask> = {}) => ({
  type: 'test',
  name,
  result: { startTime: at(100), ...result },
  ...rest,
})

describe('the tries of a test in Vitest 5, which gives each one', () => {
  it('records every try with its own error, start and duration', () => {
    expect(
      record(
        test('steady', { state: 'pass', duration: 5 }),
        test('pays', {
          state: 'pass',
          duration: 130,
          retryCount: 2,
          errors: errors('501', '502'),
          attempts: [
            { state: 'fail', startTime: at(100), duration: 25, errors: errors('501') },
            { state: 'fail', startTime: at(126), duration: 42, errors: errors('502') },
            { state: 'pass', startTime: at(169), duration: 61 },
          ],
        }),
      ),
    ).toEqual([
      'steady | pass | 1 of none | +100 | 5 | ',
      'pays | fail | 1 of none | +100 | 25 | 501',
      'pays | fail | 2 of 1 | +126 | 42 | 502',
      'pays | flaky | 3 of 1 | +169 | 61 | ',
    ])
  })

  it('takes the first error of the last try when a soft assertion adds more', () => {
    expect(
      record(
        test('never pays', {
          state: 'fail',
          duration: 3,
          retryCount: 1,
          errors: errors('one 1', 'two 1', 'one 2', 'two 2'),
          attempts: [
            { state: 'fail', startTime: at(100), duration: 1, errors: errors('one 1', 'two 1') },
            { state: 'fail', startTime: at(101), duration: 2, errors: errors('one 2', 'two 2') },
          ],
        }),
      ),
    ).toEqual([
      'never pays | fail | 1 of none | +100 | 1 | one 1',
      'never pays | fail | 2 of 0 | +101 | 2 | one 2',
    ])
  })

  it('ends on the failure when one of the repeats failed', () => {
    expect(
      record(
        test('repeated', {
          state: 'fail',
          duration: 6,
          repeatCount: 2,
          errors: errors('second round'),
          attempts: [
            { state: 'pass', startTime: at(100), duration: 1 },
            { state: 'fail', startTime: at(101), duration: 2, errors: errors('second round') },
            { state: 'pass', startTime: at(103), duration: 3 },
          ],
        }),
      ),
    ).toEqual(['repeated | fail | 1 of none | +101 | 2 | second round'])
  })

  it('records a failure that no try explains', () => {
    const passed = { state: 'pass', startTime: at(100), duration: 1 }

    expect(
      record(
        test('repeated', {
          state: 'fail',
          duration: 6,
          errors: errors('after the last round'),
          attempts: [passed, passed],
        }),
      ),
    ).toEqual(['repeated | fail | 1 of none | +100 | 6 | after the last round'])
  })

  it('keeps repeats that all passed as one pass', () => {
    expect(
      record(
        test('repeated', {
          state: 'pass',
          duration: 6,
          repeatCount: 1,
          attempts: [
            { state: 'pass', startTime: at(100), duration: 2 },
            { state: 'pass', startTime: at(102), duration: 4 },
          ],
        }),
      ),
    ).toEqual(['repeated | pass | 1 of none | +100 | 6 | '])
  })
})

describe('the tries of a test in Vitest 1 to 4, which gives the errors and one duration', () => {
  it('records every try and shares the duration between them', () => {
    expect(
      record(
        test('pays', {
          state: 'pass',
          duration: 129,
          retryCount: 2,
          errors: errors('501', '502'),
        }),
        test('never pays', {
          state: 'fail',
          duration: 20,
          retryCount: 1,
          errors: errors('refused 1', 'refused 2'),
        }),
      ),
    ).toEqual([
      'pays | fail | 1 of none | +100 | 43 | 501',
      'pays | fail | 2 of 0 | +143 | 43 | 502',
      'pays | flaky | 3 of 0 | +186 | 43 | ',
      'never pays | fail | 1 of none | +100 | 10 | refused 1',
      'never pays | fail | 2 of 3 | +110 | 10 | refused 2',
    ])
  })

  it('does not guess whose error it is when a try left several', () => {
    expect(
      record(
        test('pays', {
          state: 'pass',
          duration: 40,
          retryCount: 3,
          errors: errors('one 1', 'two 1', 'one 2', 'one 3', 'two 3'),
        }),
      ),
    ).toEqual([
      'pays | fail | 1 of none | +100 | 10 | one 1',
      'pays | fail | 2 of 0 | +110 | 10 | ',
      'pays | fail | 3 of 0 | +120 | 10 | two 3',
      'pays | flaky | 4 of 0 | +130 | 10 | ',
    ])
  })

  it('keeps the first of several errors of a test that ran once', () => {
    expect(
      record(test('soft', { state: 'fail', duration: 4, errors: errors('one', 'two') })),
    ).toEqual(['soft | fail | 1 of none | +100 | 4 | one'])
  })

  it('does not read a known failure that was retried as flaky', () => {
    expect(
      record(test('known defect', { state: 'pass', duration: 4, retryCount: 1 }, { fails: true })),
    ).toEqual(['known defect | pass | 1 of none | +100 | 4 | '])
  })

  it('records a failure Vitest says nothing about', () => {
    expect(record(test('silent', { state: 'fail', duration: 4 }))).toEqual([
      'silent | fail | 1 of none | +100 | 4 | ',
    ])
  })
})

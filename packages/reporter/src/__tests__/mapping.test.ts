import type { TestStep } from '@playwright/test/reporter'
import { describe, expect, it } from 'vitest'

import { deriveSuite, mapSteps, recordedError, statusFromResult } from '../mapping'

const step = (over: Partial<TestStep> & { category: string; title: string }): TestStep =>
  ({
    startTime: new Date('2026-07-16T10:00:00Z'),
    duration: 100,
    steps: [],
    annotations: [],
    ...over,
  }) as TestStep

describe('mapSteps', () => {
  it('classifies categories into span kinds and preserves nesting', () => {
    const mapped = mapSteps([
      step({
        category: 'test.step',
        title: 'open page',
        steps: [step({ category: 'pw:api', title: 'page.goto' })],
      }),
      step({ category: 'expect', title: 'toBeVisible' }),
    ])

    expect(mapped).toHaveLength(2)
    expect(mapped[0]?.kind).toBe('step')
    expect(mapped[0]?.children?.[0]?.kind).toBe('browser')
    expect(mapped[1]?.kind).toBe('step')
  })

  it('drops attach steps and lifts step errors', () => {
    const mapped = mapSteps([
      step({ category: 'attach', title: 'screenshot' }),
      step({
        category: 'pw:api',
        title: 'click',
        error: { message: 'locator not found', stack: 'at click' },
      }),
    ])

    expect(mapped).toHaveLength(1)
    expect(mapped[0]?.status).toBe('error')
    expect(mapped[0]?.error?.message).toBe('locator not found')
  })
})

const nameOf = (title: string, subtitle?: string, category = 'pw:api'): string | undefined =>
  mapSteps([step({ category, title, subtitle })])[0]?.name

describe('the name of a step that types', () => {
  it.each([
    ['Fill "s3cret"', "getByLabel('Password')", `Fill "[hidden]" getByLabel('Password')`],
    ['Fill "say "hi" there"', "locator('#q')", `Fill "[hidden]" locator('#q')`],
    ['Fill "two\nlines"', 'the "main" field', 'Fill "[hidden]" the "main" field'],
    ['Type "123456"', "getByRole('textbox').nth(2)", `Type "[hidden]" getByRole('textbox').nth(2)`],
    ['Type "s3cret"', undefined, 'Type "[hidden]"'],
    ['Insert "s3cret"', undefined, 'Insert "[hidden]"'],
  ])('leaves out what %s holds, and says where it went', (title, subtitle, name) => {
    expect(nameOf(title, subtitle)).toBe(name)
  })

  it.each([
    [`Fill "s3cret" locator('#q')`, `Fill "[hidden]" locator('#q')`],
    [
      `Fill "a "b" c" getByRole('textbox', { name: "Pass" })`,
      `Fill "[hidden]" getByRole('textbox', { name: "Pass" })`,
    ],
    ['Fill "s3cret" the main field', 'Fill "[hidden]" the main field'],
    ['locator.fill(s3cret)', 'locator.fill([hidden])'],
    ['keyboard.type(s3cret.type(1))', 'keyboard.type([hidden])'],
    ['keyboard.insertText(s3cret)', 'keyboard.insertText([hidden])'],
    ['page.type(#q, s3cret)', 'page.type([hidden])'],
    [
      "locator.getByLabel('Password').pressSequentially(s3cret)",
      "locator.getByLabel('Password').pressSequentially([hidden])",
    ],
  ])('leaves it out of %s, as earlier versions wrote it', (title, name) => {
    expect(nameOf(title)).toBe(name)
  })

  it.each([
    ['Fill ""', "locator('#q')"],
    [`Fill "" getByRole('textbox', { name: "Pass" })`, undefined],
    ['Clear', "locator('#q')"],
    ['Click', "getByRole('button')"],
    ['Press "Enter"', undefined],
    ['Navigate to "/login"', undefined],
    ["locator.getByLabel('Password').fill()", undefined],
    ['page.fill(#q)', undefined],
    ['keyboard.type()', undefined],
  ])('keeps %s', (title, subtitle) => {
    expect(nameOf(title, subtitle)).toBe(title)
  })

  it('keeps the name a test gave to a step', () => {
    expect(nameOf('Fill "Kyiv" as the city', 'step 2', 'test.step')).toBe('Fill "Kyiv" as the city')
  })
})

describe('recordedError', () => {
  const [DIM, PLAIN] = ['\u001b[2m', '\u001b[22m']
  const logOf = (...lines: string[]) =>
    ['TimeoutError: locator.fill: Timeout 700ms exceeded.', 'Call log:', ...lines, ''].join('\n')
  const coloured = (text: string) => `${DIM}${text}${PLAIN}`

  it.each([
    [
      'the call log',
      (typed: string) =>
        logOf(
          coloured("  - waiting for locator('#r')"),
          coloured(`    - fill("${typed}")`),
          coloured('  - attempting fill action'),
          coloured('    2 × waiting for element to be visible, enabled and editable'),
        ),
    ],
    [
      'the call log of an earlier version',
      (typed: string) => logOf(`  -   elementHandle.type("${typed}")`, '  -   attempting'),
    ],
    ['the end of a call log', (typed: string) => logOf(`    - fill("${typed}")`)],
  ])('leaves what was typed out of %s', (_place, textOf) => {
    for (const typed of ['s3cret', 'two\nlines', 'call("s3cret")\nagain']) {
      const stack = (value: string) => `${textOf(value)}\n    at /repo/a.spec.ts:20:28`
      expect(recordedError({ message: textOf(typed), stack: stack(typed) }, 'none')).toEqual({
        type: undefined,
        message: textOf('[hidden]'),
        stack: stack('[hidden]'),
      })
    }
  })

  it('keeps an error that only looks like one', () => {
    const message = `expect(code).toBe(expected)\n\n- fill("one")\n+ fill("two")`
    const log = logOf('  - Expect "toHaveValue" with timeout 5000ms', '    - unexpected value "a"')
    expect(recordedError({ message }, 'none').message).toBe(message)
    expect(recordedError({ message: log }, 'none').message).toBe(log)
    expect(recordedError({}, 'none')).toEqual({ message: 'none' })
  })
})

describe('statusFromResult', () => {
  it('maps a first-attempt pass to pass and a retried pass to flaky', () => {
    expect(statusFromResult('passed', 0)).toBe('pass')
    expect(statusFromResult('passed', 1)).toBe('flaky')
  })

  it('maps every failure kind to fail', () => {
    expect(statusFromResult('failed', 0)).toBe('fail')
    expect(statusFromResult('timedOut', 0)).toBe('fail')
  })

  it('maps skipped, and a test Playwright cut short, to skip', () => {
    expect(statusFromResult('skipped', 0)).toBe('skip')
    expect(statusFromResult('interrupted', 0)).toBe('skip')
  })

  it('maps a failure that test.fail expected to pass, and to flaky on a retry', () => {
    expect(statusFromResult('failed', 0, 'failed')).toBe('pass')
    expect(statusFromResult('failed', 1, 'failed')).toBe('flaky')
  })

  it('maps a pass that test.fail did not expect, and any other result, to fail', () => {
    expect(statusFromResult('passed', 0, 'failed')).toBe('fail')
    expect(statusFromResult('timedOut', 0, 'failed')).toBe('fail')
  })

  it('maps a skip to skip whatever was expected', () => {
    expect(statusFromResult('skipped', 0, 'failed')).toBe('skip')
    expect(statusFromResult('skipped', 0, 'skipped')).toBe('skip')
    expect(statusFromResult('interrupted', 0, 'failed')).toBe('skip')
  })
})

describe('deriveSuite', () => {
  it('joins only describe titles, ignoring root/project/file nodes', () => {
    const suite = deriveSuite([
      { type: 'root', title: '' },
      { type: 'project', title: 'chromium' },
      { type: 'file', title: 'login.spec.ts' },
      { type: 'describe', title: 'auth' },
      { type: 'describe', title: 'login' },
    ])
    expect(suite).toBe('auth > login')
  })

  it('is empty when there are no describe blocks', () => {
    expect(deriveSuite([{ type: 'file', title: 'a.spec.ts' }])).toBe('')
  })
})

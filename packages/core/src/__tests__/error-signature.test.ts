import { describe, expect, it } from 'vitest'

import { computeErrorSignature } from '../error-signature'

describe('computeErrorSignature', () => {
  it('collapses volatile numbers, quotes, addresses and uuids into a stable template', () => {
    const a = computeErrorSignature('Timeout 30000ms exceeded waiting for "#login"')
    const b = computeErrorSignature('Timeout 45000ms exceeded waiting for "#submit"')
    expect(a.template).toBe(b.template)
    expect(a.normalizedHash).toBe(b.normalizedHash)
    expect(a.template).toContain('N')
    expect(a.template).toContain('<str>')
  })

  it('distinguishes structurally different errors', () => {
    const a = computeErrorSignature('Timeout 30000ms exceeded')
    const b = computeErrorSignature('Element not found')
    expect(a.normalizedHash).not.toBe(b.normalizedHash)
  })

  it('folds the stack into the signature', () => {
    const withStack = computeErrorSignature('boom', 'Error: boom\n  at fn (a.ts:41)')
    expect(withStack.stackTemplate).toContain('at fn')
    expect(withStack.normalizedHash).not.toBe(computeErrorSignature('boom').normalizedHash)
  })

  it('is deterministic', () => {
    expect(computeErrorSignature('same 1 error').normalizedHash).toBe(
      computeErrorSignature('same 2 error').normalizedHash,
    )
  })

  it.each([
    [
      'expected 403 to be 200 // Object.is equality',
      'expected 500 to be 200 // Object.is equality',
    ],
    [
      'expected 200 "OK", got 403 "Forbidden"',
      'expected 200 "OK", got 500 "Internal Server Error"',
    ],
    [
      'expect(received).toBe(expected)\n\nExpected: 200\nReceived: 403',
      'expect(received).toBe(expected)\n\nExpected: 200\nReceived: 500',
    ],
    [
      'Expected: \u001b[32m200\u001b[39m\nReceived: \u001b[31m403\u001b[39m',
      'Expected: \u001b[32m200\u001b[39m\nReceived: \u001b[31m500\u001b[39m',
    ],
    ['Expected status code <200> but was <403>.', 'Expected status code <200> but was <500>.'],
    ['assert 403 == 200', 'assert 500 == 200'],
    [
      'XCTAssertEqual failed: ("403") is not equal to ("200")',
      'XCTAssertEqual failed: ("500") is not equal to ("200")',
    ],
  ])('keeps the status codes an assertion compares apart: %j', (forbidden, broken) => {
    const a = computeErrorSignature(forbidden)
    const b = computeErrorSignature(broken)
    expect(a.normalizedHash).not.toBe(b.normalizedHash)
    expect(a.normalizedHash).toBe(computeErrorSignature(forbidden).normalizedHash)
  })

  it('leaves status codes out of the template, so one outage stays one shared failure', () => {
    expect(computeErrorSignature('expected 500 to be 200').template).toBe(
      computeErrorSignature('expected 500 to be 201').template,
    )
  })

  it.each([
    ['a count', 'expected 3 to be 5', 'expected 4 to be 5'],
    ['an id', 'expected 612 to be 398', 'expected 613 to be 399'],
    ['a duration', 'expected 1.0257925 to be less than 1', 'expected 1.3 to be less than 1'],
    [
      'a timeout',
      'expected the page in 200ms, got it in 500ms',
      'expected the page in 201ms, got it in 404ms',
    ],
    [
      'a line number',
      'Login.swift:404: XCTAssertTrue failed',
      'Login.swift:500: XCTAssertTrue failed',
    ],
    ['a port', 'connect ECONNREFUSED 127.0.0.1:500', 'connect ECONNREFUSED 127.0.0.1:404'],
  ])('does not split a failure on %s', (_, first, second) => {
    expect(computeErrorSignature(first).normalizedHash).toBe(
      computeErrorSignature(second).normalizedHash,
    )
  })

  const wrapped = (file: string): string =>
    [
      'AssertionError: expected undefined to be defined',
      ...Array.from(
        { length: 6 },
        (_, n) =>
          `    at step${n} (file:///home/ci/work/suite/node_modules/allure-vitest/dist/matchers.js:353:${n})`,
      ),
      `    at /home/ci/work/suite/${file}:12:30`,
      '    at processTicksAndRejections (node:internal/process/task_queues:105:5)',
    ].join('\n')

  it('sees the test behind the frames of a library that wraps the assertion', () => {
    const message = 'expected undefined to be defined'
    const room = computeErrorSignature(message, wrapped('tests/room.test.ts'))
    const auth = computeErrorSignature(message, wrapped('tests/auth.test.ts'))
    expect(room.stackTemplate).toContain('tests/room.test.ts')
    expect(room.stackTemplate).not.toContain('node_modules')
    expect(room.normalizedHash).not.toBe(auth.normalizedHash)
  })

  it('keeps a stack that has no frame outside the libraries', () => {
    const stack = [
      'Error: Timeout of 300000ms exceeded.',
      '    at createTimeoutError (/work/suite/node_modules/mocha/lib/errors.js:329:15)',
      '    at new Promise (<anonymous>)',
      '    at listOnTimeout (node:internal/timers:685:17)',
    ].join('\n')
    expect(computeErrorSignature('Timeout', stack).stackTemplate).toContain('mocha')
  })

  it.each([
    ['Timeout 30000ms exceeded', undefined, '3371a696eeef0a8503d7aedf19848852aac203ac'],
    [
      'expected 3 to be 5',
      'AssertionError: expected 3 to be 5\n    at /work/suite/tests/cart.test.ts:12:30',
      '2ca296cc428849be21464d37fc13a3f15d02f3a3',
    ],
  ])('keeps the hash it has always given %j', (message, stack, hash) => {
    expect(computeErrorSignature(message, stack).normalizedHash).toBe(hash)
  })
})

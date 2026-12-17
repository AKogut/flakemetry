import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import FlakemetryJestReporter from '../index'
import type { JestAggregatedResult } from '../mapping'

let lines: string[]

beforeEach(() => {
  lines = []
  vi.spyOn(process.stderr, 'write').mockImplementation((line) => {
    lines.push(String(line))
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('results the reporter cannot read', () => {
  it('cost one line on stderr, not the run', async () => {
    const results = { testResults: [{ testResults: 1 }] } as unknown as JestAggregatedResult
    const reporter = new FlakemetryJestReporter({ rootDir: '/repo' })

    await expect(reporter.onRunComplete(undefined, results)).resolves.toBeUndefined()

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^flakemetry: the run was not delivered \([^\n]+\)\n$/)
  })
})

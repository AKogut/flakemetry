import {
  ingestRunBatchSchema,
  type JunitExecution,
  junitToIngestBatch,
  MAX_EXECUTIONS_PER_BATCH,
} from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import { storableRun } from '../run-parts'

const passed = (title: string): JunitExecution => ({
  filePath: 'a.test.ts',
  suite: 'a',
  title,
  status: 'pass',
  durationMs: 1,
})

const batchOf = (executions: JunitExecution[]) =>
  junitToIngestBatch(
    { startedAt: '2026-07-16T10:00:00Z', executions },
    {
      idempotencyKey: 'junit-run-0001',
      resource: {
        ciProvider: 'github_actions',
        ciRunId: '42',
        commitSha: 'abc1234',
        branch: 'main',
        trigger: 'push',
        prNumber: 7,
        shardIndex: 1,
        shardTotal: 2,
        variant: 'nightly',
      },
      variant: 'api-35',
    },
  )

const batchesOf = (executions: JunitExecution[]) => {
  const run = storableRun(batchOf(executions))
  if (!run.ok) throw new Error(JSON.stringify(run.issues))
  return run.batches
}

const tests = (count: number): JunitExecution[] =>
  Array.from({ length: count }, (_, index) => passed(`t${index}`))

describe('storableRun', () => {
  it('leaves a run that fits one batch as it is', () => {
    const executions = tests(MAX_EXECUTIONS_PER_BATCH)
    expect(batchesOf(executions)).toEqual([ingestRunBatchSchema.parse(batchOf(executions))])
  })

  it('cuts a longer run without changing its tests, its context or its dates', () => {
    const executions: JunitExecution[] = [
      ...tests(MAX_EXECUTIONS_PER_BATCH - 1),
      { ...passed('retried'), status: 'fail', error: { type: 'E', message: 'no', stack: 'at a' } },
      { ...passed('retried'), status: 'flaky', attempt: 2, retryOfIndex: 4999 },
      passed('last'),
    ]
    const whole = ingestRunBatchSchema.safeParse(batchOf(executions))
    const source = batchOf(executions)
    const [first, second, ...others] = batchesOf(executions)

    expect(whole.success).toBe(false)
    expect(others).toEqual([])
    expect(first?.executions).toHaveLength(MAX_EXECUTIONS_PER_BATCH - 1)
    expect(second?.executions.map(({ title, retryOfIndex }) => [title, retryOfIndex])).toEqual([
      ['retried', undefined],
      ['retried', 0],
      ['last', undefined],
    ])
    for (const part of [first, second]) {
      expect(ingestRunBatchSchema.safeParse(part).error).toBeUndefined()
      expect(part?.resource).toEqual(source.resource)
      expect(part?.run).toEqual(source.run)
    }
    const identity = ({ filePath, suite, title, params }: (typeof source.executions)[number]) => [
      filePath,
      suite,
      title,
      params,
    ]
    expect([first, second].flatMap((part) => part?.executions.map(identity))).toEqual(
      source.executions.map(identity),
    )
  })

  it('keeps a long error whole, because it is already past the limit of a request', () => {
    const message = '"'.repeat(5 * 1024 * 1024)
    const failed: JunitExecution = { ...passed('long'), status: 'fail', error: { message } }

    const batches = batchesOf([...tests(MAX_EXECUTIONS_PER_BATCH), failed])

    expect(batches.map(({ executions }) => executions.length)).toEqual([5000, 1])
    expect(batches[1]?.executions[0]?.error?.message.length).toBe(message.length)
  })

  it('says which field the contract refuses', () => {
    expect(storableRun(batchOf([passed('')]))).toMatchObject({
      ok: false,
      issues: [{ path: 'executions.0.title' }],
    })
  })
})

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import FlakemetryVitestReporter from '../index'
import type { VitestFile } from '../mapping'

const sampleFile = (): VitestFile => ({
  type: 'suite',
  name: 'checkout.test.ts',
  filepath: '/repo/tests/checkout.test.ts',
  tasks: [
    {
      type: 'test',
      name: 'renders the total',
      result: { state: 'pass', duration: 12 },
    },
  ],
})

const withEnv = (reporter: FlakemetryVitestReporter): FlakemetryVitestReporter => {
  Object.assign(reporter as unknown as Record<string, unknown>, {
    env: { FLAKEMETRY_PROJECT: 'demo/web', FLAKEMETRY_COMMIT_SHA: 'abc1234' },
  })
  return reporter
}

describe('the hook Vitest actually calls', () => {
  it('implements onTestRunEnd, which is how Vitest 4 reports', () => {
    // Vitest 4 dropped onFinished. Implementing only that made the reporter deliver
    // nothing at all: the suite passed, no data arrived, and nothing said so — while
    // the package declared `vitest: ^4` as a peer.
    const reporter = new FlakemetryVitestReporter()
    expect(typeof (reporter as unknown as Record<string, unknown>).onTestRunEnd).toBe('function')
  })

  it('still implements onFinished, so a Vitest 3 consumer keeps working', () => {
    const reporter = new FlakemetryVitestReporter()
    expect(typeof (reporter as unknown as Record<string, unknown>).onFinished).toBe('function')
  })

  it('produces the same batch from either hook', async () => {
    const modern = join(tmpdir(), `flakemetry-${randomUUID()}.json`)
    const legacy = join(tmpdir(), `flakemetry-${randomUUID()}.json`)

    await (
      withEnv(new FlakemetryVitestReporter({ outputFile: modern })) as unknown as {
        onTestRunEnd: (modules: unknown[]) => Promise<void>
      }
    ).onTestRunEnd([{ task: sampleFile() }])

    await (
      withEnv(new FlakemetryVitestReporter({ outputFile: legacy })) as unknown as {
        onFinished: (files: VitestFile[]) => Promise<void>
      }
    ).onFinished([sampleFile()])

    // Timestamps are taken when the report is written, so only the mapped identity of
    // each test is comparable — which is the part that must not differ by hook.
    const identify = (path: string) =>
      (
        JSON.parse(readFileSync(path, 'utf8')) as {
          executions: { filePath: string; suite: string; title: string; status: string }[]
        }
      ).executions.map(({ filePath, suite, title, status }) => ({
        filePath,
        suite,
        title,
        status,
      }))

    expect(identify(modern).length).toBeGreaterThan(0)
    expect(identify(modern)).toEqual(identify(legacy))
  })
})

describe('a Vitest that calls both hooks', () => {
  const setup = () => {
    const outputFile = join(tmpdir(), `flakemetry-${randomUUID()}.json`)
    const reporter = withEnv(new FlakemetryVitestReporter({ outputFile })) as unknown as {
      onTestRunStart: () => void
      onTestRunEnd: (modules: unknown[]) => Promise<void>
      onFinished: (files: VitestFile[]) => Promise<void>
      onWatcherRerun: () => void
    }
    const delivered = (): boolean => {
      const written = existsSync(outputFile)
      rmSync(outputFile, { force: true })
      return written
    }
    return { reporter, delivered }
  }

  it('delivers the run once, not once per hook', async () => {
    const { reporter, delivered } = setup()

    await reporter.onTestRunEnd([{ task: sampleFile() }])
    expect(delivered()).toBe(true)
    await reporter.onFinished([sampleFile()])
    expect(delivered()).toBe(false)
  })

  it('delivers each run of a watch session', async () => {
    const { reporter, delivered } = setup()

    reporter.onTestRunStart()
    await reporter.onTestRunEnd([{ task: sampleFile() }])
    await reporter.onFinished([sampleFile()])
    expect(delivered()).toBe(true)

    reporter.onWatcherRerun()
    reporter.onTestRunStart()
    await reporter.onTestRunEnd([{ task: sampleFile() }])
    expect(delivered()).toBe(true)
    await reporter.onFinished([sampleFile()])
    expect(delivered()).toBe(false)
  })
})

describe('a sharded Vitest run', () => {
  const keyForShard = async (index: number): Promise<string> => {
    const outputFile = join(tmpdir(), `flakemetry-${randomUUID()}.json`)
    const reporter = new FlakemetryVitestReporter({ outputFile })
    Object.assign(reporter as unknown as Record<string, unknown>, {
      env: { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '9000001', GITHUB_RUN_ATTEMPT: '1' },
    })
    const hooks = reporter as unknown as {
      onInit: (context: {
        config: { root: string; shard: { index: number; count: number } }
      }) => void
      onTestRunEnd: (modules: unknown[]) => Promise<void>
    }
    hooks.onInit({ config: { root: '/repo', shard: { index, count: 2 } } })
    await hooks.onTestRunEnd([{ task: sampleFile() }])
    return (JSON.parse(readFileSync(outputFile, 'utf8')) as { idempotencyKey: string })
      .idempotencyKey
  }

  it('gives each shard its own idempotency key, so the second is not dropped as a re-delivery', async () => {
    expect(await keyForShard(1)).toMatch(/^github_actions-9000001-1-shard1-[0-9a-f]{12}$/)
    expect(await keyForShard(2)).toMatch(/^github_actions-9000001-1-shard2-[0-9a-f]{12}$/)
  })
})

describe('when a run is recorded as starting', () => {
  it('uses the moment Vitest started it, not the moment it finished', async () => {
    const outputFile = join(tmpdir(), `flakemetry-vitest-start-${process.hrtime.bigint()}.json`)
    const reporter = new FlakemetryVitestReporter({ outputFile })
    const hooks = reporter as unknown as {
      onTestRunStart: () => void
      onTestRunEnd: (modules: unknown[]) => Promise<void>
    }

    const before = Date.now()
    hooks.onTestRunStart()
    await new Promise((resolve) => setTimeout(resolve, 60))
    await hooks.onTestRunEnd([{ task: { filepath: '/repo/a.test.ts', tasks: [] } }])

    const { run } = JSON.parse(readFileSync(outputFile, 'utf8')) as {
      run: { startedAt: string; finishedAt: string }
    }
    expect(new Date(run.startedAt).getTime()).toBeLessThan(before + 30)
    expect(
      new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime(),
    ).toBeGreaterThanOrEqual(50)
  })
})

describe('a Vitest config with several projects', () => {
  const executionsWith = async (projects: unknown[]) => {
    const outputFile = join(tmpdir(), `flakemetry-${randomUUID()}.json`)
    const reporter = withEnv(new FlakemetryVitestReporter({ outputFile })) as unknown as {
      onInit: (context: { config: { root: string }; projects: unknown[] }) => void
      onTestRunEnd: (modules: unknown[]) => Promise<void>
    }
    reporter.onInit({ config: { root: '/repo' }, projects })
    await reporter.onTestRunEnd([{ task: { ...sampleFile(), projectName: 'jsdom' } }])
    const { executions } = JSON.parse(readFileSync(outputFile, 'utf8')) as {
      executions: { params?: Record<string, string> }[]
    }
    rmSync(outputFile, { force: true })
    return executions
  }

  it('records the project as the variant', async () => {
    const executions = await executionsWith([{}, {}])
    expect(executions.every((execution) => execution.params?.variant === 'jsdom')).toBe(true)
  })

  it('leaves a single project on its existing identity', async () => {
    const executions = await executionsWith([{}])
    expect(executions.every((execution) => execution.params === undefined)).toBe(true)
  })
})

describe('results the reporter cannot read', () => {
  it.each(['onTestRunEnd', 'onFinished'] as const)(
    'cost one line on stderr from %s, not the run',
    async (hook) => {
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
      try {
        const reporter = withEnv(new FlakemetryVitestReporter())
        const unreadable = { tasks: 1 }
        const given = hook === 'onTestRunEnd' ? { task: unreadable } : unreadable

        await expect(reporter[hook]([given as never])).resolves.toBeUndefined()

        expect(stderr).toHaveBeenCalledOnce()
        expect(stderr.mock.calls[0]?.[0]).toMatch(
          /^flakemetry: the run was not delivered \([^\n]+\)\n$/,
        )
      } finally {
        stderr.mockRestore()
      }
    },
  )
})

describe('a test that throws an error with no message', () => {
  it('is delivered as a failure', async () => {
    const outputFile = join(tmpdir(), `flakemetry-${randomUUID()}.json`)
    const file = sampleFile()
    file.tasks![0]!.result = {
      state: 'fail',
      duration: 1,
      errors: [{ name: 'Error', message: '' }],
    }

    await withEnv(new FlakemetryVitestReporter({ outputFile })).onFinished([file])

    const { executions } = JSON.parse(readFileSync(outputFile, 'utf8')) as {
      executions: { status: string; error?: { message: string } }[]
    }
    expect(executions).toMatchObject([{ status: 'fail', error: { message: 'test failed' } }])
  })
})

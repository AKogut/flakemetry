import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runDoctor, worstStatus } from '../commands/doctor'
import { describeKeysWithoutEffect, findKeysWithoutEffect, resolveConfig } from '../config-loader'
import { buildProgram } from '../index'

const INERT = `project: acme/web
endpoint: https://ingest.flakemetry.test
flaky:
  threshold: 0.7
ignore:
  - '**/*.setup.ts'
notifications:
  channels:
    - kind: email
      target: alerts@acme.com
`

const CLEAN = `endpoint: https://ingest.flakemetry.test
notifications:
  channels: []
`

const withConfig = (body: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-inert-'))
  writeFileSync(join(dir, 'flakemetry.yml'), body)
  return dir
}

const NOTICE = 'take no effect'

let stdout: string[]
let stderr: string[]

beforeEach(() => {
  stdout = []
  stderr = []
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout.push(String(chunk))
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk))
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  process.exitCode = undefined
})

const cli = async (
  dir: string,
  args: string[],
  env: Record<string, string | undefined> = {},
): Promise<number | string | undefined | null> => {
  await buildProgram(dir, env).parseAsync(['node', 'flakemetry', ...args])
  return process.exitCode
}

const noticeCount = (): number => stderr.join('').split(NOTICE).length - 1

describe('reading which keys take no effect', () => {
  it('names the keys the file sets, not the ones the environment sets', () => {
    const { withoutEffect } = resolveConfig(withConfig(INERT), {
      FLAKEMETRY_QUARANTINE_ENABLED: 'true',
    })

    expect(withoutEffect.map((entry) => entry.key)).toEqual([
      'project',
      'flaky.threshold',
      'ignore',
    ])
  })

  it('says where each one lives instead', () => {
    const notice = describeKeysWithoutEffect(findKeysWithoutEffect(withConfig(INERT)))

    expect(notice).toContain('flaky.threshold — set it on the Policy page')
    expect(notice).toContain('FLAKEMETRY_FLAKY_THRESHOLD')
    expect(notice).toContain('ignore — it has no equivalent')
    expect(notice).toContain('project — a run belongs to the project its ingest token')
    expect(notice).not.toContain('endpoint')
    expect(notice).not.toContain('notifications')
  })

  it('has nothing to say about a file that only sets keys in force', () => {
    expect(describeKeysWithoutEffect(findKeysWithoutEffect(withConfig(CLEAN)))).toBeNull()
  })

  it('never throws, whatever the file holds', () => {
    expect(findKeysWithoutEffect(withConfig('flaky:\n  threshold: [0.7\n')).keys).toEqual([])
    expect(findKeysWithoutEffect(mkdtempSync(join(tmpdir(), 'fm-none-'))).keys).toEqual([])
  })
})

describe('flakemetry config', () => {
  it('prints only what is in force and names the rest once on stderr', async () => {
    await cli(withConfig(INERT), ['config'])

    const printed = stdout.join('')
    expect(printed).toContain('in force:')
    expect(printed).toContain('https://ingest.flakemetry.test')
    expect(printed).toContain('alerts@acme.com')
    expect(printed).not.toContain('threshold')
    expect(printed).not.toContain('acme/web')
    expect(noticeCount()).toBe(1)
  })

  it('puts the notice in the JSON and keeps stderr quiet', async () => {
    await cli(withConfig(INERT), ['config', '--json'])

    const parsed = JSON.parse(stdout.join('')) as {
      config: Record<string, unknown>
      withoutEffect: { key: string; value: unknown; instead: string }[]
    }
    expect(Object.keys(parsed.config)).toEqual(['endpoint', 'notifications'])
    expect(parsed.withoutEffect.map((entry) => entry.key)).toEqual([
      'project',
      'flaky.threshold',
      'ignore',
    ])
    expect(parsed.withoutEffect[1]?.value).toBe(0.7)
    expect(stderr.join('')).toBe('')
  })
})

describe('flakemetry doctor', () => {
  const healthy = () =>
    vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch

  it('lists the keys as a warning', async () => {
    const checks = await runDoctor({
      endpoint: 'https://api.test',
      token: 'fmk_x',
      configPath: '/repo/flakemetry.yml',
      withoutEffect: resolveConfig(withConfig(INERT), {}).withoutEffect,
      fetchImpl: healthy(),
    })

    const warning = checks.find((check) => check.name === 'config keys')
    expect(warning?.status).toBe('warn')
    expect(warning?.keys?.map((entry) => entry.key)).toEqual([
      'project',
      'flaky.threshold',
      'ignore',
    ])
    expect(worstStatus(checks)).toBe('warn')
  })

  it('keeps its exit code and its JSON valid', async () => {
    vi.stubGlobal('fetch', healthy())

    const code = await cli(withConfig(INERT), ['doctor', '--json'], { FLAKEMETRY_TOKEN: 'fmk_x' })

    const checks = JSON.parse(stdout.join('')) as { name: string; status: string }[]
    expect(checks.find((check) => check.name === 'config keys')?.status).toBe('warn')
    expect(code).not.toBe(1)
    expect(stderr.join('')).toBe('')
  })
})

describe('flakemetry run', () => {
  const exitWith = (code: number) => ['run', '--', process.execPath, '-e', `process.exit(${code})`]

  it.each([
    ['without an endpoint', {}],
    ['with FLAKEMETRY_ENDPOINT set', { FLAKEMETRY_ENDPOINT: 'http://127.0.0.1:9' }],
  ])('names the keys once and keeps the exit code %s', async (_label, env) => {
    const dir = withConfig(INERT)

    expect(await cli(dir, exitWith(3), env)).toBe(3)
    expect(noticeCount()).toBe(1)
  })

  it('keeps a green build green', async () => {
    expect(await cli(withConfig(INERT), exitWith(0))).toBe(0)
    expect(noticeCount()).toBe(1)
  })

  it('still runs the command when the file is not even YAML', async () => {
    expect(await cli(withConfig('flaky:\n  threshold: [0.7\n'), exitWith(3))).toBe(3)
    expect(noticeCount()).toBe(0)
  })
})

describe('commands that read the file only for an endpoint', () => {
  it('still say it when the endpoint comes from the environment', async () => {
    const dir = withConfig(INERT)

    await cli(dir, ['upload', join(dir, 'missing.json')], {
      FLAKEMETRY_ENDPOINT: 'http://127.0.0.1:9',
      FLAKEMETRY_TOKEN: 'fmk_x',
    })

    expect(noticeCount()).toBe(1)
  })

  it('stay silent for a file with nothing to report', async () => {
    await cli(withConfig(CLEAN), ['junit', 'missing.xml'])

    expect(noticeCount()).toBe(0)
  })

  it('leave the JSON of flakemetry flaky alone', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200 })),
    )

    await cli(withConfig(INERT), ['flaky', '--json'], { FLAKEMETRY_TOKEN: 'fmk_x' })

    expect(JSON.parse(stdout.join(''))).toEqual([])
    expect(stderr.join('')).toBe('')
  })
})

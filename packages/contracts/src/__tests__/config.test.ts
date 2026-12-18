import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
  CONFIG_KEYS_WITHOUT_EFFECT,
  configFromEnv,
  configKeysWithoutEffect,
  ConfigValidationError,
  flakemetryConfigSchema,
  mergeConfigLayers,
  parseFlakemetryConfig,
} from '../config'
import { POLICY_ENV_VARIABLES } from '../policy'

describe('flakemetry config schema', () => {
  it('applies defaults on an empty config', () => {
    const config = parseFlakemetryConfig({})
    expect(config.flaky.threshold).toBe(0.8)
    expect(config.flaky.minSamples).toBe(5)
    expect(config.quarantine.enabled).toBe(false)
    expect(config.ai.rca).toBe(true)
    expect(config.retention.rawDays).toBe(90)
  })

  it('points at the offending key on validation failure', () => {
    try {
      parseFlakemetryConfig({ flaky: { threshold: 1.5 } })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigValidationError)
      expect((error as ConfigValidationError).issues[0]).toContain('flaky.threshold')
    }
  })

  it('rejects unknown keys to catch typos', () => {
    expect(() => parseFlakemetryConfig({ flakey: {} })).toThrow(ConfigValidationError)
  })

  it('parses a notifications routing section and defaults events to all', () => {
    const config = parseFlakemetryConfig({
      notifications: {
        channels: [
          { kind: 'slack', target: 'https://hooks.slack.com/x', events: ['flaky_detected'] },
          { kind: 'email', target: 'alerts@acme.com' },
        ],
      },
    })
    expect(config.notifications.channels).toHaveLength(2)
    expect(config.notifications.channels[1]).toEqual({
      kind: 'email',
      target: 'alerts@acme.com',
      events: [],
    })
  })

  it.each(['slack', 'discord', 'teams', 'email'])('takes a channel of kind %s', (kind) => {
    const config = parseFlakemetryConfig({
      notifications: { channels: [{ kind, target: 'https://hooks.example.com/x' }] },
    })
    expect(config.notifications.channels[0]?.kind).toBe(kind)
  })

  it('rejects an unknown notification channel kind', () => {
    expect(() =>
      parseFlakemetryConfig({ notifications: { channels: [{ kind: 'sms', target: 'x' }] } }),
    ).toThrow(ConfigValidationError)
  })
})

describe('config precedence', () => {
  it('merges file < settings < env with env winning', () => {
    const file = { flaky: { threshold: 0.7, minSamples: 10 }, ignore: ['**/*.setup.ts'] }
    const settings = { flaky: { threshold: 0.75 } }
    const env = configFromEnv({ FLAKEMETRY_FLAKY_THRESHOLD: '0.9' })
    const config = mergeConfigLayers(file, settings, env)
    expect(config.flaky.threshold).toBe(0.9)
    expect(config.flaky.minSamples).toBe(10)
    expect(config.ignore).toEqual(['**/*.setup.ts'])
  })

  it('maps env vars with type coercion', () => {
    const env = configFromEnv({
      FLAKEMETRY_ENDPOINT: 'https://ingest.flakemetry.dev',
      FLAKEMETRY_QUARANTINE_ENABLED: 'true',
      FLAKEMETRY_AI_DAILY_TOKEN_BUDGET: '50000',
    })
    const config = mergeConfigLayers(env)
    expect(config.endpoint).toBe('https://ingest.flakemetry.dev')
    expect(config.quarantine.enabled).toBe(true)
    expect(config.ai.dailyTokenBudget).toBe(50_000)
  })
})

describe('keys without effect', () => {
  const everything = {
    project: 'acme/web',
    endpoint: 'https://ingest.flakemetry.dev',
    flaky: { threshold: 0.7, minSamples: 3 },
    quarantine: { enabled: true, cooldownRuns: 10 },
    ai: { rca: false, dailyTokenBudget: 1000 },
    ignore: ['**/*.setup.ts'],
    retention: { rawDays: 30 },
    notifications: { channels: [{ kind: 'email', target: 'alerts@acme.com' }] },
  }

  it('still validates a file that sets them', () => {
    expect(() => parseFlakemetryConfig(everything)).not.toThrow()
  })

  it('names every key the file sets that the server never reads, with its value', () => {
    const found = configKeysWithoutEffect(everything)

    expect(found.map((entry) => entry.key)).toEqual([
      'project',
      'flaky.threshold',
      'flaky.minSamples',
      'quarantine.enabled',
      'quarantine.cooldownRuns',
      'ai.rca',
      'ai.dailyTokenBudget',
      'ignore',
      'retention.rawDays',
    ])
    expect(found.find((entry) => entry.key === 'flaky.threshold')?.value).toBe(0.7)
  })

  it('leaves out the keys that take effect and the ones the file does not set', () => {
    expect(
      configKeysWithoutEffect({
        endpoint: 'https://ingest.flakemetry.dev',
        flaky: { minSamples: 3 },
        notifications: { channels: [] },
      }).map((entry) => entry.key),
    ).toEqual(['flaky.minSamples'])
    expect(configKeysWithoutEffect(null)).toEqual([])
    expect(configKeysWithoutEffect('flaky: 1')).toEqual([])
  })

  it('points each policy key at a variable the environment tier really reads', () => {
    const named = Object.values(CONFIG_KEYS_WITHOUT_EFFECT).flatMap(
      (instead) => instead.match(/FLAKEMETRY_[A-Z_]+/g) ?? [],
    )

    for (const variable of named) {
      expect([...POLICY_ENV_VARIABLES, 'FLAKEMETRY_EXECUTION_RETENTION_DAYS']).toContain(variable)
    }
    expect(CONFIG_KEYS_WITHOUT_EFFECT.ignore).not.toMatch(/FLAKEMETRY_/)
  })

  it('marks them in the schema and leaves the keys that take effect unmarked', () => {
    const schema = z.toJSONSchema(flakemetryConfigSchema, { io: 'input' }) as {
      properties: Record<
        string,
        { description?: string; properties?: Record<string, { description?: string }> }
      >
    }

    expect(schema.properties.flaky?.description).toMatch(/^No effect/)
    expect(schema.properties.flaky?.properties?.threshold?.description).toContain(
      'FLAKEMETRY_FLAKY_THRESHOLD',
    )
    expect(schema.properties.ignore?.description).toMatch(/^No effect/)
    expect(schema.properties.project?.description).toMatch(/^No effect/)
    expect(schema.properties.endpoint?.description).toBeUndefined()
    expect(schema.properties.notifications?.description).toBeUndefined()
  })
})

import { z } from 'zod'

import { storableTextSchema } from './common'

export const NOTIFICATION_EVENTS = [
  'flaky_detected',
  'quarantine_changed',
  'rca_ready',
  'suite_regressed',
  'suite_slowed',
  'ai_budget_spent',
] as const

export const notificationChannelConfigSchema = z
  .object({
    kind: z.enum(['slack', 'discord', 'teams', 'email']),
    target: storableTextSchema.min(1),
    events: z.array(z.enum(NOTIFICATION_EVENTS)).default([]),
  })
  .strict()

export type NotificationChannelConfig = z.infer<typeof notificationChannelConfigSchema>

export const notificationRoutingSchema = z
  .object({
    channels: z.array(notificationChannelConfigSchema).max(50).default([]),
  })
  .strict()

export type NotificationRouting = z.infer<typeof notificationRoutingSchema>

const onPolicyPage = (field: string, variable: string): string =>
  `set it on the Policy page (${field}) or with ${variable}`

export const CONFIG_KEYS_WITHOUT_EFFECT = {
  project: 'a run belongs to the project its ingest token was created for',
  'flaky.threshold': onPolicyPage('Flaky threshold', 'FLAKEMETRY_FLAKY_THRESHOLD'),
  'flaky.minSamples': onPolicyPage('Minimum samples', 'FLAKEMETRY_FLAKY_MIN_SAMPLES'),
  'quarantine.enabled': onPolicyPage('Auto-quarantine', 'FLAKEMETRY_QUARANTINE_ENABLED'),
  'quarantine.cooldownRuns': onPolicyPage(
    'Quarantine cooldown',
    'FLAKEMETRY_QUARANTINE_COOLDOWN_RUNS',
  ),
  'ai.rca': onPolicyPage('AI root-cause analysis', 'FLAKEMETRY_AI_RCA'),
  'ai.dailyTokenBudget': onPolicyPage('Daily LLM token budget', 'FLAKEMETRY_AI_DAILY_TOKEN_BUDGET'),
  ignore: 'it has no equivalent, and every test that reports is analysed',
  'retention.rawDays': onPolicyPage('Execution retention', 'FLAKEMETRY_EXECUTION_RETENTION_DAYS'),
} as const

export type ConfigKeyWithoutEffectName = keyof typeof CONFIG_KEYS_WITHOUT_EFFECT

const noEffect = (key: ConfigKeyWithoutEffectName): string =>
  `No effect: ${CONFIG_KEYS_WITHOUT_EFFECT[key]}.`

const NO_EFFECT_SECTION =
  'No effect: the server takes these from the Policy page and its environment, never from this file.'

export const flakemetryConfigSchema = z
  .object({
    project: z.string().min(1).optional().describe(noEffect('project')),
    endpoint: z.string().url().optional(),
    flaky: z
      .object({
        threshold: z.number().min(0).max(1).default(0.8).describe(noEffect('flaky.threshold')),
        minSamples: z.number().int().min(1).default(5).describe(noEffect('flaky.minSamples')),
      })
      .strict()
      .prefault({})
      .describe(NO_EFFECT_SECTION),
    quarantine: z
      .object({
        enabled: z.boolean().default(false).describe(noEffect('quarantine.enabled')),
        cooldownRuns: z
          .number()
          .int()
          .min(1)
          .default(20)
          .describe(noEffect('quarantine.cooldownRuns')),
      })
      .strict()
      .prefault({})
      .describe(NO_EFFECT_SECTION),
    ai: z
      .object({
        rca: z.boolean().default(true).describe(noEffect('ai.rca')),
        dailyTokenBudget: z
          .number()
          .int()
          .nonnegative()
          .default(200_000)
          .describe(noEffect('ai.dailyTokenBudget')),
      })
      .strict()
      .prefault({})
      .describe(NO_EFFECT_SECTION),
    ignore: z.array(z.string()).default([]).describe(noEffect('ignore')),
    retention: z
      .object({
        rawDays: z.number().int().min(1).default(90).describe(noEffect('retention.rawDays')),
      })
      .strict()
      .prefault({})
      .describe(NO_EFFECT_SECTION),
    notifications: notificationRoutingSchema.prefault({}),
  })
  .strict()

export type FlakemetryConfig = z.infer<typeof flakemetryConfigSchema>
export type FlakemetryConfigInput = z.input<typeof flakemetryConfigSchema>

export class ConfigValidationError extends Error {
  readonly issues: string[]

  constructor(issues: string[]) {
    super(`invalid flakemetry configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`)
    this.name = 'ConfigValidationError'
    this.issues = issues
  }
}

const formatIssues = (error: z.ZodError): string[] =>
  error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(root)'
    return `${path}: ${issue.message}`
  })

export const parseFlakemetryConfig = (data: unknown): FlakemetryConfig => {
  const result = flakemetryConfigSchema.safeParse(data ?? {})
  if (!result.success) throw new ConfigValidationError(formatIssues(result.error))
  return result.data
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const deepMerge = (
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue
    const current = merged[key]
    merged[key] = isPlainObject(current) && isPlainObject(value) ? deepMerge(current, value) : value
  }
  return merged
}

export const mergeConfigLayers = (...layers: (unknown | undefined)[]): FlakemetryConfig => {
  const merged = layers
    .filter((layer): layer is Record<string, unknown> => isPlainObject(layer))
    .reduce<Record<string, unknown>>((accumulated, layer) => deepMerge(accumulated, layer), {})
  return parseFlakemetryConfig(merged)
}

export interface ConfigKeyWithoutEffect {
  key: ConfigKeyWithoutEffectName
  value: unknown
  instead: string
}

export const configKeysWithoutEffect = (fileConfig: unknown): ConfigKeyWithoutEffect[] => {
  if (!isPlainObject(fileConfig)) return []
  const found: ConfigKeyWithoutEffect[] = []
  for (const [key, instead] of Object.entries(CONFIG_KEYS_WITHOUT_EFFECT) as [
    ConfigKeyWithoutEffectName,
    string,
  ][]) {
    const [section, field] = key.split('.')
    if (section === undefined) continue
    const container = field === undefined ? fileConfig : fileConfig[section]
    const name = field ?? section
    if (!isPlainObject(container) || container[name] === undefined) continue
    found.push({ key, value: container[name], instead })
  }
  return found
}

const parseBoolean = (value: string): boolean => value === 'true' || value === '1'

export const configFromEnv = (env: Record<string, string | undefined>): FlakemetryConfigInput => {
  const overrides: Record<string, unknown> = {}
  if (env.FLAKEMETRY_PROJECT) overrides.project = env.FLAKEMETRY_PROJECT
  if (env.FLAKEMETRY_ENDPOINT) overrides.endpoint = env.FLAKEMETRY_ENDPOINT
  const flaky: Record<string, unknown> = {}
  if (env.FLAKEMETRY_FLAKY_THRESHOLD) flaky.threshold = Number(env.FLAKEMETRY_FLAKY_THRESHOLD)
  if (env.FLAKEMETRY_FLAKY_MIN_SAMPLES) flaky.minSamples = Number(env.FLAKEMETRY_FLAKY_MIN_SAMPLES)
  if (Object.keys(flaky).length > 0) overrides.flaky = flaky
  const quarantine: Record<string, unknown> = {}
  if (env.FLAKEMETRY_QUARANTINE_ENABLED)
    quarantine.enabled = parseBoolean(env.FLAKEMETRY_QUARANTINE_ENABLED)
  if (env.FLAKEMETRY_QUARANTINE_COOLDOWN_RUNS)
    quarantine.cooldownRuns = Number(env.FLAKEMETRY_QUARANTINE_COOLDOWN_RUNS)
  if (Object.keys(quarantine).length > 0) overrides.quarantine = quarantine
  const ai: Record<string, unknown> = {}
  if (env.FLAKEMETRY_AI_RCA) ai.rca = parseBoolean(env.FLAKEMETRY_AI_RCA)
  if (env.FLAKEMETRY_AI_DAILY_TOKEN_BUDGET)
    ai.dailyTokenBudget = Number(env.FLAKEMETRY_AI_DAILY_TOKEN_BUDGET)
  if (Object.keys(ai).length > 0) overrides.ai = ai
  return overrides as FlakemetryConfigInput
}

import {
  POLICY_FIELDS,
  type PolicyField,
  type ProjectPolicyInput,
  projectPolicyInputSchema,
} from '@flakemetry/contracts'

export const POLICY_LABELS: Record<PolicyField, string> = {
  flakyThreshold: 'Flaky threshold',
  minSamples: 'Minimum samples',
  quarantineEnabled: 'Auto-quarantine',
  quarantineCooldownRuns: 'Quarantine cooldown (runs)',
  aiRcaEnabled: 'AI root-cause analysis',
  aiDailyTokenBudget: 'Daily LLM token budget',
  executionRetentionDays: 'Execution retention (days)',
  artifactRetentionDays: 'Artifact retention (days)',
  ciMinuteCost: 'CI cost per minute',
  developerHourCost: 'Developer cost per hour',
  investigationMinutes: 'Minutes lost per interruption',
  trackerEnabled: 'Open tracker issues for flakes',
  trackerAfterDays: 'Days flaky before opening an issue',
  trackerRecoveryDays: 'Days stable before closing it',
  storageMaxExecutions: 'Most executions to keep',
  storageMaxArtifactMb: 'Most artifact storage (MB)',
}

const FRACTIONS: readonly string[] = ['flakyThreshold', 'ciMinuteCost', 'developerHourCost']
const LARGEST_STORED_INTEGER = 2_147_483_647

const tooLarge = (label: string, maximum: number | bigint): string =>
  `${label} cannot be more than ${maximum.toLocaleString('en')}.`

type Reading = { input: ProjectPolicyInput } | { errors: string[] }

export const readPolicy = (fields: Record<PolicyField, number | boolean | null>): Reading => {
  const parsed = projectPolicyInputSchema.safeParse(fields)
  const issues = new Map(parsed.error?.issues.map((issue) => [issue.path[0], issue]))
  const errors = POLICY_FIELDS.flatMap((field) => {
    const label = POLICY_LABELS[field]
    const whole = !FRACTIONS.includes(field)
    if (whole && Number(fields[field]) > LARGEST_STORED_INTEGER) {
      return [tooLarge(label, LARGEST_STORED_INTEGER)]
    }
    const issue = issues.get(field)
    if (!issue) return []
    if (issue.code === 'too_small') {
      return [`${label} cannot be less than ${issue.minimum.toLocaleString('en')}.`]
    }
    if (issue.code === 'too_big') return [tooLarge(label, issue.maximum)]
    return [whole ? `${label} has to be a whole number.` : `${label} has to be a number.`]
  })
  return parsed.success && errors.length === 0 ? { input: parsed.data } : { errors }
}

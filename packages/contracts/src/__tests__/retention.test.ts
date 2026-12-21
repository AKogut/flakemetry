import { describe, expect, it } from 'vitest'

import {
  POLICY_FIELDS,
  POLICY_VARIABLE_OF,
  projectPolicyEnvOverrides,
  resolveRetention,
} from '../policy'

const server = (executionDays?: string, artifactDays?: string) => ({ executionDays, artifactDays })

describe('resolveRetention', () => {
  it('prefers the value of the project over the variable on the server', () => {
    expect(resolveRetention({ executionRetentionDays: 7 }, server('30', '60'))).toEqual({
      executions: { days: 7, source: 'ui' },
      artifacts: { days: 60, source: 'env', heldByExecutions: false },
    })
  })

  it('takes the variable when the project has no value', () => {
    expect(resolveRetention({}, server('30', '60'))).toEqual({
      executions: { days: 30, source: 'env' },
      artifacts: { days: 60, source: 'env', heldByExecutions: false },
    })
  })

  it('never lets artifacts expire before executions', () => {
    const { artifacts } = resolveRetention(
      { executionRetentionDays: 90, artifactRetentionDays: 10 },
      server(),
    )
    expect(artifacts).toEqual({ days: 90, source: 'ui', heldByExecutions: true })
  })

  it('gives artifacts the window of the executions when nobody set one for them', () => {
    const { artifacts } = resolveRetention({}, server('30'))
    expect(artifacts).toEqual({ days: 30, source: 'env', heldByExecutions: true })
  })

  it('keeps artifacts forever when executions are kept forever', () => {
    expect(resolveRetention({ artifactRetentionDays: 30 }, server())).toEqual({
      executions: { days: null, source: 'default' },
      artifacts: { days: null, source: 'default', heldByExecutions: true },
    })
  })

  it('keeps everything when nothing is set', () => {
    expect(resolveRetention({}, server())).toEqual({
      executions: { days: null, source: 'default' },
      artifacts: { days: null, source: 'default', heldByExecutions: false },
    })
  })

  it.each(['0', '-5', '', 'thirty'])('ignores %j on the server', (days) => {
    expect(resolveRetention({}, server(days, days)).executions).toEqual({
      days: null,
      source: 'default',
    })
  })
})

describe('POLICY_VARIABLE_OF', () => {
  it('names a variable for every setting of the page', () => {
    expect(Object.keys(POLICY_VARIABLE_OF).sort()).toEqual([...POLICY_FIELDS].sort())
  })

  it('names the variable that really sets it', () => {
    const { executionRetentionDays, artifactRetentionDays, ...overriding } = POLICY_VARIABLE_OF
    for (const [field, variable] of Object.entries(overriding)) {
      expect(projectPolicyEnvOverrides({ [variable]: '1' })).toHaveProperty(field)
    }
    expect(executionRetentionDays).toBe('FLAKEMETRY_EXECUTION_RETENTION_DAYS')
    expect(artifactRetentionDays).toBe('FLAKEMETRY_ARTIFACT_RETENTION_DAYS')
  })
})

import {
  type PolicyOverrides,
  type ResolvedRetention,
  resolveRetention,
} from '@flakemetry/contracts'

export const retentionOf = (stored: PolicyOverrides): ResolvedRetention =>
  resolveRetention(stored, {
    executionDays: process.env.FLAKEMETRY_EXECUTION_RETENTION_DAYS,
    artifactDays: process.env.FLAKEMETRY_ARTIFACT_RETENTION_DAYS,
  })

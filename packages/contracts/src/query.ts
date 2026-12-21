import { z } from 'zod'

import {
  ciProviderSchema,
  commitShaSchema,
  idSchema,
  jsonRecordSchema,
  runStatusSchema,
  storableTextSchema,
  testStatusSchema,
  timestampSchema,
} from './common'
import { reasonCodeSchema } from './entities/flaky-score'
import { rcaReportSchema } from './entities/rca-report'
import { artifactRefSchema } from './ingestion'

const testParamsSchema = jsonRecordSchema
  .nullable()
  .describe('The parameters that tell tests with one title apart, or null when it has none')

export const runCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  flaky: z.number().int().nonnegative(),
})

export const runListItemSchema = z.object({
  id: idSchema,
  branch: z.string(),
  commitSha: commitShaSchema,
  prNumber: z.number().int().positive().nullable(),
  ciProvider: ciProviderSchema,
  status: runStatusSchema,
  variant: z.string().nullable(),
  startedAt: timestampSchema,
  durationMs: z.number().int().nonnegative().nullable(),
  durationEstimated: z.boolean(),
  counts: runCountsSchema,
})

export const failureSetAsideSchema = z
  .enum(['mass', 'shared'])
  .describe(
    'Why a failure is left out of its test score: mass when most of the suite failed in the run, shared when many tests failed with the same error and this test passed on that commit in another run',
  )

export const executionListItemSchema = z.object({
  id: idSchema,
  testIdentityId: idSchema,
  filePath: z.string(),
  suite: z.string(),
  title: z.string(),
  params: testParamsSchema,
  status: testStatusSchema,
  attempt: z.number().int().min(1),
  startedAt: timestampSchema,
  durationMs: z.number().int().nonnegative(),
  errorMessage: z.string().nullable(),
  hasRca: z.boolean(),
  hasSpans: z.boolean(),
  setAside: failureSetAsideSchema.nullable(),
  artifacts: z.array(artifactRefSchema),
})

export const runDetailSchema = runListItemSchema.extend({
  trigger: z.string(),
  finishedAt: timestampSchema.nullable(),
  ciRunId: z.string().nullable(),
  ciRunUrl: z.string().url().nullable(),
  shardIndex: z.number().int().min(1).nullable(),
  shardTotal: z.number().int().min(1).nullable(),
  executions: z.array(executionListItemSchema),
})

export const testHistoryPointSchema = z.object({
  executionId: idSchema,
  runId: idSchema,
  commitSha: commitShaSchema,
  branch: z.string(),
  startedAt: timestampSchema,
  status: testStatusSchema,
  attempt: z.number().int().min(1),
  durationMs: z.number().int().nonnegative(),
  durationKnown: z.boolean(),
  errorMessage: z.string().nullable(),
  hasRca: z.boolean(),
  hasSpans: z.boolean(),
  hasArtifacts: z.boolean(),
})

export const identityStitchSchema = z.object({
  level: z.enum(['L2', 'L3', 'manual']),
  fromFingerprint: z.string(),
  fromFilePath: z.string().nullable(),
  fromTitle: z.string().nullable(),
  toFilePath: z.string(),
  toTitle: z.string(),
  confidence: z.number().min(0).max(1).nullable(),
  createdAt: timestampSchema,
  runStartedAt: timestampSchema.nullable(),
})

export const testDetailSchema = z.object({
  id: idSchema,
  fingerprint: z.string(),
  filePath: z.string(),
  suite: z.string(),
  title: z.string(),
  variant: z.string().nullable(),
  params: testParamsSchema,
  quarantined: z.boolean(),
  quarantineReason: z.string().nullable(),
  quarantineOverride: z
    .enum(['quarantined', 'released'])
    .nullable()
    .describe('Set when a person decided; null means the scorer is in charge'),
  quarantineOverrideAt: timestampSchema.nullable(),
  score: z.number().min(0).max(1).nullable(),
  reasonCodes: z.array(reasonCodeSchema),
  aliases: z.array(z.string()),
  stitches: z.array(identityStitchSchema),
  history: z.array(testHistoryPointSchema),
})

export const flakyTrendSchema = z.enum(['rising', 'falling', 'stable'])

export const flakyBoardItemSchema = z.object({
  testIdentityId: idSchema,
  filePath: z.string(),
  suite: z.string(),
  title: z.string(),
  variant: z.string().nullable(),
  params: testParamsSchema,
  score: z.number().min(0).max(1),
  flipRate: z.number().min(0).max(1),
  passOnRerunRate: z.number().min(0).max(1),
  trend: flakyTrendSchema,
  lastFlakedAt: timestampSchema.nullable(),
  quarantineCandidate: z.boolean(),
  quarantined: z.boolean(),
  owners: z.array(z.string()),
})

export const runsListInputSchema = z.object({
  branch: storableTextSchema.min(1).optional().describe('Restrict to one branch'),
  status: runStatusSchema.optional().describe('Restrict to one status'),
  since: timestampSchema.optional().describe('ISO timestamp lower bound'),
  until: timestampSchema.optional().describe('ISO timestamp upper bound'),
  cursor: idSchema.optional().describe('`nextCursor` from the previous page'),
  limit: z.number().int().min(1).max(100).default(20).describe('Page size, 1-100 (default 20)'),
})

export const runsListResultSchema = z.object({
  items: z.array(runListItemSchema),
  nextCursor: idSchema.nullable(),
})

export const runSummaryInputSchema = z.object({
  commitSha: commitShaSchema.describe('The commit, 7 to 40 hexadecimal characters'),
})

export const runGateInputSchema = runSummaryInputSchema.extend({
  baseBranch: z
    .string()
    .max(1000)
    .regex(/^\P{Cc}+$/u)
    .describe('The branch to compare with, up to 1,000 characters'),
  strictness: z
    .enum(['off', 'new', 'any'])
    .default('new')
    .describe('What blocks: `new` failures (default), `any` failing or flaky test, or `off`'),
})

export const runGetInputSchema = z.object({
  runId: idSchema.describe('Run id'),
})

export const testGetInputSchema = z.object({
  testIdentityId: idSchema.describe('Test identity id'),
  historyLimit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe('Executions to include, 1-200 (default 50)'),
})

export const flakyBoardInputSchema = z.object({
  limit: z.number().int().min(1).max(100).default(20).describe('Page size, 1-100 (default 20)'),
  minScore: z
    .number()
    .min(0)
    .max(1)
    .default(0)
    .describe('Only tests at or above this score, 0-1 (default 0)'),
  includeQuarantined: z
    .boolean()
    .default(true)
    .describe('`false` leaves the quarantined tests out (default `true`)'),
  quarantinedOnly: z
    .boolean()
    .optional()
    .describe('`true` returns only quarantined tests (default `false`)'),
  withSignalOnly: z
    .boolean()
    .optional()
    .describe(
      '`true` leaves out the tests that never failed and never needed a retry (default `false`). A failure in a run where most of the suite failed does not count',
    ),
  owner: storableTextSchema.min(1).optional().describe('Restrict to a CODEOWNERS owner'),
})

export const flakyBoardResultSchema = z.object({
  items: z.array(flakyBoardItemSchema),
})

export const rcaGetInputSchema = z.object({
  executionId: idSchema.describe('Execution id'),
})

export const rcaGetResultSchema = rcaReportSchema.nullable()

export const healthEventKindSchema = z.enum([
  'flaked',
  'stabilized',
  'quarantined',
  'unquarantined',
])

export const testHealthInputSchema = z.object({
  days: z.number().int().min(1).max(365).default(90).describe('Window in days, 1-365 (default 90)'),
  owner: storableTextSchema.min(1).optional().describe('Restrict to a CODEOWNERS owner'),
})

export const mttrSummarySchema = z.object({
  resolvedCount: z.number().int().nonnegative(),
  openCount: z.number().int().nonnegative(),
  meanMs: z.number().nonnegative().nullable(),
  medianMs: z.number().nonnegative().nullable(),
})

export const healthWeeklyPointSchema = z.object({
  weekStart: timestampSchema,
  introduced: z.number().int().nonnegative(),
  resolved: z.number().int().nonnegative(),
  passedOnRetry: z.number().int().nonnegative(),
})

export const quarantineTrendPointSchema = z.object({
  day: timestampSchema,
  count: z.number().int().nonnegative(),
})

export const reliabilityPointSchema = z.object({
  day: timestampSchema,
  passRate: z.number().min(0).max(1),
  total: z.number().int().nonnegative(),
})

export const testHealthResultSchema = z.object({
  rangeDays: z.number().int().positive(),
  mttr: mttrSummarySchema,
  weekly: z.array(healthWeeklyPointSchema),
  quarantine: z.object({
    currentBacklog: z.number().int().nonnegative(),
    trend: z.array(quarantineTrendPointSchema),
  }),
  reliabilityTrend: z.array(reliabilityPointSchema),
  passedOnRetry: z.number().int().nonnegative(),
  highestScore: z.number().min(0).max(1).nullable(),
})

export type RunsListInput = z.infer<typeof runsListInputSchema>
export type RunsListResult = z.infer<typeof runsListResultSchema>
export type RunGetInput = z.infer<typeof runGetInputSchema>
export type TestGetInput = z.infer<typeof testGetInputSchema>
export type FlakyBoardInput = z.infer<typeof flakyBoardInputSchema>
export type FlakyBoardResult = z.infer<typeof flakyBoardResultSchema>
export type RcaGetInput = z.infer<typeof rcaGetInputSchema>
export type RcaGetResult = z.infer<typeof rcaGetResultSchema>
export type HealthEventKind = z.infer<typeof healthEventKindSchema>
export type TestHealthInput = z.infer<typeof testHealthInputSchema>
export type MttrSummary = z.infer<typeof mttrSummarySchema>
export type HealthWeeklyPoint = z.infer<typeof healthWeeklyPointSchema>
export type QuarantineTrendPoint = z.infer<typeof quarantineTrendPointSchema>
export type ReliabilityPoint = z.infer<typeof reliabilityPointSchema>
export type TestHealthResult = z.infer<typeof testHealthResultSchema>
export type RunCounts = z.infer<typeof runCountsSchema>
export type RunListItem = z.infer<typeof runListItemSchema>
export type ExecutionListItem = z.infer<typeof executionListItemSchema>
export type RunDetail = z.infer<typeof runDetailSchema>
export type TestHistoryPoint = z.infer<typeof testHistoryPointSchema>
export type IdentityStitch = z.infer<typeof identityStitchSchema>
export type TestDetail = z.infer<typeof testDetailSchema>
export type FlakyTrend = z.infer<typeof flakyTrendSchema>
export type FlakyBoardItem = z.infer<typeof flakyBoardItemSchema>

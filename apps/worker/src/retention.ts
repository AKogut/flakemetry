import {
  normalizePolicyOverrides,
  projectPolicyEnvOverrides,
  resolveProjectPolicy,
} from '@flakemetry/contracts'
import {
  clearDeadPayloads,
  clearFinishedPayloads,
  deleteExecutions,
  executionsWithIds,
  type PrismaClient,
  storedExecutionCount,
} from '@flakemetry/db'
import {
  type ObjectStore,
  projectArtifactPrefix,
  pruneArtifacts,
  pruneArtifactsToSize,
} from '@flakemetry/storage'

import { pruneRawExecutions } from './rollups'

export interface RetentionGlobals {
  executionDays: number | null
  artifactDays: number | null
}

export interface RetentionInput {
  projectId: string
  orgId: string
  executionRetentionDays: number | null
  artifactRetentionDays: number | null
}

export interface RetentionPlan {
  projectId: string
  orgId: string
  executionDays: number | null
  artifactDays: number | null
}

const positive = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

export const parseRetentionGlobals = (
  env: Record<string, string | undefined>,
): RetentionGlobals => ({
  executionDays: positive(Number(env.FLAKEMETRY_EXECUTION_RETENTION_DAYS)),
  artifactDays: positive(Number(env.FLAKEMETRY_ARTIFACT_RETENTION_DAYS)),
})

export const resolveRetentionPlan = (
  input: RetentionInput,
  globals: RetentionGlobals,
): RetentionPlan => {
  const executionDays = positive(input.executionRetentionDays) ?? globals.executionDays
  let artifactDays = positive(input.artifactRetentionDays) ?? globals.artifactDays
  if (executionDays !== null) {
    artifactDays = Math.max(artifactDays ?? executionDays, executionDays)
  } else if (artifactDays !== null) {
    artifactDays = null
  }
  return { projectId: input.projectId, orgId: input.orgId, executionDays, artifactDays }
}

export const MEGABYTE = 1024 * 1024

const CAP_BATCH = 10_000

export const capRawExecutions = async (
  prisma: PrismaClient,
  projectId: string,
  maxExecutions: number,
): Promise<number> => {
  if (maxExecutions <= 0) return 0
  let pruned = 0
  for (;;) {
    const stored = await storedExecutionCount(prisma, projectId)
    const excess = stored - maxExecutions
    if (excess <= 0) return pruned
    const oldest = await prisma.testExecution.findMany({
      where: { projectId },
      orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
      take: Math.min(excess, CAP_BATCH),
      select: { id: true },
    })
    const count = await deleteExecutions(
      prisma,
      executionsWithIds(oldest.map((execution) => execution.id)),
    )
    pruned += count
    if (count === 0) return pruned
  }
}

export const DEAD_PAYLOAD_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

export interface RetentionOutcome {
  executionsPruned: number
  artifactsPruned: number
  payloadsCleared: number
}

const attempt = async (what: string, work: () => Promise<void>): Promise<boolean> => {
  try {
    await work()
    return true
  } catch (error) {
    process.stderr.write(`worker: retention of ${what} failed: ${String(error)}\n`)
    return false
  }
}

export const runRetentionSweep = async (
  prisma: PrismaClient,
  store: ObjectStore | null,
  env: Record<string, string | undefined>,
  now: Date = new Date(),
): Promise<RetentionOutcome> => {
  const globals = parseRetentionGlobals(env)
  const envOverrides = projectPolicyEnvOverrides(env)
  const projects = await prisma.project.findMany({
    select: {
      id: true,
      orgId: true,
      policy: true,
    },
  })
  const planned = projects.map((project) => ({
    plan: resolveRetentionPlan(
      {
        projectId: project.id,
        orgId: project.orgId,
        executionRetentionDays: project.policy?.executionRetentionDays ?? null,
        artifactRetentionDays: project.policy?.artifactRetentionDays ?? null,
      },
      globals,
    ),
    policy: resolveProjectPolicy({
      ui: normalizePolicyOverrides(project.policy),
      env: envOverrides,
    }),
  }))

  const outcome: RetentionOutcome = { executionsPruned: 0, artifactsPruned: 0, payloadsCleared: 0 }

  await attempt('finished jobs', async () => {
    outcome.payloadsCleared += await clearFinishedPayloads(prisma)
  })

  const keptAnOldExecution = new Set<string>()
  for (const { plan, policy } of planned) {
    const { projectId, executionDays } = plan
    const pruned = await attempt(`executions of project ${projectId}`, async () => {
      if (executionDays !== null) {
        outcome.executionsPruned += await pruneRawExecutions(prisma, {
          olderThanDays: executionDays,
          projectId,
          now,
        })
      }
      outcome.executionsPruned += await capRawExecutions(
        prisma,
        projectId,
        policy.storageMaxExecutions.value,
      )
    })
    if (!pruned) keptAnOldExecution.add(projectId)

    await attempt(`dead jobs of project ${projectId}`, async () => {
      const days = Math.min(DEAD_PAYLOAD_DAYS, executionDays ?? DEAD_PAYLOAD_DAYS)
      outcome.payloadsCleared += await clearDeadPayloads(
        prisma,
        projectId,
        new Date(now.getTime() - days * DAY_MS),
      )
    })
  }

  if (!store) return outcome
  for (const { plan, policy } of planned) {
    const { projectId, orgId, artifactDays } = plan
    await attempt(`artifacts of project ${projectId}`, async () => {
      const prefix = projectArtifactPrefix(orgId, projectId)
      if (artifactDays !== null && !keptAnOldExecution.has(projectId)) {
        const result = await pruneArtifacts(store, { prefix, olderThanDays: artifactDays, now })
        outcome.artifactsPruned += result.deleted.length
      }
      if (policy.storageMaxArtifactMb.value > 0) {
        const result = await pruneArtifactsToSize(store, {
          prefix,
          maxBytes: policy.storageMaxArtifactMb.value * MEGABYTE,
        })
        outcome.artifactsPruned += result.deleted.length
      }
    })
  }

  return outcome
}

const RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000

export const startRetention = (
  prisma: PrismaClient,
  store: ObjectStore | null,
  env: Record<string, string | undefined> = process.env,
): void => {
  const sweep = (): void => {
    void runRetentionSweep(prisma, store, env)
      .then(({ executionsPruned, artifactsPruned, payloadsCleared }) => {
        if (executionsPruned > 0)
          process.stdout.write(`worker: pruned ${executionsPruned} raw execution(s)\n`)
        if (artifactsPruned > 0)
          process.stdout.write(`worker: pruned ${artifactsPruned} expired artifact(s)\n`)
        if (payloadsCleared > 0)
          process.stdout.write(`worker: cleared the payload of ${payloadsCleared} settled job(s)\n`)
      })
      .catch((error: unknown) => {
        process.stderr.write(`worker: retention sweep failed ${String(error)}\n`)
      })
  }

  sweep()
  setInterval(sweep, RETENTION_INTERVAL_MS).unref()
}

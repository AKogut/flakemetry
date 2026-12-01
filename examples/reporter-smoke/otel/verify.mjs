import { readFileSync } from 'node:fs'

import { largeRun } from './large-run.mjs'

const smallRun = JSON.parse(readFileSync(new URL('./run.json', import.meta.url), 'utf8'))

const shapeOf = (run) => {
  const cases = run.spans.filter((span) => span.name === 'test.case')
  return {
    cases: cases.length,
    steps: run.spans.length - cases.length - 1,
    failures: cases.filter((span) => span.attributes['test.status'] === 'fail').length,
    retries: cases.filter((span) => span.attributes['test.attempt'] > 1).length,
  }
}

const GROUPS = [
  {
    baseline: 'oteljson',
    runners: [
      'oteljson',
      'otelprotobuf',
      'otelprotobufgzip',
      'otelpython',
      'otelgrpc',
      'otelgrpcgzip',
      'otelpythongrpc',
      'otelcollector',
    ],
    shape: shapeOf(smallRun),
    sentinel: 'sentinel-otel-failure',
    against: 'the same spans sent as JSON',
  },
  {
    baseline: 'otellargeone',
    runners: [
      'otellargeone',
      'otellargejs',
      'otellargepython',
      'otellargegrpc',
      'otellargepythongrpc',
      'otellargecollector',
    ],
    shape: shapeOf(largeRun()),
    sentinel: 'sentinel-otel-large',
    against: 'the same run sent in one export',
  },
]

export const OTEL_RUNNERS = GROUPS.flatMap((group) => group.runners)

const TIMEOUT_MS = 120_000
const POLL_MS = 2_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const snapshot = async (prisma, projectId) => {
  const runs = await prisma.run.findMany({
    where: { projectId },
    omit: { id: true, orgId: true, projectId: true, gitDiffStat: true },
  })
  const executions = await prisma.testExecution.findMany({
    where: { projectId },
    orderBy: { ordinal: 'asc' },
    omit: {
      orgId: true,
      projectId: true,
      runId: true,
      testIdentityId: true,
      errorSignatureId: true,
    },
    include: {
      identity: {
        select: {
          fingerprint: true,
          filePath: true,
          suite: true,
          title: true,
          paramsHash: true,
          params: true,
        },
      },
      errorSignature: {
        select: { normalizedHash: true, sampleMessage: true, stackTemplate: true },
      },
    },
  })
  const ordinalOf = new Map(executions.map((execution) => [execution.id, execution.ordinal]))
  const jobs = await prisma.ingestionJob.findMany({
    where: { projectId },
    select: { payload: true },
  })
  return {
    runs,
    executions: executions.map(({ id: _id, mergedFromIdentityId: _merged, retryOf, ...rest }) => ({
      ...rest,
      retryOf: retryOf ? ordinalOf.get(retryOf) : null,
    })),
    payloads: jobs.map((job) => JSON.stringify(job.payload)),
  }
}

const settled = (state, shape) =>
  state.runs.length === 1 &&
  state.executions.length === shape.cases &&
  state.executions.some((execution) => execution.errorSignature)

const load = async (prisma, projectId, shape) => {
  const deadline = Date.now() + TIMEOUT_MS
  let state = await snapshot(prisma, projectId)
  while (!settled(state, shape) && Date.now() < deadline) {
    await sleep(POLL_MS)
    state = await snapshot(prisma, projectId)
  }
  return state
}

const describe = (state) => {
  const retries = state.executions.filter((execution) => execution.attempt > 1).length
  const spans = state.executions.reduce(
    (total, execution) => total + (Array.isArray(execution.spans) ? execution.spans.length : 0),
    0,
  )
  return `${state.runs.length} run, ${state.executions.length} executions, ${retries} ${retries === 1 ? 'retry' : 'retries'}, ${spans} spans`
}

const checkBaseline = (group, baseline, problems) => {
  const { shape, sentinel } = group
  const failed = baseline.executions.filter((execution) => execution.status === 'fail')
  if (
    failed.length !== shape.failures ||
    !failed.every((execution) => execution.errorMessage?.includes(sentinel))
  ) {
    problems.push(`${group.baseline}: the failures arrived without their message`)
  }
  const spans = baseline.executions.flatMap((execution) => execution.spans ?? [])
  if (spans.length !== shape.steps) {
    problems.push(
      `${group.baseline}: expected ${shape.steps} spans under the cases, stored ${spans.length}`,
    )
  }
  const retried = baseline.executions.filter((execution) => execution.attempt === 2)
  if (
    retried.length !== shape.retries ||
    !retried.every((execution) => execution.retryOf === execution.ordinal - 1)
  ) {
    problems.push(`${group.baseline}: a second attempt is not linked to the first`)
  }
}

export const verifyOtel = async (prisma, env = process.env) => {
  const problems = []
  const lines = []

  for (const group of GROUPS) {
    const states = new Map()
    for (const runner of group.runners) {
      const projectId = env[`${runner.toUpperCase()}_PROJECT_ID`]
      if (!projectId) {
        problems.push(`${runner}: no project id in the environment — provisioning did not run`)
        continue
      }
      const state = await load(prisma, projectId, group.shape)
      if (state.runs.length === 0) {
        problems.push(`${runner}: no run arrived, so the exporter never delivered`)
        continue
      }
      if (!settled(state, group.shape)) {
        problems.push(
          `${runner}: expected 1 run and ${group.shape.cases} executions, stored ${describe(state)}`,
        )
        continue
      }
      states.set(runner, state)
    }

    const baseline = states.get(group.baseline)
    if (baseline) checkBaseline(group, baseline, problems)

    for (const [runner, state] of states) {
      if (!baseline || runner === group.baseline) continue
      const differences = ['runs', 'executions', 'payloads'].filter(
        (part) => JSON.stringify(state[part]) !== JSON.stringify(baseline[part]),
      )
      if (differences.length > 0) {
        problems.push(`${runner}: ${differences.join(', ')} differ from ${group.against}`)
      }
    }

    for (const [runner, state] of states) {
      const same = runner === group.baseline ? 'the baseline' : `identical to ${group.baseline}`
      lines.push(`${runner}: ${describe(state)}, error text intact, ${same}`)
    }
  }

  if (problems.length === 0) process.stdout.write(`${lines.join('\n')}\n`)
  return problems
}

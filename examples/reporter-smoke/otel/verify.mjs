import { readFileSync } from 'node:fs'

const BASELINE = 'oteljson'
export const OTEL_RUNNERS = [BASELINE, 'otelprotobuf', 'otelprotobufgzip', 'otelpython']

const run = JSON.parse(readFileSync(new URL('./run.json', import.meta.url), 'utf8'))
const CASES = run.spans.filter((span) => span.name === 'test.case').length
const STEPS = run.spans.length - CASES - 1
const SENTINEL = 'sentinel-otel-failure'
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

const settled = (state) =>
  state.runs.length === 1 &&
  state.executions.length === CASES &&
  state.executions.some((execution) => execution.errorSignature)

const load = async (prisma, projectId) => {
  const deadline = Date.now() + TIMEOUT_MS
  let state = await snapshot(prisma, projectId)
  while (!settled(state) && Date.now() < deadline) {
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
  return `${state.runs.length} run, ${state.executions.length} executions, ${retries} retry, ${spans} spans`
}

export const verifyOtel = async (prisma, env = process.env) => {
  const states = new Map()
  const problems = []

  for (const runner of OTEL_RUNNERS) {
    const projectId = env[`${runner.toUpperCase()}_PROJECT_ID`]
    if (!projectId) {
      problems.push(`${runner}: no project id in the environment — provisioning did not run`)
      continue
    }
    const state = await load(prisma, projectId)
    if (state.runs.length === 0) {
      problems.push(`${runner}: no run arrived, so the exporter never delivered`)
      continue
    }
    if (!settled(state)) {
      problems.push(`${runner}: expected 1 run and ${CASES} executions, stored ${describe(state)}`)
      continue
    }
    states.set(runner, state)
  }

  const baseline = states.get(BASELINE)
  if (baseline) {
    const failed = baseline.executions.filter((execution) => execution.status === 'fail')
    if (failed.length !== 1 || !failed[0].errorMessage?.includes(SENTINEL)) {
      problems.push(`${BASELINE}: the failure arrived without its message`)
    }
    const spans = baseline.executions.flatMap((execution) => execution.spans ?? [])
    if (spans.length !== STEPS) {
      problems.push(`${BASELINE}: expected ${STEPS} spans under the cases, stored ${spans.length}`)
    }
    const retried = baseline.executions.find((execution) => execution.attempt === 2)
    if (retried?.retryOf !== 0)
      problems.push(`${BASELINE}: the second attempt is not linked to the first`)
  }

  for (const [runner, state] of states) {
    if (!baseline || runner === BASELINE) continue
    const differences = ['runs', 'executions', 'payloads'].filter(
      (part) => JSON.stringify(state[part]) !== JSON.stringify(baseline[part]),
    )
    if (differences.length > 0) {
      problems.push(`${runner}: ${differences.join(', ')} differ from the same spans sent as JSON`)
    }
  }

  if (problems.length === 0) {
    for (const [runner, state] of states) {
      const same = runner === BASELINE ? 'the baseline' : `identical to ${BASELINE}`
      process.stdout.write(`${runner}: ${describe(state)}, error text intact, ${same}\n`)
    }
  }
  return problems
}

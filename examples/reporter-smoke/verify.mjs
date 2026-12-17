import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { getPrismaClient } from '@flakemetry/db'

import { verifyOtel } from './otel/verify.mjs'

const RUNNERS = ['playwright', 'vitest', 'vitest5', 'jest', 'jestshards', 'vitestshards']
const EXPECTED_RUNS = { jestshards: 2, vitestshards: 2 }
const EXPECTED_EXECUTIONS = 3
const EXPECTED_FLAKY = { jest: ['records a test that passes on its second try'] }
const TIMEOUT_MS = 120_000
const POLL_MS = 2_000

const prisma = getPrismaClient()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const inspect = async (projectId) => {
  const executions = await prisma.testExecution.findMany({
    where: { projectId },
    select: { status: true, errorMessage: true, identity: { select: { title: true } } },
  })
  const runs = await prisma.run.count({ where: { projectId } })
  return { runs, executions }
}

const failures = []

for (const runner of RUNNERS) {
  const projectId = process.env[`${runner.toUpperCase()}_PROJECT_ID`]
  if (!projectId) {
    failures.push(`${runner}: no project id in the environment — provisioning did not run`)
    continue
  }

  // The worker processes asynchronously, so absence has to be waited out before it
  // counts as absence.
  const expectedRuns = EXPECTED_RUNS[runner] ?? 1
  const expectedFlaky = EXPECTED_FLAKY[runner] ?? []
  const expectedExecutions = EXPECTED_EXECUTIONS + expectedFlaky.length
  const deadline = Date.now() + TIMEOUT_MS
  let state = await inspect(projectId)
  while (
    (state.executions.length < expectedExecutions || state.runs < expectedRuns) &&
    Date.now() < deadline
  ) {
    await sleep(POLL_MS)
    state = await inspect(projectId)
  }

  if (state.runs === 0) {
    failures.push(
      `${runner}: no run arrived. The suite ran and passed its own assertions, so the reporter ` +
        `was either never invoked or never delivered — this is the failure mode that shipped ` +
        `broken once already.`,
    )
    continue
  }
  if (state.runs !== expectedRuns) {
    failures.push(
      `${runner}: expected ${expectedRuns} run(s), stored ${state.runs}. Each shard is its own ` +
        `run; a missing one was dropped as a re-delivery of another.`,
    )
    continue
  }
  if (state.executions.length !== expectedExecutions) {
    failures.push(
      `${runner}: expected ${expectedExecutions} executions, stored ${state.executions.length}`,
    )
    continue
  }

  const failed = state.executions.filter((execution) => execution.status === 'fail')
  if (failed.length !== 1) {
    failures.push(`${runner}: expected exactly one failing execution, stored ${failed.length}`)
    continue
  }
  if (!failed[0]?.errorMessage?.includes(`sentinel-${runner}-failure`)) {
    failures.push(
      `${runner}: the failure arrived without its message — got ${JSON.stringify(failed[0]?.errorMessage)}`,
    )
    continue
  }

  const flaky = state.executions
    .filter((execution) => execution.status === 'flaky')
    .map((execution) => execution.identity.title)
  if (flaky.sort().join() !== expectedFlaky.join()) {
    failures.push(
      `${runner}: expected ${JSON.stringify(expectedFlaky)} as flaky, stored ${JSON.stringify(flaky)}`,
    )
    continue
  }

  process.stdout.write(
    `${runner}: ${state.runs} run, ${state.executions.length} executions, ${flaky.length} flaky, error text intact\n`,
  )
}

const verifyMatrix = async () => {
  const projectId = process.env.PLAYWRIGHTPROJECTS_PROJECT_ID
  if (!projectId) return ['playwright matrix: no project id in the environment']

  const deadline = Date.now() + TIMEOUT_MS
  let scores = await prisma.flakyScore.findMany({
    where: { projectId },
    include: { identity: { select: { title: true, params: true } } },
  })
  while (scores.length < 6 && Date.now() < deadline) {
    await sleep(POLL_MS)
    scores = await prisma.flakyScore.findMany({
      where: { projectId },
      include: { identity: { select: { title: true, params: true } } },
    })
  }

  const problems = []
  const runs = await prisma.run.count({ where: { projectId } })
  if (runs !== 3) problems.push(`expected a run per job of the matrix, stored ${runs}`)
  if (scores.length !== 6) problems.push(`expected 2 tests on 3 browsers, stored ${scores.length}`)

  const variants = new Set(scores.map((score) => score.identity.params?.variant))
  for (const browser of ['chromium', 'firefox', 'webkit']) {
    if (!variants.has(browser)) problems.push(`no identity carries the variant ${browser}`)
  }

  const onlyWebkit = scores.filter((score) => score.identity.title.includes('webkit only'))
  if (onlyWebkit.some((score) => score.sameShaVariance !== 0)) {
    problems.push('a failure on one browser was read as different results on one commit')
  }
  return problems.map((problem) => `playwright matrix: ${problem}`)
}

failures.push(...(await verifyMatrix()))

const WDIO_PASS = 'records a passing test'
const WDIO_FAIL = 'records a failing test'
const WDIO_RETRIED = 'records a test that passes on its second attempt'
const WDIO_VARIANTS = ['chrome', 'narrow']
const WDIO_WORKERS = 2
const WDIO_EXECUTIONS = 8

const verifyWdio = async (runner) => {
  const projectId = process.env[`${runner.toUpperCase()}_PROJECT_ID`]
  if (!projectId) return [`${runner}: no project id in the environment — provisioning did not run`]

  const load = async () => ({
    runs: await prisma.run.count({ where: { projectId } }),
    executions: await prisma.testExecution.findMany({
      where: { projectId },
      select: {
        status: true,
        attempt: true,
        retryOf: true,
        errorMessage: true,
        spans: true,
        identity: { select: { title: true, params: true } },
      },
    }),
  })

  const deadline = Date.now() + TIMEOUT_MS
  let state = await load()
  while (
    (state.executions.length < WDIO_EXECUTIONS || state.runs < WDIO_WORKERS) &&
    Date.now() < deadline
  ) {
    await sleep(POLL_MS)
    state = await load()
  }

  if (state.runs === 0) {
    return [
      `${runner}: no run arrived. The suite ran, so the reporter was either never invoked or never delivered.`,
    ]
  }

  const problems = []
  if (state.runs !== WDIO_WORKERS) {
    problems.push(
      `expected a run per worker (${WDIO_WORKERS}), stored ${state.runs}. A missing one was dropped as a re-delivery of another worker's batch.`,
    )
  }
  if (state.executions.length !== WDIO_EXECUTIONS) {
    problems.push(
      `expected ${WDIO_EXECUTIONS} executions, three tests and a retry on each of two capabilities, stored ${state.executions.length}`,
    )
  }

  let spans = 0
  for (const variant of WDIO_VARIANTS) {
    const own = state.executions.filter(
      (execution) => execution.identity.params?.variant === variant,
    )
    const outcome = (title) =>
      own
        .filter((execution) => execution.identity.title === title)
        .map((execution) => `${execution.attempt}:${execution.status}`)
        .sort()
        .join(',')
    if (outcome(WDIO_PASS) !== '1:pass') {
      problems.push(`${variant}: the passing test arrived as "${outcome(WDIO_PASS)}"`)
    }
    if (outcome(WDIO_FAIL) !== '1:fail') {
      problems.push(`${variant}: the failing test arrived as "${outcome(WDIO_FAIL)}"`)
    }
    if (outcome(WDIO_RETRIED) !== '1:fail,2:flaky') {
      problems.push(
        `${variant}: the retried test arrived as "${outcome(WDIO_RETRIED)}", not a failed first attempt and a flaky second`,
      )
    }
    const failure = own.find((execution) => execution.identity.title === WDIO_FAIL)
    if (!failure?.errorMessage?.includes('sentinel-wdio-failure')) {
      problems.push(
        `${variant}: the failure arrived without its message — got ${JSON.stringify(failure?.errorMessage)}`,
      )
    }
    const second = own.find(
      (execution) => execution.identity.title === WDIO_RETRIED && execution.attempt === 2,
    )
    if (second && !second.retryOf) {
      problems.push(`${variant}: the second attempt is not linked to the first`)
    }
    const passing = own.find((execution) => execution.identity.title === WDIO_PASS)
    const names = (Array.isArray(passing?.spans) ? passing.spans : []).map((span) => span.name)
    if (!names.includes('navigateTo') || !names.includes('elementClick')) {
      problems.push(
        `${variant}: the passing test has no WebdriverIO command spans — got ${JSON.stringify(names)}`,
      )
    }
    for (const execution of own)
      spans += Array.isArray(execution.spans) ? execution.spans.length : 0
  }

  const out = join(runner, 'out')
  const files = existsSync(out)
    ? readdirSync(out).filter((file) => /^flakemetry-results-\d+-\d+\.json$/.test(file))
    : []
  if (files.length !== WDIO_WORKERS) {
    problems.push(
      `expected a results file per worker, found ${files.length > 0 ? files.join(', ') : 'none'}`,
    )
  }

  if (problems.length === 0) {
    const retries = state.executions.filter((execution) => execution.attempt > 1).length
    process.stdout.write(
      `${runner}: ${state.runs} runs, ${state.executions.length} executions, ${retries} retries, ${spans} spans, ${files.length} results files, error text intact\n`,
    )
  }
  return problems.map((problem) => `${runner}: ${problem}`)
}

for (const runner of ['wdio9', 'wdio10']) failures.push(...(await verifyWdio(runner)))

failures.push(...(await verifyOtel(prisma)))

await prisma.$disconnect()

if (failures.length > 0) {
  for (const failure of failures) process.stderr.write(`${failure}\n`)
  process.exit(1)
}

process.stdout.write('every reporter delivered\n')

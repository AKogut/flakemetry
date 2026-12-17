import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HERE = import.meta.dirname
const LARGE_RUN = 5400
const BUDGET_MS = 2_000
const BUDGET_SLACK_MS = 10_000
const HUNG_RUNNER_MS = 180_000
const CI_VARIABLES = /^(FLAKEMETRY_|GITHUB_|GITLAB_|CI_|CIRCLE|JENKINS_)/

const RUNNERS = {
  jest: {
    command: ['jest', '--config', 'exit-codes/jest.config.mjs'],
    reporter: ['--reporters=default', '--reporters=@flakemetry/jest-reporter'],
  },
  vitest: {
    command: ['vitest', 'run', '--config', 'exit-codes/vitest.config.ts'],
    reporter: ['--reporter=default', '--reporter=@flakemetry/vitest-reporter'],
  },
  playwright: {
    command: ['playwright', 'test', '--config', 'exit-codes/playwright.config.ts'],
    reporter: ['--reporter=dot,@flakemetry/playwright-reporter'],
  },
}

const directory = mkdtempSync(join(tmpdir(), 'flakemetry-exit-codes-'))
const fileInTheWay = join(directory, 'taken')
writeFileSync(fileInTheWay, 'a file, not a directory')

const received = []
const server = createServer((request, response) => {
  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => {
    response.writeHead(202, { 'content-type': 'application/json' })
    if (request.url !== '/v1/ingest') return response.end('{"items":[]}')
    const batch = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    received.push(batch)
    const ack = { receiptId: 'receipt-1', acceptedExecutions: batch.executions.length }
    return response.end(JSON.stringify(ack))
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

const silent = createServer(() => {})
await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve))

const delivery = {
  FLAKEMETRY_ENDPOINT: `http://127.0.0.1:${server.address().port}`,
  FLAKEMETRY_TOKEN: 'fmk_smoke',
  FLAKEMETRY_TRANSPORT: 'json',
}

const CASES = [
  {
    name: `${LARGE_RUN} passing tests`,
    suite: 'large',
    exit: 0,
    env: delivery,
    written: LARGE_RUN,
    sent: LARGE_RUN,
  },
  {
    name: 'a commit that is not a SHA',
    suite: 'passing',
    exit: 0,
    env: { ...delivery, FLAKEMETRY_COMMIT_SHA: 'v1.2.3' },
    written: 1,
    sent: 1,
    says: /the commit was left out of the run \("v1\.2\.3" is not a commit SHA\)/,
  },
  {
    name: 'an error with no message',
    suite: 'no-message',
    exit: 1,
    env: delivery,
    written: 1,
    sent: 1,
  },
  {
    name: 'a results file that cannot be written',
    suite: 'passing',
    exit: 0,
    env: { ...delivery, FLAKEMETRY_OUTPUT_FILE: join(fileInTheWay, 'results.json') },
    written: 0,
    sent: 1,
    says: /the results file was not written \(.+\)/,
  },
  {
    name: 'a server that is not there',
    suite: 'passing',
    exit: 0,
    env: { ...delivery, FLAKEMETRY_ENDPOINT: 'http://flakemetry.invalid' },
    written: 1,
    sent: 0,
    says: /upload skipped \(.+\)/,
  },
  {
    name: `a server that accepts and never answers, with ${BUDGET_MS} ms to spend`,
    suite: 'passing',
    exit: 0,
    env: {
      FLAKEMETRY_ENDPOINT: `http://127.0.0.1:${silent.address().port}`,
      FLAKEMETRY_TOKEN: delivery.FLAKEMETRY_TOKEN,
      FLAKEMETRY_DELIVERY_BUDGET_MS: String(BUDGET_MS),
    },
    written: 1,
    sent: 0,
    says: /upload skipped \(the delivery budget of 2 s is spent.*\)/,
    extraMs: BUDGET_MS + BUDGET_SLACK_MS,
  },
]

const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !CI_VARIABLES.test(name)),
)

const run = (runner, suite, reporter, env) =>
  new Promise((resolve, reject) => {
    const startedAt = performance.now()
    const [bin, ...args] = RUNNERS[runner].command
    const child = spawn(join(HERE, 'node_modules', '.bin', bin), [...args, suite, ...reporter], {
      cwd: HERE,
      env: { ...cleanEnv, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: HUNG_RUNNER_MS,
    })
    let output = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => {
      output += chunk
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (exit) =>
      resolve({ exit, output, stderr, tookMs: performance.now() - startedAt }),
    )
  })

const problemsOf = (wanted, { alone, reported, resultsFile }) => {
  const problems = []
  const expect = (what, actual, expected) => {
    if (actual !== expected) problems.push(`${what}: expected ${expected}, got ${actual}`)
  }
  expect('exit code without the reporter', alone.exit, wanted.exit)
  expect('exit code with the reporter', reported.exit, alone.exit)

  const written = existsSync(resultsFile)
    ? JSON.parse(readFileSync(resultsFile, 'utf8')).executions
    : []
  const sent = received.flatMap((batch) => batch.executions)
  expect('executions in the results file', written.length, wanted.written)
  expect('executions the server received', sent.length, wanted.sent)
  expect('CI runs the server received', new Set(received.map(runOf)).size, wanted.sent > 0 ? 1 : 0)
  if (wanted.exit !== 0) {
    expect('error messages sent', sent.filter((test) => test.error?.message).length, wanted.sent)
  }

  const lines = reported.stderr
    .split('\n')
    .filter(
      (line) => line.startsWith('flakemetry:') && !/synced CODEOWNERS|CODEOWNERS sync/.test(line),
    )
  expect('lines on stderr', lines.length, wanted.says ? 1 : 0)
  if (wanted.says && !wanted.says.test(lines[0] ?? '')) {
    problems.push(`stderr does not say why: ${JSON.stringify(lines)}`)
  }
  const extraMs = Math.round(reported.tookMs - alone.tookMs)
  if (wanted.extraMs && extraMs > wanted.extraMs) {
    problems.push(`the reporter held the runner for ${extraMs} ms, over ${wanted.extraMs}`)
  }
  if (reported.output.includes('ZodError')) problems.push('the output holds a ZodError')
  return problems
}

const runOf = (batch) => batch.resource.ciRunId ?? batch.idempotencyKey

let failed = false
for (const runner of Object.keys(RUNNERS)) {
  const baselines = new Map()
  for (const wanted of CASES) {
    if (!baselines.has(wanted.suite)) {
      baselines.set(wanted.suite, await run(runner, wanted.suite, [], {}))
    }
    const alone = baselines.get(wanted.suite)
    const resultsFile = join(directory, `${runner}.json`)
    rmSync(resultsFile, { force: true })
    received.length = 0

    const env = { FLAKEMETRY_OUTPUT_FILE: resultsFile, ...wanted.env }
    const reported = await run(runner, wanted.suite, RUNNERS[runner].reporter, env)

    const problems = problemsOf(wanted, { alone, reported, resultsFile })
    const seconds = ((reported.tookMs - alone.tookMs) / 1000).toFixed(1)
    const verdict = `exit ${alone.exit} without the reporter, ${reported.exit} with it, ${seconds} s more`
    console.log(`${problems.length > 0 ? 'FAIL' : 'ok  '} ${runner}, ${wanted.name}: ${verdict}`)
    if (problems.length === 0) continue
    failed = true
    for (const problem of problems) console.error(`     ${problem}`)
    console.error(reported.output.split('\n').slice(-20).join('\n'))
  }
}

server.close()
silent.close()
rmSync(directory, { recursive: true, force: true })
if (failed) process.exit(1)

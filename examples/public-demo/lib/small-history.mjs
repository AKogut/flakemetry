import { computeErrorSignature, computeFingerprint, hashParams, scrubText } from '@flakemetry/core'

import { MOBILE_RUNNERS } from '../projects.mjs'
import { noTestsBatch } from './batches.mjs'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const ROUNDS_PER_COMMIT = 2
const KEY_OF_EARLIER_SIGNATURES = '0'.repeat(40)

const CART_TEST = 'the cart keeps two items @smoke'
const SCRIPT = '<script>alert(1)</script>'

export const HARD_NAMES = {
  signInFile: 'apps/web/src/lib/__tests__/sign-in-errors.test.ts',
  signInTest: 'sign-in errors > sends a visitor back to /sign-in?callbackUrl=%2Fprojects',
  markupTest: `types ${SCRIPT} into the "name" field and reads it back`,
  markupSuite: 'Checkout <form action="/sign-in">',
  markupCase: `TC-TASK-002 adds a task called ${SCRIPT}`,
  markupStep: `Fill "${SCRIPT}" locator('<form action="/sign-in">')`,
}

export const addressError = (web) => `page.goto: net::ERR_CONNECTION_REFUSED at ${web}/sign-in`

export const LIKELY_CAUSES = {
  playwright: 'The shop was not up yet when the browser opened it, so <form> never rendered.',
  flakemetry: 'The visitor was sent to /sign-in without the page to come back to.',
}

const ANALYSIS_MODEL = 'saved-analysis'

const steps = (...names) => ['Before Hooks', ...names, 'After Hooks']

const suitesFor = (web) => [
  {
    slug: 'playwright',
    variants: ['chromium', 'firefox', 'webkit'],
    rounds: 4,
    hoursBetween: 48,
    attemptsOfFailure: 2,
    passedInCi: ['firefox/1'],
    tests: [
      {
        filePath: 'login.spec.ts',
        suite: 'Sign in',
        title: 'a locked out user stays on /sign-in',
        durationMs: 1400,
        steps: steps(`Navigate to "${web}/sign-in"`, 'Click getByRole("button")'),
        fail: ['webkit/3'],
        error: { type: 'Error', message: addressError(web), stack: null },
      },
      {
        filePath: 'cart.spec.ts',
        suite: '',
        title: CART_TEST,
        durationMs: 2100,
        steps: steps('Navigate to "/cart"', 'Expect "toHaveCount"'),
        fail: ['webkit/3'],
        error: { type: 'Error', message: addressError(web), stack: null },
      },
      {
        filePath: 'checkout.spec.ts',
        suite: HARD_NAMES.markupSuite,
        title: HARD_NAMES.markupTest,
        durationMs: 3200,
        steps: steps(HARD_NAMES.markupStep, 'Expect "toHaveText"'),
        flaky: ['webkit/1', 'webkit/2', 'firefox/3'],
        error: {
          type: 'Error',
          message: `expect(locator).toHaveText(expected)\n\nExpected: "${SCRIPT}"\nReceived: ""`,
          stack: 'Error: expect(locator).toHaveText(expected)\n    at checkout.spec.ts:21:5',
        },
      },
      {
        filePath: 'problem-user.spec.ts',
        suite: 'Known defects',
        title: 'every product has its own picture',
        durationMs: 900,
        steps: steps('Expect "toHaveAttribute"'),
        fail: ['firefox/1'],
        error: { type: 'Error', message: 'expected 6 pictures, found 1', stack: null },
      },
    ],
  },
  {
    slug: 'restful-booker',
    variants: ['live', 'local'],
    rounds: 5,
    hoursBetween: 48,
    attemptsOfFailure: 1,
    noTests: ['live/2'],
    tests: [
      {
        filePath: 'tests/smoke/rooms.test.ts',
        title: 'room service @smoke > returns a created room by id',
        durationMs: 580,
        fail: ['live/1', 'live/3'],
        error: {
          type: 'AssertionError',
          message: 'expected 500 to be 200',
          stack: 'AssertionError: expected 500 to be 200\n    at tests/smoke/rooms.test.ts:18:27',
        },
      },
      {
        filePath: 'tests/auth/sign-in.test.ts',
        title: 'auth service > POST /sign-in rejects a wrong password',
        durationMs: 210,
        flaky: ['live/4'],
        error: { type: 'Error', message: 'socket hang up', stack: null },
      },
      {
        filePath: 'tests/contract/services.contract.test.ts',
        title: 'response contracts @contract > rooms match RoomList',
        durationMs: 150,
        skip: ['live/0', 'live/1', 'live/3', 'live/4'],
      },
    ],
  },
  {
    slug: 'mobile',
    variants: MOBILE_RUNNERS,
    rounds: 4,
    hoursBetween: 48,
    attemptsOfFailure: 1,
    canceled: ['espresso/2'],
    allFail: ['appium-ios/1'],
    sharedError: {
      type: 'Error',
      message: 'The app showed neither the Login nor the Home screen',
      stack: null,
    },
    tests: [
      {
        filePath: 'TaskFlow',
        suite: 'Tasks',
        title: HARD_NAMES.markupCase,
        durationMs: 22_000,
        fail: ['appium-android/3'],
        flaky: ['xcuitest/0', 'xcuitest/2'],
        error: { type: null, message: 'Failed to tap the button "Add"', stack: null },
      },
      ...[
        ['AuthFlow', 'TC-AUTH-001 a valid login opens the home screen', 66_000],
        ['TaskFlow', 'TC-TASK-001 an empty list says so', 9000],
        ['TaskFlow', 'TC-TASK-003 a finished task moves to the end', 17_000],
        ['TaskSort', 'TC-SORT-001 sorts by due date', 12_000],
        ['TaskSort', 'TC-SORT-002 keeps the order after a restart', 31_000],
      ].map(([suite, title, durationMs]) => ({ filePath: suite, suite, title, durationMs })),
    ],
  },
  {
    slug: 'flakemetry',
    variants: [undefined],
    rounds: 35,
    hoursBetween: 8,
    attemptsOfFailure: 1,
    tests: [
      {
        filePath: HARD_NAMES.signInFile,
        title: HARD_NAMES.signInTest,
        durationMs: 12,
        fail: ['20', '33'],
        error: {
          type: 'AssertionError',
          message: `expected '/sign-in' to be '/sign-in?callbackUrl=%2Fprojects'`,
          stack: `AssertionError: expected '/sign-in' to be '/sign-in?callbackUrl=%2Fprojects'\n    at ${HARD_NAMES.signInFile}:31:20`,
        },
      },
      {
        filePath: 'packages/core/src/__tests__/names.test.ts',
        title: `names > leaves ${SCRIPT} and <form> in a title as they are`,
        durationMs: 3,
      },
      {
        filePath: 'packages/db/src/__tests__/seed.test.ts',
        title: 'seed > dates its history up to today',
        durationMs: 840,
        skip: ['5'],
      },
      {
        filePath: 'apps/web-e2e/tests/sign-in.spec.ts',
        title: 'a wrong password keeps the visitor on the page',
        durationMs: 1900,
        steps: steps(`Navigate to "${web}/sign-in"`, HARD_NAMES.markupStep),
        flaky: ['12', '29', '34'],
        error: { type: 'TimeoutError', message: addressError(web), stack: null },
      },
      {
        filePath: 'apps/web-e2e/tests/trace.spec.ts',
        title: 'a trace shows the steps of its test',
        durationMs: 1100,
        steps: steps('Navigate to "/projects"', 'Click getByText("Trace")'),
      },
    ],
  },
]

const outcomeOf = (suite, test, place) => {
  if (suite.allFail?.includes(place)) return 'fail'
  return ['fail', 'flaky', 'skip'].find((outcome) => test[outcome]?.includes(place)) ?? 'pass'
}

const attemptsOf = (suite, outcome) => {
  if (outcome === 'fail') return Array.from({ length: suite.attemptsOfFailure }, () => 'fail')
  return outcome === 'flaky' ? ['fail', 'flaky'] : [outcome]
}

const spansOf = (test, status, id, startedAt) => {
  const each = Math.floor(test.durationMs / test.steps.length)
  return test.steps.map((name, step) => ({
    spanId: `${id}s${step}`,
    parentSpanId: id,
    name,
    kind: 'step',
    status: status === 'fail' && step === test.steps.length - 2 ? 'error' : 'ok',
    startedAt: new Date(startedAt + step * each).toISOString(),
    durationMs: each,
  }))
}

const executionsOf = (suite, variant, place, startedAt) => {
  const executions = []
  let clock = startedAt
  for (const test of suite.tests) {
    const outcome = outcomeOf(suite, test, place)
    const first = executions.length
    const error = suite.allFail?.includes(place) ? suite.sharedError : test.error
    attemptsOf(suite, outcome).forEach((status, retry) => {
      const id = `x${executions.length}c`
      executions.push({
        filePath: test.filePath,
        suite: test.suite ?? test.filePath,
        title: test.title,
        ...(variant ? { params: { variant } } : {}),
        status,
        attempt: retry + 1,
        ...(retry > 0 ? { retryOfIndex: first } : {}),
        startedAt: new Date(clock).toISOString(),
        durationMs: status === 'skip' ? 0 : test.durationMs,
        ...(status === 'fail' ? { error } : {}),
        ...(test.steps ? { spanId: id, spans: spansOf(test, status, id, clock) } : {}),
      })
      clock += test.durationMs + 1
    })
  }
  return executions
}

const runStatusOf = (suite, place) => {
  if (suite.canceled?.includes(place)) return 'canceled'
  if (suite.passedInCi?.includes(place)) return 'passed'
  const failed = suite.tests.some((test) => outcomeOf(suite, test, place) === 'fail')
  return failed ? 'failed' : 'passed'
}

const batchOf = (suite, round, variant, now) => {
  const place = [variant, round].filter((part) => part !== undefined).join('/')
  const source = `r${String(round).padStart(2, '0')}${variant ? `-${variant}` : ''}`
  const age =
    HOUR +
    (suite.rounds - 1 - round) * suite.hoursBetween * HOUR +
    suite.variants.indexOf(variant) * 10 * MINUTE
  const startedAt = now.getTime() - age
  const commit = Math.floor(round / ROUNDS_PER_COMMIT) + 1
  const empty = noTestsBatch(
    {
      slug: suite.slug,
      runId: 1000 + round,
      sha: commit.toString(16).padStart(2, '0').repeat(20),
      branch: 'main',
      event: 'schedule',
      startedAt,
    },
    variant,
    source,
  )
  if (suite.noTests?.includes(place)) return { slug: suite.slug, source, batch: empty }

  return {
    slug: suite.slug,
    source,
    batch: {
      ...empty,
      run: { ...empty.run, status: runStatusOf(suite, place) },
      executions: executionsOf(suite, variant, place, startedAt),
    },
  }
}

const newestFailureOf = (batches, title) =>
  batches
    .flatMap(({ batch }) => batch.executions)
    .filter((execution) => execution.title === title && execution.error)
    .reduce((newest, execution) => (execution.startedAt > newest.startedAt ? execution : newest))

const signatureOf = ({ filePath, error }) =>
  computeErrorSignature(scrubText(error.message), error.stack ? scrubText(error.stack) : null, {
    filePath,
  }).normalizedHash

const savedAnalysis = (failure, likelyCause) => ({
  test: computeFingerprint({ ...failure, paramsHash: hashParams(failure.params) }),
  title: failure.title,
  failedAt: failure.startedAt,
  summary: 'The page did not open.',
  likelyCause,
  suggestedAction: 'Wait for the page before the test starts.',
  confidence: 0.6,
  similarPast: [],
  model: ANALYSIS_MODEL,
  promptVersion: 'v4',
  tokens: 1000,
  analysedAt: failure.startedAt,
})

export const smallHistory = (now, web) => {
  const batches = suitesFor(web).flatMap((suite) =>
    Array.from({ length: suite.rounds }, (_, round) => round).flatMap((round) =>
      suite.variants.map((variant) => batchOf(suite, round, variant, now)),
    ),
  )
  const shop = newestFailureOf(batches, CART_TEST)
  const signIn = newestFailureOf(batches, HARD_NAMES.signInTest)
  return {
    batches,
    analyses: {
      flakemetry: {
        [KEY_OF_EARLIER_SIGNATURES]: savedAnalysis(signIn, LIKELY_CAUSES.flakemetry),
      },
      playwright: { [signatureOf(shop)]: savedAnalysis(shop, LIKELY_CAUSES.playwright) },
    },
  }
}

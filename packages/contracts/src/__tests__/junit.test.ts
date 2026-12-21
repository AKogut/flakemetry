import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ingestRunBatchSchema, MAX_DURATION_MS } from '../ingestion'
import {
  type JunitExecution,
  junitToIngestBatch,
  parseJunitXml,
  runEndOf,
  runHasFailure,
} from '../junit'
import goJunitReportXml from './fixtures/go-junit-report.xml?raw'
import gotestsumXml from './fixtures/gotestsum.xml?raw'
import nodeTestXml from './fixtures/node-test.xml?raw'
import nodeTest24Xml from './fixtures/node-test-24.xml?raw'
import phpunitXml from './fixtures/phpunit.xml?raw'
import phpunit11Xml from './fixtures/phpunit-11.xml?raw'
import pytestXml from './fixtures/pytest.xml?raw'
import surefireXml from './fixtures/surefire.xml?raw'

const PYTEST = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
  <testsuite name="pytest" timestamp="2026-07-16T10:00:00" tests="4" failures="1" errors="1" skipped="1" time="0.5">
    <testcase classname="tests.test_login" name="test_logs_in" file="tests/test_login.py" time="0.012" />
    <testcase classname="tests.test_login" name="test_rejects_bad_password" file="tests/test_login.py" time="0.03">
      <failure message="assert 500 == 200" type="AssertionError">tests/test_login.py:12: AssertionError</failure>
    </testcase>
    <testcase classname="tests.test_login" name="test_explodes" file="tests/test_login.py" time="0.01">
      <error message="boom" type="RuntimeError">Traceback ...</error>
    </testcase>
    <testcase classname="tests.test_login" name="test_wip" file="tests/test_login.py">
      <skipped />
    </testcase>
  </testsuite>
</testsuites>`

describe('parseJunitXml', () => {
  it.each([
    {
      classname: 'tests/smoke/bookings.test.ts',
      file: undefined,
      path: 'tests/smoke/bookings.test.ts',
    },
    { classname: 'com.acme.LoginTest', file: undefined, path: 'com/acme/LoginTest' },
    { classname: 'com.acme.LoginTest', file: 'src/login.py', path: 'src/login.py' },
  ])('derives the path $path from classname $classname', ({ classname, file, path }) => {
    const run = parseJunitXml(
      `<testsuite name="s"><testcase classname="${classname}"${file ? ` file="${file}"` : ''} name="t" time="1"/></testsuite>`,
    )
    expect(run.executions[0]?.filePath).toBe(path)
  })

  it('maps pytest cases with file, classname, status and duration', () => {
    const run = parseJunitXml(PYTEST)
    expect(run.startedAt).toBe('2026-07-16T10:00:00')
    expect(run.executions).toHaveLength(4)

    const byTitle = new Map(run.executions.map((execution) => [execution.title, execution]))
    const pass = byTitle.get('test_logs_in')
    expect(pass?.status).toBe('pass')
    expect(pass?.filePath).toBe('tests/test_login.py')
    expect(pass?.suite).toBe('tests.test_login')
    expect(pass?.durationMs).toBe(12)

    expect(byTitle.get('test_rejects_bad_password')?.status).toBe('fail')
    expect(byTitle.get('test_rejects_bad_password')?.error?.message).toBe('assert 500 == 200')
    expect(byTitle.get('test_explodes')?.status).toBe('fail')
    expect(byTitle.get('test_explodes')?.error?.type).toBe('RuntimeError')
    expect(byTitle.get('test_wip')?.status).toBe('skip')
  })

  it('handles a single root testsuite and derives a path from classname when file is absent', () => {
    const xml = `<testsuite name="suite" tests="1">
      <testcase classname="com.acme.LoginTest" name="logsIn" time="1" />
    </testsuite>`
    const run = parseJunitXml(xml)
    expect(run.executions).toHaveLength(1)
    expect(run.executions[0]?.filePath).toBe('com/acme/LoginTest')
    expect(run.executions[0]?.suite).toBe('com.acme.LoginTest')
    expect(run.executions[0]?.durationMs).toBe(1000)
  })

  it('returns an empty run for a report with no testcases', () => {
    expect(parseJunitXml('<testsuites></testsuites>').executions).toEqual([])
  })
})

const SUREFIRE_FLAKY = `<testsuite name="com.acme.CheckoutTest" tests="1" failures="0" flakes="2" time="1.2">
  <testcase name="paysWithCard" classname="com.acme.CheckoutTest" time="0.4">
    <flakyFailure message="expected 200 but was 503" type="java.lang.AssertionError">
      <stackTrace>java.lang.AssertionError: expected 200 but was 503
        at com.acme.CheckoutTest.paysWithCard(CheckoutTest.java:42)</stackTrace>
      <system-out>first attempt</system-out>
    </flakyFailure>
    <flakyFailure message="expected 200 but was 502" type="java.lang.AssertionError" time="0.25">
      <stackTrace>java.lang.AssertionError: expected 200 but was 502</stackTrace>
    </flakyFailure>
  </testcase>
</testsuite>`

const SUREFIRE_FAILED = `<testsuite name="com.acme.CheckoutTest" tests="1" failures="1" time="2.1">
  <testcase name="refunds" classname="com.acme.CheckoutTest" time="0.7">
    <failure message="expected 200 but was 500" type="java.lang.AssertionError">java.lang.AssertionError: expected 200 but was 500</failure>
    <rerunFailure message="expected 200 but was 500" type="java.lang.AssertionError">
      <stackTrace>java.lang.AssertionError: second attempt</stackTrace>
    </rerunFailure>
    <rerunError message="Read timed out" type="java.net.SocketTimeoutException">
      <stackTrace>java.net.SocketTimeoutException: Read timed out</stackTrace>
    </rerunError>
  </testcase>
</testsuite>`

const GRADLE_RETRY = `<testsuite name="com.acme.CartTest" tests="2" failures="1" time="0.9">
  <testcase name="addsItem" classname="com.acme.CartTest" time="0.5">
    <failure message="cart was empty" type="org.opentest4j.AssertionFailedError">org.opentest4j.AssertionFailedError: cart was empty</failure>
  </testcase>
  <testcase name="addsItem" classname="com.acme.CartTest" time="0.4" />
</testsuite>`

const GOTESTSUM_RERUN = `<testsuites>
  <testsuite name="example.com/shop/cart" tests="3" failures="1" time="0.06" timestamp="2026-07-16T10:00:00Z">
    <testcase classname="example.com/shop/cart" name="TestA" time="0.02">
      <failure message="Failed" type="">cart_test.go:14: got 0 items, want 1</failure>
    </testcase>
    <testcase classname="example.com/shop/cart" name="TestB" time="0.01" />
    <testcase classname="example.com/shop/cart" name="TestA" time="0.03" />
  </testsuite>
</testsuites>`

const attemptsOf = (xml: string) =>
  parseJunitXml(xml).executions.map((execution) => ({
    title: execution.title,
    status: execution.status,
    attempt: execution.attempt ?? 1,
    retryOfIndex: execution.retryOfIndex ?? null,
    durationMs: execution.durationMs,
  }))

describe('parseJunitXml with retries', () => {
  it('expands a Surefire flaky test into its failed attempts and a flaky pass', () => {
    const run = parseJunitXml(SUREFIRE_FLAKY)

    expect(attemptsOf(SUREFIRE_FLAKY)).toEqual([
      { title: 'paysWithCard', status: 'fail', attempt: 1, retryOfIndex: null, durationMs: 0 },
      { title: 'paysWithCard', status: 'fail', attempt: 2, retryOfIndex: 0, durationMs: 250 },
      { title: 'paysWithCard', status: 'flaky', attempt: 3, retryOfIndex: 0, durationMs: 400 },
    ])
    expect(run.executions[0]?.error).toEqual({
      type: 'java.lang.AssertionError',
      message: 'expected 200 but was 503',
      stack: expect.stringContaining('CheckoutTest.java:42'),
    })
    expect(run.executions[0]?.error?.stack).not.toContain('first attempt')
    expect(run.executions[1]?.error?.message).toBe('expected 200 but was 502')
    expect(run.executions[2]?.error).toBeNull()
    expect(run.executions[2]?.filePath).toBe('com/acme/CheckoutTest')
    expect(runHasFailure(run.executions)).toBe(false)
  })

  it('expands a Surefire test that kept failing into one failed attempt per rerun', () => {
    const run = parseJunitXml(SUREFIRE_FAILED)

    expect(attemptsOf(SUREFIRE_FAILED)).toEqual([
      { title: 'refunds', status: 'fail', attempt: 1, retryOfIndex: null, durationMs: 700 },
      { title: 'refunds', status: 'fail', attempt: 2, retryOfIndex: 0, durationMs: 0 },
      { title: 'refunds', status: 'fail', attempt: 3, retryOfIndex: 0, durationMs: 0 },
    ])
    expect(run.executions[0]?.error?.stack).toContain('expected 200 but was 500')
    expect(run.executions[1]?.error?.stack).toBe('java.lang.AssertionError: second attempt')
    expect(run.executions[2]?.error).toEqual({
      type: 'java.net.SocketTimeoutException',
      message: 'Read timed out',
      stack: 'java.net.SocketTimeoutException: Read timed out',
    })
    expect(runHasFailure(run.executions)).toBe(true)
  })

  it('takes the stack of a flaky failure from its text when it has no stackTrace', () => {
    const run = parseJunitXml(
      `<testsuite name="s"><testcase classname="a.B" name="t" time="1">
        <flakyError type="java.io.IOException">java.io.IOException: broken pipe</flakyError>
      </testcase></testsuite>`,
    )

    expect(run.executions.map((execution) => execution.status)).toEqual(['fail', 'flaky'])
    expect(run.executions[0]?.error).toEqual({
      type: 'java.io.IOException',
      message: 'java.io.IOException: broken pipe',
      stack: 'java.io.IOException: broken pipe',
    })
  })

  it('reads a testcase repeated after a failure as its retry', () => {
    expect(attemptsOf(GRADLE_RETRY)).toEqual([
      { title: 'addsItem', status: 'fail', attempt: 1, retryOfIndex: null, durationMs: 500 },
      { title: 'addsItem', status: 'flaky', attempt: 2, retryOfIndex: 0, durationMs: 400 },
    ])
    expect(runHasFailure(parseJunitXml(GRADLE_RETRY).executions)).toBe(false)
  })

  it('links a rerun that is not next to its first attempt', () => {
    expect(attemptsOf(GOTESTSUM_RERUN)).toEqual([
      { title: 'TestA', status: 'fail', attempt: 1, retryOfIndex: null, durationMs: 20 },
      { title: 'TestB', status: 'pass', attempt: 1, retryOfIndex: null, durationMs: 10 },
      { title: 'TestA', status: 'flaky', attempt: 2, retryOfIndex: 0, durationMs: 30 },
    ])
  })

  it('keeps a testcase repeated after a pass as a test of its own', () => {
    const twice = (second: string) =>
      `<testsuite name="s"><testcase classname="a.B" name="t" time="1" />${second}</testsuite>`
    const passes = attemptsOf(twice('<testcase classname="a.B" name="t" time="2" />'))
    const fails = parseJunitXml(
      twice('<testcase classname="a.B" name="t" time="2"><failure message="no" /></testcase>'),
    )

    expect(passes.map((execution) => execution.status)).toEqual(['pass', 'pass'])
    expect(passes.map((execution) => execution.retryOfIndex)).toEqual([null, null])
    expect(fails.executions.map((execution) => execution.status)).toEqual(['pass', 'fail'])
    expect(fails.executions[1]?.retryOfIndex).toBeUndefined()
    expect(runHasFailure(fails.executions)).toBe(true)
  })

  it('keeps the same testcase in another testsuite as a test of its own', () => {
    const run = parseJunitXml(`<testsuites>
      <testsuite name="s"><testcase classname="a.B" name="t" time="1">
        <failure message="no" />
      </testcase></testsuite>
      <testsuite name="s"><testcase classname="a.B" name="t" time="2" /></testsuite>
    </testsuites>`)

    expect(run.executions.map((execution) => execution.status)).toEqual(['fail', 'pass'])
    expect(run.executions[1]?.retryOfIndex).toBeUndefined()
    expect(runHasFailure(run.executions)).toBe(true)
  })
})

const identityOf = ({ filePath, suite, title }: JunitExecution): string =>
  [filePath, suite, title].join(' | ')

const identitiesIn = (xml: string): string[] => parseJunitXml(xml).executions.map(identityOf)

describe('the identity of a test that is already stored', () => {
  it.each([
    {
      report: 'pytest',
      xml: PYTEST,
      identities: [
        'tests/test_login.py | tests.test_login | test_logs_in',
        'tests/test_login.py | tests.test_login | test_rejects_bad_password',
        'tests/test_login.py | tests.test_login | test_explodes',
        'tests/test_login.py | tests.test_login | test_wip',
      ],
    },
    {
      report: 'Surefire, flaky',
      xml: SUREFIRE_FLAKY,
      identities: Array(3).fill(
        'com/acme/CheckoutTest | com.acme.CheckoutTest | paysWithCard',
      ) as string[],
    },
    {
      report: 'Surefire, failed',
      xml: SUREFIRE_FAILED,
      identities: Array(3).fill(
        'com/acme/CheckoutTest | com.acme.CheckoutTest | refunds',
      ) as string[],
    },
    {
      report: 'Gradle',
      xml: GRADLE_RETRY,
      identities: Array(2).fill('com/acme/CartTest | com.acme.CartTest | addsItem') as string[],
    },
    {
      report: 'gotestsum',
      xml: GOTESTSUM_RERUN,
      identities: [
        'example.com/shop/cart | example.com/shop/cart | TestA',
        'example.com/shop/cart | example.com/shop/cart | TestB',
        'example.com/shop/cart | example.com/shop/cart | TestA',
      ],
    },
    {
      report: 'a case with only a suite name',
      xml: '<testsuites name="all"><testsuite name="a.b"><testcase name="t"/></testsuite></testsuites>',
      identities: ['a/b | a.b | t'],
    },
    {
      report: 'a case with a file and an empty classname',
      xml: '<testsuite name="pytest"><testcase classname="" name="tests.test_a" file="tests/test_a.py"/></testsuite>',
      identities: ['tests/test_a.py |  | tests.test_a'],
    },
    {
      report: 'a case with no name',
      xml: '<testsuite name="s"><testcase classname="a.B"/></testsuite>',
      identities: ['a/B | a.B | unknown test'],
    },
  ])('stays as it was for $report', ({ xml, identities }) => {
    expect(identitiesIn(xml)).toEqual(identities)
  })
})

const REAL_REPORTS = [
  {
    tool: 'pytest',
    xml: pytestXml,
    statuses: { pass: 6, fail: 3, skip: 1 },
    identities: [
      'pytest | pytest | tests.test_payments',
      'tests/test_login | tests.test_login | test_logs_in',
      'tests/test_login | tests.test_login | test_rejects_a_bad_password',
      "tests/test_login | tests.test_login | test_accepts_the_name[o'brien]",
      'tests/test_login | tests.test_login | test_accepts_the_name[a & b]',
      'tests/test_login | tests.test_login | test_accepts_the_name[<admin>]',
      'tests/test_login | tests.test_login | test_accepts_the_name[zo\\xeb]',
      'tests/test_login | tests.test_login | test_single_sign_on',
      'tests/test_login | tests.test_login | test_sends_a_code',
      'tests/test_login/TestLogout | tests.test_login.TestLogout | test_clears_the_session',
    ],
  },
  {
    tool: 'PHPUnit',
    xml: phpunitXml,
    statuses: { pass: 4, fail: 3, skip: 1 },
    identities: [
      '/app/tests/Unit/CartTest.php | Acme.Tests.Unit.CartTest | testAddsAnItem',
      '/app/tests/Unit/CartTest.php | Acme.Tests.Unit.CartTest | testRemovesAnItem',
      '/app/tests/Unit/CartTest.php | Acme.Tests.Unit.CartTest | testAppliesACoupon',
      `/app/tests/Unit/CartTest.php | Acme.Tests.Unit.CartTest | testTakesThePrice with data set "it's free"`,
      '/app/tests/Unit/CartTest.php | Acme.Tests.Unit.CartTest | testTakesThePrice with data set "cheap & small"',
      '/app/tests/Unit/CartTest.php | Acme.Tests.Unit.CartTest | testTakesThePrice with data set "too "dear""',
      '/app/tests/Feature/CheckoutTest.php | Acme.Tests.Feature.CheckoutTest | testPaysByCard',
      '/app/tests/Feature/CheckoutTest.php | Acme.Tests.Feature.CheckoutTest | testRefunds',
    ],
  },
  {
    tool: 'go-junit-report',
    xml: goJunitReportXml,
    statuses: { pass: 2, fail: 3, skip: 1 },
    identities: [
      'TestAddsAnItem',
      'TestPrices',
      "TestPrices/it's_free",
      'TestPrices/a_"dear"_one_&_more',
      'TestAppliesACoupon',
      'TestChecksOut',
    ].map((title) => `example.com/shop/cart | example.com/shop/cart | ${title}`),
  },
  {
    tool: 'gotestsum',
    xml: gotestsumXml,
    statuses: { pass: 2, fail: 7, skip: 1, flaky: 1 },
    identities: [
      'TestPrices/a_"dear"_one_&_more',
      'TestPrices',
      'TestChecksOut',
      'TestPrices/a_"dear"_one_&_more',
      'TestPrices',
      'TestPrices/a_"dear"_one_&_more',
      'TestPrices',
      'TestAppliesACoupon',
      'TestAddsAnItem',
      "TestPrices/it's_free",
      'TestChecksOut',
    ].map((title) => `example.com/shop/cart | example.com/shop/cart | ${title}`),
  },
  {
    tool: 'Maven Surefire',
    xml: surefireXml,
    statuses: { pass: 5, fail: 5, skip: 1, flaky: 1 },
    identities: [
      ...[
        'refunds',
        'refunds',
        'refunds',
        'addsAnItem',
        'appliesACoupon',
        'paysByCard',
        'paysByCard',
        'paysByCard',
        'takesThePrice(String)[1]',
        'takesThePrice(String)[2]',
        'takesThePrice(String)[3]',
      ].map((title) => `com/acme/CheckoutTest | com.acme.CheckoutTest | ${title}`),
      'com/acme/CheckoutTest$WhenEmpty | com.acme.CheckoutTest$WhenEmpty | showsAHint',
    ],
  },
  {
    tool: 'node --test',
    xml: nodeTestXml,
    statuses: { pass: 4, fail: 1 },
    identities: [
      'test | test | opens the shop',
      'test | cart | adds an item',
      'test | cart.when it is empty | shows a hint',
      "test | cart.when it is empty | can't check out",
      'test | wishlist.when it is empty | shows a hint',
    ],
  },
]

const BUILD_FOLDER = '/home/runner/work/app/app'

const REPORTS_WITH_FOLDERS = [
  {
    tool: 'PHPUnit 11',
    xml: phpunit11Xml,
    identities: [
      ...[
        'testAddsAnItem',
        'testRemovesAnItem',
        'testRemovesWithAMessage',
        'testComparesArrays',
        'testComparesStrings',
        'testAppliesACoupon',
        'testIsIncomplete',
        `testTakesThePrice with data set "it's free"`,
        'testTakesThePrice with data set "too "dear""',
        'testTakesThePrice with data set #0',
        'testTakesThePrice with data set "two\nlines"',
      ].map((title) => `tests/Unit/CartTest.php | Acme.Tests.Unit.CartTest | ${title}`),
      ...[
        'testPaysByCard',
        'testRefunds',
        'testRefundsSilently',
        'testWrapsACause',
        'testDividesByZero',
      ].map(
        (title) => `tests/Feature/CheckoutTest.php | Acme.Tests.Feature.CheckoutTest | ${title}`,
      ),
    ],
  },
  {
    tool: 'node --test of Node 24',
    xml: nodeTest24Xml,
    identities: [
      'test/broken.test.mjs | test | test/broken.test.mjs',
      'test/cart.test.mjs | test | adds an item',
      'test/unit/cart.test.mjs | test | throws',
      'test/cart.test.mjs | Cart | adds an item',
      'test/cart.test.mjs | Cart | is skipped',
      'test/cart.test.mjs | Cart | is to do',
      'test/cart.test.mjs | Cart.when empty | shows the total',
      'test/cart.test.mjs | Cart.when empty.and "quoted" <tags> | shows the total',
      'test/cart.test.mjs | Wishlist | adds an item',
      'test/cart.test.mjs | parent with subtests | adds an item',
      'test/cart.test.mjs | parent with subtests.nested | adds an item',
      'test/unit/cart.test.mjs | Cart | adds an item',
    ],
  },
]

describe('reports written by the real tools', () => {
  const resource = {
    ciProvider: 'other' as const,
    commitSha: 'abc1234',
    branch: 'main',
    trigger: 'push' as const,
  }

  it.each(REAL_REPORTS)('reads every case of $tool once', ({ xml, identities, statuses }) => {
    const { executions } = parseJunitXml(xml)
    const counted: Record<string, number> = {}
    for (const { status } of executions) counted[status] = (counted[status] ?? 0) + 1

    expect(executions.map(identityOf)).toEqual(identities)
    expect(counted).toEqual(statuses)
  })

  it.each(REAL_REPORTS)('makes a batch the contract accepts from $tool', ({ xml }) => {
    const batch = junitToIngestBatch(parseJunitXml(xml), {
      idempotencyKey: 'junit-real-0001',
      resource,
    })

    expect(ingestRunBatchSchema.safeParse(batch).error).toBeUndefined()
    expect(batch.run.status).toBe('failed')
  })

  it.each(REPORTS_WITH_FOLDERS)(
    'gives the tests of $tool the same identity in every folder',
    ({ xml, identities }) => {
      for (const folder of [BUILD_FOLDER, '/builds/acme/app', '/', 'D:\\a\\app\\app']) {
        const moved = xml.replaceAll(BUILD_FOLDER, folder.replace(/^\/$/, ''))
        const { executions } = parseJunitXml(moved, { folders: [folder] })

        expect(executions.map(identityOf)).toEqual(identities)
      }
    },
  )

  it.each(REAL_REPORTS)('reads $tool the same in a folder with other tests', ({ xml }) => {
    const folders = ['/home/someone/else', '/ap', 'C:\\app']

    expect(parseJunitXml(xml, { folders })).toEqual(parseJunitXml(xml))
  })

  it('takes the assertion as the message of a PHPUnit failure', () => {
    const messages = parseJunitXml(phpunit11Xml).executions.flatMap(({ title, error }) =>
      error ? [`${title}: ${error.message}`] : [],
    )

    expect(messages).toEqual([
      'testRemovesAnItem: Failed asserting that 1 is identical to 0.',
      "testRemovesWithAMessage: the cart isn't empty\nFailed asserting that 1 is identical to 0.",
      'testComparesArrays: Failed asserting that two arrays are identical.',
      'testComparesStrings: Failed asserting that two strings are equal.',
      'testTakesThePrice with data set "too "dear"": Failed asserting that 500 is less than 100.',
      'testTakesThePrice with data set #0: Failed asserting that 700 is less than 100.',
      'testTakesThePrice with data set "two\nlines": Failed asserting that 900 is less than 100.',
      'testRefunds: RuntimeException: the bank said no',
      'testRefundsSilently: RuntimeException:',
      'testWrapsACause: LogicException: outer',
      'testDividesByZero: DivisionByZeroError: Division by zero',
    ])
  })

  it('leaves the name of the test out of a PHPUnit stack, so one cause has one signature', () => {
    const failed = parseJunitXml(phpunit11Xml).executions.filter(({ error }) => error)

    expect(failed[0]?.error?.stack).toBe(
      'Failed asserting that 1 is identical to 0.\n\n/home/runner/work/app/app/tests/Unit/CartTest.php:8',
    )
    for (const { title, error } of failed) expect(error?.stack).not.toContain(title)
  })

  it('takes the assertion out of a PHPUnit report written on Windows', () => {
    const windowsXml = phpunit11Xml.replace(
      '::testRemovesAnItem\nFailed asserting that 1 is identical to 0.\n',
      '::testRemovesAnItem&#13;\nFailed asserting that 1 is identical to 0.&#13;\n',
    )

    expect(windowsXml).not.toBe(phpunit11Xml)
    expect(parseJunitXml(windowsXml).executions.map(({ error }) => error?.message)).toContain(
      'Failed asserting that 1 is identical to 0.',
    )
  })

  it('reads the names of a report by old Node with the quotes they were written with', () => {
    const name = 'says &amp;quot;hi&amp;quot; &amp; leaves'
    const [execution] = parseJunitXml(
      `<testsuites><testsuite name="${name}" disabled="0"><testcase name="${name}" classname="test"/></testsuite></testsuites>`,
    ).executions

    expect(execution).toMatchObject({ suite: 'says "hi" & leaves', title: 'says "hi" & leaves' })
  })

  it('does not take the tests of two files of old Node for one test and its retry', () => {
    const { executions } = parseJunitXml(`<testsuites>
      <testcase name="opens the shop" time="0.1" classname="test"><failure message="no"/></testcase>
      <testcase name="opens the shop" time="0.1" classname="test"/>
    </testsuites>`)

    expect(executions.map(({ status }) => status)).toEqual(['fail', 'pass'])
    expect(runHasFailure(executions)).toBe(true)
  })

  it.each([
    {
      what: 'a suite called test',
      name: 'test',
      file: 'a.test.mjs',
      reads: 'a.test.mjs | test | t',
    },
    { what: 'a suite with no name', name: '', file: undefined, reads: 'test | test | t' },
  ])('reads $what of node --test', ({ name, file, reads }) => {
    const testcase = `<testcase name="t" classname="test"${file ? ` file="${file}"` : ''}/>`

    expect(
      identitiesIn(
        `<testsuites><testsuite name="${name}" disabled="0">${testcase}</testsuite></testsuites>`,
      ),
    ).toEqual([reads])
  })

  it('keeps the suite of a pytest file called test.py', () => {
    const xml =
      '<testsuites><testsuite name="pytest" hostname="h"><testcase classname="test" name="test_a"/></testsuite></testsuites>'

    expect(identitiesIn(xml)).toEqual(['test | test | test_a'])
  })

  it('takes the folder off a suite and a test that are named by their file', () => {
    const xml = `<testsuites><testsuite name="/srv/app/phpunit.xml"><testsuite name="unit">
      <testcase name="/srv/app/tests/output.phpt" file="/srv/app/tests/output.phpt"/>
    </testsuite></testsuite></testsuites>`

    expect(parseJunitXml(xml, { folders: ['/srv/app'] }).executions.map(identityOf)).toEqual([
      'tests/output.phpt | phpunit.xml > unit | tests/output.phpt',
    ])
  })

  it('keeps the line breaks pytest writes into a message', () => {
    const failed = parseJunitXml(pytestXml).executions.find(
      (execution) => execution.title === 'test_rejects_a_bad_password',
    )

    expect(failed?.error?.message).toContain('\n  Differing items:\n')
    expect(failed?.error?.message).toContain(`{'body': "it's <b>down</b> & out"}`)
  })
})

describe('suites inside suites', () => {
  it('reads the cases of a suite and of the suites inside it', () => {
    expect(
      identitiesIn(
        '<testsuite name="a.b"><testcase name="t"/><testsuite name="c"><testcase classname="d.e" name="u"/></testsuite></testsuite>',
      ),
    ).toEqual(['a/b | a.b | t', 'd/e | d.e | u'])
  })

  it('names a nested suite by its whole path when the case has no classname', () => {
    const xml = `<testsuites><testsuite name="shop">
      <testsuite name="cart"><testsuite name=""><testcase name="is empty"/></testsuite></testsuite>
      <testsuite name="wishlist"><testcase name="is empty"/></testsuite>
    </testsuite></testsuites>`

    expect(parseJunitXml(xml).executions.map((execution) => execution.suite)).toEqual([
      'shop > cart',
      'shop > wishlist',
    ])
  })

  it('links the attempts of a test within its nested suite only', () => {
    const failed = '<testcase classname="a" name="t"><failure message="no"/></testcase>'
    const passed = '<testcase classname="a" name="t"/>'

    expect(
      attemptsOf(
        `<testsuite name="s"><testsuite name="x">${failed}${passed}</testsuite><testsuite name="y">${failed}</testsuite><testsuite name="z">${passed}</testsuite></testsuite>`,
      ).map(({ status, retryOfIndex }) => [status, retryOfIndex]),
    ).toEqual([
      ['fail', null],
      ['flaky', 0],
      ['fail', null],
      ['pass', null],
    ])
  })
})

describe('fields a report leaves empty or unreadable', () => {
  const caseOf = (testcase: string, suite = 'name="s"') =>
    parseJunitXml(`<testsuite ${suite}>${testcase}</testsuite>`).executions[0]

  it.each([
    {
      what: 'an empty name',
      xml: '<testcase classname="a.B" name=""/>',
      is: 'a/B | a.B | (no title)',
    },
    { what: 'an empty classname', xml: '<testcase classname="" name="t"/>', is: 's | s | t' },
    {
      what: 'an empty file',
      xml: '<testcase classname="a.B" file="" name="t"/>',
      is: 'a/B | a.B | t',
    },
    {
      what: 'nothing that says where the test is',
      suite: '',
      xml: '<testcase name="t"/>',
      is: 'unknown |  | t',
    },
  ])('gives $what a default', ({ xml, suite, is }) => {
    const execution = caseOf(xml, suite)
    expect(execution && identityOf(execution)).toBe(is)
  })

  it.each([
    { xml: '<failure message=""/>', message: 'test failed' },
    { xml: '<failure message=" "/>', message: 'test failed' },
    { xml: '<error message=""/>', message: 'test errored' },
    {
      xml: '<failure message="">AssertionError: boom\n  at a.py:1</failure>',
      message: 'AssertionError: boom',
    },
    { xml: '<failure><![CDATA[\nboom]]></failure>', message: 'test failed' },
  ])('reads $xml as "$message"', ({ xml, message }) => {
    expect(caseOf(`<testcase classname="a" name="t">${xml}</testcase>`)?.error?.message).toBe(
      message,
    )
  })

  it.each([
    { time: '', durationMs: 0 },
    { time: '-1', durationMs: 0 },
    { time: 'soon', durationMs: 0 },
    { time: '1e300', durationMs: 0 },
    { time: '2147483.648', durationMs: 0 },
    { time: '2147483.647', durationMs: 2147483647 },
  ])('reads a time of "$time" as $durationMs ms', ({ time, durationMs }) => {
    expect(caseOf(`<testcase classname="a" name="t" time="${time}"/>`)?.durationMs).toBe(durationMs)
  })

  it('takes the first timestamp that can be read, at any depth', () => {
    const run = parseJunitXml(`<testsuites>
      <testsuite name="a" timestamp="yesterday"><testcase name="t"/></testsuite>
      <testsuite name="b"><testsuite name="c" timestamp="2026-07-16T10:00:00Z"/></testsuite>
    </testsuites>`)
    expect(run.startedAt).toBe('2026-07-16T10:00:00Z')
  })

  it.each(['0000-01-01T00:00:00Z', '+010000-01-01T00:00:00Z'])(
    'does not take %s for a date, because it cannot be stored',
    (timestamp) => {
      const xml = `<testsuite name="s" timestamp="${timestamp}"><testcase name="t"/></testsuite>`

      expect(parseJunitXml(xml).startedAt).toBeNull()
    },
  )

  describe.each(['UTC', 'Europe/Kyiv', 'America/Los_Angeles'])('in the time zone %s', (zone) => {
    beforeEach(() => {
      vi.stubEnv('TZ', zone)
    })

    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it.each([
      '0001-01-01T00:00:00',
      '1970-01-01T00:00:00',
      '1970-01-01T00:00:00Z',
      '1999-12-30T00:00:00',
      '2090-01-01T00:00:00',
      new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString(),
    ])('reads %s as no time and takes the next one', (timestamp) => {
      const suites = (...timestamps: string[]) =>
        `<testsuites>${timestamps
          .map((time) => `<testsuite timestamp="${time}"><testcase name="t" time="2"/></testsuite>`)
          .join('')}</testsuites>`

      expect(parseJunitXml(suites(timestamp))).toMatchObject({ startedAt: null, durationMs: 2000 })
      expect(parseJunitXml(suites(timestamp, '2026-07-16T10:00:00', timestamp))).toMatchObject({
        startedAt: '2026-07-16T10:00:00',
        durationMs: 6000,
      })
    })

    it.each(['2003-05-05T10:00:00', new Date(Date.now() + 23 * 60 * 60 * 1000).toISOString()])(
      'keeps %s',
      (timestamp) => {
        const xml = `<testsuite timestamp="${timestamp}"><testcase name="t"/></testsuite>`
        expect(parseJunitXml(xml).startedAt).toBe(timestamp)
      },
    )
  })

  it('dates a run by the upload when no timestamp can be read', () => {
    const before = Date.now()
    const run = parseJunitXml(
      '<testsuite name="s" timestamp="yesterday"><testcase name="t"/></testsuite>',
    )
    const batch = junitToIngestBatch(run, {
      idempotencyKey: 'junit-run-0004',
      resource: { ciProvider: 'other', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
    })

    expect(run.startedAt).toBeNull()
    expect(batch.run.startedAt.getTime()).toBeGreaterThanOrEqual(before)
    expect(batch.executions[0]?.startedAt).toEqual(batch.run.startedAt)
  })
})

describe('how long a run took', () => {
  const START = '2019-03-01T10:00:00Z'
  const CASES = '<testcase name="a" time="1.5"/><testcase name="b" time="2"/>'
  const NEXT_MONTH = '2019-04-01T10:00:00Z'

  it.each([
    {
      from: 'the report itself',
      xml: `<testsuites time="2.5"><testsuite name="s" timestamp="${START}" time="3">${CASES}</testsuite></testsuites>`,
      ms: 2500,
    },
    {
      from: 'its only suite',
      xml: `<testsuite name="s" timestamp="${START}" time="4">${CASES}</testsuite>`,
      ms: 4000,
    },
    {
      from: 'the tests of a suite with no time',
      xml: `<testsuite name="s" timestamp="${START}">${CASES}</testsuite>`,
      ms: 3500,
    },
    {
      from: 'the tests of a suite with a time that cannot be read',
      xml: `<testsuite name="s" time="long">${CASES}</testsuite>`,
      ms: 3500,
    },
    {
      from: 'suites one after another',
      xml: `<testsuites><testsuite name="s" time="4"/><testsuite name="t">${CASES}<testsuite name="u" time="1">${CASES}</testsuite></testsuite></testsuites>`,
      ms: 8500,
    },
    {
      from: 'the last end of suites that ran side by side',
      xml: `<testsuites><testsuite name="s" timestamp="${START}" time="9">${CASES}</testsuite><testsuite name="t" timestamp="2019-03-01T10:00:02Z">${CASES}</testsuite></testsuites>`,
      ms: 9000,
    },
    {
      from: 'all suites when one has no date',
      xml: `<testsuites><testsuite name="s" timestamp="${START}" time="9"/><testsuite name="t">${CASES}</testsuite></testsuites>`,
      ms: 12500,
    },
    {
      from: 'the tests of suites more than a month apart',
      xml: `<testsuites><testsuite name="s" timestamp="${START}">${CASES}</testsuite><testsuite name="t" timestamp="${NEXT_MONTH}">${CASES}</testsuite></testsuites>`,
      ms: 7000,
    },
    {
      from: 'nothing, when no time is known',
      xml: '<testsuite name="s"><testcase name="t"/></testsuite>',
      ms: 0,
    },
  ])('comes from $from', ({ xml, ms }) => {
    const startedAt = new Date(START)

    expect(runEndOf(parseJunitXml(xml), startedAt).getTime() - startedAt.getTime()).toBe(ms)
  })

  it('is at most what can be stored', () => {
    const days = (count: number) => count * 24 * 60 * 60
    const run = parseJunitXml(
      `<testsuite name="s" timestamp="${START}"><testcase name="a" time="${days(20)}"/><testcase name="b" time="${days(20)}"/></testsuite>`,
    )
    const batch = junitToIngestBatch(run, {
      idempotencyKey: 'junit-run-0005',
      resource: { ciProvider: 'other', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
    })

    expect(batch.run.finishedAt!.getTime() - batch.run.startedAt.getTime()).toBe(MAX_DURATION_MS)
    expect(ingestRunBatchSchema.safeParse(batch).error).toBeUndefined()
  })
})

describe('entities', () => {
  const bodyOf = (text: string, doctype = '') => {
    const { executions } = parseJunitXml(
      `<?xml version="1.0"?>${doctype}<testsuite name="s"><testcase classname="a" name="${text}"><failure message="${text}">${text}</failure></testcase></testsuite>`,
    )
    const [execution] = executions
    return [execution?.title, execution?.error?.message, execution?.error?.stack]
  }

  it.each([
    { written: 'it&#39;s', read: "it's" },
    { written: 'it&#x27;s', read: "it's" },
    { written: '&#128640; &#x1F680;', read: '\u{1F680} \u{1F680}' },
    { written: '&lt;a&gt; &amp; &quot;b&quot; &apos;c&apos;', read: `<a> & "b" 'c'` },
    { written: '&amp;#39;', read: '&#39;' },
    { written: '&#38;#39;', read: '&#39;' },
    { written: '&#38;lt;', read: '&lt;' },
    { written: '&amp;amp;lt;', read: '&amp;lt;' },
    { written: 'a&#0;b&#xD800;c\u0000', read: 'abc' },
  ])('decodes $written once, in text and in attributes', ({ written, read }) => {
    expect(bodyOf(written)).toEqual([read, read, read])
  })

  it('leaves CDATA as it was written', () => {
    const { executions } = parseJunitXml(
      '<testsuite name="s"><testcase classname="a" name="t"><failure message="no"><![CDATA[it&#39;s &amp;]]></failure></testcase></testsuite>',
    )
    expect(executions[0]?.error?.stack).toBe('it&#39;s &amp;')
  })

  it('does not expand an entity that a DOCTYPE builds from others', () => {
    const doctype = `<!DOCTYPE testsuite [
      <!ENTITY a "${'ha'.repeat(50)}">
      <!ENTITY b "${'&a;'.repeat(50)}">
      <!ENTITY c "${'&b;'.repeat(50)}">
    ]>`
    expect(bodyOf('&c;', doctype)).toEqual(['&c;', '&c;', '&c;'])
  })

  it('refuses a DOCTYPE entity repeated past the limit', () => {
    const doctype = `<!DOCTYPE testsuite [<!ENTITY a "${'h'.repeat(9000)}">]>`
    expect(() => bodyOf('&a;'.repeat(100), doctype)).toThrow(/limit/i)
  })
})

describe('junitToIngestBatch', () => {
  const resource = {
    ciProvider: 'github_actions' as const,
    commitSha: 'abc1234',
    branch: 'main',
    trigger: 'push' as const,
  }

  it('takes a time that cannot be real for no time, whoever read the report', () => {
    const before = Date.now()
    const execution = {
      filePath: 'a',
      suite: '',
      title: 't',
      status: 'pass',
      durationMs: 5,
    } as const
    const batch = junitToIngestBatch(
      {
        startedAt: '0001-01-01T00:00:00',
        executions: [{ ...execution, startedAt: '2090-01-01T00:00:00Z' }],
      },
      { idempotencyKey: 'junit-run-0006', resource },
    )

    expect(batch.run.startedAt.getTime()).toBeGreaterThanOrEqual(before)
    expect(batch.executions[0]?.startedAt).toEqual(batch.run.startedAt)
    expect(ingestRunBatchSchema.safeParse(batch).error).toBeUndefined()
  })

  it('produces a batch the ingestion contract accepts', () => {
    const batch = junitToIngestBatch(parseJunitXml(PYTEST), {
      idempotencyKey: 'junit-run-0001',
      resource,
    })

    expect(ingestRunBatchSchema.safeParse(batch).success).toBe(true)
    expect(batch.executions).toHaveLength(4)
    expect(batch.executions.every((execution) => execution.attempt === 1)).toBe(true)
    expect(batch.run.startedAt.toISOString()).toBe(new Date('2026-07-16T10:00:00').toISOString())
  })

  it('fails the run when any case failed, and passes it otherwise', () => {
    const failing = junitToIngestBatch(parseJunitXml(PYTEST), {
      idempotencyKey: 'junit-run-0001',
      resource,
    })
    expect(failing.run.status).toBe('failed')

    const passing = junitToIngestBatch(
      parseJunitXml(
        '<testsuite name="s" tests="1"><testcase classname="a.B" name="ok" time="1" /></testsuite>',
      ),
      { idempotencyKey: 'junit-run-0002', resource, startedAt: new Date('2026-07-16T10:00:00Z') },
    )
    expect(passing.run.status).toBe('passed')
    expect(passing.executions[0]?.durationMs).toBe(1000)
  })

  it('keeps the attempts of a retried test and passes a run whose retries ended green', () => {
    const batch = junitToIngestBatch(parseJunitXml(GOTESTSUM_RERUN), {
      idempotencyKey: 'junit-run-0003',
      resource,
    })

    expect(ingestRunBatchSchema.safeParse(batch).success).toBe(true)
    expect(batch.run.status).toBe('passed')
    expect(batch.executions.map((execution) => execution.status)).toEqual(['fail', 'pass', 'flaky'])
    expect(batch.executions.map((execution) => execution.attempt)).toEqual([1, 1, 2])
    expect(batch.executions[0]?.retryOfIndex).toBeUndefined()
    expect(batch.executions[2]?.retryOfIndex).toBe(0)
  })
})

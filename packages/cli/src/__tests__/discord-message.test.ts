import { describe, expect, it } from 'vitest'

import { buildDiscordMessage, linksOf, renderMessage } from '../discord-message'
import type { RunReport, SuiteReport } from '../run-report'

const suite = (over: Partial<SuiteReport>): SuiteReport => ({
  name: 'Web',
  passed: 0,
  failed: 0,
  flaky: 0,
  skipped: 0,
  durationMs: 65_000,
  emptyInputs: 0,
  unreadableFiles: 0,
  failedWithoutTest: false,
  ...over,
})

const reportOf = (suites: SuiteReport[], over: Partial<RunReport> = {}): RunReport => ({
  suites,
  failures: [],
  flaky: [],
  notices: [],
  ...over,
})

const embedOf = (report: RunReport) => buildDiscordMessage(report, 'Nightly').embeds[0]

const RED = 0xdc2626
const AMBER = 0xf5a800
const GREEN = 0x16a34a

describe('the verdict', () => {
  it.each([
    ['126 passed', GREEN, [suite({ passed: 126 })]],
    ['3 skipped', GREEN, [suite({ skipped: 3 })]],
    ['1 flaky, 125 passed', AMBER, [suite({ passed: 125, flaky: 1 })]],
    ['2 failed, 1 flaky, 9 passed', RED, [suite({ passed: 9, flaky: 1 }), suite({ failed: 2 })]],
    ['1 suite without results, 5 passed', RED, [suite({ passed: 5 }), suite({})]],
    ['no results', RED, [suite({})]],
    ['incomplete, 5 passed', RED, [suite({ passed: 5, failedWithoutTest: true })]],
  ])('reads "%s"', (verdict, color, suites) => {
    expect(embedOf(reportOf(suites))).toMatchObject({ title: `Nightly: ${verdict}`, color })
  })
})

describe('the body', () => {
  it('has a line per suite, and says which one is missing', () => {
    const suites = [
      suite({ name: 'Chromium', passed: 40, failed: 1, flaky: 2, skipped: 3 }),
      suite({ name: 'Firefox', passed: 40, failedWithoutTest: true, unreadableFiles: 2 }),
      suite({ name: 'iOS', emptyInputs: 1 }),
      suite({ name: 'Android', passed: 7, durationMs: 3_725_000 }),
    ]

    expect(embedOf(reportOf(suites)).description.split('\n')).toEqual([
      '✗ **Chromium**: 40 passed, 1 failed, 2 flaky, 3 skipped in 1m 5s',
      '✗ **Firefox**: 40 passed in 1m 5s; the run did not pass, though no test failed; 2 files could not be read',
      '✗ **iOS**: no results',
      '✓ **Android**: 7 passed in 1h 2m',
    ])
  })

  it('lists the failed tests by error, then the flaky ones, then the links', () => {
    const tests = [
      { suite: 'Web', name: 'cart › pays' },
      { suite: 'iOS', name: 'cart › ships' },
    ]
    const report = reportOf([suite({ failed: 1, flaky: 1 }), suite({ name: 'iOS', failed: 1 })], {
      failures: [{ error: 'Timeout 30000ms exceeded', tests }],
      flaky: [{ suite: 'Web', name: 'cart › adds' }],
    })
    const env = { GITHUB_REPOSITORY: 'acme/web', GITHUB_RUN_ID: '42', GITHUB_SHA: 'deadbeefcafe' }
    const links = linksOf(env, 'https://acme.test/history')
    const message = buildDiscordMessage(report, 'Nightly', links)

    expect(message.embeds[0].url).toBe('https://github.com/acme/web/actions/runs/42')
    expect(message.embeds[0].fields).toEqual([
      {
        name: '2 failed: Timeout 30000ms exceeded',
        value: '• cart › pays (Web)\n• cart › ships (iOS)',
      },
      { name: '1 flaky, passed only on a retry', value: '• cart › adds (Web)' },
      {
        name: 'Links',
        value: [
          '[Run](https://github.com/acme/web/actions/runs/42)',
          '[Commit deadbee](https://github.com/acme/web/commit/deadbeefcafe)',
          '[History](https://acme.test/history)',
        ].join(' · '),
      },
    ])
    expect(renderMessage(message)).toContain('2 failed: Timeout 30000ms exceeded\n• cart › pays')
  })

  it('says why a flaky test failed first, and a failed one when its last error is another', () => {
    const report = reportOf([suite({ failed: 2, flaky: 1 })], {
      failures: [
        {
          error: 'order 17 already exists',
          tests: [
            { suite: 'Web', name: 'cart › pays', firstError: 'answer was 503' },
            { suite: 'Web', name: 'cart › ships' },
          ],
        },
      ],
      flaky: [{ suite: 'Web', name: 'cart › adds', firstError: 'no *button* after 5000 ms' }],
    })
    const values = buildDiscordMessage(report, 'Nightly').embeds[0].fields.map(({ value }) => value)

    expect(values).toEqual([
      '• cart › pays, first try: answer was 503\n• cart › ships',
      '• cart › adds: no \\*button\\* after 5000 ms',
    ])
  })

  it.each([
    ['shortens the errors before it leaves out a test', 40, /^• t{40}: e{20,}…$/],
    ['leaves the errors out when only the names fit', 90, /^• t{90}$/],
  ])('%s', (_, length, line) => {
    const flaky = Array.from({ length: 10 }, () => ({
      suite: 'Web',
      name: 't'.repeat(length),
      firstError: 'e'.repeat(500),
    }))
    const [field] = buildDiscordMessage(reportOf([suite({ flaky: 10 })], { flaky }), 'Nightly')
      .embeds[0].fields
    const lines = field?.value.split('\n') ?? []

    expect(field?.value.length).toBeLessThanOrEqual(1024)
    expect(lines).toHaveLength(10)
    for (const each of lines) expect(each).toMatch(line)
  })

  it('shows Markdown in a test name as text, and pings nobody', () => {
    const name = '@everyone **sees** [this](https://evil.test) <@1>'
    const report = reportOf([suite({ flaky: 1 })], { flaky: [{ suite: 'Web', name }] })
    const message = buildDiscordMessage(report, 'Nightly')

    expect(message.allowed_mentions).toEqual({ parse: [] })
    expect(message.embeds[0].fields[0]?.value).toBe(
      '• @everyone \\*\\*sees\\*\\* \\[this\\](https://evil.test) \\<@1\\>',
    )
  })
})

describe('the limits Discord sets', () => {
  it('are kept however much failed, and what is left out is counted', () => {
    const long = '🙂*'.repeat(2000)
    const tests = Array.from({ length: 30 }, () => ({ suite: long, name: long, firstError: long }))
    const suites = Array.from({ length: 60 }, () => suite({ name: long, failed: 20 }))
    const failures = Array.from({ length: 40 }, () => ({ error: long, tests }))
    const links = linksOf({}, `https://acme.test/${'h'.repeat(480)}`)
    const message = buildDiscordMessage(reportOf(suites, { failures, flaky: tests }), long, links)
    const { title, description, fields } = message.embeds[0]
    const texts = [title, description, ...fields.flatMap(({ name, value }) => [name, value])]

    expect(title.length).toBeLessThanOrEqual(256)
    expect(title).toMatch(/: 1200 failed$/)
    expect(description.length).toBeLessThanOrEqual(4096)
    expect(description).toMatch(/\nand \d+ more$/)
    expect(fields.length).toBeLessThanOrEqual(25)
    for (const { name, value } of fields) {
      expect(name.length).toBeLessThanOrEqual(256)
      expect(value.length).toBeLessThanOrEqual(1024)
    }
    expect(texts.join('').length).toBeLessThanOrEqual(6000)
    expect(texts.join('\n')).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)

    const hidden = fields.findIndex(({ name }) => /^and \d+ more errors$/.test(name))
    expect(hidden).toBeGreaterThan(0)
    expect(fields[hidden]?.name).toBe(`and ${40 - hidden} more errors`)
    expect(fields[hidden]?.value).toBe(`${(40 - hidden) * 30} failed tests`)
    expect(fields[0]?.value).toMatch(/\nand \d+ more$/)
  })
})

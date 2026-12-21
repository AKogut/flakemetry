import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { carryOut, failureReport, planAlert, summary } from '../scheduled-alert.mjs'

const SCRIPT = new URL('../scheduled-alert.mjs', import.meta.url).pathname
const WORKFLOWS = new URL('../../.github/workflows/', import.meta.url)
const ALERT_WORKFLOW = 'scheduled-alert.yml'
const BOT = { login: 'github-actions[bot]', type: 'Bot' }
const MARKER = '<!-- scheduled-run-alert: e2e -->'

const e2eRun = (overrides = {}) => ({
  id: 50053973220,
  name: 'e2e',
  event: 'schedule',
  conclusion: 'failure',
  run_number: 143,
  run_attempt: 1,
  workflow_id: 7,
  head_branch: 'main',
  head_sha: '234e34c5acf6e672ca6a1362ae87f2014deb0313',
  created_at: '2026-12-17T12:34:27Z',
  run_started_at: '2026-12-17T12:34:27Z',
  updated_at: '2026-12-17T12:37:59Z',
  html_url: 'https://github.com/AKogut/flakemetry/actions/runs/50053973220',
  ...overrides,
})

const e2eJob = (overrides = {}) => ({
  name: 'e2e smoke',
  conclusion: 'failure',
  html_url: 'https://github.com/AKogut/flakemetry/actions/runs/50053973220/job/154307312879',
  steps: [
    { name: 'Set up job', conclusion: 'success' },
    { name: 'Full suite (reporter → ingest → worker → dashboard state)', conclusion: 'failure' },
    { name: 'Post Run actions/setup-node', conclusion: 'skipped' },
  ],
  ...overrides,
})

const E2E_REPORT = [
  'The scheduled run of `e2e` that started on 2026-12-17 at 12:34 UTC failed.',
  '',
  '- Run: [number 143](https://github.com/AKogut/flakemetry/actions/runs/50053973220)',
  '- Commit: 234e34c5acf6e672ca6a1362ae87f2014deb0313',
  '- Job: [`e2e smoke`](https://github.com/AKogut/flakemetry/actions/runs/50053973220/job/154307312879), step `Full suite (reporter → ingest → worker → dashboard state)`',
].join('\n')

const issue = (overrides = {}) => ({
  number: 1,
  state: 'open',
  user: BOT,
  body: `text\n\n${MARKER}`,
  comments: [],
  ...overrides,
})

const repository = ({ issues = [], otherRuns = [], jobs = [e2eJob()] } = {}) => {
  const runs = [...otherRuns]
  const github = {
    run: async (id) => runs.find((run) => run.id === id),
    jobs: async () => jobs,
    newestScheduledRun: async ({ name }) =>
      runs
        .filter((run) => run.name === name && run.event === 'schedule')
        .sort((a, b) => b.run_number - a.run_number)[0],
    runsCreatedDuring: async (run) =>
      runs.filter(
        ({ name, created_at: created }) =>
          name === run.name && created >= run.created_at && created <= run.updated_at,
      ),
    openBotIssues: async () => issues.filter(({ state }) => state === 'open'),
    openIssue: async (fields) => {
      issues.push({ ...issue(), number: issues.length + 1, ...fields })
    },
    comment: async ({ number }, body) => {
      issues.find((entry) => entry.number === number).comments.push(body)
    },
    close: async ({ number }) => {
      issues.find((entry) => entry.number === number).state = 'closed'
    },
  }
  const finish = async (run) => {
    runs.push(run)
    const plan = await planAlert(github, run.id)
    await carryOut(github, plan)
    return plan
  }
  return { issues, finish }
}

const nightly = (day, conclusion, overrides = {}) =>
  e2eRun({ id: day, run_number: day, conclusion, ...overrides })

describe('a scheduled run that fails', () => {
  it('opens an issue that says what failed, where and when', async () => {
    const { issues, finish } = repository()
    await finish(e2eRun())

    assert.equal(issues.length, 1)
    assert.equal(issues[0].title, 'Scheduled run failed: e2e')
    assert.deepEqual(issues[0].labels, ['type:bug', 'area:ci'])
    assert.equal(
      issues[0].body,
      `${E2E_REPORT}\n\nThe next scheduled run that fails adds a comment here. The first one that succeeds closes this issue.\n\n${MARKER}`,
    )
  })

  it('has one issue until it succeeds, and a new one after that', async () => {
    const { issues, finish } = repository()
    await finish(nightly(1, 'failure'))
    await finish(nightly(2, 'timed_out'))
    await finish(nightly(3, 'failure'))
    assert.deepEqual(
      issues.map(({ state, comments }) => [state, comments.length]),
      [['open', 2]],
    )
    assert.match(issues[0].comments[0], /timed out\.\n\n- Run: \[number 2\]/)

    await finish(nightly(4, 'success'))
    assert.equal(issues[0].state, 'closed')
    assert.equal(issues[0].comments.length, 3)
    assert.match(issues[0].comments[2], /succeeded: \[number 4\]\(.+\)\. This closes the issue\.$/)

    await finish(nightly(5, 'success'))
    assert.equal(issues[0].comments.length, 3)

    await finish(nightly(6, 'failure'))
    assert.deepEqual(
      issues.map(({ state }) => state),
      ['closed', 'open'],
    )
  })

  it('has an issue of its own for each workflow', async () => {
    const { issues, finish } = repository()
    await finish(nightly(1, 'failure'))
    await finish(nightly(2, 'failure', { name: 'e2e long' }))
    await finish(nightly(3, 'failure', { name: 'demo' }))
    await finish(nightly(4, 'success', { name: 'demo' }))

    assert.deepEqual(
      issues.map(({ title, state }) => [title, state]),
      [
        ['Scheduled run failed: e2e', 'open'],
        ['Scheduled run failed: e2e long', 'open'],
        ['Scheduled run failed: demo', 'closed'],
      ],
    )
  })
})

describe('the way a scheduled run ended', () => {
  for (const conclusion of [
    'failure',
    'timed_out',
    'startup_failure',
    'action_required',
    'cancelled',
  ]) {
    it(`raises an alert for ${conclusion}`, async () => {
      const { finish } = repository()
      assert.equal((await finish(nightly(1, conclusion))).action, 'open')
    })
  }

  for (const conclusion of ['skipped', 'neutral', null]) {
    it(`leaves an open issue alone for ${conclusion}`, async () => {
      const { issues, finish } = repository({ issues: [issue()] })
      assert.equal((await finish(nightly(1, conclusion))).action, 'nothing')
      assert.deepEqual(issues, [issue()])
    })
  }

  const during = (overrides) =>
    nightly(144, 'success', { created_at: '2026-12-17T12:36:00Z', ...overrides })

  it('is no failure when a newer run replaced it', async () => {
    for (const event of ['push', 'schedule', 'workflow_dispatch']) {
      const { finish } = repository({ otherRuns: [during({ event })] })
      assert.equal((await finish(e2eRun({ conclusion: 'cancelled' }))).action, 'nothing')
    }
  })

  it('is a failure when no other run explains why it was cancelled', async () => {
    for (const other of [
      during({ event: 'pull_request' }),
      during({ event: 'push', run_number: 142 }),
      during({ event: 'push', created_at: '2026-12-17T12:38:30Z' }),
    ]) {
      const { finish } = repository({ otherRuns: [other] })
      assert.equal((await finish(e2eRun({ conclusion: 'cancelled' }))).action, 'open')
    }
  })
})

describe('a run that says nothing about the schedule', () => {
  for (const event of ['push', 'pull_request', 'workflow_dispatch']) {
    it(`is one started by ${event}`, async () => {
      const { issues, finish } = repository({ issues: [issue()] })
      await finish(nightly(1, 'failure', { event }))
      await finish(nightly(2, 'success', { event }))
      assert.deepEqual(issues, [issue()])
    })
  }

  it('is a success that a newer scheduled run has followed', async () => {
    const { issues, finish } = repository({
      issues: [issue()],
      otherRuns: [nightly(9, 'failure')],
    })
    await finish(nightly(8, 'success'))
    assert.deepEqual(issues, [issue()])
  })

  it('is a failure that a person started again', async () => {
    const { issues, finish } = repository()
    await finish(nightly(1, 'failure', { run_attempt: 2 }))
    assert.deepEqual(issues, [])
  })
})

it('a run started again that succeeds closes the issue', async () => {
  const { issues, finish } = repository({ issues: [issue()] })
  await finish(nightly(1, 'success', { run_attempt: 2 }))
  assert.equal(issues[0].state, 'closed')
})

describe('an issue is left alone when', () => {
  const left = (name, overrides) =>
    it(name, async () => {
      const other = issue(overrides)
      const { issues, finish } = repository({ issues: [other] })
      await finish(nightly(1, 'success'))
      await finish(nightly(2, 'failure'))
      assert.deepEqual(issues[0], issue(overrides))
      assert.equal(issues.length, 2)
    })

  left('a person wrote it', { user: { login: 'AKogut', type: 'User' } })
  left('it has no marker', { body: 'Scheduled run failed: e2e' })
  left('it only quotes the marker', { body: `The marker is ${MARKER}` })
  left('it is empty', { body: null })
  left('it is a pull request', { pull_request: {} })
})

it('an issue is found again after an edit on the site changed its line ends', async () => {
  const { issues, finish } = repository({ issues: [issue({ body: `text\r\n${MARKER}\r\n` })] })
  await finish(nightly(1, 'success'))
  assert.equal(issues[0].state, 'closed')
})

describe('the report of a failure', () => {
  const jobLines = (jobs, run = e2eRun()) =>
    failureReport(run, jobs)
      .split('\n')
      .slice(4)
      .map((line) => line.replaceAll(/\(https:[^)]+\)/g, ''))

  it('names every job that failed with its first failed step', () => {
    const jobs = [
      e2eJob({
        name: 'web',
        steps: [
          { name: 'test', conclusion: 'failure' },
          { name: 'upload', conclusion: 'failure' },
        ],
      }),
      e2eJob({ name: 'api', steps: [] }),
      e2eJob({ name: 'docs', conclusion: 'success' }),
      e2eJob({ name: 'publish', conclusion: 'skipped', steps: undefined }),
      e2eJob({ name: 'stopped by the others', conclusion: 'cancelled' }),
    ]
    assert.deepEqual(jobLines(jobs), ['- Job: [`web`], step `test`', '- Job: [`api`]'])
  })

  it('names the job and the step that ran out of time', () => {
    const steps = [
      { name: 'build', conclusion: 'success' },
      { name: 'seed', conclusion: 'cancelled' },
    ]
    const run = e2eRun({ conclusion: 'cancelled' })
    assert.deepEqual(jobLines([e2eJob({ conclusion: 'cancelled', steps })], run), [
      '- Job: [`e2e smoke`], step `seed`',
    ])
    assert.match(failureReport(run, []), /may have run out of time\.\n/)
  })

  it('says so when no job ran', () => {
    const run = e2eRun({ conclusion: 'startup_failure' })
    assert.match(failureReport(run, []), /could not start\.\n/)
    assert.deepEqual(jobLines([], run), ['- Job: none recorded a failure'])
  })

  it('stays short when many jobs fail', () => {
    const jobs = Array.from({ length: 25 }, (_, index) => e2eJob({ name: `shard ${index}` }))
    assert.equal(jobLines(jobs).length, 11)
    assert.equal(jobLines(jobs).at(-1), '- And 15 more')
  })

  it('shows names as they are, with no markdown and no mention', () => {
    const name = `tick \` @octocat **now**\n\n${MARKER}\n[x](https://example.com) #1`
    const report = failureReport(e2eRun(), [
      e2eJob({ name, steps: [{ name, conclusion: 'failure' }] }),
    ])
    const lines = report.split('\n')
    assert.equal(lines.length, 5)
    assert.ok(!lines.includes(MARKER))
    assert.doesNotMatch(report.replaceAll(/`[^`\n]*`/g, ''), /octocat|\*\*|example\.com|#1|<!--/)
  })
})

describe('the summary of a run', () => {
  const body = 'the text'
  const issues = [{ number: 12 }]

  it('says what was posted', () => {
    assert.equal(
      summary({ action: 'close', issues, body }, false),
      '### Scheduled run alert\n\nComment on #12, then close\n\nthe text\n',
    )
  })

  it('says why nothing was posted', () => {
    assert.match(
      summary({ action: 'nothing', reason: 'it is fine' }),
      /Nothing to post: it is fine/,
    )
  })

  it('says when it is a dry run', () => {
    assert.match(summary({ action: 'comment', issues, body }, true), /nothing is posted\)\n/)
  })
})

describe('the script', () => {
  const STUB = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const args = process.argv.slice(3)
const state = process.env.STUB_STATE
appendFileSync(join(state, 'calls'), JSON.stringify(args) + '\\n')
const replies = JSON.parse(readFileSync(join(state, 'replies'), 'utf8'))
const reply = replies[args[0].replace('repos/AKogut/flakemetry/', '').split('?')[0]]
if (!args.includes('-X') && !reply) {
  process.stderr.write('gh: Not Found (HTTP 404)')
  process.exit(1)
}
process.stdout.write(JSON.stringify(reply ?? {}))
`
  let state

  before(() => {
    state = mkdtempSync(join(tmpdir(), 'scheduled-alert-'))
    writeFileSync(join(state, 'gh'), STUB, { mode: 0o755 })
  })

  after(() => rmSync(state, { recursive: true, force: true }))

  const start = (replies, ...options) => {
    writeFileSync(join(state, 'calls'), '')
    writeFileSync(join(state, 'replies'), JSON.stringify(replies))
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...options], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: [state, process.env.PATH].join(delimiter),
        STUB_STATE: state,
        GITHUB_REPOSITORY: 'AKogut/flakemetry',
      },
    })
    const calls = readFileSync(join(state, 'calls'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    return { status, stdout, stderr, posted: calls.filter((call) => call.includes('-X')) }
  }

  const failed = {
    'actions/runs/50053973220': e2eRun(),
    'actions/runs/50053973220/jobs': [{ jobs: [] }, { jobs: [e2eJob()] }],
    issues: [[], []],
  }
  const recovered = {
    'actions/runs/9': nightly(9, 'success'),
    'actions/workflows/7/runs': { workflow_runs: [nightly(9, 'success')] },
    issues: [[issue({ number: 3, user: { login: 'AKogut' } })], [issue({ number: 12 })]],
  }

  it('opens an issue assigned to the owner of the repository', () => {
    const { status, stdout, posted } = start(failed, '--run', '50053973220')
    assert.equal(status, 0)
    assert.match(stdout, /New issue: Scheduled run failed: e2e/)
    assert.equal(posted.length, 1)
    const [path, ...fields] = posted[0]
    assert.equal(path, 'repos/AKogut/flakemetry/issues')
    assert.deepEqual(
      fields.filter((field) => !field.startsWith('body=')),
      [
        ...['-X', 'POST', '-f', 'title=Scheduled run failed: e2e', '-f'],
        ...['-f', 'assignees[]=AKogut', '-f', 'labels[]=type:bug', '-f', 'labels[]=area:ci'],
      ],
    )
    assert.ok(fields.some((field) => field.startsWith(`body=${E2E_REPORT}\n`)))
  })

  it('comments on the issue and closes it after a success', () => {
    const { status, posted } = start(recovered, '--run', '9')
    assert.equal(status, 0)
    assert.deepEqual(
      posted.map(([path]) => path.replace('repos/AKogut/flakemetry/', '')),
      ['issues/12/comments', 'issues/12'],
    )
    assert.ok(posted[1].includes('state=closed'))
  })

  it('posts nothing in a dry run', () => {
    for (const [replies, id] of [
      [failed, '50053973220'],
      [recovered, '9'],
    ]) {
      const { status, stdout, posted } = start(replies, '--run', id, '--dry-run')
      assert.equal(status, 0)
      assert.match(stdout, /dry run/)
      assert.deepEqual(posted, [])
    }
  })

  it('fails when GitHub does not answer', () => {
    const { status, stderr, posted } = start({}, '--run', '9')
    assert.equal(status, 1)
    assert.match(stderr, /Not Found/)
    assert.deepEqual(posted, [])
  })

  it('takes only the id of a run', () => {
    for (const options of [[], ['--run', ''], ['--run', '9/../10']]) {
      const { status, stderr } = start(recovered, ...options)
      assert.equal(status, 1)
      assert.match(stderr, /give --run the id of a run/)
    }
  })
})

describe('the list of workflows', () => {
  const read = (file) => readFileSync(new URL(file, WORKFLOWS), 'utf8')

  const block = (text, key, indent) => {
    const lines = text.split('\n')
    const start = lines.indexOf(`${' '.repeat(indent)}${key}:`)
    if (start === -1) return undefined
    const rest = lines.slice(start + 1)
    const end = rest.findIndex((line) => line.trim() && line.search(/\S/) <= indent)
    return rest.slice(0, end === -1 ? undefined : end).join('\n')
  }

  const nameOf = (file) => {
    const name = /^name: ([\w -]+)$/m.exec(read(file))?.[1]
    assert.ok(name, `${file} has no plain name on a line of its own`)
    return name
  }

  const triggersOf = (file) => {
    const triggers = block(read(file), 'on', 0)
    assert.ok(triggers, `${file} does not list its triggers on lines of their own under on:`)
    return triggers
  }

  it('is the workflows that have a schedule', () => {
    const scheduled = readdirSync(WORKFLOWS)
      .filter((file) => /\.ya?ml$/.test(file))
      .filter((file) => /^ +schedule:/m.test(triggersOf(file)))
      .map(nameOf)
    const watched = block(block(read(ALERT_WORKFLOW), 'on', 0), 'workflows', 4)
      .split('\n')
      .map((line) => line.replace(/^ {6}- /, ''))

    assert.deepEqual(
      watched.toSorted(),
      scheduled.toSorted(),
      `${ALERT_WORKFLOW} must name every workflow with a schedule and no other`,
    )
  })
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'

const WORKFLOWS = resolve(import.meta.dirname, '../../.github/workflows')

const workflows = readdirSync(WORKFLOWS)
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => ({ file, lines: readFileSync(join(WORKFLOWS, file), 'utf8').split('\n') }))

const indentOf = (line) => line.search(/\S/)

const stepAt = (lines, start) => {
  const end = lines.findIndex(
    (line, index) => index > start && line.trim() && indentOf(line) <= indentOf(lines[start]),
  )
  return lines.slice(start, end === -1 ? undefined : end)
}

const scriptOf = (file, name) => {
  const { lines } = workflows.find((workflow) => workflow.file === file)
  const step = stepAt(lines, lines.indexOf(`      - name: ${name}`))
  const run = step.findIndex((line) => line.trim() === 'run: |')
  assert.notEqual(run, -1, `${file} has no script in the step "${name}"`)
  return step.slice(run + 1).join('\n')
}

describe('every checkout', () => {
  const checkouts = workflows.flatMap(({ file, lines }) =>
    lines.flatMap((line, index) =>
      /^\s+- uses: actions\/checkout@/.test(line)
        ? [{ at: `${file}:${index + 1}`, step: stepAt(lines, index).join('\n') }]
        : [],
    ),
  )

  it('is found', () => {
    const mentions = workflows.flatMap(({ lines }) =>
      lines.filter((line) => line.includes('uses: actions/checkout')),
    )
    assert.ok(checkouts.length > 20)
    assert.equal(checkouts.length, mentions.length)
  })

  it('leaves no token in the working copy', () => {
    const keeping = checkouts.filter(({ step }) => !/^\s+persist-credentials: false$/m.test(step))
    assert.deepEqual(
      keeping.map(({ at }) => at),
      [],
      'add persist-credentials: false, and give the token to the one step that pushes',
    )
  })
})

describe('a list of workflow runs', () => {
  it('names the event, because a branch name alone also matches the runs of forks', () => {
    const unnamed = workflows.flatMap(({ file, lines }) =>
      lines.flatMap((line, index) =>
        line.includes('gh run list') && !line.includes('--event') ? [`${file}:${index + 1}`] : [],
      ),
    )
    assert.deepEqual(unnamed, [])
  })
})

describe('the demo the documentation is published with', () => {
  const STUB = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const args = process.argv.slice(2)
const state = process.env.STUB_STATE
const option = (name) => args[args.indexOf(name) + 1]
if (args[1] === 'download') {
  appendFileSync(join(state, 'downloads'), args[2] + '\\n')
  process.exit(0)
}
const runs = JSON.parse(readFileSync(join(state, 'runs'), 'utf8'))
if (!runs) {
  process.stderr.write('HTTP 502')
  process.exit(1)
}
const listed = runs
  .filter((run) => run.branch === option('--branch'))
  .filter((run) => !args.includes('--event') || run.event === option('--event'))
  .slice(0, Number(option('--limit')))
process.stdout.write(listed.map((run) => run.createdAt + ' ' + run.id + '\\n').join(''))
`
  const script = scriptOf('docs.yml', 'Add the public demo')
  const run = (id, event, day, branch = 'main') => ({
    id,
    event,
    branch,
    createdAt: `2026-12-${day}T14:30:00Z`,
  })
  let state

  before(() => {
    state = mkdtempSync(join(tmpdir(), 'workflows-'))
    writeFileSync(join(state, 'gh'), STUB, { mode: 0o755 })
  })

  after(() => rmSync(state, { recursive: true, force: true }))

  const publish = (runs) => {
    writeFileSync(join(state, 'downloads'), '')
    writeFileSync(join(state, 'runs'), JSON.stringify(runs))
    const { status } = spawnSync('bash', ['-e', '-c', script], {
      env: {
        ...process.env,
        PATH: [state, process.env.PATH].join(delimiter),
        STUB_STATE: state,
      },
    })
    const downloads = readFileSync(join(state, 'downloads'), 'utf8').split('\n').filter(Boolean)
    return { status, downloads }
  }

  it('is the newest one made on a schedule or by hand', () => {
    const nightly = run(1, 'schedule', '20')
    assert.deepEqual(publish([nightly]), { status: 0, downloads: ['1'] })
    assert.deepEqual(publish([run(2, 'workflow_dispatch', '21'), nightly]).downloads, ['2'])
    assert.deepEqual(publish([run(3, 'schedule', '22'), run(2, 'workflow_dispatch', '21')]), {
      status: 0,
      downloads: ['3'],
    })
  })

  it('never comes from a pull request or from another branch', () => {
    const others = [run(9, 'pull_request', '28'), run(8, 'workflow_dispatch', '27', 'docs/try')]
    assert.deepEqual(publish([...others, run(1, 'schedule', '20')]).downloads, ['1'])
    assert.deepEqual(publish(others), { status: 0, downloads: [] })
  })

  it('stops the build when the runs cannot be read, so the site never loses it', () => {
    const { status, downloads } = publish(null)
    assert.notEqual(status, 0)
    assert.deepEqual(downloads, [])
  })
})

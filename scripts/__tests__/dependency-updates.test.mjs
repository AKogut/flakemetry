import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import {
  mergeRoutineUpdates,
  refusals,
  summary,
  updatedDependencies,
  WORKFLOWS_MAIN_NEEDS,
} from '../dependency-updates.mjs'

const digest = (character) => `sha256:${character.repeat(64)}`

const message = (...dependencies) =>
  [
    'chore(deps): bump the production group',
    '',
    'Bumps the production group with some updates.',
    '',
    '---',
    'updated-dependencies:',
    ...dependencies.flatMap(([name, updateType]) => [
      `- dependency-name: ${name}`,
      '  dependency-version: 1.2.3',
      '  dependency-type: direct:production',
      ...(updateType ? [`  update-type: version-update:semver-${updateType}`] : []),
    ]),
    '...',
    '',
    'Signed-off-by: dependabot[bot] <support@github.com>',
  ].join('\n')

const commit = (overrides = {}) => ({
  sha: 'abcdef0123456789',
  author: { login: 'dependabot[bot]' },
  commit: {
    author: { name: 'dependabot[bot]' },
    message: message(['fastify', 'patch'], ['"@trpc/server"', 'minor']),
    verification: { verified: true },
  },
  ...overrides,
})

const withMessage = (text) => commit({ commit: { ...commit().commit, message: text } })

const manifest = {
  filename: 'apps/api/package.json',
  status: 'modified',
  patch: '@@ -1 +1 @@\n-    "fastify": "^5.12.8",\n+    "fastify": "^5.12.9",',
}

const dockerfile = (from, to) => ({
  filename: 'Dockerfile',
  status: 'modified',
  patch: `@@ -1,2 +1,2 @@\n-FROM ${from} AS base\n+FROM ${to} AS base\n RUN apk add openssl`,
})

const composeFile = (from, to) => ({
  filename: 'docker-compose.yml',
  status: 'modified',
  patch: `@@ -1,3 +1,3 @@\n   prometheus:\n-    image: ${from}\n+    image: ${to}\n     profiles: [observability]`,
})

const check = (name, conclusion = 'success', status = 'completed') => ({ name, conclusion, status })

const routine = (overrides = {}) => ({
  pull: {
    number: 1,
    title: 'chore(deps): bump fastify',
    html_url: 'https://example.com/pull/1',
    draft: false,
    user: { login: 'dependabot[bot]' },
    head: { sha: 'abcdef0123456789' },
  },
  commits: [commit()],
  files: [manifest],
  checkRuns: [check('ci (node 22)'), check('publish', 'skipped'), check('CodeQL', 'neutral')],
  ...overrides,
})

describe('what Dependabot recorded about an update', () => {
  it('names every dependency with its update type', () => {
    assert.deepEqual(updatedDependencies(commit().commit.message), [
      { name: 'fastify', updateType: 'version-update:semver-patch' },
      { name: '@trpc/server', updateType: 'version-update:semver-minor' },
    ])
  })

  it('is read from the trailer, not from notes quoted above it', () => {
    const quoted = `${message(['fastify', 'patch'])}\n\n${message(['fastify', 'major'])}`
    assert.deepEqual(updatedDependencies(quoted), [
      { name: 'fastify', updateType: 'version-update:semver-major' },
    ])
  })
})

describe('a routine update', () => {
  it('is merged when it is minor or patch and every check is green', () => {
    assert.deepEqual(refusals(routine()), [])
  })

  it('is merged when an image keeps its tag and only its digest moves', () => {
    const update = routine({
      commits: [withMessage(message(['node']))],
      files: [dockerfile(`node:26-alpine@${digest('a')}`, `node:26-alpine@${digest('b')}`)],
    })
    assert.deepEqual(refusals(update), [])
  })
})

describe('an update of an image in a compose file', () => {
  const update = (type, from, to) =>
    routine({
      commits: [withMessage(message([from.split(':')[0], type]))],
      files: [composeFile(from, to)],
    })

  it('is merged when it is minor', () => {
    assert.deepEqual(
      refusals(update('minor', 'prom/prometheus:v3.15.0', 'prom/prometheus:v3.17.0')),
      [],
    )
  })

  it('is left for a person when it is major', () => {
    assert.deepEqual(refusals(update('major', 'caddy:2-alpine', 'caddy:3-alpine')), [
      'major update of caddy',
    ])
  })

  it('is left for a person when its tag has no version to compare', () => {
    const from = 'pgsty/silo:RELEASE.2026-12-07T07-00-00Z'
    const to = 'pgsty/silo:RELEASE.2026-12-16T00-00-00Z'
    assert.deepEqual(refusals(update(undefined, from, to)), [
      'Dependabot gave no update type for pgsty/silo',
    ])
  })
})

describe('an update is left for a person when', () => {
  const left = (name, overrides, reason) =>
    it(name, () => assert.deepEqual(refusals(routine(overrides)), [reason]))

  left('the pull request is a draft', { pull: { ...routine().pull, draft: true } }, 'it is a draft')

  left(
    'one of its updates is major',
    { commits: [withMessage(message(['fastify', 'patch'], ['vite', 'major']))] },
    'major update of vite',
  )

  left(
    'its update type is one this script does not know',
    { commits: [withMessage(message(['fastify', 'epoch']))] },
    'epoch update of fastify',
  )

  left(
    'Dependabot recorded nothing about it',
    { commits: [withMessage('chore(deps): bump fastify from 5.12.8 to 5.12.9')] },
    'Dependabot recorded no update metadata',
  )

  left(
    'an update has no type and is not an image digest',
    { commits: [withMessage(message(['fastify', 'patch'], ['basic-ftp']))] },
    'Dependabot gave no update type for basic-ftp',
  )

  left(
    'an image changes its tag along with its digest',
    {
      commits: [withMessage(message(['node']))],
      files: [dockerfile(`node:26-alpine@${digest('a')}`, `node:27-alpine@${digest('b')}`)],
    },
    'Dependabot gave no update type for node',
  )

  left(
    'a digest moves in one file and something else in another',
    {
      commits: [withMessage(message(['node']))],
      files: [
        dockerfile(`node:26-alpine@${digest('a')}`, `node:26-alpine@${digest('b')}`),
        manifest,
      ],
    },
    'Dependabot gave no update type for node',
  )

  left(
    'GitHub shows no diff to find a digest in',
    {
      commits: [withMessage(message(['node']))],
      files: [{ filename: 'Dockerfile', status: 'modified' }],
    },
    'Dependabot gave no update type for node',
  )

  left(
    'a file is added or renamed instead of moving to another digest',
    {
      commits: [withMessage(message(['node']))],
      files: [{ filename: 'Dockerfile', status: 'renamed', patch: '@@ -1 +1 @@\n FROM node' }],
    },
    'Dependabot gave no update type for node',
  )

  left(
    'someone else committed to its branch',
    { commits: [commit(), commit({ author: { login: 'octocat' } })] },
    'it has commits by octocat',
  )

  left(
    'a commit belongs to no GitHub account',
    {
      commits: [
        commit(),
        commit({ author: null, commit: { ...commit().commit, author: { name: 'Someone' } } }),
      ],
    },
    'it has commits by Someone',
  )

  left(
    'a commit names Dependabot as its author without a verified signature',
    { commits: [commit({ commit: { ...commit().commit, verification: { verified: false } } })] },
    'GitHub has not verified abcdef0',
  )

  left(
    'it changes a workflow',
    { files: [manifest, { ...manifest, filename: '.github/workflows/ci.yml' }] },
    'it changes .github/workflows/ci.yml',
  )

  left(
    'it changes an action of this repository',
    { files: [manifest, { ...manifest, filename: '.github/actions/flakemetry/action.yml' }] },
    'it changes .github/actions/flakemetry/action.yml',
  )

  left(
    'it moves a workflow out of its folder',
    {
      files: [{ ...manifest, filename: 'old.yml', previous_filename: '.github/workflows/ci.yml' }],
    },
    'it changes .github/workflows/ci.yml',
  )

  left('no check has run', { checkRuns: [] }, 'no check has run on its head commit')

  for (const status of ['queued', 'in_progress']) {
    left(
      `a check is ${status}`,
      { checkRuns: [check('ci (node 22)'), check('stack', null, status)] },
      'still running: stack',
    )
  }

  for (const conclusion of [
    'failure',
    'cancelled',
    'timed_out',
    'action_required',
    'startup_failure',
    'stale',
  ]) {
    left(
      `a check ended as ${conclusion}`,
      { checkRuns: [check('ci (node 22)'), check('helm', conclusion)] },
      'not green: helm',
    )
  }

  it('several reasons apply, and it names each', () => {
    const update = routine({
      commits: [withMessage(message(['vite', 'major']))],
      checkRuns: [check('ci (node 22)', 'failure')],
    })
    assert.deepEqual(refusals(update), ['major update of vite', 'not green: ci (node 22)'])
  })
})

describe('a sweep over the open pull requests', () => {
  const repository = (updates, { refuseMerge, refuseDispatch } = {}) => {
    const calls = { merged: [], dispatched: [] }
    const of = (pull) => updates.find((update) => update.pull.number === pull.number)
    return {
      calls,
      github: {
        openPulls: async () => updates.map(({ pull }) => pull),
        commits: async (pull) => of(pull).commits,
        files: async (pull) => of(pull).files,
        checkRuns: async (pull) => of(pull).checkRuns,
        squashMerge: async (pull) => {
          if (refuseMerge?.includes(pull.number)) throw new Error('Pull Request is not mergeable')
          calls.merged.push(pull.number)
        },
        dispatchOnMain: async (workflow) => {
          if (refuseDispatch?.includes(workflow)) throw new Error('Workflow does not exist')
          calls.dispatched.push(workflow)
        },
      },
    }
  }

  const numbered = (number, overrides = {}) =>
    routine({ ...overrides, pull: { ...routine().pull, number, ...overrides.pull } })

  const red = { checkRuns: [check('ci (node 22)', 'failure')] }

  it('merges the routine ones, leaves the rest and starts what main needs once', async () => {
    const { github, calls } = repository([numbered(1), numbered(2, red), numbered(3)])
    const { outcomes } = await mergeRoutineUpdates({ github, dryRun: false })

    assert.deepEqual(calls.merged, [1, 3])
    assert.deepEqual(calls.dispatched, WORKFLOWS_MAIN_NEEDS)
    assert.deepEqual(
      outcomes.map(({ merged }) => merged),
      [true, false, true],
    )
  })

  it('ignores a pull request Dependabot did not open', async () => {
    const { github, calls } = repository([numbered(1, { pull: { user: { login: 'octocat' } } })])
    const { outcomes } = await mergeRoutineUpdates({ github, dryRun: false })

    assert.deepEqual(outcomes, [])
    assert.deepEqual(calls.merged, [])
  })

  it('merges and starts nothing on a dry run', async () => {
    const { github, calls } = repository([numbered(1), numbered(2, red)])
    const result = await mergeRoutineUpdates({ github, dryRun: true })

    assert.deepEqual(calls, { merged: [], dispatched: [] })
    assert.match(summary(result), /dry run/)
    assert.match(summary(result), /#1\].*\| would merge \|/)
    assert.match(summary(result), /#2\].*\| left \| not green: ci \(node 22\) \|/)
  })

  it('starts nothing on main when nothing was merged', async () => {
    const { github, calls } = repository([numbered(1, red)])
    await mergeRoutineUpdates({ github, dryRun: false })

    assert.deepEqual(calls.dispatched, [])
  })

  it('goes on after a merge GitHub refuses, and says why it did', async () => {
    const { github, calls } = repository([numbered(1), numbered(2)], { refuseMerge: [1] })
    const result = await mergeRoutineUpdates({ github, dryRun: false })

    assert.deepEqual(calls.merged, [2])
    assert.match(summary(result), /#1\].*GitHub refused the merge: Pull Request is not mergeable/)
    assert.match(summary(result), /#2\].*\| merged \|/)
  })

  it('starts the other workflows when one does not start, and reports it', async () => {
    const { github, calls } = repository([numbered(1)], { refuseDispatch: ['images.yml'] })
    const result = await mergeRoutineUpdates({ github, dryRun: false })

    assert.equal(calls.dispatched.length, WORKFLOWS_MAIN_NEEDS.length - 1)
    assert.match(summary(result), /`images\.yml`, which did not start: Workflow does not exist/)
  })

  it('says so when there is nothing to look at', async () => {
    const { github } = repository([])
    const result = await mergeRoutineUpdates({ github, dryRun: false })

    assert.match(summary(result), /Dependabot has no open pull request/)
  })

  it('keeps a title from breaking the table', async () => {
    const { github } = repository([numbered(1, { pull: { title: 'bump a|b \\ c' } })])
    const result = await mergeRoutineUpdates({ github, dryRun: true })

    assert.ok(summary(result).includes('bump a\\|b \\\\ c'))
  })
})

describe('every workflow started on main after a merge', () => {
  for (const workflow of WORKFLOWS_MAIN_NEEDS) {
    it(`${workflow} runs for a push to main and can be started by hand`, () => {
      const source = readFileSync(
        new URL(`../../.github/workflows/${workflow}`, import.meta.url),
        'utf8',
      )
      const triggers = source.slice(source.indexOf('\non:'), source.indexOf('\njobs:'))
      assert.match(triggers, /^ {2}push:\n {4}branches: \[main\]$/m)
      assert.match(triggers, /^ {2}workflow_dispatch:/m)
    })
  }
})

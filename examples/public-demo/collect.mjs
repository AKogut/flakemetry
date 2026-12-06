import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { noTestsBatch, withJobConclusion } from './lib/batches.mjs'
import { candidatesOf, COLLECTORS, takeFirstPerSource } from './lib/collectors.mjs'
import { knownSources, writeBatch } from './lib/history.mjs'
import { MOBILE_JOBS, PROJECTS } from './projects.mjs'

const [history] = process.argv.slice(2)
if (!history) {
  process.stderr.write('usage: collect.mjs <history directory>\n')
  process.exit(1)
}

const LOOKBACK_RUNS = 30
const MAX_ARTIFACT_PAGES = 5
const MAX_BUFFER = 512 * 1024 * 1024

const api = (path) =>
  JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: MAX_BUFFER }))

const downloadArtifact = (artifact) => {
  const directory = mkdtempSync(join(tmpdir(), 'demo-artifact-'))
  const archive = join(directory, 'artifact.zip')
  writeFileSync(
    archive,
    execFileSync('gh', ['api', artifact.archive_download_url], { maxBuffer: MAX_BUFFER }),
  )
  execFileSync('unzip', ['-q', '-o', archive, '-d', directory])
  return directory
}

const NO_TEST_RUNS = {
  'restful-booker': {
    workflow: 'report.yml',
    variantOf: (job) => (job.name.startsWith('Test and publish') ? 'live' : null),
    alreadyHas: (known, runId) => known.has(`r${runId}-live`) || known.has(`r${runId}-local`),
  },
  mobile: {
    workflow: 'nightly-e2e.yml',
    variantOf: (job) =>
      MOBILE_JOBS.find((candidate) => job.name.startsWith(candidate.match))?.variant ?? null,
    alreadyHas: (known, runId, variant) => known.has(`r${runId}-${variant}`),
  },
}

const metaFrom = (slug, run) => ({
  slug,
  runId: run.id,
  sha: run.head_sha,
  branch: run.head_branch,
  event: run.event,
  startedAt: run.created_at,
})

let collected = 0
let failed = 0

const listArtifacts = (project) => {
  const listed = []
  for (let page = 1; page <= MAX_ARTIFACT_PAGES; page += 1) {
    const { artifacts } = api(`repos/${project.repo}/actions/artifacts?per_page=100&page=${page}`)
    listed.push(...artifacts)
    if (artifacts.length < 100) break
  }
  return listed
}

const collectArtifacts = (project, known) => {
  const rule = NO_TEST_RUNS[project.slug]
  const runs = new Map()
  const jobs = new Map()
  const jobsOf = (runId) => {
    if (!jobs.has(runId)) {
      jobs.set(runId, api(`repos/${project.repo}/actions/runs/${runId}/jobs?per_page=50`).jobs)
    }
    return jobs.get(runId)
  }
  const take = ({ collector, artifact, match, source }) => {
    let directory
    try {
      const runId = artifact.workflow_run.id
      if (!runs.has(runId)) runs.set(runId, api(`repos/${project.repo}/actions/runs/${runId}`))
      directory = downloadArtifact(artifact)
      const meta = metaFrom(project.slug, runs.get(runId))
      const variant = collector.variant(match)
      const batch = collector.build(directory, meta, variant, source)
      if (!batch) return false
      const conclusion = rule
        ? jobsOf(runId).find((job) => rule.variantOf(job) === variant)?.conclusion
        : undefined
      writeBatch(history, project.slug, withJobConclusion(batch, conclusion), source)
      return true
    } catch (error) {
      failed += 1
      process.stderr.write(`${project.slug} ${artifact.name}: ${error.message}\n`)
      return false
    } finally {
      if (directory) rmSync(directory, { recursive: true, force: true })
    }
  }
  collected += takeFirstPerSource(
    candidatesOf(COLLECTORS[project.slug], listArtifacts(project)),
    known,
    take,
  )
}

const collectRunsWithoutTests = (project, known) => {
  const rule = NO_TEST_RUNS[project.slug]
  if (!rule) return
  const { workflow_runs: runs } = api(
    `repos/${project.repo}/actions/workflows/${rule.workflow}/runs?branch=main&status=completed&per_page=${LOOKBACK_RUNS}`,
  )
  for (const run of runs) {
    const { jobs } = api(`repos/${project.repo}/actions/runs/${run.id}/jobs?per_page=50`)
    for (const job of jobs) {
      const variant = rule.variantOf(job)
      if (!variant || !['failure', 'cancelled'].includes(job.conclusion)) continue
      if (rule.alreadyHas(known, run.id, variant)) continue
      const source = `r${run.id}-${variant}`
      writeBatch(
        history,
        project.slug,
        withJobConclusion(
          noTestsBatch(metaFrom(project.slug, run), variant, source),
          job.conclusion,
        ),
        source,
      )
      known.add(source)
      collected += 1
    }
  }
}

for (const project of PROJECTS) {
  const known = knownSources(history, project.slug)
  try {
    collectArtifacts(project, known)
    collectRunsWithoutTests(project, known)
  } catch (error) {
    failed += 1
    process.stderr.write(`${project.slug}: ${error.message}\n`)
  }
}

process.stdout.write(`collected ${collected} new run(s), ${failed} could not be read\n`)

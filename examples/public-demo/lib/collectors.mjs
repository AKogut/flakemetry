import { globSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

import { MOBILE_JOBS } from '../projects.mjs'
import {
  allureBatch,
  junitBatch,
  ownTestsBatch,
  reporterBatch,
  restfulReporterBatch,
  wdioBatch,
  withoutTargetIndependentTests,
  xcresultBatch,
} from './batches.mjs'

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

export const COLLECTORS = {
  flakemetry: [
    {
      match: /^own-test-results$/,
      source: (artifact) => `r${artifact.workflow_run.id}`,
      variant: () => undefined,
      build: (directory, meta, _variant, source) =>
        ownTestsBatch(
          globSync(join(directory, '**', 'junit.xml')).map((file) => ({
            directory: relative(directory, dirname(file)),
            xml: readFileSync(file, 'utf8'),
          })),
          meta,
          source,
          globSync(join(directory, '**', 'flakemetry-results.json')).map((file) => ({
            directory: relative(directory, dirname(file)),
            batch: readJson(file),
          })),
        ),
    },
  ],
  playwright: [
    {
      match: /^flakemetry-\w+-(chromium|firefox|webkit)$/,
      source: (artifact) => `a${artifact.id}`,
      variant: (match) => match[1],
      build: (directory, meta, variant, source) => {
        const file = globSync(join(directory, '**', 'run.json'))[0]
        return file ? reporterBatch(readJson(file), meta, variant, source) : null
      },
    },
  ],
  'restful-booker': [
    {
      match: /^junit-local-target$/,
      source: (artifact) => `a${artifact.id}`,
      variant: () => 'local',
      build: (directory, meta, variant, source) => {
        const file = globSync(join(directory, '**', '*.xml'))[0]
        return file ? junitBatch(readFileSync(file, 'utf8'), meta, variant, source) : null
      },
    },
    {
      match: /^junit-report-(live|local)-\d+$/,
      source: (artifact, match) => `r${artifact.workflow_run.id}-${match[1]}`,
      variant: (match) => match[1],
      build: (directory, meta, variant, source) => {
        const recorded = globSync(join(directory, '**', 'flakemetry-run.json'))[0]
        if (recorded) return restfulReporterBatch(readJson(recorded), meta, variant, source)
        const file = globSync(join(directory, '**', '*.xml'))[0]
        return file
          ? withoutTargetIndependentTests(
              junitBatch(readFileSync(file, 'utf8'), meta, variant, source),
            )
          : null
      },
    },
  ],
  mobile: [
    {
      match: /^flakemetry-results-(android|ios)$/,
      source: (artifact, match) => `r${artifact.workflow_run.id}-appium-${match[1]}`,
      variant: (match) => `appium-${match[1]}`,
      build: (directory, meta, variant, source) =>
        wdioBatch(
          globSync(join(directory, '**', 'flakemetry-results-*.json'))
            .sort()
            .map(readJson),
          meta,
          variant,
          source,
        ),
    },
    {
      match: /^allure-results-(android|ios)$/,
      source: (artifact, match) => `r${artifact.workflow_run.id}-appium-${match[1]}`,
      variant: (match) => `appium-${match[1]}`,
      build: (directory, meta, variant, source) =>
        allureBatch(
          globSync(join(directory, '**', '*-result.json')).map(readJson),
          meta,
          variant,
          source,
        ),
    },
    {
      match: /^espresso-results$/,
      source: (artifact) => `r${artifact.workflow_run.id}-espresso`,
      variant: () => 'espresso',
      build: (directory, meta, variant, source) => {
        const file = globSync(join(directory, '**', 'TEST-*.xml'))[0]
        return file ? junitBatch(readFileSync(file, 'utf8'), meta, variant, source) : null
      },
    },
    {
      match: /^xcuitest-results$/,
      source: (artifact) => `r${artifact.workflow_run.id}-xcuitest`,
      variant: () => 'xcuitest',
      build: (directory, meta, variant, source) => {
        const file = globSync(join(directory, '**', 'xcuitest-tests.json'))[0]
        return file ? xcresultBatch(readJson(file), meta, variant, source) : null
      },
    },
  ],
}

export const JOBS = {
  'restful-booker': {
    workflow: 'report.yml',
    variantOf: (job) => (job.name.startsWith('Test and ') ? 'live' : null),
    passesWhenTestsFail: true,
    alreadyHas: (known, runId) => known.has(`r${runId}-live`) || known.has(`r${runId}-local`),
  },
  mobile: {
    workflow: 'nightly-e2e.yml',
    variantOf: (job) =>
      MOBILE_JOBS.find((candidate) => job.name.startsWith(candidate.match))?.variant ?? null,
    alreadyHas: (known, runId, variant) => known.has(`r${runId}-${variant}`),
  },
}

export const conclusionOf = (rule, jobs, variant) => {
  const conclusion = jobs.find((job) => rule.variantOf(job) === variant)?.conclusion
  return rule.passesWhenTestsFail && conclusion === 'success' ? undefined : conclusion
}

const isSameRepository = (id, headId) => id !== undefined && id === headId

export const isCollectable = ({ expired, workflow_run: run }) =>
  !expired &&
  run?.head_branch === 'main' &&
  isSameRepository(run.repository_id, run.head_repository_id)

export const isOwnRun = (run) => isSameRepository(run.repository?.id, run.head_repository?.id)

export const candidatesOf = (collectors, artifacts) =>
  collectors.flatMap((collector) =>
    artifacts.filter(isCollectable).flatMap((artifact) => {
      const match = collector.match.exec(artifact.name)
      return match
        ? [{ collector, artifact, match, source: collector.source(artifact, match) }]
        : []
    }),
  )

export const takeFirstPerSource = (candidates, known, take) => {
  let taken = 0
  for (const candidate of candidates) {
    if (known.has(candidate.source)) continue
    if (!take(candidate)) continue
    known.add(candidate.source)
    taken += 1
  }
  return taken
}

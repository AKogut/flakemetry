import { ingestRunBatchSchema } from '@flakemetry/contracts'
import { computeFingerprint, hashParams } from '@flakemetry/core'
import { describe, expect, it } from 'vitest'

import { HARD_NAMES, smallHistory } from '../lib/small-history.mjs'
import { PROJECTS } from '../projects.mjs'

const WEB = 'http://localhost:3000'
const DAY = 86_400_000
const MOMENTS = [
  '2026-12-21T00:00:00.000Z',
  '2026-12-31T23:59:59.999Z',
  '2028-03-01T00:00:01.000Z',
  '2031-07-15T12:34:56.789Z',
].map((moment) => new Date(moment))

const shapeOf = ({ batches }) =>
  batches.map(({ slug, source, batch }) => [
    slug,
    source,
    batch.run.status,
    batch.executions.map(({ title, status, attempt }) => [title, status, attempt]),
  ])

describe('smallHistory', () => {
  it('is the same for the same moment', () => {
    expect(smallHistory(MOMENTS[0], WEB)).toEqual(smallHistory(MOMENTS[0], WEB))
  })

  it.each(MOMENTS)('has the same runs, all from the two weeks before %s', (now) => {
    const history = smallHistory(now, WEB)

    expect(shapeOf(history)).toEqual(shapeOf(smallHistory(MOMENTS[0], WEB)))
    for (const { batch } of history.batches) {
      const age = now.getTime() - new Date(batch.run.startedAt).getTime()
      expect(age).toBeGreaterThan(0)
      expect(age).toBeLessThan(13 * DAY)
    }
  })

  it('has runs the API accepts, each with a key of its own', () => {
    const { batches } = smallHistory(MOMENTS[0], WEB)
    const parsed = batches.map(({ batch }) =>
      ingestRunBatchSchema.parse(JSON.parse(JSON.stringify(batch))),
    )

    expect(new Set(parsed.map((batch) => batch.idempotencyKey)).size).toBe(batches.length)
  })

  it('has several runs of every project, with a failure and a flaky test in each', () => {
    const { batches } = smallHistory(MOMENTS[0], WEB)

    for (const { slug } of PROJECTS) {
      const runs = batches.filter((entry) => entry.slug === slug)
      const statuses = runs.flatMap(({ batch }) => batch.executions.map(({ status }) => status))
      expect(runs.length).toBeGreaterThan(3)
      expect(statuses).toEqual(expect.arrayContaining(['pass', 'fail', 'flaky']))
    }
  })

  it('saves an analysis for a failure it has, by the test and the time of the failure', () => {
    const { batches, analyses } = smallHistory(MOMENTS[0], WEB)

    for (const [slug, saved] of Object.entries(analyses)) {
      const failures = batches
        .filter((entry) => entry.slug === slug)
        .flatMap(({ batch }) => batch.executions)
        .filter((execution) => execution.error)
        .map((execution) => ({
          test: computeFingerprint({ ...execution, paramsHash: hashParams(execution.params) }),
          failedAt: execution.startedAt,
        }))
      for (const { test, failedAt } of Object.values(saved)) {
        expect(failures).toContainEqual({ test, failedAt })
      }
    }
    expect(Object.keys(analyses)).toEqual(['flakemetry', 'playwright'])
  })

  it('puts the address of the dashboard it is given into an error', () => {
    const { batches } = smallHistory(MOMENTS[0], 'http://localhost:3010')

    expect(JSON.stringify(batches)).toContain('http://localhost:3010/sign-in')
    expect(JSON.stringify(batches)).not.toContain(WEB)
  })

  it('keeps the names that are hard for the checks', () => {
    expect(HARD_NAMES.signInFile).toMatch(/\/sign-in/)
    expect(HARD_NAMES.signInTest).toMatch(/\/sign-in/)
    for (const name of ['markupTest', 'markupCase', 'markupStep']) {
      expect(HARD_NAMES[name]).toMatch(/<script\b/)
    }
    expect(HARD_NAMES.markupSuite).toMatch(/<form\b/)
  })
})

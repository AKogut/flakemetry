import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'
import type { Page } from '@playwright/test'

import { expect, test } from '../support/fixtures'
import { HARD_NAMES, type HardProject, PARAMETRIZED, TWINS } from '../support/hard-names'

const PAGES: { name: string; path: (hard: HardProject) => string; shows: string }[] = [
  { name: 'runs', path: ({ path }) => `${path}/runs`, shows: HARD_NAMES.branch },
  { name: 'run', path: ({ recentRun }) => recentRun, shows: HARD_NAMES.title },
  { name: 'flaky board', path: ({ path }) => `${path}/flaky`, shows: HARD_NAMES.title },
  { name: 'suite health', path: ({ path }) => `${path}/suite-health`, shows: HARD_NAMES.title },
  { name: 'test health', path: ({ path }) => `${path}/health`, shows: HARD_NAMES.project },
  { name: 'overview', path: ({ path }) => path, shows: HARD_NAMES.title },
  { name: 'cost', path: ({ path }) => `${path}/cost`, shows: HARD_NAMES.title },
  { name: 'test', path: ({ longTest }) => longTest, shows: HARD_NAMES.title },
  { name: 'related test', path: ({ twinTest }) => twinTest, shows: HARD_NAMES.title },
]

const tooWide = (page: Page) =>
  page.evaluate(() => {
    const wide = (element: Element) => element.scrollWidth > element.clientWidth
    const outside = (element: Element) =>
      element.getBoundingClientRect().right > document.documentElement.clientWidth
    return {
      page: wide(document.documentElement),
      cards: [...document.querySelectorAll('.card')].filter((card) => wide(card) || outside(card))
        .length,
    }
  })

for (const { name, path, shows } of PAGES) {
  test(`names without a space stay inside the ${name} page on a wide screen`, async ({
    page,
    seeded,
  }) => {
    await page.goto(path(seeded.hard))
    await expect(page.getByText(shows).filter({ visible: true }).first()).toBeVisible()

    expect(await tooWide(page)).toEqual({ page: false, cards: 0 })
  })
}

test('a font with wide letters keeps the cards of a test page inside', async ({ page, seeded }) => {
  await page.goto(seeded.hard.longTest)
  await page.addStyleTag({ content: '* { letter-spacing: 0.6px !important }' })

  for (const width of [1200, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    expect(await tooWide(page), `${width}px`).toEqual({ page: false, cards: 0 })
  }
})

test.describe('on a small window', () => {
  test.use({ viewport: { width: 920, height: 800 } })

  for (const { name, path, shows } of PAGES) {
    test(`a table that is too wide does not push the ${name} page sideways`, async ({
      page,
      seeded,
    }) => {
      await page.goto(path(seeded.hard))
      await expect(page.getByText(shows).filter({ visible: true }).first()).toBeVisible()

      expect((await tooWide(page)).page).toBe(false)
    })
  }
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  for (const { name, path, shows } of PAGES) {
    test(`names without a space stay inside the ${name} page`, async ({ page, seeded }) => {
      await page.goto(path(seeded.hard))
      await expect(page.getByText(shows).filter({ visible: true }).first()).toBeVisible()

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    })
  }
})

test('a token and an audit event with long names stay inside their tables', async ({
  page,
  seeded,
}) => {
  const id = randomUUID()
  const name = `${id}${'x'.repeat(200)}`
  const prisma = createPrismaClient()
  const projectId = seeded.project.split('/').at(-1) ?? ''
  const { orgId } = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { orgId: true },
  })
  await prisma.ingestToken.create({ data: { orgId, projectId, name, tokenHash: id } })
  await prisma.auditEvent.create({
    data: { orgId, projectId, action: 'token.created', target: name, details: { name } },
  })

  try {
    for (const settings of ['tokens', 'audit']) {
      await page.goto(`${seeded.project}/settings/${settings}`)
      await expect(page.getByRole('cell', { name }).first()).toBeVisible()
      expect(await tooWide(page), settings).toEqual({ page: false, cards: 0 })
    }
  } finally {
    await prisma.ingestToken.deleteMany({ where: { tokenHash: id } })
    await prisma.auditEvent.deleteMany({ where: { projectId, target: name } })
    await prisma.$disconnect()
  }
})

for (const { name, path } of [
  { name: 'cost', path: ({ path }: HardProject) => `${path}/cost` },
  { name: 'flaky board', path: ({ path }: HardProject) => `${path}/flaky` },
  { name: 'suite health', path: ({ path }: HardProject) => `${path}/suite-health` },
  { name: 'run', path: ({ recentRun }: HardProject) => recentRun },
]) {
  test(`the ${name} page tells apart tests that differ only in their parameters`, async ({
    page,
    seeded,
  }) => {
    await page.goto(path(seeded.hard))

    for (const { title, labels } of [TWINS, PARAMETRIZED]) {
      for (const label of labels) {
        const row = page.getByRole(name === 'run' ? 'listitem' : 'row').filter({ hasText: title })
        await expect(row.filter({ hasText: label }).first()).toBeVisible()
      }
    }
  })
}

test('related failures tell apart tests that differ only in their parameters', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.hard.twinTest)

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    `${TWINS.title} ${TWINS.labels[0]}`,
  )
  const related = page
    .locator('.card')
    .filter({ hasText: 'Related failures' })
    .getByRole('listitem')
  for (const [title, label] of [
    [TWINS.title, TWINS.labels[1]],
    [PARAMETRIZED.title, PARAMETRIZED.labels[0]],
    [PARAMETRIZED.title, PARAMETRIZED.labels[1]],
  ]) {
    await expect(related.filter({ hasText: `${title} ${label}` })).toHaveCount(1)
  }
})

test('a date in another year names the year', async ({ page, seeded }) => {
  const { oldRun, oldYear, path } = seeded.hard
  await page.goto(`${path}/runs`)
  const rows = page.getByRole('table').getByRole('row')
  await expect(rows.nth(2)).toContainText(new RegExp(`, ${oldYear}, \\d\\d:\\d\\d$`))

  await page.goto(oldRun)
  await expect(page.locator('.run-head')).toContainText(
    new RegExp(`, ${oldYear}, \\d\\d:\\d\\d UTC`),
  )
})

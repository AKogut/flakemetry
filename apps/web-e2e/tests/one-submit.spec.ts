import { randomUUID } from 'node:crypto'

import type { Page } from '@playwright/test'

import { expect, test } from '../support/fixtures'

const unique = (): string => randomUUID().slice(0, 8)

const answerSlowly = async (page: Page): Promise<() => number> => {
  let sent = 0
  await page.route('**/*', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    sent += 1
    const response = await route.fetch()
    await new Promise((resolve) => setTimeout(resolve, 300))
    return route.fulfill({ response })
  })
  return () => sent
}

const expectOneSubmit = async (page: Page, button: string, sent: () => number): Promise<void> => {
  await page.getByRole('button', { name: button, exact: true }).dblclick()
  await expect.poll(sent).toBe(1)
  await expect(page.locator('form[aria-busy="true"]')).toHaveCount(0)
}

test('a double click makes one ingest token, the one that is shown', async ({ page, seeded }) => {
  const name = `browser-tests-${unique()}`
  await page.goto(`${seeded.project}/settings/tokens`)
  await page.getByRole('textbox', { name: 'Token name' }).fill(name)
  const sent = await answerSlowly(page)

  await expectOneSubmit(page, 'Create token', sent)

  await expect(page.getByText(/^fmk_[0-9a-f]{48}$/)).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(1)
  expect(sent()).toBe(1)
})

test('a double click makes one invitation', async ({ page, seeded }) => {
  const email = `browser-tests-${unique()}@e2e.flakemetry.test`
  await page.goto(`${seeded.project}/settings/members`)
  await page.getByPlaceholder('teammate@acme.com').fill(email)
  const sent = await answerSlowly(page)

  await expectOneSubmit(page, 'Invite', sent)

  await expect(page.getByText(/\/invite\/fmk_[0-9a-f]{48}$/)).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(1)
  expect(sent()).toBe(1)
})

test('a double click adds one channel', async ({ page, seeded }) => {
  const ending = unique().slice(0, 4)
  await page.goto(`${seeded.project}/settings/notifications`)
  await page.getByLabel('Kind').selectOption('discord')
  await page
    .getByLabel('Webhook URL or email address')
    .fill(`https://hooks.example.com/services/${ending}`)
  const sent = await answerSlowly(page)

  await expectOneSubmit(page, 'Add channel', sent)

  const row = page.getByRole('row').filter({ hasText: ending })
  await expect(row).toHaveCount(1)
  expect(sent()).toBe(1)

  await row.getByRole('button', { name: 'Remove' }).click()
  await expect(row).toHaveCount(0)
})

test('a double click makes one team and no refusal', async ({ page, seeded }) => {
  const name = `Browser tests ${unique()}`
  await page.goto(`${seeded.project}/settings/teams`)
  await page.getByPlaceholder('Team name').fill(name)
  const sent = await answerSlowly(page)

  await expectOneSubmit(page, 'Create team', sent)

  const saved = page
    .locator('.card')
    .filter({ has: page.getByRole('button', { name: 'Delete team' }) })
    .filter({ has: page.locator(`input[value="${name}"]`) })
  await expect(saved).toHaveCount(1)
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
  expect(sent()).toBe(1)

  await saved.getByRole('button', { name: 'Delete team' }).click()
  await expect(saved).toHaveCount(0)
})

test('a form can be sent again after its answer came', async ({ page, seeded }) => {
  const first = `browser-tests-${unique()}`
  const second = `browser-tests-${unique()}`
  await page.goto(`${seeded.project}/settings/tokens`)

  for (const name of [first, second]) {
    await page.getByRole('textbox', { name: 'Token name' }).fill(name)
    await page.getByRole('button', { name: 'Create token' }).click()
    await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(1)
  }
})

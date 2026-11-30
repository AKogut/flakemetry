import { randomUUID } from 'node:crypto'

import type { Page } from '@playwright/test'

import { expect, test } from '../support/fixtures'

const TOKEN = /^fmk_[0-9a-f]{48}$/

const createToken = async (page: Page, project: string): Promise<string> => {
  const name = `browser-tests-${randomUUID().slice(0, 8)}`
  await page.goto(`${project}/settings/tokens`)
  await page.getByRole('textbox', { name: 'Token name' }).fill(name)
  await page.getByRole('button', { name: 'Create token' }).click()
  return name
}

test('a new ingest token is shown with a warning and listed by its name', async ({
  page,
  seeded,
}) => {
  const name = await createToken(page, seeded.project)

  await expect(page.getByText('Copy this token now — it is shown only once.')).toBeVisible()
  await expect(page.getByText(TOKEN)).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText('active')
})

test('a new ingest token is gone after a reload', async ({ page, seeded }) => {
  test.fail(true, 'https://github.com/AKogut/flakemetry/issues/501')
  const name = await createToken(page, seeded.project)
  await expect(page.getByText(TOKEN)).toBeVisible()

  await page.reload()

  await expect(page.getByRole('row').filter({ hasText: name })).toContainText('active')
  await expect(page.getByText(TOKEN)).toHaveCount(0)
})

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

const expectListedWithoutTheToken = async (page: Page, name: string): Promise<void> => {
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText('active')
  await expect(page.getByText(TOKEN)).toHaveCount(0)
  await expect(page.getByText('it is shown only once')).toHaveCount(0)
}

test('a new ingest token is shown with a warning and listed by its name', async ({
  page,
  seeded,
}) => {
  const name = await createToken(page, seeded.project)

  await expect(page.getByText('Copy this token now — it is shown only once.')).toBeVisible()
  await expect(page.getByText(TOKEN)).toHaveCount(1)
  await expect(page.getByText(TOKEN)).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText('active')
})

test('a new ingest token is gone after a reload', async ({ page, seeded }) => {
  const name = await createToken(page, seeded.project)
  await expect(page.getByText(TOKEN)).toBeVisible()

  await page.reload()

  await expectListedWithoutTheToken(page, name)
})

test('a new ingest token is gone after going away and back', async ({ page, seeded }) => {
  const name = await createToken(page, seeded.project)
  await expect(page.getByText(TOKEN)).toBeVisible()

  await page.getByRole('link', { name: 'Policy', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Policy' })).toBeVisible()
  await page.goBack()

  await expect(page.getByRole('heading', { level: 1, name: 'Ingest tokens' })).toBeVisible()
  await expectListedWithoutTheToken(page, name)
})

test('a new ingest token is not shown in a second tab', async ({ page, seeded }) => {
  const name = await createToken(page, seeded.project)
  await expect(page.getByText(TOKEN)).toBeVisible()

  const second = await page.context().newPage()
  await second.goto(`${seeded.project}/settings/tokens`)

  await expectListedWithoutTheToken(second, name)
})

test('the server refuses a token a member asks for', async ({ page, memberPage, seeded }) => {
  const answer = memberPage.waitForResponse((response) => response.request().method() === 'POST')
  const name = await createToken(memberPage, seeded.project)
  expect((await answer).ok()).toBe(false)
  await expect(memberPage.getByText(TOKEN)).toHaveCount(0)

  await page.goto(`${seeded.project}/settings/tokens`)
  await expect(page.getByRole('heading', { level: 1, name: 'Ingest tokens' })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0)
})

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false })

  test('a new ingest token is shown once in the answer to the form and not on the next visit', async ({
    page,
    seeded,
  }) => {
    const name = await createToken(page, seeded.project)

    await expect(page.getByText('Copy this token now — it is shown only once.')).toBeVisible()
    await expect(page.getByText(TOKEN)).toHaveCount(1)
    await expect(page.getByRole('row').filter({ hasText: name })).toContainText('active')

    await page.goto(`${seeded.project}/settings/tokens`)

    await expectListedWithoutTheToken(page, name)
  })
})

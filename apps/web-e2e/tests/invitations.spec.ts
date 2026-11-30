import { randomUUID } from 'node:crypto'

import type { Page } from '@playwright/test'

import { expect, test } from '../support/fixtures'

const INVITE_LINK = /^https?:\/\/\S+\/invite\/fmk_[0-9a-f]{48}$/

const invite = async (page: Page, project: string): Promise<string> => {
  const email = `browser-tests-${randomUUID().slice(0, 8)}@e2e.flakemetry.test`
  await page.goto(`${project}/settings/members`)
  await page.getByRole('textbox', { name: 'teammate@acme.com' }).fill(email)
  await page.getByRole('button', { name: 'Invite', exact: true }).click()
  return email
}

const expectPendingWithoutTheLink = async (page: Page, email: string): Promise<void> => {
  await expect(page.getByRole('row').filter({ hasText: email })).toContainText('member')
  await expect(page.getByText(INVITE_LINK)).toHaveCount(0)
  await expect(page.getByText('it is shown only once')).toHaveCount(0)
}

test('a new invite link is shown with a warning and the invitation is pending', async ({
  page,
  seeded,
}) => {
  const email = await invite(page, seeded.project)

  await expect(page.getByText('Send this link — it is shown only once.')).toBeVisible()
  await expect(page.getByText(INVITE_LINK)).toHaveCount(1)
  await expect(page.getByText(INVITE_LINK)).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: email })).toContainText('member')
})

test('a new invite link is gone after a reload', async ({ page, seeded }) => {
  const email = await invite(page, seeded.project)
  await expect(page.getByText(INVITE_LINK)).toBeVisible()

  await page.reload()

  await expectPendingWithoutTheLink(page, email)
})

test('a new invite link is gone after going away and back', async ({ page, seeded }) => {
  const email = await invite(page, seeded.project)
  await expect(page.getByText(INVITE_LINK)).toBeVisible()

  await page.getByRole('link', { name: 'Policy', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Policy' })).toBeVisible()
  await page.goBack()

  await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible()
  await expectPendingWithoutTheLink(page, email)
})

test('a new invite link is not shown in a second tab', async ({ page, seeded }) => {
  const email = await invite(page, seeded.project)
  await expect(page.getByText(INVITE_LINK)).toBeVisible()

  const second = await page.context().newPage()
  await second.goto(`${seeded.project}/settings/members`)

  await expectPendingWithoutTheLink(second, email)
})

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false })

  test('a new invite link is shown once in the answer to the form and not on the next visit', async ({
    page,
    seeded,
  }) => {
    const email = await invite(page, seeded.project)

    await expect(page.getByText('Send this link — it is shown only once.')).toBeVisible()
    await expect(page.getByText(INVITE_LINK)).toHaveCount(1)
    await expect(page.getByRole('row').filter({ hasText: email })).toContainText('member')

    await page.goto(`${seeded.project}/settings/members`)

    await expectPendingWithoutTheLink(page, email)
  })
})

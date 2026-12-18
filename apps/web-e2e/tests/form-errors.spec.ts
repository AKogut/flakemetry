import { randomUUID } from 'node:crypto'

import type { Locator, Page } from '@playwright/test'

import { expectNoBlockingViolations } from '../support/accessibility'
import { expect, test } from '../support/fixtures'

const unique = (): string => randomUUID().slice(0, 8)

const refusalOn = (page: Page): Locator => page.getByRole('main').getByRole('alert')

const fillChannel = async (page: Page, project: string, target: string): Promise<void> => {
  await page.goto(`${project}/settings/notifications`)
  await page.getByLabel('Kind').selectOption('discord')
  await page.getByLabel('Webhook URL or email address').fill(target)
  await page.getByLabel('Suite slowdown').check()
  await page.getByRole('button', { name: 'Add channel' }).click()
}

const expectChannelFormToKeep = async (page: Page, target: string): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible()
  await expect(page.getByLabel('Kind')).toHaveValue('discord')
  await expect(page.getByLabel('Webhook URL or email address')).toHaveValue(target)
  await expect(page.getByLabel('Suite slowdown')).toBeChecked()
  await expect(page.getByLabel('RCA ready')).not.toBeChecked()
}

test('a webhook address without https comes back to the form, and the corrected one is added', async ({
  page,
  seeded,
}) => {
  const ending = unique().slice(0, 4)
  const target = `http://hooks.example.com/services/${ending}`
  await fillChannel(page, seeded.project, target)

  await expect(refusalOn(page)).toContainText('https')
  await expectChannelFormToKeep(page, target)
  await expectNoBlockingViolations(page, 'refused channel')

  await page.getByLabel('Webhook URL or email address').fill(target.replace('http:', 'https:'))
  await page.getByRole('button', { name: 'Add channel' }).click()

  const row = page.getByRole('row').filter({ hasText: ending })
  await expect(row).toContainText('Suite slowdown')
  await expect(row).toContainText('discord')
  await expect(refusalOn(page)).toHaveCount(0)
  await expect(page.getByLabel('Webhook URL or email address')).toHaveValue('')

  await row.getByRole('button', { name: 'Remove' }).click()
  await expect(row).toHaveCount(0)
})

test('a Microsoft Teams channel is added, and only the ends of its address are shown', async ({
  page,
  seeded,
}) => {
  const ending = unique().slice(0, 4)
  const target = `https://default0.00.environment.api.powerplatform.com/powerautomate/workflows/0/triggers/manual/paths/invoke?api-version=1&sig=signature-${ending}`
  await page.goto(`${seeded.project}/settings/notifications`)
  await page.getByLabel('Kind').selectOption('Microsoft Teams')
  await page.getByLabel('Webhook URL or email address').fill(target)
  await page.getByRole('button', { name: 'Add channel' }).click()

  const row = page.getByRole('row').filter({ hasText: ending })
  await expect(row).toContainText('teams')
  await expect(row).toContainText('https://default0.00.…')
  expect(await page.content()).not.toContain('signature-')
  await expectNoBlockingViolations(page, 'teams channel')

  await row.getByRole('button', { name: 'Remove' }).click()
  await expect(row).toHaveCount(0)
})

test('a policy value out of range names its field and keeps the other changes', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/settings/policy`)
  const threshold = page.getByLabel('Flaky threshold')
  await threshold.fill('1.5')
  await page.getByLabel('Minimum samples').fill('42')
  await page.getByLabel('Auto-quarantine').selectOption('on')
  await threshold.evaluate((input: HTMLInputElement) => {
    if (input.form) input.form.noValidate = true
  })
  await page.getByRole('button', { name: 'Save policy' }).click()

  await expect(refusalOn(page)).toContainText('Flaky threshold')
  await expect(threshold).toHaveValue('1.5')
  await expect(page.getByLabel('Minimum samples')).toHaveValue('42')
  await expect(page.getByLabel('Auto-quarantine')).toHaveValue('on')
  await expect(page.getByRole('cell', { name: /→ 42$/ })).toHaveCount(0)
})

test('a repository that is not one comes back to the form', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/settings/policy`)
  await page.getByLabel('Repository').fill('just-a-name')
  await page.getByRole('button', { name: 'Save repository' }).click()

  await expect(refusalOn(page)).toContainText('owner/name')
  await expect(page.getByLabel('Repository')).toHaveValue('just-a-name')
})

test('a wrong confirmation deletes nothing and stays in the field', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/settings/data`)
  await page.getByPlaceholder('Type web to confirm').fill('wbe')
  await page.getByRole('button', { name: 'Delete this project' }).click()

  await expect(refusalOn(page)).toContainText('Type web to confirm')
  await expect(page.getByPlaceholder('Type web to confirm')).toHaveValue('wbe')
  await expect(page.getByText('A deletion is already queued for this project.')).toHaveCount(0)
})

test('a team is refused for its handle and for a name that is taken', async ({ page, seeded }) => {
  const name = `Browser tests ${unique()}`
  const create = page.getByRole('button', { name: 'Create team' })
  await page.goto(`${seeded.project}/settings/teams`)
  await page.getByPlaceholder('Team name').fill(name)
  await page.getByPlaceholder('@org/team (optional)').fill('no team here')
  await create.click()

  await expect(refusalOn(page)).toContainText('@org/team')
  await expect(page.getByPlaceholder('Team name')).toHaveValue(name)
  await expect(page.getByPlaceholder('@org/team (optional)')).toHaveValue('no team here')

  await page.getByPlaceholder('@org/team (optional)').fill('')
  await create.click()
  const saved = page
    .locator('.card')
    .filter({ has: page.getByRole('button', { name: 'Delete team' }) })
    .filter({ has: page.locator(`input[value="${name}"]`) })
  await expect(saved).toHaveCount(1)
  await expect(refusalOn(page)).toHaveCount(0)

  await page.getByPlaceholder('Team name').fill(name)
  await create.click()
  await expect(refusalOn(page)).toContainText('already exists')

  await saved.getByRole('button', { name: 'Delete team' }).click()
  await expect(saved).toHaveCount(0)
})

test('an invitation that is refused leaves the link of the one before it on the page', async ({
  page,
  seeded,
}) => {
  const email = page.getByPlaceholder('teammate@acme.com')
  const invite = page.getByRole('button', { name: 'Invite', exact: true })
  await page.goto(`${seeded.project}/settings/members`)
  await email.fill(`browser-tests-${unique()}@e2e.flakemetry.test`)
  await invite.click()
  const link = page.getByText(/\/invite\/fmk_[0-9a-f]{48}$/)
  await expect(link).toBeVisible()

  await email.fill('teammate@localhost')
  await page.getByLabel('Role to invite as').selectOption('viewer')
  await invite.click()

  await expect(refusalOn(page)).toContainText('email address')
  await expect(email).toHaveValue('teammate@localhost')
  await expect(page.getByLabel('Role to invite as')).toHaveValue('viewer')
  await expect(link).toBeVisible()
})

test('a project without a name is refused on the page it was asked for', async ({ page }) => {
  await page.goto('/projects')
  await page.getByPlaceholder('New project name').first().fill('   ')
  await page.getByRole('button', { name: 'Add project' }).first().click()

  await expect(refusalOn(page)).toContainText('name')
  await expect(page).toHaveURL('/projects')
})

test('a role that was saved is the one the page shows', async ({ page, seeded, colleague }) => {
  const role = page.getByLabel(`Role of ${colleague}`)
  await page.goto(`${seeded.project}/settings/members`)
  await expect(role).toHaveValue('member')

  await role.selectOption('viewer')
  const saved = page.waitForResponse((response) => response.request().method() === 'POST')
  await page.getByRole('row').filter({ has: role }).getByRole('button', { name: 'Save' }).click()
  await (await saved).finished()

  await expect(role).toHaveValue('viewer')
  await page.reload()
  await expect(role).toHaveValue('viewer')
})

test('the only owner is offered neither another role nor a way out', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/settings/members`)
  const self = page.getByRole('row').filter({ hasText: '(you)' })

  await expect(self).toContainText('owner')
  await expect(self.getByRole('button')).toHaveCount(0)
  await expect(
    page.getByRole('row').filter({ hasText: 'Marko Member' }).getByRole('button', {
      name: 'Remove',
    }),
  ).toBeVisible()
})

test('an error nobody can fix in the form shows a page with a way back', async ({
  memberPage,
  seeded,
}) => {
  await memberPage.goto(`${seeded.project}/settings/policy`)
  await memberPage.getByLabel('Minimum samples').evaluate((input: HTMLInputElement) => {
    const fieldset = input.closest('fieldset')
    if (fieldset) fieldset.disabled = false
    input.form?.requestSubmit()
  })

  await expect(
    memberPage.getByRole('heading', { level: 1, name: 'Something went wrong' }),
  ).toBeVisible()
  await expect(memberPage.getByRole('main')).toContainText(/Reference \S+/)
  await expect(memberPage.getByRole('navigation')).toBeVisible()
  await expectNoBlockingViolations(memberPage, 'error')
  await memberPage.getByRole('link', { name: 'Go to your projects' }).click()
  await expect(memberPage).toHaveURL(`${seeded.project}/runs`)
})

test('an error outside a project shows the same page and can be tried again', async ({ page }) => {
  await page.goto('/projects')
  await page
    .locator('input[name="orgId"]')
    .first()
    .evaluate((input: HTMLInputElement, id) => {
      input.value = id
    }, randomUUID())
  await page.getByPlaceholder('New project name').first().fill('Not mine')
  await page.getByRole('button', { name: 'Add project' }).first().click()

  await expect(page.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeVisible()
  await expect(page.getByRole('main')).toContainText('flakemetry')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Go to your projects' })).toBeVisible()
  await expectNoBlockingViolations(page, 'error')
})

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false })

  test('a refused webhook address is in the answer with everything that was filled in', async ({
    page,
    seeded,
  }) => {
    const target = 'http://hooks.example.com/services/plain'
    await fillChannel(page, seeded.project, target)

    await expect(refusalOn(page)).toContainText('https')
    await expectChannelFormToKeep(page, target)
  })
})

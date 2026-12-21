import { randomInt } from 'node:crypto'

import type { Page } from '@playwright/test'

import { expect, test } from '../support/fixtures'
import { OWNER } from '../support/seeded'

const COOLDOWN = 'Quarantine cooldown (runs)'
const unusedCooldown = () => String(randomInt(100, 1_000_000))

const setting = (page: Page, label: string) =>
  page.locator('.policy-field').filter({ has: page.getByLabel(label, { exact: true }) })

test('an owner saves a policy change and finds it in the change history', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/settings/policy`)
  const runs = unusedCooldown()

  await page.getByLabel(COOLDOWN).fill(runs)
  await page.getByRole('button', { name: 'Save policy' }).click()

  await expect(page.getByText('Saved — 1 field updated.')).toBeVisible()
  const change = page.getByRole('row').filter({ hasText: `→ ${runs}` })
  await expect(change).toContainText(COOLDOWN)
  await expect(change).toContainText(OWNER.name)
})

test('a member reads the policy without a way to change it', async ({ memberPage, seeded }) => {
  await memberPage.goto(`${seeded.project}/settings/policy`)

  await expect(memberPage.getByText('You have read-only access.')).toBeVisible()
  await expect(memberPage.getByLabel(COOLDOWN)).toBeDisabled()
  await expect(memberPage.getByLabel('Repository')).toBeDisabled()
  await expect(memberPage.getByRole('button', { name: 'Save policy' })).toHaveCount(0)
  await expect(memberPage.getByRole('button', { name: 'Save repository' })).toHaveCount(0)
})

test('the server refuses a policy change a member forces through the form', async ({
  memberPage,
  seeded,
}) => {
  await memberPage.goto(`${seeded.project}/settings/policy`)
  await expect(memberPage.getByLabel(COOLDOWN)).toBeDisabled()
  const runs = unusedCooldown()

  const answer = memberPage.waitForResponse((response) => response.request().method() === 'POST')
  await memberPage.getByLabel(COOLDOWN).evaluate((input: HTMLInputElement, value) => {
    const fieldset = input.closest('fieldset')
    if (fieldset) fieldset.disabled = false
    input.value = value
    input.form?.requestSubmit()
  }, runs)
  expect((await answer).ok()).toBe(false)

  await memberPage.goto(`${seeded.project}/settings/policy`)
  await expect(memberPage.getByRole('heading', { name: 'Change history' })).toBeVisible()
  await expect(memberPage.getByRole('row').filter({ hasText: `→ ${runs}` })).toHaveCount(0)
})

test('every setting shows the value that applies and where it comes from', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/settings/policy`)

  const settings = page.locator('fieldset .policy-field')
  await expect(settings).toHaveCount(16)
  await expect(settings.filter({ has: page.locator('.policy-effective') })).toHaveCount(16)

  const cost = setting(page, 'CI cost per minute')
  await expect(cost.locator('.policy-effective')).toHaveText('effective 0.008default')
  await expect(cost).not.toContainText('is set on the server')
})

test('a setting that a server variable overrides says so', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/settings/policy`)

  const recovery = setting(page, 'Days stable before closing it')
  await expect(recovery.locator('.policy-effective')).toHaveText('effective 9env')
  await expect(recovery).toContainText(
    'FLAKEMETRY_TRACKER_RECOVERY_DAYS is set on the server and wins.',
  )
})

test('artifacts are shown to live as long as the executions they belong to', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/settings/policy`)

  const artifacts = setting(page, 'Artifact retention (days)')
  await expect(artifacts.locator('.policy-effective')).toHaveText('effective foreverdefault')
  await expect(artifacts).toContainText('Right now the execution retention decides.')

  await page.goto(`${seeded.project}/settings/data`)
  await expect(page.getByRole('row').filter({ hasText: /^Artifactskept/ })).toHaveText(
    'Artifactskept forever, as long as the executions',
  )
})

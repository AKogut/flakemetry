import { randomInt } from 'node:crypto'

import { expect, test } from '../support/fixtures'
import { OWNER } from '../support/seeded'

const COOLDOWN = 'Quarantine cooldown (runs)'
const unusedCooldown = () => String(randomInt(100, 1_000_000))

test('an owner saves a policy change and finds it in the change history', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/settings/policy`)
  const runs = unusedCooldown()

  await page.getByLabel(COOLDOWN).fill(runs)
  await page.getByRole('button', { name: 'Save policy' }).click()

  await expect(page.getByText('Saved — 1 field updated.')).toBeVisible()
  await expect(page.getByLabel(COOLDOWN)).toHaveValue(runs)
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

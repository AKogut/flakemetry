import { expect, test } from '../support/fixtures'
import { OWNER } from '../support/seeded'

test.describe('a visitor who is not signed in', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('is sent to sign in before seeing a project', async ({ page, seeded }) => {
    await page.goto(`${seeded.project}/flaky`)

    await expect(page).toHaveURL(/\/sign-in$/)
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()
  })
})

test('a signed-in owner lands on the runs of their only project', async ({ page, seeded }) => {
  await page.goto('/')

  await expect(page).toHaveURL(`${seeded.project}/runs`)
  await expect(page.getByRole('heading', { name: 'Runs', level: 1 })).toBeVisible()
  await expect(page.getByRole('complementary')).toContainText(OWNER.name)
})

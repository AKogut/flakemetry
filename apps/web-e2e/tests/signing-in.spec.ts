import { expectNoBlockingViolations } from '../support/accessibility'
import { expect, test } from '../support/fixtures'
import { OWNER } from '../support/seeded'

test.describe('a visitor who is not signed in', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('is sent to sign in before seeing a project', async ({ page, seeded }) => {
    await page.goto(`${seeded.project}/flaky`)

    await expect(page).toHaveURL(/\/sign-in$/)
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
  })

  for (const [code, explanation] of [
    ['OAuthAccountNotLinked', 'Another way of signing in is already linked to this email address.'],
    ['OAuthCallbackError', 'The sign-in was not finished.'],
    ['AccessDenied', 'This account is not allowed to sign in here.'],
    ['Configuration', 'The dashboard could not sign you in.'],
  ] as const) {
    test(`is told why the sign-in was refused with ${code}`, async ({ page }) => {
      await page.goto(`/sign-in?error=${code}`)

      await expect(page.getByRole('main').getByRole('alert')).toContainText(explanation)
      await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()
      await expectNoBlockingViolations(page, 'refused sign-in')
    })
  }

  for (const address of ['/sign-in', '/api/auth/error']) {
    test(`never reads text from the address on ${address}`, async ({ page }) => {
      await page.goto(`${address}?error=${encodeURIComponent('Call 555-0100 to unlock')}`)

      await expect(page).toHaveURL(/\/sign-in\?error=/)
      await expect(page.getByRole('main').getByRole('alert')).toContainText(
        'The sign-in did not work.',
      )
      await expect(page.getByText('555-0100')).toHaveCount(0)
    })
  }
})

test('a signed-in owner lands on the runs of their only project', async ({ page, seeded }) => {
  await page.goto('/')

  await expect(page).toHaveURL(`${seeded.project}/runs`)
  await expect(page.getByRole('heading', { name: 'Runs', level: 1 })).toBeVisible()
  await expect(page.getByRole('complementary')).toContainText(OWNER.name)
})

import { readFileSync } from 'node:fs'

import type { BrowserContext } from '@playwright/test'

import { expectNoBlockingViolations } from '../support/accessibility'
import { expect, test } from '../support/fixtures'
import { OWNER } from '../support/seeded'

const signInAsOwner = async (context: BrowserContext): Promise<void> => {
  const { cookies } = JSON.parse(readFileSync(OWNER.storageState, 'utf8')) as {
    cookies: Parameters<BrowserContext['addCookies']>[0]
  }
  await context.addCookies(cookies)
}

test.describe('a visitor who is not signed in', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('is sent to sign in before seeing a project', async ({ page, seeded }) => {
    await page.goto(`${seeded.project}/flaky`)

    await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent(`${seeded.project}/flaky`)}`)
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible()
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
  })

  test('comes back to the page and its filter after signing in', async ({
    page,
    context,
    seeded,
  }) => {
    const address = `${seeded.project}/runs?branch=main`
    await page.goto(address)
    await expect(page).toHaveURL(/\/sign-in\?next=/)

    await signInAsOwner(context)
    await page.reload()

    await expect(page).toHaveURL(address)
    await expect(page.getByRole('heading', { name: 'Runs', level: 1 })).toBeVisible()
  })

  test('comes back to the page of a public project after signing in there', async ({
    page,
    context,
    seeded,
  }) => {
    const address = `${seeded.runsProject}/suite-health?days=7`
    await page.goto(address)
    await page.getByRole('link', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent(address)}`)

    await signInAsOwner(context)
    await page.reload()

    await expect(page).toHaveURL(address)
  })

  test('cannot be sent to another site by a header of the request', async ({ page, seeded }) => {
    const answer = await page.request.get(`${seeded.project}/flaky`, {
      headers: { 'x-flakemetry-path': '//evil.example' },
      maxRedirects: 0,
    })

    expect(answer.status()).toBe(307)
    expect(answer.headers().location).toBe(
      `/sign-in?next=${encodeURIComponent(`${seeded.project}/flaky`)}`,
    )
  })

  test('lands at home when the address names another site', async ({ page, context }) => {
    await signInAsOwner(context)
    await page.goto(`/sign-in?next=${encodeURIComponent('//evil.example/projects')}`)

    await expect(page).toHaveURL(/\/projects\/[^/]+\/runs$/)
    expect(new URL(page.url()).hostname).not.toBe('evil.example')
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

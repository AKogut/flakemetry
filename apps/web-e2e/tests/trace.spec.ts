import { expect, test } from '../support/fixtures'
import { FAILING_REQUEST } from '../support/trace'

test('a trace opens from the execution that recorded it', async ({ page, seeded }) => {
  await page.goto(seeded.tests.regression.path)

  await page.getByRole('link', { name: 'Trace' }).click()

  await expect(page).toHaveURL(seeded.trace.path)
  await expect(page.getByRole('heading', { name: 'Trace', level: 1 })).toBeVisible()
  await expect(page.getByRole('link', { name: `← ${seeded.tests.regression.title}` })).toBeVisible()
})

test('the waterfall lists every span, each under its parent', async ({ page, seeded }) => {
  await page.goto(seeded.trace.path)

  await expect(page.getByRole('button', { name: /\d+ms$/ })).toHaveText([
    /^Before Hooks/,
    /^fixture: request/,
    /^create an order for the saved cart/,
    /^POST \/v1\/orders/,
    /^After Hooks/,
  ])
})

test('a span opens in the drawer with its timing, attributes and error', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.trace.path)
  const hint = page.getByText('Select a span to see its attributes, timing, and any exception.')
  await expect(hint).toBeVisible()

  await page.getByRole('button', { name: FAILING_REQUEST.name }).click()

  const drawer = page.getByRole('complementary').filter({ hasText: FAILING_REQUEST.name })
  await expect(drawer).toContainText('http')
  await expect(drawer).toContainText('580ms')
  await expect(drawer).toContainText('error')
  await expect(drawer.getByRole('row', { name: 'http.status_code' })).toContainText(
    String(FAILING_REQUEST.status),
  )
  await expect(drawer).toContainText(FAILING_REQUEST.message)

  await drawer.getByRole('button', { name: 'Close span details' }).click()
  await expect(hint).toBeVisible()
})

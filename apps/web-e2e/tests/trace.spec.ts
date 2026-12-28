import { expect, test } from '../support/fixtures'
import { BROWSER_TEST_MS, browserStartSpans, FAILING_REQUEST, spannedMs } from '../support/trace'

test('a trace opens from the execution that recorded it', async ({ page, seeded }) => {
  await page.goto(seeded.tests.regression.path)

  await page.getByRole('link', { name: 'Trace', exact: true }).click()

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

test('a trace that also times shared setup names the time of the test and of the trace', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.browserTrace.path)

  await expect(page.getByText(`Test took ${BROWSER_TEST_MS}ms`, { exact: true })).toBeVisible()
  await expect(
    page.getByText(`Trace covers ${spannedMs(browserStartSpans(new Date()))}ms`, { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText(/^The trace also covers setup shared with other tests, such as starting a/),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: /^Before Hooks/ })).toContainText('2426ms')
})

test('a trace that agrees with its test shows the one time', async ({ page, seeded }) => {
  await page.goto(seeded.trace.path)

  await expect(page.getByText(`${seeded.trace.testMs}ms`, { exact: true })).toBeVisible()
  await expect(page.getByText(/^Test took /)).toHaveCount(0)
  await expect(page.getByText(/^Trace covers /)).toHaveCount(0)
  await expect(page.getByText(/^The trace also covers/)).toHaveCount(0)
})

test('a trace folds, zooms and narrows to its errors, and the address keeps the open span', async ({
  page,
  seeded,
}) => {
  await page.goto(seeded.trace.path)
  const spans = page.getByRole('group', { name: 'Spans' }).getByRole('button', { name: /\d+ms$/ })
  await expect(spans).toHaveCount(5)

  await page.getByRole('button', { name: 'Only errors' }).click()
  await expect(spans).toHaveText([
    /^create an order for the saved cart/,
    /^POST \/v1\/orders error/,
  ])
  await page.getByRole('button', { name: 'Only errors' }).click()

  await page.getByRole('button', { name: 'Fold all' }).click()
  await expect(spans).toHaveText([
    /^Before Hooks \+1/,
    /^create an order for the saved cart error \+1, 1 with an error/,
    /^After Hooks/,
  ])

  await page.getByRole('button', { name: 'Go to the error' }).click()
  const drawer = page.getByRole('complementary').filter({ hasText: FAILING_REQUEST.message })
  await expect(drawer).toContainText(FAILING_REQUEST.name)
  await expect(page).toHaveURL(/\?span=e2e-post-orders$/)

  await drawer.getByRole('button', { name: 'Zoom to this span' }).click()
  await expect(spans).toHaveCount(2)
  await page.getByRole('button', { name: 'Show the whole trace' }).click()
  await expect(spans).toHaveCount(4)

  await page.reload()
  await expect(drawer).toBeVisible()
  await drawer.getByRole('button', { name: 'Close span details' }).click()
  await expect(page).toHaveURL(new RegExp(`${seeded.trace.path}$`))
})

test('the arrow keys move along the trace and fold it', async ({ page, seeded }) => {
  await page.goto(seeded.trace.path)
  const span = (name: string) => page.getByRole('button', { name: new RegExp(`^${name}.*\\d+ms$`) })

  await span('Before Hooks').focus()
  await page.keyboard.press('ArrowDown')
  await expect(span('fixture: request')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(span('Before Hooks')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(span('fixture: request')).toHaveCount(0)
  await page.keyboard.press('ArrowRight')
  await expect(span('fixture: request')).toBeVisible()

  await page.keyboard.press('End')
  await expect(span('After Hooks')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary').filter({ hasText: 'After Hooks' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(/^Select a span to see/)).toBeVisible()
})

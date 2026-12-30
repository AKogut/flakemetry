import { expect, test } from '../support/fixtures'

test('the search opens from the keyboard, finds a test and leads to it', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/runs`)
  const palette = page.getByRole('dialog', { name: 'Search this project' })
  const field = palette.getByRole('combobox')
  await expect(palette).toBeHidden()

  await expect(async () => {
    await page.keyboard.press('/')
    await expect(palette).toBeVisible({ timeout: 500 })
  }).toPass()
  await expect(field).toBeFocused()
  await expect(palette.getByRole('option', { name: 'Suite health' })).toBeVisible()

  await field.fill(seeded.tests.flaky.title.toUpperCase())
  const found = palette.getByRole('group', { name: 'Tests' }).getByRole('option')
  await expect(found).toHaveCount(1)
  await expect(found).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')

  await expect(page).toHaveURL(seeded.tests.flaky.path)
  await expect(palette).toBeHidden()
})

test('the search finds a run by its commit, and says when nothing is found', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/runs`)
  const run = page
    .getByRole('table')
    .getByRole('link', { name: /^[0-9a-f]{7}$/ })
    .first()
  const commit = (await run.textContent()) ?? ''
  await page.getByRole('button', { name: 'Search' }).click()
  const palette = page.getByRole('dialog', { name: 'Search this project' })
  const field = palette.getByRole('combobox')

  await field.fill('no test is called this')
  await expect(palette.getByRole('status')).toHaveText(
    'Nothing has “no test is called this” in its name.',
  )
  await expect(palette.getByRole('option')).toHaveCount(0)

  await field.fill(commit)
  await palette.getByRole('group', { name: 'Runs' }).getByRole('option').first().click()
  await expect(page.getByRole('heading', { level: 1, name: `Run ${commit}` })).toBeVisible()
})

test('the arrow keys choose a page and Escape puts the search away', async ({ page, seeded }) => {
  await page.goto(`${seeded.project}/flaky`)
  const open = page.getByRole('button', { name: 'Search' })
  await open.click()
  const palette = page.getByRole('dialog', { name: 'Search this project' })

  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
  await expect(open).toBeFocused()

  await open.click()
  await palette.getByRole('combobox').fill('health')
  await expect(palette.getByRole('option', { selected: true })).toHaveText('Suite health')
  await page.keyboard.press('ArrowDown')
  await expect(palette.getByRole('option', { selected: true })).toHaveText('Test health')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`${seeded.project}/health`)
})

test('Enter before the answer waits for it and opens the test', async ({ page, seeded }) => {
  await page.goto(seeded.project)
  await page.getByRole('button', { name: 'Search' }).click()
  await page.getByRole('combobox').fill(seeded.tests.flaky.title)
  await page.keyboard.press('Enter')

  await expect(page).toHaveURL(seeded.tests.flaky.path)
})

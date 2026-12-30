import { expect, test } from '../support/fixtures'

test('the overview leads to the latest run, the flakiest test and the runs', async ({
  page,
  seeded,
}) => {
  await page.goto(`${seeded.project}/runs`)
  const newest = await page
    .getByRole('table')
    .getByRole('link', { name: /^[0-9a-f]{7}$/ })
    .first()
    .getAttribute('href')

  await page.getByRole('navigation').getByRole('link', { name: 'Overview' }).click()
  await expect(page).toHaveURL(seeded.project)
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'Latest run' })
      .getByRole('link', { name: /^(passed|failed)$/ }),
  ).toHaveAttribute('href', newest ?? '')

  const flakiest = page.getByRole('region', { name: 'Flakiest tests' }).getByRole('listitem')
  await expect(flakiest.first()).toContainText(seeded.tests.quarantined.title)
  await expect(
    flakiest.first().getByRole('img', { name: /^Last \d+ tries, oldest first: .*failed/ }),
  ).toBeVisible()
  await flakiest.first().getByRole('link').click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    seeded.tests.quarantined.title,
  )
})

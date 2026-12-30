import { expect, type Page, test } from '@playwright/test'

const SHOP = `<title>Tea shop</title>
<h1>Tea shop</h1>
<ul><li>Sencha <b>12.00</b></li><li>Assam <b>9.50</b></li></ul>
<label>Code <input name="code"></label>
<button onclick="total.textContent = '19.35'">Apply</button>
<p>Total <output id="total">21.50</output></p>`

const openShop = async (page: Page): Promise<void> => {
  await test.step('open the shop', async () => {
    await page.setContent(SHOP)
    await expect(page.getByRole('heading', { name: 'Tea shop' })).toBeVisible()
  })
}

test.describe('basket', () => {
  test('adds the prices up', async ({ page }) => {
    await openShop(page)
    await expect(page.locator('#total')).toHaveText('21.50')
  })

  test('takes a discount code', async ({ page }) => {
    await openShop(page)
    await test.step('apply the code SPRING', async () => {
      await page.getByLabel('Code').fill('SPRING')
      await page.getByRole('button', { name: 'Apply' }).click()
    })
    await expect(page.locator('#total')).toHaveText('17.20')
  })

  test('keeps the basket after a reload', async ({ page }, { retry }) => {
    await openShop(page)
    if (retry === 0) await expect(page.getByText('Saved')).toBeVisible()
    if (retry === 1) throw new Error('connect ECONNREFUSED: password=hunter2-sentinel')
    await expect(page.getByText('Assam')).toBeVisible()
  })

  test.skip('sends a gift card', () => {})
})

test('<img src=x onerror="document.title=`owned`"></script><script>document.title="owned"</script>', async ({
  page,
}) => {
  await openShop(page)
  throw new Error('</script><script>document.title="owned"</script> <b>bold</b>')
})

const page = new URL('./page.html', import.meta.url).href
let attempts = 0

describe('wdio smoke', () => {
  it('records a passing test', async () => {
    await browser.url(page)
    await $('#go').click()
    await expect($('#out')).toHaveText('clicked')
  })

  it('records a failing test', async () => {
    await browser.url(page)
    await expect($('#title')).toHaveText('sentinel-wdio-failure', { wait: 1_000 })
  })

  describe('retried', function () {
    this.retries(1)

    it('records a test that passes on its second attempt', async () => {
      attempts += 1
      await browser.url(page)
      if (attempts === 1) throw new Error('fails once on purpose')
    })
  })
})

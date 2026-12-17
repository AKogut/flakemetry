describe('cart', function () {
  this.retries(1)
  let tries = 0

  it('passes on its second try', () => {
    tries += 1
    if (tries < 2) throw new Error('sentinel-first')
  })
})

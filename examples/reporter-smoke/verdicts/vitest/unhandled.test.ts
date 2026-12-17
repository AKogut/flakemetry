import { setTimeout as sleep } from 'node:timers/promises'

import { test } from 'vitest'

test('leaves a timer behind', async () => {
  setTimeout(() => {
    throw new Error('sentinel-late')
  }, 0)
  await sleep(50)
})

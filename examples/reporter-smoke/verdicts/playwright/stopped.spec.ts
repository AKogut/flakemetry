import { setTimeout as sleep } from 'node:timers/promises'

import { test } from '@playwright/test'

test.describe.configure({ mode: 'parallel', retries: 0 })

test('fails first', async () => {
  await sleep(1_000)
  throw new Error('sentinel-fail')
})

test('is cut short', () => sleep(20_000))

import { expect, type Page, test as base } from '@playwright/test'

import { MEMBER, readSeeded, type Seeded } from './seeded'

export const test = base.extend<{ memberPage: Page }, { seeded: Seeded }>({
  seeded: [
    async ({}, use) => {
      await use(readSeeded())
    },
    { scope: 'worker' },
  ],
  memberPage: async ({ browser }, use) => {
    const context = await browser.newContext({ storageState: MEMBER.storageState })
    await use(await context.newPage())
    await context.close()
  },
})

export { expect }

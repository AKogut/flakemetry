import {
  type BrowserContext,
  expect,
  type Page,
  type Request,
  test as base,
} from '@playwright/test'

import { MEMBER, readSeeded, type Seeded } from './seeded'

const CANCELLED = /abort|cancel/i

interface Watch {
  dashboard: string
  scriptsOff: boolean
}

const expectedToFail = (request: Request, reason: string, { scriptsOff }: Watch): boolean =>
  CANCELLED.test(reason) || (scriptsOff && request.resourceType() === 'script')

const recordFailedRequests = (context: BrowserContext, watch: Watch): string[] => {
  const failed: string[] = []
  const { hostname, port } = new URL(watch.dashboard)
  context.on('requestfailed', (request) => {
    const url = new URL(request.url())
    const reason = request.failure()?.errorText ?? 'no reason given'
    if (url.hostname === hostname && url.port === port && !expectedToFail(request, reason, watch)) {
      failed.push(`${request.method()} ${request.url()}: ${reason}`)
    }
  })
  return failed
}

const expectNoFailedRequests = (failed: string[]): void => {
  expect(failed, 'requests to the dashboard that never got an answer').toEqual([])
}

export const test = base.extend<{ memberPage: Page }, { seeded: Seeded }>({
  seeded: [
    async ({}, use) => {
      await use(readSeeded())
    },
    { scope: 'worker' },
  ],
  context: async ({ context, baseURL, javaScriptEnabled }, use) => {
    const failed = recordFailedRequests(context, {
      dashboard: baseURL ?? '',
      scriptsOff: javaScriptEnabled === false,
    })
    await use(context)
    expectNoFailedRequests(failed)
  },
  memberPage: async ({ browser, baseURL }, use) => {
    const context = await browser.newContext({ storageState: MEMBER.storageState })
    const failed = recordFailedRequests(context, { dashboard: baseURL ?? '', scriptsOff: false })
    await use(await context.newPage())
    await context.close()
    expectNoFailedRequests(failed)
  },
})

export { expect }

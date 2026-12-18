import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  type Request,
  test as base,
} from '@playwright/test'

import { type Account, MEMBER, readSeeded, type Seeded, VIEWER } from './seeded'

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

const withPageOf = async (
  account: Account,
  { browser, baseURL }: { browser: Browser; baseURL: string | undefined },
  use: (page: Page) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({ storageState: account.storageState })
  const failed = recordFailedRequests(context, { dashboard: baseURL ?? '', scriptsOff: false })
  await use(await context.newPage())
  await context.close()
  expectNoFailedRequests(failed)
}

interface Pages {
  memberPage: Page
  viewerPage: Page
  colleague: string
}

export const test = base.extend<Pages, { seeded: Seeded }>({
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
  memberPage: ({ browser, baseURL }, use) => withPageOf(MEMBER, { browser, baseURL }, use),
  colleague: async ({ seeded }, use) => {
    const name = `Colleague ${randomUUID().slice(0, 8)}`
    const prisma = createPrismaClient()
    try {
      const { orgId } = await prisma.project.findUniqueOrThrow({
        where: { id: seeded.project.split('/').at(-1) },
        select: { orgId: true },
      })
      const user = await prisma.user.create({
        data: { name, memberships: { create: { orgId, role: 'member' } } },
      })
      await use(name)
      await prisma.user.delete({ where: { id: user.id } })
    } finally {
      await prisma.$disconnect()
    }
  },
  viewerPage: ({ browser, baseURL }, use) => withPageOf(VIEWER, { browser, baseURL }, use),
})

export { expect }

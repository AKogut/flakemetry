import { randomUUID } from 'node:crypto'

import { createPrismaClient, type Prisma } from '@flakemetry/db'
import type { Locator, Page } from '@playwright/test'

import { expectNoBlockingViolations } from '../support/accessibility'
import { expect, test as base } from '../support/fixtures'

const REASON = 'the server answered 404'
const SIZES = [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]

type State = Partial<Prisma.NotificationChannelUncheckedCreateInput>

interface Channels {
  address: string
  add: (state?: State) => Promise<{ id: string; rowOn: (page: Page) => Locator }>
  read: (id: string) => Promise<{ testState: string | null; testRequestedAt: Date | null }>
  take: (id: string) => Promise<void>
  answer: (id: string, failure: string | null) => Promise<void>
}

const test = base.extend<{ channels: Channels }>({
  channels: async ({ seeded }, use) => {
    const prisma = createPrismaClient()
    const projectId = seeded.project.split('/').at(-1) ?? ''
    const { orgId } = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { orgId: true },
    })
    const added: string[] = []
    try {
      await use({
        address: `${seeded.project}/settings/notifications`,
        async add(state = {}) {
          const host = `${randomUUID().slice(0, 8)}.test`
          const { id } = await prisma.notificationChannel.create({
            data: { orgId, projectId, kind: 'slack', target: `https://${host}/a`, ...state },
            select: { id: true },
          })
          added.push(id)
          return { id, rowOn: (page) => page.getByRole('row').filter({ hasText: host }) }
        },
        read: (id) =>
          prisma.notificationChannel.findUniqueOrThrow({
            where: { id },
            select: { testState: true, testRequestedAt: true },
          }),
        async take(id) {
          await expect
            .poll(() =>
              prisma.notificationChannel
                .updateMany({ where: { id, testState: 'pending' }, data: { testState: 'sending' } })
                .then(({ count }) => count),
            )
            .toBe(1)
        },
        async answer(id, failure) {
          const at = new Date()
          await prisma.notificationChannel.update({
            where: { id },
            data: {
              testState: null,
              lastAttemptAt: at,
              lastFailure: failure,
              ...(failure === null ? { lastDeliveredAt: at } : {}),
            },
          })
        },
      })
    } finally {
      await prisma.notificationChannel.deleteMany({ where: { id: { in: added } } })
      await prisma.$disconnect()
    }
  },
})

const sendTestIn = (row: Locator): Promise<void> =>
  row.getByRole('button', { name: 'Send test' }).click()

for (const [source, from] of [
  ['dashboard', 'the page'],
  ['config', 'flakemetry.yml'],
] as const) {
  test(`an owner tests a channel of ${from} and the page shows by itself how it went`, async ({
    page,
    channels,
  }) => {
    const { id, rowOn } = await channels.add({ source })
    const row = rowOn(page)
    await page.goto(channels.address)
    await expect(row).toContainText('Nothing sent yet')

    await sendTestIn(row)
    await expect(row).toContainText('Sending a test…')
    await channels.take(id)
    await channels.answer(id, REASON)
    await expect(row).toContainText('Failed')
    await expect(row).toContainText(REASON)
    await expect(row).toContainText('Never delivered')

    await sendTestIn(row)
    await expect(row.getByRole('alert')).toHaveText('Wait 10 seconds between two tests.')
    expect((await channels.read(id)).testState).toBeNull()

    await channels.answer(id, null)
    await page.reload()
    await expect(row).toContainText('Delivered')
    await expect(row).not.toContainText(REASON)
  })
}

test('the page keeps its place and its document while it waits for a test', async ({
  page,
  channels,
}) => {
  for (let above = 0; above < 4; above += 1) await channels.add()
  const { id, rowOn } = await channels.add()
  const row = rowOn(page)
  const send = row.getByRole('button', { name: 'Send test' })
  await page.setViewportSize({ width: 390, height: 500 })
  await page.goto(channels.address)
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))

  await send.click()
  await expect(row).toContainText('Sending a test…')
  await channels.take(id)
  await channels.answer(id, null)
  await expect(row).toContainText('Delivered')

  expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true)
  await expect(send).toBeInViewport()
  await expect(send).toBeFocused()
})

test('everybody sees that a channel fails, and only an owner sees why', async ({
  page,
  memberPage,
  viewerPage,
  channels,
}) => {
  const { rowOn } = await channels.add({
    lastAttemptAt: new Date('2026-12-20T10:31:05Z'),
    lastDeliveredAt: new Date('2026-12-03T09:00:01Z'),
    lastFailure: REASON,
  })

  await page.goto(channels.address)
  await expect(rowOn(page)).toContainText('Failed Dec 20, 10:31:05')
  await expect(rowOn(page)).toContainText(REASON)
  await expect(rowOn(page)).toContainText('Last delivered Dec 3, 09:00:01')

  for (const readOnly of [memberPage, viewerPage]) {
    await readOnly.goto(channels.address)
    await expect(rowOn(readOnly)).toContainText('Failed Dec 20, 10:31:05')
    await expect(rowOn(readOnly)).toContainText('Last delivered Dec 3, 09:00:01')
    await expect(readOnly.getByText('they see here why a channel fails')).toBeVisible()
    await expect(readOnly.getByRole('button', { name: 'Send test' })).toHaveCount(0)
    expect(await readOnly.content()).not.toContain(REASON)
  }
})

test('a test that nobody took or answered does not stay "sending"', async ({ page, channels }) => {
  const testRequestedAt = new Date(Date.now() - 60_000)
  const waiting = await channels.add({ testState: 'pending', testRequestedAt })
  const taken = await channels.add({ testState: 'sending', testRequestedAt })

  await page.goto(channels.address)
  await expect(waiting.rowOn(page)).toContainText('No worker took the test')
  await expect(taken.rowOn(page)).toContainText('did not say how it went')
  for (const { rowOn } of [waiting, taken]) {
    await expect(rowOn(page)).not.toContainText('Sending')
  }
})

test('the page names every kind of channel, and its small buttons do not look like the main one', async ({
  page,
  channels,
}) => {
  const { rowOn } = await channels.add()
  await page.goto(channels.address)
  await expect(page.locator('.page-subtitle')).toContainText(
    'Slack, Discord, Microsoft Teams, email, or a signed webhook',
  )

  const colorOf = (button: Locator) =>
    button.evaluate((element) => getComputedStyle(element).backgroundColor)
  const main = await colorOf(page.getByRole('button', { name: 'Add channel' }))
  for (const name of ['Send test', 'Remove']) {
    expect(await colorOf(rowOn(page).getByRole('button', { name })), name).not.toBe(main)
  }
})

test('the channels and the form for a new one fit a screen of either size', async ({
  page,
  channels,
}) => {
  const lastAttemptAt = new Date()
  const rows = [
    await channels.add({ kind: 'webhook', secret: `whsec_${'0123456789abcdef'.repeat(4)}` }),
    await channels.add({ kind: 'discord', source: 'config', lastAttemptAt }),
    await channels.add({
      lastAttemptAt,
      lastFailure: 'the host does not resolve, or resolves to a private or reserved address',
    }),
    await channels.add({ testState: 'pending', testRequestedAt: new Date(0) }),
  ]

  for (const size of SIZES) {
    await page.setViewportSize(size)
    await page.goto(channels.address)
    for (const { rowOn } of rows) {
      const send = rowOn(page).getByRole('button', { name: 'Send test' })
      const box = await send.boundingBox()
      expect((box?.x ?? size.width) + (box?.width ?? 0)).toBeLessThanOrEqual(size.width)
    }
    const hidden = await page
      .getByRole('main')
      .evaluate((main) =>
        [...main.querySelectorAll('.card')].map((card) => card.scrollWidth - card.clientWidth),
      )
    expect(Math.max(...hidden), `${size.width} pixels wide`).toBeLessThanOrEqual(0)

    const group = page.getByRole('group', { name: /^Events/ })
    const label = await group.getByText(/^Events/).boundingBox()
    const first = await group.getByRole('checkbox').first().boundingBox()
    expect(label?.height, `${size.width} pixels wide`).toBeLessThan(30)
    expect(first?.y).toBeGreaterThanOrEqual((label?.y ?? 0) + (label?.height ?? 0))
    await expectNoBlockingViolations(page, `notifications at ${size.width}`)
  }
})

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false })

  test('a test is sent, and a reload shows how it went and sends no other', async ({
    page,
    channels,
  }) => {
    const { id, rowOn } = await channels.add()
    await page.goto(channels.address)
    await sendTestIn(rowOn(page))
    await expect(rowOn(page)).toContainText('Sending a test…')

    const { testRequestedAt } = await channels.read(id)
    await channels.take(id)
    await channels.answer(id, null)
    await page.reload()

    await expect(rowOn(page)).toContainText('Delivered')
    await expect(rowOn(page).getByRole('alert')).toHaveCount(0)
    expect(await channels.read(id)).toEqual({ testState: null, testRequestedAt })
  })
})

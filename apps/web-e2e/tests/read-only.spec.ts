import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'

import { expect, test } from '../support/fixtures'

const SETTINGS = [
  { page: 'policy', heading: 'Policy', says: 'You have read-only access.' },
  { page: 'tokens', heading: 'Ingest tokens', says: 'You have read-only access.' },
  { page: 'notifications', heading: 'Notifications', says: 'You have read-only access.' },
  { page: 'badges', heading: 'Badges', says: 'Badges' },
  { page: 'members', heading: 'Members', says: 'Owners and admins manage' },
  { page: 'teams', heading: 'Teams', says: 'A team groups people in the' },
  { page: 'data', heading: 'Data', says: 'Only the workspace owner can delete a project.' },
] as const

for (const role of ['member', 'viewer'] as const) {
  for (const { page: name, heading, says } of SETTINGS) {
    test(`the ${name} settings give a ${role} nothing to submit`, async ({
      memberPage,
      viewerPage,
      seeded,
    }) => {
      const page = role === 'member' ? memberPage : viewerPage
      await page.goto(`${seeded.project}/settings/${name}`)
      const main = page.getByRole('main')

      await expect(main.getByRole('heading', { level: 1, name: heading })).toBeVisible()
      await expect(main).toContainText(says)
      await expect(main.getByRole('button')).toHaveCount(0)
    })
  }
}

test('a viewer reads the root-cause analysis without being asked for feedback', async ({
  memberPage,
  viewerPage,
  seeded,
}) => {
  await memberPage.goto(seeded.tests.regression.path)
  await expect(memberPage.getByRole('button', { name: 'Not helpful' })).toBeVisible()

  await viewerPage.goto(seeded.tests.regression.path)
  await expect(viewerPage.getByText('Root cause analysis')).toBeVisible()
  await expect(viewerPage.getByRole('button', { name: 'Not helpful' })).toHaveCount(0)
})

test('only an owner or admin sees why a deletion failed', async ({
  page,
  memberPage,
  viewerPage,
  seeded,
}) => {
  const error = `Invalid invocation ${randomUUID()}`
  const prisma = createPrismaClient()
  const projectId = seeded.project.split('/').at(-1) ?? ''
  const { orgId } = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { orgId: true },
  })
  const { id } = await prisma.dataRequest.create({
    data: {
      orgId,
      projectId,
      kind: 'erasure',
      status: 'failed',
      subject: 'web',
      actor: 'Olena Owner',
      artifactPrefix: '',
      error,
    },
  })

  try {
    const address = `${seeded.project}/settings/data`
    await page.goto(address)
    await expect(page.getByRole('cell', { name: error })).toBeVisible()

    for (const readOnly of [memberPage, viewerPage]) {
      await readOnly.goto(address)
      await expect(readOnly.getByRole('row').filter({ hasText: 'Olena Owner' })).toContainText(
        'failed',
      )
      expect(await readOnly.content()).not.toContain(error)
    }
  } finally {
    await prisma.dataRequest.delete({ where: { id } })
    await prisma.$disconnect()
  }
})

test('only an owner or admin sees the details of a channel', async ({
  page,
  memberPage,
  viewerPage,
  seeded,
}) => {
  const unique = randomUUID().slice(0, 8)
  const secret = `whsec_${unique}`
  const prisma = createPrismaClient()
  const projectId = seeded.project.split('/').at(-1) ?? ''
  const { orgId } = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { orgId: true },
  })
  const channels = [
    { kind: 'webhook', target: `https://a.io/${unique}`, secret },
    { kind: 'email', target: `${unique}@b.io`, secret: null },
  ]
  await prisma.notificationChannel.createMany({
    data: channels.map((channel) => ({ ...channel, orgId, projectId })),
  })

  try {
    const address = `${seeded.project}/settings/notifications`
    await page.goto(address)
    await expect(page.getByRole('row').filter({ hasText: secret })).toContainText(
      `https://a.io/${unique}`,
    )
    await expect(page.getByRole('cell', { name: `${unique}@b.io` })).toBeVisible()

    for (const readOnly of [memberPage, viewerPage]) {
      await readOnly.goto(address)
      await expect(readOnly.getByRole('cell', { name: 'a.io/…' })).toBeVisible()
      await expect(readOnly.getByRole('cell', { name: '…@b.io' })).toBeVisible()
      expect(await readOnly.content()).not.toContain(unique)
    }
  } finally {
    await prisma.notificationChannel.deleteMany({
      where: { projectId, target: { contains: unique } },
    })
    await prisma.$disconnect()
  }
})

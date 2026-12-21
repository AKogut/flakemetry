import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'

import { expect, test } from '../support/fixtures'

test('the audit log names a person who left and what they revoked, and has older pages', async ({
  page,
  seeded,
}) => {
  const prisma = createPrismaClient()
  const projectId = seeded.project.split('/').at(-1) ?? ''
  const { orgId } = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { orgId: true },
  })
  const id = randomUUID()
  const action = `browser-test.${id.slice(0, 8)}`
  const left = await prisma.user.create({
    data: { name: `Dana ${id.slice(0, 8)}`, email: `${id}@e2e.flakemetry.test` },
  })
  const token = await prisma.ingestToken.create({
    data: { orgId, projectId, name: `nightly-${id.slice(0, 8)}`, tokenHash: id },
  })
  const soon = Date.now() + 60 * 60 * 1000
  await prisma.auditEvent.createMany({
    data: Array.from({ length: 101 }, (_, index) => ({
      orgId,
      projectId,
      action,
      createdAt: new Date(soon - index * 1000),
      ...(index === 0 ? { actorId: left.id, target: token.id } : {}),
      ...(index === 100 ? { target: 'the oldest' } : {}),
    })),
  })

  try {
    await page.goto(`${seeded.project}/settings/audit`)
    const revoked = page.getByRole('row').filter({ hasText: token.name })
    await expect(revoked).toContainText(left.name ?? '')
    await expect(revoked).not.toContainText(token.id)
    await expect(page.getByText('the oldest')).toHaveCount(0)

    await page.getByRole('link', { name: 'Older entries' }).click()

    await expect(page.getByText('the oldest')).toBeVisible()
    await expect(page.getByRole('row').filter({ hasText: token.name })).toHaveCount(0)
  } finally {
    await prisma.auditEvent.deleteMany({ where: { action } })
    await prisma.ingestToken.delete({ where: { id: token.id } })
    await prisma.user.delete({ where: { id: left.id } })
    await prisma.$disconnect()
  }
})

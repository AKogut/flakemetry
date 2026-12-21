import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { paramLabels } from '../param-labels'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const addProject = async (): Promise<{ orgId: string; projectId: string }> => {
  const slug = `labels-${randomUUID()}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  return { orgId: org.id, projectId: project.id }
}

const addTest = async (
  tenant: { orgId: string; projectId: string },
  params: Record<string, string> | null,
): Promise<string> => {
  const test = await prisma.testIdentity.create({
    data: {
      ...tenant,
      fingerprint: randomUUID(),
      filePath: 'a.spec.ts',
      suite: 'a',
      title: 'logs in',
      ...(params ? { params, paramsHash: randomUUID() } : {}),
    },
  })
  return test.id
}

describe.skipIf(!hasDb)('paramLabels', () => {
  beforeEach(async () => {
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('names a variant and any other parameters, and leaves out a test without them', async () => {
    const tenant = await addProject()
    const firefox = await addTest(tenant, { variant: 'firefox' })
    const admin = await addTest(tenant, { role: 'admin' })
    const plain = await addTest(tenant, null)

    expect(await paramLabels(tenant.projectId, [firefox, admin, plain, firefox])).toEqual(
      new Map([
        [firefox, 'firefox'],
        [admin, 'role="admin"'],
      ]),
    )
  })

  it('does not read a test of another project', async () => {
    const tenant = await addProject()
    const elsewhere = await addTest(await addProject(), { variant: 'firefox' })

    expect(await paramLabels(tenant.projectId, [elsewhere])).toEqual(new Map())
  })
})

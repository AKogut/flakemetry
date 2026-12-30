import { createPrismaClient } from '@flakemetry/db'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import TestDetailPage from '@/app/projects/[projectId]/tests/[testId]/page'

const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('@/lib/auth', () => ({
  auth: async () => (signedIn.id ? { user: { id: signedIn.id } } : null),
}))

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

describe.skipIf(!hasDb)('a test page of a public project', () => {
  let projectId = ''
  let testId = ''
  let memberId = ''

  beforeEach(async () => {
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
    const { id: orgId } = await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })
    await prisma.team.create({
      data: { orgId, name: 'Night shift', slug: 'night-shift', handle: '@acme/qa' },
    })
    projectId = (
      await prisma.project.create({
        data: { orgId, name: 'Shop', slug: 'shop', public: true, codeowners: '* @acme/qa' },
      })
    ).id
    testId = (
      await prisma.testIdentity.create({
        data: {
          orgId,
          projectId,
          fingerprint: 'fp',
          filePath: 'e2e/pay.spec.ts',
          suite: 'checkout',
          title: 'pays by card',
        },
      })
    ).id
    memberId = (
      await prisma.user.create({
        data: { name: 'member', memberships: { create: { orgId, role: 'member' } } },
      })
    ).id
  })

  afterAll(() => prisma.$disconnect())

  const pageFor = async (userId: string): Promise<string> => {
    signedIn.id = userId
    return renderToStaticMarkup(
      await TestDetailPage({
        params: Promise.resolve({ projectId, testId }),
        searchParams: Promise.resolve({}),
      }),
    )
  }

  const failWith = async (signature: {
    refusedRequests?: number
    refusedBy?: string
    oversizedRequest?: number
  }): Promise<void> => {
    const { orgId } = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })
    const tenant = { orgId, projectId }
    const run = await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: 'run',
        commitSha: 'abc1234',
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'push',
        status: 'failed',
        startedAt: new Date(),
      },
    })
    const { id: errorSignatureId } = await prisma.errorSignature.create({
      data: {
        ...tenant,
        normalizedHash: 'hash',
        sampleMessage: 'the two exports differ',
        stackTemplate: '',
        ...signature,
      },
    })
    await prisma.testExecution.create({
      data: {
        ...tenant,
        runId: run.id,
        testIdentityId: testId,
        errorSignatureId,
        status: 'fail',
        durationMs: 10,
        errorMessage: 'the two exports differ',
        startedAt: new Date(),
      },
    })
  }

  it('says why a failure has no analysis when its request was too large', async () => {
    await failWith({ oversizedRequest: 14_000 })

    const page = await pageFor('')

    expect(page).toContain('No root cause analysis')
    expect(page).toContain('needs about 14,000 tokens')
  })

  it('says why a failure has no analysis when the model provider refused it', async () => {
    await failWith({ refusedRequests: 3, refusedBy: 'small-model' })

    const page = await pageFor('')

    expect(page).toContain('The model provider refused the request for this failure')
    expect(page).toContain('not sent again until another model is set')
  })

  it('has no such note when no request was refused', async () => {
    await failWith({})

    expect(await pageFor('')).not.toContain('No root cause analysis')
  })

  it('names the owning team to a member', async () => {
    const page = await pageFor(memberId)

    expect(page).toContain('@acme/qa')
    expect(page).toContain('Night shift')
  })

  it('shows a visitor the handle of the owners and not the team', async () => {
    const page = await pageFor('')

    expect(page).toContain('pays by card')
    expect(page).toContain('@acme/qa')
    expect(page).not.toContain('Night shift')
  })
})

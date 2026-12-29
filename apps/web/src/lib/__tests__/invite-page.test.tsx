import { createPrismaClient, hashToken } from '@flakemetry/db'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import InvitePage from '@/app/invite/[token]/page'

const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: signedIn }) }))

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const TOKEN = 'fmk_for-the-page'
const JOIN = 'Join the workspace'
const STILL_WORKS = 'still works for somebody else'

describe.skipIf(!hasDb)('the page of an invitation', () => {
  let ownerId = ''

  beforeEach(async () => {
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
    ownerId = (await prisma.user.create({ data: { name: 'Owner' } })).id
    await prisma.org.create({
      data: {
        name: 'Acme',
        slug: 'acme',
        memberships: { create: { role: 'owner', userId: ownerId } },
        invitations: {
          create: {
            email: 'teammate@acme.com',
            role: 'member',
            tokenHash: hashToken(TOKEN),
            invitedBy: ownerId,
            expiresAt: new Date(Date.now() + 60_000),
          },
        },
      },
    })
  })

  afterAll(() => prisma.$disconnect())

  const pageFor = async (userId: string, address: { error?: string } = {}): Promise<string> => {
    signedIn.id = userId
    return renderToStaticMarkup(
      await InvitePage({
        params: Promise.resolve({ token: TOKEN }),
        searchParams: Promise.resolve(address),
      }),
    )
  }

  it('does not offer to join where somebody already is', async () => {
    const page = await pageFor(ownerId)

    expect(page).toContain('You are already in <strong>Acme</strong> as <strong>owner</strong>')
    expect(page).toContain(STILL_WORKS)
    expect(page).not.toContain(JOIN)
  })

  it('tells who joined with it that they are in, not that it was used', async () => {
    await prisma.invitation.updateMany({ data: { acceptedAt: new Date(), acceptedBy: ownerId } })

    const page = await pageFor(ownerId, { error: 'accepted' })

    expect(page).toContain('You are already in')
    expect(page).not.toContain(STILL_WORKS)
    expect(page).not.toContain('already been used')
  })

  it('offers it to everybody else, once', async () => {
    const { id } = await prisma.user.create({ data: { name: 'Teammate' } })
    expect(await pageFor(id)).toContain(JOIN)

    await prisma.invitation.updateMany({ data: { acceptedAt: new Date(), acceptedBy: ownerId } })
    expect(await pageFor(id)).toContain('This invitation has already been used.')
  })
})

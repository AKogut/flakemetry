import { idSchema } from '@flakemetry/contracts'
import type { Prisma, PrismaClient } from '@flakemetry/db'

export interface AuditInput {
  orgId: string
  projectId?: string | null
  actorId?: string | null
  action: string
  target?: string | null
  details?: Record<string, unknown> | null
}

export interface AuditEntry {
  id: string
  projectId: string | null
  actorId: string | null
  actorName: string | null
  action: string
  target: string | null
  targetName: string | null
  details: unknown
  createdAt: Date
}

export const recordAudit = async (prisma: PrismaClient, input: AuditInput): Promise<void> => {
  await prisma.auditEvent.create({
    data: {
      orgId: input.orgId,
      projectId: input.projectId ?? null,
      actorId: input.actorId ?? null,
      action: input.action,
      target: input.target ?? null,
      details: (input.details ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  })
}

export interface AuditPage {
  items: AuditEntry[]
  nextCursor: string | null
}

const isId = (value: string | null): value is string => idSchema.safeParse(value).success

const namesIn = async (
  prisma: PrismaClient,
  orgId: string,
  events: readonly { actorId: string | null; target: string | null }[],
): Promise<Map<string, string>> => {
  const ids = [...new Set(events.flatMap(({ actorId, target }) => [actorId, target]))].filter(isId)
  if (ids.length === 0) return new Map()
  const where = { orgId, id: { in: ids } }
  const [people, tokens, invitations, teams, tests] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, email: true },
    }),
    prisma.ingestToken.findMany({ where, select: { id: true, name: true } }),
    prisma.invitation.findMany({ where, select: { id: true, email: true } }),
    prisma.team.findMany({ where, select: { id: true, name: true } }),
    prisma.testIdentity.findMany({ where, select: { id: true, title: true } }),
  ])
  return new Map([
    ...people.flatMap(({ id, name, email }) => {
      const shown = name ?? email
      return shown ? [[id, shown] as const] : []
    }),
    ...tokens.map(({ id, name }) => [id, name] as const),
    ...invitations.map(({ id, email }) => [id, email] as const),
    ...teams.map(({ id, name }) => [id, name] as const),
    ...tests.map(({ id, title }) => [id, title] as const),
  ])
}

export const listAuditEvents = async (
  prisma: PrismaClient,
  orgId: string,
  options: { limit?: number; cursor?: string } = {},
): Promise<AuditPage> => {
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500)
  const events = await prisma.auditEvent.findMany({
    where: { orgId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
  })
  const page = events.slice(0, limit)
  const names = await namesIn(prisma, orgId, page)
  const nameOf = (id: string | null): string | null => (id ? (names.get(id) ?? null) : null)
  return {
    items: page.map((event) => ({
      id: event.id,
      projectId: event.projectId,
      actorId: event.actorId,
      actorName: nameOf(event.actorId),
      action: event.action,
      target: event.target,
      targetName: nameOf(event.target),
      details: event.details,
      createdAt: event.createdAt,
    })),
    nextCursor: events.length > limit ? (page.at(-1)?.id ?? null) : null,
  }
}

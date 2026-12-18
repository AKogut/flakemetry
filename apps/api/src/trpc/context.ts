import type { PrismaClient } from '@flakemetry/db'
import type { CreateFastifyContextOptions } from '@trpc/server/adapters/fastify'

import { type AuthenticatedProject, authenticateProject } from '../auth'
import type { RouteDeps } from '../routes/deps'

export interface TrpcContext {
  prisma: PrismaClient
  project: AuthenticatedProject | null
  rateLimited: (projectId: string) => boolean
}

export const createContextFactory =
  (prisma: PrismaClient, rateLimited: RouteDeps['rateLimited']) =>
  async ({ req, res }: CreateFastifyContextOptions): Promise<TrpcContext> => ({
    prisma,
    project: await authenticateProject(prisma, req),
    rateLimited: (projectId) => rateLimited(projectId, res),
  })

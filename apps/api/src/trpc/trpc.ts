import { initTRPC, TRPCError } from '@trpc/server'

import { seeTheLog } from '../issues'
import type { TrpcContext } from './context'

const t = initTRPC.context<TrpcContext>().create({
  isDev: false,
  errorFormatter: ({ shape, error, ctx }) =>
    error.code === 'INTERNAL_SERVER_ERROR'
      ? { ...shape, message: seeTheLog(ctx?.requestId) }
      : shape,
})

export const router = t.router

export const protectedProcedure = t.procedure.use(({ ctx, next }) => {
  if (!ctx.project) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'missing or invalid token' })
  }
  if (ctx.rateLimited(ctx.project.projectId)) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'rate limited' })
  }
  return next({ ctx: { ...ctx, project: ctx.project } })
})

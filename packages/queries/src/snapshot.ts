import { Prisma, type PrismaClient } from '@flakemetry/db'

export const fromOneSnapshot = <Rows>(
  prisma: PrismaClient,
  read: (snapshot: Prisma.TransactionClient) => Promise<Rows>,
): Promise<Rows> =>
  prisma.$transaction(read, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  })

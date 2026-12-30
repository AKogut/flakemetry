import { getPrismaClient } from '@flakemetry/db'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'

import { auth } from './auth'
import { OPEN_PATH_HEADER, signInPath } from './next-path'

const prisma = getPrismaClient()

export interface SessionUser {
  id: string
  name: string | null
  email: string | null
  image: string | null
}

export const goToSignIn = async (): Promise<never> => {
  await prisma.$queryRaw`SELECT 1`
  redirect(signInPath((await headers()).get(OPEN_PATH_HEADER)))
}

export const requireUser = async (): Promise<SessionUser> => {
  const session = await auth()
  if (!session?.user?.id) return goToSignIn()
  return {
    id: session.user.id,
    name: session.user.name ?? null,
    email: session.user.email ?? null,
    image: session.user.image ?? null,
  }
}

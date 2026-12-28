import { getPrismaClient } from '@flakemetry/db'
import { searchProject } from '@flakemetry/queries'

import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

export const GET = async (
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
): Promise<Response> => {
  const { projectId } = await params
  await requireProjectViewer(projectId)

  const text = new URL(request.url).searchParams.get('q') ?? ''
  return Response.json(await searchProject(prisma, projectId, text), {
    headers: { 'cache-control': 'private, no-store' },
  })
}

import { redirect } from 'next/navigation'

import { requireUser } from '@/lib/session'
import { listAccessibleWorkspaces } from '@/lib/tenant'

export default async function HomePage() {
  const user = await requireUser()
  const workspaces = await listAccessibleWorkspaces(user.id)
  if (workspaces.length === 0) redirect('/onboarding')
  const projects = workspaces.flatMap((workspace) => workspace.projects)
  // With one project the list is a pointless stop; with several it is the only way to
  // reach anything but the first, which used to be unreachable entirely.
  if (projects.length === 1) redirect(`/projects/${projects[0]!.id}/runs`)
  redirect('/projects')
}

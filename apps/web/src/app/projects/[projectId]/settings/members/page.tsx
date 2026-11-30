import { getPrismaClient } from '@flakemetry/db'
import { listInvitations, listMembers, listTeams, MEMBER_ROLES } from '@flakemetry/queries'
import { cookies, headers } from 'next/headers'

import {
  grantProjectAccess,
  revokeProjectAccess,
  setProjectPublic,
  setProjectRestricted,
} from '@/lib/actions/access'
import {
  cancelInvitation,
  inviteMember,
  removeMemberFromWorkspace,
  updateMemberRole,
} from '@/lib/actions/members'
import { requireUser } from '@/lib/session'
import { requireProjectAccess } from '@/lib/tenant'
import { NEW_INVITE_COOKIE } from '@/lib/token-cookie'

const prisma = getPrismaClient()

const formatDate = (date: Date): string =>
  new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(date)

const inviteUrl = async (token: string): Promise<string> => {
  const host = (await headers()).get('host') ?? 'localhost:3000'
  const protocol = host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https'
  return `${protocol}://${host}/invite/${token}`
}

export default async function MembersPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await requireUser()
  const project = await requireProjectAccess(user.id, projectId)

  const [members, invitations, grants, teams] = await Promise.all([
    listMembers(prisma, project.orgId),
    listInvitations(prisma, project.orgId),
    prisma.projectGrant.findMany({
      where: { projectId: project.id },
      select: { userId: true, teamId: true, role: true },
    }),
    listTeams(prisma, project.orgId),
  ])

  const created = (await cookies()).get(NEW_INVITE_COOKIE)?.value ?? null
  const canManage = project.orgRole === 'owner' || project.orgRole === 'admin'
  const isOwner = project.orgRole === 'owner'
  const grantByUser = new Map(
    grants.flatMap((grant) => (grant.userId ? [[grant.userId, grant.role] as const] : [])),
  )
  const grantByTeam = new Map(
    grants.flatMap((grant) => (grant.teamId ? [[grant.teamId, grant.role] as const] : [])),
  )
  const teamGrantsByUser = new Map<string, string[]>()
  for (const team of teams) {
    const role = grantByTeam.get(team.id)
    if (!role) continue
    for (const member of team.members) {
      const list = teamGrantsByUser.get(member.userId) ?? []
      list.push(`${team.name} (${role})`)
      teamGrantsByUser.set(member.userId, list)
    }
  }
  const grantable = members.filter((member) => member.role === 'member' || member.role === 'viewer')
  const pending = invitations.filter((invitation) => invitation.state === 'pending')

  return (
    <>
      <h1 className="page-title">Members</h1>
      <p className="page-subtitle">
        Owners and admins manage the <strong>{project.orgName}</strong> workspace. Members can use
        every open project, and viewers can only read. A restricted project is visible only to
        owners, admins and the people or teams granted access below.
      </p>

      {created ? (
        <div className="card" style={{ marginBottom: '1.25rem', borderColor: 'var(--accent)' }}>
          <strong>Send this link — it is shown only once.</strong>
          <div className="token-value mono">{await inviteUrl(created)}</div>
          <div className="muted" style={{ fontSize: '0.85rem' }}>
            Whoever opens it joins the workspace, so treat it like a password. It expires in seven
            days and can be cancelled below.
          </div>
        </div>
      ) : null}

      {canManage ? (
        <div className="card" style={{ marginBottom: '1.25rem' }}>
          <form action={inviteMember} style={{ display: 'flex', gap: '0.75rem' }}>
            <input type="hidden" name="projectId" value={projectId} />
            <input name="email" type="email" placeholder="teammate@acme.com" required />
            <select name="role" defaultValue="member" aria-label="Role to invite as">
              {MEMBER_ROLES.filter((role) => isOwner || role === 'member' || role === 'viewer').map(
                (role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ),
              )}
            </select>
            <button className="btn" type="submit" style={{ whiteSpace: 'nowrap' }}>
              Invite
            </button>
          </form>
          {isOwner ? null : (
            <p className="muted" style={{ fontSize: '0.85rem', marginBottom: 0 }}>
              Only the owner can invite another admin or owner.
            </p>
          )}
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <table>
          <thead>
            <tr>
              <th>Person</th>
              <th>Role</th>
              <th>Joined</th>
              {canManage ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {members.map((member) => (
              <tr key={member.userId}>
                <td>
                  {member.name ?? member.email ?? 'unknown'}
                  {member.userId === user.id ? <span className="muted"> (you)</span> : null}
                </td>
                <td>
                  {isOwner ? (
                    <form action={updateMemberRole} style={{ display: 'flex', gap: '0.4rem' }}>
                      <input type="hidden" name="projectId" value={projectId} />
                      <input type="hidden" name="userId" value={member.userId} />
                      <select
                        name="role"
                        defaultValue={member.role}
                        aria-label={`Role of ${member.name ?? member.email ?? 'unknown'}`}
                      >
                        {MEMBER_ROLES.map((role) => (
                          <option key={role} value={role}>
                            {role}
                          </option>
                        ))}
                      </select>
                      <button className="btn" type="submit">
                        Save
                      </button>
                    </form>
                  ) : (
                    member.role
                  )}
                </td>
                <td className="muted">{formatDate(member.joinedAt)}</td>
                {canManage ? (
                  <td style={{ textAlign: 'right' }}>
                    <form action={removeMemberFromWorkspace}>
                      <input type="hidden" name="projectId" value={projectId} />
                      <input type="hidden" name="userId" value={member.userId} />
                      <button className="btn btn-danger" type="submit">
                        {member.userId === user.id ? 'Leave' : 'Remove'}
                      </button>
                    </form>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {canManage ? (
        <div className="card" style={{ marginBottom: '1.25rem' }}>
          <h2 style={{ marginTop: 0 }}>Access to {project.name}</h2>
          <form action={setProjectRestricted} className="row-between" style={{ gap: '0.75rem' }}>
            <input type="hidden" name="projectId" value={projectId} />
            <label style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'center' }}>
              <input type="checkbox" name="restricted" defaultChecked={project.restricted} />
              Restricted: only owners, admins and the people or teams granted access can open it
            </label>
            <button className="btn" type="submit">
              Save
            </button>
          </form>
          {project.restricted ? null : (
            <form
              action={setProjectPublic}
              className="row-between"
              style={{ gap: '0.75rem', marginTop: '0.75rem' }}
            >
              <input type="hidden" name="projectId" value={projectId} />
              <label style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'center' }}>
                <input type="checkbox" name="public" defaultChecked={project.public} />
                Public: anyone with the link can read its runs, tests, error messages and traces
                without signing in
              </label>
              <button className="btn" type="submit">
                Save
              </button>
            </form>
          )}
          {project.restricted && teams.length > 0 ? (
            <table style={{ marginTop: '1rem' }}>
              <thead>
                <tr>
                  <th>Team</th>
                  <th>People</th>
                  <th>Access to this project</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {teams.map((team) => {
                  const granted = grantByTeam.get(team.id)
                  return (
                    <tr key={team.id}>
                      <td>
                        {team.name}
                        {team.handle ? <span className="muted mono"> {team.handle}</span> : null}
                      </td>
                      <td className="muted">{team.members.length}</td>
                      <td>
                        <form
                          action={grantProjectAccess}
                          style={{ display: 'flex', gap: '0.4rem' }}
                        >
                          <input type="hidden" name="projectId" value={projectId} />
                          <input type="hidden" name="teamId" value={team.id} />
                          <select
                            name="role"
                            defaultValue={granted ?? 'viewer'}
                            aria-label={`Access for ${team.name}`}
                          >
                            <option value="viewer">viewer</option>
                            <option value="member">member</option>
                          </select>
                          <button className="btn" type="submit">
                            {granted ? 'Change' : 'Grant'}
                          </button>
                        </form>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {granted ? (
                          <form action={revokeProjectAccess}>
                            <input type="hidden" name="projectId" value={projectId} />
                            <input type="hidden" name="teamId" value={team.id} />
                            <button className="btn btn-danger" type="submit">
                              Revoke
                            </button>
                          </form>
                        ) : (
                          <span className="muted">no access</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : null}
          {project.restricted ? (
            <table style={{ marginTop: '1rem' }}>
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Workspace role</th>
                  <th>Access to this project</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {grantable.map((member) => {
                  const granted = grantByUser.get(member.userId)
                  return (
                    <tr key={member.userId}>
                      <td>{member.name ?? member.email ?? 'unknown'}</td>
                      <td className="muted">{member.role}</td>
                      <td>
                        <form
                          action={grantProjectAccess}
                          style={{ display: 'flex', gap: '0.4rem' }}
                        >
                          <input type="hidden" name="projectId" value={projectId} />
                          <input type="hidden" name="userId" value={member.userId} />
                          <select
                            name="role"
                            defaultValue={granted ?? 'viewer'}
                            aria-label={`Access for ${member.name ?? member.email ?? 'unknown'}`}
                          >
                            <option value="viewer">viewer</option>
                            <option value="member">member</option>
                          </select>
                          <button className="btn" type="submit">
                            {granted ? 'Change' : 'Grant'}
                          </button>
                        </form>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {granted ? (
                          <form action={revokeProjectAccess}>
                            <input type="hidden" name="projectId" value={projectId} />
                            <input type="hidden" name="userId" value={member.userId} />
                            <button className="btn btn-danger" type="submit">
                              Revoke
                            </button>
                          </form>
                        ) : teamGrantsByUser.has(member.userId) ? (
                          <span className="muted">
                            through {teamGrantsByUser.get(member.userId)?.join(', ')}
                          </span>
                        ) : (
                          <span className="muted">no access</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : null}
        </div>
      ) : null}

      {canManage ? (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Pending invitations</h2>
          {pending.length === 0 ? (
            <div className="empty">None outstanding.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Expires</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pending.map((invitation) => (
                  <tr key={invitation.id}>
                    <td>{invitation.email}</td>
                    <td>{invitation.role}</td>
                    <td className="muted">{formatDate(invitation.expiresAt)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <form action={cancelInvitation}>
                        <input type="hidden" name="projectId" value={projectId} />
                        <input type="hidden" name="invitationId" value={invitation.id} />
                        <button className="btn btn-danger" type="submit">
                          Cancel
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}
    </>
  )
}

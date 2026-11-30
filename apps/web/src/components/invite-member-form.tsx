'use client'

import { useActionState } from 'react'

import { inviteMember } from '@/lib/actions/members'

export const InviteMemberForm = ({
  projectId,
  roles,
  isOwner,
}: {
  projectId: string
  roles: readonly string[]
  isOwner: boolean
}) => {
  const [link, invite] = useActionState(inviteMember, null)

  return (
    <>
      {link ? (
        <div className="card" style={{ marginBottom: '1.25rem', borderColor: 'var(--accent)' }}>
          <strong>Send this link — it is shown only once.</strong>
          <div className="token-value mono">{link}</div>
          <div className="muted" style={{ fontSize: '0.85rem' }}>
            Whoever opens it joins the workspace, so treat it like a password. It expires in seven
            days and can be cancelled below.
          </div>
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <form action={invite} style={{ display: 'flex', gap: '0.75rem' }}>
          <input type="hidden" name="projectId" value={projectId} />
          <input name="email" type="email" placeholder="teammate@acme.com" required />
          <select name="role" defaultValue="member" aria-label="Role to invite as">
            {roles.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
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
    </>
  )
}

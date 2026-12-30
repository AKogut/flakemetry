'use client'

import { useActionState } from 'react'

import { inviteMember } from '@/lib/actions/members'

import { FormInput, FormSelect, RefusableForm } from './action-form'

export const InviteMemberForm = ({
  projectId,
  roles,
  isOwner,
}: {
  projectId: string
  roles: readonly string[]
  isOwner: boolean
}) => {
  const [{ link, refusal }, invite, isPending] = useActionState(inviteMember, {
    link: null,
    refusal: null,
  })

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
        <RefusableForm
          action={invite}
          refusal={refusal}
          isPending={isPending}
          style={{ display: 'flex', gap: '0.75rem' }}
        >
          <input type="hidden" name="projectId" value={projectId} />
          <FormInput name="email" type="email" placeholder="teammate@acme.com" required />
          <FormSelect name="role" defaultValue="member" aria-label="Role to invite as">
            {roles.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </FormSelect>
          <button className="btn" type="submit" style={{ whiteSpace: 'nowrap' }}>
            Invite
          </button>
        </RefusableForm>
        {isOwner ? null : (
          <p className="muted" style={{ fontSize: '0.85rem', marginBottom: 0 }}>
            Only the owner can invite another admin or owner.
          </p>
        )}
      </div>
    </>
  )
}

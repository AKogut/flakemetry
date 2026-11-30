'use client'

import { useActionState } from 'react'

import { createIngestToken } from '@/lib/actions/tokens'

export const NewTokenForm = ({ projectId }: { projectId: string }) => {
  const [created, createToken] = useActionState(createIngestToken, null)

  return (
    <>
      {created ? (
        <div className="card" style={{ marginBottom: '1.25rem', borderColor: 'var(--accent)' }}>
          <strong>Copy this token now — it is shown only once.</strong>
          <div className="token-value mono">{created}</div>
          <div className="muted" style={{ fontSize: '0.85rem' }}>
            Flakemetry stores only a hash, so it cannot be recovered later.
          </div>
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <form action={createToken} style={{ display: 'flex', gap: '0.75rem' }}>
          <input type="hidden" name="projectId" value={projectId} />
          <input name="name" placeholder="Token name (e.g. github-actions)" />
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
            <input type="checkbox" name="scopes" value="ingest" defaultChecked />
            ingest
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
            <input type="checkbox" name="scopes" value="read" />
            read
          </label>
          <button className="btn" type="submit" style={{ whiteSpace: 'nowrap' }}>
            Create token
          </button>
        </form>
      </div>
    </>
  )
}

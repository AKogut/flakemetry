'use client'

import { useActionState } from 'react'

import { createIngestToken } from '@/lib/actions/tokens'
import { SCOPE_MEANING, SCOPES } from '@/lib/token-scopes'

import { FormCheckbox, FormInput, RefusableForm } from './action-form'

export const NewTokenForm = ({ projectId }: { projectId: string }) => {
  const [{ token, refusal }, createToken, isPending] = useActionState(createIngestToken, {
    token: null,
    refusal: null,
  })

  return (
    <>
      {token ? (
        <div className="card" style={{ marginBottom: '1.25rem', borderColor: 'var(--accent)' }}>
          <strong>Copy this token now — it is shown only once.</strong>
          <div className="token-value mono">{token}</div>
          <div className="muted" style={{ fontSize: '0.85rem' }}>
            Flakemetry stores only a hash, so it cannot be recovered later.
          </div>
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <RefusableForm action={createToken} refusal={refusal} isPending={isPending}>
          <input type="hidden" name="projectId" value={projectId} />
          <FormInput name="name" placeholder="Token name (e.g. github-actions)" />
          <fieldset className="scopes">
            <legend>What it may do</legend>
            {SCOPES.map((scope) => (
              <label key={scope}>
                <FormCheckbox name="scopes" value={scope} defaultChecked={scope === 'ingest'} />
                <span>
                  <strong>{scope}</strong> — {SCOPE_MEANING[scope]}
                </span>
              </label>
            ))}
          </fieldset>
          <button className="btn" type="submit">
            Create token
          </button>
        </RefusableForm>
      </div>
    </>
  )
}

import { redirect } from 'next/navigation'

import { auth, signIn } from '@/lib/auth'
import { safeNextPath } from '@/lib/next-path'
import { signInError } from '@/lib/sign-in-errors'
import { resolveSsoProvider } from '@/lib/sso'

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; error?: string | string[] }>
}) {
  const { next, error } = await searchParams
  const destination = safeNextPath(next)

  const session = await auth()
  const sso = resolveSsoProvider(process.env)
  if (session?.user) redirect(destination)
  const refusal = signInError(error)

  return (
    <main className="center">
      <div className="card">
        <div className="brand" style={{ marginBottom: '0.5rem' }}>
          flake<span>metry</span>
        </div>
        <p className="page-subtitle">
          Test intelligence for teams that treat tests as telemetry, not reports.
        </p>
        {refusal ? (
          <div className="error-box" role="alert">
            {refusal}
          </div>
        ) : null}
        <form
          action={async () => {
            'use server'
            await signIn('github', { redirectTo: destination })
          }}
        >
          <button className="btn" type="submit" style={{ width: '100%', justifyContent: 'center' }}>
            Continue with GitHub
          </button>
        </form>
        {sso ? (
          <form
            style={{ marginTop: '0.6rem' }}
            action={async () => {
              'use server'
              await signIn('oidc', { redirectTo: destination })
            }}
          >
            <button
              className="btn"
              type="submit"
              style={{ width: '100%', justifyContent: 'center' }}
            >
              Continue with {sso.name}
            </button>
          </form>
        ) : null}
      </div>
    </main>
  )
}

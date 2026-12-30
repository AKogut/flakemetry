import { signOut } from '@/lib/auth'

export const SignOutButton = () => (
  <form
    action={async () => {
      'use server'
      await signOut({ redirectTo: '/sign-in' })
    }}
  >
    <button type="submit" className="link-button">
      Sign out
    </button>
  </form>
)

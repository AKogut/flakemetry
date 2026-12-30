'use client'

import { usePathname, useSearchParams } from 'next/navigation'

import { signInPath } from '@/lib/next-path'

export const SignInLink = () => {
  const path = usePathname()
  const query = useSearchParams().toString()
  return <a href={signInPath(query ? `${path}?${query}` : path)}>Sign in</a>
}

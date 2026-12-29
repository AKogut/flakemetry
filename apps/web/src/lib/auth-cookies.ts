const NAMES = {
  sessionToken: 'session-token',
  callbackUrl: 'callback-url',
  csrfToken: 'csrf-token',
  pkceCodeVerifier: 'pkce.code_verifier',
  state: 'state',
  nonce: 'nonce',
  webauthnChallenge: 'challenge',
} as const

type CookieName = keyof typeof NAMES

const hostOnly = Object.fromEntries(
  Object.entries(NAMES).map(([key, name]) => [key, { name: `__Host-authjs.${name}` }]),
) as Record<CookieName, { name: string }>

export const authCookies = (
  env: Record<string, string | undefined>,
): Record<CookieName, { name: string }> | undefined => {
  const address = env.AUTH_URL ?? ''
  const isSecure = URL.canParse(address) && new URL(address).protocol === 'https:'
  return isSecure ? hostOnly : undefined
}

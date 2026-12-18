const EXPLANATIONS = new Map<string, string>([
  [
    'OAuthAccountNotLinked',
    'Another way of signing in is already linked to this email address. Use the one you signed in with before.',
  ],
  [
    'AccountNotLinked',
    'Another way of signing in is already linked to this email address. Use the one you signed in with before.',
  ],
  [
    'OAuthCallbackError',
    'The sign-in was not finished. It was cancelled, or the provider refused it. Try again.',
  ],
  ['AccessDenied', 'This account is not allowed to sign in here. Ask an owner of the workspace.'],
  ['Verification', 'This sign-in link was already used or is too old. Ask for a new one.'],
  ['MissingCSRF', 'The sign-in page was open for too long, or cookies are blocked. Try again.'],
  ['CredentialsSignin', 'The sign-in details are not right. Check them and try again.'],
  ['WebAuthnVerificationError', 'The passkey could not be checked. Try again.'],
  [
    'Configuration',
    'The dashboard could not sign you in. Try again. If it happens again, the log of the dashboard has the reason.',
  ],
])

const UNKNOWN = 'The sign-in did not work. Try again.'

export const signInError = (code: string | string[] | undefined): string | null => {
  if (code === undefined) return null
  return (typeof code === 'string' ? EXPLANATIONS.get(code) : undefined) ?? UNKNOWN
}

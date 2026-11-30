# ADR-0010: Dashboard sign-in goes through an identity provider, never a password

- **Status**: accepted
- **Date**: 2026-07-21

## Context

The dashboard needed real authentication before a team could use it (#55). #55 named GitHub
OAuth as the natural first provider for the target audience, and one of its two acceptance
criteria was that the login flow works end to end against a real GitHub OAuth app.

Flakemetry is self-hosted. Every instance runs at its own address, and whatever signs people in
has to be set up by whoever runs that instance.

## Decision

Sign-in is delegated. The instance never sees or stores a password
([`apps/web/src/lib/auth.ts`](../../apps/web/src/lib/auth.ts)).

- **GitHub is always a provider.** Auth.js runs the GitHub provider with database sessions. The
  `user` table has no password column, and there is no credentials provider.
- **Each instance registers its own OAuth app.** The callback is
  `<instance>/api/auth/callback/github` and has to match character for character, so the app
  belongs to the instance ([integration guide](../../apps/docs/guide/integrate.md), step 1).
  The first account to sign in adopts the seeded workspace, so whoever sets the instance up
  becomes its owner.
- **There is no development or demo login.** Nothing in the build signs anyone in without a
  provider. When the dashboard's state has to be checked in CI, the check reads the database and
  the query layer instead of signing in (#119).
- **An OIDC provider can be added beside GitHub** (#340, 2026-09-30). With `AUTH_OIDC_ISSUER`,
  `AUTH_OIDC_ID` and `AUTH_OIDC_SECRET` set, the sign-in page offers it next to GitHub. The
  issuer must be `https`, except on localhost. Without all three variables nothing changes and
  sign-in stays GitHub only.

## Alternatives considered

- **Email and password.** Every instance would become a store of password hashes. The threat
  model lists user sessions as Auth.js database sessions behind OAuth, and has no password store
  to protect.
- **A development login, behind a flag.** It would ship a sign-in bypass in the same build that
  runs in production, one setting away from being on. When #119 needed to prove the dashboard's
  state in CI, it asserted at the data layer instead: "the faithful proof without a fake auth
  bypass in CI".
- **Linking an SSO account to a GitHub account with the same email** (#340). Linking by email
  alone would let whoever controls that address at either provider take over the other account.
  Someone who signed in with GitHub first is refused at the SSO button with an "account not
  linked" error and keeps using GitHub.

## Consequences

- Setting up an instance starts with creating an OAuth app. The stack starts without one, but
  nobody can sign in, and a callback mismatch fails at sign-in with `redirect_uri_mismatch`,
  which reads as a Flakemetry problem and is not one. The guide says so.
- Everyone who signs in needs a GitHub account, or an account at the configured OIDC provider.
- GitHub emails are frequently private or absent, so accepting an invitation does not require
  the signed-in address to match the invited one. Expiry, revocation and single use carry that
  weight instead ([threat model](../threat-model.md)).
- Nothing automated signs in. The public demo crawls projects marked public, whose read-only
  pages open without a session ([Your team](../../apps/docs/guide/team.md#public-projects)), and
  dashboard checks in CI read the data those pages render.

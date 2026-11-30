# ADR-0008: Badges use their own read-only token, stored in the clear and rotatable

- **Status**: accepted
- **Date**: 2026-08-05

## Context

A project can put health badges in its README (#213). GitHub's image proxy fetches a README
image with no headers, so whatever authorises a badge has to sit in the URL, and that URL is
printed in a public README on purpose.

#213 asked for the badges to reuse the token model of #56. Those are ingest tokens: they grant
write, they are stored only as SHA-256 hashes, and the raw value is shown once. An ingest token
in a README would hand anyone who reads the page the ability to forge test data for the project.

## Decision

Each project has at most one badge token, separate from every other credential: `bdg_` and a
UUID, in the `project.badge_token` column.

- **It grants four aggregate numbers and nothing else.** The variants are `health`, `flakes`,
  `quarantined` and `worst`, each as `.svg` and as `.json` in the Shields endpoint schema. The
  metrics come from counts and rollup aggregates, never from raw executions.
- **It is stored in the clear.** The settings page shows the badge URL every time it is opened.
  It is a capability meant to be published, not a secret, and the page says so.
- **It is rotatable and removable.** Rotate issues a new token and every badge already embedded
  stops working. Turn off removes it, and every badge URL renders *unknown*. Both are owner and
  admin actions and both are written to the audit log.
- **It never breaks the image.** An unknown token, a variant that does not exist and a database
  error all render the same grey *unknown* pill with a `200`. A 404 or a 500 on a badge is a
  broken image for every reader of the page it sits in.
- **It cannot load the dashboard's queries.** Responses carry `Cache-Control: public,
  max-age=300` and an `ETag`, and requests are rate-limited per badge token.

## Alternatives considered

- **Reusing ingest tokens**, as #213 suggested. They grant write, so a README would publish a
  credential that can forge the project's results.
- **Hashing the badge token like an ingest token.** The URL could then be shown only once, but
  the settings page has to show it every time it is opened. Hashing protects a secret, and this
  value is published by design.
- **A `read`-scoped API token** (#246, merged the same day). It reads runs, test histories,
  the flaky board and root-cause reports. In a README, all of that would be public.
- **Rendering through shields.io.** The SVG is rendered in-process instead. A badge that
  depends on a third party turns every README embedding it into a liveness check for someone
  else's service.

## Consequences

- Anyone with a badge URL can read the four numbers. That is the point of a badge, and nothing
  else of the project is reachable with it.
- Revoking a leaked or unwanted badge breaks every embed, because the token is the only thing
  identifying the project in the URL.
- A project shows `no data` in grey until something is ingested, so a badge cannot read 100%
  healthy because nothing has run.
- The base URL printed in snippets comes from `FLAKEMETRY_PUBLIC_API_URL`, which defaults to
  `http://localhost:4000` and has to be set on any instance a reader of the README can reach.

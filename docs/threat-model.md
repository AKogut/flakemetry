# Threat Model

Security model for a self-hosted Flakemetry instance. Scope: the ingestion API, the dashboard, the processing worker, Postgres, and the object store. Companion to [Architecture](https://github.com/AKogut/flakemetry/blob/main/docs/architecture.md) and [Configuration](https://github.com/AKogut/flakemetry/blob/main/docs/configuration.md).

## Assets

- **Test intelligence data** — runs, executions, error signatures, flaky scores, RCA reports. Tenant-scoped; disclosure across tenants is the primary confidentiality concern.
- **Ingest tokens** — per-project bearer secrets. Stored only as SHA-256 hashes; the raw value is shown once at creation.
- **User sessions** — Auth.js database sessions behind OAuth.
- **Workspace invitations** — bearer links granting membership. Stored only as SHA-256 hashes, shown once, single-use, seven-day expiry, revocable. Accepting deliberately does not require the signed-in address to match the invited one (GitHub emails are frequently private or absent); expiry, revocation and single use carry the weight instead.
- **Artifacts** — screenshots, video, traces, HAR files in the object store, addressed by tenant-scoped keys and served via short-lived signed URLs.
- **LLM budget** — per-project daily token cap; abuse is a cost/DoS concern.

## Trust boundaries

1. **CI → Ingestion API.** Untrusted payloads authenticated by an ingest token, over HTTP and, when `FLAKEMETRY_OTLP_GRPC_PORT` is set, over OTLP/gRPC on a second listener that reads the token from `authorization` metadata and hands every export to the same code as `/v1/traces`. The boundary that receives the most attacker-controllable input (error messages, stacks, file paths, CODEOWNERS, notification routing).
2. **Browser → Dashboard.** User-authenticated (OAuth + database sessions), role-gated per membership.
3. **API/Worker → Postgres / object store.** Trusted internal services; every query is tenant-scoped by `orgId` + `projectId`.
4. **Worker → external webhooks / SMTP / LLM.** Outbound to third parties on operator-supplied or config-supplied targets.

## STRIDE

| Category | Threat | Mitigation |
|---|---|---|
| **Spoofing** | Forged ingest requests | Bearer token, looked up by SHA-256 hash (no plaintext compare); unknown/revoked tokens rejected. Dashboard requires an authenticated session. |
| **Tampering** | Cross-tenant writes; malicious payloads | Every read/write is scoped by `orgId` + `projectId`; ingest is validated against zod contracts before enqueue. Migrations are additive. |
| **Repudiation** | Untraceable policy changes; an export or deletion nobody can account for | Policy changes are recorded with actor and timestamp; the `authorization` header is redacted in logs. Every export and every erasure writes an audit row naming the actor, which deliberately has no foreign key to the tenant so a deletion cannot take its own record with it. |
| **Information disclosure** | Reading another tenant's data or artifacts | Tenant scoping on all queries, **proven rather than asserted**: `packages/queries/src/__tests__/tenant-isolation.test.ts` seeds two structurally identical tenants and checks every project-scoped query for the other's ids, with a coverage guard that fails when a new query is added without one. Artifact keys are tenant-prefixed and served only through short-lived signed URLs. Auth cookies are `httpOnly` + `secure` (prod) + `sameSite`. |
| **Denial of service** | Request floods, oversized/compressed bodies, ReDoS, alert/LLM abuse | Fixed-window rate limits with `Retry-After`: per project, per client address on failed authentication (checked before the token is looked up, so a stream of bad tokens stops reaching the database), and a per-address ceiling on every authenticated route; queue-depth backpressure (`503`); for OTLP runs held until they are whole, a limit on the spans held in total (`503`), 100,000 spans per trace and expiry 6 hours after a trace's last span; an 8 MB body limit that also bounds the decompressed gzip stream, plus an explicit 16 MB decompression ceiling as defense-in-depth, both answered with `413` in either OTLP encoding, and any content encoding other than gzip refused with `415`; on the gRPC listener the same per-address limits run before the message is read, and the message limit is the body limit, applied to the message as received and again while it inflates, so a gzip bomb stops at 8 MB with `RESOURCE_EXHAUSTED`; the CODEOWNERS glob compiler collapses adjacent wildcards and caps pattern length/count; the notification dedupe window and per-project daily LLM token cap bound outbound cost. |
| **Elevation of privilege** | A viewer changing settings; a read credential becoming a write one; a CI token silencing a failing test | Owner/admin role checks on token, policy, notification and quarantine management; tenant deletion is owner-only and needs the slug typed, checked server-side. The bulk export omits ingest token hashes, webhook signing secrets and the badge token, so a `read` credential cannot be turned into one that writes. Quarantine has its own token scope: hiding a failing test is neither reading nor reporting, and the credential pasted into every CI job must not carry it. |

## Attacker-controllable input, and how it is contained

- **Error messages / stacks** — credentials (tokens, keys, passwords, URL logins) are removed before a message or stack is stored, in the queue and in the spans of a run still arriving as well. The match is by known shapes and by names that end in `SECRET`, `KEY`, `TOKEN` or `PASSWORD`, so a secret that looks like ordinary text and has no such name stays. Every pattern takes time in proportion to the length of the text, so a long error cannot stall the API or the worker. Emails, IP addresses and user names in home paths are kept, because they often say why a test failed; they are removed before text reaches a model or an error signature. Rendered as data, never evaluated. RCA prompts treat them as untrusted content.
- **File paths / titles** — flow into the PR-gate comment, which escapes backticks/pipes/newlines; the base-branch ref is charset-validated at the route. They are stored as they are, and scrubbed by the same rules as an error before they reach a model.
- **CODEOWNERS** — compiled with a wildcard-collapsing, length/-count-capped matcher (no catastrophic backtracking).
- **OTLP trace and span ids** — chosen by the sender. Spans of a run sent in several exports are held under the token's project as well as the trace id, so a sender that reuses another project's trace id starts a trace of its own rather than adding to that project's run, and a repeated span id only ever deduplicates within its own project.
- **Notification targets** — a target is typed on the Notifications page or synced from `flakemetry.yml` with an ingest token, so it is checked again when a message is sent. Slack, Discord, Teams and signed webhook URLs must be https, must not name a loopback, private, link-local or metadata address, and must resolve to public addresses only. Redirects are not followed, and a call has a timeout. Email targets are format-validated on the page. Text from a run goes into a Teams card only as plain text runs, which have no Markdown, so a test name cannot put a link into a channel.
- **Post-sign-in destination** — the `next` parameter on `/sign-in` is validated to a plain path on this origin; `//host` and `/\host` are read as protocol-relative URLs by browsers and would turn the sign-in page into an open redirect wearing our domain.
- **Sign-in errors** — the `error` parameter on `/sign-in` only picks one of the texts the dashboard has. An unknown value gets a general text, and the value itself is never shown, so a link cannot put words on the sign-in page.

## Transport hardening

- **API** responds with `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: no-store`, and HSTS in production. A badge is made to be shown on other sites, so it says `cross-origin` and may be cached.
- **OTLP/gRPC listener** is off unless `FLAKEMETRY_OTLP_GRPC_PORT` is set, and speaks plaintext HTTP/2 (h2c), as the HTTP port speaks plaintext HTTP. TLS belongs to the proxy in front: `deploy/compose` routes gRPC through Caddy on the API's hostname, and the Helm chart through an ingress that speaks gRPC to the pod. The quickstart publishes it on `127.0.0.1`, like its other ports, unless `BIND_ADDRESS` says otherwise. The response headers above are for browsers and do not apply to gRPC answers.
- **Dashboard** sets a Content-Security-Policy (`frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`; images from the dashboard itself, `https:`, and the configured addresses of the object store and the API), `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and HSTS in production.

## Public projects

A project marked public is readable without a session. The read pages accept a visitor through `requireProjectViewer`; every settings page, the export and every server action still go through `requireUser`, and `public-surface.test.ts` fails if that changes. A visitor gets the `viewer` role and is never treated as a member. The flag is off by default, only an owner or admin can set it, and it is audited. `findPublicProject` also requires `restricted = false`, so the two flags disagreeing fails closed. Publishing exposes whatever the suite reports, including error text and artifacts, and the owner is told so where the flag is set.

## Residual risks / follow-ups

- The dashboard CSP still allows `'unsafe-inline'` scripts; a nonce-based strict CSP is a follow-up.
- The host of a notification URL is resolved and checked before the request, but the connection resolves it again, so an answer that changes in between (DNS rebinding) is not caught. Filter the worker's egress where that matters; pinning the connection to the checked address is a follow-up.
- The roles are fixed: owner, admin, member and viewer, with access to a restricted project granted to a person or a team ([Team access](https://akogut.github.io/flakemetry/guide/team)). There are no custom roles. Single sign-on is OpenID Connect, SAML works only through a bridge, and there is no SCIM: disabling someone at the identity provider does not end the session they already have here, so remove them from the workspace too.
- Tenant isolation is enforced in the query layer and tested there; Postgres row-level security is **not** enabled, so a query written without a tenant filter would be caught by the test suite rather than refused by the database.
- Nothing here has been soak-tested. CI counts database round trips per run instead of measuring load ([ADR-0009](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0009-throughput-gated-on-round-trips.md)), and the ingestion SLOs in the [runbook](https://github.com/AKogut/flakemetry/blob/main/deploy/RUNBOOK.md#service-level-objectives) are targets to watch, not measured results.
- Neither listener has a read timeout. A client can open a request, over HTTP or as a gRPC stream, and send its body slowly, holding up to the 8 MB limit each time; the per-address ceiling counts the request when it starts, not the bytes it holds. HTTP/2 lets one connection carry many such streams.
- The per-address limits are only as good as the client address. Behind a proxy that depends on `FLAKEMETRY_TRUST_PROXY` matching the deployment: unset, every client shares the proxy's address and one bad token locks out all of them for a minute; too broad, a client can name its own address in `X-Forwarded-For` and slip both limits. The gRPC listener reads the same header from the metadata of an export and trusts it by the same rule. The limits are also per API process, so a fleet of replicas or a botnet of addresses needs a limiter at the edge.

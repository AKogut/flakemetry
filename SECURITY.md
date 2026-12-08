# Security Policy

## Reporting a vulnerability

Please do not open public issues for security vulnerabilities.

Report privately via [GitHub Security Advisories](https://github.com/AKogut/flakemetry/security/advisories/new). You will receive an acknowledgement within 72 hours and a status update as the report is triaged.

## Scope

The self-hosted platform (api, worker, web), the published `@flakemetry/*` packages, and the GitHub Action. The [threat model](docs/threat-model.md) sets out the assets, trust boundaries and mitigations of a self-hosted instance.

## Supported versions

Pre-1.0: only the latest published version of each package receives security fixes.

## Dependency advisories

Dependency updates are proposed weekly by Dependabot, and a scheduled `audit`
workflow fails on any **high-severity advisory reachable from production
dependencies**. The scheduled run matters because Dependabot cannot raise a pull
request for an advisory that sits behind a transitive pin — those are cleared
with a resolution override in the root `package.json`, and only a periodic audit
surfaces them.

The documentation site is built with VitePress 1.6.4, the latest stable release, which
depends on Vite 5. That Vite and the esbuild 0.21 it brings carry advisories against
their development servers (**GHSA-67mh-4wv8-2f99**), so an override in the root
`package.json` runs VitePress on Vite 6 instead
([#355](https://github.com/AKogut/flakemetry/pull/355)). The scheduled audit of the
full dependency tree found no known advisories on 7 December 2026.

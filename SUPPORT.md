# Support

Flakemetry has one maintainer and is developed in the open. This page says where to go with what, and what you can expect.

## Where to go

| You have | Go to |
| --- | --- |
| A question about setting it up or using it | [Discussions, Q&A](https://github.com/AKogut/flakemetry/discussions/categories/q-a) |
| An idea or a feature request | [Discussions, Ideas](https://github.com/AKogut/flakemetry/discussions/categories/ideas) |
| A bug | [A bug report](https://github.com/AKogut/flakemetry/issues/new?template=bug_report.yml) |
| A vulnerability | [A private advisory](https://github.com/AKogut/flakemetry/security/advisories/new), never a public issue. See [SECURITY.md](SECURITY.md) |

A vulnerability report is acknowledged within 72 hours. Questions, ideas and bugs have no promised response time.

## What is covered

- The latest version of each published `@flakemetry/*` package, on the Node and test runner versions it declares.
- The platform (api, worker, web) as it is on `main` and in the latest [release](https://github.com/AKogut/flakemetry/releases).
- The ways of running it that the documentation describes: Docker Compose, the Helm chart and the Terraform module.
- The GitHub Action and the documentation.

## What is not

- Older versions. A fix ships in a new version and is not backported, so the first step for a bug is to try the latest one.
- Operating your instance for you: its hosts, database, backups and identity provider.
- Bugs in the test runner itself, or in the tests it runs.
- Forks and images built from changed code.

[Versions and compatibility](https://akogut.github.io/flakemetry/reference/versioning) says what a version number promises and how a Node or runner version is dropped.

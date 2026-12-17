---
'@flakemetry/contracts': patch
---

`parseJunitXml` reads a JUnit report as the tools write it:

- Suites inside suites are read at any depth, so a PHPUnit report is no longer empty. A case without a `classname` takes the names of its suites from the outermost in, `Cart > When empty`.
- Empty fields get a default instead of a batch that the server refuses. That covers an empty `name`, `classname`, `file` and failure `message`, and a `time` too long to store.
- A `timestamp` that cannot be read is skipped, and the run is dated by its upload.
- Decimal and hexadecimal character references are decoded, also in attributes. A test stored before as `it&#39;s` is now `it's`. The server treats that as a rename, so in most cases the test keeps its history.

Every other test keeps the identity it had. `junitIngestSchema` takes an idempotency key of at most 128 characters, the limit the server already had. `RestEndpoint` has an optional `errors`, the statuses an endpoint refuses with and why.

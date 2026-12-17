---
'@flakemetry/playwright-reporter': patch
'@flakemetry/vitest-reporter': patch
'@flakemetry/jest-reporter': patch
'@flakemetry/wdio-reporter': patch
---

Every attachment keeps its own file. When a test had two attachments with one name, the first was uploaded twice and the second never. They are stored apart now, and both still show the name you gave them. This works with the server you already run.

Jobs with the same shard number no longer overwrite each other's attachments, such as shard 1 in Chromium and shard 1 in WebKit. The idempotency key of a sharded run in CI now ends with a digest of its results: `github_actions-9000001-1-shard1` becomes `github_actions-9000001-1-shard1-3f9a1c0b7d42`. If something of yours reads that key, expect the longer form. A key from `FLAKEMETRY_IDEMPOTENCY_KEY` stays as you set it.

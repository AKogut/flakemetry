---
'@flakemetry/cli': patch
---

A file in a hidden folder is neither uploaded nor copied into the HTML report, as a hidden file was not
before. The folders a test runner writes to stay allowed: `.playwright`, `.vitest` and
`.vitest-attachments`.

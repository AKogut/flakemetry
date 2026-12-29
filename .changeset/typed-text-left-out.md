---
'@flakemetry/playwright-reporter': patch
'@flakemetry/html-reporter': patch
---

What a test types is left out of the names of its steps and of the call log in an error, because a
password looks like any other text. The step says where it went instead, as in
`Fill "[hidden]" getByLabel('Password')`. The names a test gives its own steps stay as they are.

---
'@flakemetry/core': patch
---

Test titles and error messages in any alphabet are now read word by word. Before, only the letters a to z and digits counted, so two different tests with Ukrainian, Greek or Chinese titles could look like one renamed test, and unrelated errors in these languages fell into one group. Matching many new titles with a long list of old ones is also much faster.

---
'@flakemetry/cli': patch
---

Every command prints the name of a test, a file, a suite or an error as plain text on one line. Line
breaks and tabs in it become spaces, control characters a `�`, and what a CI would read as a command of
its own (`::name::`, `##[name]`, `##vso[name]`) is written apart. `--json` still gives the exact values.

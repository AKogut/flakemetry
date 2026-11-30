---
'@flakemetry/contracts': patch
'@flakemetry/cli': patch
---

The CLI now says when `flakemetry.yml` sets a key that takes no effect. Only `endpoint` and `notifications.channels` are used from the file. `project`, `flaky`, `quarantine`, `ai`, `ignore` and `retention` still validate but never reach the server, so anyone who can push cannot change scoring or quarantine for the whole project. Every command that reads the file names those keys once on stderr and says where each setting lives instead: the Policy page and its `FLAKEMETRY_*` variable. `ignore` has no equivalent. `flakemetry doctor` lists them as a warning without changing its exit code. `flakemetry config` prints only the values in force, and with `--json` it lists the rest under `withoutEffect`. The schema describes those keys as having no effect, and `configKeysWithoutEffect` returns the ones a file sets.

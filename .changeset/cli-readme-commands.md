---
'@flakemetry/cli': patch
---

The README npm shows now describes the CLI that ships: every command with one example, in three groups (sending results, reading and acting, checking the setup), the token scope each needs, and the two promises about exit codes. It listed only `flakemetry config` and called the command surface "intentionally small". A test now fails when a registered command is named in neither the README nor the CLI guide.

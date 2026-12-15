---
'@flakemetry/cli': patch
---

The README says `npx @flakemetry/cli <command>`. It said `npx flakemetry`, which works only where the CLI is already installed: anywhere else npx looks for a package called `flakemetry`, and that is not this one.

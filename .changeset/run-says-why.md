---
'@flakemetry/cli': patch
---

`flakemetry run` says why a command did not start, such as `could not start "no-such-cmd" — command not found`. A file that may not be executed now ends with exit code 126. On Windows the command can be `npx`, `pnpm` or any other `.cmd` file.

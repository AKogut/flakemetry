---
'@flakemetry/cli': patch
'@flakemetry/api': patch
---

`flakemetry run` starts commands with cross-spawn 8. On Windows a batch file, such as `npx.cmd`, no longer prints the commands it runs.

The api takes the patched `@fastify/proxy-addr` 5.1.3. An IPv6 address with a zone in `FLAKEMETRY_TRUST_PROXY` trusts that zone only.

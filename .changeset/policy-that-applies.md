---
'@flakemetry/contracts': patch
'@flakemetry/web': patch
---

The Policy page shows for every setting which value applies and where it comes from. Eight settings did not say it: when a `FLAKEMETRY_*` variable on the server overrode the CI cost, the developer cost, the minutes lost or the tracker settings, the page kept showing the saved value and never said that it had no effect. It now names the variable. The page also says that retention works the other way round: there the variable is only the default. The Data page shows how long artifacts are really kept, which is never shorter than the executions they belong to.

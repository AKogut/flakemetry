---
'@flakemetry/contracts': minor
---

`scoreBand(score, flakyThreshold)` says where a flaky score stands against a project's quarantine bar: `below` under half of the bar, `approaching` from half of it, and `reached` at or above it. The dashboard colours a score by its band, so a score below the bar no longer reads as healthy and the colour moves when a project changes its bar.

---
'@flakemetry/html-reporter': patch
---

The report no longer mixes up the history of two tests whose names differ only in private data, such as `logs in as admin@shop.com` and `logs in as guest@shop.com`. It says that the earlier results are not counted, and why. Earlier results from Windows are matched with a run on Linux or macOS, and the other way round.

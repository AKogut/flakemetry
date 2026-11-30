---
'@flakemetry/sdk': patch
---

The SDK strips trailing slashes from an endpoint without a regular expression. The old one took time that grew with the square of the number of slashes inside the URL, which a long run of slashes could turn into seconds.

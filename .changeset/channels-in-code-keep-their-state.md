---
'@flakemetry/api': patch
---

A channel from `flakemetry.yml` stays the same channel when a run syncs it again. Before, every sync deleted the channels and made new ones, so a message that a channel should get once in six hours could come again after each run. When the shards of a run sync at the same time, a channel is no longer stored twice. When the server refuses the channels, its answer now says which one and why.

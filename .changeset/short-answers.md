---
'@flakemetry/notify': patch
---

The worker reads at most the first 200 characters of what a webhook, a chat or a tracker answers to a refused message, and nothing of any other answer to a webhook. Before, it read the whole answer first, so a very large one could take the memory of the worker.

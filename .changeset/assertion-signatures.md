---
'@flakemetry/core': minor
---

`computeErrorSignature` no longer gives one hash to assertions that compare different status codes, such as `expected 403 to be 200` and `expected 500 to be 200`, and it leaves frames from `node_modules` out when the stack has others. The hash of such an error changes, so its next failure is a new signature and is analysed once more. If library frames were most of the old stack, it can also start a cluster of its own, where a known issue has to be marked again. Every other hash, and every `template`, stays the same.

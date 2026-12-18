---
'@flakemetry/core': patch
'@flakemetry/sdk': patch
'@flakemetry/worker': patch
---

Tests whose parameters differ only inside a nested object are told apart. Before, the keys inside nested objects were ignored, so `{ user: { role: 'admin' } }` and `{ user: { role: 'guest' } }` shared one history, and when one of them failed, both looked flaky.

Nothing changes for flat parameters, variants and lists of plain values: their tests keep their history, quarantine and score.

Tests with nested parameters are put right by their next run. The case that was reported first keeps the shared history and the quarantine. Every other case starts a new history without a quarantine, so if it fails, it can break a build again. The runs that are already stored stay together, because nothing recorded which case each of them was. A test with nested parameters that had also moved or been renamed keeps its history when its next run is of a new commit. When that run repeats a commit that was already reported, the test starts a new history.

Update the SDK together with the server. An older SDK still takes two such cases for attempts of one test when it sends a run over OTLP.

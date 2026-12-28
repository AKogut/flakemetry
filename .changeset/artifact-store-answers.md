---
'@flakemetry/storage': patch
'@flakemetry/queries': patch
'@flakemetry/worker': patch
---

Artifact storage no longer trusts a silent or partial answer. A request to a store that never answers ends after a minute instead of holding the retention and erasure sweeps forever, an object the store refused to delete is reported and not counted as deleted, and upload links no longer carry the checksum of an empty body. An artifact uploaded through a link issued just before an erasure is removed as well.

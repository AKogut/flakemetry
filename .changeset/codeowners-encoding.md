---
'@flakemetry/contracts': patch
'@flakemetry/api': patch
---

`PUT /v1/codeowners` answers `400` with the reason when the file is not text in UTF-8, for example one that was saved as UTF-16. Before, it answered `500`. The stored file stays as it was.

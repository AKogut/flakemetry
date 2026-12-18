---
'@flakemetry/contracts': patch
'@flakemetry/sdk': patch
'@flakemetry/api': patch
---

`POST /v1/artifacts/presign` takes names of up to 1,024 characters. It answers `400` to a request with a longer one and says which artifact it was. Before, only the size of the whole request was limited.

The reporters, the CLI and the GitHub Action ask with a short form of a longer name. The file is stored, and the test keeps the whole name. A stored file always had a short name, so the place of the files does not change.

An older reporter that sends a longer name gets the `400` for that request. Its attachments are then not stored, and the results of the run still arrive.

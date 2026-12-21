---
'@flakemetry/api': patch
'@flakemetry/web': patch
'@flakemetry/contracts': patch
---

An address or a request with a value nobody can use gets a normal answer instead of an error of the server. The Runs page shows the newest runs when its address holds a broken `cursor` or `branch`, and the sign-in page opens when `next` is in the address twice. The API answers `400` to text with a NUL character in the reason of a quarantine and in the channels of `flakemetry.yml`, and says in words which parameter is wrong.

When the API does fail, for example because it cannot reach its database, the answer is `internal_error` with the id of the request, and the reason is in the log under that id. Before, the answer held the text of the database driver.

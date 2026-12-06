---
'@flakemetry/cli': patch
---

`flakemetry doctor` falls back to its old query only when the server has no `GET /v1/token`, which is a `404`. Any other answer it cannot use (a `429`, a `5xx`, another status, a body that lists no scopes) or a network error is now one `token scopes` warning that says the scopes could not be read and why, where it used to run the old query and could print that the server cannot say whether uploads are allowed. The three requests `doctor` makes each give up after 10 seconds, so a server that never answers no longer hangs it; a timeout is reported like any other network error.

---
'@flakemetry/contracts': patch
'@flakemetry/api': patch
---

The gate works for a base branch with any name Git allows, such as `feature/#12-login` or `release+1`. Until now the server refused such a name and the GitHub Action skipped the pull request with a green step. `GET /v1/runs/gate` answers 400 for a `strictness` it does not know instead of taking `new`, and the GitHub Action refuses it before it asks: with `strictness: Any` it used to pass commits that `any` blocks.
